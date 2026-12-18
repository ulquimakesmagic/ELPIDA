// Tokenized stocks as LaunchLab quote assets on Solana (Malik, 16 December 2026: "let's proceed with tokenized stocks").
// Ondo's Solana stocks are Token-2022 mints with 9 decimals. Raydium registered TSLAon for CPMM and CLMM (its
// support-mint accounts exist on mainnet), so a curve paired with it can graduate; what is still missing is a LaunchLab
// global config for each stock, which only Raydium's admin can create (our request went in on 16 December). Until a
// config is in the record, no stock pair is offered. When one is, the mint is read before every launch and trade and
// the pair is refused if Ondo has paused it, switched on a transfer hook, frozen new accounts by default, or added an
// extension we have not reviewed.

/**
 * Every Ondo stock on Solana, not a fixed list (Malik, 16 December 2026: "we need all stocks on solana"). On 16 December
 * Jupiter's verified list had 462 Ondo stocks; all 462 read the same on chain: Token-2022, 9 decimals, mint authority
 * 9foMHs…cUxD and the extensions below. A stock is accepted when its record entry (written by
 * `scripts/launchlab-platform.mjs stocks` once Raydium has made its config) looks like Ondo's, and its mint, read on
 * chain before it is offered or traded, has Ondo's mint authority and 9 decimals.
 */
export const ONDO_MINT_AUTHORITY = '9foMHsSDq7nMg4WPusSz9eY7tyxyukqborA8GyU5cUxD';
export const ONDO_DECIMALS = 9;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SYMBOL = /^[A-Za-z0-9.\-]{1,12}on$/;
/**
 * xStocks (Backed) as LaunchLab quotes (Malik, 18 December 2026: "Yes proceed with that"). 25 xStocks already have a
 * LaunchLab config, so they need nothing from Raydium. Unlike Ondo's, every xStock carries an issuer permanent delegate:
 * Backed can move tokens out of any account, curve vaults and pools included. Malik accepted that risk for xStocks.
 * Their mint authority and decimals are read on chain by `scripts/launchlab-platform.mjs stocks --write` and recorded
 * with each entry; the mint is checked against them before it is offered or traded.
 */
const XSTOCK_SYMBOL = /^[A-Za-z0-9.\-]{1,12}x$/;
/** Backed's xStocks mint authority on Solana: Malik's run on 18 December 2026 found it on all 1,545 xStocks in Jupiter's
 * verified list. The swap checks every xStock it lists against it. */
export const XSTOCKS_MINT_AUTHORITY = '7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj';
export const ONDO_ISSUER = Object.freeze({ provider: 'Ondo', authority: ONDO_MINT_AUTHORITY, decimals: ONDO_DECIMALS, permanentDelegate: false });
/** The issuer rules for a record entry (or a quote built from one): Ondo's, or the recorded xStocks authority. */
export const issuerOf = q => (q?.provider === 'xStocks'
  ? { provider: 'xStocks', authority: String(q.mintAuthority ?? ''), decimals: Number(q.decimals), permanentDelegate: true }
  : ONDO_ISSUER);
/** A record's `stockQuotes`: well-formed Ondo entries (mint ending "ondo", symbol ending "on") and xStocks entries
 * (mint starting "Xs", symbol ending "x", with the recorded mint authority and decimals), each with a config. */
