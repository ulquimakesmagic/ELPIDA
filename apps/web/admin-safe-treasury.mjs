// Elysium treasury Safe in the operator panel (#/monkey?tab=safe): balances, and HYPE or USDC withdrawals that both
// selected owners sign in their own wallets (Zerion app browser), then one owner executes and pays the HYPE gas.
// The server (apps/api/admin-safe-treasury.mjs) builds and checks the Safe transaction; nothing here holds keys.
import { h, errorText, short } from './ui.mjs';
import { chainLabel } from './chain-ui.mjs';
import { elysiumWallet } from './admin-safe-wiring.mjs';

const explorer = 'https://elysiumexplore.com';
/** Base units → a short decimal string (at most 6 places, trailing zeros dropped). */
export function formatUnitsShort(raw, decimals) {
  const v = BigInt(raw ?? 0), base = 10n ** BigInt(decimals);
  const whole = v / base, frac = (v % base).toString().padStart(decimals, '0').slice(0, 6).replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

export function renderSafeTreasury(ctx, { getJson, address }) {
  const root = h('section.tk-card.op-card.op-safe-treasury');
  const details = h('div.op-safe-details');
  const status = h('p.small.muted', { role: 'status', 'aria-live': 'polite' });
  const error = h('p.error-text', { role: 'alert' });
  let busy = false, submittedHash = null, state = null;

  const post = (path, body = {}) => getJson(`admin/safe-treasury/${path}`, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Elpida-Token': ctx.config.csrf }, body: JSON.stringify(body) });

  async function run(operation) {
    if (busy) return;
    busy = true; error.textContent = '';
    for (const b of root.querySelectorAll('button')) b.disabled = true;
    try { await operation(); }
    catch (e) { status.textContent = ''; error.textContent = errorText(e); }
    finally { busy = false; for (const b of root.querySelectorAll('button')) b.disabled = false; }
  }

  async function sign() {
    status.textContent = 'Review the withdrawal signature in your wallet. Signing is free.';
    const ask = await elysiumWallet(address);
    const signature = await ask({ method: 'eth_signTypedData_v4', params: [address, JSON.stringify(state.proposal.typedData)] });
    await post('sign', { signature });
    await load();
  }

  async function execute() {
    status.textContent = 'Checking the withdrawal on Elysium…';
    const ask = await elysiumWallet(address);
    const transaction = await post('prepare');
    status.textContent = 'Review the transaction and HYPE gas fee in your wallet.';
    const hash = await ask({ method: 'eth_sendTransaction', params: [transaction] });
    if (typeof hash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error('The wallet did not return a transaction hash. Check its Activity before trying again.');
    submittedHash = hash;
    await load();
  }

  function proposeForm() {
    const asset = h('select.input', { 'aria-label': 'Asset' }, h('option', { value: 'HYPE' }, 'HYPE'), h('option', { value: 'USDC' }, 'USDC'));
    const recipient = h('input.input.mono', { placeholder: 'Recipient address (0x…)', autocomplete: 'off', 'aria-label': 'Recipient address' });
    const amount = h('input.input', { inputmode: 'decimal', placeholder: 'Amount', autocomplete: 'off', 'aria-label': 'Amount' });
    const max = h('button.btn.btn-ghost.btn-sm', { type: 'button', on: { click: () => { const b = state.balances[asset.value]; amount.value = formatUnitsShort(b.raw, b.decimals); } } }, 'Max');
    const propose = h('button.btn-accent', { type: 'button', on: { click: () => run(async () => {
      status.textContent = 'Checking the withdrawal with the Safe…';
      state = await post('propose', { asset: asset.value, recipient: recipient.value.trim(), amount: amount.value.trim() });
      draw();
    }) } }, 'Propose withdrawal');
    return h('div.op-safe-form', h('h3', 'New withdrawal'),
      h('div.op-safe-row', asset, amount, max), recipient,
      h('p.small.muted', 'Both owners must sign before anything moves. Check the recipient carefully: Safe transactions cannot be reversed.'),
      h('div.op-safe-actions', propose));
  }

  function draw() {
    const p = state.proposal;
    const signed = state.owners.filter(o => o.signed).length;
    const row = (label, value) => [h('dt', label), h('dd.mono', value)];
    const bal = a => `${formatUnitsShort(state.balances[a].raw, state.balances[a].decimals)} ${a}`;
    let actions = [];
    if (p && !submittedHash) {
      if (p.typedData) actions.push(h('button.btn-accent', { type: 'button', on: { click: () => run(sign) } }, 'Sign withdrawal'));
      else if (signed === state.threshold) actions.push(h('button.btn-accent', { type: 'button', on: { click: () => run(execute) } }, 'Execute withdrawal'));
      actions.push(h('button.btn.btn-secondary', { type: 'button', on: { click: () => run(async () => { await post('cancel'); await load(); }) } }, 'Cancel proposal'));
    }
    actions.push(h('button.btn.btn-secondary', { type: 'button', on: { click: () => run(load) } }, 'Refresh'));
    details.replaceChildren(...[
      h('dl.op-kv', h('dt', 'Network'), h('dd', chainLabel('elysium-mainnet', 'Elysium mainnet')),
        h('dt', 'Safe'), h('dd.mono', h('a', { href: `${explorer}/address/${state.safe}`, target: '_blank', rel: 'noopener noreferrer' }, state.safe)),
        row('Threshold', `2 of 3 · nonce ${state.nonce}`), row('HYPE', bal('HYPE')), row('USDC', bal('USDC'))),
      p ? h('div.op-safe-proposal', h('h3', 'Pending withdrawal'),
        h('dl.op-kv', row('Send', `${formatUnitsShort(p.amount, p.decimals)} ${p.asset}`), row('To', p.recipient),
          row('Safe nonce', p.nonce), row('Safe transaction hash', p.hash), row('Proposed by', short(p.proposedBy))),
        h('ul', state.owners.map(o => h('li', h('span.mono', o.address), o.signed ? ' · Signed' : ' · Awaiting signature')))) : null,
      submittedHash ? h('p.small', h('a', { href: `${explorer}/tx/${submittedHash}`, target: '_blank', rel: 'noopener noreferrer' }, 'View submitted transaction')) : null,
      h('div.op-safe-actions', actions),
      !p && !submittedHash ? proposeForm() : null,
    ].filter(Boolean));
    status.textContent = submittedHash ? 'Withdrawal submitted. Refresh after it confirms.' : !p ? 'No withdrawal pending.' :
      `${signed} of ${state.threshold} signatures collected. ${signed === state.threshold ? 'One owner can execute it and pay the gas in HYPE.' : 'Refresh here after the other owner signs.'}`;
  }

  async function load() {
    state = await getJson('admin/safe-treasury');
    const confirmed = submittedHash && !state.proposal;
    if (confirmed) submittedHash = null;
    draw();
    if (confirmed) status.textContent = 'Withdrawal confirmed on Elysium.';
  }

  root.append(h('h2.tk-h', 'Elysium treasury Safe'), details, status, error);
  status.textContent = 'Reading the Safe on Elysium…';
  queueMicrotask(() => run(load));
  return root;
}
