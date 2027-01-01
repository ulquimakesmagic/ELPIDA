// The airdrop payouts page, its picture and its spreadsheet (apps/api/airdrop-payouts.mjs, payout-graphic.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { payoutReport, payoutsCsv, payoutPageHtml, payoutTxUrl, shortAmount, validMonth } from '../apps/api/airdrop-payouts.mjs';
import { payoutGraphic, circles } from '../apps/api/payout-graphic.mjs';
import { V2RewardsService } from '../apps/api/v2-rewards-service.mjs';
import { startServer } from '../apps/api/server.mjs';

const DEC = Date.UTC(2026, 11, 1) / 1000, JAN = Date.UTC(2027, 0, 1) / 1000, ZERO = '0x' + '0'.repeat(40);
// The December 2026 payout as it happened on Solana: one transaction, four traders.
const TX = '5iTszt7oBA2XV2nAXc5vx7GpuitoDRMWafoCFGT8M4VpR4WhqUDduLLxzi1NQfsuMaMZhW3oX8KSc2vsKfhGSqE2';
const SENT = [['4RnGbvxzqVjYaoKHCdYwxVSpsJefzCZq8ocuGZTFyL1r', '45352530'], ['Aec7bF1MhViZsKjMBgb9hjKftaiycr3RZSijziLrPyGN', '47393580'], ['BMa5qoSJDPfSTuNJRtaRfgSXtVRPZVyE1WhcD8jEQjy', '46318133'], ['CSBMXmsPfVDwPhGXWYptdkoqQtscfr3UZsy9tL1KPFaJ', '44482259']];
const solana = (extra = {}) => ({ network: 'solana-mainnet', name: 'Solana', mainnet: true,
  payouts: SENT.map(([wallet, amount]) => ({ month: '2026-12', wallet, asset: 'native', symbol: 'SOL', decimals: 9, dollar: false, amount, time: JAN + 6247, tx: TX })), ...extra });
const chain = (network, name, extra = {}) => ({ network, name, mainnet: true, explorer: 'https://scan.test', payouts: [], ...extra });

test('a month lists what was paid, and a chain that paid nothing is never shown as paid', () => {
  const { months, payouts } = payoutReport({ usdAt: (n, a) => (n === 'solana-mainnet' && a === 'native' ? 60 : null), chains: [
    chain('base-mainnet', 'Base'), chain('base-mainnet', 'Base'), chain('bnb-mainnet', 'BNB Chain', { unsent: [{ month: '2026-12', count: 2 }] }),
    chain('ethereum-mainnet', 'Ethereum', { unsent: [{ month: '2026-11', count: 2 }] }), chain('robinhood-mainnet', 'Robinhood Chain', { error: true }), solana()] });
  assert.equal(months.length, 1, 'a month with nothing paid has no page');
  const m = months[0];
  assert.deepEqual([m.label, m.payments, m.wallets, m.transactions], ['December 2026', 4, 4, 1]);
  assert.deepEqual(m.assets, [{ symbol: 'SOL', amount: '0.183546502' }]);
  assert.ok(Math.abs(m.usd - 0.183546502 * 60) < 1e-9);
  assert.deepEqual(Object.fromEntries(m.chains.map(c => [c.network, c.status])),
    { 'solana-mainnet': 'paid', 'base-mainnet': 'none', 'bnb-mainnet': 'pending', 'ethereum-mainnet': 'none', 'robinhood-mainnet': 'unknown' });
  assert.equal(m.chains[0].network, 'solana-mainnet', 'chains that paid come first');
  assert.ok(payouts.every(p => p.url === `https://solscan.io/tx/${TX}`));
  assert.equal(payoutTxUrl({ network: 'base-mainnet', explorer: 'https://basescan.org' }, '0xab'), 'https://basescan.org/tx/0xab');
});

test('dollar values use the price at the payout, then today\'s and say so, and are never made up', () => {
  const run = prices => payoutReport({ chains: [solana()], ...prices });
  assert.equal(run({ usdAt: () => 60, usdNow: () => 99 }).payouts[0].usdBasis, 'payout');
  assert.equal(run({ usdNow: () => 99 }).payouts[0].usdBasis, 'today');
  const none = run({});
  assert.equal(none.months[0].usd, null); assert.equal(none.months[0].unpriced, 4);
  assert.match(payoutsCsv(none.payouts), /,SOL,,No price,/);
});

test('the spreadsheet has one row per payment, exact amounts and links, and cannot carry a formula', () => {
  const rows = payoutsCsv(payoutReport({ chains: [solana()], usdAt: () => 60 }).payouts).replace(/^\ufeff/, '').trim().split('\r\n');
  assert.equal(rows.length, 5);
  assert.equal(rows[0], 'Airdrop month,Paid at (UTC),Chain,Wallet,Amount,Asset,USD value,USD price used,Transaction,Transaction link');
  assert.ok(rows.includes(`2026-12,2027-01-01 01:44:07,Solana,${SENT[2][0]},0.046318133,SOL,2.78,At payout,${TX},https://solscan.io/tx/${TX}`));
  const odd = payoutReport({ chains: [{ ...solana(), mainnet: false, payouts: [{ ...solana().payouts[0], symbol: '=1+1,"x' }] }] });
  assert.match(payoutsCsv(odd.payouts), /"'=1\+1,""x"/);
  assert.match(payoutsCsv(odd.payouts), /Test, no value/, 'test payments are labelled');
});

