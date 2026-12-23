// Elpida on Raydium LaunchLab (Malik, 15 December 2026): Solana launches use Raydium's LaunchLab program instead of
// our own, with Elpida registered as a LaunchLab *platform*. Each launch runs on LaunchLab's constant-product curve
// and graduates into a Raydium CPMM pool; terminals and aggregators index it from the first trade.
//
// This module is the client: program ids, PDAs, account decoders, the curve maths (with fees, the way the program
// rounds), Elpida's two curve presets ($3K -> $30K and $20K -> $100K) and the instruction builders Elpida needs.
// Works in Node and the browser: pass in the @solana/web3.js v1 module (Node) or `globalThis.solanaWeb3` (browser).
//
// Byte layouts, discriminators and account orders follow Raydium's SDK (@raydium-io/raydium-sdk-v2 0.2.88-alpha,
// src/raydium/launchpad); tests/launchlab.test.mjs checks them against vectors produced by that SDK
// (tests/fixtures/launchlab-sdk-vectors.json, regenerated with scripts/launchlab-vectors.mjs).

export const LAUNCHLAB_PROGRAM = Object.freeze({
  mainnet: 'LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj',
  devnet: 'DRay6fNdQ5J82H7xV6uq2aV3mNrUZ1J4PgSKsWgptcm6',
});
/** Raydium CPMM, where graduated LaunchLab pools trade. */
export const CPMM_PROGRAM = Object.freeze({
  mainnet: 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C',
  devnet: 'DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb',
});
import { reviewedStockQuotes, issuerOf, ONDO_DECIMALS } from './stock-quotes.mjs';

export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
export const MPL_TOKEN_METADATA = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s';
export const SYSTEM_PROGRAM = '11111111111111111111111111111111';
export const RENT_SYSVAR = 'SysvarRent111111111111111111111111111111111';
export const WSOL_MINT = 'So11111111111111111111111111111111111111112';
/**
 * Raydium's fee vault migration (changelog 2026-12-07): from 7 Dec 2026 13:00 UTC to 21 Dec 2026 13:00 UTC, trades and
 * claims accepted a platform's legacy fee vault, PDA [platform_config, quote_mint] with no prefix, beside the current
 * one. Bots on an SDK older than 0.2.88-alpha paid fees into the legacy vault. From this time LaunchLab refuses legacy
 * vaults, and Raydium's admin moves what is left in them into the current vault (MigrateFeeVault).
 */
export const LEGACY_FEE_VAULT_CUTOFF = Date.UTC(2026, 11, 21, 13) / 1000;
/**
 * USDC on each cluster, as the LaunchLab USDC global configs use it (16 Dec 2026: mainnet config 8gj14w…, devnet 4wHbNk…,
 * whose mint is Raydium's devnet USDC, not Circle's faucet mint).
 */
