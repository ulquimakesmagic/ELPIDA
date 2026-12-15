import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { productionGuard, formatGuardReport, durableStorage } from '../apps/api/production-guard.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const mainnet = (deployment = { programId: 'ELpida1111111111111111111111111111111111111', build: 'mainnet' }) => ({ key: 'solana-mainnet', mainnet: true, cluster: 'mainnet', deployment });
const goodEnv = () => ({
  SOLANA_RPC_URL: 'https://mainnet.helius-rpc.com/?api-key=SECRET-RPC-KEY',
  ELPIDA_PUBLIC_URL: 'https://elpida.fun',
  PINATA_JWT: 'SECRET-PINATA-JWT',
  RAILWAY_VOLUME_MOUNT_PATH: '/data',
  ELPIDA_BACKUP_ENABLED: 'true',
  ELPIDA_BACKUP_MIRROR_S3_ENDPOINT: 'https://example.r2.cloudflarestorage.com',
});
const codes = r => r.errors.map(e => e.code).sort();

test('testnet and local configurations are never blocked', () => {
  for (const solana of [null, { key: 'solana-devnet', mainnet: false, deployment: null }, { key: 'solana-localnet', cluster: 'localnet' }]) {
    const r = productionGuard({ env: { CIRCLE_API_KEY: 'TEST_API_KEY:x', ELPIDA_TOKENIZED_EQUITY: '1' }, solana });
    assert.deepEqual([r.mainnet, r.ok, r.errors.length], [false, true, 0]);
  }
  assert.match(formatGuardReport(productionGuard({ env: {}, solana: null })), /not a mainnet configuration/);
});

test('a complete mainnet configuration passes with only the simulation note', () => {
  const r = productionGuard({ env: goodEnv(), solana: mainnet() });
  assert.deepEqual([r.mainnet, r.ok, r.errors], [true, true, []]);
  assert.deepEqual(r.warnings.map(w => w.code), ['simulation_present']);
  assert.match(formatGuardReport(r), /PASS/);
});

test('each missing safety setting is its own error', () => {
  const cases = [
    ['SOLANA_RPC_URL', 'solana_rpc_missing'], ['ELPIDA_PUBLIC_URL', 'public_url_missing'], ['PINATA_JWT', 'pinning_missing'],
    ['RAILWAY_VOLUME_MOUNT_PATH', 'storage_ephemeral'], ['ELPIDA_BACKUP_ENABLED', 'backup_disabled'],
  ];
  for (const [name, code] of cases) {
    const env = goodEnv(); delete env[name];
    assert.deepEqual(codes(productionGuard({ env, solana: mainnet() })), [code], name);
  }
  assert.deepEqual(codes(productionGuard({ env: { ...goodEnv(), SOLANA_RPC_URL: 'http://127.0.0.1:8899' }, solana: mainnet() })), ['solana_rpc_local']);
  // The rotator: several endpoints are fine (in SOLANA_RPC_URL or SOLANA_RPC_URLS); an entry that is not one HTTPS URL is not.
  assert.deepEqual(codes(productionGuard({ env: { ...goodEnv(), SOLANA_RPC_URL: 'https://a.example, https://b.example' }, solana: mainnet() })), []);
  assert.deepEqual(codes(productionGuard({ env: { ...goodEnv(), SOLANA_RPC_URL: undefined, SOLANA_RPC_URLS: 'https://a.example/?api-key=1\nhttps://b.example/?api-key=2' }, solana: mainnet() })), []);
  const bad = productionGuard({ env: { ...goodEnv(), SOLANA_RPC_URLS: 'http://plain.example/?api-key=LEAK' }, solana: mainnet() });
  assert.deepEqual(codes(bad), ['solana_rpc_invalid']);
  assert.doesNotMatch(JSON.stringify(bad), /LEAK/, 'a rejected entry is never echoed');
  assert.deepEqual(codes(productionGuard({ env: { ...goodEnv(), ELPIDA_PUBLIC_URL: 'http://elpida.fun' }, solana: mainnet() })), ['public_url_invalid']);
  const dataDir = goodEnv(); delete dataDir.RAILWAY_VOLUME_MOUNT_PATH; dataDir.ELPIDA_DATA_DIR = '/srv/elpida';
  assert.equal(productionGuard({ env: dataDir, solana: mainnet() }).ok, true, 'an explicit data directory counts as durable');
});

test('the program must be a recorded mainnet build', () => {
  assert.deepEqual(codes(productionGuard({ env: goodEnv(), solana: mainnet(null) })), ['solana_deployment_missing']);
  assert.deepEqual(codes(productionGuard({ env: goodEnv(), solana: mainnet({ programId: 'ELpida1111111111111111111111111111111111111', build: 'testnet' }) })), ['solana_test_build']);
  assert.deepEqual(codes(productionGuard({ env: goodEnv(), solana: mainnet({ programId: 'ELpida1111111111111111111111111111111111111', shared: true }) })), ['solana_test_build'], 'a record without a build is not trusted');
});

