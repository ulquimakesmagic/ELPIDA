#!/usr/bin/env node
// The USDC trader-airdrop distributor on a mainnet (contracts/evm/v2/ElpidaV2UsdcDistributor.sol). Malik, 22 November
// 2026: the monthly trader airdrop pays in USDC, scored by EWPR (packages/core/ewpr.mjs), on Base and BNB Chain now.
// One contract per chain, beside the launchpad's airdrop distributor, whose monthly schedule it copies. The keeper (its
// operator) moves each finished month's airdrop share into it, converts it through the chain's payout DEX (at least 97%
// of a fresh quote) and pushes the USDC to every qualifying wallet. The keeper cannot send the funds anywhere else.
//
//   node scripts/v2-usdc-airdrop.mjs check    --plan deployments/plans/base-mainnet.json
//   node scripts/v2-usdc-airdrop.mjs rehearse --plan deployments/plans/base-mainnet.json --node http://127.0.0.1:8545
//   node scripts/v2-usdc-airdrop.mjs deploy   --plan deployments/plans/base-mainnet.json
//
// `check` and `deploy` need ELPIDA_MAINNET_RPC_URL. `rehearse` runs everything on a dev node forking the chain (anvil):
// deploys, funds the launchpad's airdrop distributor with native coin, moves to the month's end, and pays one wallet in
// USDC exactly as the keeper will. `deploy` needs the approval file deployments/approvals/<key>-usdc-airdrop.json, asks
// for the deployer key with a hidden prompt (or ELPIDA_MAINNET_DEPLOYER_KEY; never printed) and adds `usdcAirdrop` to
// deployments/<key>.json. Nothing else in the launchpad changes; no Safe transaction is needed.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Contract, ContractFactory, JsonRpcProvider, Wallet, ZeroAddress, formatEther, formatUnits, parseEther, solidityPacked } from 'ethers';
import { inkQuote, inkMinimum, inkChunk } from '../packages/core/ink-payout.mjs';
import { inkPayoutArtifact, compileV4 } from './compile-v4.mjs';
import { EVM_MAINNETS } from '../packages/core/mainnets.mjs';
import { buildRound } from '../packages/core/v2-rounds.mjs';
import { readPlan, askHidden, askTyped, deployerKey, devRpc } from './v2-mainnet-deploy.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const FEE_TIERS = [100, 500, 2500, 3000, 10000];
const SOURCE = ['function operator() view returns(address)', 'function period() view returns(uint256)', 'function genesis() view returns(uint256)', 'function purpose() view returns(string)',
  'function currentRound() view returns(uint256)', 'function roundEnd(uint256) view returns(uint256)', 'function available(address) view returns(uint256)',
  'function postRoot(uint256,address,bytes32,uint256,uint32,string)', 'function claim(uint256,address,address,uint256,bytes32[]) returns(bool)'];
const QUOTER = ['function quoteExactInput(bytes,uint256) returns(uint256,uint160[],uint32[],uint256)', 'function factory() view returns(address)', 'function WETH9() view returns(address)'];
const ERC20 = ['function decimals() view returns(uint8)', 'function symbol() view returns(string)', 'function balanceOf(address) view returns(uint256)'];

const saveJson = (path, value) => { writeFileSync(path + '.tmp', JSON.stringify(value, null, 2) + '\n'); renameSync(path + '.tmp', path); };

export function usdcArtifact(plan) {
  if (Number(plan?.chainId)===57073) return inkPayoutArtifact();
  const out = compileV4(), a = Object.values(out).find(e => e.ElpidaV2UsdcDistributor?.evm?.bytecode?.object)?.ElpidaV2UsdcDistributor;
  return { abi: a.abi, bytecode: '0x' + a.evm.bytecode.object.replace(/^0x/, '') };
}

