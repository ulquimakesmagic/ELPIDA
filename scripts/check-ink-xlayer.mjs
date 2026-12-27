// Read-only. Pin every call for a network to the same block.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Contract, JsonRpcProvider, ZeroAddress, parseEther, solidityPacked } from 'ethers';
import { inkQuote } from '../packages/core/ink-payout.mjs';
import { EVM_MAINNETS } from '../packages/core/mainnets.mjs';

for (const key of ['ink-mainnet','xlayer-mainnet']) {
  const plan = JSON.parse(readFileSync(new URL('../deployments/plans/'+key+'-v23.json',import.meta.url)));
  const { rpcUrl, payoutDex: dex } = EVM_MAINNETS.find(n=>n.key===key);
  const provider = new JsonRpcProvider(rpcUrl, undefined, {batchMaxCount:1});
  try {
    assert.equal((await provider.getNetwork()).chainId,BigInt(plan.chainId));
    const block = await provider.getBlock('latest');
    const at = {blockTag:block.number};
    const contract = (address,...abi)=>new Contract(address,abi.map(s=>'function '+s),provider);
    const feed = contract(plan.usdFeed,'description() view returns(string)','decimals() view returns(uint8)',
      'latestRoundData() view returns(uint80,int256,uint256,uint256,uint80)');
    const [round,answer,,updated,answered] = await feed.latestRoundData(at);
    const age = block.timestamp-Number(updated);
    const pair = await feed.description(at);
    console.log(key,block.number,pair,'age seconds',age,'round',String(round));
    assert.equal(pair.replaceAll(' ',''),plan.nativeSymbol+'/USD');
    assert.equal(await feed.decimals(at),8n);
    assert.ok(round>0n && answer>0n && answered>=round && updated>0n && age>=0 && age<=plan.feedMaxAge,'invalid or stale price');
    assert.equal(await contract(plan.usdc,'decimals() view returns(uint8)').decimals(at),6n);
    assert.notEqual(await provider.getCode(plan.poolManager,block.number),'0x');
    console.log(key,'treasury code present',await provider.getCode(plan.treasury,block.number)!=='0x');
    if (dex.routerVersion===4) {
      const quote = await inkQuote(provider,dex.weth,plan.usdc,parseEther('0.1'),at);
      assert.ok(quote,'no Ink v4 USDC quote');
      console.log(key,'v4 USDC base units for 0.1 WETH',String(quote.out));
      continue;
    }
    const abi = ['factory() view returns(address)','WETH9() view returns(address)'];
    const router = contract(dex.router,...abi);
    const quoter = contract(dex.quoter,...abi,'quoteExactInput(bytes,uint256) returns(uint256,uint160[],uint32[],uint256)');
    const factory = contract(await router.factory(at),'getPool(address,address,uint24) view returns(address)');
    assert.equal(await quoter.factory(at),factory.target);
    for (const c of [router,quoter]) assert.equal((await c.WETH9(at)).toLowerCase(),dex.weth.toLowerCase());
    let quoted = false;
    for (const fee of [100,500,2500,3000,10000]) {
      const pool = await factory.getPool(dex.weth,plan.usdc,fee,at);
      if (pool===ZeroAddress) continue;
      const liquidity = await contract(pool,'liquidity() view returns(uint128)').liquidity(at);
      console.log(key,fee,'active liquidity',String(liquidity));
      const path = solidityPacked(['address','uint24','address'],[dex.weth,fee,plan.usdc]);
      try {
        const [out] = await quoter.quoteExactInput.staticCall(path,parseEther('0.1'),at);
        console.log(key,fee,pool,'USDC base units for 0.1 native',String(out));
        if (out>0n) quoted=true;
      } catch (e) {
        if (e.code!=='CALL_EXCEPTION') throw e;
        console.log(key,fee,pool,'quote reverted');
      }
    }
    assert.ok(quoted,'no direct native to USDC quote');
  } catch (e) {
    process.exitCode=1;
    console.error(key,e.code==='ERR_ASSERTION'?e.message:e.code??'read failed');
  } finally { provider.destroy(); }
}
