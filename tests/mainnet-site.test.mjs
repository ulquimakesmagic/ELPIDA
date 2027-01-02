// The mainnet site (ELPIDA_MODE=mainnet, 17 November 2026): a mainnet appears only once its V2 deployment record is
// ready; the server uses a private RPC; the keeper collects fees and pays creator rewards only; the production guard
// refuses a mainnet site that is not ready.
import test from 'node:test';
import assert from 'node:assert/strict';
import { getAddress } from 'ethers';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Wallet } from 'ethers';
import { EVM_MAINNETS, mainnetNetwork, serverRpcUrl } from '../packages/core/mainnets.mjs';
import { loadEvmNetworks, withoutUnconnected, siteMode } from '../apps/api/evm-networks.mjs';
import { productionGuard } from '../apps/api/production-guard.mjs';
import { configuredV2Keeper } from '../apps/api/v2-keeper.mjs';
import { usdOracles } from '../packages/core/usd-oracles.mjs';
import { PriceKeeper } from '../apps/api/price-keeper.mjs';
import { evmTestnets } from '../packages/core/networks.mjs';

const base = EVM_MAINNETS.find(n => n.key === 'base-mainnet');
const a = n => '0x' + n.toString(16).padStart(40, '0');
const keeper = Wallet.createRandom();
const plan = { ...JSON.parse(readFileSync(new URL('../deployments/plans/base-mainnet.json', import.meta.url), 'utf8')), treasury: a(0xa1), keeper: keeper.address, guardian: a(0xa3) };
const record = { network: 'base-mainnet', chainId: 8453, status: 'ready', block: 38_000_000, planSha256: 'f'.repeat(64), approval: 'base-mainnet-ffffffffffffffff.json', gitCommit: 'abc1234',
  contracts: { create2: a(1), factory: a(2), airdrop: a(3), holder: a(4), flywheel: a(5), hook: a(6), router: a(7) } };

test('Base mainnet appears only from a ready deployment record, with the V2 contracts, plan addresses and deploy block', () => {
  const { net } = mainnetNetwork(base, record, plan);
  assert.equal(net.key, 'base-mainnet'); assert.equal(net.chainId, 8453); assert.equal(net.mainnet, true); assert.equal(net.enabled, true);
  assert.deepEqual(net.v2.shared, { factory: a(2), hook: a(6), router: a(7), airdrop: a(3), holder: a(4), flywheel: a(5), model: 'v2-hook', split: { creator: 30, traders: 30, flywheel: 10, holders: 10, treasury: 20 }, keeper: keeper.address, treasury: a(0xa1), block: 38_000_000, minFeeBps: 100, distributions: false });
  assert.equal(net.v4.poolManager, plan.poolManager);
  assert.deepEqual(net.usd, { feed: plan.usdFeed, usdc: plan.usdc, maxAge: 1500 });
  assert.equal(net.shared, undefined, 'no Model 10 launchpad on mainnet');
  assert.equal(net.rpcUrl, 'https://mainnet.base.org', 'browsers get the public RPC');
  assert.equal('planKey' in net, false);
  for (const [why, r, p] of [
    [/no mainnet deployment record/, null, plan],
    [/"awaiting_safe", not "ready"/, { ...record, status: 'awaiting_safe' }, plan],
    [/for chain 84532/, { ...record, chainId: 84532 }, plan],
    [/has no hook/, { ...record, contracts: { ...record.contracts, hook: null } }, plan],
    [/plan has no keeper/, record, { ...plan, keeper: null }],
    [/no deploy block/, { ...record, block: 0 }, plan],
  ]) { const out = mainnetNetwork(base, r, p); assert.equal(out.net, null); assert.match(out.reason, why); }
});