export const reviewedStockQuotes = list => {
  const seen = new Set();
  const ondo = q => q.mint.endsWith('ondo') && SYMBOL.test(q.symbol ?? '') && (q.provider ?? 'Ondo') === 'Ondo';
  const xstock = q => q.provider === 'xStocks' && q.mint.startsWith('Xs') && XSTOCK_SYMBOL.test(q.symbol ?? '') && BASE58.test(q.mintAuthority ?? '')
    && Number.isInteger(q.decimals) && q.decimals >= 0 && q.decimals <= 12;
  return (Array.isArray(list) ? list : []).filter(q => BASE58.test(q?.mint ?? '') && BASE58.test(q?.configId ?? '') && (ondo(q) || xstock(q))
    && !seen.has(q.mint) && seen.add(q.mint))
    .map(q => ({ mint: q.mint, configId: q.configId, symbol: q.symbol, name: String(q.name ?? q.symbol).slice(0, 64),
      ...(q.provider === 'xStocks' ? { provider: 'xStocks', mintAuthority: q.mintAuthority, decimals: q.decimals } : {}) }));
};
/** The share ticker behind a stock symbol (TSLAon → TSLA, TSLAx → TSLA), as Pyth names it: Equity.US.<TICKER>/USD. */
export const stockTicker = (symbol, provider = 'Ondo') => String(symbol).replace(provider === 'xStocks' ? /x$/ : /on$/, '').toUpperCase();
export const ondoTicker = symbol => stockTicker(symbol, 'Ondo');
/** Pyth's regular-session US equity feed for a stock symbol, from Hermes' feed list keyed by upper-case symbol. */
export function pythFeedFor(symbol, bySymbol, provider = 'Ondo') {
  const k = stockTicker(symbol, provider);
  return [k, k.replace('.', '-'), k.replace('.', '')].map(x => bySymbol.get(`EQUITY.US.${x}/USD`)).find(Boolean) ?? null;
}
/** Ondo stocks in a Jupiter token list (discovery only; the mint check decides). */
export const ondoInTokenList = list => (Array.isArray(list) ? list : []).filter(t => BASE58.test(t?.id ?? '') && t.id.endsWith('ondo')
  && t.tokenProgram === 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb').map(t => t.id);

/**
 * xStocks (Backed) in a Jupiter token list: Token-2022, mint starting "Xs", symbol ending "x" (TSLAx). Discovery only, for
 * the platform script: the on-chain check and Raydium's config decide which become quotes.
 */
export const xStocksInTokenList = list => (Array.isArray(list) ? list : []).filter(t => BASE58.test(t?.id ?? '') && t.id.startsWith('Xs')
  && /^[A-Za-z0-9.\-]{1,12}x$/.test(String(t?.symbol ?? '')) && t.tokenProgram === 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb').map(t => ({ mint: t.id, symbol: t.symbol, name: String(t.name ?? t.symbol).slice(0, 64) }));

/** Token-2022 extension types (spl-token-2022 ExtensionType). */
export const EXT = Object.freeze({ transferFeeConfig: 1, mintCloseAuthority: 3, confidentialTransferMint: 4, defaultAccountState: 6, nonTransferable: 9,
  interestBearing: 10, permanentDelegate: 12, transferHook: 14, metadataPointer: 18, tokenMetadata: 19, scaledUiAmount: 25, pausable: 26 });
/** The extensions an Ondo stock carries today; anything else is refused until reviewed. */
const REVIEWED = new Set([EXT.scaledUiAmount, EXT.metadataPointer, EXT.tokenMetadata, EXT.pausable, EXT.defaultAccountState, EXT.confidentialTransferMint, EXT.transferHook]);
const MINT_BASE = 82, ACCOUNT_TYPE_AT = 165, TLV_AT = 166;

/** The extensions of a Token-2022 mint account, by type: each entry's raw value. Null if `data` is not a mint. */
export function mintExtensions(data) {
  const b = data instanceof Uint8Array ? data : new Uint8Array(data ?? []);
  if (b.length === MINT_BASE) return new Map();
  if (b.length < TLV_AT || b[ACCOUNT_TYPE_AT] !== 1) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), out = new Map();
  for (let o = TLV_AT; o + 4 <= b.length;) {
    const type = dv.getUint16(o, true), len = dv.getUint16(o + 2, true);
    if (type === 0) break;
    if (o + 4 + len > b.length) return null;
    out.set(type, b.subarray(o + 4, o + 4 + len));
    o += 4 + len;
  }
  return out;
}

const zero = bytes => bytes.every(x => x === 0);
/** A mint's authority (base58), or null when it has none; and its decimals. */
export function mintAuthorityOf(data) {
  const b = data instanceof Uint8Array ? data : new Uint8Array(data ?? []);
  if (b.length < 82) return null;
  return { authority: b[0] === 1 ? base58Of(b.subarray(4, 36)) : null, decimals: b[44] };
}
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58Of(bytes) {
  let n = 0n; for (const x of bytes) n = n * 256n + BigInt(x);
  let out = ''; while (n > 0n) { out = ALPHABET[Number(n % 58n)] + out; n /= 58n; }
  for (const x of bytes) { if (x !== 0) break; out = `1${out}`; }
  return out;
}
/** The on-chain name and symbol of a Token-2022 mint (its TokenMetadata extension), or null. */
export function stockMetadata(data) {
  const v = mintExtensions(data)?.get(EXT.tokenMetadata);
  if (!v || v.length < 72) return null;
  const dv = new DataView(v.buffer, v.byteOffset, v.byteLength), text = new TextDecoder();
  let o = 64;
  const str = () => { const n = dv.getUint32(o, true); if (o + 4 + n > v.length) throw new RangeError('metadata'); const t = text.decode(v.subarray(o + 4, o + 4 + n)); o += 4 + n; return t; };
  try { const name = str(), symbol = str(); return { name, symbol }; } catch { return null; }
}

/**
 * Why a stock mint cannot be a quote right now: an empty list means it can. `data` is the mint account's data,
 * `owner` its program. Also returns the scaled-UI multiplier (raw amount × multiplier = shares shown in wallets).
 */
export function stockMintCheck(data, owner = null, token2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', issuer = ONDO_ISSUER) {
  const problems = [];
  if (owner != null && String(owner) !== token2022) problems.push('not a Token-2022 mint');
  const ext = mintExtensions(data);
  if (!ext) return { problems: [...problems, 'mint account could not be read'], multiplier: null };
  const b = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (b[45] !== 1) problems.push('mint is not initialized');
  if (b.length >= 46 && (b[0] !== 1 || base58Of(b.subarray(4, 36)) !== issuer.authority)) problems.push(`not minted by ${issuer.provider}`);
  if (b[44] !== issuer.decimals) problems.push(`${b[44]} decimals, not ${issuer.decimals}`);
  for (const type of ext.keys()) if (!REVIEWED.has(type) && !(issuer.permanentDelegate && type === EXT.permanentDelegate)) problems.push(`unreviewed Token-2022 extension ${type}`);
  const pause = ext.get(EXT.pausable);
  if (pause && pause[32] !== 0) problems.push('Ondo has paused transfers');
  const hook = ext.get(EXT.transferHook);
  if (hook && !zero(hook.subarray(32, 64))) problems.push('a transfer hook is active');
  const state = ext.get(EXT.defaultAccountState);
  if (state && state[0] !== 1) problems.push('new token accounts start frozen');
  let multiplier = 1;
  const scaled = ext.get(EXT.scaledUiAmount);
  if (scaled?.length >= 56) {
    const dv = new DataView(scaled.buffer, scaled.byteOffset, scaled.byteLength);
    const now = Math.floor(Date.now() / 1000), at = Number(dv.getBigInt64(40, true));
    multiplier = at && at <= now ? dv.getFloat64(48, true) : dv.getFloat64(32, true);
    if (!(multiplier > 0)) problems.push('scaled amount multiplier is not positive');
  }
  return { problems, multiplier };
}

/** Every LaunchLab global config address a stock could get (curve types 0–2, indexes 0–3), to spot Raydium's. */
export function stockConfigCandidates(ll, mint) {
  const out = [];
  for (let curveType = 0; curveType <= 2; curveType++) for (let index = 0; index <= 3; index++) out.push({ curveType, index, address: ll.globalConfig(mint, curveType, index) });
  return out;
}
