// Tokenized stocks as LaunchLab quote assets on Solana (Malik, 16 December 2026: "let's proceed with tokenized stocks").
// Ondo's Solana stocks are Token-2022 mints with 9 decimals. Raydium registered TSLAon for CPMM and CLMM (its
// support-mint accounts exist on mainnet), so a curve paired with it can graduate; what is still missing is a LaunchLab
// global config for each stock, which only Raydium's admin can create (our request went in on 16 December). Until a
// config is in the record, no stock pair is offered. When one is, the mint is read before every launch and trade and
// the pair is refused if Ondo has paused it, switched on a transfer hook, frozen new accounts by default, or added an
// extension we have not reviewed.

/** Ondo's Solana stocks Elpida accepts as quotes: mints read on chain on 16 December 2026 (Token-2022, 9 decimals,
 *  mint authority 9foMHs…cUxD for all four). `feed` names the EVM stock list whose Ondo price feed prices it. */
export const ONDO_SOLANA_STOCKS = Object.freeze([
  { symbol: 'TSLAon', name: 'Tesla (Ondo Tokenized)', mint: 'KeGv7bsfR4MheC1CkmnAVceoApjrkvBhHYjWb67ondo', decimals: 9, feed: 'bnb-mainnet' },
  { symbol: 'NVDAon', name: 'NVIDIA (Ondo Tokenized)', mint: 'gEGtLTPNQ7jcg25zTetkbmF7teoDLcrfTnQfmn2ondo', decimals: 9, feed: 'bnb-mainnet' },
  { symbol: 'AAPLon', name: 'Apple (Ondo Tokenized)', mint: '123mYEnRLM2LLYsJW3K6oyYh8uP1fngj732iG638ondo', decimals: 9, feed: 'bnb-mainnet' },
].map(Object.freeze));

export const ondoStockByMint = mint => ONDO_SOLANA_STOCKS.find(s => s.mint === String(mint)) ?? null;
export const ondoStockBySymbol = symbol => ONDO_SOLANA_STOCKS.find(s => s.symbol.toLowerCase() === String(symbol).toLowerCase()) ?? null;

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** A record's `stockQuotes`, keeping only reviewed Ondo mints with a config address (what the server passes on). */
export const reviewedStockQuotes = list => (Array.isArray(list) ? list : []).filter(q => ondoStockByMint(q?.mint) && BASE58.test(q?.configId ?? ''))
  .map(q => ({ mint: q.mint, configId: q.configId }));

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