test('the server runs the testnets unless ELPIDA_MODE=mainnet, and then only ready mainnets', t => {
  const root = mkdtempSync(join(tmpdir(), 'elpida-mainnet-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'deployments', 'plans'), { recursive: true });
  writeFileSync(join(root, 'deployments', 'plans', 'base-mainnet.json'), JSON.stringify(plan));
  writeFileSync(join(root, 'deployments', 'plans', 'arbitrum-mainnet-v23.json'), readFileSync(new URL('../deployments/plans/arbitrum-mainnet-v23.json', import.meta.url)));
  writeFileSync(join(root, 'deployments', 'plans', 'hyperevm-mainnet-v23.json'), readFileSync(new URL('../deployments/plans/hyperevm-mainnet-v23.json', import.meta.url)));
  assert.equal(siteMode({}), 'testnet'); assert.equal(siteMode({ ELPIDA_MODE: ' Mainnet ' }), 'mainnet');
  assert.equal(loadEvmNetworks({ env: {}, root }).networks, evmTestnets);
  const none = loadEvmNetworks({ env: { ELPIDA_MODE: 'mainnet' }, root });
  assert.deepEqual(none.networks, []); assert.match(none.skipped[0].reason, /no mainnet deployment record/);
  writeFileSync(join(root, 'deployments', 'base-mainnet.json'), JSON.stringify(record));
  const ready = loadEvmNetworks({ env: { ELPIDA_MODE: 'mainnet' }, root });
  assert.deepEqual(ready.networks.map(n => n.key), ['base-mainnet']);
  assert.deepEqual(ready.skipped.map(s => s.key), ['bnb-mainnet', 'robinhood-mainnet', 'ethereum-mainnet', 'arbitrum-mainnet', 'hyperevm-mainnet', 'elysium-mainnet', 'xlayer-mainnet', 'ink-mainnet'], 'the other mainnets wait for their own records');
  assert.ok(ready.skipped.every(s => /no mainnet deployment record yet/.test(s.reason)));
  assert.ok(ready.networks.every(n => n.mainnet), 'no testnet on the mainnet site');
  writeFileSync(join(root, 'deployments', 'base-mainnet.json'), '{ not json');
  assert.match(loadEvmNetworks({ env: { ELPIDA_MODE: 'mainnet' }, root }).skipped.find(s => s.key === 'base-mainnet').reason, /could not be read/);
});

test('Arbitrum is back (1 Jan 2027) on its V2.3 contracts, indexed from the block before which nothing launched', () => {
  const live = loadEvmNetworks({ env: { ELPIDA_MODE: 'mainnet' } }), net = live.networks.find(n => n.key === 'arbitrum-mainnet');
  const rec = JSON.parse(readFileSync(new URL('../deployments/arbitrum-mainnet-v23.json', import.meta.url), 'utf8'));
  assert.equal(net.v2.shared.factory, rec.contracts.factory); assert.equal(net.v2.shared.model, 'v2.3-hook');
  assert.equal(net.v2.shared.usdcAirdrop, rec.contracts.usdcAirdrop, 'the trader airdrop has its USDC contract');
  assert.equal(net.v2.lowcap, undefined, 'the $3K launchpad was never deployed there, so it is not offered');
  assert.ok(rec.scanFrom > rec.block); assert.equal(net.v2.shared.block, rec.scanFrom);
  // `scanFrom` only ever moves the start forward; the other chains read from their deploy block.
  const at = scanFrom => mainnetNetwork(EVM_MAINNETS.find(n => n.chainId === 8453), { ...record, scanFrom }, plan).net.v2.shared.block;
  assert.equal(at(undefined), record.block); assert.equal(at(record.block - 1), record.block); assert.equal(at(record.block + 5), record.block + 5);
});

test('a retired chain is left out with its reason, and the flag never reaches the browser', () => {
  const mainnets = EVM_MAINNETS.map(n => (n.key === 'arbitrum-mainnet' ? { ...n, retired: true } : n)), out = loadEvmNetworks({ env: { ELPIDA_MODE: 'mainnet' }, mainnets });
  assert.ok(!out.networks.some(n => n.key === 'arbitrum-mainnet'));
  assert.match(out.skipped.find(s => s.key === 'arbitrum-mainnet').reason, /retired/);
  assert.ok(out.networks.every(n => n.retired === undefined));
});

test('Elysium uses the verified V2.3 record, native HYPE and the relayed launch price', () => {
  const net = loadEvmNetworks({ env: { ELPIDA_MODE: 'mainnet' } }).networks.find(n => n.key === 'elysium-mainnet');
  const read = key => JSON.parse(readFileSync(new URL(`../deployments/${key}.json`, import.meta.url), 'utf8'));
  const plan = read('plans/elysium-mainnet-v23'), release = read('elysium-mainnet-v23');
  assert.equal(net.chainId, 99901);
  assert.equal(net.nativeCurrency.symbol, 'HYPE');
  assert.equal(net.rpcUrl, 'https://elysium-rpc.publicnode.com');
  assert.equal(net.v2.shared.model, 'v2.3-hook');
  assert.equal(net.v2.shared.factory, release.contracts.factory);
  assert.deepEqual(usdOracles({}, [net])[net.key], { feed: plan.usdFeed, usdc: plan.usdc, maxAge: plan.feedMaxAge, available: true, source: 'Chainlink HYPE / USD relayed from HyperEVM' });
  assert.equal(net.v2.shared.usdcAirdrop, release.contracts.usdcAirdrop, 'the USDC trader airdrop deployed on 1 Dec 2026');
  assert.equal(release.contracts.usdcAirdrop, '0x84B5af2d2fa874833838Ad0BF7bAEaDA075A129A');
  // Every payout-DEX address must carry a valid checksum: ethers refuses a mis-cased one (1 Dec 2026).
  for (const k of ['router', 'quoter', 'weth']) assert.equal(getAddress(net.payoutDex[k].toLowerCase()), net.payoutDex[k], k);
  assert.deepEqual({ ...net.payoutDex }, { name: 'Uniswap v3', router: '0x2d01411773c8C24805306E89A41F7855C3c4Fe65', quoter: '0x204FAca1764B154221e35c0d20aBb3c525710498', weth: '0xbA876237B0F021A6c6D852d6c26E107997cC5E81', routerVersion: 2 });
});

const evm = () => ({ mode: 'mainnet', networks: [mainnetNetwork(base, record, plan).net], skipped: [] });
const goodEnv = () => ({ ELPIDA_PUBLIC_URL: 'https://elpida.fun', PINATA_JWT: 'x', RAILWAY_VOLUME_MOUNT_PATH: '/data', ELPIDA_BACKUP_ENABLED: 'true', ELPIDA_BACKUP_MIRROR_S3_ENDPOINT: 'https://r2.example',
  ELPIDA_RPC_8453: 'https://base-mainnet.g.alchemy.com/v2/k', ELPIDA_V2_KEEPER_KEY: keeper.privateKey });
const disabledSolana = { key: 'solana-mainnet', mainnet: true, deployment: null, disabled: true };
const codes = r => r.errors.map(e => e.code).sort();

test('the production guard passes a ready mainnet site and names what is missing otherwise', () => {
  const ok = productionGuard({ env: goodEnv(), solana: disabledSolana, evm: evm() });
  assert.equal(ok.mainnet, true); assert.deepEqual(codes(ok), []);
  assert.equal(productionGuard({ env: goodEnv(), solana: disabledSolana, evm: { mode: 'testnet', networks: evmTestnets, skipped: [] } }).mainnet, false, 'the testnet site is not checked');
  const cases = [
    ['evm_mainnet_none', {}, { mode: 'mainnet', networks: [], skipped: [{ key: 'base-mainnet', reason: 'Base: no mainnet deployment record yet.' }] }],
    ['evm_rpc_missing', { ELPIDA_RPC_8453: undefined }],
    ['evm_rpc_invalid', { ELPIDA_RPC_8453: 'http://127.0.0.1:8545' }],
    ['keeper_missing', { ELPIDA_V2_KEEPER_KEY: undefined }],
    ['keeper_invalid', { ELPIDA_V2_KEEPER_KEY: 'words words words' }],
    ['keeper_mismatch', { ELPIDA_V2_KEEPER_KEY: Wallet.createRandom().privateKey }],
    ['testnet_worker_keys', { ELPIDA_FLYWHEEL_EVM_KEY: '0x' + '1'.repeat(64) }],
    ['circle_test_funding', { CIRCLE_API_KEY: 'TEST_API_KEY:x' }],
    ['pinning_missing', { PINATA_JWT: undefined }],
  ];
  for (const [code, change, net] of cases) {
    const env = Object.fromEntries(Object.entries({ ...goodEnv(), ...change }).filter(([, v]) => v !== undefined));
    const r = productionGuard({ env, solana: disabledSolana, evm: net ?? evm() });
    assert.deepEqual(codes(r), [code], code);
    assert.ok(!JSON.stringify(r).includes('alchemy.com/v2/k') && !JSON.stringify(r).includes(keeper.privateKey.slice(2)), 'no setting value is ever reported');
  }
  const on = productionGuard({ env: { ...goodEnv(), ELPIDA_V2_DISTRIBUTIONS: 'on' }, solana: disabledSolana, evm: evm() });
  assert.deepEqual(codes(on), [], 'distributions on mainnet: allowed since 20 Nov'); assert.ok(on.warnings.some(w => w.code === 'distributions_on'));
  assert.deepEqual(codes(productionGuard({ env: goodEnv(), solana: { key: 'solana-devnet', mainnet: false, deployment: { programId: 'x' } }, evm: evm() })), ['solana_devnet_on_mainnet_site']);
  assert.match(productionGuard({ env: {}, evm: { mode: 'mainnet', networks: [], skipped: [{ reason: 'Base: the deployment record is "awaiting_safe", not "ready".' }] } }).errors.find(e => e.code === 'evm_mainnet_none').message, /awaiting_safe/);
});

test('a missing or invalid Arbitrum RPC leaves only Arbitrum off; any other chain still stops the start', () => {
  const all = loadEvmNetworks({ env: { ELPIDA_MODE: 'mainnet' } }), keys = e => e.networks.map(n => n.key);
  assert.ok(keys(all).includes('arbitrum-mainnet'));
  const others = Object.fromEntries(all.networks.filter(n => n.chainId !== 42161).map(n => [`ELPIDA_RPC_${n.chainId}`, 'https://private.example/rpc']));
  const { ELPIDA_RPC_8453: _, ...base } = goodEnv();
  for (const [value, word] of [[undefined, 'missing'], ['http://127.0.0.1:8545', 'invalid'], ['secret-words', 'invalid']]) {
    const env = { ...base, ...others, ...(value ? { ELPIDA_RPC_42161: value } : {}) }, left = withoutUnconnected(all, env);
    assert.deepEqual(keys(left), keys(all).filter(k => k !== 'arbitrum-mainnet'));
    const reason = left.skipped.find(s => s.key === 'arbitrum-mainnet').reason;
    assert.match(reason, new RegExp(`private RPC is ${word}`)); assert.ok(!value || !reason.includes(value), 'no setting value is reported');
    assert.ok(!codes(productionGuard({ env, solana: disabledSolana, evm: left })).some(c => c.startsWith('evm_rpc')));
  }
  assert.deepEqual(keys(withoutUnconnected(all, { ALCHEMY_API_KEYS: 'keyAAAAAAAA' })), keys(all), 'an Alchemy key covers it');
  const noBase = { ...base, ...others, ELPIDA_RPC_42161: 'https://private.example/rpc', ELPIDA_RPC_8453: undefined };
  assert.ok(keys(withoutUnconnected(all, noBase)).includes('base-mainnet'));
  assert.ok(codes(productionGuard({ env: noBase, solana: disabledSolana, evm: withoutUnconnected(all, noBase) })).includes('evm_rpc_missing'));
});

test('a staging copy (Oracle, before cut-over) starts without the keeper key and backups, and nothing else relaxes', () => {
  const env = Object.fromEntries(Object.entries({ ...goodEnv(), ELPIDA_V2_KEEPER_KEY: undefined, ELPIDA_BACKUP_ENABLED: 'false' }).filter(([, v]) => v !== undefined));
  assert.deepEqual(codes(productionGuard({ env, solana: disabledSolana, evm: evm() })), ['backup_disabled', 'keeper_missing'], 'without the staging flag both are errors');
  const staged = productionGuard({ env: { ...env, ELPIDA_STAGING: '1' }, solana: disabledSolana, evm: evm() });
  assert.deepEqual(codes(staged), []); assert.equal(staged.ok, true);
  for (const w of ['staging_mode', 'staging_no_keeper', 'staging_no_backups']) assert.ok(staged.warnings.some(x => x.code === w), w);
  const noPin = { ...env, ELPIDA_STAGING: '1' }; delete noPin.PINATA_JWT;
  assert.deepEqual(codes(productionGuard({ env: noPin, solana: disabledSolana, evm: evm() })), ['pinning_missing'], 'other checks still apply');
  assert.deepEqual(codes(productionGuard({ env: { ...env, ELPIDA_STAGING: 'yes' }, solana: disabledSolana, evm: evm() })), ['backup_disabled', 'keeper_missing'], 'only the exact flag counts');
});

test('on mainnet the keeper collects fees and pays creator rewards, and distributes only when switched on, on the private RPC, as the plan\'s keeper', () => {
  const logs = [], net = mainnetNetwork(base, record, plan).net;
  const make = env => configuredV2Keeper({ env, networks: [net], indexFor: () => null, prices: () => ({}), path: ':memory:', publicUrl: 'https://elpida.fun', log: e => logs.push(e) });
  const k = make({ ELPIDA_V2_KEEPER_KEY: keeper.privateKey, ELPIDA_RPC_8453: 'https://private.example/rpc' });
  assert.equal(k.enabled, true); assert.equal(k.network, 'mainnet'); assert.equal(k.distributions, false, 'mainnet distributes only with ELPIDA_V2_DISTRIBUTIONS=on');
  const on = make({ ELPIDA_V2_KEEPER_KEY: keeper.privateKey, ELPIDA_V2_DISTRIBUTIONS: 'on', ELPIDA_RPC_8453: 'https://private.example/rpc' });
  assert.equal(on.distributions, true); assert.deepEqual(on.jobs(), ['fees', 'airdrop', 'holder', 'creator', 'flywheel']);
  assert.deepEqual(k.jobs(), ['fees', 'creator']);
  assert.equal(k.workers[0].provider._getConnection().url, 'https://private.example/rpc');
  assert.equal(k.workers[0].usdc, plan.usdc, 'USDC from the deployment plan');
  const other = make({ ELPIDA_V2_KEEPER_KEY: Wallet.createRandom().privateKey });
  assert.equal(other.enabled, false, 'a key that is not the plan\'s keeper runs nothing');
  assert.ok(logs.some(e => e.event === 'v2_keeper_skipped' && e.chain === 'base-mainnet'));
  assert.throws(() => configuredV2Keeper({ env: { ELPIDA_V2_KEEPER_KEY: keeper.privateKey }, networks: [net, ...evmTestnets], indexFor: () => null, prices: () => ({}), path: ':memory:' }), /either test networks or mainnets/);
  k.close?.(); other.close?.();
});

test('mainnet prices come from the plan\'s Chainlink feed through the private RPC', async () => {
  const net = mainnetNetwork(base, record, plan).net;
  const oracles = usdOracles({}, [net]);
  assert.deepEqual(oracles['base-mainnet'], { feed: plan.usdFeed, usdc: plan.usdc, maxAge: 1500, available: true, source: 'Chainlink ETH / USD' });
  assert.equal(oracles['base-sepolia'].available, true, 'testnet oracles are unchanged');
  assert.equal(serverRpcUrl(net, {}), 'https://mainnet.base.org'); assert.equal(serverRpcUrl(net, { ELPIDA_RPC_8453: 'https://p.example' }), 'https://p.example');
  const urls = [], now = 1_800_000_000;
  const { AbiCoder } = await import('ethers');
  const coder = AbiCoder.defaultAbiCoder();
  const fetcher = async (url, init) => {
    urls.push(url);
    if (!init?.body) throw new Error('no Pyth here');
    return { ok: true, json: async () => [{ id: 0, result: coder.encode(['uint80', 'int256', 'uint256', 'uint256', 'uint80'], [5n, 1811_00000000n, now - 60, now - 60, 5n]) }, { id: 1, result: coder.encode(['uint8'], [8]) }] };
  };
  const keeper = new PriceKeeper({ fetcher, now: () => now, pythApiKey: '', networks: [net], env: { ELPIDA_RPC_8453: 'https://private.example/rpc' } });
  await keeper.readOracle(net);
  assert.equal(urls[0], 'https://private.example/rpc');
  assert.equal(keeper.chainValues['base-mainnet'].usd, 1811);

  const arbitrumPlan = JSON.parse(readFileSync(new URL('../deployments/plans/arbitrum-mainnet-v23.json', import.meta.url), 'utf8'));
  const arbitrumTemplate = EVM_MAINNETS.find(network => network.chainId === 42161);
  const arbitrum = mainnetNetwork(arbitrumTemplate, null, null, { record: { ...record, chainId: 42161, model: 'v2.3-hook' }, plan: arbitrumPlan }).net;
  const arbKeeper = new PriceKeeper({ fetcher, now: () => now, networks: [arbitrum], env: { ELPIDA_RPC_42161: 'https://arb-private.example/rpc' } });
  await arbKeeper.readOracle(arbitrum);
  assert.equal(urls.at(-1), 'https://arb-private.example/rpc');
  const arbPrice = arbKeeper.snapshot()[arbitrum.key];
  assert.equal(arbPrice.symbol, 'ETH');
  assert.equal(arbPrice.status, 'fresh');
  assert.equal(arbPrice.feed, arbitrumPlan.usdFeed);

  const elysium = loadEvmNetworks({ env: { ELPIDA_MODE: 'mainnet' } }).networks.find(network => network.key === 'elysium-mainnet');
  const elysiumKeeper = new PriceKeeper({ fetcher, now: () => now, networks: [elysium], env: { ELPIDA_RPC_99901: 'https://elysium-private.example/rpc' } });
  await elysiumKeeper.readOracle(elysium);
  assert.equal(urls.at(-1), 'https://elysium-private.example/rpc');
  const elysiumPrice = elysiumKeeper.snapshot()[elysium.key];
  assert.equal(elysiumPrice.symbol, 'HYPE');
  assert.equal(elysiumPrice.status, 'fresh');
  assert.equal(elysiumPrice.feed, elysium.usd.feed);
  assert.equal(elysiumPrice.source, 'Chainlink HYPE / USD relayed from HyperEVM');
});

test('BNB Chain, Robinhood Chain and Ethereum: each plan names its chain, its own dollar and price feed', () => {
  const read = k => JSON.parse(readFileSync(new URL(`../deployments/plans/${k}.json`, import.meta.url), 'utf8'));
  const want = { 'bnb-mainnet': [56, 'BNB', 'USDC', 18], 'robinhood-mainnet': [4663, 'ETH', 'USDG', 6], 'ethereum-mainnet': [1, 'ETH', 'USDC', 6] };
  for (const [key, [chainId, native, dollar, decimals]] of Object.entries(want)) {
    const template = EVM_MAINNETS.find(n => n.key === key), p = { ...read(key), keeper: keeper.address };
    assert.equal(template.chainId, chainId); assert.equal(template.nativeCurrency.symbol, native); assert.equal(p.chainId, chainId);
    const { net } = mainnetNetwork(template, { ...record, network: key, chainId }, p);
    assert.equal(net.key, key);
    assert.deepEqual(net.payoutStable, { address: p.usdc, symbol: dollar, name: dollar === 'USDG' ? 'Global Dollar' : 'USD Coin', decimals, test: false }, `${key} pays in ${dollar} with ${decimals} decimals`);
    assert.equal(usdOracles({}, [net])[key].source, `Chainlink ${native} / USD`);
    assert.equal(serverRpcUrl(net, { [`ELPIDA_RPC_${chainId}`]: 'https://p.example' }), 'https://p.example');
    for (const role of ['treasury', 'keeper', 'guardian']) assert.match(String(p[role]), /^0x[0-9a-fA-F]{40}$/, `${key} ${role}`);
  }
  assert.equal(read('robinhood-mainnet').poolManager, '0x8366a39CC670B4001A1121B8F6A443A643e40951', 'Uniswap v4 on Robinhood Chain');
  assert.equal(read('robinhood-mainnet').usdc, '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', 'USDG on Robinhood Chain');
});

test('V2.3 (23 Nov): once its record is ready the chain runs on V2.3 alone, the V2.0 launchpad is dropped', () => {
  const v23record = { chainId: 8453, status: 'ready', block: 39_000_000, model: 'v2.3-hook', planSha256: 'e'.repeat(64), contracts: { create2: a(11), factory: a(12), airdrop: a(13), hook: a(16), router: a(17) } };
  const v23plan = { ...plan, key: 'base-mainnet-v23', model: 'v2.3-hook' };
  const { net } = mainnetNetwork(base, record, plan, { record: v23record, plan: v23plan });
  assert.equal(net.v2.shared.factory, a(12)); assert.equal(net.v2.shared.model, 'v2.3-hook'); assert.deepEqual(net.v2.shared.split, { creator: 30, traders: 50, treasury: 20 });
  assert.equal(net.v2.shared.holder, undefined); assert.equal(net.v2.shared.flywheel, undefined);
  assert.equal(net.v2.previous, undefined, 'the V2.0 launchpad is not on the site any more');
  assert.equal(mainnetNetwork(base, record, plan, { record: { ...v23record, status: 'awaiting_safe' }, plan: v23plan }).net.v2.shared.factory, a(2), 'not ready: V2.0 keeps launches');
  const alone = mainnetNetwork(base, null, null, { record: v23record, plan: v23plan }).net;
  assert.equal(alone.v2.shared.factory, a(12)); assert.equal(alone.v2.previous, undefined);
});
