import {parseUnits,formatUnits} from 'ethers';
const units=v=>parseUnits(typeof v==='number'&&/e|\.\d{19}/i.test(String(v))?v.toFixed(18):String(v??'0'),18);
// Weighted-average cost in the trading-pair asset. Never reconstruct historical USD prices.
// Trades whose account the indexer read from Elpida's own contracts (the factory names the launch buyer; the Elpida router's
// event names the trader and recipient): the swap's sender is the factory or router, never the wallet, and that is expected.
// Before 15 Nov every V2 and Model 11 trade failed the sender check, so every position showed 'Unknown cost basis'.
const ATTRIBUTED=new Set(['launch first buy (factory buyer)','Elpida router']);
export function positionSummary({trades,balance,price,supply,untrackedTransfers=false}){
 let held=0n,cost=0n,realized=0n,received=0n,invested=0n,unknown=untrackedTransfers;
 for(const t of trades){const n=units(t.tokenAmount),q=units(t.quoteAmount);if(n<=0n||q<0n||t.accountBasis&&!ATTRIBUTED.has(t.accountBasis)&&String(t.sender).toLowerCase()!==String(t.account).toLowerCase()){unknown=true;continue;}
  if(t.side==='buy'){held+=n;cost+=q;invested+=q;}else if(t.side==='sell'){if(n>held){unknown=true;held=0n;cost=0n;continue;}const removed=held?cost*n/held:0n;held-=n;cost-=removed;realized+=q-removed;received+=q;}
 }
 const actual=units(balance),spot=units(typeof price==='string'&&/^\d+\.\d+$/.test(price)?price.replace(/(\.\d{18})\d+$/, '$1'):price),total=units(supply);if(actual!==held)unknown=true;
 const value=actual*spot/10n**18n,average=held?cost*10n**18n/held:0n,pnl=value-cost;
 // Lifetime return uses gross buys as its denominator, including lots already sold.
 const net=realized+pnl;
 return {receivedQuote:unknown?null:formatUnits(received,18),investedQuote:unknown?null:formatUnits(invested,18),
   totalQuote:unknown?null:formatUnits(net,18),totalPercent:!unknown&&invested?formatUnits((net*10000n+(net<0n?-1n:1n)*invested/2n)/invested,2):null,
   spotQuote:formatUnits(spot,18),balance:String(balance),supplyShare:total?formatUnits(actual*10n**18n/total,18):null,valueQuote:formatUnits(value,18),basisKnown:!unknown&&held>0n,averageEntryPrice:!unknown&&held?formatUnits(average,18):null,entryMarketCapQuote:!unknown&&held?formatUnits(average*total/10n**18n,18):null,costQuote:!unknown&&held?formatUnits(cost,18):null,unrealizedQuote:!unknown&&held?formatUnits(pnl,18):null,unrealizedPercent:!unknown&&cost?formatUnits(pnl*10000n/cost,2):null,realizedQuote:!unknown?formatUnits(realized,18):null,reason:unknown?'Transfers, incomplete history or router execution prevent a reliable cost basis.':held?'Weighted-average indexed execution cost; network gas excluded.':'No open position.'};
}
