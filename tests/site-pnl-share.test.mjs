// The site's side of the PnL redesign and the custom sell buttons (Malik, 21 Dec 2026: "this update should apply to both
// live site and bot").
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sellPresets, saveSellPresets, parseSellPresets, parsePercent, shareOfUnits } from '../apps/web/sell-presets.mjs';
import { sceneOps, SCENE_THEMES } from '../apps/web/pnl-scene.mjs';

const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; };

test('site sell buttons: saved per browser, defaults otherwise, and X% takes any share', () => {
  const s = memory();
  assert.deepEqual(sellPresets(s), [25, 50, 100]);
  saveSellPresets(parseSellPresets('10% 33 75'), s);
  assert.deepEqual(sellPresets(s), [10, 33, 75]);
  s.setItem('elpida.sellPresets', '[1,2]'); assert.deepEqual(sellPresets(s), [25, 50, 100]);
  assert.throws(() => parseSellPresets('0 50 100'));
  assert.equal(shareOfUnits(10_000n, parsePercent('12.5%')), 1250n);
});

test('the token page and both swap pages use the person\'s sell buttons, and the server serves the new modules', () => {
  const page = readFileSync('apps/web/token-page.mjs', 'utf8');
  assert.match(page, /\[\.\.\.sellPresets\(\), 'x', 'edit'\]/);
  for (const f of ['swap-view', 'solana-swap-view']) assert.match(readFileSync(`apps/web/${f}.mjs`, 'utf8'), /sellPresets\(\)\.map\(/);
  const server = readFileSync('apps/api/server.mjs', 'utf8');
  for (const m of ['pnl-scene', 'pnl-share', 'sell-presets']) assert.ok(server.includes(`'${m}'`), m);
  for (const f of ['portfolio-view', 'wallet-profile', 'holder-terminal']) assert.match(readFileSync(`apps/web/${f}.mjs`, 'utf8'), /import\('\.\/pnl-share\.mjs'\)/);
  const share = readFileSync('apps/web/pnl-share.mjs', 'utf8');
  assert.ok(!/style=|innerHTML/.test(share), 'no inline styles or HTML strings (CSP)');
});

test('the share card: dollar figures from a position, the canvas twin draws every theme without errors', async () => {
  globalThis.Path2D = class { constructor(d) { this.d = d; } };
  const { shareCard, drawScene, videoType, savedLook, saveLook } = await import('../apps/web/pnl-share.mjs');
  const input = { token: { symbol: 'ELP', name: 'Elpida' }, network: { name: 'Base', mainnet: true }, wallet: '0x' + 'a'.repeat(40) };
  const data = { known: true, values: { identity: '0xaaaa…aaaa' }, numbers: { usd: true, pnl: 120, pct: 24, bought: 500, sold: 100, hold: 520 } };
  const card = shareCard(input, data, new Date(Date.UTC(2026, 11, 22, 1, 2)));
  assert.deepEqual([card.pnlUsd, card.boughtUsd, card.soldUsd, card.holdUsd, card.test], [120, 500, 100, 520, false]);
  assert.equal(shareCard(input, { ...data, numbers: { ...data.numbers, usd: false } }), null, 'no dollar rate: the PnL Studio opens instead');
  const calls = [];
  const g = new Proxy({}, { get: (t, k) => (k in t ? t[k] : typeof k === 'string' && /^create/.test(k) ? () => ({ addColorStop: () => {} }) : () => calls.push(k)), set: (t, k, v) => { t[k] = v; return true; } });
  for (const t of SCENE_THEMES) for (const portrait of [false, true]) drawScene(g, sceneOps(card, { theme: t.key, portrait }, 2), { width: 1920, height: 1080 });
  assert.ok(calls.includes('fillText') && calls.includes('stroke') && calls.includes('roundRect'));
  assert.equal(videoType(undefined), null);
  assert.equal(videoType({ isTypeSupported: t => t === 'video/webm' }), 'video/webm');
  const s = memory(); saveLook({ theme: 'tide', glow: false }, s); assert.deepEqual(savedLook(s), { theme: 'tide', glow: false, overlay: true, portrait: false, name: true });
});

test('a Solana token still on its curve labels its liquidity as the SOL in the curve', () => {
  const page = readFileSync('apps/web/token-page.mjs', 'utf8');
  assert.match(page, /liquidityLabel: token\?\.launchlab && !token\.graduated \? `\$\{q\} in curve` : 'Liquidity'/);
  assert.match(readFileSync('apps/web/token-market.mjs', 'utf8'), /metric\(liquidityLabel,/);
});

test('people can put their own clip or photo behind the card on the site; the network shows as its icon', () => {
  const share = readFileSync('apps/web/pnl-share.mjs', 'utf8');
  assert.match(share, /'My clip or photo'/);
  assert.match(share, /accept:'video\/mp4,video\/webm,video\/quicktime,image\/png,image\/jpeg,image\/webp'/);
  assert.match(share, /recordVideo\(card,look,\{images,backdrop,/);
  assert.match(share, /'\/assets\/chains\/'\+chainFile/);
  // The picked clip plays from a blob: address, which the page's policy allows for media only.
  assert.match(readFileSync('apps/api/server.mjs', 'utf8'), /media-src 'self' blob:;/);
});
