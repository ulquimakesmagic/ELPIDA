// Buy and sell any token from chat, not only Elpida launches (Malik, 21 Dec 2026: "buy any token too, and also on
// tokens that are not elpida's own there's an extra 1percent trade fee"). Paste a contract address anywhere in the bot
// and it shows a token card (name, network, market cap, liquidity, your balance) with quick buy and sell buttons.
// - Which network: 0x… is EVM, base58 is Solana. For EVM, DexScreener's pairs say where it trades, and a contract check
//   on each network covers what DexScreener does not list; the bot asks only when the token is on several.
// - Elpida's own tokens keep their own trading (the launchpad router on EVM, its fees unchanged).
// - Every other token trades through the aggregators the site's Swap already uses: KyberSwap on EVM (apps/api/swap.mjs,
//   router address checked) and Jupiter's Metis router on Solana (the site's transaction check, apps/web/solana-swap-check.mjs).
// - Fee on those: 1% (OUTSIDE_FEE_BPS) to the same treasury the launchpad pays: net.v2.shared.treasury on EVM, taken by
//   Kyber in the native coin; the LaunchLab launch-fee treasury on Solana, sent in SOL after the swap lands. With no
//   treasury configured the bot refuses the trade rather than trade without the fee.
import { Contract, getAddress, isAddress } from 'ethers';
import * as web3 from '@solana/web3.js';
import { createSwap, NATIVE, KYBER_CHAINS, KYBER_ROUTER } from '../../api/swap.mjs';
import { swapTransactionProblems } from '../../web/solana-swap-check.mjs';
import { SolanaMover } from './transfers.mjs';

export const OUTSIDE_FEE_BPS = 100;
/** The bot's fee on Elpida's own tokens (Malik, 21 Dec 2026: "elpida tokens in bot only trade with a 0.45% fee while external
 * tokens retain their 1% fee"). It comes on top of the token's own trading fee, which the launchpad contract charges. */
export const ELPIDA_BOT_FEE_BPS = 45;
export const SOL_MINT = 'So11111111111111111111111111111111111111112';
export const JUPITER_API = 'https://api.jup.ag';
const DEX_API = 'https://api.dexscreener.com/latest/dex/tokens/';
/** DexScreener's chain ids for Elpida's networks. */
export const DEX_CHAINS = Object.freeze({ 'base-mainnet': 'base', 'bnb-mainnet': 'bsc', 'ethereum-mainnet': 'ethereum', 'arbitrum-mainnet': 'arbitrum', 'hyperevm-mainnet': 'hyperevm', 'robinhood-mainnet': 'robinhood', solana: 'solana' });
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const ERC20 = ['function balanceOf(address) view returns(uint256)', 'function decimals() view returns(uint8)', 'function symbol() view returns(string)', 'function name() view returns(string)',
  'function allowance(address,address) view returns(uint256)', 'function approve(address,uint256) returns(bool)'];

/** 'evm' for 0x and 40 hex characters, 'solana' for a valid base58 public key, otherwise null. */
export function addressKind(text) {
  const t = String(text ?? '').trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(t)) return 'evm';
  if (BASE58.test(t)) { try { new web3.PublicKey(t); return 'solana'; } catch { return null; } }
  return null;
}
const clean = (s, n = 24) => String(s ?? '').replace(/[^\p{L}\p{N} .$_()-]/gu, '').trim().slice(0, n);

/** DexScreener's view of a token: [{ chain (Elpida key), symbol, name, priceUsd, mcap, liquidityUsd, url }], best pair per chain. */
export async function dexLookup(address, { fetchImpl = fetch } = {}) {
  let json = null;
  try { const r = await fetchImpl(`${DEX_API}${address}`, { redirect: 'error', signal: AbortSignal.timeout(8_000), headers: { accept: 'application/json' } }); json = r.ok ? await r.json() : null; } catch { json = null; }
  const byChain = new Map(), keyOf = Object.fromEntries(Object.entries(DEX_CHAINS).map(([k, v]) => [v, k])), a = String(address).toLowerCase();
  for (const p of Array.isArray(json?.pairs) ? json.pairs : []) {
    const chain = keyOf[p?.chainId]; if (!chain || String(p.baseToken?.address ?? '').toLowerCase() !== a) continue;
    const row = { chain, symbol: clean(p.baseToken.symbol, 12), name: clean(p.baseToken.name), priceUsd: Number(p.priceUsd) || null, mcap: Number(p.marketCap ?? p.fdv) || null,
      liquidityUsd: Number(p.liquidity?.usd) || 0, url: /^https:\/\/dexscreener\.com\/[a-z0-9]+\/[A-Za-z0-9]+$/.test(String(p.url ?? '')) ? p.url : null };
    const prev = byChain.get(chain);
    if (!prev || row.liquidityUsd > prev.liquidityUsd) byChain.set(chain, { ...row, liquidityUsd: (prev?.liquidityUsd ?? 0) + row.liquidityUsd, mcap: row.mcap ?? prev?.mcap ?? null });
    else prev.liquidityUsd += row.liquidityUsd;
  }
  return [...byChain.values()];
}

/** An ERC-20's symbol, name and decimals on `provider`, or null when nothing token-like is there. */
export async function evmToken(provider, address) {
  const c = new Contract(getAddress(address), ERC20, provider);
  const decimals = await c.decimals().then(Number).catch(() => null);
  if (!Number.isInteger(decimals) || decimals > 36) return null;
  const [symbol, name] = await Promise.all([c.symbol().catch(() => '?'), c.name().catch(() => '')]);
  return { address: getAddress(address), symbol: clean(symbol, 12) || '?', name: clean(name), decimals };
}

