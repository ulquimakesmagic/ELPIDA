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
      if(op==='identity/status'||op.startsWith('terminal?'))return {};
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
  const menu=profile.root.querySelector('.profile-options');
  const filter=value=>menu.children[value?chains.findIndex(n=>n.key===value)+1:0].click();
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
  assert.match(history.textContent,/delayed on Base/);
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

test('profile selector uses icons and names, and leaves the signing chain alone',async()=>{
  const {profile,history,calls}=setup(async()=>({rows:[{address:mint,balance:'2'}]}));
  await settle();
  const trigger=profile.root.querySelector('.profile-filter-button');
  const options=profile.root.querySelector('.profile-options');
  trigger.click();
  assert.equal(options.hidden,false);
  assert.equal(options.querySelectorAll('img').length,2);
  assert.match(options.textContent,/All chainsBaseRobinhood Chain/);
  options.children[2].click();
  assert.equal(options.hidden,true);
  assert.match(trigger.textContent,/Robinhood Chain/);
  assert.equal(trigger.querySelector('img').getAttribute('src'),'/assets/chains/robinhood.png');
  assert.doesNotMatch(history.textContent,/BSE/);
  assert.equal(calls.length,2);
  profile.dispose();
});

test('time windows retain starting balances, combine price changes and avoid fabricated USD',async()=>{
  const {portfolioSeries}=await import('../apps/web/wallet-portfolio.mjs');
  const items=[{points:[[1,2],[60000,4]],rate:5},{points:[[70000,3],[80000,1]],rate:2}];
  assert.deepEqual(portfolioSeries(items,1,100000),[[13600,10],[60000,20],[70000,26],[80000,22],[100000,22]]);
  assert.deepEqual(portfolioSeries(items,1,200000),[[113600,22],[200000,22]]);
  assert.deepEqual(portfolioSeries([{points:[[1,2]],rate:null}],0,100),[]);
});

test('signed out personal profile offers a connection without reading an arbitrary address',()=>{
  let chosen;
  const {root}=walletProfile({networkByKey:()=>base,openWalletDialog:n=>{chosen=n;}},{},{personal:true,chain:base.key});
  root.querySelector('button').click();
  assert.equal(chosen,base);
});

test('partial readings recover automatically without polling healthy chains or dropping saved rows',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  let reads=0;
  const {history,calls,profile}=setup(async(op,{network})=>{
    if(network===base.key&&++reads===2)throw Error('retrying');
    return {partial:network===base.key&&reads===1,rows:[{address:mint,balance:1}]};
  });
  await flush();
  assert.match(history.textContent,/Retry delayed chains/);
  t.mock.timers.tick(6000);await flush();
  assert.match(history.textContent,/Unavailable on Base/);
  assert.match(history.textContent,/BSE/);
  t.mock.timers.tick(15000);await flush();
  assert.doesNotMatch(history.textContent,/partial|delayed|Unavailable/);
  assert.equal(reads,3);
  assert.equal(calls.filter(([,args])=>args.network===rh.key).length,1);
  profile.dispose();
});

test('profile retry timers respect the selected chain and stop after leaving the page',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const flush=()=>new Promise(resolve=>setImmediate(resolve));
  const {history,calls,profile,filter}=setup(async(op,{network})=>({partial:network===base.key,rows:[]}));
  await flush();
  history.querySelector('button').click();await flush();
  assert.equal(calls.length,3);
  filter(rh.key);
  t.mock.timers.tick(6000);await flush();
  assert.equal(calls.length,3);
  filter(base.key);
  history.querySelector('button').click();await flush();
  profile.dispose();
  t.mock.timers.tick(6000);await flush();
  assert.equal(calls.length,4);
});

test('an expanded fee panel retries a failed read once and keeps manual recovery available',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let reads=0;
  const {history,profile,tab}=setup(async op=>{
    if(!op.startsWith('creator-fees?'))return {rows:[]};
    if(++reads<3)throw Error('index behind');
    return {status:'ready',assets:[{amount:'5',symbol:'ETH'}]};
  });
  profile.root.connected=true;
  tab('Creator fees');
  const panel=history.querySelector('details');
  await panel.ontoggle();
  t.mock.timers.tick(8000);await new Promise(resolve=>setImmediate(resolve));
  t.mock.timers.tick(8000);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(reads,2);
  panel.querySelector('button').click();await new Promise(resolve=>setImmediate(resolve));
  assert.match(panel.textContent,/5 ETH/);
  profile.dispose();
});

test('native ETH is counted per network and one failed RPC leaves token rows and other chains visible',async()=>{
  base.nativeCurrency=rh.nativeCurrency={symbol:'ETH',decimals:18};
  let profile;
  try{
    const view=setup((op,{network})=>{
      if(op==='identity/native'){
        if(network===rh.key)throw Error('offline');
        return {symbol:'ETH',balance:'0.5',usd:3000};
      }
      return {rows:[{address:mint,balance:1}]};
    });
    profile=view.profile;
    await settle();
    assert.equal(view.history.querySelector('.wallet-value').textContent,'$1,512.00');
    assert.match(view.history.textContent,/0.5 ETH/);
    assert.match(view.history.textContent,/Retry native balances/);
    assert.equal(view.history.querySelectorAll('.native-tile').length,2);
    view.filter(base.key);
    assert.equal(view.history.querySelector('.wallet-value').textContent,'$1,506.00');
    assert.doesNotMatch(view.history.textContent,/Retry native balances/);
  }finally{profile?.dispose();delete base.nativeCurrency;delete rh.nativeCurrency;}
});
