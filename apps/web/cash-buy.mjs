// "Cash (USDC)" in a token's buy box (Ulquiorra, 29 December 2026: "it'll work if there was a way to make it that when
// the wallet is connected, it is connected to every chain", then "hope it wouldn't be overcomplicated for users").
// The visitor picks Cash, types dollars, presses Buy and approves once in their Solana wallet. Relay buys the token on
// its own network and it arrives in the visitor's EVM wallet there (solana-cash.mjs, checkCashBuy). Base first.
import { JsonRpcProvider } from '/vendor/ethers.js';
import { tr } from './i18n.mjs';
import { short } from './ui.mjs';
import { isV2Token, v4RouterFor } from './v4-launchpad.mjs';
import { cashPanelApplies, relayChains, solanaUsdcBalance, sendCashDeposit, trackRelay } from './solana-cash-view.mjs';
import { CASH_BUY_CHAINS, CASH_GAS_WEI, CASH_GAS_LOW_WEI, CASH_GAS_MIN_USDC, SOLANA_RELAY_ID, cashFee, cashNetworks, cashQuote, checkCashBuy,
  quotedInstructions, relayAddresses, relayChain, solanaProblems, usdcText } from './solana-cash.mjs';

const doFetch = (...a) => fetch(...a);
/** Share of the dollars that reaches the token's network after Elpida's 1% and Relay's costs, for the estimate only. */
const ESTIMATE_BPS = 9750n;
const USDC = /^\d{1,9}(\.\d{1,6})?$/;
/** Typed dollars as USDC units, or null. */
export function parseUsdc(text) {
  const t = String(text ?? '').trim();
  if (!USDC.test(t)) return null;
  const [w, f = ''] = t.split('.'), v = BigInt(w) * 1_000_000n + BigInt(f.padEnd(6, '0'));
  return v > 0n ? v : null;
}
/** The coin (18 decimals) that `units` of USDC is worth at `usd` dollars a coin, after the estimated costs. */
export function estimateCoin(units, usd) {
  if (!(Number(usd) > 0)) throw new Error(tr('The price is unavailable right now. Try again shortly.'));
  return units * 10n ** 18n * ESTIMATE_BPS / (10_000n * BigInt(Math.round(Number(usd) * 1e6)));
}
/** `out` less the slippage percentage chosen. */
export const afterSlippage = (out, percent) => out * BigInt(10_000 - Math.round(Number(percent) * 100)) / 10_000n;

/** Whether "Cash (USDC)" is offered for this token: a coin-paired V2 token on a network cash buys cover. */
export function cashBuyApplies(ctx, token) {
  return cashPanelApplies(ctx) && CASH_BUY_CHAINS.includes(Number(ctx.wallet.net.chainId)) && token.pair === 'native' && isV2Token(token) && !token.solanaV2 && !token.launchlab;
}

let reader = null;
const providerOf = w => w.provider ?? (reader?.key === w.net.key ? reader : (reader = Object.assign(new JsonRpcProvider(w.net.rpcUrl, w.net.chainId, { staticNetwork: true }), { key: w.net.key })));

/** What the pool gives for `coin` now. A buy the pool cannot take whole is refused: Relay would not return the rest. */
async function poolQuote(w, token, coin) {
  const provider = providerOf(w), { router, d } = v4RouterFor(w, token, provider);
  const [paid, out] = await router.quote.staticCall(token.address, true, coin);
  if (paid !== coin || out <= 0n) throw new Error(tr('This is more than the token can take right now. Try a smaller amount.'));
  return { out, router: d.router };
}

/** A wallet with no coin on the network could not sell later, so a little comes along with a buy of $5 or more. */
const gasFor = async (w, evm, units) => evm && units >= CASH_GAS_MIN_USDC && await providerOf(w).getBalance(evm) < CASH_GAS_LOW_WEI ? CASH_GAS_WEI : 0n;
const tooSmall = () => new Error(tr('This amount is too small. Try a larger one.'));

/** The estimate shown while typing, from the pool and the site's coin price; Relay is asked only when Buy is pressed. */
export async function cashBuyEstimate(ctx, token, units, usd) {
  const gas = await gasFor(ctx.wallet, ctx.evmAccount, units), coin = estimateCoin(units, usd) - gas;
  if (coin <= 0n) throw tooSmall();
  return { tokens: (await poolQuote(ctx.wallet, token, coin)).out, gas };
}
/**
 * The minimum the router must deliver: never below `floor`, the minimum the visitor was shown. Null when the pool gives
 * less than that now, so they see the new amount before anything is signed.
 */
