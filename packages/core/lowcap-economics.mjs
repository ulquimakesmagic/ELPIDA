// ELPIDA low-cap model (Malik, 7 December 2026): the V2.3 launchpad on a smaller curve with a configurable launch fee (default $10, can be turned off). Browser-safe:
// plain BigInt and numbers, no imports beyond v2-economics. The contracts (contracts/evm/v2/ElpidaLowCapFactory.sol and
// ElpidaLowCapHook.sol) reproduce these numbers; tests/lowcap-economics.test.mjs and tests/lowcap-hook.test.mjs check both
// directions. Browser-safe; the server will serve it as /lowcap-economics.mjs once the launch form uses it (phase 3).
//
// What is fixed on chain and what is configurable: the start and graduation market caps are constructor arguments of the
// factory and (through the virtual token and the sale width) of the hook, so they are immutable once deployed. They are
// chosen at deploy time from the environment (`lowCapTermsFromEnv`), then recorded in the deployment record, and the site,
// indexer and API read them from that record, never from the environment. The launch fee (whole dollars, 0 = off) is also a
// constructor argument chosen from the environment, but the treasury Safe can change it later (`setLaunchFeeUsd`).
import { V2 } from './v2-economics.mjs';

/** Default terms: $3,000 start, $30,000 graduation (×10), $10 launch fee. */
export const LOWCAP = Object.freeze({
  model: 'lowcap-hook',
  modelVersion: 24,
  startMcapUsd: 3_000,
  graduationMcapUsd: 30_000,
  launchFeeUsd: 10,
  maxLaunchFeeUsd: 1_000,
  tickSpacing: 10,
  /** Whole-dollar bounds the factory enforces. */
  minStartMcapUsd: 1,
  maxStartMcapUsd: 1_000_000,
  minMultiple: 2,
  maxMultiple: 1_000,
});

/** Environment variables that choose the terms at deploy time. */
export const LOWCAP_ENV = Object.freeze({
  start: 'ELPIDA_LOWCAP_START_MCAP_USD', graduation: 'ELPIDA_LOWCAP_GRADUATION_MCAP_USD',
  /** `true` (default) or `false`: false turns the launch fee off whatever its amount is. */
  feeEnabled: 'ELPIDA_LOWCAP_LAUNCH_FEE_ENABLED',
  /** The fee in whole US dollars (default 10, at most 1,000). */
  feeUsd: 'ELPIDA_LOWCAP_LAUNCH_FEE_USD',
});

const wholeDollars = (value, name) => {
  const text = String(value).trim();
  if (!/^[1-9][0-9]{0,9}$/.test(text)) throw new Error(`${name} must be a whole number of US dollars.`);
  return Number(text);
};

/** Validates a start and graduation market cap against the factory's rules and returns them as numbers. */
export function assertLowCapTerms({ startMcapUsd, graduationMcapUsd }) {
  const start = wholeDollars(startMcapUsd, 'Starting market cap'), graduation = wholeDollars(graduationMcapUsd, 'Graduation market cap');
  if (start < LOWCAP.minStartMcapUsd || start > LOWCAP.maxStartMcapUsd) throw new Error(`Starting market cap must be $${LOWCAP.minStartMcapUsd}–$${LOWCAP.maxStartMcapUsd.toLocaleString('en-US')}.`);
  if (graduation < start * LOWCAP.minMultiple) throw new Error(`Graduation must be at least ×${LOWCAP.minMultiple} the start.`);
  if (graduation > start * LOWCAP.maxMultiple) throw new Error(`Graduation must be at most ×${LOWCAP.maxMultiple} the start.`);
  return { startMcapUsd: start, graduationMcapUsd: graduation };
}

/** Validates a launch fee in whole US dollars: 0 (off) to the factory's maximum. */
export function assertLaunchFeeUsd(value) {
  const text = String(value).trim();
  if (!/^(0|[1-9][0-9]{0,3})$/.test(text) || Number(text) > LOWCAP.maxLaunchFeeUsd) throw new Error(`Launch fee must be a whole number of US dollars from 0 (off) to ${LOWCAP.maxLaunchFeeUsd.toLocaleString('en-US')}.`);
  return Number(text);
}

