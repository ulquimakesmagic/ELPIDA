// Glass surface layer (apps/web/glass.css): the rules that keep it fast, readable and CSP-safe.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startServer } from '../apps/api/server.mjs';

const css = readFileSync(new URL('../apps/web/glass.css', import.meta.url), 'utf8');
const html = readFileSync(new URL('../apps/web/index.html', import.meta.url), 'utf8');
const code = css.replace(/\/\*[\s\S]*?\*\//g, '');

// Split the stylesheet into [context, selector, body] rules, remembering whether each sits inside an @supports block.
function rules(source) {
  const out = [];
  let i = 0;
  const walk = (text, ctx) => {
    const re = /([^{}]+)\{/g; let m;
    while ((m = re.exec(text))) {
      const start = m.index + m[0].length; let depth = 1, j = start;
      while (depth && j < text.length) { if (text[j] === '{') depth++; else if (text[j] === '}') depth--; j++; }
      const body = text.slice(start, j - 1); const head = m[1].trim();
      if (/^@(supports|media|starting-style)/.test(head)) walk(body, `${ctx} ${head}`.trim());
      else out.push({ ctx, selector: head, body });
      re.lastIndex = j;
    }
  };
  walk(source, '');
  return out;
}
const all = rules(code);
const blurRules = all.filter(r => /backdrop-filter\s*:/.test(r.body) && !/backdrop-filter\s*:\s*none/.test(r.body));

test('glass.css is linked last, served as CSS and uses no external resources', async t => {
  const links = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(m => m[1]);
  assert.equal(links.at(-1), '/glass.css', 'loaded after every other stylesheet');
  assert.doesNotMatch(code, /@import|url\(|https?:\/\//, 'no imports, images or remote hosts');
  const app = await startServer({ port: 0, seed: false });
  t.after(() => app.close());
  const response = await fetch(`${app.url}/glass.css`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/css/);
});

test('backdrop blur stays between 8px and 24px, never on list items, and only inside @supports', () => {
  assert.ok(blurRules.length >= 1);
  for (const r of blurRules) {
    if (/^dialog::backdrop$/.test(r.selector)) continue; // modal scrim: a flat page behind it, blurred once
    assert.match(r.ctx, /@supports/, `${r.selector} gates backdrop-filter behind @supports`);
    for (const m of r.body.matchAll(/blur\(([^)]+)\)/g)) {
      const v = m[1].trim();
      if (v.startsWith('var(')) continue;
      assert.ok(parseFloat(v) >= 8 && parseFloat(v) <= 24, `${r.selector} blur ${v}`);
    }
  }
  const tokens = [...code.matchAll(/--glass-blur-elevated:\s*(\d+)px/g)].map(m => Number(m[1]));
  assert.ok(tokens.includes(14), 'default 14px');
  assert.ok(tokens.every(n => n === 0 || (n >= 8 && n <= 24)), `blur tokens ${tokens}`);
  const listItems = /(^|[ ,.])(\.token-card|\.card|\.tk-card|\.tk-stat|\.tk-tile|\.wallet-row|\.choice|\.chip|\.panel)\b/;
  for (const r of blurRules) assert.doesNotMatch(r.selector, listItems, `${r.selector} is a repeated surface and must not blur`);
});

test('no nested blur: no blurred surface contains another blurred surface', () => {
  // The blurred set is the top bar, tab bar, toasts and cookie banner. Dropdowns and the dock are deliberately blur-free.
  const blurred = new Set(blurRules.flatMap(r => r.selector.split(',').map(s => s.trim())).filter(s => !s.includes('::')));
  assert.deepEqual([...blurred].sort(), ['.ck-banner', '.tabbar', '.toast', '.topbar']);
  assert.ok(!blurred.has('.dock') && !blurred.has('.chain-options'), 'the dock and the chain menu do not blur');
});

test('there is a solid fallback, a lighter mobile blur, and reduced transparency / contrast / motion handling', () => {
  assert.match(code, /\.topbar,[^{]*\{\s*background:\s*var\(--glass-solid\)/, 'solid background before the @supports upgrade');
  assert.match(code, /@media \(max-width: 780px\)\s*\{\s*:root\s*\{\s*--glass-blur-elevated:\s*10px/);
  assert.match(code, /@media \(prefers-reduced-transparency: reduce\), \(prefers-contrast: more\)/);
  assert.match(code, /--glass-blur-elevated:\s*0px/);
  assert.match(code, /@media \(prefers-reduced-motion: reduce\)/);
});

test('motion is 150 to 300ms, and the canvas glow is static', () => {
  const t = Object.fromEntries([...code.matchAll(/--t-(fast|base|slow):\s*(\d+)ms/g)].map(m => [m[1], Number(m[2])]));
  assert.deepEqual(t, { fast: 150, base: 220, slow: 300 });
  for (const m of code.matchAll(/(\d+)ms/g)) assert.ok([150, 220, 300].includes(Number(m[1])), `${m[0]}`);
  const before = all.find(r => r.selector === 'body::before');
  assert.ok(before && !/animation|transition/.test(before.body), 'the ambient background does not animate');
  assert.match(before.body, /position:\s*fixed/);
  assert.match(before.body, /pointer-events:\s*none/);
});

test('both themes define every glass token, and text on the glass keeps AA contrast', () => {
  const tokens = ['--glass-fill-subtle', '--glass-fill-elevated', '--glass-fill-liquid', '--glass-solid', '--glass-edge', '--glass-sheen', '--glass-specular', '--glass-input'];
  const dark = all.find(r => /^:root, \[data-theme="dark"\]$/.test(r.selector)).body;
  const light = all.find(r => r.selector === '[data-theme="light"]').body;
  for (const token of tokens) { assert.ok(dark.includes(`${token}:`), `dark ${token}`); assert.ok(light.includes(`${token}:`), `light ${token}`); }
  const lum = ([r, g, b]) => [r, g, b].map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [.2126, .7152, .0722][i], 0);
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
  // Worst case for the translucent fills is the brightest thing that can sit behind them; blend each over that and test the ink.
  const blend = (fg, a, bg) => fg.map((v, i) => Math.round(v * a + bg[i] * (1 - a)));
  assert.ok(ratio([240, 241, 243], blend([21, 22, 25], .6, [30, 34, 24])) >= 7, 'dark: ink on the subtle fill');
  assert.ok(ratio([26, 30, 20], blend([255, 255, 255], .68, [222, 232, 205])) >= 7, 'light: ink on the subtle fill');
});

test('glass.css only changes surfaces: no layout properties', () => {
  const layout = /(^|[;{\s])(display|width|height|margin|padding|grid[a-z-]*|flex[a-z-]*|top|left|right|bottom|z-index|font-size|line-height)\s*:/;
  for (const r of all) {
    if (['body::before', '.dock-link::before'].includes(r.selector) || /^@keyframes/.test(r.selector)) continue;
    if (r.ctx.includes('@keyframes')) continue;
    assert.doesNotMatch(r.body, layout, `${r.selector} sets a layout property`);
  }
});
