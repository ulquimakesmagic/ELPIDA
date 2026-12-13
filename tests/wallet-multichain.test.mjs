import test from 'node:test';
import assert from 'node:assert/strict';
import './helpers/browser-modules.mjs';
import {installFakeDom,settle} from './helpers/fake-dom.mjs';
const {walletProfile}=await import('../apps/web/wallet-profile.mjs');

installFakeDom();
globalThis.requestAnimationFrame=fn=>fn();
const owner='0x'+'a'.repeat(40),mint='0x'+'b'.repeat(40);
const base={key:'base-mainnet',name:'Base'},rh={key:'robinhood-mainnet',name:'Robinhood Chain'};
const sol={key:'solana-mainnet',name:'Solana',kind:'solana'};
const chains=[base,rh,sol];
function setup(read,chain=base,address=owner){
  const calls=[];
  const ctx={mode:'testnet',wallet:{net:chain},networkByKey:key=>chains.find(n=>n.key===key),
    api:async(op,args)=>{
      if(op==='identity/status')return {};
      calls.push([op,args]);
      return read(op,args);
    }};
  const tokens=chains.map((n,i)=>({network:n.key,creator:address,address:mint,
    symbol:['BSE','RHD','SOL'][i],name:n.name,created:i+1,spotPrice:2,usdReference:{usd:3},supply:1000,sold:1}));
  const source={tokens:()=>[...tokens,{...tokens[0],symbol:'SECRET',hidden:true}],networks:()=>chains,
    tokenHref:t=>'#/'+t.network+'/'+t.address,errors:()=>[]};
  const profile=walletProfile(ctx,source,{chain:chain.key,address});
  profile.update();
  const tab=name=>profile.root.querySelectorAll('.wallet-tabs')[0].children.find(c=>c.textContent===name).click();
  const history=profile.root.querySelector('.wallet-history');
  const select=profile.root.querySelector('select');
  const filter=value=>{select.value=value;select.dispatchEvent(new Event('change'));};
  return {profile,history,tab,filter,calls};
}

test('same contract address on two networks keeps distinct prices, links, launches and fee ledgers',async()=>{
  const {history,tab,filter,calls}=setup(async(op,{network}={})=>{
    if(op.startsWith('creator-fees?'))return {status:'ready',assets:[{symbol:'ETH',amount:op.includes(base.key)?'5':'7'}]};
    if(op==='identity/activity')return {rows:[{token:mint,timestamp:network===base.key?200:300,side:'buy',tokenAmount:1}]};
    return {rows:[{address:mint,balance:network===base.key?2:1}]};
  });
  await settle();
  assert.deepEqual(calls.map(([,a])=>a.network),[base.key,rh.key]);
  assert.match(history.textContent,/\$18\.00/);
  assert.deepEqual(history.querySelectorAll('.wallet-row-link').map(a=>a.getAttribute('href')),['#/'+base.key+'/'+mint,'#/'+rh.key+'/'+mint]);
  tab('Activity');await settle();
  assert.match(history.querySelector('.wallet-row-link').textContent,/RHD/);
  filter(base.key);
  assert.doesNotMatch(history.textContent,/RHD/);
  tab('Launches');
  assert.match(history.textContent,/BSE/);
  assert.doesNotMatch(history.textContent,/RHD|SECRET/);
  filter('');
  assert.match(history.textContent,/RHD/);
  tab('Creator fees');
  const ledgers=history.querySelectorAll('details');
  assert.equal(ledgers.length,2);
  for(const panel of ledgers){assert.equal(panel.open,true);await panel.ontoggle();}
  assert.match(ledgers[0].textContent,/7 ETH/);
  assert.match(ledgers[1].textContent,/5 ETH/);
  tab('Holdings');assert.equal(calls.length,6);
});

test('missing chains are flagged, recover independently and never hide a successful chain',async()=>{
  let retry=false;
  const {history,calls}=setup(async(op,{network})=>{
    if(network===rh.key&&!retry)throw Error('offline');
    return {partial:network===base.key,rows:[{address:mint,balance:1}]};
  });
  await settle();
  assert.match(history.textContent,/Unavailable on Robinhood Chain/);
  assert.match(history.textContent,/Incomplete index or listings on Base/);
  assert.match(history.textContent,/BSE/);
  retry=true;history.querySelector('button').click();await settle();
  assert.equal(calls.length,3);
  assert.match(history.textContent,/RHD/);
  assert.doesNotMatch(history.textContent,/Unavailable/);
});

test('Solana keeps its own address and late holdings cannot overwrite activity',async()=>{
  let finish;
  const wallet='Ab'.repeat(20);
  const {history,tab,calls}=setup(op=>op==='identity/activity'?{rows:[]}:new Promise(r=>{finish=r;}),sol,wallet);
  tab('Activity');await settle();
  finish({rows:[{address:mint,balance:1}]});await settle();
  assert.match(history.textContent,/Recent trades/);
  assert.equal(history.querySelectorAll('.wallet-row-link').length,0);
  assert.deepEqual(calls.map(([,a])=>a),Array(2).fill({network:sol.key,wallet}));
});