export const USDC_MINT = Object.freeze({ mainnet: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', devnet: 'USDCoctVLVnvTXBEuP9s8hntucdJokbo17RwHuNXemT' });

/**
 * The quote assets Elpida's LaunchLab platform launches with on a cluster: SOL always, USDC when the platform record
 * lists Raydium's USDC global config. `pair` is the site's pair kind ('native' | 'usdc').
 */
export function launchlabQuotes(rec, cluster = 'devnet') {
  const net = cluster === 'mainnet' || cluster === 'mainnet-beta' ? 'mainnet' : 'devnet';
  const out = [{ symbol: 'SOL', pair: 'native', mint: WSOL_MINT, decimals: 9, configId: rec?.globalConfigs?.SOL ?? null, wsol: true, tokenProgram: TOKEN_PROGRAM }];
  if (rec?.globalConfigs?.USDC) out.push({ symbol: 'USDC', pair: 'usdc', mint: rec.quoteMints?.USDC ?? USDC_MINT[net], decimals: 6, configId: rec.globalConfigs.USDC, wsol: false, tokenProgram: TOKEN_PROGRAM });
  // Tokenized stocks: Ondo's and xStocks, on mainnet, once Raydium has made a config for them (stock-quotes.mjs). The browser also
  // checks each mint's authority on chain before offering it.
  // xStocks too (18 December 2026), with their recorded mint authority and decimals (issuerOf).
  if (net === 'mainnet') for (const sq of reviewedStockQuotes(rec?.stockQuotes)) {
    if (!out.some(q => q.mint === sq.mint)) out.push({ symbol: sq.symbol, pair: 'xstock', mint: sq.mint, decimals: sq.decimals ?? ONDO_DECIMALS,
      configId: sq.configId, wsol: false, tokenProgram: TOKEN_2022_PROGRAM, stock: { provider: sq.provider ?? 'Ondo', name: sq.name }, issuer: issuerOf(sq) });
  }
  return out.filter(q => q.configId);
}
/** The quote asset of a pool's quote mint, or null when Elpida does not launch with it. */
export const launchlabQuoteOf = (rec, cluster, mintB) => launchlabQuotes(rec, cluster).find(q => q.mint === String(mintB)) ?? null;

/** LaunchLab requires 6-decimal base tokens; Elpida keeps its 1B supply. */
export const TOKEN_DECIMALS = 6;
export const TOKEN_SUPPLY = 1_000_000_000_000_000n;
/** Every LaunchLab rate (trade, platform, creator, scales) is in millionths. */
export const FEE_DENOM = 1_000_000n;
export const CURVE_CONSTANT_PRODUCT = 0;
/** New launches must graduate into CPMM (Raydium, 17 August 2026). */
export const MIGRATE_CPMM = 1;
export const STATUS = Object.freeze({ fund: 0, migrate: 1, trade: 2 });
/** PoolState size, and where its platform id sits (for getProgramAccounts filters). */
export const POOL_SIZE = 429;
export const POOL_PLATFORM_OFFSET = 173;
export const COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111';
/** Compute for a launch with a first buy in the same transaction. */
export const LAUNCH_COMPUTE_UNITS = 600_000;
export const TRADE_COMPUTE_UNITS = 300_000;
/** Caps the program enforces on a platform (docs.raydium.io, platform-config, December 2026). */
export const PLATFORM_LIMITS = Object.freeze({ maxFeeRate: 50_000n, maxCreatorFeeRate: 10_000n });
/** After graduation the CPMM creator fee can be paid in the quote token only, or in both tokens. */
export const CPMM_CREATOR_FEE = Object.freeze({ quoteOnly: 0, bothTokens: 1 });

/** Elpida's two launchpads, as on the EVM chains: start and graduation market cap in US dollars. */
export const ELPIDA_PRESETS = Object.freeze({
  lowcap: Object.freeze({ id: 'lowcap', label: '$3K', startMcapUsd: 3_000, graduationMcapUsd: 30_000 }),
  standard: Object.freeze({ id: 'standard', label: '$20K', startMcapUsd: 20_000, graduationMcapUsd: 100_000 }),
});

// Anchor instruction discriminators (sha256("global:<name>")[0..8]) as the Raydium SDK lists them.
export const IX = Object.freeze({
  initializeV2: [67, 153, 175, 39, 218, 16, 38, 32],
  buyExactIn: [250, 234, 13, 123, 213, 156, 19, 236],
  sellExactIn: [149, 39, 222, 155, 211, 124, 152, 26],
  createPlatformConfig: [176, 90, 196, 175, 253, 113, 220, 20],
  updatePlatformConfig: [195, 60, 76, 129, 146, 45, 67, 143],
  claimPlatformFeeFromVault: [117, 241, 198, 168, 248, 218, 80, 29],
  claimCreatorFee: [26, 97, 138, 203, 132, 171, 141, 252],
});

// ---------------------------------------------------------------------------------------------------------------
// Bytes

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
  return out;
};
const u8 = value => Uint8Array.of(Number(value));
const u16be = value => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, Number(value), false); return b; };
const u32 = value => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, Number(value), true); return b; };
const u64 = value => {
  const v = BigInt(value);
  if (v < 0n || v >= 1n << 64n) throw new RangeError(`u64 out of range: ${v}`);
  const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, v, true); return b;
};
const str = value => { const b = textEncoder.encode(value); return concat(u32(b.length), b); };

/** A sequential little-endian reader; `key` returns raw 32-byte keys (callers wrap them in PublicKey). */
function reader(data, offset = 8) {
  const bytes = data instanceof Uint8Array ? data : Uint8Array.from(data);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = offset;
  const take = n => { const s = at; at += n; if (at > bytes.length) throw new RangeError('account data too short'); return s; };
  return {
    u8: () => dv.getUint8(take(1)),
    u16: () => dv.getUint16(take(2), true),
    u64: () => dv.getBigUint64(take(8), true),
    key: () => bytes.slice(take(32), at),
    bytes: n => bytes.slice(take(n), at),
    skip: n => { take(n); },
    get offset() { return at; },
  };
}
/** Name, symbol and URI from a Metaplex token-metadata account (null when it is not one). */
export function decodeTokenMetadata(data) {
  try {
    const bytes = data instanceof Uint8Array ? data : Uint8Array.from(data);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = 1 + 32 + 32;
    const read = () => { const n = dv.getUint32(at, true); const s = textDecoder.decode(bytes.slice(at + 4, at + 4 + n)).replace(/\0+$/, ''); at += 4 + n; return s; };
    return { name: read(), symbol: read(), uri: read() };
  } catch { return null; }
}
const cstr = bytes => textDecoder.decode(bytes.slice(0, bytes.indexOf(0) < 0 ? bytes.length : bytes.indexOf(0)));

