// Low-cap deployment tool (scripts/lowcap-mainnet-deploy.mjs): the plans, the approval gate, the terms from the environment,
// and a full local rehearsal. Nothing here touches a public chain.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { LOWCAP_ENV, lowCapVirtualToken, lowCapSaleTicks } from '../packages/core/lowcap-economics.mjs';
import { lowCapPlanFrom, planTerms, lowCapUsdcVirtualQuote, lowCapSafeBatch, rehearseLowCap, isLowCap, LOWCAP_DAILY_CAP_ENV, LOWCAP_DEFAULT_DAILY_CAP } from '../scripts/lowcap-mainnet-deploy.mjs';
import { readPlan, approvalFor, planHash, preflight } from '../scripts/v2-mainnet-deploy.mjs';

const plansDir = new URL('../deployments/plans/', import.meta.url);
const read = name => JSON.parse(readFileSync(new URL(name, plansDir), 'utf8'));
const chains = ['base', 'bnb', 'robinhood', 'ethereum', 'hyperevm', 'elysium'];

test('every chain with a V2.3 plan has a low-cap plan that is exactly what the generator writes', () => {
  for (const chain of chains) {
    const v23 = read(`${chain}-mainnet-v23.json`), file = `${chain}-mainnet-lowcap.json`, text = readFileSync(new URL(file, plansDir), 'utf8');
    assert.equal(text, JSON.stringify(lowCapPlanFrom(v23, {}), null, 1) + '\n', `${file} matches the generator with the default terms`);
    const plan = JSON.parse(text);
    assert.equal(plan.key, `${chain}-mainnet-lowcap`); assert.equal(plan.model, 'lowcap-hook'); assert.ok(isLowCap(plan));
    assert.equal(plan.startMcapUsd, 3000); assert.equal(plan.graduationMcapUsd, 30000); assert.equal(plan.dailyLaunchCap, LOWCAP_DEFAULT_DAILY_CAP);
    // Same roles and chain addresses as V2.3, so the same Safe, keeper, guardian, PoolManager, feed and dollar.
    for (const k of ['chainId', 'treasury', 'keeper', 'guardian', 'poolManager', 'usdFeed', 'usdc', 'feedMaxAge', 'minFeeBps', 'minSafeThreshold'])
      assert.deepEqual(plan[k], v23[k], `${chain} ${k}`);
    assert.doesNotThrow(() => readPlan(new URL(file, plansDir).pathname));
  }
  const lowcap = readdirSync(plansDir).filter(f => f.endsWith('-lowcap.json')).map(f => f.replace('-mainnet-lowcap.json', '')).sort();
  assert.deepEqual(lowcap, [...chains].sort(), 'no low-cap plan without a V2.3 plan, and none missing');
});

test('the terms come from the environment, are written into the plan, and bad values are refused', () => {
  const v23 = read('base-mainnet-v23.json');
  const custom = lowCapPlanFrom(v23, { [LOWCAP_ENV.start]: '5000', [LOWCAP_ENV.graduation]: '37500', [LOWCAP_DAILY_CAP_ENV]: '50' });
  assert.deepEqual([custom.startMcapUsd, custom.graduationMcapUsd, custom.dailyLaunchCap], [5000, 37500, 50]);
  const terms = planTerms(custom);
  assert.equal(terms.virtualToken, lowCapVirtualToken({ startMcapUsd: 5000, graduationMcapUsd: 37500 }));
  assert.equal(terms.saleTicks, lowCapSaleTicks({ startMcapUsd: 5000, graduationMcapUsd: 37500 }));
  // The terms are inside the plan, so the plan's hash (what an approval signs) names them: another value is another plan.
  const text = o => JSON.stringify(o, null, 1) + '\n';
  assert.notEqual(planHash(text(custom)), planHash(text(lowCapPlanFrom(v23, {}))));
  assert.notEqual(planHash(text(custom)), planHash(text(lowCapPlanFrom(v23, { [LOWCAP_DAILY_CAP_ENV]: '51', [LOWCAP_ENV.start]: '5000', [LOWCAP_ENV.graduation]: '37500' }))));
  for (const bad of [{ [LOWCAP_ENV.start]: '0' }, { [LOWCAP_ENV.start]: '3000.5' }, { [LOWCAP_ENV.graduation]: '4000' }, { [LOWCAP_ENV.graduation]: '9000000' }, { [LOWCAP_DAILY_CAP_ENV]: '0' }, { [LOWCAP_DAILY_CAP_ENV]: 'many' }])
    assert.throws(() => lowCapPlanFrom(v23, bad), undefined, JSON.stringify(bad));
  assert.throws(() => lowCapPlanFrom({ ...v23, model: 'v2-hook' }, {}), /V2\.3 plan/);
});

test('the Safe batch wires the same five calls and approves USDC at the low-cap virtual quote in the chain\'s own decimals', () => {
  const plan = read('bnb-mainnet-lowcap.json');
  assert.equal(plan.usdcDecimals, 18);
  assert.equal(lowCapUsdcVirtualQuote(plan), 3_333_333_333_333_333_333_334n, '$3,333.33 of an 18-decimal USDC, rounded up');
  assert.equal(lowCapUsdcVirtualQuote(read('base-mainnet-lowcap.json')), 3_333_333_334n, 'six decimals');
  const contracts = { factory: '0x' + '11'.repeat(20), hook: '0x' + '22'.repeat(20) };
  const batch = lowCapSafeBatch(plan, { planSha256: 'ab'.repeat(32), contracts });
  assert.deepEqual(batch.transactions.map(t => t.description.split('(')[0]), ['setHook', 'configureUsdPricing', 'approveQuote', 'setGuardian', 'setDailyLaunchCap']);
  assert.ok(batch.transactions.every(t => t.to === contracts.factory && t.value === '0'));
  assert.ok(batch.transactions[4].description.endsWith('(200)'));
});