export function minimumFor(out, slippage, floor) {
  if (out < floor) return null;
  const least = afterSlippage(out, slippage);
  return least > floor ? least : floor;
}

/** The visitor's cash: USDC and SOL (for Solana's network fee) in the linked Solana wallet. */
export async function cashBalance(ctx) {
  const sol = ctx.solWallet;
  if (!sol?.address) return null;
  const [usdc, lamports] = await Promise.all([solanaUsdcBalance(sol), sol.connection.getBalance(sol.publicKey, 'confirmed')]);
  return { usdc, lamports: BigInt(lamports) };
}

/**
 * A checked Relay quote that spends at most `units` of USDC on the token and gives at least `floor` tokens (the minimum
 * the visitor was shown). The first quote starts from the estimate; if it costs more than was typed, one smaller one is taken.
 */
export async function quoteCashBuy(ctx, token, { units, usd, slippage, floor, evm, fetchFn = doFetch }) {
  const w = ctx.wallet, net = w.net, solana = ctx.solWallet.address, fee = cashFee(ctx.config);
  const chains = await relayChains(fetchFn);
  if (!cashNetworks(chains, [net]).length) throw new Error(tr('Relay does not reach this network from Solana right now.'));
  const programs = relayAddresses(relayChain(chains, SOLANA_RELAY_ID), { svm: true });
  if (!programs.size) throw new Error(tr('Relay does not list its Solana programs right now. Try again later.'));
  const gas = await gasFor(w, evm, units);
  let coin = estimateCoin(units, usd) - gas;
  for (let attempt = 0; ; attempt++) {
    if (coin <= 0n) throw tooSmall();
    const { out, router } = await poolQuote(w, token, coin), minOut = minimumFor(out, slippage, floor);
    const deadline = Math.floor(Date.now() / 1000) + 600;
    const call = { solana, evm, chainId: net.chainId, router, token: token.address, coin, minOut: minOut ?? afterSlippage(out, slippage), deadline, gas };
    const body = await cashQuote({ api: ctx.api, fetchFn, fee }, { kind: 'buy', ...call });
    const cost = BigInt(body?.details?.currencyIn?.amount ?? 0);
    if (attempt === 0 && cost > units) { coin = (coin + gas) * units * 998n / (cost * 1000n) - gas; continue; }
    if (minOut === null) throw Object.assign(new Error(tr('The price moved. Check the new amount and press Buy again.')), { moved: true, tokens: out });
    const q = checkCashBuy(body, { ...call, maxUsdc: units });
    const problems = solanaProblems(quotedInstructions(q.instructions), { solana, programs, maxUsdc: q.usdcIn });
    if (problems.length) throw new Error(`${tr('Relay\'s transaction was refused before signing:')} ${problems.join('; ')}.`);
    return { ...q, programs, tokens: out, minOut, gas };
  }
}

/** The whole purchase: quote, one signature in the Solana wallet, then wait for the tokens. Runs inside ctx.run. */
export async function buyWithCash(ctx, token, { units, usd, slippage, floor, fetchFn = doFetch }, report = () => {}) {
  const sol = ctx.solWallet;
  report(tr('Getting the best price…'));
  const [evm, balance] = await Promise.all([ctx.confirmEvmAccount(), cashBalance(ctx)]);
  if (!balance) throw new Error(tr('Connect your Solana wallet to use its USDC.'));
  if (balance.usdc < units) throw new Error(`Your cash is ${usdcText(balance.usdc)} USDC. Enter a smaller amount.`);
  if (balance.lamports < 20_000n) throw new Error(tr('Add a little SOL to your Solana wallet (about 0.001) for its network fee.'));
  const q = await quoteCashBuy(ctx, token, { units, usd, slippage, floor, evm, fetchFn });
  report(tr('Confirm in your Solana wallet…'));
  await sendCashDeposit(sol, q);
  report(tr('Paid. Your tokens are on their way…'));
  const phase = await trackRelay(fetchFn, q.requestId, { limitMs: 60_000 });
  if (phase === 'refunded') throw new Error(tr('The buy did not go through, so your USDC is being returned to your Solana wallet.'));
  if (phase === 'failed') throw new Error(tr('Relay reported a problem with this buy. Check both wallets before trying again.'));
  ctx.api('index-now', { network: ctx.wallet.net.key }).catch(() => {});
  return { message: phase === 'delivered' ? `You bought $${token.symbol} with ${usdcText(q.usdcIn)} USDC. It is in your wallet ${short(evm)} on ${ctx.wallet.net.name}.`
    : `Paid ${usdcText(q.usdcIn)} USDC. $${token.symbol} is still on its way to ${short(evm)}; do not buy again to replace it.` };
}
