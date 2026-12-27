// Research only. This pool uses a dynamic fee hook. The v3 distributor cannot trade it.
// Deployment references: https://developers.uniswap.org/docs/protocols/v4/deployments
import assert from 'node:assert/strict';
import { AbiCoder, Contract, JsonRpcProvider, keccak256, parseEther, formatUnits } from 'ethers';
import { EVM_MAINNETS } from '../packages/core/mainnets.mjs';
import { readFileSync } from 'node:fs';

const ink = EVM_MAINNETS.find(n=>n.key==='ink-mainnet');
const plan = JSON.parse(readFileSync(new URL('../deployments/plans/ink-mainnet-v23.json',import.meta.url)));
const provider = new JsonRpcProvider(ink.rpcUrl,undefined,{batchMaxCount:1});
try {
  assert.equal((await provider.getNetwork()).chainId,57073n);
  const at = {blockTag:await provider.getBlockNumber()};
  const positions = new Contract('0x1b35d13a2e2528f192637f14b05f0dc0e7deb566',[
    'function poolKeys(bytes25) view returns(address,address,uint24,int24,address)'
  ],provider);
  const id = '0xa440c7fd3cf42fdb083109ee84da8ac6bf05aa3e736a587a6d1c0855a2f8350a';
  const key = Array.from(await positions.poolKeys(id.slice(0,52),at));
  assert.equal(keccak256(AbiCoder.defaultAbiCoder().encode(['address','address','uint24','int24','address'],key)),id);
  assert.equal(key[0].toLowerCase(),plan.usdc.toLowerCase());
  assert.equal(key[1].toLowerCase(),ink.payoutDex.weth.toLowerCase());
  const quoter = new Contract('0x8928074ca1b241d8ec02815881c1af11e8bc5219',[
    'function poolManager() view returns(address)',
    'function quoteExactInputSingle(((address,address,uint24,int24,address),bool,uint128,bytes)) returns(uint256,uint256)'
  ],provider);
  assert.equal((await quoter.poolManager(at)).toLowerCase(),plan.poolManager.toLowerCase());
  const [amount] = await quoter.quoteExactInputSingle.staticCall([key,false,parseEther('0.1'),'0x'],at);
  assert.ok(amount>0n);
  console.log('Ink',at.blockTag,'hook',key[4],'0.1 WETH quotes',formatUnits(amount,6),'USDC');
} finally { provider.destroy(); }
