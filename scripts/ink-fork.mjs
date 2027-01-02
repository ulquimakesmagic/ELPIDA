// Local Hardhat only. Never use deployment credentials or write real deployment records.
import assert from 'node:assert/strict';
import { Contract, ContractFactory, ZeroAddress, parseEther } from 'ethers';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EVM_MAINNETS } from '../packages/core/mainnets.mjs';
import { rehearseUsdcAirdrop } from './v2-usdc-airdrop.mjs';
import { rehearseLowCap } from './lowcap-mainnet-deploy.mjs';
import { artifacts, readPlan, rehearse } from './v2-mainnet-deploy.mjs';

const chain = process.argv[2] ?? 'ink';
const chainIds = { ink: 57073, xlayer: 196, arbitrum: 42161 };
assert.ok(Object.hasOwn(chainIds,chain),'expected ink, xlayer or arbitrum');
const network = EVM_MAINNETS.find(n=>n.key===chain+'-mainnet');
const model = process.argv[3] ?? 'v23';
assert.ok(['lowcap','v23'].includes(model));
const { plan } = readPlan(new URL('../deployments/plans/'+chain+'-mainnet-'+model+'.json',import.meta.url),{forkRehearsal:true});
assert.equal(plan.chainId,chainIds[chain]);
assert.equal(network.chainId,plan.chainId);
const dir = mkdtempSync(join(tmpdir(),'elpida-fork-'));
let traded = false;
async function trade({provider,signer,token,router,plan:forkPlan,record}) {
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
  const fixture = chain==='ink' ? await priorMonthSource(provider,signer,forkPlan,record) : record;
  const payout = await rehearseUsdcAirdrop({forkProvider:provider,plan:forkPlan,record:fixture,log:console.log,
    stress:process.argv.includes('--sizes')});
  for (const check of [...payout.checks,...payout.readBack,...payout.flow]) {
    assert.ok(check.ok,check.check);
    console.log('PASS',check.check);
  }
}
async function priorMonthSource(provider,signer,forkPlan,record) {
  // Use an identical source with a finished month so the real fork feeds stay fresh.
  const d = new Date((await provider.getBlock('latest')).timestamp * 1000);
  const genesis = Date.UTC(d.getUTCFullYear(),d.getUTCMonth()-1,1)/1000;
  const art = artifacts().distributor;
  const source = await new ContractFactory(art.abi,art.bytecode,signer).deploy(
    forkPlan.keeper,0,genesis,'trader-airdrop',ZeroAddress,ZeroAddress,ZeroAddress);
  await source.waitForDeployment();
  return {...record,airdropGenesis:genesis,contracts:{...record.contracts,airdrop:await source.getAddress()}};
}
try {
  const run = model==='lowcap'?rehearseLowCap:rehearse;
  const result = await run({
    plan:{...plan,treasury:null,keeper:null,guardian:null},
    fork:network.rpcUrl, local:false, onForkLaunch:trade, log:console.log, recordPath:join(dir,'fork.json')
  });
  assert.ok(traded);
  const expected = model==='lowcap'?3000:20000;
  assert.equal(plan.startMcapUsd,expected);
  assert.ok(Math.abs(result.launch.startMcapUsd/expected-1)<0.002,'unexpected launch cap');
  if (model==='lowcap') assert.equal(result.launch.feeTaken,result.launch.expectedFee);
  assert.equal(result.guardianPaused,true);
  console.log(chain,'fork launch',result.launch.token,'start USD',result.launch.startMcapUsd,'guardian stop passed');
} finally {
  rmSync(dir,{recursive:true,force:true});
}