// ---------------------------------------------------------------------------------------------------------------
// Account decoders. Keys come back as 32-byte Uint8Arrays unless a `toKey` is given (e.g. b => new PublicKey(b)).

/** GlobalConfig: one per (quote mint, curve type, index), created by Raydium. */
export function decodeGlobalConfig(data, toKey = b => b) {
  const r = reader(data);
  const epoch = r.u64(), curveType = r.u8(), index = r.u16();
  const migrateFee = r.u64(), tradeFeeRate = r.u64(), maxShareFeeRate = r.u64(), minSupplyA = r.u64(), maxLockRate = r.u64();
  const minSellRateA = r.u64(), minMigrateRateA = r.u64(), minFundRaisingB = r.u64();
  const mintB = toKey(r.key()), protocolFeeOwner = toKey(r.key()), migrateFeeOwner = toKey(r.key());
  const migrateToAmmWallet = toKey(r.key()), migrateToCpmmWallet = toKey(r.key());
  return { epoch, curveType, index, migrateFee, tradeFeeRate, maxShareFeeRate, minSupplyA, maxLockRate, minSellRateA,
    minMigrateRateA, minFundRaisingB, mintB, protocolFeeOwner, migrateFeeOwner, migrateToAmmWallet, migrateToCpmmWallet };
}

/** PoolState: one per launched token. */
export function decodePool(data, toKey = b => b) {
  const r = reader(data);
  const epoch = r.u64(), bump = r.u8(), status = r.u8(), mintDecimalsA = r.u8(), mintDecimalsB = r.u8(), migrateType = r.u8();
  const supply = r.u64(), totalSellA = r.u64(), virtualA = r.u64(), virtualB = r.u64(), realA = r.u64(), realB = r.u64();
  const totalFundRaisingB = r.u64(), protocolFee = r.u64(), platformFee = r.u64(), migrateFee = r.u64();
  const vestingSchedule = { totalLockedAmount: r.u64(), cliffPeriod: r.u64(), unlockPeriod: r.u64(), startTime: r.u64(), totalAllocatedShare: r.u64() };
  const configId = toKey(r.key()), platformId = toKey(r.key()), mintA = toKey(r.key()), mintB = toKey(r.key());
  const vaultA = toKey(r.key()), vaultB = toKey(r.key()), creator = toKey(r.key());
  const mintProgramFlag = r.u8(), cpmmCreatorFeeOn = r.u8(), platformVestingShare = r.u64();
  return { epoch, bump, status, mintDecimalsA, mintDecimalsB, migrateType, supply, totalSellA, virtualA, virtualB, realA, realB,
    totalFundRaisingB, protocolFee, platformFee, migrateFee, vestingSchedule, configId, platformId, mintA, mintB, vaultA, vaultB,
    creator, mintProgramFlag, cpmmCreatorFeeOn, platformVestingShare };
}

/** PlatformConfig: Elpida's own account, at PDA ["platform_config", admin]. */
export function decodePlatformConfig(data, toKey = b => b) {
  const r = reader(data);
  const epoch = r.u64(), platformClaimFeeWallet = toKey(r.key()), platformLockNftWallet = toKey(r.key());
  const platformScale = r.u64(), creatorScale = r.u64(), burnScale = r.u64(), feeRate = r.u64();
  const name = cstr(r.bytes(64)), web = cstr(r.bytes(256)), img = cstr(r.bytes(256));
  const cpConfigId = toKey(r.key()), creatorFeeRate = r.u64(), transferFeeExtensionAuth = toKey(r.key());
  const platformVestingWallet = toKey(r.key()), platformVestingScale = r.u64(), platformCpCreator = toKey(r.key());
  const restrictGlobalConfig = r.u8(), restrictCurveParam = r.u8(), curveRuleManager = toKey(r.key());
  return { epoch, platformClaimFeeWallet, platformLockNftWallet, platformScale, creatorScale, burnScale, feeRate, name, web, img,
    cpConfigId, creatorFeeRate, transferFeeExtensionAuth, platformVestingWallet, platformVestingScale, platformCpCreator,
    restrictGlobalConfig, restrictCurveParam, curveRuleManager };
}

// ---------------------------------------------------------------------------------------------------------------
// Curve maths (constant product over virtual reserves), rounding as LaunchLab does.

