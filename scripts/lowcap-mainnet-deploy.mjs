#!/usr/bin/env node
// ELPIDA low-cap model deployment (7 December 2026; docs/LOWCAP_MODEL.md). The same gate as the V2.3 deployment
// (scripts/v2-mainnet-deploy.mjs): every on-chain preflight check, and an approval file for exactly this plan (its SHA-256),
// merged in deployments/approvals/, before anything is sent. The V2.3 script and contracts are untouched.
//
//   node scripts/lowcap-mainnet-deploy.mjs plan      --from deployments/plans/base-mainnet-v23.json [--write]
//   node scripts/lowcap-mainnet-deploy.mjs check     --plan deployments/plans/base-mainnet-lowcap.json [--deployer <address>]
//   node scripts/lowcap-mainnet-deploy.mjs rehearse  --plan deployments/plans/base-mainnet-lowcap.json
//   node scripts/lowcap-mainnet-deploy.mjs deploy    --plan deployments/plans/base-mainnet-lowcap.json
//   node scripts/lowcap-mainnet-deploy.mjs verify    --plan deployments/plans/base-mainnet-lowcap.json
//
// `plan` writes a draft from the chain's V2.3 plan (same Safe, keeper, guardian, PoolManager, feed and dollar). The curve
// terms come from the environment, ELPIDA_LOWCAP_START_MCAP_USD and ELPIDA_LOWCAP_GRADUATION_MCAP_USD (defaults $3,000 and
// $30,000) and the launch fee, ELPIDA_LOWCAP_LAUNCH_FEE_ENABLED (true or false, default true) and ELPIDA_LOWCAP_LAUNCH_FEE_USD
// (default 10). They are written INTO the plan, so the plan's hash, and therefore the approval, names the exact terms
// (a fee turned off is `launchFeeUsd: 0`). On chain the curve terms are immutable constructor arguments; the fee is a
// constructor argument too, and the treasury Safe can change or turn it off later with setLaunchFeeUsd. `deploy` needs
// ELPIDA_MAINNET_RPC_URL and asks for the deployer key with a hidden prompt; the key is never printed or stored.
// `rehearse` runs the whole sequence on a local chain with mocks and no key.
import { readFileSync, writeFileSync, existsSync, rmSync, renameSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AbiCoder, Contract, ContractFactory, Interface, JsonRpcProvider, Wallet, ZeroAddress, concat, getAddress, id, formatEther, isAddress } from 'ethers';
import { withSafeChecksum } from '../apps/web/safe-batch.mjs';
import { compileV4, uniswapV4Artifact } from './compile-v4.mjs';
import { LOWCAP, LOWCAP_ENV, assertLaunchFeeUsd, lowCapTerms, lowCapTermsFromEnv, lowCapVirtualQuote } from '../packages/core/lowcap-economics.mjs';
import { rehearsalNetwork, readPlan, approvalFor, planHash, preflight, mineHookSalt, usdcDecimals, nativeSymbol, safeBatchPath, sendAs, deployerKey, askHidden } from './v2-mainnet-deploy.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const Z = ZeroAddress;
export const isLowCap = plan => plan?.model === 'lowcap-hook';
const saveJson = (path, value) => { writeFileSync(path + '.tmp', JSON.stringify(value, null, 2) + '\n'); renameSync(path + '.tmp', path); };

/** The terms a plan fixes, validated and expanded (virtual token, sale ticks). */
export const planTerms = plan => lowCapTerms({ startMcapUsd: plan.startMcapUsd, graduationMcapUsd: plan.graduationMcapUsd, launchFeeUsd: assertLaunchFeeUsd(plan.launchFeeUsd) });
/** The USDC pair's virtual quote in USDC's own units: start × graduation / (graduation − start) dollars. */
export const lowCapUsdcVirtualQuote = plan => lowCapVirtualQuote(planTerms(plan), { quoteUsdE6: 1_000_000n, quoteDecimals: usdcDecimals(plan) });

/**
 * A low-cap plan for a chain, from that chain's V2.3 plan. Same roles and addresses; new key, model and terms. Nothing
 * is read from the chain here and nothing is sent.
 */
