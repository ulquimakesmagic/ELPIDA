// ELPIDA V2.0 reference economics (docs/V2_0_AUDIT.md). Browser-safe: plain BigInt, no imports.
// The V2 contracts (contracts/evm/v2), the indexers and the launch form all match this module; its tests are the spec's
// acceptance checks for launch economics, fees, the first-buy cap and the five-way split. Served to the browser as
// /v2-economics.mjs.

/** Approved V2.0 parameters (spec §4). Amounts in USD micro-units (6 decimals) where they are money. */
export const V2 = Object.freeze({
  launchFeeUsdE6: 10_000_000n,          // $10
  startFdvUsdE6: 20_000_000_000n,       // $20,000
  graduationFdvUsdE6: 100_000_000_000n, // $100,000
  tokenSupply: 1_000_000_000n * 10n ** 18n,
  defaultFeeBps: 125,                   // 1.25%
  maxFeeBps: 400,                       // 4.00%
  firstBuyCapBps: 300,                  // 3% of total supply
  tickerPattern: /^[A-Za-z0-9]{1,10}$/,
});

/**
 * Minimum creator-selectable fee. NOT an approved parameter (spec §25.1): kept configurable and passed in by callers.
 * The audit recommends 100 bps; this default only exists so tests and previews have a value.
 */
export const V2_PROPOSED_MIN_FEE_BPS = 100;

/** Five-way split of collected trading fees, in basis points of the whole fee (spec §11). Sums to 10,000. */
export const V2_FEE_SPLIT = Object.freeze({ creator: 3_000, traderAirdrop: 3_000, flywheel: 1_000, holderRewards: 1_000, treasury: 2_000 });
/** V2.3 (contracts/evm/v2/ElpidaV23Hook.sol; Malik, 23 November 2026): 50% traders / 30% creator / 20% Elpida. */
export const V23_FEE_SPLIT = Object.freeze({ creator: 3_000, traderAirdrop: 5_000, treasury: 2_000 });
/** The split a launchpad record pays (`model` 'v2.3-hook' or the V2.0 hook). */
export const feeSplitOf = model => (model === 'v2.3-hook' || model === LOWCAP_LAUNCHPAD ? V23_FEE_SPLIT : V2_FEE_SPLIT);
/** The low-cap launchpad (contracts/evm/v2/ElpidaLowCapFactory.sol, 7 December 2026): V2.3's split on a smaller curve. */
export const LOWCAP_LAUNCHPAD = 'lowcap-hook';
export const LOWCAP_MODEL_VERSION = 24;
const BPS = 10_000n;

/** Graduation price multiple r = graduation FDV / start FDV (×5 under V2). */
export function priceMultiple({ startFdv = V2.startFdvUsdE6, graduationFdv = V2.graduationFdvUsdE6 } = {}) {
  if (startFdv <= 0n || graduationFdv <= startFdv) throw new Error('Graduation must be above the start.');
  if (graduationFdv % startFdv) throw new Error('V2 uses a whole price multiple.');
  return graduationFdv / startFdv;
}

/**
 * Virtual token reserve for a constant-product curve that graduates at r× the start price with price continuity into a
 * pool holding the unsold supply and all quote raised: vT = r·S / (r − 1). Floors like the deployed contracts.
 * Under V2 (r = 5) this is exactly 1.25 × supply.
 */
export function virtualToken({ supply = V2.tokenSupply, multiple = priceMultiple() } = {}) {
  if (multiple <= 1n) throw new Error('Multiple must exceed 1.');
  return multiple * supply / (multiple - 1n);
}

