// The keeper's time limits (1 December 2026): after Base's airdrop the keeper logged nothing for over ten hours because
// one step never finished and every later tick was skipped. A stuck job now fails after its limit, its network is set
// aside until the job settles, and the other chains keep running.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { V2Keeper, TX_WAIT_MS, STEP_MS } from '../apps/api/v2-keeper.mjs';

const dir = mkdtempSync(join(tmpdir(), 'v2k-timeout-'));
const keepers = [];
let n = 0;
// The keeper's limit timer does not hold the process open (the server has other handles); here something must.
const alive = setInterval(() => {}, 1000);
test.after(async () => { clearInterval(alive); for (const k of keepers) await k.close(); rmSync(dir, { recursive: true, force: true }); });

const worker = (chain, key) => ({ chain, net: { key, chainId: 1 }, signer: { address: '0x' + '11'.repeat(20) }, deployment: {} });
const runs = k => k.db.prepare('SELECT chain, job, status, detail FROM v2k_runs ORDER BY id').all();

function keeper(workers, jobs) {
  const k = new V2Keeper({ workers, path: join(dir, `k${n++}.db`), stepMs: 30 });
  k.jobs = () => Object.keys(jobs);
  for (const [job, fn] of Object.entries(jobs)) k[job] = fn;
  k.resumePushes = async () => {};
  keepers.push(k);
  return k;
}

test('a job past its limit fails with its name, and the next chains still run', async () => {
  let release, ran = [];
  const stuck = new Promise(r => { release = r; });
  const k = keeper([worker('bnb-mainnet-v23', 'bnb-mainnet'), worker('ethereum-mainnet-v23', 'ethereum-mainnet')],
    { airdrop: async w => { ran.push(`airdrop:${w.chain}`); if (w.chain.startsWith('bnb')) await stuck; }, creator: async w => { ran.push(`creator:${w.chain}`); } });
  await k.tick();
  assert.deepEqual(ran, ['airdrop:bnb-mainnet-v23', 'airdrop:ethereum-mainnet-v23', 'creator:ethereum-mainnet-v23'], 'BNB stops at the stuck job; Ethereum runs');
  const fail = runs(k).find(r => r.chain === 'bnb-mainnet-v23');
  assert.equal(fail.status, 'failed');
  assert.match(fail.detail, /step_timeout: airdrop on bnb-mainnet-v23/);
  assert.equal(k.status().chains.find(c => c.chain === 'bnb-mainnet-v23').stuck, 'airdrop');

  ran = [];
  await k.tick();
  assert.deepEqual(ran, ['airdrop:ethereum-mainnet-v23', 'creator:ethereum-mainnet-v23'], 'the hung network is left alone, so no second job races the first');

  release();
  await new Promise(r => setTimeout(r, 10));
  assert.equal(runs(k).at(-1).status, 'late');
  assert.equal(k.hung.size, 0);
  ran = [];
  await k.tick();
  assert.ok(ran.includes('airdrop:bnb-mainnet-v23'), 'BNB runs again once its job settles');
});

test('a job that fails after its limit is recorded, and fast jobs are unaffected', async () => {
  let fail;
  const late = new Promise((_, r) => { fail = r; });
  late.catch(() => {});
  const k = keeper([worker('base-mainnet-v23', 'base-mainnet')], { airdrop: () => late });
  await k.tick();
  fail(Object.assign(new Error('insufficient funds'), { shortMessage: 'insufficient funds' }));
  await new Promise(r => setTimeout(r, 10));
  const last = runs(k).at(-1);
  assert.equal(last.status, 'failed');
  assert.match(last.detail, /failed after its time limit/);
  const k2 = keeper([worker('base-mainnet-v23', 'base-mainnet')], { airdrop: async () => 'done' });
  await k2.tick();
  assert.equal(runs(k2).length, 0);
});

test('transactions wait for confirmations with a time limit', () => {
  assert.equal(TX_WAIT_MS, 600_000);
  assert.equal(STEP_MS, 1_200_000);
  assert.match(readFileSync(new URL('../apps/api/v2-keeper.mjs', import.meta.url), 'utf8'), /: this\.confirmations, this\.txWaitMs\)/);
});
