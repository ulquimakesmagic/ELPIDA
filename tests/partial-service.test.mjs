import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../ops/cloudflare/partial-service.js';

test('standby isolates networks, checks each submission and never replays writes', async t=>{
  const site='https://elpida.fun', network='base-mainnet', old=globalThis.fetch;
  t.after(()=>{globalThis.fetch=old;});
  const now=new Date().toISOString(), net={lag:0,stale:false,lastSuccess:now,indexedThrough:now};
  const legacy={...net}, keeper={enabled:false};
  let failover;
  let primary=false, calls=0, last;
  globalThis.fetch=async (url,opts)=>{
    if(url instanceof Request){calls++;return new Response('Oracle');}
    if(url===site+'/ready')return Response.json({ready:primary});
    assert.equal(new URL(url).hostname,'elpida-staging.go.altare.global');
    switch(new URL(url).pathname){
      case '/health':return Response.json({status:'ok',mode:'mainnet'});
      case '/ready':return Response.json({keeper,failover,networks:[{network,enabled:true,fresh:true}]},{status:503});
      case '/api/public/status':return Response.json({networks:{[network]:{...net,legacy:[legacy]}}});
      case '/api/config':return Response.json({siteMode:'mainnet',testnets:[network,'bnb-mainnet'].map(key=>({key,enabled:true,mainnet:true,chainId:8453,v2:{shared:{factory:'factory'}}})),solana:{enabled:true}});
      default:calls++;last=opts;return Response.json({});
    }
  };
  const get=path=>worker.fetch(new Request(site+'/api/'+path));
  const post=(path,key=network,origin=site)=>{
    const body=JSON.stringify({network:key});
    return worker.fetch(new Request(site+'/api/'+path,{method:'POST',body,headers:{origin,'content-type':'application/json','content-length':String(body.length),'x-elpida-token':'test','x-elpida-upload-nonce':'proof',cookie:'other=ignored; elpida_upload='+'a'.repeat(64)}}));
  };
  const config=await (await get('config')).json();
  assert.deepEqual(config.testnets.map(n=>n.key),[network]);
  assert.equal(config.solana.disabled,true);
  assert.equal(config.stockRegion.allowed,false);
  for(const key of ['bnb-mainnet','solana-mainnet']){
    assert.equal((await post('metadata/stage',key)).status,503);
    assert.equal((await get('public/swap/quote?network='+key)).status,503);
  }
  assert.equal((await post('admin')).status,503);
  assert.equal((await post('identity/save')).status,503);
  assert.equal((await post('swap/build',network,'https://example.org')).status,403);
  legacy.stale=true;
  assert.equal((await post('swap/build')).status,503);
  legacy.stale=false;
  net.indexedThrough=new Date(0).toISOString();
  assert.equal((await post('metadata/stage')).status,503);
  net.indexedThrough=now;
  keeper.enabled=true;
  assert.equal((await post('swap/build')).status,503);
  // With its keeper on, Altare is used only while it says the lock is required and not held: it can pay no one (26 Dec 2026).
  failover={required:true,active:true};
  assert.equal((await post('swap/build')).status,503);
  failover={required:false,active:false};
  assert.equal((await post('swap/build')).status,503);
  failover={required:true,active:false};
  assert.deepEqual((await (await get('config')).json()).testnets.map(n=>n.key),[network]);
  failover=undefined;keeper.enabled=false;
  assert.equal(calls,0);
  assert.equal((await post('metadata/stage')).status,200);
  assert.equal(last.headers.get('cookie'),'elpida_upload='+'a'.repeat(64));
  assert.equal(last.headers.get('x-elpida-upload-nonce'),'proof');
  assert.equal((await post('swap/build')).status,200);
  assert.equal(last.headers.has('cookie'),false);
  primary=true;
  assert.equal(await (await post('swap/build')).text(),'Oracle');
  assert.equal(calls,3);
});
test('LaunchLab freshness is independent of BNB and EVM, with gated RPC and no replay',async t=>{
  const old=globalThis.fetch,site='https://elpida.fun',key='solana-mainnet';
  t.after(()=>{globalThis.fetch=old});
  const platformId='FZ6ZiEtBfCjK6i4rXyaqJUCEnkuBsYdW3xz6p55PM5QB';
  const programId='LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj';
  const net={network:key,enabled:true,tokens:4,launchlabPlatform:platformId,lastSuccess:new Date().toISOString(),phaseErrors:{}};
  const cfg={key,mainnet:true,enabled:true,cluster:'mainnet',rpcUrl:'/api/solana-rpc',launchlab:{platformId,programId}};
  let calls=0;
  globalThis.fetch=async url=>{
    if(url===site+'/ready')return Response.json({ready:false});
    switch(new URL(url).pathname){
      case '/health':return Response.json({status:'ok',mode:'mainnet'});
      case '/ready':return Response.json({keeper:{enabled:false},networks:[]},{status:503});
      case '/api/public/status':return Response.json({networks:{[key]:net}});
      case '/api/config':return Response.json({siteMode:'mainnet',testnets:[],solana:cfg});
      default:calls++;return Response.json({});
    }
  };
  const get=p=>worker.fetch(new Request(site+'/api/'+p));
  const post=(p,origin=site,body='{"method":"getSlot"}')=>worker.fetch(new Request(site+'/api/'+p,{method:'POST',body,
    headers:{origin,'content-type':'application/json','content-length':String(body.length)}}));
  assert.equal((await (await get('config')).json()).solana.enabled,true);
  assert.equal((await post('solana-rpc')).status,200);
  assert.equal((await post('solana-rpc','https://example.com')).status,403);
  assert.equal((await post('solana-swap/execute')).status,403);
  assert.equal((await get('public/tokens/'+platformId+'/trades?network='+key)).status,200);
  assert.equal((await get('public/tokens/'+platformId+'?network=bnb-mainnet')).status,503);
  assert.equal((await get('public/tokens?network=bnb-mainnet')).status,503);
  assert.equal((await get('public/solana-swap/order')).status,200);
  cfg.launchlab.platformId='wrong';
  assert.equal((await get('config')).status,503);
  net.phaseErrors={trades:'failure'};
  assert.equal((await post('solana-rpc')).status,503);
  net.phaseErrors={};net.lastSuccess=new Date(Date.now()-100000).toISOString();
  assert.equal((await get('public/solana-swap/order')).status,503);
  assert.equal(calls,3);
});