/** Virtual quote for a start FDV, given the quote's USD price (micro-USD per whole quote unit) and decimals. */
export function virtualQuote({ startFdvUsdE6 = V2.startFdvUsdE6, quoteUsdE6, quoteDecimals, supply = V2.tokenSupply, vT = virtualToken() }) {
  if (typeof quoteUsdE6 !== 'bigint' || quoteUsdE6 <= 0n || !Number.isInteger(quoteDecimals) || quoteDecimals < 0) throw new Error('Invalid quote price.');
  // start price per token (quote units) = startFdv / supply; vQ = price · vT.
  return startFdvUsdE6 * vT * 10n ** BigInt(quoteDecimals) / (quoteUsdE6 * supply);
}

/** Tokens the curve sells before graduation: vT · (1 − 1/√r), floored. */
export function saleTokens({ vT = virtualToken(), multiple = priceMultiple() } = {}) {
  const E18 = 10n ** 18n;
  return vT - vT * E18 / isqrt(multiple * E18 * E18);
}

/** Validates a creator-selected fee. `minBps` is required until the minimum is approved. */
export function validateFeeBps(feeBps, { minBps }) {
  if (!Number.isInteger(minBps) || minBps < 1 || minBps > V2.defaultFeeBps) throw new Error('Minimum fee must be set and at most the default.');
  if (!Number.isInteger(feeBps)) throw new Error('Fee must be whole basis points.');
  if (feeBps < minBps) throw new Error(`Fee below the ${minBps} bps minimum.`);
  if (feeBps > V2.maxFeeBps) throw new Error('Fee above the 4% maximum.');
  return feeBps;
}

/** Fee on a gross amount, floored (the payer keeps the dust), as every Elpida curve does. */
export function feeOn(gross, feeBps) {
  if (typeof gross !== 'bigint' || gross < 0n) throw new Error('Invalid amount.');
  return gross * BigInt(feeBps) / BPS;
}

/**
 * Splits a collected fee five ways. Four shares are floored; the treasury takes the remainder, so the parts always sum
 * to the fee exactly and no share is ever credited more than its basis points.
 */
export function splitFee(fee, split = V2_FEE_SPLIT) {
  if (typeof fee !== 'bigint' || fee < 0n) throw new Error('Invalid fee.');
  const total = Object.values(split).reduce((s, v) => s + v, 0);
  if (total !== 10_000 || Object.values(split).some(v => !Number.isInteger(v) || v < 0)) throw new Error('Split must total 10,000 bps.');
  const creator = fee * BigInt(split.creator) / BPS;
  const traderAirdrop = fee * BigInt(split.traderAirdrop) / BPS;
  const flywheel = fee * BigInt(split.flywheel) / BPS;
  const holderRewards = fee * BigInt(split.holderRewards) / BPS;
  return { creator, traderAirdrop, flywheel, holderRewards, treasury: fee - creator - traderAirdrop - flywheel - holderRewards };
}

/** The most tokens a developer first buy may receive: 3% of total supply. */
export function firstBuyCapTokens(supply = V2.tokenSupply) {
  return supply * BigInt(V2.firstBuyCapBps) / BPS;
}

/**
 * Quotes a first buy against a fresh curve and enforces the cap on tokens received. Zero is valid (no first buy).
 * Returns the gross quote needed for exactly `tokens` (fee included, rounded up) when asked by tokens.
 */
export function quoteFirstBuy({ gross, feeBps, vQ, vT = virtualToken(), supply = V2.tokenSupply }) {
  if (gross === 0n) return { gross: 0n, fee: 0n, tokens: 0n };
  if (typeof gross !== 'bigint' || gross < 0n) throw new Error('Invalid first buy.');
  const fee = feeOn(gross, feeBps), net = gross - fee;
  const tokens = vT * net / (vQ + net);
  if (tokens > firstBuyCapTokens(supply)) throw new Error('First buy above 3% of supply.');
  return { gross, fee, tokens };
}