const ceilDiv = (a, b) => (a + b - 1n) / b;
/** The fee on `amount` at `rate` millionths, rounded up. */
export const feeOn = (amount, rate) => ceilDiv(BigInt(amount) * BigInt(rate), FEE_DENOM);
/** The gross amount whose fee at `rate` leaves `net`. */
export function grossUp(net, rate) {
  const r = BigInt(rate);
  if (r === 0n) return BigInt(net);
  if (r >= FEE_DENOM) throw new RangeError('fee rate must be below 100%');
  return ceilDiv(BigInt(net) * FEE_DENOM, FEE_DENOM - r);
}
/** Total fee rate: Raydium's trade fee (global config) + Elpida's platform fee + the creator fee + any referral share. */
export function totalFeeRate({ protocolFeeRate = 0n, platformFeeRate = 0n, creatorFeeRate = 0n, shareFeeRate = 0n }) {
  const total = BigInt(protocolFeeRate) + BigInt(platformFeeRate) + BigInt(creatorFeeRate) + BigInt(shareFeeRate);
  if (total > FEE_DENOM) throw new RangeError('total fee rate above 100%');
  return total;
}
/** Splits a fee by rate; Raydium's protocol part takes the rounding remainder. */
export function splitFee(totalFee, rates) {
  const total = totalFeeRate(rates), fee = BigInt(totalFee);
  const part = rate => (total === 0n ? 0n : fee * BigInt(rate ?? 0n) / total);
  const platformFee = part(rates.platformFeeRate), shareFee = part(rates.shareFeeRate), creatorFee = part(rates.creatorFeeRate);
  return { platformFee, shareFee, creatorFee, protocolFee: fee - platformFee - shareFee - creatorFee };
}
const amountOut = (amountIn, reserveIn, reserveOut) => amountIn * reserveOut / (reserveIn + amountIn);
const amountIn = (out, reserveIn, reserveOut) => ceilDiv(reserveIn * out, reserveOut - out);
const reserves = pool => ({ a: BigInt(pool.virtualA) - BigInt(pool.realA), b: BigInt(pool.virtualB) + BigInt(pool.realB) });

/**
 * Buy with exactly `amountB` of the quote token (fees included). A buy larger than what is left on the curve is
 * capped: it takes the rest of the sale and charges only what that costs. Returns tokens out, quote actually
 * spent, and the fee split.
 */
export function quoteBuy(pool, amountB, rates) {
  const rate = totalFeeRate(rates), spend = BigInt(amountB);
  const fee = feeOn(spend, rate);
  const { a, b } = reserves(pool);
  const out = amountOut(spend - fee, b, a);
  const remaining = BigInt(pool.totalSellA) - BigInt(pool.realA);
  if (out <= remaining) return { amountA: out, amountB: spend, fees: splitFee(fee, rates), capped: false };
  let net = amountIn(remaining, b, a);
  if (net === 0n) net = 1n;
  const gross = grossUp(net, rate);
  return { amountA: remaining, amountB: gross, fees: splitFee(gross - net, rates), capped: true };
}

/** Sell exactly `amountA` tokens; returns the quote received after fees and the fee split. */
export function quoteSell(pool, amountA, rates) {
  const { a, b } = reserves(pool);
  const gross = amountOut(BigInt(amountA), a, b);
  const fee = feeOn(gross, totalFeeRate(rates));
  return { amountA: BigInt(amountA), amountB: gross - fee, fees: splitFee(fee, rates) };
}

/** Spot price in quote atoms per token atom, as a float (for display only). */
export function spotPrice(pool) {
  const { a, b } = reserves(pool);
  return Number(b) / Number(a);
}
/** Market cap of the whole supply at the spot price, in quote atoms (float, for display). */
export const marketCapQuote = pool => spotPrice(pool) * Number(pool.supply ?? TOKEN_SUPPLY);
/** Share of the curve sold, 0..1. */
export const curveProgress = pool => Number(BigInt(pool.realB)) / Number(BigInt(pool.totalFundRaisingB));

/** The program's starting virtual reserves for a curve (LaunchLab `get_init_param`, constant product). */
export function initialReserves({ supply = TOKEN_SUPPLY, totalSellA, totalFundRaisingB, totalLockedAmount = 0n, migrateFee = 0n }) {
  const S = BigInt(supply), sell = BigInt(totalSellA), F = BigInt(totalFundRaisingB), locked = BigInt(totalLockedAmount), m = BigInt(migrateFee);
  if (S <= sell) throw new RangeError('supply must exceed the tokens sold');
  const left = S - sell - locked;
  if (left <= 0n) throw new RangeError('nothing left to migrate');
  if (F - m <= 0n) throw new RangeError('fund raising must exceed the migrate fee');
  const numerator = (F - m) * sell * sell / left;
  const denominator = (F - m) * sell / left - F;
  if (denominator <= 0n) throw new RangeError('curve parameters give no valid reserves');
  return { virtualA: numerator / denominator, virtualB: F * F / denominator };
}

