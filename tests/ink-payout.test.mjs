import test from 'node:test';
import assert from 'node:assert/strict';
import { AbiCoder, Interface, ZeroAddress, solidityPacked } from 'ethers';
import { inkDex, inkQuote, inkMinimum } from '../packages/core/ink-payout.mjs';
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
