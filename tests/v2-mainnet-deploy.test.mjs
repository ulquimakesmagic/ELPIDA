// The gated V2 mainnet deployment path (audit DEP-01, 11 November 2026): refuses without an approval for the exact plan,
// refuses a treasury that is not a 2-of-N Safe, deploys at $20,000, reads every constructor argument back, writes the
// Safe batch, and after the batch the deployment is wired, starts tokens at $20,000 and can be stopped by the guardian.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readPlan, planHash, approvalFor, rehearse, preflight, deployerGas, rehearsalNetwork, devRpc, blockscoutHolder, minedOrExplained, APPROVAL_STATEMENT } from '../scripts/v2-mainnet-deploy.mjs';
import * as ethersForGas from 'ethers';

const PLAN = new URL('../deployments/plans/base-mainnet.json', import.meta.url);

test('the Base plan names three distinct roles (a plan missing one is refused), and nothing deploys without an approval for that exact plan', t => {
  const { plan } = readPlan(PLAN);
  assert.equal(new Set([plan.treasury, plan.keeper, plan.guardian].map(a => a.toLowerCase())).size, 3, 'treasury, keeper and guardian are three different wallets');
  const dir0 = mkdtempSync(join(tmpdir(), 'elpida-plan-')); t.after(() => rmSync(dir0, { recursive: true, force: true }));
  const missing = join(dir0, 'base-mainnet.json');
  writeFileSync(missing, JSON.stringify({ ...JSON.parse(readFileSync(PLAN, 'utf8')), treasury: null }));
  assert.throws(() => readPlan(missing), /no treasury/);
  assert.equal(plan.chainId, 8453); assert.equal(plan.startMcapUsd, 20_000);
  const dir = mkdtempSync(join(tmpdir(), 'elpida-approval-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const hash = planHash('{"key":"base-mainnet"}');
  assert.throws(() => approvalFor('base-mainnet', hash, dir), /No approval for this plan/);
  const file = join(dir, `base-mainnet-${hash.slice(0, 16)}.json`);
  writeFileSync(file, JSON.stringify({ planSha256: planHash('another plan'), approvedBy: 'Malik', date: '2026-11-20', statement: APPROVAL_STATEMENT }));
  assert.throws(() => approvalFor('base-mainnet', hash, dir), /different plan/);
  writeFileSync(file, JSON.stringify({ planSha256: hash, approvedBy: 'Malik', date: '2026-11-20', statement: 'ok' }));
  assert.throws(() => approvalFor('base-mainnet', hash, dir), /incomplete/);
  writeFileSync(file, JSON.stringify({ planSha256: hash, approvedBy: 'Malik', date: '2026-11-20', statement: APPROVAL_STATEMENT }));
  assert.equal(approvalFor('base-mainnet', hash, dir, Date.parse('2026-11-21')).approvedBy, 'Malik');
  assert.throws(() => approvalFor('base-mainnet', hash, dir, Date.parse('2026-12-10')), /older than 14 days/, 'the gate\'s 14-day limit (#234)');
});

test('rehearsal: preflight, deploy at $20,000, constructor read-back, Safe batch, verify, a $20,000 launch and the guardian stop', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'elpida-rehearsal-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { plan } = readPlan(PLAN, { local: true }), recordPath = join(dir, 'base-mainnet.rehearsal.json');
  const r = await rehearse({ plan, recordPath });
  assert.equal(r.checks.failed.length, 0, JSON.stringify(r.checks.failed));
  assert.ok(r.record.constructorChecks.length >= 18 && r.record.constructorChecks.every(c => c.ok), JSON.stringify(r.record.constructorChecks.filter(c => !c.ok)));
  assert.ok(r.verified.every(c => c.ok)); assert.equal(r.record.status, 'ready');
  assert.ok(r.record.constructorChecks.some(c => /gate \(#234\)/.test(c.check) && c.ok), 'the #234 gate comparison ran and passed');
  assert.equal(r.record.gate.plan.startMcapUsd, 20_000);
  assert.ok(r.launch.startMcapUsd >= 20_000 * 0.999 && r.launch.startMcapUsd <= 20_000 * 1.002, `starts at $${r.launch.startMcapUsd}`);
  assert.equal(r.guardianPaused, true);
  const saved = JSON.parse(readFileSync(recordPath, 'utf8'));
  for (const k of ['create2', 'factory', 'airdrop', 'holder', 'flywheel', 'hook', 'router']) assert.match(saved.contracts[k], /^0x[0-9a-fA-F]{40}$/, k);
  assert.ok(existsSync(recordPath.replace(/\.json$/, '-safe-batch.json')));
  const batch = JSON.parse(readFileSync(recordPath.replace(/\.json$/, '-safe-batch.json'), 'utf8'));
  assert.deepEqual(batch.transactions.map(x => x.description.split('(')[0]), ['setHook', 'configureUsdPricing', 'approveQuote', 'setGuardian', 'setDailyLaunchCap']);
});

test('BNB Chain rehearsal: BNB / USD feed, 18-decimal USDC approved at 25,000e18, the same $20,000 launch and the guardian stop', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'elpida-bnb-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { plan } = readPlan(new URL('../deployments/plans/bnb-mainnet.json', import.meta.url), { local: true });
  assert.equal(plan.chainId, 56); assert.equal(plan.usdcDecimals, 18); assert.equal(plan.nativeSymbol, 'BNB');
  const r = await rehearse({ plan, recordPath: join(dir, 'bnb-mainnet.rehearsal.json') });
  assert.equal(r.checks.failed.length, 0, JSON.stringify(r.checks.failed));
  assert.ok(r.checks.some(c => c.check === 'BNB/USD feed is BNB / USD' && c.ok) && r.checks.some(c => c.check === 'USDC has 18 decimals' && c.ok));
  assert.ok(r.verified.some(c => c.check === 'USDC approved at $25,000 virtual' && c.ok && c.detail === String(25_000n * 10n ** 18n)), JSON.stringify(r.verified));
  assert.ok(r.launch.startMcapUsd >= 20_000 * 0.999 && r.launch.startMcapUsd <= 20_000 * 1.002, `starts at $${r.launch.startMcapUsd}`);
  assert.equal(r.guardianPaused, true);
});

test('stock rehearsal: the treasury approves a feed-priced stock, a launch pairs with it at $20,000, and a buy and full sell move it through the router', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'elpida-stock-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { plan } = readPlan(PLAN, { local: true });
  const r = await rehearse({ plan, recordPath: join(dir, 'stock.rehearsal.json'), stocks: [{ mock: true, price: 412.5 }] });
  assert.equal(r.stocks.length, 1);
  const [s] = r.stocks;
  assert.ok(s.ok, JSON.stringify(s));
  assert.ok(s.startMcapUsd > 19_960 && s.startMcapUsd < 20_060, `starts at $${s.startMcapUsd}`);
  assert.equal(r.guardianPaused, true, 'the guardian stop still runs after the stock launches');
});

test('preflight refuses a treasury that is a plain wallet or a 1-of-N Safe, and a shared keeper', async t => {
  const { network } = await import('hardhat'), { BrowserProvider, ContractFactory } = await import('ethers'), { compileV4 } = await import('../scripts/compile-v4.mjs');
  const connection = await network.create('localCancun'), provider = new BrowserProvider(connection.provider, undefined, { cacheTimeout: -1 });
  t.after(async () => { provider.destroy(); await connection.close(); });
  const signers = await Promise.all([0, 1, 2, 3].map(i => provider.getSigner(i))), a = await Promise.all(signers.map(s => s.getAddress()));
  const art = Object.values(compileV4({ includeMocks: true })).find(e => e.MockSafe)?.MockSafe;
  const deploySafe = async threshold => { const c = await new ContractFactory(art.abi, art.evm.bytecode.object, signers[0]).deploy([a[1], a[2]], threshold); await c.waitForDeployment(); return c.getAddress(); };
  const base = { key: 'x', name: 'x', chainId: Number((await provider.getNetwork()).chainId), startMcapUsd: 20_000, minFeeBps: 100, dailyLaunchCap: 10, feedMaxAge: 86_400, keeper: a[2], guardian: a[3], poolManager: a[0], usdFeed: a[0], usdc: a[0] };
  const failed = async plan => (await preflight({ provider, plan })).failed.map(c => c.check);
  assert.ok((await failed({ ...base, treasury: a[1] })).includes('treasury is a Safe, 2-of-N or stricter'), 'a plain wallet');
  assert.ok((await failed({ ...base, treasury: await deploySafe(1) })).includes('treasury is a Safe, 2-of-N or stricter'), '1-of-2');
  assert.ok(!(await failed({ ...base, treasury: await deploySafe(2) })).includes('treasury is a Safe, 2-of-N or stricter'), '2-of-2 passes');
  assert.ok((await failed({ ...base, treasury: await deploySafe(2), keeper: a[3] })).includes('treasury, keeper, guardian and deployer are four different wallets'));
  assert.ok((await failed({ ...base, treasury: await deploySafe(2), startMcapUsd: 50 })).includes('start market cap $20,000'));
});

test('the deployer key is taken cleanly from a messy paste, and never echoed in an error', async () => {
  const { deployerKey } = await import('../scripts/v2-mainnet-deploy.mjs');
  const hex = 'ab'.repeat(32);
  assert.equal(deployerKey(hex), '0x' + hex);
  assert.equal(deployerKey(`  0x${hex}\r\n`), '0x' + hex);
  assert.equal(deployerKey(`\x1b[200~${hex}\x1b[201~`), '0x' + hex, 'VS Code bracketed paste');
  assert.throws(() => deployerKey('not a key'), e => /not a private key/.test(e.message) && !e.message.includes('not a key'));
  assert.throws(() => deployerKey(`${hex} ${'cd'.repeat(32)}`), /More than one/);
  assert.throws(() => deployerKey('ab'.repeat(33)), e => /not a private key/.test(e.message) && !e.message.includes('abab'));
});

test('a pasted recovery phrase is refused at once and never echoed', async () => {
  const { deployerKey } = await import('../scripts/v2-mainnet-deploy.mjs');
  const phrase = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima';
  for (const input of [phrase, `\x1b[200~${phrase}\x1b[201~`, `${phrase} mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray`])
    assert.throws(() => deployerKey(input), e => /recovery phrase/.test(e.message) && !/alpha|bravo|lima/.test(e.message));
});

test('Ink and X Layer rehearsal forks use the configured generic chain history',async ()=>{
  const {default:config}=await import('../hardhat.config.js');
  for (const chainId of [57073,196]) {
    const options=rehearsalNetwork({chainId},'https://fork.example');
    assert.equal(options.chainType,config.chainDescriptors[chainId].chainType);
    assert.equal(options.override.chainId,chainId);
    assert.equal(rehearsalNetwork({chainId},null),'localCancun');
  }
  assert.equal(rehearsalNetwork({chainId:8453},'https://fork.example').chainType,undefined);
});

test('a fork rehearsal runs under the real chain ID, so the network preflight passes (Base fork reported 31337)', async () => {
  const base = JSON.parse(readFileSync(join(process.cwd(), 'deployments', 'plans', 'base-mainnet.json'), 'utf8'));
  const forked = rehearsalNetwork(base, 'https://base.example/rpc');
  assert.equal(forked.override.chainId, 8453);
  assert.deepEqual(forked.override.forking, { url: 'https://base.example/rpc', enabled: true });
  assert.equal(rehearsalNetwork(base, null), 'localCancun', 'a local rehearsal keeps the default chain');
  // Hardhat accepts the chain ID override and reports it (forking itself needs a real RPC, so it is left out here).
  const { network } = await import('hardhat');
  const connection = await network.create({ network: forked.network, override: { chainId: forked.override.chainId } });
  try { assert.equal(Number(await connection.provider.request({ method: 'eth_chainId' })), 8453); } finally { await connection.close(); }
});

test('--node: the stock rehearsal runs on a dev node someone else started (as with anvil for Base B20 stocks)', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'elpida-node-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  // An HTTP JSON-RPC dev node standing in for `anvil --fork-url … --hardfork base:Cobalt`.
  const { network } = await import('hardhat');
  const server = await network.createServer('localCancun', '127.0.0.1', 0), { address, port } = await server.listen();
  t.after(() => server.close());
  const { plan } = readPlan(PLAN, { local: true });
  // As on Base: the well-known test key used as the keeper carries someone's EIP-7702 delegation on the real chain.
  const { JsonRpcProvider } = await import('ethers'), rpc = new JsonRpcProvider(`http://${address}:${port}`);
  const keeper = (await rpc.send('eth_accounts', []))[3];
  await rpc.send('hardhat_setCode', [keeper, '0xef0100' + '11'.repeat(20)]); rpc.destroy();
  // A record left by an earlier rehearsal of another plan (another test Safe) must not stop this one.
  writeFileSync(join(dir, 'node.rehearsal.json'), JSON.stringify({ planSha256: 'an earlier run', contracts: {}, txs: {} }));
  // The stock is held only by the Uniswap v4 PoolManager and no explorer is given: the PoolManager lends it on the fork.
  const lines = [];
  const r = await rehearse({ plan, node: `http://${address}:${port}`, local: true, recordPath: join(dir, 'node.rehearsal.json'), stocks: [{ mock: true, price: 412.5, inPoolManager: true, inPoolManagerUsd: 7_900 }], log: m => lines.push(m) });
  assert.ok(lines.some(m => /funded from the Uniswap v4 PoolManager/.test(m)), lines.join('\n'));
  assert.equal(r.checks.failed.length, 0, JSON.stringify(r.checks.failed));
  assert.ok(r.verified.every(c => c.ok));
  assert.ok(r.launch.startMcapUsd >= 20_000 * 0.999 && r.launch.startMcapUsd <= 20_000 * 1.002, `starts at $${r.launch.startMcapUsd}`);
  assert.ok(r.stocks[0].ok, JSON.stringify(r.stocks[0]));
  // Graduation with the stock as the pair: past the ×5 milestone, then trading in the graduated pool.
  assert.ok(r.stocks[0].graduation?.ok, JSON.stringify(r.stocks[0].graduation));
  assert.ok(r.stocks[0].graduation.raisedUsd > 30_000 && r.stocks[0].graduation.raisedUsd < 32_500, `raised $${r.stocks[0].graduation.raisedUsd}`);
  // The PoolManager held only $7,900 (like SNDKc on Base): the stock went back into it with each buy, so chunks reached it.
  assert.ok(r.stocks[0].graduation.chunks > 4, `bought in ${r.stocks[0].graduation.chunks} chunks`);
  assert.ok(lines.some(m => /^ok {3}graduation mSTK: graduated at the ×5 milestone, raising .* \(bought in \d+ chunks\)/.test(m)), lines.join('\n'));
  assert.equal(r.guardianPaused, true);
});

test('devRpc falls back to the anvil_ name when a node does not know the hardhat_ alias', async () => {
  const sent = [];
  const anvilOnly = { send: async (method, params) => { sent.push(method); if (method.startsWith('hardhat_')) throw Object.assign(new Error('the method hardhat_impersonateAccount does not exist/is not available'), { error: { code: -32601 } }); return true; } };
  assert.equal(await devRpc(anvilOnly, 'impersonateAccount', ['0x0000000000000000000000000000000000000001']), true);
  assert.deepEqual(sent, ['hardhat_impersonateAccount', 'anvil_impersonateAccount']);
  const broken = { send: async () => { throw new Error('connection refused'); } };
  await assert.rejects(devRpc(broken, 'setBalance', []), /connection refused/, 'a real failure is not retried under another name');
});

test('blockscoutHolder prefers a plain wallet and falls back to a contract holder (Coinbase stock holders are mostly contracts)', async t => {
  const realFetch = globalThis.fetch; t.after(() => { globalThis.fetch = realFetch; });
  const wallet = '0x00000000000000000000000000000000000000a1', contract = '0x00000000000000000000000000000000000000c1';
  const respond = items => { globalThis.fetch = async () => ({ ok: true, json: async () => ({ items }) }); };
  const balances = new Map([[wallet.toLowerCase(), 50n], [contract.toLowerCase(), 10n ** 12n]]);
  const provider = { call: async tx => '0x' + (balances.get(('0x' + tx.data.slice(-40)).toLowerCase()) ?? 0n).toString(16).padStart(64, '0'), getNetwork: async () => ({ chainId: 8453n }), _getConnection: () => ({}) };
  const find = blockscoutHolder('https://base.blockscout.com', provider);
  respond([{ address: { hash: contract, is_contract: true } }, { address: { hash: wallet, is_contract: false } }]);
  assert.equal(await find('0x00000000000000000000000000000000000000f0', 40n), wallet, 'a wallet with enough comes first');
  assert.equal(await find('0x00000000000000000000000000000000000000f0', 10n ** 6n), contract, 'otherwise a contract holder with enough');
  respond([{ address: { hash: wallet, is_contract: false } }]);
  await assert.rejects(find('0x00000000000000000000000000000000000000f0', 10n ** 6n), /none of the explorer's 1 listed holders has enough/);
  globalThis.fetch = async () => ({ ok: false, status: 403 });
  await assert.rejects(find('0x00000000000000000000000000000000000000f0', 1n), /HTTP 403/, 'says why the explorer gave nothing');
});

test('a rehearsal transaction that is never mined fails with its step and hash instead of hanging', async () => {
  const sent = [];
  const stuck = {
    waitForTransaction: async () => { throw Object.assign(new Error('timeout'), { code: 'TIMEOUT' }); },
    send: async method => { sent.push(method); return null; },
    getTransaction: async () => ({ nonce: 7, maxFeePerGas: 1000n }),
  };
  await assert.rejects(minedOrExplained(stuck, '0xabc', 'treasury approval', { waitMs: 1 }), /treasury approval: transaction 0xabc was not mined within 0 s \(pending, nonce 7, max fee 1000\)/);
  assert.deepEqual(sent, ['evm_mine'], 'one evm_mine nudge before giving up');
  const reverted = { waitForTransaction: async () => ({ status: 0 }), send: async () => null };
  await assert.rejects(minedOrExplained(reverted, '0xdef', 'buy'), /buy: transaction 0xdef reverted/);
  const fine = { waitForTransaction: async () => ({ status: 1, logs: [] }), send: async () => null };
  assert.equal((await minedOrExplained(fine, '0x1', 'sell')).status, 1);
});

test('rehearse --only re-runs named stocks and refuses a name that is not in the list', async () => {
  const { spawnSync } = await import('node:child_process');
  const run = only => spawnSync(process.execPath, ['scripts/v2-mainnet-deploy.mjs', 'rehearse', '--plan', 'deployments/plans/base-mainnet.json', '--node', 'http://127.0.0.1:1', '--stocks', 'config/stocks/candidates/base-coinbase.json', '--only', only], { encoding: 'utf8', timeout: 60_000 });
  assert.match(run('GOOGLc,NOPE').stderr, /--only names a stock that is not in .*base-coinbase\.json: GOOGLC, NOPE/);
  // Known names pass the filter and the run goes on to the node (unreachable here), so the error is about the node.
  assert.doesNotMatch(run('googlc, TSLAc').stderr, /--only names a stock/);
});

test('rehearsal: the guardian stop runs as the plan\'s own guardian when it is none of the test wallets (BNB fork, 21 Nov)', async () => {
  const { guardianStop } = await import('../scripts/v2-mainnet-deploy.mjs');
  const guardian = '0x00000000000000000000000000000000000Ab0C1', factory = '0x' + '22'.repeat(20), calls = [];
  const provider = { send: async (m, p) => { calls.push([m, p?.[0]]); return m === 'eth_sendTransaction' ? '0x' + 'aa'.repeat(32) : null; }, waitForTransaction: async () => ({ status: 1 }) };
  const notGuardian = { sendTransaction: async () => assert.fail('a test wallet must not send the stop') };
  await guardianStop({ provider, signers: [notGuardian], addrs: ['0x' + '11'.repeat(20)], guardian, factory });
  assert.deepEqual(calls.map(c => c[0]), ['hardhat_impersonateAccount', 'hardhat_setBalance', 'eth_sendTransaction']);
  assert.equal(calls[2][1].from, guardian); assert.equal(calls[2][1].to, factory); const { id } = await import('ethers'); assert.equal(calls[2][1].data, id('pauseLaunches()').slice(0, 10));
  let sent = null;
  await guardianStop({ provider, signers: [{ sendTransaction: async tx => { sent = tx; return { wait: async () => ({}) }; } }], addrs: [guardian], guardian, factory });
  assert.equal(sent.to, factory, 'a test wallet that is the guardian sends it itself');
});

test('V2.3 rehearsal: no flywheel or holder vault, the hook splits 50 / 30 / 20, the same $20,000 launch and guardian stop', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'elpida-v23-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { plan } = readPlan(new URL('../deployments/plans/base-mainnet-v23.json', import.meta.url), { local: true });
  assert.equal(plan.model, 'v2.3-hook'); assert.equal(plan.key, 'base-mainnet-v23');
  const recordPath = join(dir, 'base-mainnet-v23.rehearsal.json'), r = await rehearse({ plan, recordPath });
  assert.equal(r.checks.failed.length, 0, JSON.stringify(r.checks.failed));
  assert.ok(r.record.constructorChecks.every(c => c.ok), JSON.stringify(r.record.constructorChecks.filter(c => !c.ok)));
  assert.ok(r.record.constructorChecks.some(c => /hook is V2\.3/.test(c.check)) && r.record.constructorChecks.some(c => /50% traders/.test(c.check)));
  assert.ok(r.verified.every(c => c.ok)); assert.equal(r.record.status, 'ready'); assert.equal(r.record.model, 'v2.3-hook');
  const saved = JSON.parse(readFileSync(recordPath, 'utf8'));
  assert.equal(saved.contracts.flywheel, undefined); assert.equal(saved.contracts.holder, undefined);
  for (const k of ['create2', 'factory', 'airdrop', 'hook', 'router']) assert.match(saved.contracts[k], /^0x[0-9a-fA-F]{40}$/, k);
  assert.ok(r.launch.startMcapUsd >= 20_000 * 0.999 && r.launch.startMcapUsd <= 20_000 * 1.002, `starts at $${r.launch.startMcapUsd}`);
  assert.equal(r.guardianPaused, true);
  assert.match(JSON.parse(readFileSync(recordPath.replace(/\.json$/, '-safe-batch.json'), 'utf8')).meta.name, /^ELPIDA V2\.3 /);
});

test('deployer gas follows the fee right now when the plan gives deployGas, never below the floor', () => {
  const { parseEther: eth } = ethersForGas;
  const plan = { minDeployerBalance: '0.003', deployGas: 15_000_000 };
  const gwei = n => BigInt(Math.round(n * 1e9));
  // base 0.3 gwei, tip 0.05: ethers reports max fee 0.65. Need 15M × (0.375 + 0.05) gwei = 0.006375 ETH.
  const low = { maxFeePerGas: gwei(0.65), maxPriorityFeePerGas: gwei(0.05) };
  assert.equal(deployerGas({ balance: eth('0.0064'), plan, feeData: low }).ok, true);
  assert.equal(deployerGas({ balance: eth('0.0063'), plan, feeData: low }).ok, false);
  assert.match(deployerGas({ balance: eth('0.0064'), plan, feeData: low }).detail, /0\.006375 needed at 0\.425 gwei/);
  // Very low fee: the floor applies.
  const tiny = { maxFeePerGas: gwei(0.05), maxPriorityFeePerGas: gwei(0.01) };
  assert.equal(deployerGas({ balance: eth('0.0029'), plan, feeData: tiny }).ok, false);
  assert.equal(deployerGas({ balance: eth('0.003'), plan, feeData: tiny }).ok, true);
  // Legacy gasPrice only, and no fee data at all.
  assert.equal(deployerGas({ balance: eth('0.015'), plan, feeData: { gasPrice: gwei(1) } }).ok, true);
  assert.equal(deployerGas({ balance: eth('0.014'), plan, feeData: { gasPrice: gwei(1) } }).ok, false);
  assert.match(deployerGas({ balance: eth('0.004'), plan }).detail, /fixed minimum/);
  // Plans without deployGas keep the fixed minimum.
  assert.equal(deployerGas({ balance: eth('0.0099'), plan: { minDeployerBalance: '0.01' }, feeData: low }).ok, false);
  assert.equal(deployerGas({ balance: eth('0.01'), plan: {} }).ok, true);
});
