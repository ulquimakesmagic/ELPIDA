import test from 'node:test';
import assert from 'node:assert/strict';
import './helpers/browser-modules.mjs';
import {installFakeDom} from './helpers/fake-dom.mjs';
import {positionSummary} from '../packages/core/position.mjs';
import {protocolAnalytics} from '../apps/api/protocol-analytics.mjs';
import {feeAnalytics} from '../apps/api/fee-analytics.mjs';
import {bindPosition,privateAmounts} from '../apps/web/pnl-data.mjs';
import {styles,ratios,preset} from '../apps/web/pnl-templates.mjs';
import {history,hit,bounds,reorder} from '../apps/web/pnl-layers.mjs';
import {nearest,smoothPath,performanceChart} from '../apps/web/performance.mjs';

const token={name:'Example',symbol:'EX',quoteSymbol:'USDC',spotPrice:3.4};
const network={name:'Test chain',mainnet:false};
const trades=[{side:'buy',tokenAmount:'1000',quoteAmount:'2000'},{side:'sell',tokenAmount:'300',quoteAmount:'1200'}];
const position=positionSummary({trades,balance:'700',price:3.4,supply:'1000000'});
const input={token,network,identity:'@tester',position};
const data=bindPosition(input,1);

test('realized plus open P&L uses proceeds and all buys, including partial sells',()=>{
  assert.equal(position.totalPercent,'79.0');
  assert.equal(position.totalQuote,'1580.0');
  assert.equal(position.investedQuote,'2000.0');
  assert.equal(data.values.received,'$1,200.00');
  assert.equal(data.values.realized,'+$600.00');
  assert.equal(data.values.unrealized,'+$980.00');
  assert.equal(data.values.total,'+$1,580.00');
  assert.match(data.note,/TEST/);
  assert.equal(bindPosition(input,null).values.price,'3.40 USDC');
  const small=positionSummary({trades,balance:'700',price:.0000012345678912345678,supply:'1000000'});
  assert.ok(Number(small.spotQuote)>0);
});
test('unmatched balances and transfers never get a made-up return',()=>{
  const unknown=positionSummary({trades,balance:'700',price:3.4,supply:'1000000',untrackedTransfers:true});
  for(const v of [bindPosition({...input,balance:'1'},1),bindPosition({...input,position:unknown},1)]){
    for(const key of ['total','percent','realized','unrealized','received'])assert.equal(v.values[key],'—');
    assert.equal(v.known,false);
  }
  const sold=positionSummary({trades:[trades[0],{side:'sell',tokenAmount:'1000',quoteAmount:'900'}],balance:'0',price:1,supply:'1000000'});
  const result=bindPosition({...input,position:sold},1);
  assert.equal(result.values.total,'−$1,100.00');
  assert.equal(result.values.percent,'−55.00%');
});
test('all presets fit social formats and hide identity and absolute amounts by default',()=>{
  for(const [i] of styles.entries())for(const ratio of Object.values(ratios)){
    const model=preset(i,ratio,data);
    assert.equal(JSON.stringify(model).includes('@tester'),false);
    for(const layer of model.layers){
      assert.ok(layer.x>=0&&layer.y>=0&&layer.x+layer.w<=1&&layer.y+layer.h<=1,layer.id);
      if([...privateAmounts,'identity'].includes(layer.id))assert.equal(layer.show,false);
    }
  }
});
test('layer picking follows stacking, excludes hidden layers and supports undo and branching',()=>{
  const layers=['a','b'].map(id=>({id,x:.1,y:.1,w:.4,h:.5,show:true}));
  const undo=history(layers);
  assert.equal(hit(layers,.25,.25).id,'b');
  reorder(layers,'b',-1);
  assert.equal(hit(layers,.25,.25).id,'a');
  undo.push(layers);
  layers[1].show=false;
  assert.equal(hit(layers,.25,.25).id,'b');
  assert.equal(undo.move(-1)[0].id,'a');
  assert.equal(undo.move(1)[0].id,'b');
  undo.move(-1);undo.push(layers);
  assert.equal(undo.canRedo,false);
  assert.equal(bounds({...layers[0],x:3}).x,.6);
});
test('chart selects actual samples with uneven timestamps and smooths without overshooting',()=>{
  const points=[[0,0],[1,40],[10,0]];
  assert.equal(nearest(points,4),1);assert.equal(nearest(points,7),2);
  assert.match(smoothPath(points),/40 1 40 C4 40/);
  assert.doesNotMatch(smoothPath([[0,0],[0,0],[10,0]]),/Infinity|NaN/);
  installFakeDom();
  const external=document.createElement('strong');
  const c=performanceChart({points,label:'Value',external});
  const field=c.querySelector('.perf-field');
  field.listeners.keydown[0]({key:'ArrowLeft',preventDefault(){}});
  assert.equal(external.textContent,'$40.00');
  field.dispatchEvent(new Event('blur'));
  assert.equal(external.textContent,'$0.00');
});
test('90-day analytics and fees use the same daily buckets',()=>{
  const args={sources:[],prices:{},now:2000000000,period:'90d'};
  const series=protocolAnalytics(args).series,fees=feeAnalytics(args);
  assert.equal(series.length,91);
  assert.deepEqual(fees.mainnet.series.map(b=>b.timestamp),series.map(b=>b.timestamp));
});
