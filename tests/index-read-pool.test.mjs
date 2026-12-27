import test from 'node:test';
import assert from 'node:assert/strict';
import { IndexReadPool,indexPools } from '../apps/api/index-read-pool.mjs';

const net={chainId:1,rpcUrl:'https://second.example'};
const env={ELPIDA_INDEX_ARCHIVE_1:'https://first.example,https://second.example',ELPIDA_INDEX_RPC_1:'https://logs.example'};
function mock(t,fn,network=net,config=env){
  const pool=new IndexReadPool(network,config,async(url,init)=>{
    const {id,method,params}=JSON.parse(init.body);
    const result=fn(new URL(url).hostname,method,params);
    return result instanceof Response ? result : Response.json({jsonrpc:'2.0',id,result});
  });
  t.after(()=>pool.destroy());
  return pool;
}
test('archives expand only trusted Alchemy paths, never log credentials',()=>{
  const pools=indexPools(net,{ELPIDA_INDEX_ARCHIVE_1:'https://eth-mainnet.g.alchemy.com/v2/firstkey',ALCHEMY_API_KEYS:'firstkey,secondkey'});
  assert.equal(pools.state.length,3);
  assert.throws(()=>indexPools(net,{ELPIDA_INDEX_ARCHIVE_1:'http://example.org'}),/Unsafe/);
});
test('refused state reads rotate immediately and do not change log selection',async t=>{
  const seen=[];
  const p=mock(t,(host,method)=>{
    if(method==='eth_chainId')return '0x1';
    if(method==='eth_blockNumber')return '0x80';
    seen.push(host);
    if(method==='eth_getLogs')return [];
    return host==='first.example'?new Response(null,{status:429}):'0x1234';
  });
  assert.equal(await p.read({method:'eth_call',id:1,params:[]}),'0x1234');
  await p.read({method:'eth_getLogs',id:2,params:[{fromBlock:'0x1',toBlock:'0x10'}]});
  assert.deepEqual(seen,['first.example','second.example','logs.example']);
});
test('rejects wrong chains, stale empty results, and any write method',async t=>{
  const seen=[];
  const p=mock(t,(host,method)=>{
    if(method==='eth_chainId')return host==='logs.example'?'0x38':'0x1';
    if(method==='eth_blockNumber')return '0x1';
    seen.push(method);return [];
  });
  await assert.rejects(p.read({method:'eth_getLogs',params:[{fromBlock:'0x1',toBlock:'0x2'}]}),/healthy/);
  await assert.rejects(p.read({method:'eth_sendRawTransaction'}),/reads/);
  assert.deepEqual(seen,[]);
});
test('BNB retries the entire log range in contiguous pieces preserving filters',async t=>{
  const pieces=[];
  const p=mock(t,(host,method,params)=>{
    if(method==='eth_chainId')return '0x38';
    if(method==='eth_blockNumber')return '0xffff';
    if(host==='56.rpc.thirdweb.com')return Response.json({id:1,error:{code:-32005}});
    pieces.push(params[0]);return [];
  },{...net,chainId:56},{});
  const filter={address:['test'],fromBlock:'0x1',toBlock:'0x3e8'};
  await p.read({method:'eth_getLogs',params:[filter],id:1});
  assert.deepEqual(pieces,[{...filter,toBlock:'0x1f4'},{...filter,fromBlock:'0x1f5'}]);
});

test('Alchemy retries a short live gap in inclusive windows, and fails closed on a missing piece',async t=>{
  const ranges=[];
  let fail=false;
  const p=mock(t,(host,method,params)=>{
    if(method==='eth_chainId')return '0x1';
    if(method==='eth_blockNumber')return '0x400';
    if(host==='logs.example')return new Response(null,{status:429});
    const {fromBlock,toBlock}=params[0];
    ranges.push([Number(fromBlock),Number(toBlock)]);
    if(fail && Number(fromBlock)===11)return null;
    return [];
  },{chainId:1,rpcUrl:'https://eth-mainnet.g.alchemy.com/v2/testkey1'},{ELPIDA_INDEX_RPC_1:'https://logs.example'});
  const query={id:1,method:'eth_getLogs',params:[{fromBlock:'0x1',toBlock:'0x15'}]};
  assert.deepEqual(await p.read(query),[]);
  assert.deepEqual(ranges,[[1,10],[11,20],[21,21]]);
  fail=true;
  await assert.rejects(p.read(query),/healthy/);
  assert.equal(p.lastFailure.method,'eth_getLogs');
  assert.ok(!JSON.stringify(p.lastFailure).includes('testkey1'));
  const attempts=ranges.length;
  p.cooldown.clear();
  await assert.rejects(p.read({...query,params:[{fromBlock:'0x1',toBlock:'0x3e8'}]}),/healthy/);
  assert.equal(ranges.length,attempts);
});

