// A Solana wallet's P&L on every token it traded (17 December 2026): the Portfolio showed "—" for a wallet that had
// sold out, since P&L was only computed for tokens still held.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { walletHistory, historyTotals } from '../apps/api/wallet-pnl.mjs';

const ME = 'CBK7eGqZvnZ7wnpHdJ9Pf3HUcXxkTL9hn6nrbGQ7wnp', OTHER = '8LtfXyz1111111111111111111111111111111111111';
function db() {
  const d = new DatabaseSync(':memory:');
  d.exec('CREATE TABLE trades (signature TEXT, idx INTEGER, mint TEXT, slot INTEGER, timestamp INTEGER, data TEXT)');
  let slot = 0;
  d.trade = (mint, account, side, tokenAmount, quoteAmount) => { slot++; d.prepare('INSERT INTO trades VALUES(?,?,?,?,?,?)').run(`S${slot}`, 0, mint, slot, 1_800_000_000 + slot, JSON.stringify({ account, side, tokenAmount, quoteAmount, launchlab: true })); };
  return d;
}
const tokens = { CLOSED: { name: 'Pepe', symbol: 'PEPE', spotPrice: '0.0000001', quoteSymbol: 'SOL', launchlab: true }, OPEN: { name: 'Hope', symbol: 'HOPE', spotPrice: '0.000002', quoteSymbol: 'SOL' },
  MOVED: { name: 'Moved', symbol: 'MOV', spotPrice: '0.000001', quoteSymbol: 'SOL' }, USDC: { name: 'Dollar', symbol: 'DOL', spotPrice: '0.00001', quoteSymbol: 'USDC' } };

test('every token traded, closed positions included: realized, open and lifetime P&L by weighted-average cost', () => {
  const d = db();
  d.trade('CLOSED', ME, 'buy', '1000000', '1'); d.trade('CLOSED', ME, 'buy', '1000000', '3'); d.trade('CLOSED', ME, 'sell', '2000000', '5');
  d.trade('OPEN', ME, 'buy', '1000000', '1'); d.trade('OPEN', ME, 'sell', '500000', '0.8');
  d.trade('MOVED', OTHER, 'buy', '100', '1'); d.trade('MOVED', ME, 'sell', '100', '2'); // sold tokens it received by transfer
  d.trade('UNLISTED', ME, 'buy', '1', '1');
  d.trade('USDC', ME, 'buy', '100', '10'); d.trade('USDC', ME, 'sell', '100', '12');
  const balances = new Map([['OPEN', 500_000_000_000n]]); // 500,000 tokens (6 decimals) still held
  const rows = walletHistory({ db: d, wallet: ME, tokenOf: m => (tokens[m] ? { address: m, ...tokens[m], network: 'solana-mainnet' } : null), balances });
  const by = Object.fromEntries(rows.map(r => [r.token.address, r]));
  assert.deepEqual(Object.keys(by).sort(), ['CLOSED', 'MOVED', 'OPEN', 'USDC'], 'unlisted tokens are left out');
  assert.equal(rows[0].token.address, 'USDC', 'latest trade first');
  const closed = by.CLOSED.position;
  assert.equal(Number(closed.realizedQuote), 1, 'sold 2M for 5 SOL after paying 4');
  assert.equal(Number(closed.totalQuote), 1); assert.equal(Number(closed.totalPercent), 25);
  assert.equal(by.CLOSED.balance, '0'); assert.deepEqual([by.CLOSED.buys, by.CLOSED.sells, by.CLOSED.boughtQuote, by.CLOSED.soldQuote], [2, 1, '4', '5']);
  const open = by.OPEN.position;
  assert.equal(Number(open.realizedQuote), 0.3, 'half sold for 0.8 against a 0.5 cost');
  assert.equal(Number(open.unrealizedQuote), 0.5, '500,000 left worth 1 SOL against 0.5 cost');
  assert.equal(by.MOVED.position.realizedQuote, null, 'selling transferred tokens: no reliable basis');
  assert.match(by.MOVED.position.reason, /Transfers/);
  const totals = historyTotals(rows);
  assert.deepEqual(totals.SOL, { realized: 1.3, open: 0.5, total: 1.8, invested: 5, counted: 2, unknown: 1 });
  assert.equal(totals.USDC.realized, 2);
  assert.deepEqual(walletHistory({ db: d, wallet: 'nobody', tokenOf: () => null }), []);
});

