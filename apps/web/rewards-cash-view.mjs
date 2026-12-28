// Rewards on the Portfolio (Malik, 28 December 2026, on rewards staying in the EVM wallet: "add a button and also for
// every payout round user gets notifed even for send aswell").
// - Notices: each trader airdrop or holder reward payment to the connected EVM wallet shows once as a notification,
//   on any page after the wallet connects and on the Portfolio. Payments already seen in this browser are remembered.
// - Move rewards to cash: the network's dollar (USDC, or USDG on Robinhood Chain) in this wallet goes into USDC in the
//   visitor's Solana wallet through Relay (solana-cash.mjs, checkMove), with a notice when it lands. Elpida takes its
//   1% cash fee on it (Malik: "or actually take the 1%"); Relay charges its own.
import { Contract } from '/vendor/ethers.js';
import { h, errorText, short, toast } from './ui.mjs';
import { tr } from './i18n.mjs';
import { ensureSolanaWeb3, solanaWallets } from './solana-wallet.mjs';
import { relayChains, cashPanelApplies } from './solana-cash-view.mjs';
import { relayJson, relayChain, relayAddresses, cashNetworks, moveRequest, checkMove, stableOf, payoutRows, decimalText, relayPhase, usdcText, cashFee } from './solana-cash.mjs';

const doFetch = (...a) => fetch(...a);
const SEEN_KEY = address => `elpida:payouts-seen:${address.toLowerCase()}`;
/** On the first visit after this ships, only payments from the last week are announced; older ones are just listed. */
const FIRST_WINDOW = 7 * 86_400;
const noticed = new Set();
const evmOf = ctx => (/^0x[0-9a-fA-F]{40}$/.test(ctx.evmWallet?.address ?? '') ? ctx.evmWallet.address : null);

function readSeen(address) { try { return JSON.parse(localStorage.getItem(SEEN_KEY(address))); } catch { return null; } }
function writeSeen(address, keys) { try { localStorage.setItem(SEEN_KEY(address), JSON.stringify({ keys: keys.slice(0, 300) })); } catch {} }

/** The wallet's payments, newest first (payoutRows), or [] when the server has no V2 rewards. */
export async function loadPayouts(ctx, address) {
  const r = await ctx.api(`public/v2-rewards/payouts?wallet=${encodeURIComponent(address)}`);
  return payoutRows(r?.chains);
}

const what = r => `${r.kind === 'holder' ? 'holder rewards' : 'the trader airdrop'}, round ${r.round + 1}`;
const txLink = r => (r.explorer ? { href: `${r.explorer}/tx/${r.tx}`, label: tr('View payment') } : undefined);

/**
 * Shows a notification for each payment this browser has not seen yet, then remembers them. Runs once per wallet per
 * page load unless `rows` (already fetched) is passed.
 */
export async function payoutNotices(ctx, { rows = null, now = Math.floor(Date.now() / 1000) } = {}) {
  const address = evmOf(ctx);
  if (!address || ctx.mode !== 'testnet') return;
  if (!rows && noticed.has(address.toLowerCase())) return;
  noticed.add(address.toLowerCase());
  try { rows ??= await loadPayouts(ctx, address); } catch { return; }
  const saved = readSeen(address), seen = new Set(saved?.keys ?? []);
  const fresh = rows.filter(r => !seen.has(r.key) && (saved || r.time >= now - FIRST_WINDOW));
  writeSeen(address, [...new Set([...rows.map(r => r.key), ...seen])]);
  for (const r of fresh.slice(0, 3)) toast(r.text ? `You received ${r.text} from ${what(r)}, on ${r.name}.` : `You received a payment from ${what(r)}, on ${r.name}.`, { kind: 'success', link: txLink(r), duration: 20000 });
  if (fresh.length > 3) toast(`${fresh.length - 3} more reward payments arrived. See them on your Portfolio.`, { kind: 'info', duration: 20000 });
}

async function dollarBalance(w, stable) {
  return BigInt(await new Contract(stable.address, ['function balanceOf(address) view returns (uint256)'], w.provider).balanceOf(w.address));
}
const parseUnitsText = (text, decimals) => {
  const t = String(text ?? '').trim(), m = t.match(new RegExp(`^(\\d+)(?:\\.(\\d{1,${decimals}}))?$`));
  if (!m) return null;
  const v = BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt((m[2] ?? '').padEnd(decimals, '0') || '0');
  return v > 0n ? v : null;
};
const etaText = s => !s ? 'in a few minutes' : s < 90 ? `in about ${Math.max(5, Math.round(s / 5) * 5)} seconds` : `in about ${Math.round(s / 60)} minutes`;