/** Buys or sells an ERC-20 against the native coin through KyberSwap, Elpida's fee charged in the native coin. */
export function kyberFor(net, { fetchImpl = fetch, fee }) {
  if (!KYBER_CHAINS[net?.key]) throw new Error(`Trading outside tokens is not available on ${net?.name ?? 'this network'} yet.`);
  return (token) => createSwap({ fetchImpl, tokensFor: () => [{ address: NATIVE, kind: 'native' }, { address: token, kind: 'token' }], feeFor: () => fee });
}
export const defaultAnyTools = {
  lookup: dexLookup,
  evmToken,
  async evmQuote({ net, token, side, amountIn, fee, fetchImpl }) {
    const swap = kyberFor(net, { fetchImpl, fee })(token);
    const q = await swap.quote({ network: net.key, tokenIn: side === 'buy' ? NATIVE : token, tokenOut: side === 'buy' ? token : NATIVE, amountIn: String(amountIn) });
    return { out: BigInt(q.amountOut), routeSummary: q.routeSummary };
  },
  async evmTrade({ net, signer, token, side, amountIn, slippageBps, fee, fetchImpl, progress = () => {} }) {
    const swap = kyberFor(net, { fetchImpl, fee })(token);
    const q = await swap.quote({ network: net.key, tokenIn: side === 'buy' ? NATIVE : token, tokenOut: side === 'buy' ? token : NATIVE, amountIn: String(amountIn) });
    if (side === 'sell') {
      const erc = new Contract(token, ERC20, signer);
      if (await erc.balanceOf(signer.address) < amountIn) throw new Error('This wallet holds less than that. Nothing was sent.');
      if (await erc.allowance(signer.address, KYBER_ROUTER) < amountIn) { progress('Approving exactly this amount for the swap router…'); await (await erc.approve(KYBER_ROUTER, amountIn)).wait(); }
    }
    const b = await swap.build({ network: net.key, routeSummary: q.routeSummary, sender: signer.address, slippageBps: Math.min(500, Math.max(10, slippageBps)) });
    if (String(b.to).toLowerCase() !== KYBER_ROUTER.toLowerCase()) throw new Error('Unexpected swap router; nothing was sent.');
    const tx = await signer.sendTransaction({ to: b.to, data: b.data, value: BigInt(b.value) }), r = await tx.wait();
    if (!r || r.status !== 1) throw Object.assign(new Error('The trade failed on chain.'), { hash: tx.hash });
    return { hash: tx.hash, out: BigInt(b.amountOut) };
  },
  /** Elpida's fee on a Solana trade, in SOL, to the treasury. */
  solTransfer: ({ connection, keypair, to, lamports }) => new SolanaMover(connection).send(keypair, to, lamports),
  /** A Jupiter order (quote, and with `taker` the transaction to sign). */
  async solOrder({ apiKey, inputMint, outputMint, amount, slippageBps, taker, fetchImpl = fetch }) {
    if (!apiKey) throw new Error('Trading on Solana is not set up on this server yet (it needs JUPITER_API_KEY).');
    const q = new URLSearchParams({ inputMint, outputMint, amount: String(amount), slippageBps: String(slippageBps), excludeRouters: 'jupiterz,dflow,okx', maxSupportedTransactionVersion: '0', ...(taker ? { taker } : {}) });
    const r = await fetchImpl(`${JUPITER_API}/swap/v2/order?${q}`, { redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json', 'x-api-key': apiKey } });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d || String(d.inputMint) !== inputMint || String(d.outputMint) !== outputMint || !/^\d+$/.test(String(d.outAmount ?? ''))) throw new Error(/route/i.test(String(d?.error ?? '')) ? 'No route for this trade right now. Try a smaller amount.' : 'Solana trading is unavailable right now. Try again shortly.');
    if (taker && (d.router !== 'metis' || !d.transaction || !/^[A-Za-z0-9_-]{8,128}$/.test(String(d.requestId ?? '')))) throw new Error(Number(d.errorCode) === 1 ? 'Not enough balance for this trade.' : Number(d.errorCode) === 2 ? 'Not enough SOL for the network fee.' : 'Jupiter could not build this trade. Try again shortly.');
    return { out: BigInt(d.outAmount), transaction: d.transaction ?? null, requestId: d.requestId ?? null };
  },
  /** Checks Jupiter's transaction (paid and signed only by `keypair`, Jupiter's programs only), signs it and lands it. */
  async solExecute({ apiKey, keypair, order, fetchImpl = fetch }) {
    const bytes = Buffer.from(order.transaction, 'base64'), problems = swapTransactionProblems(web3, bytes, keypair.publicKey.toBase58());
    if (problems.length) throw new Error(`The trade was refused: ${problems[0]}. Nothing was sent.`);
    const tx = web3.VersionedTransaction.deserialize(bytes); tx.sign([keypair]);
    const r = await fetchImpl(`${JUPITER_API}/swap/v2/execute`, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60_000), headers: { 'content-type': 'application/json', 'x-api-key': apiKey }, body: JSON.stringify({ signedTransaction: Buffer.from(tx.serialize()).toString('base64'), requestId: order.requestId }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || d.status !== 'Success' || !/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(String(d.signature ?? ''))) throw new Error('The trade did not go through. Nothing was taken except possibly the network fee.');
    return { signature: d.signature, out: BigInt(d.totalOutputAmount ?? d.outputAmountResult ?? 0) };
  },
};
