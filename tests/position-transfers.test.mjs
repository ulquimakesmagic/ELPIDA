import test from 'node:test';
import assert from 'node:assert/strict';
import './helpers/browser-modules.mjs';
import {positionSummary,reconcileFills} from '../packages/core/position.mjs';
import {bindPosition} from '../apps/web/pnl-data.mjs';

const trade=(hash,side,tokenAmount,quoteAmount)=>({hash,side,tokenAmount,quoteAmount,account:'wallet',accountBasis:'Elpida router'});
const buy=trade('buy','buy',100,200),sell=trade('sell','sell',50,150);
function event(tx,amount){
  const pair=amount>0?['other','wallet']:['wallet','other'];
  return {tx,data:JSON.stringify({args:[...pair,String(BigInt(Math.abs(amount))*10n**18n)]})};
}
function position(trades,changes,balance,price=3){
  const matched=reconcileFills(trades,changes.map(([hash,n])=>event(hash,n)),'wallet');
  return positionSummary({...matched,balance,price,supply:1000});
}
const card=(p,opts={})=>bindPosition({position:p,network:{mainnet:true},identity:'@example',token:{symbol:'T'},...opts},1);

test('outgoing transfers remove weighted cost without fabricating sale proceeds',()=>{
  const p=position([buy],[['buy',100],['out',-40]],60);
  assert.equal(p.basisKnown,true);
  assert.equal(p.costQuote,'120.0');
  assert.equal(p.averageEntryPrice,'2.0');
  assert.equal(p.unrealizedQuote,'60.0');
  assert.equal(p.receivedQuote,null);
  assert.equal(p.realizedQuote,null);
  assert.equal(p.totalQuote,null);
  const data=card(p);
  assert.equal(data.values.percent,'+50.00%');
  assert.equal(data.values.total,'+$60.00');
  assert.match(data.note,/Open P&L/);
  assert.equal(data.partial,false);
});

test('mixed holdings isolate open P&L and label the covered share on exported cards',()=>{
  const p=position([buy,sell],[['buy',100],['in',100],['out',-50],['sell',-50]],100);
  assert.equal(p.basisKnown,false);
  assert.equal(p.unrealizedQuote,null);
  assert.equal(p.realizedQuote,null);
  assert.equal(p.valueQuote,'300.0');
  assert.equal(p.unpricedBalance,'50.0');
  assert.equal(p.tracked.balance,'50.0');
  assert.equal(p.tracked.costQuote,'100.0');
  const data=card(p,{balance:'100'});
  assert.equal(data.values.total,'+$50.00');
  assert.equal(data.values.percent,'+50.00%');
  assert.equal(data.values.balance,'50.00');
  assert.equal(data.values.value,'$150.00');
  assert.equal(data.values.realized,'—');
  assert.equal(data.values.received,'—');
  assert.match(data.note,/Tracked portion only/);
  assert.equal(card(p,{balance:'90'}).known,false);
  const manual=card(p,{manualCost:4});
  assert.equal(manual.partial,false);
  assert.equal(manual.values.total,'−$100.00');
  assert.equal(manual.values.balance,'100.00');
  assert.match(manual.note,/Manual cost/);
});

test('transactions are replayed in log order and emptying the wallet clears unpriced lots',()=>{
  const later=trade('later','buy',10,40);
  const p=position([later,buy],[['in',100],['buy',100],['out',-200],['later',10]],10);
  assert.equal(p.basisKnown,true);
  assert.equal(p.averageEntryPrice,'4.0');
  assert.equal(p.unrealizedQuote,'-10.0');
  assert.equal(p.realizedQuote,null);
});

test('deposits alone, missing fills, mixed directions and mismatched balances stay unpriced',()=>{
  for(const p of [
    position([],[['in',100]],100),
    position([buy],[['in',100]],100),
    position([buy],[['buy',120],['buy',-20]],100),
    position([buy],[['buy',90],['in',10]],100),
    position([buy],[['buy',100],['out',-10]],99),
    position([buy],[['buy',100],['in',10]],110,0),
    position([buy],[['out',-10],['buy',100]],90),
  ]){
    assert.equal(p.basisKnown,false);
    assert.ok(!p.tracked);
    assert.equal(card(p).known,false);
  }
});
