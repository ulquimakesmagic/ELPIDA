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
/** A record's `stockQuotes`, keeping well-formed Ondo entries (mint ending "ondo", symbol ending "on", a config). */
export const reviewedStockQuotes = list => {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).filter(q => BASE58.test(q?.mint ?? '') && q.mint.endsWith('ondo') && BASE58.test(q?.configId ?? '') && SYMBOL.test(q?.symbol ?? '')
    && !seen.has(q.mint) && seen.add(q.mint))
    .map(q => ({ mint: q.mint, configId: q.configId, symbol: q.symbol, name: String(q.name ?? q.symbol).slice(0, 64) }));
};
/** The share ticker behind an Ondo symbol (TSLAon → TSLA), as Pyth names it: Equity.US.<TICKER>/USD. */
export const ondoTicker = symbol => String(symbol).replace(/on$/, '').toUpperCase();
/** Pyth's regular-session US equity feed for an Ondo symbol, from Hermes' feed list keyed by upper-case symbol. */
export function pythFeedFor(symbol, bySymbol) {
  const k = ondoTicker(symbol);
  return [k, k.replace('.', '-'), k.replace('.', '')].map(x => bySymbol.get(`EQUITY.US.${x}/USD`)).find(Boolean) ?? null;
}
/** Ondo stocks in a Jupiter token list (discovery only; the mint check decides). */
export const ondoInTokenList = list => (Array.isArray(list) ? list : []).filter(t => BASE58.test(t?.id ?? '') && t.id.endsWith('ondo')
  && t.tokenProgram === 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb').map(t => t.id);

/**
 * xStocks (Backed) in a Jupiter token list: Token-2022, mint starting "Xs", symbol ending "x" (TSLAx). Discovery only, for
 * the platform script's report; xStocks are not offered as quotes (they carry an issuer permanent delegate).
 */
export const xStocksInTokenList = list => (Array.isArray(list) ? list : []).filter(t => BASE58.test(t?.id ?? '') && t.id.startsWith('Xs')
  && /^[A-Za-z0-9.\-]{1,12}x$/.test(String(t?.symbol ?? '')) && t.tokenProgram === 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb').map(t => ({ mint: t.id, symbol: t.symbol }));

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
export function stockMintCheck(data, owner = null, token2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb') {
  const problems = [];
  if (owner != null && String(owner) !== token2022) problems.push('not a Token-2022 mint');
  const ext = mintExtensions(data);
  if (!ext) return { problems: [...problems, 'mint account could not be read'], multiplier: null };
  const b = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (b[45] !== 1) problems.push('mint is not initialized');
  if (b.length >= 46 && (b[0] !== 1 || base58Of(b.subarray(4, 36)) !== ONDO_MINT_AUTHORITY)) problems.push('not minted by Ondo');
  if (b[44] !== ONDO_DECIMALS) problems.push(`${b[44]} decimals, not ${ONDO_DECIMALS}`);
  for (const type of ext.keys()) if (!REVIEWED.has(type)) problems.push(`unreviewed Token-2022 extension ${type}`);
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
