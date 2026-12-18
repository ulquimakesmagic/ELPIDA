// Swap on Solana (Malik, 18 December 2026: "Build the swap"): SOL, USDC and every Ondo tokenized stock, both ways, routed
// by Jupiter's Swap API v2 (https://developers.jup.ag/docs/swap). Stock pairs on LaunchLab wait on Raydium's configs
// (docs/SOLANA_LAUNCHLAB.md); this lets visitors buy and sell Ondo's Solana stocks meanwhile.
// The server holds the Jupiter API key (JUPITER_API_KEY), asks for an order and relays the signed transaction to
// Jupiter's /execute. The visitor's own wallet signs; the page checks the transaction before it asks the wallet.
// Only Jupiter's own router (Metis) is used, so every transaction calls the same few programs and can be checked.
// No Elpida fee: a Jupiter referral fee needs a referral account set up first (left to Malik).
// xStocks (Malik, 18 December 2026: "Add them to Swap", then "Add all to swap"): every xStock in Jupiter's verified list,
// so a buyer can get AAPLx before buying an AAPLx-paired coin. Each is checked on chain against Backed's mint authority
// (the record's, or XSTOCKS_MINT_AUTHORITY) and its listed decimals; Backed's permanent delegate is allowed, a pause or a
// transfer hook is not.
import { ondoInTokenList, xStocksInTokenList, stockMintCheck, issuerOf, XSTOCKS_MINT_AUTHORITY } from '../../packages/solana/stock-quotes.mjs';

export const JUPITER_API = 'https://api.jup.ag';
export const SOL_MINT = 'So11111111111111111111111111111111111111112';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/, AMOUNT = /^[1-9][0-9]{0,19}$/, REQUEST_ID = /^[A-Za-z0-9_-]{8,128}$/, BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const LIST_MS = 6 * 3_600_000, SLIPPAGES = new Set([50, 100, 200]);

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

/**
 * SOL, USDC and the Ondo stocks in Jupiter's verified token list (Token-2022, mint ending "ondo", 9 decimals). `ondo`,
 * when given, is the set of mints read on chain as minted by Ondo: Jupiter also lists tokens that only look like Ondo's
 * (9 of them on 18 December 2026, such as BLKGRWon and SPYSHIELDon), which are left out.
 */