// 21 Dec 2026: BNB's index stopped at block 137,406,025. A launch paired with a token makes calls that revert by design
// (pairKind() on a plain token); the pool counted the revert as an outage and cooled every state RPC down, so the next
// call (the token's name) had none left.
test('a revert is the contract\'s answer: no cooldown, the caller sees it, the next call still works',async t=>{
  const seen=[];
  const p=mock(t,(host,method,params)=>{
    if(method==='eth_chainId')return '0x1';
    if(method==='eth_blockNumber')return '0x100';
    seen.push(host+':'+params[0].data);
    if(params[0].data==='0xdead')return Response.json({jsonrpc:'2.0',id:1,error:{code:3,message:'execution reverted',data:'0x'}});
    return '0x'+'00'.repeat(31)+'2a';
  });
  await assert.rejects(p.read({method:'eth_call',id:1,params:[{to:'0x1',data:'0xdead'},'0x80']}),/reverted/);
  assert.deepEqual(seen,['first.example:0xdead'],'asked once, not on every endpoint');
  assert.equal(await p.read({method:'eth_call',id:2,params:[{to:'0x1',data:'0xbeef'},'0x80']}),'0x'+'00'.repeat(31)+'2a','the next call is served');
  const [reply]=await p._send({id:1,method:'eth_call',params:[{to:'0x1',data:'0xdead'},'0x80']});
  assert.equal(reply.error.code,3,'ethers gets the revert as a JSON-RPC error (CALL_EXCEPTION), so try/catch around it works');
});
test('an endpoint behind the block asked about is skipped, not trusted with a revert',async t=>{
  const seen=[];
  const p=mock(t,(host,method,params)=>{
    if(method==='eth_chainId')return '0x1';
    if(method==='eth_blockNumber')return host==='first.example'?'0x10':'0x100';
    seen.push(host);
    return host==='first.example'?Response.json({jsonrpc:'2.0',id:1,error:{code:3,message:'execution reverted'}}):'0x01';
  });
  assert.equal(await p.read({method:'eth_call',id:1,params:[{to:'0x1',data:'0x01'},'0x80']}),'0x01');
  assert.deepEqual(seen,['second.example'],'the lagging endpoint was never asked');
});

const bnb={chainId:56,rpcUrl:'https://default.example'};
const logsAt=n=>({id:1,method:'eth_getLogs',params:[{fromBlock:n,toBlock:n}]});

test('BNB returns to configured log providers after fallback and never accepts a stale empty range',async t=>{
  const seen=[];
  const p=mock(t,(host,method)=>{
    if(method==='eth_chainId')return '0x38';
    if(method==='eth_blockNumber')return host==='scan.example'?'0x10':'0x30';
    seen.push(host);return [];
  },bnb,{ELPIDA_INDEX_RPC_56:'https://scan.example',ELPIDA_RPC_56:'https://private.example'});
  await p.read(logsAt('0x20'));
  await p.read(logsAt('0x10'));
  assert.deepEqual(seen,['private.example','scan.example']);
  assert.equal(p.cooldown.size,0);
});

test('BNB limits cool endpoints down, redact credentials and let a sibling wait for recovery',async t=>{
  let recovered=false,calls=0;
  const p=mock(t,(host,method)=>{
    if(method==='eth_chainId')return '0x38';
    if(method==='eth_blockNumber')return '0x30';
    calls++;
    if(recovered)return [];
    return host==='secret.example'?Response.json({id:1,error:{code:-32005,message:'secret'}}):new Response(null,{status:429});
  },bnb,{ELPIDA_INDEX_RPC_56:'https://secret.example/key?token=secret'});
  await assert.rejects(p.read(logsAt('0x20')),e=>{
    assert.deepEqual(e.rpcFailures[0],{slot:0,reason:'provider_limit'});
    assert.equal(e.rpcFailures[1].reason,'rate_limit');
    assert.doesNotMatch(JSON.stringify([e,p.lastFailure]),/secret/);
    return true;
  });
  assert.equal(calls,p.pools.logs.length);
  recovered=true;
  p.cooldown.set('logs:'+p.pools.logs[0],Date.now()+40);
  const sibling=p.read(logsAt('0x20'));
  assert.equal(calls,p.pools.logs.length);
  assert.deepEqual(await sibling,[]);
  assert.equal(calls,p.pools.logs.length+1);
});