/** The chain's payout DEX (packages/core/mainnets.mjs) for this plan. */
export function payoutDexFor(plan) {
  const dex = EVM_MAINNETS.find(n => n.chainId === Number(plan.chainId))?.payoutDex;
  if (!dex) throw new Error(`${plan.name} has no payout DEX configured in packages/core/mainnets.mjs. Nothing was deployed.`);
  return dex;
}

/** Ink uses a fixed dynamic-fee v4 pool. Other networks compare the v3 fee tiers. */
export async function bestNativeRoute(provider, dex, usdc, amount) {
  if (dex.routerVersion===4) return inkQuote(provider,dex.weth,usdc,amount);
  const quoter = new Contract(dex.quoter, QUOTER, provider);
  let best = null;
  for (const f of FEE_TIERS) {
    const path = solidityPacked(['address', 'uint24', 'address'], [dex.weth, f, usdc]);
    try { const [out] = await quoter.quoteExactInput.staticCall(path, amount); if (out > 0n && (!best || out > best.out)) best = { path, out, fee: f }; } catch { /* no pool on this tier */ }
  }
  return best;
}

/** Every check before deploying: the launchpad's airdrop distributor, USDC, the DEX, and a live native → USDC quote. */
export async function checks({ provider, plan, record }) {
  const out = [], ok = (check, pass, detail = '') => out.push({ check, ok: !!pass, detail });
  const dex = payoutDexFor(plan), code = async a => (await provider.getCode(a)) !== '0x';
  ok('chain id matches the plan', Number((await provider.getNetwork()).chainId) === Number(plan.chainId));
  const airdrop = record?.contracts?.airdrop;
  ok('the launchpad has an airdrop distributor', airdrop && await code(airdrop), airdrop ?? 'missing');
  if (airdrop && await code(airdrop)) {
    const s = new Contract(airdrop, SOURCE, provider);
    ok('its operator is the plan keeper', (await s.operator()).toLowerCase() === plan.keeper.toLowerCase());
    ok('it runs calendar months', (await s.period()) === 0n);
    ok('its purpose is trader-airdrop', (await s.purpose()) === 'trader-airdrop');
  }
  const usdc = new Contract(plan.usdc, ERC20, provider);
  ok('USDC is a contract', await code(plan.usdc), plan.usdc);
  ok('USDC decimals match the plan', Number(await usdc.decimals()) === Number(plan.usdcDecimals ?? 6), String(await usdc.decimals()));
  if (dex.routerVersion===4) {
    ok('Ink manager matches',dex.manager.toLowerCase()===plan.poolManager.toLowerCase() && await code(dex.manager));
    ok('Ink hook has code',await code(dex.hook));
  } else ok(`${dex.name} router is a contract`, await code(dex.router), dex.router);
  ok(`${dex.name} quoter is a contract`, await code(dex.quoter), dex.quoter);
  if (dex.routerVersion!==4) ok('the quoter uses the same wrapped native coin', (await new Contract(dex.quoter, QUOTER, provider).WETH9()).toLowerCase() === dex.weth.toLowerCase(), dex.weth);
  const route = await bestNativeRoute(provider, dex, plan.usdc, parseEther('0.1'));
  ok('0.1 native coin quotes into USDC', route, route ? `${formatUnits(route.out, Number(plan.usdcDecimals ?? 6))} USDC on the ${dex.routerVersion===4?'dynamic fee':route.fee / 10000+'%'} pool` : 'no pool');
  ok('no USDC airdrop distributor recorded yet', !record?.contracts?.usdcAirdrop, record?.contracts?.usdcAirdrop ?? '');
  return out;
}

