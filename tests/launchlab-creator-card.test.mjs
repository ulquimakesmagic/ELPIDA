// The token page's LaunchLab creator fees card (apps/web/launchlab-creator-view.mjs), rendered on a tiny fake DOM:
// the creator claims this token's fees and sees the result; nobody else gets a button; no stray "null" text
// (Malik's devnet test, 15 Dec 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import './helpers/browser-modules.mjs';

class FakeNode {
  constructor(tag, text = null) { Object.assign(this, { tag, text, children: [], attrs: {}, listeners: {}, isConnected: true, disabled: false }); this.classList = { add: () => {} }; this.style = {}; }
  append(...nodes) { for (const n of nodes) this.children.push(n instanceof FakeNode ? n : new FakeNode('#text', String(n))); }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(e, f) { this.listeners[e] = f; }
  get textContent() { return this.text ?? this.children.map(c => c.textContent).join(' '); }
  set textContent(v) { this.text = String(v); this.children = []; }
  find(pred) { if (pred(this)) return this; for (const c of this.children) { const hit = c.find?.(pred); if (hit) return hit; } return null; }
}
globalThis.Node = FakeNode;
globalThis.document = { createElement: t => new FakeNode(t), createElementNS: (_, t) => new FakeNode(t), createTextNode: t => new FakeNode('#text', t), addEventListener: () => {}, removeEventListener: () => {}, visibilityState: 'hidden' };
const { launchlabCreatorCard, launchlabFeesTag, solValue, launchlabRewardFigure } = await import('../apps/web/launchlab-creator-view.mjs');

const CREATOR = '6KK6gHfwQ9J9iXRyYkrjNCn4X91EHPMHJGZCr2GZLdT9', MINT = '97wqZ4dkW1PtWXSzLKy4SFZVckXzDZcx5KKQtQGzgZa7';
const settle = () => new Promise(r => setImmediate(r));
// The card refreshes itself every 30 s; those timers must not keep the test process alive.
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => { const t = realTimeout(fn, ms, ...rest); t.unref?.(); return t; };
function setup({ wallet = CREATOR, view }) {
  const calls = [];
  let state = { network: 'solana-devnet', mint: MINT, creator: CREATOR, enabled: true, earned: '79968114', pending: '0', paid: '0', claimable: '79968114', minimum: '1000000', unfinished: false, ...view };
  const ctx = {
    wallet: { address: wallet, net: { key: 'solana-devnet' }, signText: async m => { calls.push(['sign', m]); return 'SIG64'; }, txUrl: s => `https://explorer/tx/${s}` },
    api: async (path, body) => {
      calls.push([path, body]);
      if (body) { state = { ...state, paid: state.claimable, claimable: '0' }; return { mint: MINT, wallet: CREATOR, lamports: '79968114', signature: 'PAYOUT' }; }
      return state;
    },
  };
  return { card: launchlabCreatorCard(ctx, { launchlab: true, address: MINT, network: 'solana-devnet' }), calls };
}

