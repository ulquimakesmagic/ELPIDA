// ELPIDA low-cap model: the pure economics (packages/core/lowcap-economics.mjs). The contracts are checked against the
// same numbers in tests/lowcap-hook.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LOWCAP, LOWCAP_ENV, assertLowCapTerms, assertLaunchFeeUsd, lowCapLaunchFeeFromEnv, lowCapTermsFromEnv, lowCapVirtualToken, lowCapSaleTicks, lowCapVirtualQuote, lowCapTerms, lowCapSaleShare } from '../packages/core/lowcap-economics.mjs';
import { V2, virtualToken as v2VirtualToken, saleTicks as v2SaleTicks, priceMultiple } from '../packages/core/v2-economics.mjs';

const E18 = 10n ** 18n;

test('the default low-cap terms are $3,000 → $30,000 with a $10 launch fee', () => {
  assert.equal(LOWCAP.startMcapUsd, 3_000);
  assert.equal(LOWCAP.graduationMcapUsd, 30_000);
  assert.equal(LOWCAP.launchFeeUsd, 10);
  const t = lowCapTerms();
  assert.equal(t.multiple, 10);
  assert.equal(t.launchFeeUsd, 10);
  assert.equal(lowCapTerms({ startMcapUsd: 3_000, graduationMcapUsd: 30_000, launchFeeUsd: 0 }).launchFeeUsd, 0, 'a fee of 0 is off, not the default');
  assert.equal(t.virtualToken, 1_000_000_000n * E18 * 10n / 9n, 'vT = 10/9 of the supply');
  assert.equal(t.saleTicks, 23_030);
  assert.ok(Math.abs(lowCapSaleShare() - 0.7597) < 0.0001, 'the curve sells about 75.97% of the supply');
});

test('the same formulas reproduce V2.3 (×5, $20,000 → $100,000) exactly', () => {
  const terms = { startMcapUsd: 20_000, graduationMcapUsd: 100_000 };
  assert.equal(lowCapVirtualToken(terms), v2VirtualToken());
  assert.equal(lowCapSaleTicks(terms), v2SaleTicks(Number(priceMultiple()), 10));
  assert.equal(lowCapSaleTicks(terms), 16_100);
  // V2's virtual quote is the start × 5/4: the same as the general start·g/(g−s).
  const quoteUsdE6 = 2_500_000_000n;
  assert.equal(lowCapVirtualQuote(terms, { quoteUsdE6, quoteDecimals: 18 }), 10n * E18, '$25,000 of ETH at $2,500');
});

test('the virtual quote is start × graduation/(graduation − start), rounded up', () => {
  // $3,000 × 30,000/27,000 = $3,333.33…; at $2,500 per ETH that is 1.3333… ETH.
  const eth = lowCapVirtualQuote(LOWCAP, { quoteUsdE6: 2_500_000_000n, quoteDecimals: 18 });
  assert.equal(eth, 4n * E18 / 3n + 1n);
  const usdc = lowCapVirtualQuote(LOWCAP, { quoteUsdE6: 1_000_000n, quoteDecimals: 6 });
  assert.equal(usdc, 3_333_333_334n, '3,333.333334 USDC');
  assert.throws(() => lowCapVirtualQuote(LOWCAP, { quoteUsdE6: 0n, quoteDecimals: 6 }), /Invalid quote price/);
});