/** The largest gross first buy that stays within the cap (fee included). */
export function maxFirstBuyGross({ feeBps, vQ, vT = virtualToken(), supply = V2.tokenSupply }) {
  const cap = firstBuyCapTokens(supply);
  // net needed for exactly `cap` tokens: vQ·cap / (vT − cap), floored so the result never exceeds the cap.
  const net = vQ * cap / (vT - cap);
  // gross such that gross − floor(gross·fee) ≤ net; start from net·BPS/(BPS − fee) and walk down.
  let gross = net * BPS / (BPS - BigInt(feeBps));
  while (gross > 0n && gross - feeOn(gross, feeBps) > net) gross--;
  while (gross - feeOn(gross + 1n, feeBps) + 1n <= net) gross++;
  return gross;
}

/** Ticker rule (spec §6.2). Tickers are not unique: this is format only. */
export function isValidTicker(ticker) {
  return typeof ticker === 'string' && V2.tickerPattern.test(ticker);
}

/** Smallest multiple of `spacing` ticks whose price ratio 1.0001^t reaches `multiple` (never cheaper than ×r). */
export function saleTicks(multiple = Number(priceMultiple()), spacing = 10) {
  let t = Math.ceil(Math.log(multiple) / Math.log(1.0001) / spacing) * spacing;
  while (Math.pow(1.0001, t - spacing) >= multiple) t -= spacing;
  while (Math.pow(1.0001, t) < multiple) t += spacing;
  return t;
}

function isqrt(n) {
  if (n < 0n) throw new Error('Negative.');
  if (n < 2n) return n;
  let x = BigInt(Math.floor(Math.sqrt(Number(n))));
  while (x * x > n) x--;
  while ((x + 1n) * (x + 1n) <= n) x++;
  return x;
}

/**
 * Test networks run the same ×5 curve at test size, so free faucet funds can reach graduation: $50 → $250. Every test
 * token says so. Mainnet V2 launchpads must use V2.startFdvUsdE6 (assertV2DeploymentTerms).
 */
export const V2_TESTNET_START_FDV_USD_E6 = 50_000_000n;

/** Anti-snipe, kept from Models 10 and 11: the fee starts at 90% and falls to the token's own fee over 60 seconds. */
export const V2_SNIPE_START_BPS = 9_000;
export const V2_SNIPE_WINDOW_SECONDS = 60;

/** The fee charged `elapsed` seconds after launch for a token whose own fee is `feeBps` (the hook rounds the same way). */
export function feeAt(elapsed, feeBps) {
  const e = Math.max(0, Math.floor(Number(elapsed)));
  if (e >= V2_SNIPE_WINDOW_SECONDS) return feeBps;
  return feeBps + Math.floor((V2_SNIPE_START_BPS - feeBps) * (V2_SNIPE_WINDOW_SECONDS - e) / V2_SNIPE_WINDOW_SECONDS);
}

/**
 * Checks a V2 launchpad's terms before deployment: mainnet at the specified $20,000 with an approved minimum fee, test
 * networks at the labelled test size. The minimum fee stays unapproved for mainnet until Malik sets it (spec §25.1).
 */
export function assertV2DeploymentTerms(net, { startFdvUsdE6, minFeeBps, approvedMinFeeBps = null }) {
  const expected = net?.mainnet ? V2.startFdvUsdE6 : V2_TESTNET_START_FDV_USD_E6;
  if (startFdvUsdE6 !== expected) throw new Error(`V2 on ${net?.name ?? 'this network'} starts at $${(Number(expected) / 1e6).toLocaleString('en-US')}.`);
  if (!Number.isInteger(minFeeBps) || minFeeBps < 1 || minFeeBps > V2.defaultFeeBps) throw new Error('Minimum fee must be set and at most the default.');
  if (net?.mainnet && minFeeBps !== approvedMinFeeBps) throw new Error('The minimum fee for mainnet is not approved yet.');
  return true;
}

/**
 * The V2 hook's ledgers: each token keeps one running total of fees at its own rate (`accrued`); each recipient is owed
 * its share of that total rounded down, and the treasury also the milestone's rounding dust. `reserve` is the split's
 * rounding remainder (0 to 4 base units per token), which stays in the hook. Shares only grow as `accrued` grows.
 */
