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
const { launchlabCreatorCard } = await import('../apps/web/launchlab-creator-view.mjs');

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

test('the creator claims this token\'s fees and sees what was sent, with a transaction link', async () => {
  const { card, calls } = setup({});
  await settle();
  assert.doesNotMatch(card.textContent, /null/);
  const button = card.find(n => n.tag === 'button');
  assert.match(button.textContent, /Claim 0\.079968 SOL/);
  button.listeners.click();
  await settle(); await settle();
  const post = calls.find(([path]) => path === 'launchlab/creator-claim');
  assert.deepEqual(Object.keys(post[1]).sort(), ['mint', 'network', 'signature', 'signedAt', 'wallet']);
  assert.equal(post[1].mint, MINT);
  assert.match(card.textContent, /Sent\s+0\.079968 SOL/);
  assert.ok(card.find(n => n.tag === 'a' && (n.href ?? n.attrs.href) === 'https://explorer/tx/PAYOUT'), 'links the payout');
  assert.equal(card.find(n => n.tag === 'button'), null, 'nothing left to claim: no button');
  assert.match(card.textContent, /Nothing to claim yet/);
  assert.doesNotMatch(card.textContent, /null/);
});

test('below the minimum or for another wallet there is no button and no stray text', async () => {
  const small = setup({ view: { claimable: '500', pending: '0' } });
  await settle();
  assert.equal(small.card.find(n => n.tag === 'button'), null);
  assert.match(small.card.textContent, /Claims start at 0\.001 SOL/);
  assert.doesNotMatch(small.card.textContent, /null/);
  const other = setup({ wallet: 'FeUWFps7CYtrXNXosirwJCfFQM5Na6PamEV6hpFcKaH8' });
  await settle();
  assert.equal(other.card.find(n => n.tag === 'button'), null);
  assert.match(other.card.textContent, /Only the creator wallet/);
  assert.doesNotMatch(other.card.textContent, /null/);
});