/**
 * Curve parameters for a launch that starts at `startMcapUsd` and graduates at `graduationMcapUsd`, priced in a
 * quote token worth `quoteUsd` dollars. With p1/p0 = r^2 the curve raises F = (E + m) / (1 + r) and sells
 * F * S / (M0 * r) tokens, where M0 and E are the start and graduation market caps in quote atoms.
 * Graduation is in quote terms, so for SOL pairs the dollar figures hold at the SOL price used at launch.
 */
export function presetCurve({ startMcapUsd, graduationMcapUsd, quoteUsd, quoteDecimals = 9, migrateFee = 0n, supply = TOKEN_SUPPLY }) {
  if (!(quoteUsd > 0)) throw new RangeError('quote price required');
  if (!(graduationMcapUsd > startMcapUsd && startMcapUsd > 0)) throw new RangeError('graduation must be above the start');
  const unit = 10 ** quoteDecimals;
  const M0 = startMcapUsd / quoteUsd * unit, E = graduationMcapUsd / quoteUsd * unit;
  const r = Math.sqrt(graduationMcapUsd / startMcapUsd);
  const F = BigInt(Math.round((E + Number(migrateFee)) / (1 + r)));
  const S = BigInt(supply);
  const whole = 10n ** BigInt(TOKEN_DECIMALS);
  const sell = BigInt(Math.round(Number(F) * Number(S) / (M0 * r) / Number(whole))) * whole;
  return { supply: S, totalSellA: sell, totalFundRaisingB: F, migrateType: MIGRATE_CPMM };
}

/** Elpida preset by id ('lowcap' | 'standard'). */
export const elpidaCurve = (id, opts) => {
  const preset = ELPIDA_PRESETS[id];
  if (!preset) throw new RangeError(`unknown preset ${id}`);
  return presetCurve({ ...preset, ...opts });
};

/** The start and graduation market caps a curve actually gives, in quote atoms (float, for checks and display). */
export function curveMarketCaps(curve, { migrateFee = 0n } = {}) {
  const { virtualA, virtualB } = initialReserves({ ...curve, migrateFee });
  const S = Number(curve.supply ?? TOKEN_SUPPLY);
  const start = Number(virtualB) / Number(virtualA) * S;
  const graduation = Number(BigInt(curve.totalFundRaisingB) - BigInt(migrateFee)) / Number(BigInt(curve.supply ?? TOKEN_SUPPLY) - BigInt(curve.totalSellA)) * S;
  return { start, graduation };
}

