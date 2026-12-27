import test from 'node:test';
import assert from 'node:assert/strict';
import { AbiCoder, Interface, ZeroAddress, solidityPacked } from 'ethers';
import { inkDex, inkQuote, inkMinimum, inkChunk } from '../packages/core/ink-payout.mjs';
import { V2Keeper } from '../apps/api/v2-keeper.mjs';
import { payoutDexFor, bestNativeRoute } from '../scripts/v2-usdc-airdrop.mjs';

const abi = new Interface([
  'function poolManager() view returns(address)',
  'function quoteExactInputSingle(((address,address,uint24,int24,address),bool,uint128,bytes)) returns(uint256,uint256)'
]);
function provider({chainId=57073n,manager=inkDex.manager,out=150000000n}={}) {
  return {
    getNetwork:async()=>({chainId}),
    async call({to,data}) {
      assert.equal(to.toLowerCase(),inkDex.quoter);
      const call = abi.parseTransaction({data});
      if (call.name==='poolManager') return abi.encodeFunctionResult(call.name,[manager]);
      const [key,zeroForOne,amount,hookData] = call.args[0];
      assert.deepEqual([...key],[inkDex.usdc,inkDex.weth,8388608n,1n,inkDex.hook]);
      assert.equal(zeroForOne,false);
      assert.equal(amount,100000000000000000n);
      assert.equal(hookData,'0x');
      return AbiCoder.defaultAbiCoder().encode(['uint256','uint256'],[out,90000n]);
    }
  };
}
const amount=100000000000000000n;
function oracleTarget(read) {
  return {swapRouter:async()=>inkDex.manager,runner:{call:async({data})=>{
    const n = BigInt('0x'+data.slice(10));
    return AbiCoder.defaultAbiCoder().encode(['uint256'],[read(n)]);
  }}};
}
test('Ink bounds the search and stops immediately on unavailable prices or routes',async()=>{
  const seen=[];
  const quote=async n=>{seen.push(n);return {quoted:n-1n};};
  await assert.rejects(inkChunk(oracleTarget(n=>n),128n,quote),/deferred/);
  assert.deepEqual(seen,[128n,64n,32n,16n,8n,4n,2n]);
  seen.length=0;
  await assert.rejects(inkChunk(oracleTarget(()=>{throw Error('stale price');}),128n,quote),/stale/);
  assert.deepEqual(seen,[128n]);
  await assert.rejects(inkChunk(oracleTarget(n=>n),128n,async()=>null),/no USDC route/);
});
test('recovered liquidity clears odd balances without losing a wei',async()=>{
  for (const initial of [25n,50n]) {
    let remaining=initial;
    const fills=[];
    while (remaining>0n) {
      const chunk=await inkChunk(oracleTarget(n=>n*97n),remaining,
        async n=>({quoted:n*(n>10n?96n:99n)}));
      assert.equal(chunk.minOut,chunk.amount*97n);
      assert.ok(chunk.amount>0n && chunk.amount<=10n);
      remaining-=chunk.amount;
      fills.push(chunk.amount);
    }
    assert.equal(fills.reduce((sum,n)=>sum+n,0n),initial);
  }
});
test('Ink resumes from the held balance and keeps the round open across partial fills',async()=>{
  const signer={call:async({data})=>AbiCoder.defaultAbiCoder().encode(['uint256'],
    [data.startsWith(new Interface(['function available(address)']).getFunction('available').selector)?0n:1n])};
  const w={chain:'ink',deployment:{airdrop:inkDex.hook},usdc:inkDex.usdc,dex:inkDex,signer};
  let held=51n, liquid=true;
  const fills=[], events=[];
  const target={...oracleTarget(n=>n),available:async()=>held};
  const keeper={
    maxRoundsPerTick:1,get:(_,fallback)=>fallback,fees:async()=>{},usdcDistributor:()=>target,
    usdcRoute:async(_w,_a,n)=>({quoted:liquid && n<=15n?n:n-1n}),
    toUsdc:async(_w,_t,_a,n)=>{fills.push(n);held-=n;return n;},
    record:(_chain,_type,status)=>events.push(status)
  };
  const tick=()=>V2Keeper.prototype.airdropUsdc.call(keeper,w,{listings:()=>[]});
  await tick();
  liquid=false;
  await tick();
  liquid=true;
  await tick();
  assert.deepEqual(fills,[12n,9n]);
  assert.equal(held,30n);
  assert.deepEqual(events,['waiting','waiting','waiting']);
});
test('Ink applies the higher floor, rounds up, and retries only with fresh prices',async()=>{
  let floor=99n;
  const target={swapRouter:async()=>inkDex.manager,runner:{call:async()=>{
    if (floor===null) throw new Error('stale price');
    return AbiCoder.defaultAbiCoder().encode(['uint256'],[floor]);
  }}};
  assert.equal(await inkMinimum(target,amount,100n),99n);
  assert.equal(await inkMinimum(target,amount,111n),108n);
  const keeper={usdcRoute:async()=>({quoted:100n,path:'0x'}),send:async(_,fn)=>fn()};
  const convert=()=>V2Keeper.prototype.toUsdc.call(keeper,{dex:inkDex},target,ZeroAddress,amount);
  floor=101n;
  await assert.rejects(convert(),/deferred/);
  floor=null;
  await assert.rejects(convert(),/stale price/);
  floor=100n;
  target.convert=Object.assign(async(_a,_n,min)=>assert.equal(min,100n),{staticCall:async()=>100n});
  assert.equal(await convert(),100n);
});
test('Ink keeper and distributor use the same dynamic pool, direction and path',async()=>{
  const dex=payoutDexFor({chainId:57073});
  const w={dex,provider:provider(),usdc:inkDex.usdc};
  const quote=await V2Keeper.prototype.usdcRoute(w,ZeroAddress,amount);
  assert.deepEqual(quote,await bestNativeRoute(w.provider,dex,w.usdc,amount));
  assert.equal(quote.quoted,150000000n);
  assert.equal(quote.path,solidityPacked(['address','uint24','address'],[dex.weth,0,w.usdc]));
  assert.equal(await V2Keeper.prototype.usdcRoute(w,inkDex.hook,amount),null);
});
test('Ink refuses wrong networks, managers, currencies and unusable quotes',async()=>{
  const quote=options=>inkQuote(provider(options),inkDex.weth,inkDex.usdc,amount);
  await assert.rejects(quote({chainId:196n}),/network/);
  await assert.rejects(quote({manager:ZeroAddress}),/manager/i);
  assert.equal(await quote({out:0n}),null);
  assert.equal(await inkQuote(provider(),inkDex.weth,ZeroAddress,amount),null);
  assert.equal(await inkQuote(provider(),inkDex.weth,inkDex.usdc,1n<<127n),null);
});
test('Ink conversion refuses a stale quote if refresh fails',async()=>{
  await assert.rejects(V2Keeper.prototype.toUsdc.call({usdcRoute:async()=>null},
    {dex:inkDex},{},ZeroAddress,amount,{quoted:123n}),/no USDC route/);
});