test('the route and the Portfolio History tab are wired', () => {
  const server = readFileSync(new URL('../apps/api/server.mjs', import.meta.url), 'utf8');
  assert.match(server, /if\(url\.pathname==='\/api\/public\/wallet-pnl'\)\{/);
  assert.match(server, /if\(net!==solanaNet\.key\|\|!solanaIndex\)return send\(404,\{error:'Wallet history covers Solana\.'\}\);/);
  assert.match(server, /if\(\+\+walletPnlCount>60\)return send\(429/);
  const view = readFileSync(new URL('../apps/web/portfolio-view.mjs', import.meta.url), 'utf8');
  assert.match(view, /const tabs = solanaHistory \? \[\.\.\.TABS\.slice\(0, 2\), HISTORY_TAB, TABS\[2\]\] : TABS;/);
  assert.match(view, /public\/wallet-pnl\?network=\$\{encodeURIComponent\(network\)\}&wallet=\$\{encodeURIComponent\(author\)\}/);
  assert.match(view, /'Share PnL'/);
});

test('the History table: dollars where there is a rate, "Closed" and "Unknown basis" where they apply', async () => {
  class FakeNode {
    constructor(tag, text = null) { Object.assign(this, { tag, text, children: [], attrs: {}, listeners: {} }); this.classList = { add: () => {} }; this.style = {}; this.dataset = {}; }
    append(...nodes) { for (const n of nodes) this.children.push(n instanceof FakeNode ? n : new FakeNode('#text', String(n))); }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    setAttribute(k, v) { this.attrs[k] = v; }
    addEventListener(e, f) { this.listeners[e] = f; }
    get textContent() { return this.text ?? this.children.map(c => c.textContent).join(' '); }
    set textContent(v) { this.text = String(v); this.children = []; }
  }
  globalThis.Node = FakeNode;
  globalThis.document = { createElement: t => new FakeNode(t), createElementNS: (_, t) => new FakeNode(t), createTextNode: t => new FakeNode('#text', t), addEventListener: () => {}, removeEventListener: () => {}, visibilityState: 'hidden' };
  await import('./helpers/browser-modules.mjs');
  const { historyTable } = await import('../apps/web/portfolio-view.mjs');
  const d = db();
  d.trade('CLOSED', ME, 'buy', '2000000', '4'); d.trade('CLOSED', ME, 'sell', '2000000', '5');
  d.trade('MOVED', ME, 'sell', '100', '2');
  const rows = walletHistory({ db: d, wallet: ME, tokenOf: m => (tokens[m] ? { address: m, ...tokens[m], network: 'solana-mainnet' } : null) });
  const usd = v => `$${v.toFixed(2)}`, signed = v => `${v > 0 ? '+' : ''}${usd(v)}`;
  const table = historyTable({}, rows, { rate: t => (t.address === 'CLOSED' ? 100 : null), author: ME, network: 'solana-mainnet', tokenCell: t => new FakeNode('#text', t.symbol), usd, signed });
  const text = table.textContent;
  assert.match(text, /\$400\.00/); assert.match(text, /\$500\.00/); assert.match(text, /\+\$100\.00/); assert.match(text, /\+25%/);
  assert.match(text, /Closed/); assert.match(text, /Unknown basis/); assert.match(text, /2 SOL/, 'no rate: the pair asset');
  assert.match(text, /Share PnL/);
  assert.doesNotMatch(text, /NaN|undefined|null/);
});
