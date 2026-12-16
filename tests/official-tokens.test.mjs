// Official Elpida tokens are pinned first on Explore and marked with a verification checkmark (8 December 2026).
// 16 December 2026: the 8 December $ELPIDA is no longer official and is hidden from the lists until a proper relaunch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isOfficialToken, OFFICIAL_TOKENS } from '../apps/web/official-tokens.mjs';
import { isHiddenToken } from '../packages/core/hidden-tokens.mjs';

const ELPIDA = { network: 'robinhood-mainnet', address: '0x19C335c4dDEFA2e7a6a85cED0093D1a71307b80D' };

test('no official token until the relaunch: the 8 Dec $ELPIDA is not official and is kept off the public lists', () => {
  assert.equal(OFFICIAL_TOKENS.size, 0);
  assert.ok(!isOfficialToken(ELPIDA.network, ELPIDA.address));
  assert.ok(isHiddenToken(ELPIDA.network, ELPIDA.address), 'off home, Explore, trending and Last sale; its page still opens');
  assert.ok(isOfficialToken(ELPIDA.network, ELPIDA.address, new Set([`${ELPIDA.network}:${ELPIDA.address.toLowerCase()}`])), 'the mechanism stays for the relaunch');
  assert.ok(!isOfficialToken('base-mainnet', ELPIDA.address, new Set([`${ELPIDA.network}:${ELPIDA.address.toLowerCase()}`])));
});

test('Explore pins nothing while there is no official token', async () => {
  await import('./helpers/browser-modules.mjs');
  const { exploreModel } = await import('../apps/web/discovery.mjs');
  const now = 2_000_000_000;
  const big = { network: 'bnb-mainnet', address: '0x' + '1'.repeat(40), name: 'Big', symbol: 'BIG', marketCapUsd: 99_000, volume24hUsd: 50_000, created: (now - 100) * 1000 };
  const old = { ...ELPIDA, name: 'Elpida', symbol: 'ELPIDA', marketCapUsd: 3_000, volume24hUsd: 10, created: (now - 9_000) * 1000 };
  assert.equal(exploreModel([big, old], { tab: 'marketcap' }, now).items[0].symbol, 'BIG');
});

test('cards, trending and the token page heading carry the checkmark', () => {
  const ex = readFileSync(new URL('../apps/web/explore-view.mjs', import.meta.url), 'utf8');
  assert.match(ex, /h\('h3\.lc-name', h\('a\.lc-link', \{ href \}, name\), officialTick\(token\)\)/);
  assert.match(ex, /h\('h3\.tc-name', h\('a\.tc-link', \{ href \}, name\), officialTick\(token\)\)/);
  const page = readFileSync(new URL('../apps/web/token-page.mjs', import.meta.url), 'utf8');
  assert.match(page, /isOfficial\(\{ \.\.\.token, network: token\.network \?\? ctx\.wallet\?\.net\?\.key \}\)/);
});