/** Deploys and reads every constructor argument back. Returns { address, hash, block, readBack }. */
/** `onSent({ address, hash })`: called as soon as the deploy transaction is sent, before any wait or read-back. */
export async function deployUsdcAirdrop({ signer, plan, record, art = usdcArtifact(plan), confirmations = plan.confirmations ?? 2, onSent = () => {} }) {
  const dex = payoutDexFor(plan), provider = signer.provider, source = new Contract(record.contracts.airdrop, SOURCE, provider);
  const schedule = [plan.keeper, await source.period(), await source.genesis()];
  const ink = dex.routerVersion===4;
  if (ink && plan.usdc.toLowerCase()!==dex.usdc.toLowerCase()) throw new Error('Wrong Ink USDC');
  const args = ink
    ? [...schedule,record.contracts.airdrop]
    : [...schedule,'trader-airdrop',plan.usdc,dex.router,dex.weth,record.contracts.airdrop,dex.routerVersion===1];
  const c = await new ContractFactory(art.abi, art.bytecode, signer).deploy(...args), tx = c.deploymentTransaction();
  await onSent({ address: await c.getAddress(), hash: tx.hash });
  const receipt = await tx.wait(confirmations);
  const d = new Contract(await c.getAddress(), art.abi, provider);
  const router = await d.swapRouter();
  const routerMatches = ink
    ? (await new Contract(router,['function distributor() view returns(address)'],provider).distributor())===await d.getAddress()
    : router.toLowerCase()===dex.router.toLowerCase();
  const readBack = [
    ['operator', (await d.operator()).toLowerCase() === plan.keeper.toLowerCase()],
    ['period', (await d.period()) === args[1]], ['genesis', (await d.genesis()) === args[2]],
    ['purpose', (await d.purpose()) === 'trader-airdrop'], ['usdc', (await d.usdc()).toLowerCase() === plan.usdc.toLowerCase()],
    ['swapRouter', routerMatches], ['wrappedNative', (await d.wrappedNative()).toLowerCase() === dex.weth.toLowerCase()],
    ['source', (await d.source()).toLowerCase() === record.contracts.airdrop.toLowerCase()], ['routerDeadline', (await d.routerDeadline()) === (dex.routerVersion === 1)],
  ].map(([check, pass]) => ({ check: `read back: ${check}`, ok: pass }));
  return { address: await c.getAddress(), hash: tx.hash, block: receipt.blockNumber, readBack };
}

/**
 * On a dev node forking the chain: deploy, then run one month exactly as the keeper will (native coin in the
 * launchpad's airdrop distributor → moved into the USDC distributor → converted → paid to one wallet in USDC).
 */