/** "Move rewards to cash" for the active EVM network: null where cash doesn't apply or the network has no dollar. */
export function moveRewardsPanel(ctx, { fetchFn = doFetch, onDone = () => {} } = {}) {
  if (!cashPanelApplies(ctx)) return null;
  const w = ctx.wallet, net = w.net, stable = stableOf(net, ctx.config?.oracles), sol = ctx.solWallet, fee = cashFee(ctx.config);
  if (!stable) return null;
  const status = h('p.small', { role: 'status', 'aria-live': 'polite' }), error = h('p.error-text', { role: 'alert' }), balanceNote = h('p.small.muted');
  const input = h('input.input', { inputmode: 'decimal', autocomplete: 'off', placeholder: '0.00', 'aria-label': tr('Amount to move') });
  const quoteButton = h('button.btn.btn-secondary.btn-sm', { type: 'button' }, tr('Get quote'));
  const confirm = h('button.btn.btn-primary.btn-sm', { type: 'button', hidden: true }, tr('Confirm in your wallet'));
  const connectRow = h('div.row');
  let quoted = null, pending = false, balance = null;
  const solAddress = () => sol?.address ?? null;
  const evmAddress = () => (/^0x[0-9a-fA-F]{40}$/.test(w?.address ?? '') ? w.address : null);
  const draw = () => {
    const ready = !!solAddress() && !!evmAddress();
    quoteButton.disabled = pending || !ready; input.disabled = pending || !ready;
    confirm.hidden = !quoted; confirm.disabled = pending; connectRow.hidden = !!solAddress();
    balanceNote.textContent = !evmAddress() ? tr('Connect your wallet first.')
      : !solAddress() ? tr('Connect your Solana wallet to receive the USDC.')
      : balance == null ? `Solana wallet ${short(solAddress())}`
      : `${decimalText(balance, stable.decimals)} ${stable.symbol} in this wallet on ${net.name} · to Solana wallet ${short(solAddress())}`;
  };
  const refreshBalance = async () => {
    try { balance = await dollarBalance(w, stable); if (!input.value && balance > 0n) input.value = decimalText(balance, stable.decimals, stable.decimals); } catch { balance = null; }
    draw();
  };
  const found = solanaWallets('solana:mainnet');
  connectRow.append(...(found.length ? found.map(x => h('button.btn.btn-secondary.btn-sm', { type: 'button', on: { click: async () => {
    error.textContent = '';
    try { await ensureSolanaWeb3(); await sol.connect(x.id); } catch (e) { error.textContent = errorText(e); }
    draw();
  } } }, `Connect ${x.name}`)) : [h('p.small.muted', tr('Install Phantom, Solflare or Backpack to receive Solana USDC.'))]));

  async function getQuote() {
    const amount = parseUnitsText(input.value, stable.decimals);
    if (!amount) throw new Error(tr('Enter an amount greater than zero.'));
    if (balance != null && amount > balance) throw new Error(`This wallet has ${decimalText(balance, stable.decimals)} ${stable.symbol} on ${net.name}.`);
    const chains = await relayChains(fetchFn);
    if (!cashNetworks(chains, [net]).length) throw new Error(tr('Relay does not reach this network from Solana right now.'));
    const targets = relayAddresses(relayChain(chains, net.chainId));
    if (!targets.size) throw new Error(tr('Relay does not list its contracts on this network right now. Try again later.'));
    const args = { solana: solAddress(), evm: evmAddress(), chainId: net.chainId, token: stable.address, amount };
    const body = await relayJson(fetchFn, '/quote/v2', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(moveRequest({ ...args, fee })) });
    return { ...checkMove(body, { ...args, targets }), amount };
  }

  quoteButton.addEventListener('click', async () => {
    if (pending) return;
    pending = true; quoted = null; error.textContent = ''; status.textContent = ''; draw();
    try {
      quoted = await getQuote();
      status.textContent = `You send ${decimalText(quoted.amount, stable.decimals)} ${stable.symbol} and receive about ${usdcText(quoted.usdcOut)} USDC at ${short(solAddress())} on Solana, ${etaText(quoted.seconds)}. Elpida's 1% fee and Relay's fee are taken out.${quoted.transactions.length > 1 ? ' Your wallet asks twice: once to approve this amount, once to send it.' : ''}`;
    } catch (e) { error.textContent = errorText(e); }
    finally { pending = false; draw(); }
  });

  async function track(requestId) {
    for (let i = 0; i < 200; i++) {
      await new Promise(r => setTimeout(r, i < 20 ? 2000 : 5000));
      let phase = 'pending';
      try { phase = relayPhase((await relayJson(fetchFn, `/intents/status/v3?requestId=${requestId}`)).status); } catch { /* keep waiting */ }
      if (phase !== 'pending') return phase;
    }
    return 'pending';
  }

  confirm.addEventListener('click', async () => {
    if (pending || !quoted) return;
    pending = true; error.textContent = ''; draw();
    try {
      const q = await getQuote(); // fresh, right before signing
      await w.checkNetwork();
      for (const t of q.transactions) {
        status.textContent = t.kind === 'approve' ? tr('Approve exactly this amount for Relay in your wallet…') : tr('Confirm in your wallet…');
        const tx = await w.signer.sendTransaction({ to: t.to, data: t.data, value: 0n, chainId: Number(net.chainId), ...(t.gasLimit ? { gasLimit: t.gasLimit } : {}) });
        const receipt = await tx.wait();
        if (!receipt || receipt.status !== 1) throw new Error(t.kind === 'approve' ? tr('The approval failed on chain. Nothing was moved.') : tr('The transfer failed on chain. Your rewards stay in this wallet.'));
      }
      quoted = null; draw();
      status.textContent = tr('Sent. Relay is delivering it; this usually takes seconds, and it finishes even if you leave this page.');
      const phase = await track(q.requestId);
      if (phase === 'delivered') {
        const text = `About ${usdcText(q.usdcOut)} USDC from your rewards on ${net.name} is now in your Solana wallet.`;
        status.textContent = text; toast(text, { kind: 'success', duration: 20000 }); onDone(q);
      } else if (phase === 'refunded') status.textContent = tr('Relay could not fill this and refunded it.');
      else if (phase === 'failed') error.textContent = tr('Relay reported this transfer as failed. Check your wallets before trying again.');
      else status.textContent = tr('Relay is still working on it. Check your wallet in a few minutes.');
      input.value = ''; refreshBalance();
    } catch (e) { error.textContent = errorText(e); }
    finally { pending = false; draw(); }
  });

  const details = h('details.solana-cash', { on: { toggle: e => { if (e.target.open) refreshBalance(); } } },
    h('summary', tr('Move rewards to cash')),
    h('div.stack',
      h('p.small.muted', `Rewards are paid in ${stable.symbol} to the wallet that traded. Move the ${stable.symbol} in this wallet on ${net.name} into USDC in your Solana wallet through Relay. Elpida takes a 1% fee and Relay a small fee.`),
      balanceNote, connectRow, input, quoteButton, status, confirm, error));
  draw();
  return details;
}