test('Solana mainnet on Raydium LaunchLab only (15 Dec 2026): the platform record replaces the program deployment', () => {
  const launchlab = { programId: 'LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj', platformId: 'FZ6ZiEtBfCjK6i4rXyaqJUCEnkuBsYdW3xz6p55PM5QB', feeRate: '10000', creatorFeeRate: '0',
    launchFee: { usd: 10, treasury: 'Nf5y966JVW5ErRt5yuqGDsCbCmX53eCv3wkmeUPUY7E', minLamports: '20000000', since: '2026-12-15T21:42:10.192Z' } };
  const ll = { ...mainnet(null), launchlab };
  const ok = productionGuard({ env: { ...goodEnv(), ELPIDA_LAUNCHLAB_KEEPER_KEY: '[1,2,3]' }, solana: ll });
  assert.deepEqual([ok.ok, ok.errors], [true, []]);
  assert.deepEqual(ok.warnings.map(w => w.code), ['simulation_present']);
  const noKeeper = productionGuard({ env: goodEnv(), solana: ll });
  assert.equal(noKeeper.ok, true, 'the keeper is a warning, not a blocker');
  assert.ok(noKeeper.warnings.some(w => w.code === 'launchlab_no_keeper'));
  assert.ok(!JSON.stringify(ok).includes('[1,2,3]'), 'no value is ever reported');
  assert.ok(productionGuard({ env: goodEnv(), solana: { ...ll, launchlab: { ...launchlab, launchFee: null } } }).warnings.some(w => w.code === 'launchlab_no_launch_fee'));
  // The private RPC is still required.
  const noRpc = goodEnv(); delete noRpc.SOLANA_RPC_URL;
  assert.deepEqual(codes(productionGuard({ env: noRpc, solana: ll })), ['solana_rpc_missing']);
  assert.deepEqual(codes(productionGuard({ env: { ...noRpc, SOLANA_RPC_URLS: 'https://a.example/rpc,https://b.example/rpc' }, solana: ll })), [], 'SOLANA_RPC_URLS alone is enough');
});

test('test-only features are refused on mainnet', () => {
  assert.deepEqual(codes(productionGuard({ env: { ...goodEnv(), CIRCLE_API_KEY: 'TEST_API_KEY:abc' }, solana: mainnet() })), ['circle_test_funding']);
  assert.deepEqual(codes(productionGuard({ env: { ...goodEnv(), ELPIDA_CIRCLE_ADMIN_TOKEN: 'x'.repeat(40) }, solana: mainnet() })), ['circle_test_funding']);
});

test('stock pairs are allowed on mainnet (18 Nov) and only noted in the deploy log', () => {
  const on = productionGuard({ env: { ...goodEnv(), ELPIDA_TOKENIZED_EQUITY: '1', ELPIDA_TOKENIZED_EQUITY_COINBASE_LAUNCH_QUOTE: '1' }, solana: mainnet() });
  assert.deepEqual(codes(on), []);
  const note = on.warnings.find(w => w.code === 'tokenized_equity_on');
  assert.match(note.message, /ELPIDA_TOKENIZED_EQUITY_COINBASE_LAUNCH_QUOTE/); assert.match(note.message, /Safe approved/);
  assert.match(productionGuard({ env: { ...goodEnv(), ELPIDA_TOKENIZED_EQUITY: '1' }, solana: mainnet() }).warnings.find(w => w.code === 'tokenized_equity_on').message, /none is offered/);
  const unused = productionGuard({ env: { ...goodEnv(), ELPIDA_TOKENIZED_EQUITY_COINBASE_SECONDARY_TRADING: '1' }, solana: mainnet() });
  assert.deepEqual(codes(unused), []);
  assert.ok(unused.warnings.some(w => w.code === 'tokenized_equity_flags_unused'));
});

test('reports name settings but never print their values', () => {
  const env = { ...goodEnv(), CIRCLE_API_KEY: 'TEST_API_KEY:SECRET-CIRCLE', ELPIDA_CIRCLE_ADMIN_TOKEN: 'SECRET-ADMIN-TOKEN-0123456789012345678901', ELPIDA_TOKENIZED_EQUITY: '1' };
  const text = formatGuardReport(productionGuard({ env, solana: mainnet({ programId: 'ELpida1111111111111111111111111111111111111', build: 'testnet' }) })) + JSON.stringify(productionGuard({ env, solana: mainnet() }));
  for (const secret of ['SECRET-RPC-KEY', 'SECRET-PINATA-JWT', 'SECRET-CIRCLE', 'SECRET-ADMIN-TOKEN', 'helius-rpc.com']) assert.ok(!text.includes(secret), secret);
});

const run = (args, env) => spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 60000, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } });

test('check:production passes on a testnet configuration and fails when previewed as mainnet without settings', () => {
  const testnet = run(['scripts/check-production.mjs'], {});
  assert.equal(testnet.status, 0, testnet.stderr);
  assert.match(testnet.stdout, /not a mainnet configuration/);
  const preview = run(['scripts/check-production.mjs', '--as-mainnet'], {});
  assert.equal(preview.status, 1, preview.stderr);
  assert.match(preview.stdout, /Production guard: FAIL/);
  assert.match(preview.stdout, /ERROR solana_rpc_missing/);
});

test('the server refuses to start in a mainnet configuration that fails the guard', () => {
  const r = run(['apps/api/server.mjs'], { ELPIDA_SOLANA_CLUSTER: 'mainnet', PORT: '0', HOST: '127.0.0.1' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /Production guard: FAIL/);
  assert.match(r.stderr, /Refusing to start/);
  assert.ok(!/Elpida is ready/.test(r.stdout));
});

test('durable storage: a Railway volume or an explicit data directory (Oracle hosting), nothing otherwise', () => {
  assert.equal(durableStorage({ RAILWAY_VOLUME_MOUNT_PATH: '/data' }), true);
  assert.equal(durableStorage({ ELPIDA_DATA_DIR: '/var/lib/elpida' }), true);
  assert.equal(durableStorage({}), false);
});