export async function rehearseUsdcAirdrop({ node, plan, record, log = () => {}, forkProvider, stress = false }) {
  const provider = forkProvider ?? new JsonRpcProvider(node, undefined, { staticNetwork: true, cacheTimeout: -1 });
  const [first] = await provider.send('eth_accounts', []);
  const deployer = await provider.getSigner(first);
  const pre = await checks({ provider, plan, record: { ...record, contracts: { ...record.contracts, usdcAirdrop: undefined } } });
  const art = usdcArtifact(plan), dep = await deployUsdcAirdrop({ signer: deployer, plan, record, art, confirmations: 1 });
  log(`deployed on the fork at ${dep.address}`);
  // Act as the keeper (impersonated on the fork) for one finished month.
  await devRpc(provider, 'impersonateAccount', [plan.keeper]);
  await devRpc(provider, 'setBalance', [plan.keeper, '0x' + parseEther('1').toString(16)]);
  const keeper = await provider.getSigner(plan.keeper), source = new Contract(record.contracts.airdrop, SOURCE, keeper), target = new Contract(dep.address, art.abi, keeper);
  const sourceBalance = await provider.getBalance(record.contracts.airdrop), fund = parseEther('0.05');
  await devRpc(provider, 'setBalance', [record.contracts.airdrop, '0x' + (sourceBalance + fund).toString(16)]);
  const current = Number(await source.currentRound()), ink = Number(plan.chainId)===57073;
  const round = ink ? current - 1 : current;
  if (ink && current < 1) throw new Error('Ink rehearsal needs a completed month with fresh feeds');
  if (!ink) {
    const end = Number(await source.roundEnd(round));
    await provider.send('evm_setNextBlockTimestamp', ['0x' + (end + 60).toString(16)]);
    await provider.send('evm_mine', []);
  }
  const chainId = Number(plan.chainId), avail = await source.available(ZeroAddress);
  const move = buildRound({ chainId, distributor: record.contracts.airdrop, round, asset: ZeroAddress }, new Map([[dep.address.toLowerCase(), avail]]));
  await (await source.postRoot(round, ZeroAddress, move.root, move.total, move.recipients, 'rehearsal')).wait();
  const e = move.entries[0]; await (await source.claim(round, ZeroAddress, e.account, e.amount, e.proof)).wait();
  const dex = payoutDexFor(plan), route = await bestNativeRoute(provider, dex, plan.usdc, avail);
  if (!route) throw new Error('No native → USDC quote on the fork.');
  if (dex.routerVersion===4) {
    const adapter = new Contract(await target.swapRouter(),[
      'function unlockCallback(bytes) returns(bytes)',
      'function exactInput((bytes,address,uint256,uint256)) payable returns(uint256)'
    ],keeper);
    const reverted = e => e.code==='CALL_EXCEPTION';
    await assert.rejects(adapter.unlockCallback.staticCall('0x'+avail.toString(16).padStart(64,'0')),reverted);
    await assert.rejects(adapter.exactInput.staticCall([route.path,dep.address,avail,1n]),reverted);
    const wrongPath = solidityPacked(['address','uint24','address'],[dex.weth,500,plan.usdc]);
    await assert.rejects(target.convert.staticCall(ZeroAddress,avail,1n,wrongPath),reverted);
    await assert.rejects(target.convert.staticCall(ZeroAddress,avail,2n**255n,route.path),reverted);
    assert.equal(await target.available(ZeroAddress),avail);
    log('Ink rejected unauthorized calls, wrong path and unreachable minimum');
  }
  const minimum = ink ? await inkMinimum(target,avail,route.out) : route.out * 97n / 100n;
  if (ink && stress) {
    for (const size of ['0.5','2','5','10','25','50']) {
      const snapshot = await provider.send('evm_snapshot',[]);
      try {
        const amount = parseEther(size);
        await devRpc(provider,'setBalance',[dep.address,'0x'+amount.toString(16)]);
        const q = await bestNativeRoute(provider,dex,plan.usdc,amount);
        const adapter = new Contract(await target.swapRouter(),['function oracleMinimum(uint256) view returns(uint256)'],provider);
        const floor = await adapter.oracleMinimum(amount);
        log(size+' ETH quote '+formatUnits(q.out,6)+' floor '+formatUnits(floor,6));
        if (q.out < floor) {
          await assert.rejects(inkMinimum(target,amount,q.out),/deferred/);
          await assert.rejects(target.convert.staticCall(ZeroAddress,amount,1n,q.path),/below oracle minimum/);
          assert.equal(await target.available(ZeroAddress),amount);
        }
        // Consecutive passes see the pool impact of every previous fill.
        let remaining = amount, received = 0n;
        const quote = n => bestNativeRoute(provider,dex,plan.usdc,n);
        for (let pass = 0; pass < 12 && remaining > 0n; pass++) {
          let chunk;
          try { chunk = await inkChunk(target,remaining,quote); }
          catch (err) {
            if (err.message !== 'Ink conversion deferred below oracle minimum') throw err;
            log('No safe chunk within search limit');
            break;
          }
          const fresh = await quote(chunk.amount);
          const min = await inkMinimum(target,chunk.amount,fresh.out);
          assert.ok(min >= await adapter.oracleMinimum(chunk.amount));
          await target.convert.staticCall(ZeroAddress,chunk.amount,min,fresh.path);
          await (await target.convert(ZeroAddress,chunk.amount,min,fresh.path)).wait();
          const total = await target.available(plan.usdc);
          assert.ok(total - received >= min);
          received = total;
          remaining -= chunk.amount;
          assert.equal(await target.available(ZeroAddress),remaining);
          log('Filled '+formatEther(chunk.amount)+' ETH');
        }
        assert.ok(received > 0n && remaining < amount);
        assert.ok(received >= await adapter.oracleMinimum(amount - remaining));
        log('PASS '+size+' ETH received '+formatUnits(received,6)+' USDC remaining '+formatEther(remaining)+' ETH');
      } finally { assert.ok(await provider.send('evm_revert',[snapshot])); }
    }
  }
  if (ink) {
    const snapshot = await provider.send('evm_snapshot',[]);
    try {
      await provider.send('evm_increaseTime',[7201]);
      await provider.send('evm_mine',[]);
      await assert.rejects(inkMinimum(target,avail,route.out),/stale price/);
      await assert.rejects(target.convert.staticCall(ZeroAddress,avail,1n,route.path),/stale price/);
      log('PASS stale oracle rejected');
    } finally { assert.ok(await provider.send('evm_revert',[snapshot])); }
  }
  await (await target.convert(ZeroAddress, avail, minimum, route.path)).wait();
  if (dex.routerVersion===4) {
    const wrapped = new Contract(dex.weth,['function allowance(address,address) view returns(uint256)'],provider);
    assert.equal(await wrapped.allowance(dep.address,await target.swapRouter()),0n);
  }
  const usdc = new Contract(plan.usdc, ERC20, provider), got = await target.available(plan.usdc);
  const winner = Wallet.createRandom().address.toLowerCase();
  const pay = buildRound({ chainId, distributor: dep.address, round, asset: plan.usdc }, new Map([[winner, got]]));
  await (await target.postRoot(round, plan.usdc, pay.root, pay.total, pay.recipients, 'rehearsal')).wait();
  const p = pay.entries[0]; await (await target.claim(round, plan.usdc, p.account, p.amount, p.proof)).wait();
  const paid = await usdc.balanceOf(winner), places = Number(plan.usdcDecimals ?? 6);
  const flow = [
    { check: `moved ${formatEther(avail)} native coin into the USDC distributor`, ok: (await provider.getBalance(dep.address)) === 0n },
    { check: `converted to ${formatUnits(got, places)} USDC (quote ${formatUnits(route.out, places)})`, ok: got >= minimum },
    { check: `a wallet was paid ${formatUnits(paid, places)} USDC`, ok: paid === got && paid > 0n },
    { check: 'nothing left reserved', ok: (await target.reserved(plan.usdc)) === 0n },
  ];
  return { checks: pre, readBack: dep.readBack, flow, address: dep.address };
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2), arg = n => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : null; };
  const planPath = arg('plan');
  if (!['check', 'rehearse', 'deploy'].includes(cmd) || !planPath) { console.log('usage: node scripts/v2-usdc-airdrop.mjs check|rehearse|deploy --plan deployments/plans/<key>.json [--node <anvil url>]'); process.exit(2); }
  const { plan } = readPlan(planPath), recordPath = join(root, 'deployments', `${plan.key}.json`);
  if (!existsSync(recordPath)) throw new Error(`No ${plan.name} launchpad record (deployments/${plan.key}.json). Nothing was deployed.`);
  const record = JSON.parse(readFileSync(recordPath, 'utf8'));
  const print = list => { for (const c of list) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.check}${c.detail ? `: ${c.detail}` : ''}`); };
  console.log(`${plan.name}: USDC trader-airdrop distributor`);
  if (cmd === 'rehearse') {
    if (!arg('node')) throw new Error('rehearse needs --node <anvil forking the chain>.');
    const r = await rehearseUsdcAirdrop({ node: arg('node'), plan, record, log: m => console.log(m) });
    print(r.checks); print(r.readBack); print(r.flow);
    const ok = [...r.checks.filter(c => !/no USDC airdrop distributor/.test(c.check)), ...r.readBack, ...r.flow].every(c => c.ok);
    saveJson(join(root, 'deployments', `${plan.key}-usdc-airdrop-rehearsal.json`), { network: plan.key, at: new Date().toISOString(), scope: 'LOCAL FORK ONLY: nothing was sent to the public chain', ok, checks: r.checks, readBack: r.readBack, flow: r.flow });
    console.log(ok ? `Rehearsal passed. Evidence: deployments/${plan.key}-usdc-airdrop-rehearsal.json` : 'Rehearsal FAILED: do not deploy.');
    process.exit(ok ? 0 : 1);
  }
  const rpc = process.env.ELPIDA_MAINNET_RPC_URL; if (!rpc) throw new Error('Set ELPIDA_MAINNET_RPC_URL.');
  const provider = new JsonRpcProvider(rpc, undefined, { staticNetwork: true });
  const c = await checks({ provider, plan, record }); print(c);
  if (cmd === 'check') process.exit(c.every(x => x.ok) ? 0 : 1);
  const approvalPath = join(root, 'deployments', 'approvals', `${plan.key}-usdc-airdrop.json`);
  if (!existsSync(approvalPath)) throw new Error(`No approval file deployments/approvals/${plan.key}-usdc-airdrop.json. Nothing was deployed.`);
  if (c.some(x => !x.ok)) throw new Error('A check failed. Nothing was deployed.');
  if (!existsSync(join(root, 'deployments', `${plan.key}-usdc-airdrop-rehearsal.json`)) || !JSON.parse(readFileSync(join(root, 'deployments', `${plan.key}-usdc-airdrop-rehearsal.json`), 'utf8')).ok)
    throw new Error(`Run the fork rehearsal first (rehearse --node …); it must pass. Nothing was deployed.`);
  const key = deployerKey(process.env.ELPIDA_MAINNET_DEPLOYER_KEY ?? await askHidden('Deployer private key (hidden, then Enter): '));
  const signer = new Wallet(key, provider);
  console.log(`deployer ${signer.address}, balance ${formatEther(await provider.getBalance(signer.address))}`);
  if ((await askTyped('Type DEPLOY to deploy on mainnet: ')).trim() !== 'DEPLOY') throw new Error('Cancelled. Nothing was deployed.');
  // 7 December 2026: on BNB the deploy went through but the public RPC then refused a read, and the script stopped
  // before saving anything. The address and transaction are now recorded the moment the deploy is sent.
  let sent = null;
  const onSent = ({ address, hash }) => {
    sent = { address, hash };
    const early = JSON.parse(readFileSync(recordPath, 'utf8'));
    early.contracts.usdcAirdrop = address; early.txs.usdcAirdrop = { hash };
    early.usdcAirdrop = { deployedAt: new Date().toISOString(), deployer: signer.address, readBack: 'pending' };
    saveJson(recordPath, early);
    console.log(`sent: ${address} (transaction ${hash}), recorded as pending in deployments/${plan.key}.json`);
  };
  let dep;
  try { dep = await deployUsdcAirdrop({ signer, plan, record, onSent }); }
  catch (e) {
    if (sent) throw new Error(`${e.message}\nThe deploy transaction was sent: ${sent.address} (${sent.hash}). It is recorded as pending; do not deploy again. Tell Claude, who will read it back from the chain.`);
    throw e;
  }
  print(dep.readBack);
  const fresh = JSON.parse(readFileSync(recordPath, 'utf8'));
  fresh.contracts.usdcAirdrop = dep.address; fresh.txs.usdcAirdrop = { hash: dep.hash, block: dep.block };
  fresh.usdcAirdrop = { deployedAt: new Date().toISOString(), deployer: signer.address, readBack: dep.readBack.every(x => x.ok) ? 'ok' : 'FAILED' };
  saveJson(recordPath, fresh);
  if (dep.readBack.some(x => !x.ok)) throw new Error('Deployed, but a read-back check failed. Do not merge the record; tell Claude.');
  console.log(`Deployed at ${dep.address}. Recorded in deployments/${plan.key}.json: commit it on a branch and open a PR.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch(e => { console.error(e.message); process.exit(1); });
