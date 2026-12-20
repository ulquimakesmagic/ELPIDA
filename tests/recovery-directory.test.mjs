import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../ops/cloudflare/recovery-directory.js';

test('partial standby is isolated, read-only, and fails back on primary readiness',async t=>{
  let primary=false, mode='mainnet',keeper=false;
  const calls=[];
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const u=new URL(input.url??input);
    calls.push([u.host,u.pathname,input.method||'GET']);
    if(u.host==='elpida.fun')return u.pathname==='/ready'?Response.json({ready:primary}):new Response('oracle');
    assert.equal(init.headers,undefined);
    if(u.pathname==='/ready')return Response.json({ready:false,keeper:{enabled:keeper}},{status:503});
    if(u.pathname==='/health')return Response.json({status:'ok',mode});
    if(u.pathname==='/api/public/status')return Response.json({networks:{}});
    return Response.json([{address:'0x'+'1'.repeat(40),name:'<script>',symbol:'TEST'},
      {address:'bad',name:'invalid token'},{address:'0x'+'2'.repeat(40),hidden:true,name:'hidden token'}]);
  });
  const get=(path='/',method='GET')=>worker.fetch(new Request('https://elpida.fun'+path,{method,headers:{cookie:'sid=test',accept:'text/html'}}));
  const r=await get('/?wallet=private');
  assert.equal(r.status,200);
  assert.equal(r.headers.get('x-elpida-origin'),'standby-directory');
  const html=await r.text();
  assert.match(html,/&lt;script&gt;/);
  assert.doesNotMatch(html,/<script>|hidden token|invalid token|private/);
  for(const path of ['/ready','/health','/api/config','/api/public/tokens'])assert.equal((await get(path)).status,503);
  assert.equal((await get('/api/swap/build','POST')).status,503);
  assert.ok(calls.every(c=>c[2]==='GET'));
  mode='simulation';assert.equal((await get()).status,503);
  mode='mainnet';keeper=true;assert.equal((await get()).status,503);
  primary=true;assert.equal(await (await get()).text(),'oracle');
  assert.equal(await (await get('/api/swap/build','POST')).text(),'oracle');
  assert.equal(calls.filter(c=>c[2]==='POST').length,1);
});
