// The official $ELPIDA (8 December 2026): pinned first on Explore and marked with a verification checkmark.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isOfficialToken, OFFICIAL_TOKENS } from '../apps/web/official-tokens.mjs';

const ELPIDA = { network: 'robinhood-mainnet', address: '0x19C335c4dDEFA2e7a6a85cED0093D1a71307b80D' };

test('$ELPIDA on Robinhood Chain is official; the BNB test launch and other chains are not', () => {
  assert.ok(isOfficialToken(ELPIDA.network, ELPIDA.address));
  assert.ok(!isOfficialToken('bnb-mainnet', '0x77e9383d14bE1ac77298AC2051c9Ddf33322AD66'));
  assert.ok(!isOfficialToken('base-mainnet', ELPIDA.address));
  for (const e of OFFICIAL_TOKENS) assert.match(e, /^[a-z0-9-]+:0x[0-9a-f]{40}$/);
});

test('Explore pins the official token first on every tab but King of the Hill', async () => {
  await import('./helpers/browser-modules.mjs');
  const { exploreModel } = await import('../apps/web/discovery.mjs');
  const now = 2_000_000_000;
  const big = { network: 'bnb-mainnet', address: '0x' + '1'.repeat(40), name: 'Big', symbol: 'BIG', marketCapUsd: 99_000, volume24hUsd: 50_000, created: (now - 100) * 1000 };
  const official = { ...ELPIDA, name: 'Elpida', symbol: 'ELPIDA', marketCapUsd: 3_000, volume24hUsd: 10, created: (now - 9_000) * 1000 };
  for (const tab of ['trending', 'marketcap', 'new', 'lastsale']) {
    const { items } = exploreModel([big, official], { tab }, now);
    assert.equal(items[0].symbol, 'ELPIDA', tab);
  }
  assert.equal(exploreModel([big, official], { chain: 'bnb-mainnet' }, now).items.length, 1, 'filters still apply');
});

test('cards, trending and the token page heading carry the checkmark', () => {
  const ex = readFileSync(new URL('../apps/web/explore-view.mjs', import.meta.url), 'utf8');
  assert.match(ex, /h\('h3\.lc-name', h\('a\.lc-link', \{ href \}, name\), officialTick\(token\)\)/);
  assert.match(ex, /h\('h3\.tc-name', h\('a\.tc-link', \{ href \}, name\), officialTick\(token\)\)/);
  const page = readFileSync(new URL('../apps/web/token-page.mjs', import.meta.url), 'utf8');
  assert.match(page, /isOfficial\(\{ \.\.\.token, network: token\.network \?\? ctx\.wallet\?\.net\?\.key \}\)/);
});