test('terms come from the environment, default when unset, and are validated like the factory', () => {
  assert.deepEqual(lowCapTermsFromEnv({}), { startMcapUsd: 3_000, graduationMcapUsd: 30_000, launchFeeUsd: 10 });
  assert.deepEqual(lowCapTermsFromEnv({ [LOWCAP_ENV.start]: '5000' }), { startMcapUsd: 5_000, graduationMcapUsd: 30_000, launchFeeUsd: 10 });
  assert.deepEqual(lowCapTermsFromEnv({ [LOWCAP_ENV.start]: '2000', [LOWCAP_ENV.graduation]: '15000' }), { startMcapUsd: 2_000, graduationMcapUsd: 15_000, launchFeeUsd: 10 });
  assert.deepEqual(lowCapTermsFromEnv({ [LOWCAP_ENV.start]: '', [LOWCAP_ENV.graduation]: '' }), { startMcapUsd: 3_000, graduationMcapUsd: 30_000, launchFeeUsd: 10 }, 'empty means default');
  assert.equal(LOWCAP_ENV.start, 'ELPIDA_LOWCAP_START_MCAP_USD');
  assert.equal(LOWCAP_ENV.graduation, 'ELPIDA_LOWCAP_GRADUATION_MCAP_USD');
  for (const bad of [
    { [LOWCAP_ENV.start]: '0' }, { [LOWCAP_ENV.start]: '-5' }, { [LOWCAP_ENV.start]: '3.5' }, { [LOWCAP_ENV.start]: '1e3' }, { [LOWCAP_ENV.start]: 'abc' },
    { [LOWCAP_ENV.start]: '1000001' },
    { [LOWCAP_ENV.graduation]: '3000' },      // not above the start
    { [LOWCAP_ENV.graduation]: '5999' },      // under ×2
    { [LOWCAP_ENV.graduation]: '3000001' },   // over ×1,000
  ]) assert.throws(() => lowCapTermsFromEnv(bad), Error, JSON.stringify(bad));
  assert.throws(() => assertLowCapTerms({ startMcapUsd: 100, graduationMcapUsd: 99 }), /at least/);
});

test('a custom multiple is not limited to whole numbers: $2,000 → $15,000 is ×7.5', () => {
  const terms = { startMcapUsd: 2_000, graduationMcapUsd: 15_000 };
  assert.equal(lowCapVirtualToken(terms), 1_000_000_000n * E18 * 15_000n / 13_000n);
  assert.equal(lowCapSaleTicks(terms), 20_160, 'the smallest multiple of 10 reaching ×7.5: 20,150 falls just short');
  assert.ok(Math.pow(1.0001, 20_160) >= 7.5 && Math.pow(1.0001, 20_150) < 7.5);
  // The supply is a V2 constant: a low-cap token has the same 1,000,000,000 supply and 18 decimals.
  assert.equal(lowCapVirtualToken(LOWCAP, V2.tokenSupply) / E18, 1_111_111_111n);
});

test('the launch fee comes from two environment variables: on/off and the amount', () => {
  assert.equal(LOWCAP_ENV.feeEnabled, 'ELPIDA_LOWCAP_LAUNCH_FEE_ENABLED'); assert.equal(LOWCAP_ENV.feeUsd, 'ELPIDA_LOWCAP_LAUNCH_FEE_USD');
  assert.equal(lowCapLaunchFeeFromEnv({}), 10, 'default: on, $10');
  assert.equal(lowCapLaunchFeeFromEnv({ [LOWCAP_ENV.feeEnabled]: '', [LOWCAP_ENV.feeUsd]: '' }), 10, 'blank means the default');
  assert.equal(lowCapLaunchFeeFromEnv({ [LOWCAP_ENV.feeUsd]: '25' }), 25, 'editable');
  assert.equal(lowCapLaunchFeeFromEnv({ [LOWCAP_ENV.feeEnabled]: 'false' }), 0, 'off');
  assert.equal(lowCapLaunchFeeFromEnv({ [LOWCAP_ENV.feeEnabled]: ' FALSE ', [LOWCAP_ENV.feeUsd]: '25' }), 0, 'off wins over an amount');
  assert.equal(lowCapLaunchFeeFromEnv({ [LOWCAP_ENV.feeEnabled]: 'true', [LOWCAP_ENV.feeUsd]: '25' }), 25);
  assert.equal(lowCapTermsFromEnv({ [LOWCAP_ENV.feeUsd]: '5' }).launchFeeUsd, 5);
  assert.equal(lowCapTermsFromEnv({ [LOWCAP_ENV.feeEnabled]: 'false' }).launchFeeUsd, 0);
  for (const bad of [{ [LOWCAP_ENV.feeEnabled]: 'yes' }, { [LOWCAP_ENV.feeEnabled]: '1' }, { [LOWCAP_ENV.feeUsd]: '0.5' }, { [LOWCAP_ENV.feeUsd]: '-1' }, { [LOWCAP_ENV.feeUsd]: '1001' }, { [LOWCAP_ENV.feeUsd]: 'ten' }, { [LOWCAP_ENV.feeUsd]: '010' }])
    assert.throws(() => lowCapLaunchFeeFromEnv(bad), undefined, JSON.stringify(bad));
  assert.equal(assertLaunchFeeUsd(0), 0); assert.equal(assertLaunchFeeUsd('1000'), 1000); assert.throws(() => assertLaunchFeeUsd(1001));
});