/**
 * The Portfolio's rewards box: the last payments to the connected EVM wallet and the move button for the active network.
 * Hidden until it has something to show.
 */
export function rewardsBox(ctx, { fetchFn = doFetch } = {}) {
  const address = evmOf(ctx);
  if (!address || ctx.mode !== 'testnet') return null;
  const list = h('ul.pf-rewards-list'), note = h('p.small.muted');
  const panel = moveRewardsPanel(ctx, { fetchFn });
  const box = h('section.panel.pf-rewards', { hidden: !panel, 'aria-labelledby': 'pf-rewards-title' }, h('h2#pf-rewards-title', tr('Your rewards')), list, note, panel);
  loadPayouts(ctx, address).then(rows => {
    payoutNotices(ctx, { rows });
    const here = ctx.wallet?.net?.key, elsewhere = [...new Set(rows.filter(r => r.network !== here).map(r => r.name))];
    list.replaceChildren(...rows.slice(0, 5).map(r => h('li', h('strong', r.text ?? tr('A payment')), ` · ${r.kind === 'holder' ? 'Holder rewards' : 'Trader airdrop'}, round ${r.round + 1} · ${r.name}`,
      r.time ? ` · ${new Date(r.time * 1000).toLocaleDateString()}` : '', r.explorer ? [' · ', h('a', { href: `${r.explorer}/tx/${r.tx}`, target: '_blank', rel: 'noopener noreferrer' }, tr('View payment'))] : null)));
    note.textContent = !rows.length ? tr('No reward payments to this wallet yet. Trader airdrops are paid each month in USDC.')
      : panel && elsewhere.length ? `Rewards on ${elsewhere.join(', ')} move to cash from that network: switch the site to it first.` : '';
    box.hidden = !rows.length && !panel;
  }).catch(() => {});
  return box;
}