export function splitAccrued(accrued, treasuryExtra = 0n, split = V2_FEE_SPLIT) {
  if (typeof accrued !== 'bigint' || accrued < 0n || typeof treasuryExtra !== 'bigint' || treasuryExtra < 0n) throw new Error('Invalid amount.');
  const s = Object.fromEntries(Object.entries(split).map(([k, bps]) => [k, accrued * BigInt(bps) / BPS]));
  const reserve = accrued - Object.values(s).reduce((a, b) => a + b, 0n);
  return { ...s, treasury: s.treasury + treasuryExtra, reserve };
}

/** The site's model id for V2 launches (index records, token pages, routing). */
export const V2_MODEL = 'v2-hook';
export const V2_MODEL_VERSION = 20;
/** The on-chain MODEL_VERSION a launchpad of this `model` ('v2-hook', 'v2.3-hook' or 'lowcap-hook') reports. */
export const modelVersionOf = launchpad => (launchpad === LOWCAP_LAUNCHPAD ? LOWCAP_MODEL_VERSION : V2_MODEL_VERSION);
/**
 * Every V2 launchpad of a network, current first: `v2.shared` (V2.3), `v2.lowcap` (the low-cap launchpad beside it, once its
 * record is ready) and any earlier one (`v2.previous`). Each has its own factory, hook, router and airdrop distributor.
 */
export const v2Launchpads = net => [net?.v2?.shared, net?.v2?.lowcap, ...(net?.v2?.previous ?? [])].filter(d => d?.factory || d?.hook);
/** "$3K", "$20K", "$1.5K", "$500": a dollar amount as the launch toggle writes it. */
export const dollarsShort = usd => (usd >= 1000 ? `$${Number((usd / 1000).toFixed(2))}K` : `$${usd}`);
/**
 * The starting market caps a creator can launch at on a network, the way the launch form's toggle offers them (7 December
 * 2026): the low-cap launchpad ($3K by default, from its deployed terms) first, then V2.3's $20K. Each tier carries the
 * deployment that launches it, the market cap it graduates at, its launch fee in dollars (0 = none) and its virtual token.
 * A chain without the low-cap launchpad offers V2.3 alone, so its form is unchanged.
 */
export function v2LaunchTiers(net) {
  const tiers = [], low = net?.v2?.lowcap, standard = net?.v2?.shared;
  if (low?.factory && low.hook && low.terms) tiers.push({ id: 'lowcap', startUsd: low.terms.startMcapUsd, graduationUsd: low.terms.graduationMcapUsd, launchFeeUsd: low.terms.launchFeeUsd, virtualToken: BigInt(low.terms.virtualToken), deployment: low });
  if (standard?.factory) tiers.push({ id: 'standard', startUsd: Number(V2.startFdvUsdE6 / 1_000_000n), graduationUsd: Number(V2.graduationFdvUsdE6 / 1_000_000n), launchFeeUsd: Number(V2.launchFeeUsdE6 / 1_000_000n), virtualToken: virtualToken(), deployment: standard });
  return tiers.map(t => ({ ...t, label: dollarsShort(t.startUsd), graduationLabel: dollarsShort(t.graduationUsd) }));
}
/** The tier a draft's choice means on this network: the one asked for if offered, else the first offered (the smallest start). */
export const v2TierOf = (net, id) => { const all = v2LaunchTiers(net); return all.find(t => t.id === id) ?? all[0] ?? null; };

/** The key a launchpad's keeper worker and rewards snapshot are saved under: the network's own for V2.0, "-v23" or "-lowcap" after it. */
export const v2LaunchpadKey = (net, d) => (d?.model === 'v2.3-hook' ? `${net.key}-v23` : d?.model === LOWCAP_LAUNCHPAD ? `${net.key}-lowcap` : net.key);
