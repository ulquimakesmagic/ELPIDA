import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startServer } from '../apps/api/server.mjs';

const web = path => readFileSync(new URL(`../apps/web/${path}`, import.meta.url), 'utf8');
const html = web('index.html');

test('every shell element the scripts look up by id exists in the page', () => {
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));
  for (const file of ['app.mjs', 'shell.mjs']) {
    const wanted = [...web(file).matchAll(/\$\('#([a-z0-9-]+)'\)/gi)].map(m => m[1]);
    assert.ok(wanted.length > 0, `${file} looks up shell elements`);
    for (const id of wanted) assert.ok(ids.has(id), `${file} needs #${id} in index.html`);
  }
  for (const id of ['env-button', 'env-button-mobile', 'dock', 'app-shell', 'last-sale', 'wallet-dialog', 'search-dialog']) assert.ok(ids.has(id), `#${id}`);
});

test('the shell ships its own fonts, theme and scripts, served same-origin under the CSP', async t => {
  const app = await startServer({ port: 0, seed: false });
  t.after(() => app.close());
  const local = [...html.matchAll(/(?:href|src)="(\/[^"?#]*)/g)].map(m => m[1]).filter(path => !path.startsWith('/#'));
  const required = ['/theme.css', '/explore.css', '/token.css', '/launch.css', '/docs.css', '/glass.css', '/theme-boot.js', '/app.mjs', '/assets/fonts/geist-variable.woff2', '/assets/fonts/geist-mono-variable.woff2', '/assets/icons.svg'];
  for (const path of required) assert.ok(local.includes(path), `${path} is referenced by index.html`);
  for (const path of new Set([...local, '/shell.mjs', '/explore-view.mjs', '/odometer.mjs', '/assets/chains/elysium.svg'])) {
    const response = await fetch(`${app.url}${path}`);
    assert.equal(response.status, 200, `${path} is served`);
    await response.arrayBuffer();
  }
  // The theme is applied by a same-origin classic script before first paint; no inline script is needed.
  assert.doesNotMatch(html, /<script>(?!\s*<\/script>)/, 'no inline scripts');
  assert.match(html, /<script src="\/theme-boot\.js"><\/script>/);
  const csp = (await fetch(`${app.url}/`)).headers.get('content-security-policy');
  assert.match(csp, /script-src 'self'/);
  assert.ok(csp.includes('https://1rpc.io/sepolia'),'configured simulation fallback is allowed by CSP');
  assert.doesNotMatch(csp,/connect-src[^;]*\s\*/,'fallback does not open unrestricted connections');
  // Icons the shell uses are in the sprite.
  const sprite = web('assets/icons.svg');
  for (const name of [...html.matchAll(/icons\.svg#i-([a-z0-9-]+)/g)].map(m => m[1])) assert.match(sprite, new RegExp(`id="i-${name}"`), `icon ${name}`);
});

test('the recent-trades endpoint returns a list for the Last sale strip', async t => {
  const app = await startServer({ port: 0, seed: false });
  t.after(() => app.close());
  const response = await fetch(`${app.url}/api/public/recent-trades?limit=5`);
  assert.equal(response.status, 200);
  assert.ok(Array.isArray(await response.json()));
});

test('light is the default theme; dark is kept only once the visitor picks it (23 December 2026)', async () => {
  const { readFileSync } = await import('node:fs');
  const boot = readFileSync(new URL('../apps/web/theme-boot.js', import.meta.url), 'utf8');
  const shell = readFileSync(new URL('../apps/web/shell.mjs', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../apps/web/index.html', import.meta.url), 'utf8');
  const run = saved => { const attrs = {}; const document = { documentElement: { setAttribute: (k, v) => { attrs[k] = v; } } };
    const localStorage = { getItem: k => saved[k] ?? null }; new Function('document', 'localStorage', boot)(document, localStorage); return attrs['data-theme']; };
  assert.equal(run({}), 'light');
  assert.equal(run({ 'elpida:theme': 'dark' }), 'light', 'the old key was saved on every visit, so it is not a choice');
  assert.equal(run({ 'elpida:theme-choice': 'dark' }), 'dark');
  assert.match(shell, /if \(remember\) store\.set\('elpida:theme-choice', theme\);/);
  assert.match(shell, /setTheme\(currentTheme\(\) === 'light' \? 'dark' : 'light', \{ remember: true \}\)/);
  assert.match(shell, /^  setTheme\(currentTheme\(\)\);$/m, 'opening a page does not save a theme');
  assert.match(html, /<meta name="theme-color" content="#f7f8f3">/);
  assert.doesNotMatch(html, /aria-label="Switch to light mode"/);
});