test('the creator claims this token\'s fees from the Allocations row and sees what was sent (EVM layout, 16 Dec)', async () => {
  const { card, calls } = setup({});
  await settle();
  assert.doesNotMatch(card.textContent, /null/);
  assert.match(card.textContent, /Allocations/);
  assert.match(card.textContent, /The creator's 30% share of every fee goes to this wallet/);
  assert.match(card.textContent, /100%/);
  const button = card.find(n => n.tag === 'button');
  assert.match(button.textContent, /Claim share/);
  assert.equal(button.disabled, false);
  button.listeners.click();
  await settle(); await settle();
  const post = calls.find(([path]) => path === 'launchlab/creator-claim');
  assert.deepEqual(Object.keys(post[1]).sort(), ['mint', 'network', 'row', 'signature', 'signedAt', 'wallet']);
  assert.equal(post[1].mint, MINT);
  assert.match(card.textContent, /Sent\s+0\.079968 SOL/);
  assert.match(card.textContent, /Claimed/);
  assert.ok(card.find(n => n.tag === 'a' && (n.href ?? n.attrs.href) === 'https://explorer/tx/PAYOUT'), 'links the payout');
  assert.equal(card.find(n => n.tag === 'button').disabled, true, 'nothing left to claim: the button is disabled');
  assert.doesNotMatch(card.textContent, /null/);
});

test('below the minimum or for another wallet the Claim share button is disabled, with the reason as its title', async () => {
  const small = setup({ view: { claimable: '500', pending: '0' } });
  await settle();
  const b = small.card.find(n => n.tag === 'button');
  assert.equal(b.disabled, true);
  assert.match(b.title ?? b.attrs.title, /Claims start at 0\.001 SOL/);
  assert.doesNotMatch(small.card.textContent, /null/);
  const other = setup({ wallet: 'FeUWFps7CYtrXNXosirwJCfFQM5Na6PamEV6hpFcKaH8' });
  await settle();
  const o = other.card.find(n => n.tag === 'button');
  assert.equal(o.disabled, true);
  assert.match(o.title ?? o.attrs.title, /Connect the allocated wallet/);
  assert.doesNotMatch(other.card.textContent, /null/);
});

test('fees waiting for the sweep show under the amount', async () => {
  const { card } = setup({ view: { pending: '2000000000' } });
  await settle();
  assert.match(card.textContent, /Next sweep \+/);
  assert.match(card.textContent, /2 SOL/);
});

test('the Creator fees tag beside Share shows the lifetime total in dollars, hidden until the keeper runs', async () => {
  const state = { creator: CREATOR, enabled: true, earned: '2000000000', pending: '500000000', paid: '1000000000', claimable: '1000000000', minimum: '1000000' };
  const tag = launchlabFeesTag({ api: async () => state }, { launchlab: true, address: MINT, usdReference: { usd: 100 } });
  await settle();
  assert.equal(tag.hidden, false);
  assert.match(tag.textContent, /Creator fees/);
  assert.match(tag.textContent, /\$250/, '2.5 SOL lifetime at $100');
  assert.match(tag.title ?? tag.attrs.title, /Claimed: 1 SOL; claimable now: 1 SOL; waiting for the next fee sweep: 0\.5 SOL/);
  const off = launchlabFeesTag({ api: async () => ({ enabled: false }) }, { launchlab: true, address: MINT });
  await settle();
  assert.equal(off.hidden, true);
  assert.equal(launchlabFeesTag({}, { address: MINT }), null, 'not a LaunchLab token');
  assert.equal(launchlabCreatorCard({}, { address: MINT }), null);
});

test('SOL amounts read as dollars when priced, SOL otherwise', () => {
  assert.match(solValue({ usdReference: { usd: 50 } }, '20000000000').textContent, /^\$1,?000/);
  assert.equal(solValue({ usdReference: { usd: 50 } }, '1000').textContent, '<$0.01');
  assert.equal(solValue({}, '1500000000').textContent, '1.5 SOL');
});

test('USDC tokens: the card and the tag count in USDC (6 decimals, $1 each)', async () => {
  const state = { creator: CREATOR, enabled: true, earned: '12500000', pending: '0', paid: '2500000', claimable: '10000000', minimum: '100000', asset: 'USDC', decimals: 6 };
  const token = { launchlab: true, address: MINT, quoteSymbol: 'USDC', quoteDecimals: 6, usdReference: { usd: 1 } };
  const tag = launchlabFeesTag({ api: async () => state }, token);
  await settle();
  assert.match(tag.textContent, /\$12\.5\b/);
  assert.match(tag.title ?? tag.attrs.title, /Claimed: 2\.5 USDC; claimable now: 10 USDC/);
  const card = launchlabCreatorCard({ api: async () => state, wallet: { address: 'someone-else', net: { key: 'solana-devnet' } } }, { ...token, network: 'solana-devnet' });
  await settle();
  assert.match(card.textContent, /\$10\b/);
  assert.equal(solValue(token, '10000000', 'span', { symbol: 'USDC', decimals: 6 }).title ?? solValue(token, '10000000', 'span', { symbol: 'USDC', decimals: 6 }).attrs.title, '10 USDC');
});

// 16 Dec 2026: the Rewards page showed "0 SOL" for LaunchLab tokens (the curve's own creator fee, which is zero).
test('the Rewards page shows what a LaunchLab creator can claim now, from the keeper', async () => {
  const token = { address: MINT, launchlab: true, quoteSymbol: 'SOL', usdReference: { usd: 100 } };
  const asked = [];
  const fig = launchlabRewardFigure({ api: async url => { asked.push(url); return { enabled: true, earned: '99334270', pending: '0', paid: '85611187', claimable: '13723083', asset: 'SOL', decimals: 9 }; } }, token);
  await settle();
  assert.deepEqual(asked, [`public/launchlab/creator-fees/${MINT}`]);
  assert.match(fig.textContent, /Claimable now/); assert.match(fig.textContent, /\$1\.37/);
  assert.match(fig.title ?? fig.attrs.title, /Claimed: 0\.085611 SOL; claimable now: 0\.013723 SOL/);
  const off = launchlabRewardFigure({ api: async () => ({ enabled: false }) }, token);
  await settle();
  assert.match(off.textContent, /Fee keeper not running/);
  const down = launchlabRewardFigure({ api: async () => { throw new Error('x'); } }, token);
  await settle();
  assert.match(down.textContent, /Unavailable/);
});

// 16 Dec 2026, creator splits on Solana: one row per recipient; the connected allocated wallet claims its own row, and
// an X, website or GitHub row offers verification instead.
test('a split shows every recipient; a wallet claims its own row; an unverified X row offers verification', async () => {
  const FRIEND = 'FeUWFps7CYtrXNXosirwJCfFQM5Na6PamEV6hpFcKaH8';
  const rows = [
    { index: 0, kind: 'wallet', target: CREATOR, wallet: CREATOR, bps: 6_000, earned: '6000000', pending: '0', paid: '0', claimable: '6000000' },
    { index: 1, kind: 'wallet', target: FRIEND, wallet: FRIEND, bps: 3_000, earned: '3000000', pending: '0', paid: '0', claimable: '3000000' },
    { index: 2, kind: 'x', target: 'elpidadotfun', wallet: null, bps: 1_000, earned: '1000000', pending: '0', paid: '0', claimable: '1000000' }];
  const { card, calls } = setup({ wallet: FRIEND, view: { rows, claimable: '10000000', split: 'metadata' } });
  await settle();
  assert.match(card.textContent, /split between these recipients, fixed for good at launch/);
  assert.match(card.textContent, /60%/); assert.match(card.textContent, /30%/); assert.match(card.textContent, /@elpidadotfun/); assert.match(card.textContent, /not verified/);
  const buttons = [];
  card.find(n => { if (n.tag === 'button') buttons.push(n); return false; });
  assert.deepEqual(buttons.map(b => [b.textContent.trim(), b.disabled]), [['Claim share', true], ['Claim share', false], ['Verify ownership', false]]);
  buttons[1].listeners.click();
  await settle(); await settle();
  const post = calls.find(([path]) => path === 'launchlab/creator-claim');
  assert.equal(post[1].row, 1); assert.equal(post[1].wallet, FRIEND);
  assert.match(calls.find(([p]) => p === 'sign')[1], /claim allocation 2 of the creator fees/);
  assert.doesNotMatch(card.textContent, /null/);
});