// 21 December 2026 (Malik: "ensure full functionality of the current mainnet site on Altare"): Analytics, the token
// page's creator fees and telemetry were refused; Ethereum flickered out on one failed read; BNB is served once fresh.
test('standby serves analytics and creator fees, keeps a chain through a transient read error, and serves BNB once fresh', async t => {
  const site='https://elpida.fun', old=globalThis.fetch;
  t.after(()=>{globalThis.fetch=old;});
  const now=()=>new Date().toISOString();
  const nets={'ethereum-mainnet':{lag:0,stale:false,lastSuccess:now(),indexedThrough:now()},'bnb-mainnet':{lag:4_000_000,stale:true,error:'Indexing unavailable; retrying.',errorCode:'SERVER_ERROR',lastSuccess:null,indexedThrough:new Date(0).toISOString()}};
  const legacy={'ethereum-mainnet':{lag:1,stale:false,lastSuccess:now(),indexedThrough:now()},'bnb-mainnet':{lag:1_000_000,stale:true,errorCode:'SERVER_ERROR',lastSuccess:null,indexedThrough:new Date(0).toISOString()}};
  const seen=[];
  globalThis.fetch=async (url,opts)=>{
    if(url instanceof Request)return new Response('Oracle');
    if(url===site+'/ready')return Response.json({ready:false});
    const path=new URL(url).pathname;
    switch(path){
      case '/health':return Response.json({status:'ok',mode:'mainnet'});
      case '/ready':return Response.json({keeper:{enabled:false},networks:Object.keys(nets).map(network=>({network,enabled:true,fresh:!nets[network].stale}))},{status:503});
      case '/api/public/status':return Response.json({networks:Object.fromEntries(Object.entries(nets).map(([k,v])=>[k,{...v,legacy:[legacy[k]]}]))});
      case '/api/config':return Response.json({siteMode:'mainnet',testnets:[['ethereum-mainnet',1],['bnb-mainnet',56]].map(([key,chainId])=>({key,enabled:true,mainnet:true,chainId,v2:{shared:{factory:'f'}}})),solana:{enabled:false}});
      default:seen.push(path+new URL(url).search);return Response.json({});
    }
  };
  const get=path=>worker.fetch(new Request(site+'/api/'+path));
  const keys=async()=>(await (await get('config')).json()).testnets.map(n=>n.key);
  assert.deepEqual(await keys(),['ethereum-mainnet'],'BNB stays hidden while it syncs');
  for(const p of ['public/analytics?period=7d&network=all','public/fees?period=all&network=all','public/analytics?period=7d&network=ethereum-mainnet','public/stream','public/analytics?period=30d','public/fees?period=30d','public/v2-rewards','public/v2-rewards/ewpr','creator-fees?network=ethereum-mainnet&token=0x'+'1'.repeat(40)])
    assert.equal((await get(p)).status,200,p);
  assert.equal((await get('creator-fees?network=bnb-mainnet&token=0x'+'1'.repeat(40))).status,503,'creator fees only for served chains');
  assert.equal((await get('creator-fees')).status,503,'creator fees must name a network');
  assert.equal((await get('public/analytics?period=7d&network=bnb-mainnet')).status,503,'one network: only a served one');
  const body=JSON.stringify({event:'view'});
  assert.notEqual((await worker.fetch(new Request(site+'/api/telemetry',{method:'POST',body,headers:{origin:site,'content-type':'application/json','content-length':String(body.length),'x-elpida-token':'t'}}))).status,403);
  // One failed read right after a success: Ethereum stays. A lasting error (no success for 45 s) hides it.
  Object.assign(legacy['ethereum-mainnet'],{stale:true,error:'Indexing unavailable; retrying.',errorCode:'SERVER_ERROR'});
  await new Promise(r=>setTimeout(r,8100)); // the Worker caches its routing decision for 8 seconds
  assert.deepEqual(await keys(),['ethereum-mainnet']);
  legacy['ethereum-mainnet'].lastSuccess=new Date(Date.now()-60_000).toISOString();
  await new Promise(r=>setTimeout(r,8100));
  assert.equal((await get('config')).status,503,'no chain left to serve');
  // BNB caught up: served like the rest.
  Object.assign(legacy['ethereum-mainnet'],{stale:false,error:null,errorCode:null,lastSuccess:now()});
  for(const e of [nets['bnb-mainnet'],legacy['bnb-mainnet']])Object.assign(e,{lag:0,stale:false,error:null,errorCode:null,lastSuccess:now(),indexedThrough:now()});
  await new Promise(r=>setTimeout(r,8100));
  assert.deepEqual(await keys(),['ethereum-mainnet','bnb-mainnet']);
});