export function lowCapPlanFrom(v23, env = process.env) {
  if (v23?.model !== 'v2.3-hook') throw new Error('Start from the chain\'s V2.3 plan (model "v2.3-hook").');
  const terms = lowCapTermsFromEnv(env);
  const copy = ['name', 'chainId', 'nativeSymbol', 'minFeeBps', 'treasury', 'keeper', 'guardian', 'minSafeThreshold', 'poolManager', 'usdFeed', 'feedMaxAge', 'usdc', 'usdcDecimals', 'confirmations', 'minDeployerBalance', 'deployGas']
    .filter(k => v23[k] !== undefined);
  const plan = { key: v23.key.replace(/-v23$/, '') + '-lowcap' };
  for (const k of copy) plan[k] = v23[k];
  Object.assign(plan, { startMcapUsd: terms.startMcapUsd, graduationMcapUsd: terms.graduationMcapUsd, launchFeeUsd: terms.launchFeeUsd, model: 'lowcap-hook',
    notes: `ELPIDA low-cap launchpad on ${v23.name} (Malik, 7 December 2026): a second launchpad beside V2.3 with the same 50% traders / 30% creator / 20% treasury split, starting at $${terms.startMcapUsd} and graduating at $${terms.graduationMcapUsd} inside the same locked pool (no migration), ${terms.launchFeeUsd ? `with a $${terms.launchFeeUsd} launch fee paid to the treasury (native coin or the chain's dollar)` : 'with no launch fee'}. Same Safe, keeper, guardian, PoolManager, feed and dollar as the V2.3 plan. The curve terms are immutable constructor arguments of the factory and hook; the launch fee is a constructor argument the treasury Safe can change or turn off later with setLaunchFeeUsd. No daily launch cap is set (the factory's default is unlimited); the Safe can add one later with setDailyLaunchCap.` });
  return plan;
}

/** Contract bytecode and ABIs from the pinned build. */
export function lowCapArtifacts() {
  const out = compileV4(), find = n => Object.values(out).find(e => e[n]?.evm?.bytecode?.object)?.[n];
  const pick = n => { const a = find(n); if (!a) throw new Error(`The build has no ${n}.`); return { abi: a.abi, bytecode: '0x' + a.evm.bytecode.object.replace(/^0x/, '') }; };
  return { create2: pick('ElpidaCreate2Deployer'), factory: pick('ElpidaLowCapFactory'), hook: pick('ElpidaLowCapHook'), distributor: pick('ElpidaV2Distributor'), router: pick('ElpidaV4Router') };
}

/**
 * Deploys the plan with `signer`. Resumable like the V2.3 deploy: every finished step is written to `recordPath` and reused
 * if its contract is on chain. Returns the record (status 'awaiting_safe') and writes the Safe batch beside it.
 */
export async function deployLowCap({ provider, signer, plan, hash, approval, recordPath, art = lowCapArtifacts(), log = () => {} }) {
  if (!isLowCap(plan)) throw new Error('This is not a low-cap plan.');
  const terms = planTerms(plan);
  const record = existsSync(recordPath) ? JSON.parse(readFileSync(recordPath, 'utf8'))
    : { network: plan.key, name: plan.name, chainId: plan.chainId, planSha256: hash, approval: approval ? basename(approval.file) : null, model: 'lowcap-hook', modelVersion: terms.modelVersion,
      terms: { startMcapUsd: terms.startMcapUsd, graduationMcapUsd: terms.graduationMcapUsd, multiple: terms.multiple, virtualToken: String(terms.virtualToken), saleTicks: terms.saleTicks, launchFeeUsd: terms.launchFeeUsd },
      contracts: {}, txs: {}, status: 'deploying', startedAt: new Date().toISOString() };
  if (record.planSha256 !== hash) throw new Error(`${recordPath} belongs to another plan. Nothing was deployed.`);
  const save = () => saveJson(recordPath, record);
  const have = async k => record.contracts[k] && (await provider.getCode(record.contracts[k])) !== '0x';
  record.deployer = await signer.getAddress();
  const deploy = async (k, a, args) => {
    if (await have(k)) return;
    log(`deploying ${k}…`);
    const c = await new ContractFactory(a.abi, a.bytecode, signer).deploy(...args), tx = c.deploymentTransaction(), r = await tx.wait(plan.confirmations ?? 2);
    record.contracts[k] = await c.getAddress(); record.txs[k] = { hash: tx.hash, block: r.blockNumber }; if (k === 'factory') record.block = r.blockNumber; save();
  };
  const t = (await provider.getBlock('latest')).timestamp, d = new Date(t * 1000);
  const month = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
  await deploy('create2', art.create2, []);
  await deploy('factory', art.factory, [plan.treasury, terms.startMcapUsd, terms.graduationMcapUsd, true, terms.launchFeeUsd]);
  // The monthly trader airdrop distributor, operated by the keeper (a separate one from V2.3's: its own hook pays it).
  await deploy('airdrop', art.distributor, [plan.keeper, 0, record.airdropGenesis ??= month, 'trader-airdrop', Z, Z, Z]);
  if (!await have('hook')) {
    const args = AbiCoder.defaultAbiCoder().encode(['address', 'address', 'address', 'address', 'address', 'address', 'uint256', 'uint256', 'int24'],
      [plan.poolManager, record.contracts.factory, plan.treasury, record.contracts.airdrop, Z, Z, plan.minFeeBps, terms.virtualToken, terms.saleTicks]);
    const initCode = concat([art.hook.bytecode, args]);
    log('mining the hook address…');
    const { salt, address } = await mineHookSalt(record.contracts.create2, initCode);
    if ((await provider.getCode(address)) === '0x') {
      const tx = await new Contract(record.contracts.create2, ['function deploy(bytes,bytes32) returns(address)'], signer).deploy(initCode, salt), r = await tx.wait(plan.confirmations ?? 2);
      record.txs.hook = { hash: tx.hash, block: r.blockNumber };
    }
    record.contracts.hook = address; record.hookSalt = salt; save();
  }
  await deploy('router', art.router, [plan.poolManager, record.contracts.hook]);
  const checks = await lowCapConstructorChecks({ provider, plan, record, art });
  record.constructorChecks = checks; save();
  if (checks.some(c => !c.ok)) throw new Error(`Deployed, but a constructor check failed: ${checks.filter(c => !c.ok).map(c => c.check).join('; ')}. Do not execute the Safe batch.`);
  record.safeBatch = basename(safeBatchPath(recordPath)); record.status = 'awaiting_safe';
  record.pending = { safe: 'Execute the Safe batch (setHook, configureUsdPricing, approveQuote USDC, setGuardian), then run verify.' };
  save(); saveJson(safeBatchPath(recordPath), lowCapSafeBatch(plan, record, art));
  return record;
}

/** Reads every constructor argument back from the chain. */
export async function lowCapConstructorChecks({ provider, plan, record, art = lowCapArtifacts() }) {
  const c = record.contracts, terms = planTerms(plan), out = [], eq = (check, a, b) => out.push({ check, ok: String(a).toLowerCase() === String(b).toLowerCase(), detail: `${a}` });
  const f = new Contract(c.factory, art.factory.abi, provider), h = new Contract(c.hook, art.hook.abi, provider), r = new Contract(c.router, art.router.abi, provider);
  eq('factory treasury', await f.treasury(), plan.treasury);
  eq(`factory start $${terms.startMcapUsd}`, await f.startMcapUsd(), terms.startMcapUsd); eq(`factory graduation $${terms.graduationMcapUsd}`, await f.graduationMcapUsd(), terms.graduationMcapUsd);
  eq('factory requires metadata', await f.requiresMetadata(), true); eq('factory is the low-cap model (24)', await f.MODEL_VERSION(), LOWCAP.modelVersion);
  eq(terms.launchFeeUsd ? `factory launch fee $${terms.launchFeeUsd}` : 'factory launch fee is off', await f.launchFeeUsd(), terms.launchFeeUsd); eq('factory virtual token', await f.virtualToken(), terms.virtualToken);
  eq('factory has launch controls', await f.LAUNCH_CONTROLS_VERSION(), 1);
  eq('hook factory', await h.factory(), c.factory); eq('hook treasury', await h.protocolTreasury(), plan.treasury); eq('hook PoolManager', await h.poolManager(), plan.poolManager);
  eq('hook airdrop vault', await h.traderAirdropVault(), c.airdrop); eq('hook flywheel vault', await h.flywheelVault(), Z); eq('hook holder vault', await h.holderRewardVault(), Z);
  eq('hook is the low-cap model (24)', await h.MODEL_VERSION(), LOWCAP.modelVersion);
  eq('hook virtual token', await h.VIRTUAL_TOKEN(), terms.virtualToken); eq('hook sale ticks', await h.SALE_TICKS(), terms.saleTicks);
  eq('hook minimum fee', await h.minFeeBps(), plan.minFeeBps);
  eq('hook split 50% traders / 30% creator / 20% treasury / 0 / 0', [await h.AIRDROP_BPS(), await h.CREATOR_BPS(), await h.TREASURY_BPS(), await h.FLYWHEEL_BPS(), await h.HOLDER_BPS()].join('/'), '5000/3000/2000/0/0');
  const d = new Contract(c.airdrop, ['function operator() view returns(address)', 'function period() view returns(uint256)'], provider);
  eq('airdrop operator is the keeper', await d.operator(), plan.keeper); eq('airdrop period', await d.period(), 0);
  eq('router hook', await r.hook(), c.hook); eq('router PoolManager', await r.poolManager(), plan.poolManager);
  return out;
}

/** The treasury-only wiring as a Safe Transaction Builder batch. The V2.3 wiring minus setDailyLaunchCap (the low-cap plan sets no cap), with the low-cap USDC virtual quote. */
export function lowCapSafeBatch(plan, record, art = lowCapArtifacts()) {
  const i = new Interface(art.factory.abi), f = record.contracts.factory, terms = planTerms(plan);
  const calls = [['setHook', [record.contracts.hook]], ['configureUsdPricing', [plan.usdFeed, plan.feedMaxAge, plan.usdc]], ['approveQuote', [plan.usdc, lowCapUsdcVirtualQuote(plan)]], ['setGuardian', [plan.guardian]]];
  return withSafeChecksum({ version: '1.0', chainId: String(plan.chainId), createdAt: Date.now(), meta: { name: `ELPIDA low-cap ${plan.name} wiring`, description: `Plan ${record.planSha256.slice(0, 16)}: connect the hook ($${terms.startMcapUsd} to $${terms.graduationMcapUsd}), set USD pricing, approve USDC, set the guardian. Treasury only (no daily launch cap).` },
    transactions: calls.map(([name, args]) => ({ to: f, value: '0', data: i.encodeFunctionData(name, args.map(a => (typeof a === 'bigint' ? a : a))), contractMethod: null, contractInputsValues: null, description: `${name}(${args.join(', ')})` })) }, id);
}

/** After the Safe batch: checks the wiring on chain and marks the record ready. */
export async function verifyLowCap({ provider, plan, record, recordPath, art = lowCapArtifacts() }) {
  const c = record.contracts, f = new Contract(c.factory, art.factory.abi, provider), out = [], eq = (check, a, b) => out.push({ check, ok: String(a).toLowerCase() === String(b).toLowerCase(), detail: `${a}` });
  const terms = planTerms(plan);
  eq('factory hook', await f.hook(), c.hook); eq('USD feed', await f.usdFeed(), plan.usdFeed);
  eq('USDC approved at the low-cap virtual quote', await f.approvedQuotes(plan.usdc), lowCapUsdcVirtualQuote(plan));
  eq('guardian', await f.guardian(), plan.guardian); eq('no daily launch cap (unlimited)', await f.dailyLaunchCap(), 0); eq('launches paused', await f.launchesPaused(), false);
  let fee = 0n, feeReadable = true; try { fee = await f.launchFee(); } catch { feeReadable = false; }
  out.push({ check: terms.launchFeeUsd ? `launch fee $${terms.launchFeeUsd} is quoted in the native coin` : 'launch fee is off', ok: feeReadable && (terms.launchFeeUsd ? fee > 0n : fee === 0n), detail: `${formatEther(fee)} native` });
  let vq = 0n; try { vq = await f.nativeVirtualQuote(); } catch { /* feed */ }
  out.push({ check: 'native start price readable', ok: vq > 0n, detail: `${formatEther(vq)} native virtual quote (start $${terms.startMcapUsd})` });
  record.verify = { at: new Date().toISOString(), checks: out };
  if (out.every(x => x.ok)) record.status = 'ready';
  if (recordPath) saveJson(recordPath, record);
  return out;
}

/**
 * The whole sequence on a local chain with mocks and no key: preflight, deploy, the Safe's batch by impersonation, verify,
 * then a launch with no fee and a guardian stop. Returns { record, checks, verified, launch, guardianPaused }.
 */
export async function rehearseLowCap({ plan: given, fork=null, onForkLaunch=null, recordPath, log = () => {} }) {
  if (recordPath) for (const f of [recordPath, safeBatchPath(recordPath)]) rmSync(f, { force: true });
  const { BrowserProvider } = await import('ethers');
  const { network } = await import('hardhat');
  const connection = await network.create(rehearsalNetwork(given,fork));
  const provider = new BrowserProvider(connection.provider, undefined, { cacheTimeout: -1 });
  provider.pollingInterval = 10;
  try {
    const signers = await Promise.all([0, 1, 2, 3, 4].map(i => provider.getSigner(i))), addrs = await Promise.all(signers.map(s => s.getAddress()));
    const art = lowCapArtifacts(), plan = { ...given, confirmations: 1 };
    const deployMock = async (name, args) => { const a = name === 'PoolManager' ? uniswapV4Artifact('PoolManager') : Object.values(compileV4({ includeMocks: true })).find(e => e[name]?.evm?.bytecode?.object)[name]; const c = await new ContractFactory(a.abi, a.bytecode ?? a.evm.bytecode.object, signers[0]).deploy(...args); await c.waitForDeployment(); return c.getAddress(); };
    const safe = await deployMock('MockSafe', [[addrs[1], addrs[2]], 2]);
    Object.assign(plan,{treasury:safe,keeper:addrs[3],guardian:addrs[4]});
    if (!fork) Object.assign(plan, { chainId: Number((await provider.getNetwork()).chainId), poolManager: await deployMock('PoolManager', [addrs[0]]), usdFeed: await deployMock('MockUsdFeed', [2500n * 10n ** 8n]), usdc: await deployMock('MockUSDC', []) });
    if (usdcDecimals(plan) !== 6) await (await new Contract(plan.usdc, ['function setDecimals(uint8)'], signers[0]).setDecimals(usdcDecimals(plan))).wait();
    if (!fork && nativeSymbol(plan) !== 'ETH') await (await new Contract(plan.usdFeed, ['function setDescription(string)'], signers[0]).setDescription(`${nativeSymbol(plan)} / USD`)).wait();
    for (const a of addrs) if ((await provider.getCode(a)) !== '0x') await provider.send('hardhat_setCode', [a, '0x']);
    const checks = await preflight({ provider, plan, deployer: addrs[0] });
    if (checks.failed.length) throw new Error(`Preflight failed: ${checks.failed.map(c => `${c.check} (${c.detail})`).join('; ')}`);
    const record = await deployLowCap({ provider, signer: signers[0], plan, hash: planHash(JSON.stringify(plan)), approval: null, recordPath: recordPath ?? join(root, 'deployments', `${plan.key}.rehearsal.json`), art, log });
    await provider.send('hardhat_impersonateAccount', [plan.treasury]); await provider.send('hardhat_setBalance', [plan.treasury, '0x' + (10n ** 18n).toString(16)]);
    for (const tx of lowCapSafeBatch(plan, record, art).transactions) await sendAs(provider, plan.treasury, tx.to, tx.data, `Safe batch: ${tx.description ?? tx.to}`);
    const verified = await verifyLowCap({ provider, plan, record, recordPath, art });
    if (verified.some(c => !c.ok)) throw new Error(`Verify failed: ${verified.filter(c => !c.ok).map(c => c.check).join('; ')}`);
    // A real launch with no first buy: the treasury must receive exactly the launch fee (nothing when the fee is off).
    const factory = new Contract(record.contracts.factory, art.factory.abi, signers[0]), before = await provider.getBalance(plan.treasury);
    const expectedFee = await factory.launchFee();
    const receipt = await (await factory.launch('Rehearsal', 'REHEARSE', Z, 125, 0n, 0n, addrs[0], 'ipfs://bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy', false, { value: expectedFee })).wait();
    const launched = receipt.logs.map(l => { try { return factory.interface.parseLog(l); } catch { return null; } }).find(e => e?.name === 'Launched');
    const hook = new Contract(record.contracts.hook, art.hook.abi, provider), info = await hook.launchOf(launched.args.token);
    const feed = new Contract(plan.usdFeed,['function decimals() view returns(uint8)','function latestRoundData() view returns(uint80,int256,uint256,uint256,uint80)'],provider);
    const [,price] = await feed.latestRoundData();
    const terms = planTerms(plan), ethUsd = Number(price)/10**Number(await feed.decimals()), priceTokensPerEth = 1.0001 ** Number(info.upperTick), startMcap = 1e9 / priceTokensPerEth * ethUsd;
    const feeTaken = (await provider.getBalance(plan.treasury)) - before;
    if (fork && onForkLaunch) await onForkLaunch({provider,signer:signers[0],token:launched.args.token,plan,record,
      router:new Contract(record.contracts.router,art.router.abi,signers[0])});
    await sendAs(provider, plan.guardian, record.contracts.factory, new Interface(art.factory.abi).encodeFunctionData('pauseLaunches'), 'guardian stops launches');
    const paused = await new Contract(record.contracts.factory, art.factory.abi, provider).launchesPaused();
    return { record, checks, verified, launch: { token: launched.args.token, startMcapUsd: startMcap, expectedStartMcapUsd: terms.startMcapUsd, feeTaken, expectedFee }, guardianPaused: paused };
  } finally { provider.destroy(); await connection.close(); }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2), arg = n => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : null; }, flag = n => rest.includes(`--${n}`);
  const print = list => { for (const c of list) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.check}${c.detail ? `: ${c.detail}` : ''}`); };
  if (cmd === 'plan') {
    const from = arg('from'); if (!from) throw new Error('usage: plan --from deployments/plans/<chain>-v23.json [--write]');
    const plan = lowCapPlanFrom(JSON.parse(readFileSync(from, 'utf8'))), text = JSON.stringify(plan, null, 1) + '\n', out = join(root, 'deployments', 'plans', `${plan.key}.json`);
    console.log(text); console.log(`terms $${plan.startMcapUsd} to $${plan.graduationMcapUsd}, launch fee ${plan.launchFeeUsd ? `$${plan.launchFeeUsd}` : 'off'}; sha256 ${planHash(text)}`);
    if (flag('write')) { writeFileSync(out, text); console.log(`written: deployments/plans/${plan.key}.json`); }
    else console.log('Draft only. Add --write to save it. Change the terms with ' + `${LOWCAP_ENV.start}, ${LOWCAP_ENV.graduation}, ${LOWCAP_ENV.feeEnabled} and ${LOWCAP_ENV.feeUsd}.`);
    return;
  }
  const planPath = arg('plan'); if (!cmd || !planPath) { console.log('usage: node scripts/lowcap-mainnet-deploy.mjs plan|check|rehearse|deploy|verify (see the header)'); process.exit(2); }
  const { plan, hash } = readPlan(planPath, { local: cmd === 'rehearse' }), recordPath = join(root, 'deployments', `${plan.key}.json`);
  if (!isLowCap(plan)) throw new Error('This plan is not a low-cap plan (model "lowcap-hook"). Use scripts/v2-mainnet-deploy.mjs for V2.3.');
  console.log(`plan ${plan.key} (${plan.name}), sha256 ${hash}, terms $${plan.startMcapUsd} to $${plan.graduationMcapUsd}, launch fee ${plan.launchFeeUsd ? `$${plan.launchFeeUsd}` : 'off'}`);
  if (cmd === 'rehearse') {
    const r = await rehearseLowCap({ plan, recordPath: join(dirname(recordPath), `${plan.key}.rehearsal.json`), log: m => console.log(m) });
    print(r.checks); print(r.record.constructorChecks); print(r.verified);
    console.log(`rehearsal launch ${r.launch.token}: starts at $${r.launch.startMcapUsd.toFixed(2)} (plan $${r.launch.expectedStartMcapUsd}); fee taken ${r.launch.feeTaken} (expected ${r.launch.expectedFee}); guardian stop works: ${r.guardianPaused}`);
    return;
  }
  const rpc = process.env.ELPIDA_MAINNET_RPC_URL; if (!rpc) throw new Error('Set ELPIDA_MAINNET_RPC_URL.');
  const provider = new JsonRpcProvider(rpc, undefined, { staticNetwork: true });
  if (cmd === 'check') { const d = arg('deployer'); if (d && !isAddress(d)) throw new Error('--deployer takes the deployer wallet address (never the key).'); const c = await preflight({ provider, plan, deployer: d ? getAddress(d) : null }); print(c); process.exit(c.failed.length ? 1 : 0); }
  if (cmd === 'verify') { const out = await verifyLowCap({ provider, plan, record: JSON.parse(readFileSync(recordPath, 'utf8')), recordPath }); print(out); process.exit(out.every(c => c.ok) ? 0 : 1); }
  if (cmd === 'deploy') {
    const approval = approvalFor(plan.key, hash);
    const key = deployerKey(process.env.ELPIDA_MAINNET_DEPLOYER_KEY ?? await askHidden('Deployer private key (hidden, then Enter): '));
    const signer = new Wallet(key, provider), c = await preflight({ provider, plan, deployer: signer.address }); print(c);
    if (c.failed.length) throw new Error('Preflight failed. Nothing was deployed.');
    const record = await deployLowCap({ provider, signer, plan, hash, approval, recordPath, log: m => console.log(m) });
    print(record.constructorChecks);
    console.log(`deployed. Record: deployments/${plan.key}.json. Safe batch: deployments/${record.safeBatch}. Next: execute it in the Safe, then run verify.`);
    return;
  }
  throw new Error(`unknown command ${cmd}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch(e => { console.error(e.message); process.exit(1); });
