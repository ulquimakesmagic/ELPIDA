// Creator token locks (Malik, 9 December 2026): on a token's page, its creator can lock part of the supply until a date
// (contracts/evm/v2/ElpidaTokenLock.sol, one per chain). Everyone sees every lock for the token: amount, share of the
// supply, unlock date and whether the creator made it. The card only appears on a chain whose lock contract is
// deployed and recorded (net.tokenLock, from deployments/<chain>-token-lock.json); elsewhere it is hidden.
import { Contract, JsonRpcProvider, getAddress, isAddress, parseUnits, formatUnits } from '/vendor/ethers.js';
import { h, short, number, errorText, icon } from './ui.mjs';
import { keepFresh } from './creator-split.mjs';

export const TOKEN_LOCK_ABI = [
  'function lock(address token,uint256 amount,uint64 unlockAt) returns(uint256 id)',
  'function extend(uint256 id,uint64 unlockAt)',
  'function withdraw(uint256 id)',
  'function MAX_LOCK() view returns(uint256)',
  'function locksOfToken(address token) view returns(uint256[] ids,(address token,address owner,uint64 lockedAt,uint64 unlockAt,uint256 amount,bool withdrawn)[] locks)',
  'event Locked(uint256 indexed id,address indexed token,address indexed owner,uint256 amount,uint64 unlockAt)',
];
const ERC20 = ['function approve(address,uint256) returns(bool)', 'function balanceOf(address) view returns(uint256)', 'function totalSupply() view returns(uint256)', 'function decimals() view returns(uint8)'];
const DAY = 86_400;
/** The ten-year ceiling the contract enforces (MAX_LOCK), so the form refuses a date the contract would reject. */
export const MAX_LOCK_DAYS = 3650;
export const LOCK_PRESETS = [{ days: 30, label: '1 month' }, { days: 90, label: '3 months' }, { days: 180, label: '6 months' }, { days: 365, label: '1 year' }];

/** The chain's token-lock contract, or null when none is recorded for it. */
export function tokenLockAddress(net) {
  const a = net?.tokenLock?.address;
  return a && isAddress(a) ? getAddress(a) : null;
}

/** Every lock for `token`: { id, owner, amount (bigint), lockedAt, unlockAt (seconds), withdrawn }, newest first. */
export async function readTokenLocks({ provider, lock, token }) {
  const c = new Contract(lock, TOKEN_LOCK_ABI, provider), [ids, rows] = await c.locksOfToken(token);
  return ids.map((id, i) => ({ id: Number(id), owner: rows[i].owner, amount: BigInt(rows[i].amount), lockedAt: Number(rows[i].lockedAt), unlockAt: Number(rows[i].unlockAt), withdrawn: rows[i].withdrawn })).reverse();
}

/** What the card's headline says: tokens still locked, their share of `supply`, and the next unlock date (or null). */
export function lockSummary(locks, supply, now) {
  const active = locks.filter(l => !l.withdrawn);
  const amount = active.reduce((s, l) => s + l.amount, 0n);
  const pct = supply > 0n ? Number((amount * 1_000_000n) / supply) / 10_000 : 0;
  const upcoming = active.filter(l => l.unlockAt > now).map(l => l.unlockAt).sort((a, b) => a - b);
  return { amount, pct, count: active.length, nextUnlock: upcoming[0] ?? null };
}

/** A lock's state for display: 'withdrawn', 'unlocked' (date passed, still held) or 'locked'. */
export const lockState = (l, now) => (l.withdrawn ? 'withdrawn' : l.unlockAt <= now ? 'unlocked' : 'locked');

/** The unix time for a lock of `days` days from `now`; throws on a duration the contract would refuse. */
export function unlockAfter(days, now) {
  const d = Number(days);
  if (!Number.isFinite(d) || d < 1 || d > MAX_LOCK_DAYS) throw new Error(`Choose a lock between 1 day and ${MAX_LOCK_DAYS / 365} years. Nothing was submitted.`);
  return Math.floor(now) + Math.round(d * DAY);
}

