import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../ops/cloudflare/partial-service.js';

test('standby isolates networks, checks each submission and never replays writes', async t=>{
  const site='https://elpida.fun', network='base-mainnet', old=globalThis.fetch;
  t.after(()=>{globalThis.fetch=old;});
  const now=new Date().toISOString(), net={lag:0,stale:false,lastSuccess:now,indexedThrough:now};
  const legacy={...net}, keeper={enabled:false};
  let primary=false, calls=0, last;
  globalThis.fetch=async (url,opts)=>{
    if(url instanceof Request){calls++;return new Response('Oracle');}
    if(url===site+'/ready')return Response.json({ready:primary});
    assert.equal(new URL(url).hostname,'elpida-staging.go.altare.global');
    switch(new URL(url).pathname){
      case '/health':return Response.json({status:'ok',mode:'mainnet'});
      case '/ready':return Response.json({keeper,networks:[{network,enabled:true,fresh:true}]},{status:503});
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
  keeper.enabled=false;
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
