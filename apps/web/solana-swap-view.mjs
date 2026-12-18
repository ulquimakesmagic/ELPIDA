// Swap on Solana (Malik, 18 December 2026): SOL, USDC, Ondo's tokenized stocks and the xStocks Elpida pairs with, routed by Jupiter. The server asks
// Jupiter for an order with the visitor as taker (apps/api/solana-swap.mjs); this page checks the transaction
// (solana-swap-check.mjs), has the wallet sign it, and the server relays it to Jupiter, which lands it.
// Stocks follow the same region rule as everywhere else: buying is off where stock pairs are; selling stays open.
import { h, icon, callout, number, errorText, toast } from './ui.mjs';
import { stockPicker, loadStockCatalog } from './stock-picker.mjs';
import { stockRegionOff } from '/pairs.mjs';
import { swapTransactionProblems, fromUnits, toUnitsText, solanaPortion } from './solana-swap-check.mjs';

const SLIPPAGES = [50, 100, 200], PORTIONS = [25, 50, 100];
const TOKEN_PROGRAMS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
// The edge may return a 503 for a moment during a deployment: retry a read once, unless it is no longer wanted.
async function swapRead(url, current = () => true) {
  const r = await fetch(url, { headers: { accept: 'application/json' } });
  if (![502, 503, 504].includes(r.status) || !current()) return r;
  await new Promise(resolve => setTimeout(resolve, 850));
  return current() ? fetch(url, { headers: { accept: 'application/json' } }) : r;
}
export function renderSolanaSwap(ctx, root, net) {
  const body = h('div.swap-body', h('p.muted', 'Loading the assets on Solana…'));
  root.append(body);
  let tokens = [], from = null, to = null, amount = '', slippage = 100, quote = null, quoteFor = null, busy = false, timer = null, balances = {};
  const wallet = () => ctx.wallet;
  const unitsText = (t, v) => `${number(Number(fromUnits(v, t.decimals)), 6)} ${t.symbol}`;
  const balanceText = t => balances[t.address] == null ? '' : `Balance: ${unitsText(t, balances[t.address])}`;

  async function loadBalances() {
    const w = wallet(); if (!w?.publicKey || !w.connection) return;
    try {
      const [sol, ...lists] = await Promise.all([w.connection.getBalance(w.publicKey, 'confirmed'),
        ...TOKEN_PROGRAMS.map(p => w.connection.getParsedTokenAccountsByOwner(w.publicKey, { programId: new globalThis.solanaWeb3.PublicKey(p) }, 'confirmed'))]);
      const next = {};
      for (const t of tokens) next[t.address] = t.kind === 'native' ? BigInt(sol) : 0n;
      for (const list of lists) for (const { account } of list.value) {
        const info = account.data?.parsed?.info, mint = info?.mint;
        if (mint in next && mint !== tokens[0].address) next[mint] += BigInt(info.tokenAmount?.amount ?? '0');
      }
      balances = next;
    } catch { /* balances stay blank */ }
    update();
  }
  // Buying a stock is off in blocked regions; selling one stays open (as on the token page).
  const blocked = () => to?.kind === 'xstock' ? stockRegionOff() : null;
  const asset = t => ({ ...t, id: t.address, ...(t.kind === 'xstock' ? { stock: { provider: t.provider === 'xStocks' ? 'xstocks' : 'Ondo' } } : {}) });
  const picker = (sel, onPick, label) => stockPicker({ assets: tokens.map(asset), selectedId: sel?.address, label, noun: 'asset', emptyText: 'No asset matches.', onSelect: a => onPick(tokens.find(t => t.address === a.address)) });

  function selectAsset(t, side) {
    if (busy || !t) return;
    const oldFrom = from;
    if (side === 'pay') { if (t.address === to.address) to = from; from = t; }
    else { if (t.address === from.address) from = to; to = t; }
    if (from.address !== oldFrom.address) amount = '';
    discardQuote(); draw(); requestQuote();
  }
  function discardQuote() { clearTimeout(timer); quote = null; quoteFor = null; }
  const orderUrl = (want, taker) => `/api/public/solana-swap/order?inputMint=${want.inputMint}&outputMint=${want.outputMint}&amount=${want.units}&slippageBps=${want.slippageBps}${taker ? `&taker=${taker}` : ''}`;
  function requestQuote() {
    discardQuote();
    const units = from ? toUnitsText(amount, from.decimals) : null;
    if (!units || !to || blocked()) { update(); return; }
    const want = { inputMint: from.address, outputMint: to.address, units, slippageBps: slippage }; quoteFor = want; update();
    timer = setTimeout(async () => {
      try {
        const r = await swapRead(orderUrl(want), () => quoteFor === want && root.isConnected);
        const d = await r.json(); if (quoteFor !== want) return;
        quote = r.ok && /^\d+$/.test(String(d.outAmount)) && BigInt(d.outAmount) > 0n && String(d.inAmount) === String(units) ? { ...d, want } : { error: d.error ?? 'No route right now.' };
      } catch { if (quoteFor === want) quote = { error: 'Solana swap routing is unavailable right now.' }; }
      update();
    }, 600);
  }

  async function execute(button, error) {
    if (busy || !quote?.outAmount) return;
    const w = wallet(), current = quote, input = from, output = to, shown = amount;
    const ensureCurrent = () => { if (!root.isConnected || wallet() !== w || quote !== current) throw new Error('Your swap changed. Review the new quote and try again.'); };
    busy = true; button.disabled = true; error.textContent = '';
    try {
      w.checkWallet();
      button.textContent = 'Preparing the swap…';
      const r = await fetch(orderUrl(current.want, w.address), { headers: { accept: 'application/json' } });
      const order = await r.json();
      if (!r.ok || !order.transaction) throw new Error(order.error ?? 'Jupiter could not build this swap. Try again shortly.');
      ensureCurrent();
      // The new order must not give less than the quote the visitor saw, beyond the slippage they chose.
      const floor = BigInt(current.outAmount) * BigInt(10_000 - current.want.slippageBps) / 10_000n;
      if (String(order.inAmount) !== String(current.want.units) || BigInt(order.outAmount) < floor) throw new Error('The price moved. Review the new quote and try again.');
      button.textContent = 'Confirm the swap in your wallet…';
      const signedTransaction = await w.signVersioned(order.transaction, bytes => swapTransactionProblems(globalThis.solanaWeb3, bytes, w.address));
      button.textContent = 'Sending the swap…';
      const done = await ctx.api('solana-swap/execute', { signedTransaction, requestId: order.requestId });
      const got = /^\d+$/.test(String(done.outAmount)) ? ` for ${unitsText(output, BigInt(done.outAmount))}` : ` for ${output.symbol}`;
      toast(`Swapped ${shown} ${input.symbol}${got}.`, { kind: 'success', link: { href: w.txUrl(done.signature), label: 'View transaction' } });
      amount = ''; discardQuote(); await loadBalances();
    } catch (e) { error.textContent = errorText(e); }
    finally { busy = false; button.textContent = ''; draw(); }
  }

  let els = null;
  const outText = () => quote?.outAmount ? number(Number(fromUnits(quote.outAmount, to.decimals)), 6) : quoteFor && !quote && amount ? '…' : '0.00';
  function update() {
    if (!els) return;
    const connected = !!wallet()?.address, reason = blocked();
    els.out.textContent = outText();
    els.error.textContent = quote?.error ?? '';
    els.impact.hidden = quote?.priceImpact == null; els.impactValue.textContent = quote?.priceImpact != null ? `${number(Math.abs(quote.priceImpact), 2)}%` : '';
    els.route.hidden = !quote?.route?.length; els.routeValue.textContent = quote?.route?.join(', ') ?? '';
    els.button.disabled = !connected || !quote?.outAmount || !!reason || busy;
    els.hint.textContent = balanceText(from);
    for (const b of els.portions.children) b.disabled = balances[from.address] == null;
  }
  function draw() {
    if (!tokens.length) return;
    const connected = !!wallet()?.address;
    const input = h('input.input.swap-amount', { inputmode: 'decimal', placeholder: '0.00', value: amount, 'aria-label': `Amount of ${from.symbol} to swap`, on: { input: e => { amount = e.target.value.replace(',', '.'); requestQuote(); } } });
    const flip = h('button.btn.btn-ghost.btn-sm.swap-flip', { type: 'button', 'aria-label': 'Swap direction', on: { click: () => { [from, to] = [to, from]; amount = ''; discardQuote(); draw(); } } }, icon('arrow-down-up', 'icon-sm'));
    const setPortion = pct => {
      const bal = balances[from.address]; if (bal == null) return;
      const units = solanaPortion(bal, pct, from.kind === 'native');
      amount = units > 0n ? fromUnits(units, from.decimals) : ''; input.value = amount; requestQuote();
    };
    const portions = h('div.swap-portions', PORTIONS.map(p => h('button.btn.btn-ghost.btn-sm', { type: 'button', disabled: balances[from.address] == null, on: { click: () => setPortion(p) } }, p === 100 ? 'Max' : `${p}%`)));
    const error = h('p.error-text', { role: 'alert' }, quote?.error ?? '');
    const reason = blocked();
    const button = h('button.btn.btn-block.btn-lg.btn-buy', { type: 'button', disabled: true }, !connected ? 'Connect a wallet' : `Swap ${from.symbol} for ${to.symbol}`);
    button.addEventListener('click', () => execute(button, error));
    const impactValue = h('strong'), impact = h('div.trade-meta', { hidden: true }, h('span', 'Price impact'), impactValue);
    const routeValue = h('strong'), route = h('div.trade-meta', { hidden: true }, h('span', 'Route'), routeValue);
    const hint = h('span.hint', balanceText(from)), outEl = h('strong', outText());
    els = { out: outEl, error, button, impact, impactValue, route, routeValue, hint, portions };
    const stock = [from, to].some(t => t.kind === 'xstock' && t.provider !== 'xStocks'), xstock = [from, to].find(t => t.kind === 'xstock' && t.provider === 'xStocks');
    body.replaceChildren(h('div.swap-card.tk-card',
      h('div.pay-box', h('div.swap-card-top', h('label', 'You pay'), hint), h('div.pay-input', input), portions, picker(from, t => selectAsset(t, 'pay'), 'Pay with')),
      h('div.swap-direction', flip),
      h('div.receive', h('div.swap-card-top', h('span', 'You receive'), h('span.hint', 'Estimated')), h('div.swap-receive-row', outEl), picker(to, t => selectAsset(t, 'receive'), 'Receive')),
      h('div.trade-meta', h('span', 'Slippage'), h('div.segmented', SLIPPAGES.map(b => h('button', { type: 'button', 'aria-pressed': String(b === slippage), on: { click: () => { slippage = b; draw(); requestQuote(); } } }, `${b / 100}%`)))),
      impact, route,
      reason ? callout('warn', 'lock', reason) : null,
      !connected ? h('div', ctx.walletButtons(net, { onDone: () => { loadBalances(); draw(); }, onError: e => { error.textContent = errorText(e); } })) : null,
      error, button,
      h('p.small.muted', `Routed by Jupiter across Solana's DEX pools. You sign in your own wallet; Elpida never holds your funds.${stock ? ' Ondo stocks are issued by Ondo Global Markets and are not available to US persons or in some other places. Amounts are token amounts, which can differ from the shares your wallet shows after a corporate action.' : ''}${xstock ? ` ${xstock.symbol} is issued by Backed (xStocks). Backed can move ${xstock.symbol} out of any account. Stock pairs are not available to US persons.` : ''}`)));
    update();
  }

  swapRead('/api/public/solana-swap/tokens', () => root.isConnected).then(r => { if (!r.ok) throw Error('unavailable'); return r.json(); }).then(d => {
    if (!d.available || !Array.isArray(d.tokens) || d.tokens.length < 3) { body.replaceChildren(callout('', 'info', 'Swap is not available on Solana yet.')); return; }
    tokens = d.tokens; from = tokens[0]; to = tokens.find(t => t.kind === 'xstock') ?? tokens[1];
    draw(); loadBalances(); loadStockCatalog().then(() => draw());
  }).catch(() => body.replaceChildren(callout('error', 'triangle-alert', 'Swap is unavailable right now. Refresh shortly.')));
}
