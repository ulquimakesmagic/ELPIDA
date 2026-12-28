// Swap (Malik, 20 November 2026): the network's native coin, USDC and tokenized stocks, both ways, on mainnet.
// Stock pairs come from the selected chain's verified list (config/stocks/<network>.json). The server asks KyberSwap
// for a route and the calldata (apps/api/swap.mjs); this page approves the exact input when needed and sends the swap
// from the visitor's own wallet, only ever to Kyber's router. Stocks follow the same region rule as stock pairs.
import { sellPresets } from './sell-presets.mjs';
import { Contract, parseUnits, formatUnits } from '/vendor/ethers.js';
import { h, icon, callout, number, errorText, toast } from './ui.mjs';
import { tr } from './i18n.mjs';
import { chainLabel } from './chain-ui.mjs';
import { renderHypeBridge } from './hype-bridge.mjs';
import { stockPicker, stockDirectory, loadStockCatalog } from './stock-picker.mjs';
import { stockRegionOff } from '/pairs.mjs';
import { renderSolanaSwap } from './solana-swap-view.mjs';

export const KYBER_ROUTER = '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5';
const NATIVE = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE';
const ERC20 = ['function balanceOf(address) view returns(uint256)', 'function allowance(address,address) view returns(uint256)', 'function approve(address,uint256) returns(bool)'];
const SLIPPAGES = [50, 100, 200];
// Kept back from a 100% native-coin swap so the wallet can still pay gas.
const GAS_RESERVE = { 'base-mainnet': 200_000_000_000_000n, 'bnb-mainnet': 1_000_000_000_000_000n, 'ethereum-mainnet': 3_000_000_000_000_000n };

// The edge may briefly return a 503 during a deployment. Only retry reads,
// and drop a superseded quote before contacting the router again.
export async function swapRead(url, current = () => true, request = fetch) {
  const result = await request(url);
  if (![502, 503, 504].includes(result.status) || !current()) return result;
  await new Promise(resolve => setTimeout(resolve, 850));
  return current() ? request(url) : result;
}

/** A share (percent) of a balance in base units; native coin keeps a gas reserve at 100%. */
export function portionOf(balance, pct, { native = false, reserve = 0n } = {}) {
  const b = BigInt(balance ?? 0); if (b <= 0n) return 0n;
  const part = b * BigInt(pct) / 100n;
  if (!native) return part;
  const cap = b > reserve ? b - reserve : 0n;
  return part > cap ? cap : part;
}
const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

/** Human amount → base units, or null when it is not a positive number with at most `decimals` places. */
export function toUnits(text, decimals) {
  const s = String(text ?? '').trim();
  if (!/^\d*\.?\d+$/.test(s) && !/^\d+\.$/.test(s)) return null;
  try { const v = parseUnits(s.replace(/\.$/, ''), decimals); return v > 0n ? v : null; } catch { return null; }
}

