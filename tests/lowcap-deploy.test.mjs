// Low-cap deployment tool (scripts/lowcap-mainnet-deploy.mjs): the plans, the approval gate, the terms from the environment,
// and a full local rehearsal. Nothing here touches a public chain.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { LOWCAP_ENV, lowCapVirtualToken, lowCapSaleTicks } from '../packages/core/lowcap-economics.mjs';
import { lowCapPlanFrom, planTerms, lowCapUsdcVirtualQuote, lowCapSafeBatch, rehearseLowCap, isLowCap } from '../scripts/lowcap-mainnet-deploy.mjs';
import { readPlan, approvalFor, planHash, preflight } from '../scripts/v2-mainnet-deploy.mjs';
import { APPROVAL_MAX_AGE_DAYS } from '../packages/core/v2-deploy-gate.mjs';

const plansDir = new URL('../deployments/plans/', import.meta.url);
const read = name => JSON.parse(readFileSync(new URL(name, plansDir), 'utf8'));
const chains = ['base', 'bnb', 'robinhood', 'ethereum', 'hyperevm', 'elysium', 'xlayer', 'ink'];

test('every chain with a V2.3 plan has a low-cap plan that is exactly what the generator writes', () => {
  for (const chain of chains) {
    const v23 = read(`${chain}-mainnet-v23.json`), file = `${chain}-mainnet-lowcap.json`, text = readFileSync(new URL(file, plansDir), 'utf8');
    assert.equal(text, JSON.stringify(lowCapPlanFrom(v23, {}), null, 1) + '\n', `${file} matches the generator with the default terms`);
    const plan = JSON.parse(text);
    assert.equal(plan.key, `${chain}-mainnet-lowcap`); assert.equal(plan.model, 'lowcap-hook'); assert.ok(isLowCap(plan));
    assert.equal(plan.startMcapUsd, 3000); assert.equal(plan.graduationMcapUsd, 30000); assert.ok(!('dailyLaunchCap' in plan), 'no daily launch cap in the plan'); assert.equal(plan.launchFeeUsd, 10, 'a $10 launch fee');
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
  const custom = lowCapPlanFrom(v23, { [LOWCAP_ENV.start]: '5000', [LOWCAP_ENV.graduation]: '37500', ELPIDA_LOWCAP_DAILY_LAUNCH_CAP: '50' });
  assert.deepEqual([custom.startMcapUsd, custom.graduationMcapUsd], [5000, 37500]);
  assert.ok(!('dailyLaunchCap' in custom), 'the old cap variable is ignored: there is no daily cap');
  const terms = planTerms(custom);
  assert.equal(custom.launchFeeUsd, 10, 'the fee defaults to $10');
  // The launch fee: edited, or turned off, from the environment; it is inside the plan, so it is inside the approval's hash.
  const text0 = o => JSON.stringify(o, null, 1) + '\n', base = lowCapPlanFrom(v23, {});
  assert.equal(lowCapPlanFrom(v23, { [LOWCAP_ENV.feeUsd]: '25' }).launchFeeUsd, 25);
  const off = lowCapPlanFrom(v23, { [LOWCAP_ENV.feeEnabled]: 'false' });
  assert.equal(off.launchFeeUsd, 0); assert.match(off.notes, /no launch fee/); assert.match(base.notes, /\$10 launch fee/);
  assert.notEqual(planHash(text0(off)), planHash(text0(base))); assert.notEqual(planHash(text0(lowCapPlanFrom(v23, { [LOWCAP_ENV.feeUsd]: '25' }))), planHash(text0(base)));
  for (const bad of [{ [LOWCAP_ENV.feeEnabled]: 'maybe' }, { [LOWCAP_ENV.feeUsd]: '1001' }, { [LOWCAP_ENV.feeUsd]: '2.5' }]) assert.throws(() => lowCapPlanFrom(v23, bad), undefined, JSON.stringify(bad));
  assert.equal(terms.virtualToken, lowCapVirtualToken({ startMcapUsd: 5000, graduationMcapUsd: 37500 }));
  assert.equal(terms.saleTicks, lowCapSaleTicks({ startMcapUsd: 5000, graduationMcapUsd: 37500 }));
  // The terms are inside the plan, so the plan's hash (what an approval signs) names them: another value is another plan.
  const text = o => JSON.stringify(o, null, 1) + '\n';
  assert.notEqual(planHash(text(custom)), planHash(text(lowCapPlanFrom(v23, {}))));
  for (const bad of [{ [LOWCAP_ENV.start]: '0' }, { [LOWCAP_ENV.start]: '3000.5' }, { [LOWCAP_ENV.graduation]: '4000' }, { [LOWCAP_ENV.graduation]: '9000000' }])
    assert.throws(() => lowCapPlanFrom(v23, bad), undefined, JSON.stringify(bad));
  assert.throws(() => lowCapPlanFrom({ ...v23, model: 'v2-hook' }, {}), /V2\.3 plan/);
});

test('the Safe batch wires four calls (no daily launch cap) and approves USDC at the low-cap virtual quote in the chain\'s own decimals', () => {
  const plan = read('bnb-mainnet-lowcap.json');
  assert.equal(plan.usdcDecimals, 18);
  assert.equal(lowCapUsdcVirtualQuote(plan), 3_333_333_333_333_333_333_334n, '$3,333.33 of an 18-decimal USDC, rounded up');
  assert.equal(lowCapUsdcVirtualQuote(read('base-mainnet-lowcap.json')), 3_333_333_334n, 'six decimals');
  const contracts = { factory: '0x' + '11'.repeat(20), hook: '0x' + '22'.repeat(20) };
  const batch = lowCapSafeBatch(plan, { planSha256: 'ab'.repeat(32), contracts });
  assert.deepEqual(batch.transactions.map(t => t.description.split('(')[0]), ['setHook', 'configureUsdPricing', 'approveQuote', 'setGuardian']);
  assert.ok(batch.transactions.every(t => t.to === contracts.factory && t.value === '0'));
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
  // Nothing is approved until Malik merges an approval: Base, then BNB, Robinhood, HyperEVM, Elysium and Ethereum
  // (7 December 2026). Every committed low-cap approval names the exact plan file in the repository.
  const approvals = readdirSync(new URL('../deployments/approvals/', import.meta.url));
  assert.deepEqual(approvals.filter(f => /-mainnet-lowcap-[0-9a-f]{16}\.json$/.test(f)).map(f => f.split('-mainnet-')[0]).sort(), ['base', 'bnb', 'elysium', 'ethereum', 'hyperevm', 'robinhood', 'xlayer']);
  // The USDC trader-airdrop distributor for each $3K launchpad (approved in chat, 7 December 2026); deployed only after a fork rehearsal.
  for (const chain of ['base', 'bnb', 'robinhood', 'hyperevm', 'elysium', 'ethereum']) {
    const a = JSON.parse(readFileSync(new URL(`../deployments/approvals/${chain}-mainnet-lowcap-usdc-airdrop.json`, import.meta.url), 'utf8'));
    assert.deepEqual([a.contract, a.purpose, a.launchpad, a.approvedBy], ['ElpidaV2UsdcDistributor', 'trader-airdrop', `${chain}-mainnet-lowcap`, 'Malik'], chain);
  }
  // X Layer's $3K plan: approved in chat on 27 December 2026; its USDC distributor is not approved yet.
  for (const chain of ['base', 'bnb', 'robinhood', 'hyperevm', 'elysium', 'ethereum', 'xlayer']) {
    const { plan, hash } = readPlan(new URL(`${chain}-mainnet-lowcap.json`, plansDir).pathname);
    // Judged on the day it was given: the 14-day limit is for deploying, not for keeping CI green (it expired on
    // 21 December 2026 and failed every PR). The limit itself is still checked, right after.
    const given = JSON.parse(readFileSync(new URL(`../deployments/approvals/${plan.key}-${hash.slice(0, 16)}.json`, import.meta.url), 'utf8')).date;
    assert.equal(approvalFor(plan.key, hash, undefined, Date.parse(`${given}T12:00:00Z`)).planSha256, hash, `the ${chain} approval names the committed plan`);
    assert.throws(() => approvalFor(plan.key, hash, undefined, Date.parse(`${given}T00:00:00Z`) + (APPROVAL_MAX_AGE_DAYS + 1) * 86_400_000), /older than/, `the ${chain} approval expires for deploying`);
  }
});

test('the preflight judges a low-cap plan by its own terms and still holds V2.3 to $20,000', async () => {
  const provider = { getNetwork: async () => ({ chainId: 8453n }), getCode: async () => '0x' };
  const run = plan => preflight({ provider, plan });
  const good = (await run(read('base-mainnet-lowcap.json'))).find(c => c.check === 'low-cap terms are valid');
  assert.ok(good.ok); assert.equal(good.detail, '$3000 to $30000, launch fee $10');
  const bad = (await run({ ...read('base-mainnet-lowcap.json'), graduationMcapUsd: 5000 })).find(c => c.check === 'low-cap terms are valid');
  assert.equal(bad.ok, false);
  const v23 = await run(read('base-mainnet-v23.json'));
  assert.ok(v23.some(c => c.check === 'start market cap $20,000' && c.ok));
  assert.ok(!v23.some(c => c.check === 'low-cap terms are valid'));
});

test('a local rehearsal deploys, wires, verifies and launches with the $10 fee, and with the fee off or custom', async t => {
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
    assert.equal(r.record.terms.launchFeeUsd, 10);
    assert.equal(r.launch.feeTaken, r.launch.expectedFee, 'the $10 fee reaches the treasury');
    assert.ok(r.launch.expectedFee > 0n);
    assert.equal(r.guardianPaused, true);
  }
  // Custom terms, chosen the way the environment does: ×7.5 from a $4,000 start.
  const custom = lowCapPlanFrom(read('base-mainnet-v23.json'), { [LOWCAP_ENV.start]: '4000', [LOWCAP_ENV.graduation]: '30000' });
  const r = await rehearseLowCap({ plan: custom, recordPath: join(dir, 'custom.rehearsal.json') });
  assert.ok(r.record.constructorChecks.every(c => c.ok));
  assert.equal(r.record.terms.saleTicks, 20160);
  assert.ok(Math.abs(r.launch.startMcapUsd - 4000) / 4000 < 0.01, `starts near $4,000: ${r.launch.startMcapUsd}`);
  // Fee off: the deployed factory reads 0 and a launch pays nothing.
  const free = await rehearseLowCap({ plan: lowCapPlanFrom(read('base-mainnet-v23.json'), { [LOWCAP_ENV.feeEnabled]: 'false' }), recordPath: join(dir, 'free.rehearsal.json') });
  assert.ok(free.record.constructorChecks.every(c => c.ok) && free.verified.every(c => c.ok));
  assert.equal(free.record.terms.launchFeeUsd, 0); assert.equal(free.launch.expectedFee, 0n); assert.equal(free.launch.feeTaken, 0n);
  // A $25 fee, edited from the environment.
  const pricey = await rehearseLowCap({ plan: lowCapPlanFrom(read('base-mainnet-v23.json'), { [LOWCAP_ENV.feeUsd]: '25' }), recordPath: join(dir, 'pricey.rehearsal.json') });
  assert.equal(pricey.launch.feeTaken, 10n ** 16n, '$25 at $2,500 per ETH');
});

test('only a low-cap plan may leave out the daily launch cap; a V2.3 plan without one is still refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'elpida-cap-'));
  try {
    const v23 = read('base-mainnet-v23.json'), file = join(dir, 'v23.json');
    delete v23.dailyLaunchCap; writeFileSync(file, JSON.stringify(v23));
    assert.throws(() => readPlan(file), /no dailyLaunchCap/);
    const low = read('base-mainnet-lowcap.json'); assert.ok(!('dailyLaunchCap' in low));
    assert.doesNotThrow(() => readPlan(new URL('base-mainnet-lowcap.json', plansDir).pathname));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