/** Problems with a curve under a global config's limits (LaunchLab `checkParam`); empty when it is valid. */
export function curveProblems(curve, config, { totalLockedAmount = 0n } = {}) {
  const S = BigInt(curve.supply), sell = BigInt(curve.totalSellA), F = BigInt(curve.totalFundRaisingB), locked = BigInt(totalLockedAmount);
  const problems = [];
  if (S < BigInt(config.minSupplyA) * 10n ** BigInt(TOKEN_DECIMALS)) problems.push('supply below the minimum');
  if (sell < S * BigInt(config.minSellRateA) / FEE_DENOM) problems.push('too few tokens on the curve');
  if (F < BigInt(config.minFundRaisingB)) problems.push('fund raising below the minimum');
  if (locked > S * BigInt(config.maxLockRate) / FEE_DENOM) problems.push('too many tokens locked');
  if (S - sell - locked < S * BigInt(config.minMigrateRateA) / FEE_DENOM) problems.push('too few tokens left for the pool');
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------
// PDAs and instructions

export function createLaunchLab(web3, { cluster = 'devnet', programId: programIdInput } = {}) {
  const { PublicKey, TransactionInstruction } = web3;
  const network = cluster === 'mainnet' || cluster === 'mainnet-beta' ? 'mainnet' : 'devnet';
  const programId = new PublicKey(programIdInput ?? LAUNCHLAB_PROGRAM[network]);
  const key = value => (value instanceof PublicKey ? value : new PublicKey(value));
  const enc = value => textEncoder.encode(value);
  const pda = (...seeds) => PublicKey.findProgramAddressSync(seeds, programId)[0];
  const data = bytes => (globalThis.Buffer ? globalThis.Buffer.from(bytes) : bytes);
  const meta = (pubkey, isWritable = false, isSigner = false) => ({ pubkey: key(pubkey), isWritable, isSigner });
  const ix = (keys, bytes) => new TransactionInstruction({ programId, keys, data: data(bytes) });
  const tokenProgram = key(TOKEN_PROGRAM), system = key(SYSTEM_PROGRAM), mpl = key(MPL_TOKEN_METADATA);

  const auth = pda(enc('vault_auth_seed'));
  const eventAuthority = pda(enc('__event_authority'));
  const platformFeeVaultAuth = pda(enc('platform_fee_vault_auth_seed'));
  const creatorFeeVaultAuth = pda(enc('creator_fee_vault_auth_seed'));
  const globalConfig = (quoteMint, curveType = CURVE_CONSTANT_PRODUCT, index = 0) => pda(enc('global_config'), key(quoteMint).toBytes(), u8(curveType), u16be(index));
  const platform = admin => pda(enc('platform_config'), key(admin).toBytes());
  const pool = (mintA, mintB) => pda(enc('pool'), key(mintA).toBytes(), key(mintB).toBytes());
  const vault = (poolId, mint) => pda(enc('pool_vault'), key(poolId).toBytes(), key(mint).toBytes());
  const platformFeeVault = (platformId, mintB) => pda(enc('platform_fee_vault_seed'), key(platformId).toBytes(), key(mintB).toBytes());
  const creatorFeeVault = (creator, mintB) => pda(enc('creator_fee_vault_seed'), key(creator).toBytes(), key(mintB).toBytes());
  /** The platform's legacy fee vault (no seed prefix), accepted only before LEGACY_FEE_VAULT_CUTOFF. */
  const platformFeeVaultLegacy = (platformId, mintB) => pda(key(platformId).toBytes(), key(mintB).toBytes());
  const metadata = mint => PublicKey.findProgramAddressSync([enc('metadata'), mpl.toBytes(), key(mint).toBytes()], mpl)[0];
  const ata = (owner, mint, program = tokenProgram) => PublicKey.findProgramAddressSync([key(owner).toBytes(), key(program).toBytes(), key(mint).toBytes()], key(ATA_PROGRAM))[0];

  /** Every account a trade on `poolState` (decoded with PublicKey keys) needs. */
  const tradeAccounts = ({ poolId, poolState, owner, quoteTokenProgram = TOKEN_PROGRAM }) => {
    const p = poolState;
    return [
      meta(owner, true, true), meta(auth), meta(p.configId), meta(p.platformId), meta(poolId, true),
      meta(ata(owner, p.mintA), true), meta(ata(owner, p.mintB, key(quoteTokenProgram)), true),
      meta(p.vaultA, true), meta(p.vaultB, true), meta(p.mintA), meta(p.mintB),
      meta(tokenProgram), meta(quoteTokenProgram), meta(eventAuthority), meta(programId),
    ];
  };
  const feeVaultAccounts = p => [meta(system), meta(platformFeeVault(p.platformId, p.mintB), true), meta(creatorFeeVault(p.creator, p.mintB), true)];

  const u32le = value => u32(value);
  /** Create an associated token account if it is missing (ATA program, `CreateIdempotent`). */
  const createAtaIdempotent = (payer, owner, mint, program = tokenProgram) => new TransactionInstruction({ programId: key(ATA_PROGRAM), data: data(Uint8Array.of(1)),
    keys: [meta(payer, true, true), meta(ata(owner, mint, key(program)), true), meta(owner), meta(mint), meta(system), meta(program)] });
  const wsol = key(WSOL_MINT);
  return {
    programId, network, auth,
    createAtaIdempotent,
    /** Wrap `lamports` into the owner's wrapped-SOL account (created if needed). */
    wrapSol: (owner, lamports) => [createAtaIdempotent(owner, owner, wsol),
      new TransactionInstruction({ programId: system, keys: [meta(owner, true, true), meta(ata(owner, wsol), true)], data: data(concat(u32le(2), u64(lamports))) }),
      new TransactionInstruction({ programId: tokenProgram, keys: [meta(ata(owner, wsol), true)], data: data(Uint8Array.of(17)) })],
    /** SPL Token `Transfer` of `amount` atoms from `source` to `destination` token accounts, signed by `owner`. */
    tokenTransfer: ({ source, destination, owner, amount, program = tokenProgram }) => new TransactionInstruction({ programId: key(program),
      keys: [meta(source, true), meta(destination, true), meta(owner, false, true)], data: data(concat(Uint8Array.of(3), u64(amount))) }),
    /** `TransferChecked` (Token or Token-2022): required for Token-2022 mints, and it names the mint and decimals. */
    tokenTransferChecked: ({ source, mint, destination, owner, amount, decimals, program = tokenProgram }) => new TransactionInstruction({ programId: key(program),
      keys: [meta(source, true), meta(mint), meta(destination, true), meta(owner, false, true)], data: data(concat(Uint8Array.of(12), u64(amount), Uint8Array.of(decimals))) }),
    /** Close the owner's wrapped-SOL account so what is left arrives as SOL. */
    unwrapSol: owner => new TransactionInstruction({ programId: tokenProgram, keys: [meta(ata(owner, wsol), true), meta(owner, true), meta(owner, false, true)], data: data(Uint8Array.of(9)) }),
    computeBudget: (units = TRADE_COMPUTE_UNITS) => new TransactionInstruction({ programId: key(COMPUTE_BUDGET_PROGRAM), keys: [], data: data(concat(Uint8Array.of(2), u32le(units))) }),
    /** getProgramAccounts filters for every pool launched on `platformId`. */
    poolFilters: platformId => [{ dataSize: POOL_SIZE }, { memcmp: { offset: POOL_PLATFORM_OFFSET, bytes: key(platformId).toBase58() } }], eventAuthority, platformFeeVaultAuth, creatorFeeVaultAuth,
    globalConfig, platform, pool, vault, platformFeeVault, platformFeeVaultLegacy, creatorFeeVault, metadata, ata,

    /**
     * Launch a token on Elpida's platform. `mintA` is a fresh keypair's public key (it signs). The curve comes
     * from `elpidaCurve()`. Pass `platformCurveRule` when the platform restricts curves.
     */
    initializeV2({ payer, creator = payer, quoteMint = WSOL_MINT, quoteTokenProgram = TOKEN_PROGRAM, configId, platformId, mintA,
      name, symbol, uri, curve, totalLockedAmount = 0n, cliffPeriod = 0n, unlockPeriod = 0n,
      cpmmCreatorFeeOn = CPMM_CREATOR_FEE.quoteOnly, platformAllowConfig, platformCurveRule }) {
      const config = configId ?? globalConfig(quoteMint);
      const poolId = pool(mintA, quoteMint);
      const keys = [
        meta(payer, true, true), meta(creator), meta(config), meta(platformId), meta(auth), meta(poolId, true),
        meta(mintA, true, true), meta(quoteMint), meta(vault(poolId, mintA), true), meta(vault(poolId, quoteMint), true),
        meta(metadata(mintA), true), meta(tokenProgram), meta(quoteTokenProgram), meta(mpl), meta(system), meta(RENT_SYSVAR),
        meta(eventAuthority), meta(programId),
      ];
      if (platformAllowConfig) keys.push(meta(platformAllowConfig));
      if (platformCurveRule) keys.push(meta(platformCurveRule));
      const bytes = concat(Uint8Array.from(IX.initializeV2),
        u8(TOKEN_DECIMALS), str(name), str(symbol), str(uri),
        u8(CURVE_CONSTANT_PRODUCT), u64(curve.supply), u64(curve.totalSellA), u64(curve.totalFundRaisingB), u8(curve.migrateType ?? MIGRATE_CPMM),
        u64(totalLockedAmount), u64(cliffPeriod), u64(unlockPeriod), u8(cpmmCreatorFeeOn));
      return { instruction: ix(keys, bytes), poolId };
    },

    /** Buy with `amountB` quote atoms (fees included), receiving at least `minAmountA` tokens. */
    buyExactIn({ poolId, poolState, owner, amountB, minAmountA, quoteTokenProgram, shareFeeRate = 0n, shareFeeReceiver }) {
      const keys = tradeAccounts({ poolId, poolState, owner, quoteTokenProgram });
      if (BigInt(shareFeeRate) > 0n) { if (!shareFeeReceiver) throw new Error('shareFeeReceiver required'); keys.push(meta(shareFeeReceiver, true)); }
      keys.push(...feeVaultAccounts(poolState));
      return ix(keys, concat(Uint8Array.from(IX.buyExactIn), u64(amountB), u64(minAmountA), u64(shareFeeRate)));
    },

    /** Sell exactly `amountA` tokens for at least `minAmountB` quote atoms. */
    sellExactIn({ poolId, poolState, owner, amountA, minAmountB, quoteTokenProgram, shareFeeRate = 0n, shareFeeReceiver }) {
      const keys = tradeAccounts({ poolId, poolState, owner, quoteTokenProgram });
      if (BigInt(shareFeeRate) > 0n) { if (!shareFeeReceiver) throw new Error('shareFeeReceiver required'); keys.push(meta(shareFeeReceiver, true)); }
      keys.push(...feeVaultAccounts(poolState));
      return ix(keys, concat(Uint8Array.from(IX.sellExactIn), u64(amountA), u64(minAmountB), u64(shareFeeRate)));
    },

    /** Register Elpida as a LaunchLab platform (signed by `admin`; one platform per admin wallet). */
    createPlatformConfig({ admin, claimFeeWallet, lockNftWallet, vestingWallet = claimFeeWallet, cpConfigId, transferFeeExtensionAuth = admin,
      platformScale, creatorScale = 0n, burnScale, feeRate, creatorFeeRate, name, web, img, platformVestingScale = 0n }) {
      if (BigInt(platformScale) + BigInt(creatorScale) + BigInt(burnScale) !== FEE_DENOM) throw new RangeError('LP scales must add up to 1,000,000');
      if (BigInt(creatorScale) !== 0n) throw new RangeError('creatorScale must be 0 for new platforms');
      if (BigInt(feeRate) > PLATFORM_LIMITS.maxFeeRate) throw new RangeError('platform fee above 5%');
      if (BigInt(creatorFeeRate) > PLATFORM_LIMITS.maxCreatorFeeRate) throw new RangeError('creator fee above 1%');
      const platformId = platform(admin);
      const keys = [meta(admin, true, true), meta(claimFeeWallet), meta(lockNftWallet), meta(platformId, true), meta(cpConfigId),
        meta(system), meta(transferFeeExtensionAuth), meta(vestingWallet)];
      const bytes = concat(Uint8Array.from(IX.createPlatformConfig), u64(platformScale), u64(creatorScale), u64(burnScale), u64(feeRate),
        str(name), str(web), str(img), u64(creatorFeeRate), u64(platformVestingScale));
      return { instruction: ix(keys, bytes), platformId };
    },

    /**
     * Rewrite every platform setting at once (`updateAll`, signed by the admin), keeping what is not given. `current` is
     * the decoded platform (decodePlatformConfig with PublicKey keys). Used to set the fee rates (15 December 2026: 1%
     * platform, 0% creator; the keeper splits the 1% 50/30/20 between traders, each token's creator and Elpida).
     */
    updatePlatformAll({ admin, current, feeRate = current.feeRate, creatorFeeRate = current.creatorFeeRate }) {
      if (BigInt(feeRate) > PLATFORM_LIMITS.maxFeeRate) throw new RangeError('platform fee above 5%');
      if (BigInt(creatorFeeRate) > PLATFORM_LIMITS.maxCreatorFeeRate) throw new RangeError('creator fee above 1%');
      const c = current;
      const keys = [meta(admin, false, true), meta(platform(admin), true), meta(c.cpConfigId)];
      const bytes = concat(Uint8Array.from(IX.updatePlatformConfig), u8(8), key(c.platformClaimFeeWallet).toBytes(), key(c.platformLockNftWallet).toBytes(),
        u64(c.platformScale), u64(c.creatorScale), u64(c.burnScale), u64(feeRate), str(c.name), str(c.web), str(c.img),
        key(c.transferFeeExtensionAuth).toBytes(), u64(creatorFeeRate), u64(c.platformVestingScale), key(c.platformVestingWallet).toBytes());
      return ix(keys, bytes);
    },

    /** Sweep Elpida's platform fees for one quote mint into `recipientTokenAccount` (signed by the claim wallet). */
    claimPlatformFeeFromVault({ platformId, claimFeeWallet, mintB = WSOL_MINT, recipientTokenAccount, quoteTokenProgram = TOKEN_PROGRAM }) {
      const keys = [meta(claimFeeWallet, true, true), meta(platformFeeVaultAuth), meta(platformId), meta(platformFeeVault(platformId, mintB), true),
        meta(recipientTokenAccount ?? ata(claimFeeWallet, mintB, key(quoteTokenProgram)), true), meta(mintB), meta(quoteTokenProgram), meta(system), meta(ATA_PROGRAM)];
      return ix(keys, Uint8Array.from(IX.claimPlatformFeeFromVault));
    },

    /** A creator claims their LaunchLab creator fees for one quote mint (signed by the creator). */
    claimCreatorFee({ creator, mintB = WSOL_MINT, recipientTokenAccount, quoteTokenProgram = TOKEN_PROGRAM }) {
      const keys = [meta(creator, true, true), meta(creatorFeeVaultAuth), meta(creatorFeeVault(creator, mintB), true),
        meta(recipientTokenAccount ?? ata(creator, mintB, key(quoteTokenProgram)), true), meta(mintB), meta(quoteTokenProgram), meta(system), meta(ATA_PROGRAM)];
      return ix(keys, Uint8Array.from(IX.claimCreatorFee));
    },

    decodePool: data => decodePool(data, b => new PublicKey(b)),
    decodeGlobalConfig: data => decodeGlobalConfig(data, b => new PublicKey(b)),
    decodePlatformConfig: data => decodePlatformConfig(data, b => new PublicKey(b)),
  };
}