test('EVM payments come from the distributors\' events, with moves between vaults left out of them', () => {
  const usdc = '0x' + 'a'.repeat(40), hook = '0x' + '1'.repeat(40), wallet = '0x' + 'b'.repeat(40);
  const net = { key: 'base-mainnet', name: 'Base', mainnet: true, explorer: 'https://basescan.org', rpcUrl: 'http://localhost', nativeCurrency: { symbol: 'ETH' }, v2: { shared: { hook, block: 1 } } };
  const service = new V2RewardsService({ networks: [net], providerFactory: () => ({}), oracles: { 'base-mainnet': { usdc } }, log: () => {} });
  const index = service.entries[0].index;
  assert.equal(service.airdropPayouts()[0].error, true, 'not read yet: unknown, not zero');
  index.lastSync = 1; index.schedules.airdrop = { period: 0, genesis: Date.UTC(2026, 10, 1) / 1000 };
  index.claims.push({ kind: 'airdrop', round: 1, asset: usdc, account: wallet, amount: 2_500_000n, time: JAN + 60, tx: '0x01' }, { kind: 'holder', round: 1, asset: usdc, account: wallet, amount: 9n, time: JAN, tx: '0x02' });
  index.rounds.airdrop.set('a', { round: 1, asset: usdc, recipients: 3, paid: [2_500_000n], postedAt: JAN });
  index.rounds.airdrop.set('b', { round: 0, asset: ZERO, recipients: 2, paid: [], postedAt: DEC });
  const { months, payouts } = payoutReport({ chains: service.airdropPayouts() });
  assert.equal(payouts.length, 1);
  assert.deepEqual([payouts[0].month, payouts[0].amount, payouts[0].symbol, payouts[0].usd], ['2026-12', '2.5', 'USDC', 2.5]);
  assert.deepEqual([months[0].chains[0].status, months[0].chains[0].unsent], ['partial', 2]);
});

test('the picture is 2400 by 1260 for one payment or hundreds, and circles never overlap', async () => {
  const { months, payouts } = payoutReport({ chains: [solana()], usdAt: () => 60 });
  const meta = await sharp(await payoutGraphic({ month: months[0], payouts, origin: 'https://elpida.fun' })).metadata();
  assert.deepEqual([meta.width, meta.height, meta.format], [2400, 1260, 'png']);
  for (const n of [1, 2, 3, 4, 7, 8, 9, 40, 900]) for (const even of [true, false]) {
    const cs = circles(Array.from({ length: n }, (_, i) => ({ network: 'x', usd: even ? 1 : 100 / (i + 1) })));
    assert.equal(cs.length, Math.min(n, 600));
    for (let i = 0; i < cs.length; i++) {
      assert.ok(Math.hypot(cs[i].x - 922, cs[i].y - 292) + cs[i].r <= 246, `${n}: inside the ring`);
      for (let j = 0; j < i; j++) assert.ok(Math.hypot(cs[i].x - cs[j].x, cs[i].y - cs[j].y) >= cs[i].r + cs[j].r, `${n}: ${i} and ${j}`);
    }
  }
});

test('a shared link previews its own month', () => {
  const html = readFileSync(new URL('../apps/web/index.html', import.meta.url), 'utf8');
  const month = payoutReport({ chains: [solana()], usdAt: () => 60 }).months[0], page = payoutPageHtml(html, month, 'https://elpida.fun');
  for (const key of ['property="og:image"', 'name="twitter:image"']) assert.ok(page.includes(`<meta ${key} content="https://elpida.fun/payouts/2026-12/card.png">`), key);
  assert.match(page, /<title>Elpida trader airdrop, December 2026: \$11\.01 paid<\/title>/);
  assert.match(page, /content="4 traders paid on Solana, in 1 transaction\./);
  assert.equal(payoutPageHtml(html, null, 'https://elpida.fun'), html);
});

test('amounts are cut, never rounded up; months are checked', () => {
  assert.deepEqual(['0.183546502', '1234.5', '0.000012999', '7'].map(shortAmount), ['0.1835', '1,234.5', '0.000012', '7']);
  assert.ok(validMonth('2026-12')); assert.ok(!validMonth('2026-13')); assert.ok(!validMonth('x'));
});

test('the server answers the page, the list and the spreadsheet before any payout, and refuses odd months', async t => {
  const app = await startServer({ port: 0, seed: false }); t.after(() => app.close());
  const get = path => fetch(app.url + path);
  assert.deepEqual(await (await get('/api/public/airdrop-payouts')).json(), { months: [], selected: null, total: 0, offset: 0, payouts: [] });
  const csv = await get('/api/public/airdrop-payouts.csv');
  assert.match(csv.headers.get('content-type'), /text\/csv/); assert.match(csv.headers.get('content-disposition'), /elpida-airdrop-payouts\.csv/);
  assert.equal((await get('/api/public/airdrop-payouts?month=../x')).status, 400);
  assert.equal((await get('/payouts/2026-12/card.png')).status, 404);
  for (const path of ['/payouts', '/payouts/2026-12']) assert.match(await (await get(path)).text(), /<script type="module" src="\/app\.mjs/);
  assert.equal((await get('/payouts-view.mjs')).status, 200);
});
