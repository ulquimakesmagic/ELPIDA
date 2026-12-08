// Tokens kept off the public lists (7 December 2026): the "Elpida" test launch on BNB read as an official token on the
// home page. It stays on chain and at its own page; the home page, Explore, trending and Last sale leave it out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isHiddenToken, HIDDEN_TOKENS } from '../packages/core/hidden-tokens.mjs';

test('the Elpida test token on BNB is hidden, matched case-insensitively and per network', () => {
  assert.ok(isHiddenToken('bnb-mainnet', '0x77e9383d14bE1ac77298AC2051c9Ddf33322AD66'));
  assert.ok(!isHiddenToken('base-mainnet', '0x77e9383d14bE1ac77298AC2051c9Ddf33322AD66'), 'same address on another chain is not hidden');
  assert.ok(!isHiddenToken('bnb-mainnet', '0xcb4624b8C8F10a4DF6093A04e00E6e20CA2d0380'), 'other tokens stay listed');
  assert.ok(!isHiddenToken(null, null));
  for (const entry of HIDDEN_TOKENS) assert.match(entry, /^[a-z0-9-]+:0x[0-9a-f]{40}$/, 'entries are network:lower-case address');
});

test('the server flags hidden tokens and leaves them out of home cards and Last sale; the web filters its lists', () => {
  const server = readFileSync(new URL('../apps/api/server.mjs', import.meta.url), 'utf8');
  assert.match(server, /isHiddenToken\(key,token\.address\)\?\{hidden:true\}/, '/api/public/tokens marks them hidden');
  assert.match(server, /\.filter\(t=>!isHiddenToken\(net\.key,t\.address\)\)/, 'home page cards skip them');
  assert.match(server, /list\.filter\(t=>!isHiddenToken\(t\.network,t\.address\)\)/, 'recent trades skip them');
  const app = readFileSync(new URL('../apps/web/app.mjs', import.meta.url), 'utf8');
  assert.match(app, /allTokens\.filter\(t => !t\.hidden\)/, 'Explore and home lists skip them');
  assert.match(app, /const shown=hidden\.size\?trades\.filter/, 'live trades skip them in the strip');
});
