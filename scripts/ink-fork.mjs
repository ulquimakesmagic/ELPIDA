// Local Hardhat only. Never use deployment credentials or write real deployment records.
import assert from 'node:assert/strict';
import { Contract, parseEther } from 'ethers';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EVM_MAINNETS } from '../packages/core/mainnets.mjs';
import { readPlan, rehearse } from './v2-mainnet-deploy.mjs';

const chain = process.argv[2] ?? 'ink';
assert.ok(['ink','xlayer'].includes(chain),'expected ink or xlayer');
const network = EVM_MAINNETS.find(n=>n.key===chain+'-mainnet');
const { plan } = readPlan(new URL('../deployments/plans/'+chain+'-mainnet-v23.json',import.meta.url),{forkRehearsal:true});
assert.equal(plan.chainId,chain==='ink'?57073:196);
assert.equal(network.chainId,plan.chainId);
const dir = mkdtempSync(join(tmpdir(),'elpida-fork-'));
let traded = false;
async function trade({provider,signer,token,router}) {
  const trader = await signer.getAddress();
  const asset = new Contract(token,[
    'function balanceOf(address) view returns(uint256)',
    'function approve(address,uint256) returns(bool)'
  ],signer);
  // Move only the local fork past V2.3's 60-second launch fee ramp.
  await provider.send('evm_increaseTime',[61]);
  await provider.send('evm_mine',[]);
  const deadline = (await provider.getBlock('latest')).timestamp+600;
  const value = parseEther('0.01');
  const before = await asset.balanceOf(trader);
  await (await router.buy(token,value,1n,trader,deadline,{value})).wait();
  const bought = await asset.balanceOf(trader)-before;
  assert.ok(bought>0n);
  await (await asset.approve(router.target,bought)).wait();
  // A separate local recipient makes the proceeds measurable without subtracting gas.
  const recipient = await (await provider.getSigner(6)).getAddress();
  const balance = await provider.getBalance(recipient);
  await (await router.sell(token,bought,1n,recipient,deadline)).wait();
  assert.equal(await asset.balanceOf(trader),before);
  const proceeds = await provider.getBalance(recipient)-balance;
  assert.ok(proceeds>0n);
  traded = true;
  console.log(chain,'fork',await provider.getBlockNumber(),'bought units',String(bought),'sell proceeds wei',String(proceeds));
  // Two 1.25% fees on a round trip. Allow for pool rounding and locked liquidity.
  assert.ok(proceeds>=value*97n/100n && proceeds<=value*98n/100n,'unexpected normal-fee round trip');
}
try {
  const result = await rehearse({
    plan:{...plan,treasury:null,keeper:null,guardian:null},
    fork:network.rpcUrl, local:false, onForkLaunch:trade, log:console.log, recordPath:join(dir,'fork.json')
  });
  assert.ok(traded);
  assert.equal(result.guardianPaused,true);
  console.log(chain,'fork launch',result.launch.token,'start USD',result.launch.startMcapUsd,'guardian stop passed');
} finally {
  rmSync(dir,{recursive:true,force:true});
}