/** The launch fee an environment selects, in whole dollars: 0 when disabled, else the amount (default $10). */
export function lowCapLaunchFeeFromEnv(env = {}) {
  const on = env[LOWCAP_ENV.feeEnabled], amount = env[LOWCAP_ENV.feeUsd];
  const flag = on === undefined || String(on).trim() === '' ? true : { true: true, false: false }[String(on).trim().toLowerCase()];
  if (flag === undefined) throw new Error(`${LOWCAP_ENV.feeEnabled} must be true or false.`);
  const fee = assertLaunchFeeUsd(amount === undefined || String(amount).trim() === '' ? LOWCAP.launchFeeUsd : amount);
  return flag ? fee : 0;
}

/** The terms an environment selects (defaults $3,000 → $30,000, $10 fee). Throws on anything the factory would reject. */
export function lowCapTermsFromEnv(env = {}) {
  const start = env[LOWCAP_ENV.start], graduation = env[LOWCAP_ENV.graduation];
  return { ...assertLowCapTerms({ startMcapUsd: start === undefined || start === '' ? LOWCAP.startMcapUsd : start, graduationMcapUsd: graduation === undefined || graduation === '' ? LOWCAP.graduationMcapUsd : graduation }), launchFeeUsd: lowCapLaunchFeeFromEnv(env) };
}

/**
 * Virtual token reserve vT = r·S/(r−1) with r = graduation / start, i.e. S·graduation/(graduation − start), floored like
 * the factory. ×10 gives 10/9 of the supply; ×5 gives V2's 1.25.
 */
export function lowCapVirtualToken({ startMcapUsd, graduationMcapUsd } = LOWCAP, supply = V2.tokenSupply) {
  const { startMcapUsd: s, graduationMcapUsd: g } = assertLowCapTerms({ startMcapUsd, graduationMcapUsd });
  return supply * BigInt(g) / BigInt(g - s);
}

/**
 * Sale width in ticks: the smallest multiple of the spacing whose price ratio 1.0001^t reaches r (what the hook's
 * constructor accepts). ×10 → 23,030; ×5 → 16,100.
 */
export function lowCapSaleTicks({ startMcapUsd, graduationMcapUsd } = LOWCAP, spacing = LOWCAP.tickSpacing) {
  const { startMcapUsd: s, graduationMcapUsd: g } = assertLowCapTerms({ startMcapUsd, graduationMcapUsd });
  const r = g / s;
  let t = Math.ceil(Math.log(r) / Math.log(1.0001) / spacing) * spacing;
  while (Math.pow(1.0001, t - spacing) >= r) t -= spacing;
  while (Math.pow(1.0001, t) < r) t += spacing;
  return t;
}

/**
 * Virtual quote for a start market cap, given the quote's USD price (micro-USD per whole quote unit) and decimals:
 * vQ = start · vT / S in the quote, rounded up like the factory (a launch never starts below the stated market cap).
 */
export function lowCapVirtualQuote({ startMcapUsd, graduationMcapUsd } = LOWCAP, { quoteUsdE6, quoteDecimals }) {
  if (typeof quoteUsdE6 !== 'bigint' || quoteUsdE6 <= 0n || !Number.isInteger(quoteDecimals) || quoteDecimals < 0) throw new Error('Invalid quote price.');
  const { startMcapUsd: s, graduationMcapUsd: g } = assertLowCapTerms({ startMcapUsd, graduationMcapUsd });
  const numerator = BigInt(s) * BigInt(g) * 1_000_000n * 10n ** BigInt(quoteDecimals), denominator = BigInt(g - s) * quoteUsdE6;
  return (numerator + denominator - 1n) / denominator;
}

/** Everything a deployment, a record or a page needs about a set of terms, in one object. */
export function lowCapTerms(terms = LOWCAP) {
  const { startMcapUsd, graduationMcapUsd } = assertLowCapTerms(terms), launchFeeUsd = assertLaunchFeeUsd(terms.launchFeeUsd ?? LOWCAP.launchFeeUsd);
  return Object.freeze({
    model: LOWCAP.model, modelVersion: LOWCAP.modelVersion, startMcapUsd, graduationMcapUsd, launchFeeUsd,
    multiple: graduationMcapUsd / startMcapUsd,
    virtualToken: lowCapVirtualToken({ startMcapUsd, graduationMcapUsd }),
    saleTicks: lowCapSaleTicks({ startMcapUsd, graduationMcapUsd }),
  });
}

/** Share of the supply the curve sells before graduation, as a fraction: 1 − 1/√r over (r/(r−1)); ×10 ≈ 0.7597. */
export function lowCapSaleShare({ startMcapUsd, graduationMcapUsd } = LOWCAP) {
  const r = graduationMcapUsd / startMcapUsd;
  return (r / (r - 1)) * (1 - 1 / Math.sqrt(r));
}