export function solanaSwapTokens(verified, ondo = null, xstocks = []) {
  const out = [
    { address: SOL_MINT, symbol: 'SOL', name: 'Solana', decimals: 9, kind: 'native' },
    { address: USDC_MINT, symbol: 'USDC', name: 'USD Coin', decimals: 6, kind: 'usdc' },
  ];
  const byId = new Map((Array.isArray(verified) ? verified : []).map(t => [t?.id, t]));
  const seen = new Set(out.map(t => t.address));
  for (const id of ondoInTokenList(verified)) {
    const t = byId.get(id);
    if (seen.has(id) || (ondo && !ondo.has(id)) || Number(t?.decimals) !== 9 || !/^[A-Za-z0-9.\-]{1,12}on$/.test(String(t?.symbol ?? ''))) continue;
    seen.add(id);
    const icon = /^https:\/\/[^\s"'<>]+$/.test(String(t.icon ?? '')) ? t.icon : null;
    out.push({ address: id, symbol: t.symbol, name: String(t.name ?? t.symbol).slice(0, 64), decimals: 9, kind: 'xstock', provider: 'Ondo', ...(icon ? { icon } : {}) });
  }
  // xStocks: only record entries that Jupiter also lists as verified, with the same decimals.
  for (const x of Array.isArray(xstocks) ? xstocks : []) {
    const t = byId.get(x?.mint);
    if (!t || seen.has(x.mint) || x.provider !== 'xStocks' || Number(t.decimals) !== Number(x.decimals) || !/^[A-Za-z0-9.\-]{1,12}x$/.test(String(x.symbol ?? ''))) continue;
    seen.add(x.mint);
    const icon = /^https:\/\/[^\s"'<>]+$/.test(String(t.icon ?? '')) ? t.icon : null;
    out.push({ address: x.mint, symbol: x.symbol, name: String(x.name ?? x.symbol).slice(0, 64), decimals: Number(x.decimals), kind: 'xstock', provider: 'xStocks', ...(icon ? { icon } : {}) });
  }
  return [out[0], out[1], ...out.slice(2).sort((a, b) => a.symbol.localeCompare(b.symbol))];
}

/**
 * `apiKey`: Jupiter's key (required to trade). `readMint(mint)`: the mint account ({ data, owner }) from Solana mainnet,
 * or null; a stock is refused while its issuer has paused it or switched on a transfer hook (stockMintCheck). `readMints(mints)`:
 * the same for many at once; only stocks whose mint their issuer minted are listed, and none are when the mints can't be read.
 * `stocks()`: the platform record's stockQuotes; its xStocks entries are offered, with every other verified xStock.
 */
export function createSolanaSwap({ fetchImpl = fetch, apiKey = null, readMint = async () => null, readMints = async () => null, stocks = () => [], now = () => Date.now() } = {}) {
  const issuers = new Map();
  const issuerFor = mint => issuers.get(mint) ?? issuerOf(null);
  let list = null, listAt = 0, listing = null;
  const call = async (path, init = {}) => {
    const r = await fetchImpl(`${JUPITER_API}${path}`, { ...init, redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { accept: 'application/json', 'x-api-key': apiKey, ...(init.body ? { 'content-type': 'application/json' } : {}) } });
    let json = null; try { json = await r.json(); } catch { json = null; }
    if (r.status === 429) throw fail('Solana swap is busy right now. Try again in a few seconds.', 503);
    return { ok: r.ok, status: r.status, json };
  };
  async function tokens() {
    if (!apiKey) return [];
    if (list && now() - listAt < LIST_MS) return list;
    listing ??= (async () => {
      try {
        const r = await call('/tokens/v2/tag?query=verified');
        if (r.ok && Array.isArray(r.json)) {
          const mints = ondoInTokenList(r.json);
          let wanted = []; try { wanted = (stocks() ?? []).filter(x => x?.provider === 'xStocks'); } catch { wanted = []; }
          // Every other verified xStock, with Backed's mint authority and the decimals Jupiter lists.
          const decimalsOf = new Map(r.json.map(t => [t?.id, Number(t?.decimals)]));
          for (const x of xStocksInTokenList(r.json)) if (!wanted.some(w => w.mint === x.mint) && Number.isInteger(decimalsOf.get(x.mint)))
            wanted.push({ ...x, provider: 'xStocks', mintAuthority: XSTOCKS_MINT_AUTHORITY, decimals: decimalsOf.get(x.mint) });
          let infos = null; try { infos = await readMints([...mints, ...wanted.map(x => x.mint)]); } catch { infos = null; }
          const ondo = new Set(), xs = [];
          const minted = (info, issuer) => info && !stockMintCheck(info.data, info.owner?.toBase58?.() ?? String(info.owner), undefined, issuer).problems.some(p => p.startsWith('not minted by') || p.includes('decimals'));
          if (Array.isArray(infos)) {
            mints.forEach((m, i) => { if (minted(infos[i], issuerOf(null))) ondo.add(m); });
            wanted.forEach((x, i) => { const issuer = issuerOf(x); if (minted(infos[mints.length + i], issuer)) { xs.push(x); issuers.set(x.mint, issuer); } });
          }
          list = solanaSwapTokens(r.json, ondo, xs); listAt = now();
        }
      } finally { listing = null; }
      return list;
    })();
    return (await listing) ?? list ?? [];
  }
  async function pair(inputMint, outputMint) {
    const all = await tokens();
    const a = all.find(t => t.address === inputMint), b = all.find(t => t.address === outputMint);
    if (!a || !b || a === b) throw fail('Choose two different assets offered on Solana.');
    for (const t of [a, b]) if (t.kind === 'xstock') {
      let check = null;
      try { const info = await readMint(t.address); check = info ? stockMintCheck(info.data, info.owner?.toBase58?.() ?? String(info.owner), undefined, issuerFor(t.address)) : null; } catch { check = null; }
      if (check?.problems?.length) throw fail(`${t.symbol} can't be traded right now: ${check.problems[0]}.`);
    }
    return [a, b];
  }
  return {
    get available() { return !!apiKey; },
    tokens,
    /** A quote, and with `taker` the unsigned transaction to sign. */
    async order({ inputMint, outputMint, amount, slippageBps = 100, taker = null }) {
      if (!apiKey) throw fail('Swap is not set up for Solana yet.', 503);
      inputMint = String(inputMint ?? ''); outputMint = String(outputMint ?? '');
      if (!AMOUNT.test(String(amount ?? ''))) throw fail('Enter an amount.');
      const slip = Number(slippageBps);
      if (!SLIPPAGES.has(slip)) throw fail('Choose a slippage of 0.5%, 1% or 2%.');
      if (taker != null && !BASE58.test(String(taker))) throw fail('Connect a Solana wallet.');
      await pair(inputMint, outputMint);
      const q = new URLSearchParams({ inputMint, outputMint, amount: String(amount), slippageBps: String(slip), excludeRouters: 'jupiterz,dflow,okx', maxSupportedTransactionVersion: '0' });
      if (taker) q.set('taker', String(taker));
      const r = await call(`/swap/v2/order?${q}`);
      const d = r.json;
      if (!r.ok || !d || String(d.inputMint) !== inputMint || String(d.outputMint) !== outputMint || !/^\d+$/.test(String(d.outAmount ?? ''))) {
        throw fail(/route/i.test(String(d?.error ?? d?.errorMessage ?? '')) ? 'No route for this swap right now. Try a smaller amount or another pair.' : 'Solana swap routing is unavailable right now. Try again shortly.', r.status === 400 ? 400 : 502);
      }
      if (String(d.inAmount) !== String(amount)) throw fail('The quote does not match your amount. Try again.', 502);
      const out = { inAmount: String(d.inAmount), outAmount: String(d.outAmount), otherAmountThreshold: String(d.otherAmountThreshold ?? ''), slippageBps: Number(d.slippageBps ?? slip),
        priceImpact: Number.isFinite(Number(d.priceImpact)) ? Number(d.priceImpact) : null, router: String(d.router ?? ''),
        route: [...new Set((Array.isArray(d.routePlan) ? d.routePlan : []).map(s => String(s?.swapInfo?.label ?? '')).filter(Boolean))].slice(0, 5) };
      if (!taker) return out;
      if (d.router !== 'metis') throw fail('Solana swap routing is unavailable right now. Try again shortly.', 502);
      if (!d.transaction) throw fail(Number(d.errorCode) === 1 ? 'Not enough balance for this swap.' : Number(d.errorCode) === 2 ? 'Not enough SOL to pay the network fee.' : 'Jupiter could not build this swap. Try again shortly.', 400);
      if (!BASE64.test(String(d.transaction)) || !REQUEST_ID.test(String(d.requestId ?? ''))) throw fail('Solana swap routing returned an unexpected answer. Nothing was sent.', 502);
      return { ...out, transaction: d.transaction, requestId: d.requestId, lastValidBlockHeight: String(d.lastValidBlockHeight ?? '') };
    },
    /** Relays a transaction the visitor's wallet signed to Jupiter, which lands it. */
    async execute({ signedTransaction, requestId }) {
      if (!apiKey) throw fail('Swap is not set up for Solana yet.', 503);
      const tx = String(signedTransaction ?? '');
      if (!BASE64.test(tx) || tx.length > 1800 || !REQUEST_ID.test(String(requestId ?? ''))) throw fail('That swap could not be sent. Get a new quote.');
      const r = await call('/swap/v2/execute', { method: 'POST', body: JSON.stringify({ signedTransaction: tx, requestId: String(requestId) }) });
      const d = r.json ?? {};
      const signature = SIGNATURE.test(String(d.signature ?? '')) ? d.signature : null;
      if (r.ok && d.status === 'Success' && signature) return { status: 'Success', signature, inAmount: String(d.inputAmountResult ?? d.totalInputAmount ?? ''), outAmount: String(d.totalOutputAmount ?? d.outputAmountResult ?? '') };
      const expired = [-1004, -1005].includes(Number(d.code));
      throw Object.assign(fail(expired ? 'The swap expired before it landed. Get a new quote and try again.' : 'The swap did not go through. Check your wallet, then get a new quote and try again.', r.status >= 500 ? 502 : 400), { signature });
    },
  };
}
