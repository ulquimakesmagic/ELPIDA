import {pricing,usdRate,short} from './ui.mjs';

export const labels={
  avatar:'Token logo',title:'Token name',ticker:'Ticker',identity:'Wallet name',percent:'Total return',
  total:'Total P&L',realized:'Realized P&L',unrealized:'Unrealized P&L',received:'Total received',
  entry:'Average entry',price:'Current price',balance:'Tokens held',value:'Position value',qr:'Token QR'
};
export const privateAmounts=['total','realized','unrealized','received','balance','value'];
const finite=n=>n!=null&&n!==''&&Number.isFinite(Number(n));
const sign=n=>n>0?'+':n<0?'−':'';
const decimal=n=>Math.abs(n).toLocaleString('en-US',Math.abs(n)<.01&&n!==0?
  {maximumSignificantDigits:5}:{minimumFractionDigits:2,maximumFractionDigits:Math.abs(n)<1?6:2});
export function bindPosition({token,network,identity,wallet,position:p,balance,href,manualCost},rate=usdRate(token)){
  const usd=rate>0&&Number.isFinite(rate);
  const cash=(n,signed=false)=>{
    if(!finite(n))return '—';
    const v=Number(n)*(usd?rate:1);
    return (signed?sign(v):'')+(usd?'$':'')+decimal(v)+(usd?'':' '+(token.quoteSymbol||network.nativeSymbol||'quote'));
  };
  const price=p?.spotQuote??pricing(token).price;
  const matched=p&&finite(p.balance)&&(balance==null||Number(balance)===Number(p.balance));
  const estimated=manualCost>0&&Number(balance??p?.balance)>0&&Number(price)>0&&Number.isFinite((price/manualCost-1)*100)&&Number.isFinite((price-manualCost)*Number(balance??p?.balance));
  const open=!estimated&&matched&&p.openOnly&&(p.basisKnown?p:p.tracked);
  const partial=!!(open&&p.tracked);
  if(open){
    p={...open,basisKnown:true,totalQuote:open.unrealizedQuote,totalPercent:open.unrealizedPercent};
  }
  if(estimated){
    const profit=(Number(price)-manualCost)*Number(balance??p?.balance);
    p={balance:balance??p?.balance,totalQuote:profit,unrealizedQuote:profit,averageEntryPrice:manualCost,totalPercent:(price/manualCost-1)*100};
  }
  const known=estimated||!!matched&&finite(p.totalQuote)&&(price>0||Number(p.balance)===0)&&(p.basisKnown||Number(p.balance)===0&&Number(p.investedQuote)>0);
  const percent=known&&finite(p.totalPercent)?Number(p.totalPercent):null;
  const held=open?.balance??balance??p?.balance;
  const values={title:token.name||token.symbol,ticker:'$'+token.symbol,identity:identity||short(wallet),
    percent:percent==null?'—':sign(percent)+decimal(percent)+'%',total:cash(known?p.totalQuote:null,true),
    realized:cash(known?p.realizedQuote:null,true),unrealized:cash(known?p.unrealizedQuote:null,true),
    received:cash(known?p.receivedQuote:null),entry:cash(known?p.averageEntryPrice:null),
    price:cash(price>0?price:null),balance:finite(held)?decimal(held):'—',
    value:cash(price>0&&finite(held)?Number(held)*price:null)};
  const test=!network.mainnet;
  const scope=estimated?'Manual cost • Open P&L • ':partial?'Tracked portion only • Open P&L • ':open?'Open P&L • ':'';
  // Plain numbers for the share cards (pnl-share.mjs), in dollars when a USD rate is known.
  const num=n=>finite(n)?Number(n)*(usd?rate:1):null;
  const numbers={usd,pnl:known?num(p.totalQuote):null,pct:percent,bought:known?num(p.investedQuote):null,
    sold:known?num(p.receivedQuote??0):null,hold:price>0&&finite(held)?num(Number(held)*price):null};
  return {values,numbers,known,estimated,openOnly:!!open,partial,negative:known&&Number(p.totalQuote)<0,network:network.name,href,
    note:(test?'TEST • NO VALUE    /    ':'')+scope+(usd?'Current USD rate':'Pair currency')+' • Gas excluded',
    date:new Date().toISOString().slice(0,16).replace('T',' ')+' UTC'};
}
