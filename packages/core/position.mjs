import {parseUnits,formatUnits} from 'ethers';
const units=v=>parseUnits(typeof v==='number'&&/e|\.\d{19}/i.test(String(v))?v.toFixed(18):String(v??'0'),18);
// Weighted-average cost in the trading-pair asset. Never reconstruct historical USD prices.
// Trades whose account the indexer read from Elpida's own contracts (the factory names the launch buyer; the Elpida router's
// event names the trader and recipient): the swap's sender is the factory or router, never the wallet, and that is expected.
// Before 15 Nov every V2 and Model 11 trade failed the sender check, so every position showed 'Unknown cost basis'.
const ATTRIBUTED=new Set(['launch first buy (factory buyer)','Elpida router']);
// Match external router fills only when this wallet's signed raw token movement
// in the same transaction independently corroborates the recorded side and size.
export function reconcileFills(trades,events,owner){
 // Events arrive in block and log order. Map insertion order preserves the order
 // of transactions even if several trades share the same timestamp.
 const moves=new Map(),fills=new Map(),wallet=owner.toLowerCase();
 let mixed=false;
 for(const {tx,data} of events){
   const {args:[from,to,amount]}=JSON.parse(data),id=tx.toLowerCase();
   const direction=Number(to.toLowerCase()===wallet)-Number(from.toLowerCase()===wallet);
   if(!direction||!BigInt(amount))continue;
   const delta=BigInt(direction)*BigInt(amount),previous=moves.get(id)??0n;
   if(previous&&((previous>0n)!==(delta>0n)))mixed=true;
   moves.set(id,previous+delta);
 }
 for(const t of trades){
   const id=t.hash.toLowerCase(),row=fills.get(id)??{net:0n,items:[]};
   row.net+=(t.side==='buy'?1n:-1n)*units(t.tokenAmount);
   row.items.push(t);fills.set(id,row);
 }
 // A difference inside a swap could be fees, routing or missing data. Only
 // standalone transfers can be separated from the price paid for a fill.
 if(mixed||[...fills].some(([id,row])=>moves.get(id)!==row.net)){
   return {trades,untrackedTransfers:true};
 }
 const ordered=[],verified=[];
 for(const [id,delta] of moves){
   const fill=fills.get(id);
   if(!fill){ordered.push(delta);continue;}
   for(const t of fill.items){
     const matched=fill.items.length===1&&t.account?.toLowerCase()===wallet&&
       ['transaction sender; trade went through another router','router settlement matched to token transfer'].includes(t.accountBasis);
     const trade=matched?{...t,accountBasis:null}:t;
     ordered.push(trade);verified.push(trade);
   }
 }
 return {trades:verified,untrackedTransfers:false,flows:moves.size>fills.size?ordered:null};
}
export function positionSummary({trades,balance,price,supply,untrackedTransfers=false,flows=null}){
 let held=0n,cost=0n,realized=0n,received=0n,invested=0n,unknown=untrackedTransfers;
 let unpriced=0n;
 for(const t of flows??trades){
   const transfer=typeof t==='bigint';
   if(transfer&&t>0n){held+=t;unpriced+=t;continue;}
   const n=transfer?-t:units(t.tokenAmount),q=transfer?0n:units(t.quoteAmount);
   if(n<=0n||q<0n||(!transfer&&t.accountBasis&&!ATTRIBUTED.has(t.accountBasis)&&String(t.sender).toLowerCase()!==String(t.account).toLowerCase())){
     unknown=true;break;
   }
   if(!transfer&&t.side==='buy'){held+=n;cost+=q;invested+=q;continue;}
   if((!transfer&&t.side!=='sell')||n>held){unknown=true;break;}
   // A withdrawal removes the same proportion of both buckets as a sale,
   // but it has no proceeds. Never assume an incoming transfer cost zero.
   const unknownOut=unpriced*n/held;
   const removed=held===unpriced?0n:cost*(n-unknownOut)/(held-unpriced);
   unpriced-=unknownOut;
   held-=n;cost-=removed;
   if(!transfer){realized+=q-removed;received+=q;}
 }
 const actual=units(balance),spot=units(typeof price==='string'&&/^\d+\.\d+$/.test(price)?price.replace(/(\.\d{18})\d+$/, '$1'):price),total=units(supply);if(actual!==held)unknown=true;
 const value=actual*spot/10n**18n,average=held?cost*10n**18n/held:0n,pnl=value-cost;
 if(flows&&!unknown){
   // Transferred lots may have been acquired or disposed of elsewhere.
   // Report only open P&L for the portion attributable to indexed purchases.
   const known=held-unpriced,entry=known?cost*10n**18n/known:0n;
   const open=known*spot/10n**18n-cost;
   const tracked=known>0n&&cost>0n&&spot>0n?{
     balance:formatUnits(known,18),costQuote:formatUnits(cost,18),
     averageEntryPrice:formatUnits(entry,18),entryMarketCapQuote:formatUnits(entry*total/10n**18n,18),
     unrealizedQuote:formatUnits(open,18),unrealizedPercent:formatUnits(open*10000n/cost,2),
   }:null;
   const complete=!!tracked&&!unpriced;
   return {
     balance:String(balance),spotQuote:formatUnits(spot,18),valueQuote:formatUnits(value,18),
     supplyShare:total?formatUnits(actual*10n**18n/total,18):null,
     openOnly:true,basisKnown:complete,unpricedBalance:formatUnits(unpriced,18),
     totalQuote:null,totalPercent:null,investedQuote:null,receivedQuote:null,realizedQuote:null,
     costQuote:null,averageEntryPrice:null,entryMarketCapQuote:null,unrealizedQuote:null,unrealizedPercent:null,
     ...(complete?tracked:{tracked}),
     reason:!held?'No open position.':!spot?'Waiting for a current price.':complete?
       'Open P&L uses weighted-average purchase cost. Withdrawals reduce cost without counting as sales. Gas excluded.':
       'Transfers in have no indexed purchase price. Sales and withdrawals reduce both portions proportionally. Gas excluded.'
   };
 }
 // Lifetime return uses gross buys as its denominator, including lots already sold.
 const net=realized+pnl;
 return {receivedQuote:unknown?null:formatUnits(received,18),investedQuote:unknown?null:formatUnits(invested,18),
   totalQuote:unknown?null:formatUnits(net,18),totalPercent:!unknown&&invested?formatUnits((net*10000n+(net<0n?-1n:1n)*invested/2n)/invested,2):null,
   spotQuote:formatUnits(spot,18),balance:String(balance),supplyShare:total?formatUnits(actual*10n**18n/total,18):null,valueQuote:formatUnits(value,18),basisKnown:!unknown&&held>0n,averageEntryPrice:!unknown&&held?formatUnits(average,18):null,entryMarketCapQuote:!unknown&&held?formatUnits(average*total/10n**18n,18):null,costQuote:!unknown&&held?formatUnits(cost,18):null,unrealizedQuote:!unknown&&held?formatUnits(pnl,18):null,unrealizedPercent:!unknown&&cost?formatUnits(pnl*10000n/cost,2):null,realizedQuote:!unknown?formatUnits(realized,18):null,reason:unknown?'Transfers, incomplete history or router execution prevent a reliable cost basis.':held?'Weighted-average indexed execution cost; network gas excluded.':'No open position.'};
}