test('a deployment is refused without an approval for exactly this plan, and a changed plan needs a new one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'elpida-approvals-'));
  try {
    const path = new URL('base-mainnet-lowcap.json', plansDir).pathname, { plan, hash } = readPlan(path);
    assert.throws(() => approvalFor(plan.key, hash, dir), /No approval for this plan/);
    const file = join(dir, `${plan.key}-${hash.slice(0, 16)}.json`), today = new Date().toISOString().slice(0, 10);
    writeFileSync(file, JSON.stringify({ planSha256: 'f'.repeat(64), approvedBy: 'Malik', date: today, statement: 'I approve deploying exactly this plan to mainnet with real funds.' }));
    assert.throws(() => approvalFor(plan.key, hash, dir), /different plan/);
    writeFileSync(file, JSON.stringify({ planSha256: hash, approvedBy: 'Malik', date: today, statement: 'ok' }));
    assert.throws(() => approvalFor(plan.key, hash, dir), /incomplete/);
    writeFileSync(file, JSON.stringify({ planSha256: hash, approvedBy: 'Malik', date: today, statement: 'I approve deploying exactly this plan to mainnet with real funds.' }));
    assert.equal(approvalFor(plan.key, hash, dir).approvedBy, 'Malik');
    // A different set of terms hashes differently, so it has no approval.
    const other = planHash(JSON.stringify(lowCapPlanFrom(read('base-mainnet-v23.json'), { [LOWCAP_ENV.start]: '4000', [LOWCAP_ENV.graduation]: '40000' }), null, 1) + '\n');
    assert.throws(() => approvalFor(plan.key, other, dir), /No approval for this plan/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  // No approval file for any low-cap plan is committed: nothing is approved until Malik merges one.
  const approvals = readdirSync(new URL('../deployments/approvals/', import.meta.url));
  assert.deepEqual(approvals.filter(f => f.includes('lowcap')), []);
});

test('the preflight judges a low-cap plan by its own terms and still holds V2.3 to $20,000', async () => {
  const provider = { getNetwork: async () => ({ chainId: 8453n }), getCode: async () => '0x' };
  const run = plan => preflight({ provider, plan });
  const good = (await run(read('base-mainnet-lowcap.json'))).find(c => c.check === 'low-cap terms are valid');
  assert.ok(good.ok); assert.equal(good.detail, '$3000 to $30000');
  const bad = (await run({ ...read('base-mainnet-lowcap.json'), graduationMcapUsd: 5000 })).find(c => c.check === 'low-cap terms are valid');
  assert.equal(bad.ok, false);
  const v23 = await run(read('base-mainnet-v23.json'));
  assert.ok(v23.some(c => c.check === 'start market cap $20,000' && c.ok));
  assert.ok(!v23.some(c => c.check === 'low-cap terms are valid'));
});

test('a local rehearsal deploys, wires, verifies and launches for no fee, with the default and with custom terms', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'elpida-lowcap-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [file, expectStart] of [['base-mainnet-lowcap.json', 3000], ['bnb-mainnet-lowcap.json', 3000]]) {
    const r = await rehearseLowCap({ plan: read(file), recordPath: join(dir, `${file}.rehearsal.json`) });
    assert.deepEqual(r.checks.failed, []);
    assert.ok(r.record.constructorChecks.every(c => c.ok), r.record.constructorChecks.filter(c => !c.ok).map(c => c.check).join(', '));
    assert.ok(r.verified.every(c => c.ok));
    assert.equal(r.record.status, 'ready');
    assert.equal(r.record.model, 'lowcap-hook');
    assert.equal(r.record.terms.startMcapUsd, 3000); assert.equal(r.record.terms.saleTicks, 23030); assert.equal(r.record.terms.virtualToken, '1111111111111111111111111111');
    assert.ok(Math.abs(r.launch.startMcapUsd - expectStart) / expectStart < 0.01, `starts near $${expectStart}: ${r.launch.startMcapUsd}`);
    assert.equal(r.launch.feeTaken, 0n, 'no launch fee reaches the treasury');
    assert.equal(r.guardianPaused, true);
  }
  // Custom terms, chosen the way the environment does: ×7.5 from a $4,000 start.
  const custom = lowCapPlanFrom(read('base-mainnet-v23.json'), { [LOWCAP_ENV.start]: '4000', [LOWCAP_ENV.graduation]: '30000' });
  const r = await rehearseLowCap({ plan: custom, recordPath: join(dir, 'custom.rehearsal.json') });
  assert.ok(r.record.constructorChecks.every(c => c.ok));
  assert.equal(r.record.terms.saleTicks, 20160);
  assert.ok(Math.abs(r.launch.startMcapUsd - 4000) / 4000 < 0.01, `starts near $4,000: ${r.launch.startMcapUsd}`);
});
