import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import './helpers/browser-modules.mjs';
import {EvmIndexer} from '../packages/indexer/evm-indexer.mjs';
import {SolanaIndexer} from '../packages/indexer/solana-indexer.mjs';
import {preferences,heikin,dateWindow,syncSeries,studyNames,chartCsv} from '../apps/web/chart-model.mjs';
import {vwap} from '../apps/web/chart-studies.mjs';
import {positionSummary,reconcileFills} from '../packages/core/position.mjs';
import {bindPosition} from '../apps/web/pnl-data.mjs';
import {preset,styles,ratios} from '../apps/web/pnl-templates.mjs';

test('new native chart opens on price only and remembers explicit studies',()=>{
  const p=preferences();
  assert.equal(p.basis,'price');
  assert.equal(p.mode,'area');
  for(const key of ['volume','marks',...Object.keys(studyNames)])assert.equal(p[key],false,key);
  const v=preferences({...p,volume:true,ma:true,theme:'invalid',thickness:89,Line:'red'});
  assert.equal(v.volume,true);assert.equal(v.ma,true);assert.equal(v.theme,'Neon');
  assert.equal(v.thickness,2);assert.equal(v.Line,p.Line);
  for(const days of [7,30,90,365]){
    const {start,interval}=dateWindow(days,0,1800000000);
    assert.equal(start,1800000000-days*86400);
    assert.ok(days*86400/interval<500);
  }
});
test('last candle updates preserve the chart unless earlier data changes',()=>{
  const calls=[],s={setData:()=>calls.push('set'),update:b=>calls.push(b.time)};
  const a={time:1,value:2},b={time:2,value:3};
  syncSeries(s,[a,b]);syncSeries(s,[a,b]);syncSeries(s,[a,{...b,value:4},{time:3,value:5}]);
  syncSeries(s,[b]);
  assert.deepEqual(calls,['set',2,3,'set']);
});
test('Heikin-Ashi leaves execution data unchanged and VWAP uses token amounts',()=>{
  const candles=[{time:1,open:4,close:8,high:12,low:4},{time:2,open:10,close:12,low:9,high:13}];
  const ha=heikin(candles);
  assert.equal(ha[0].close,7);assert.equal(ha[1].open,6.5);assert.equal(ha[1].low,6.5);
  assert.equal(candles[1].low,9);
  assert.deepEqual(vwap([1,3,6].map((x,i)=>({tokenVolumeRaw:i+1,high:x,low:x,close:x})),2),[1,7/3,24/5]);
  assert.match(chartCsv({bars:[{...candles[0],timestamp:1,volume:22,buy:12,sell:10,trades:3}]},2,'price'),/T00:00:01.000Z,8,24,8,16,22,12,10,3/);
});
for(const [name,method] of [['EVM',EvmIndexer.prototype.computeCandles],['Solana',SolanaIndexer.prototype.candles]]){
  test(name+' custom 30 minute bars respect both boundaries and include directional volumes',()=>{
    const db=new DatabaseSync(':memory:');
    try{
      db.exec('CREATE TABLE trades(address TEXT,mint TEXT,height INT,slot INT,idx INT,timestamp INT,data TEXT)');
      for(const n of [1,2,3,4])db.prepare('INSERT INTO trades VALUES(?,?,?,?,?,?,?)').run('a','a',n,n,1,n,
        JSON.stringify({timestamp:n,side:n===2?'buy':'sell',priceQuote:String(n),quoteRaw:String(n),tokenRaw:'1'}));
      const [b]=method.call({db},'a',1800,500,3,2);
      assert.deepEqual([b.open,b.close,b.trades,b.buyQuoteRaw,b.sellQuoteRaw,b.quoteVolumeRaw],['2','3',2,'2','3','5']);
    }finally{db.close();}
  });
}
test('a router fill requires matching signed token movement and an exact balance',()=>{
  const trade={side:'buy',tokenAmount:'2',quoteAmount:'1',account:'owner',sender:'router',hash:'0xAB',
    accountBasis:'transaction sender; trade went through another router'};
  const move=(tx,from,to,n)=>({tx,data:JSON.stringify({args:[from,to,String(BigInt(n)*10n**18n)]})});
  const fill=move('0xab','pool','owner',2);
  const summary=(events,balance='2')=>positionSummary({...reconcileFills([trade],events,'owner'),balance,supply:100,price:1});
  assert.equal(summary([fill,move('x','owner','owner',1),move('y','pool','owner',0)]).totalPercent,'100.0');
  for(const events of [[],[move('0xab','owner','pool',2)],[fill,move('x','pool','owner',1)],[move('0xab','pool','owner',1)]]){
    assert.equal(summary(events).basisKnown,false);
  }
  assert.equal(summary([fill],'3').basisKnown,false);
});
test('manual entry is an explicit open-only estimate, and price is never the headline',()=>{
  const args={network:{mainnet:true},wallet:'owner',token:{name:'Test',symbol:'T',spotPrice:3,supply:100},balance:2};
  const estimated=bindPosition({...args,manualCost:2},1);
  assert.equal(estimated.values.percent,'+50.00%');assert.equal(estimated.values.total,'+$2.00');
  assert.equal(estimated.values.realized,'—');assert.match(estimated.note,/Manual cost/);
  for(const data of [estimated,bindPosition(args,1)])for(const ratio of Object.values(ratios))for(const i of styles.keys()){
    const layers=preset(i,ratio,data).layers;
    const layer=k=>layers.find(l=>l.id===k);
    assert.ok(layer('total').size>layer('price').size);
    assert.ok(layer('identity').size>layer('price').size);
    assert.equal(layer('percent').show,true);
  }
});