const dateText = s => new Date(s * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

function lockContractFor(w) {
  const lock = tokenLockAddress(w.net);
  if (!lock) throw new Error(`Token locks are not available on ${w.net?.name ?? 'this network'} yet. Nothing was submitted.`);
  return lock;
}

/** Approves and locks `amount` (a decimal string) of `token` for `days` days, in one confirmation where the wallet allows. */
export async function lockTokens(w, { token, amount, days } = {}) {
  await w.checkNetwork();
  const lock = lockContractFor(w);
  if (!isAddress(token)) throw new Error('Choose a token. Nothing was submitted.');
  const t = new Contract(token, ERC20, w.provider), decimals = Number(await t.decimals());
  let value;
  try { value = parseUnits(String(amount ?? '').trim(), decimals); } catch { throw new Error('Enter a valid amount. Nothing was submitted.'); }
  if (value <= 0n) throw new Error('Enter an amount above zero. Nothing was submitted.');
  const held = await t.balanceOf(w.address);
  if (value > held) throw new Error(`You hold ${number(formatUnits(held, decimals), 2)} of this token: lock at most that. Nothing was submitted.`);
  const now = (await w.provider.getBlock('latest'))?.timestamp ?? Math.floor(Date.now() / 1000), unlockAt = unlockAfter(days, now);
  const l = new Contract(lock, TOKEN_LOCK_ABI, w.provider);
  const calls = [
    { to: token, data: t.interface.encodeFunctionData('approve', [lock, value]), label: 'Allow the lock contract to take these tokens…' },
    { to: lock, data: l.interface.encodeFunctionData('lock', [token, value, unlockAt]), label: `Lock them until ${dateText(unlockAt)}…` },
  ];
  const r = await w.sendCalls(calls, 'Approve and lock your tokens.');
  return { hash: r.tx.hash, message: `Locked ${number(formatUnits(value, decimals), 2)} tokens until ${dateText(unlockAt)}. Nobody can move them before then, Elpida included.` };
}

/** Moves lock `id`'s unlock date later, to `unlockAt` (unix seconds). Only the lock's owner; never earlier. */
export async function extendLock(w, { id, unlockAt } = {}) {
  await w.checkNetwork();
  const lock = lockContractFor(w), c = new Contract(lock, TOKEN_LOCK_ABI, w.signer), until = Number(unlockAt);
  if (!Number.isInteger(until) || until <= 0) throw new Error('Choose a later unlock date. Nothing was submitted.');
  const r = await w.wait(c.extend(id, until), 'Extend the lock…');
  return { hash: r.tx.hash, message: `Lock extended to ${dateText(until)}.` };
}

/** Sends lock `id`'s tokens back to its owner once its date has passed. */
export async function withdrawLock(w, { id } = {}) {
  await w.checkNetwork();
  const lock = lockContractFor(w), c = new Contract(lock, TOKEN_LOCK_ABI, w.signer);
  const r = await w.wait(c.withdraw(id), 'Withdraw your unlocked tokens…');
  return { hash: r.tx.hash, message: 'Unlocked tokens sent back to your wallet.' };
}

/**
 * The token page's "Locked supply" card. Shows every lock for this token; the token's creator, connected on its
 * network, also gets a form to lock more and buttons to extend or withdraw their own locks. Hidden when the token's
 * chain has no lock contract recorded, and for Solana tokens.
 */
export function tokenLockCard(ctx, token, { now = () => Math.floor(Date.now() / 1000) } = {}) {
  if (!token?.address || String(token.network ?? '').startsWith('solana')) return null;
  const net = (ctx.config?.testnets ?? []).find(n => n.key === token.network), lock = tokenLockAddress(net);
  if (!lock) return null;
  const head = h('p.tk-lock-head'), list = h('ul.tk-lock-list'), form = h('div.tk-lock-form'), error = h('p.error-text', { role: 'alert' });
  const total = h('span.tk-lock-total', 'Loading…');
  const card = h('details.tk-card.tk-lock', { 'aria-label': 'Locked supply' },
    h('summary', h('span.tk-h', icon('lock', 'icon-sm'), 'Locked supply'), total, icon('chevron-down', 'icon-sm')),
    head, list, form, error);
  const provider = () => (ctx.wallet?.net?.key === net.key && ctx.wallet?.provider ? ctx.wallet.provider : new JsonRpcProvider(net.rpcUrl, net.chainId, { staticNetwork: true }));
  const me = () => (ctx.wallet?.net?.key === net.key ? ctx.wallet?.address?.toLowerCase() ?? null : null);
  const isCreatorWallet = a => !!a && !!token.creator && a.toLowerCase() === token.creator.toLowerCase();
  let busy = false, supply = 0n, decimals = 18, creatorForm = null;
  const act = async (action, body) => {
    if (busy) return; busy = true; error.textContent = '';
    try { await ctx.run(action, { ...body, token: token.address }); await load(); } catch (e) { error.textContent = errorText(e); } finally { busy = false; }
  };
  function lockForm() {
    const amount = h('input.input', { type: 'text', inputMode: 'decimal', placeholder: 'Amount to lock', 'aria-label': 'Amount to lock' });
    const days = h('select.input', { 'aria-label': 'Lock for' }, LOCK_PRESETS.map(p => h('option', { value: String(p.days), selected: p.days === 180 }, p.label)));
    return h('form.tk-lock-new', { on: { submit: e => { e.preventDefault(); act('lock-tokens', { amount: amount.value, days: Number(days.value) }); } } },
      h('p.small.muted', 'Lock part of your supply so holders can see it cannot be sold before the date. Nobody can move locked tokens, Elpida included. After the date only your wallet can withdraw them. You can extend a lock but never shorten it.'),
      h('div.tk-lock-fields', amount, days, h('button.btn.btn-primary.btn-sm', { type: 'submit' }, icon('lock', 'icon-sm'), 'Lock tokens')));
  }
  function row(l, t) {
    const state = lockState(l, t), mine = me() === l.owner.toLowerCase();
    const pct = supply > 0n ? Number((l.amount * 1_000_000n) / supply) / 10_000 : 0;
    const actions = !mine ? null : state === 'unlocked'
      ? h('button.btn.btn-secondary.btn-sm', { type: 'button', on: { click: () => act('withdraw-lock', { id: l.id }) } }, 'Withdraw')
      : state === 'locked' ? h('button.btn.btn-secondary.btn-sm', { type: 'button', title: 'Push the unlock date 3 months later', on: { click: () => act('extend-lock', { id: l.id, unlockAt: l.unlockAt + 90 * DAY }) } }, 'Extend 3 months') : null;
    return h('li.tk-lock-row',
      h('span.tk-lock-amount', `${number(formatUnits(l.amount, decimals), 2)} (${number(pct, 2)}%)`),
      h('span.tk-lock-date', state === 'withdrawn' ? 'Withdrawn' : state === 'unlocked' ? `Unlocked ${dateText(l.unlockAt)}` : `Until ${dateText(l.unlockAt)}`),
      h('span.mono', { title: l.owner }, short(l.owner)), isCreatorWallet(l.owner) ? h('span.badge-dev', { title: 'Locked by the creator of this token' }, 'Dev') : null,
      actions);
  }
  async function load() {
    let locks;
    try {
      const p = provider(), t = new Contract(token.address, ERC20, p);
      [locks, supply, decimals] = await Promise.all([readTokenLocks({ provider: p, lock, token: token.address }), t.totalSupply(), t.decimals().then(Number)]);
    } catch { total.textContent='Unavailable'; head.textContent='Could not refresh locks.'; return; }
    const t = now(), s = lockSummary(locks, supply, t);
    total.textContent = s.count ? (s.pct < .01 ? '<0.01' : number(s.pct, 2))+'%' : 'None';
    head.replaceChildren(s.count
      ? h('span', h('strong', `${number(s.pct, 2)}% of supply locked`), ` · ${number(formatUnits(s.amount, decimals), 2)} tokens in ${s.count} ${s.count === 1 ? 'lock' : 'locks'}${s.nextUnlock ? ` · next unlock ${dateText(s.nextUnlock)}` : ''}`)
      : h('span.muted', 'No supply locked yet.'));
    list.replaceChildren(...locks.slice(0, 20).map(l => row(l, t)));
    // Built once and kept, so a refresh never clears an amount being typed.
    if (isCreatorWallet(me())) { creatorForm ??= lockForm(); if (form.firstChild !== creatorForm) form.replaceChildren(creatorForm); }
    else form.replaceChildren(h('p.small.muted', 'Locks are held by contract ', h('span.mono', { title: lock }, short(lock)), '. Nobody can move locked tokens before their date.'));
  }
  load().then(() => keepFresh(card, load, 30_000));
  return card;
}
