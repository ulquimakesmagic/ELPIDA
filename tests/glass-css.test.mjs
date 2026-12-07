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
    assert.match(r.ctx, /@supports/, `${r.selector} gates backdrop-filter behind @supports`);
    for (const m of r.body.matchAll(/blur\(([^)]+)\)/g)) {
      const v = m[1].trim();
      if (v.startsWith('var(')) continue;
      assert.ok(parseFloat(v) >= 8 && parseFloat(v) <= 24, `${r.selector} blur ${v}`);
    }
  }
  const tokens = [...code.matchAll(/--glass-blur-elevated:\s*(\d+)px/g)].map(m => Number(m[1]));
  assert.ok(tokens.length > 0, 'the blur has a shared token');
  assert.ok(tokens.every(n => n === 0 || (n >= 8 && n <= 24)), `blur tokens ${tokens}`);
  const listItems = /(^|[ ,.])(\.token-card|\.card|\.tk-card|\.tk-stat|\.tk-tile|\.wallet-row|\.choice|\.chip|\.panel)\b/;
  for (const r of blurRules) assert.doesNotMatch(r.selector, listItems, `${r.selector} is a repeated surface and must not blur`);
});

test('no nested blur: no blurred surface contains another blurred surface', () => {
  const blurred = new Set(blurRules.flatMap(r => r.selector.split(',').map(s => s.trim())));
  assert.deepEqual([...blurred].sort(), ['.topbar', 'dialog']);
  for (const file of ['theme.css', 'explore.css', 'token.css', 'consent.css']) {
    const source = readFileSync(new URL(`../apps/web/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /backdrop-filter\s*:/, file);
  }
});

test('blur requires a fine pointer and wide viewport, with solid fallback for accessibility', () => {
  assert.match(code, /\.topbar,[^{]*\{\s*background:[^;]*var\(--glass-solid\)/);
  assert.match(code, /var\(--glass-dialog-bg, var\(--glass-solid\)\)/);
  for (const r of blurRules) {
    assert.match(r.ctx, /\(pointer: fine\).*\(min-width: 900px\)/);
    assert.match(r.ctx, /not \(prefers-reduced-transparency: reduce\)/);
    assert.match(r.ctx, /not \(prefers-contrast: more\)/);
  }
  assert.match(code, /@media \(prefers-reduced-transparency: reduce\), \(prefers-contrast: more\)/);
  assert.match(code, /@media \(prefers-reduced-motion: reduce\)/);
});

test('chart and trade records use opaque fills and callouts retain semantic backgrounds', () => {
  assert.match(all.find(r => r.selector === '.tk-pricecard, .tk-records').body, /background: var\(--panel\)/);
  assert.match(code, /\.callout:not\(\.callout-warn, \.callout-error, \.callout-ok\)/);
});

test('motion is 150 to 300ms, and the canvas glow is static', () => {
  const t = Object.fromEntries([...code.matchAll(/--t-(fast|base|slow):\s*(\d+)ms/g)].map(m => [m[1], Number(m[2])]));
  assert.deepEqual(t, { fast: 150, base: 220, slow: 300 });
  for (const m of code.matchAll(/(\d+)ms/g)) assert.ok([150, 220, 300].includes(Number(m[1])), `${m[0]}`);
  const canvas = all.find(r => r.selector === 'body');
  assert.match(canvas.body, /background:\s*radial-gradient/);
  assert.doesNotMatch(canvas.body, /animation|transition/);
});

test('both themes define every glass token, and text on the glass keeps AA contrast', () => {
  const tokens = ['--glass-fill-subtle', '--glass-fill-elevated', '--glass-fill-liquid', '--glass-solid', '--glass-edge', '--glass-sheen', '--glass-specular', '--glass-input'];
  const dark = all.find(r => /^:root, \[data-theme="dark"\]$/.test(r.selector)).body;
  const light = all.find(r => r.selector === '[data-theme="light"]').body;
  for (const token of tokens) { assert.ok(dark.includes(`${token}:`), `dark ${token}`); assert.ok(light.includes(`${token}:`), `light ${token}`); }
  const lum = ([r, g, b]) => [r, g, b].map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [.2126, .7152, .0722][i], 0);
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
  const base = readFileSync(new URL('../apps/web/theme.css', import.meta.url), 'utf8');
  const sources = [base.split('[data-theme="light"]')[0], base.split('[data-theme="light"]')[1]];
  const fromHex = (body, name) => body.match(new RegExp(`--${name}: #(\\w{6})`))[1].match(/../g).map(x => parseInt(x, 16));
  const over = ([r, g, b, alpha], bg) => [r, g, b].map((v, i) => v * alpha + bg[i] * (1 - alpha));
  for (const [i, surface] of [dark, light].entries()) {
    const fill = surface.match(/--glass-fill-liquid: rgba\(([^)]+)\)/)[1].split(',').map(Number);
    const sheen = surface.match(/--glass-specular: rgba\(([^)]+)\)/)[1].split(',').map(Number);
    const backing = fromHex(surface, 'glass-solid');
    const brightEdge = over(sheen, over(fill, backing));
    assert.ok(ratio(fromHex(sources[i], 'muted'), brightEdge) >= 4.5, `theme ${i}: muted text against the dialog edge`);
    assert.ok(ratio(fromHex(sources[i], 'ink'), brightEdge) >= 7, `theme ${i}: primary text against the dialog edge`);
  }
});

test('glass.css only changes surfaces: no layout properties', () => {
  const layout = /(^|[;{\s])(display|width|height|margin|padding|grid[a-z-]*|flex[a-z-]*|top|left|right|bottom|z-index|font-size|line-height)\s*:/;
  for (const r of all) {
    if (['body::before', '.dock-link::before'].includes(r.selector) || /^@keyframes/.test(r.selector)) continue;
    if (r.ctx.includes('@keyframes')) continue;
    assert.doesNotMatch(r.body, layout, `${r.selector} sets a layout property`);
  }
});
