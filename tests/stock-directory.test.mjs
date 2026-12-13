import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {swapTokens} from '../apps/api/swap.mjs';
import './helpers/browser-modules.mjs';
import {installFakeDom,settle} from './helpers/fake-dom.mjs';
const {renderSwap}=await import('../apps/web/swap-view.mjs');
const {stockDirectory}=await import('../apps/web/stock-picker.mjs');
import {setStockRegion} from '../packages/core/pairs.mjs';

installFakeDom();
const stocks=key=>JSON.parse(readFileSync(new URL('../config/stocks/'+key+'.json',import.meta.url),'utf8'));
for(const [key,symbols] of [
  ['base-mainnet',['AMDc','ANTc','CRCLc','INTCc','NFLXc','NOWc','ORCLc','PLTRc']],
  ['robinhood-mainnet',['DELL','SGOV','USAR']]
])test(key+' lists every paired stock for buying and selling, excluding swap-only entries',()=>{
  const list=stocks(key);
  const extra={address:'0x'+'d'.repeat(40),symbol:'XYZon',decimals:18};
  const tokens=swapTokens({key},list,{tokens:[extra]});
  assert.ok(tokens.some(t=>t.symbol===extra.symbol));
  const picks=[];
  const box=stockDirectory(tokens,key,(token,side)=>picks.push([token.address,side]));
  box.open=true;box.dispatchEvent(new Event('toggle'));
  assert.equal(box.querySelectorAll('.swap-stock-row').length,list.stocks.length);
  assert.doesNotMatch(box.textContent,/XYZon/);
  const input=box.querySelector('input');
  for(const symbol of symbols){
    input.value=symbol==='AMDc'?'advanced micro':symbol.toLowerCase();
    input.dispatchEvent(new Event('input'));
    const row=box.querySelector('.swap-stock-row');
    assert.equal(row.querySelector('strong').textContent,symbol);
    if(symbol==='SGOV')assert.match(row.textContent,/ETF/);
    for(const b of row.querySelectorAll('button'))b.click();
    const {address}=list.stocks.find(s=>s.symbol===symbol);
    assert.deepEqual(picks.splice(0),[[address,'receive'],[address,'pay']]);
  }
});

test('Swap updates receive and pay labels, clears old amounts and respects region restrictions',async t=>{
  const net={key:'base-mainnet',mainnet:true,name:'Base',usd:{usdc:'0x'+'3'.repeat(40)}};
  const tokens=swapTokens(net,stocks(net.key));
  const requests=[];
  t.mock.method(globalThis,'fetch',async url=>{
    requests.push(url);
    return Response.json({available:true,tokens});
  });
  t.after(()=>setStockRegion({allowed:true}));
  const {root}=renderSwap({wallet:{net},walletButtons:()=>[]});
  await settle();
  const box=root.querySelector('.swap-stocks');
  box.open=true;box.dispatchEvent(new Event('toggle'));
  const pick=label=>box.querySelectorAll('button').find(b=>b.getAttribute('aria-label')===label).click();
  const labels=()=>root.querySelectorAll('.stock-select-trigger').map(el=>el.querySelector('strong').textContent);
  const amount=root.querySelector('.swap-amount');
  amount.value='0.123';amount.dispatchEvent(new Event('input'));
  setStockRegion({allowed:false,reason:'Stock pairs unavailable here.'});
  pick('Buy ANTc');
  assert.deepEqual(labels(),['ETH','ANTc']);
  assert.match(root.textContent,/Stock pairs unavailable here/);
  assert.equal(root.querySelector('.swap-amount').value,'0.123');
  pick('Sell ANTc');
  assert.deepEqual(labels(),['ANTc','ETH']);
  assert.equal(root.querySelector('.swap-amount').value,'');
  await settle(500);
  assert.ok(requests.every(url=>!url.includes('/quote?')));
});