export function renderSwap(ctx, { bridge = false } = {}) {
  const root = h('section.swap-page', { 'aria-label': 'Swap' });
  const net = ctx.wallet?.net, key = net?.key;
  const hyper = ctx.networkByKey?.('hyperevm-mainnet'), elysium = ctx.networkByKey?.('elysium-mainnet');
  const bridgeAvailable = !!(hyper?.mainnet && elysium?.mainnet);
  const head = h('div.page-head', h('div', h('h1', bridge ? 'Bridge HYPE' : 'Swap'),
    h('p.muted', bridge ? 'Move HYPE from HyperEVM to Elysium.' : 'Convert between assets available on the selected network.')),
    !bridge && ctx.mode !== 'local' && net?.mainnet ? chainLabel(key, net.name) : null);
  root.append(head);
  if (bridgeAvailable) root.append(h('nav.swap-mode', { 'aria-label': 'Swap or bridge' },
    h('a.btn.btn-secondary', { href: '#/swap', 'aria-current': bridge ? null : 'page' }, 'Swap'),
    h('a.btn.btn-secondary', { href: '#/swap?tab=bridge', 'aria-current': bridge ? 'page' : null }, 'Bridge HYPE')));
  if (bridge) {
    root.append(bridgeAvailable ? renderHypeBridge(ctx, hyper, elysium) : callout('', 'info', 'The Elysium HYPE bridge is unavailable here.'));
    return { root };
  }
  if (ctx.mode !== 'local' && net?.mainnet && net.kind === 'solana') { renderSolanaSwap(ctx, root, net); return { root }; }
  if (ctx.mode === 'local' || !net?.mainnet || net.kind === 'solana') {
    root.append(callout('', 'info', 'Swap works on mainnet networks. Choose one with the network menu.'));
    return { root };
  }
  const body = h('div.swap-body', h('p.muted', 'Loading the assets on this network…'));
  root.append(body);
  let directory = null, tokens = [], feeBps = 0, from = null, to = null, amount = '', slippage = 100, quote = null, quoteFor = null, busy = false, timer = null, balances = {};

  const balanceText = t => balances[t.address] == null ? '' : `Balance: ${number(Number(formatUnits(balances[t.address], t.decimals)), 6)} ${t.symbol}`;
  // The two assets on screen first, then the native coin, USDC and launch stocks a few at a time: reading all 476 BNB Chain
  // assets at once through the wallet's RPC took long enough that the page looked empty (Malik, 21 Nov). A swap-only
  // asset's balance is read when it is picked.
  async function balanceOf(t) {
    const me = ctx.wallet?.address; if (!me || !ctx.wallet.provider || !t) return;
    try { balances[t.address] = same(t.address, NATIVE) ? await ctx.wallet.provider.getBalance(me) : await new Contract(t.address, ERC20, ctx.wallet.provider).balanceOf(me); } catch { /* shown blank */ }
  }
  let balanceRun = 0;
  async function loadBalances() {
    if (!ctx.wallet?.address) return;
    const run = ++balanceRun;
    await Promise.all([from, to].map(balanceOf)); update();
    const rest = tokens.slice(0, 40).filter(t => balances[t.address] == null);
    for (let i = 0; i < rest.length && run === balanceRun; i += 4) await Promise.all(rest.slice(i, i + 4).map(balanceOf));
    if (run === balanceRun) update();
  }
  const pickBalance = t => { if (t && balances[t.address] == null) balanceOf(t).then(update); };
  const blocked = () => (from?.kind === 'xstock' || to?.kind === 'xstock') ? stockRegionOff() : null;
  const picker = (sel, onPick, label) => stockPicker({ assets: tokens.map(t => ({ ...t, id: t.address })), selectedId: sel?.address, label, noun: 'asset', emptyText: 'No asset matches.', onSelect: a => onPick(tokens.find(t => same(t.address, a.address))) });

  function selectAsset(t, side) {
    if (busy || !t) return;
    const oldFrom = from;
    if (side === 'pay') {
      if (same(t.address, to.address)) to = from;
      from = t;
    } else {
      if (same(t.address, from.address)) from = to;
      to = t;
    }
    if (!same(from.address, oldFrom.address)) amount = '';
    discardQuote();
    draw();
    requestQuote();
    pickBalance(t);
    body.querySelector('.swap-amount')?.focus();
  }

  function discardQuote() {
    clearTimeout(timer);
    quote = null;
    quoteFor = null;
  }

  function requestQuote() {
    discardQuote();
    const units = from ? toUnits(amount, from.decimals) : null;
    if (!units || !to || blocked()) { update(); return; }
    const want = { tokenIn: from.address, tokenOut: to.address, units }; quoteFor = want; update();
    timer = setTimeout(async () => {
      try {
        const r = await swapRead(`/api/public/swap/quote?network=${encodeURIComponent(key)}&tokenIn=${want.tokenIn}&tokenOut=${want.tokenOut}&amountIn=${want.units}`, () => quoteFor === want && root.isConnected);
        const d = await r.json(); if (quoteFor !== want) return;
        const route = d.routeSummary;
        const matched = route && same(route.tokenIn, want.tokenIn) && same(route.tokenOut, want.tokenOut)
          && String(route.amountIn) === String(want.units) && /^\d+$/.test(String(d.amountOut)) && BigInt(d.amountOut) > 0n;
        quote = r.ok && matched ? { ...d, units } : { error: d.error ?? 'No route right now.' };
      } catch { if (quoteFor === want) quote = { error: 'Swap routing is unavailable right now.' }; }
      update();
    }, 450);
  }

  async function execute(button, error) {
    if (busy || !quote?.routeSummary) return;
    const w = ctx.wallet, address = w.address, signer = w.signer, current = quote, slippageBps = slippage;
    const input = from, output = to, displayAmount = amount, units = current.units;
    const ensureCurrent = () => {
      if (!root.isConnected || ctx.wallet !== w || w.net.key !== key || w.signer !== signer || !same(w.address, address) || quote !== current || slippage !== slippageBps) {
        throw new Error('Your swap changed. Review the new quote and try again.');
      }
    };
    busy = true; button.disabled = true; error.textContent = '';
    try {
      await w.checkNetwork();
      ensureCurrent();
      if (!same(input.address, NATIVE)) {
        const token = new Contract(input.address, ERC20, signer);
        if ((await token.allowance(address, KYBER_ROUTER)) < units) {
          ensureCurrent();
          button.textContent = `Approve ${input.symbol}…`;
          await (await token.approve(KYBER_ROUTER, units)).wait();
        }
      }
      ensureCurrent();
      const tx = await ctx.api('swap/build', { network: key, routeSummary: current.routeSummary, sender: address, slippageBps });
      if (!same(tx.to, KYBER_ROUTER)) throw new Error('Unexpected swap router; nothing was sent.');
      const value = BigInt(tx.value ?? '0');
      if (value !== (same(input.address, NATIVE) ? units : 0n)) throw new Error('The swap amount changed. Get a new quote.');
      await w.checkNetwork();
      ensureCurrent();
      button.textContent = tr('Confirm the swap in your wallet…');
      const sent = await signer.sendTransaction({ to: KYBER_ROUTER, data: tx.data, value, chainId: net.chainId });
      button.textContent = tr('Waiting for confirmation…');
      await sent.wait();
      toast(`Swapped ${displayAmount} ${input.symbol} for ${output.symbol}.`, { kind: 'success', link: { href: `${net.explorer}/tx/${sent.hash}`, label: 'View transaction' } });
      amount = ''; discardQuote(); await loadBalances();
    } catch (e) { error.textContent = errorText(e); }
    finally { busy = false; button.textContent = ''; draw(); }
  }

  // Built by draw() (token or direction changes); update() refreshes the quote parts without touching the amount input.
  let els = null;
  function update() {
    if (!els) return;
    const connected = !!ctx.wallet?.address, reason = blocked();
    els.out.textContent = quote?.amountOut ? number(Number(formatUnits(BigInt(quote.amountOut), to.decimals)), 6) : quoteFor && !quote && amount ? '…' : '0.00';
    els.error.textContent = quote?.error ?? '';
    els.gas.hidden = quote?.gasUsd == null; els.gasValue.textContent = quote?.gasUsd != null ? `≈ $${number(Number(quote.gasUsd), 2)}` : '';
    els.button.disabled = !connected || !quote?.routeSummary || !!reason || busy;
    // Balances arrive after the page is drawn: refresh their text and the 25/50/Max buttons in place.
    els.hint.textContent = balanceText(from);
    for (const b of els.portions.children) b.disabled = balances[from.address] == null;
  }
  function draw() {
    if (!tokens.length) return;
    const connected = !!ctx.wallet?.address;
    const input = h('input.input.swap-amount', { inputmode: 'decimal', placeholder: '0.00', value: amount, 'aria-label': `Amount of ${from.symbol} to swap`, on: { input: e => { amount = e.target.value.replace(',', '.'); requestQuote(); } } });
    const flip = h('button.btn.btn-ghost.btn-sm.swap-flip', { type: 'button', 'aria-label': 'Swap direction', on: { click: () => { [from, to] = [to, from]; amount = ''; discardQuote(); draw(); } } }, icon('arrow-down-up', 'icon-sm'));
    const setPortion = pct => {
      const bal = balances[from.address]; if (bal == null) return;
      const units = portionOf(bal, pct, { native: same(from.address, NATIVE), reserve: GAS_RESERVE[key] ?? 1_000_000_000_000_000n });
      if (units <= 0n) { amount = ''; discardQuote(); draw(); return; }
      amount = formatUnits(units, from.decimals).replace(/\.0$/, ''); input.value = amount; requestQuote();
    };
    const portions = h('div.swap-portions', sellPresets().map(p => h('button.btn.btn-ghost.btn-sm', { type: 'button', disabled: balances[from.address] == null, on: { click: () => setPortion(p) } }, p === 100 ? 'Max' : `${p}%`)));
    const out = quote?.amountOut ? number(Number(formatUnits(BigInt(quote.amountOut), to.decimals)), 6) : quoteFor && !quote && amount ? '…' : '0.00';
    const error = h('p.error-text', { role: 'alert' }, quote?.error ?? '');
    const reason = blocked();
    const button = h('button.btn.btn-block.btn-lg.btn-buy', { type: 'button', disabled: !connected || !quote?.routeSummary || !!reason || busy }, !connected ? 'Connect a wallet' : `Swap ${from.symbol} for ${to.symbol}`);
    button.addEventListener('click', () => execute(button, error));
    const outEl = h('strong', out), gasValue = h('strong'), gas = h('div.trade-meta', { hidden: true }, h('span', 'Network fee'), gasValue);
    const hint = h('span.hint', balanceText(from));
    els = { out: outEl, error, button, gas, gasValue, hint, portions };
    body.replaceChildren(...(directory ? [directory] : []), h('div.swap-card.tk-card',
      h('div.pay-box', h('div.swap-card-top', h('label', 'You pay'), hint), h('div.pay-input', input), portions, picker(from, t => selectAsset(t, 'pay'), 'Pay with')),
      h('div.swap-direction', flip),
      h('div.receive', h('div.swap-card-top', h('span', 'You receive'), h('span.hint', 'Estimated')), h('div.swap-receive-row', outEl), picker(to, t => selectAsset(t, 'receive'), 'Receive')),
      h('div.trade-meta', h('span', 'Slippage'), h('div.segmented', SLIPPAGES.map(b => h('button', { type: 'button', 'aria-pressed': String(b === slippage), on: { click: () => { slippage = b; draw(); } } }, `${b / 100}%`)))),
      feeBps ? h('div.trade-meta', h('span', 'Elpida fee'), h('strong', `${feeBps / 100}%`)) : null,
      gas,
      reason ? callout('warn', 'lock', reason) : null,
      !connected ? h('div', ctx.walletButtons(net, { onDone: () => { loadBalances(); draw(); }, onError: e => { error.textContent = errorText(e); } })) : null,
      error, button,
      h('p.small.muted', `Routed by KyberSwap across the network’s DEX pools.${feeBps ? ` The ${feeBps / 100}% Elpida fee is included in the quote above and goes to the Elpida treasury.` : ''} You approve and sign in your own wallet; Elpida never holds your funds.`)));
    update();
  }

  swapRead(`/api/public/swap/tokens?network=${encodeURIComponent(key)}`, () => root.isConnected).then(r => {
    if (!r.ok) throw Error('Swap directory unavailable');
    return r.json();
  }).then(d => {
    if (!d.available) { body.replaceChildren(callout('', 'info', `Swap is not available on ${net.name} yet.`)); return; }
    tokens = d.tokens; feeBps = Number(d.feeBps ?? 0); from = tokens[0]; to = tokens.find(t => t.kind === 'usdc') ?? tokens[1];
    directory = stockDirectory(tokens, net.name, selectAsset);
    draw(); loadBalances(); loadStockCatalog().then(() => draw());
  }).catch(() => body.replaceChildren(callout('error', 'triangle-alert', 'Swap is unavailable right now. Refresh shortly.')));
  return { root };
}
