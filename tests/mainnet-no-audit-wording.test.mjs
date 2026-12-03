// Malik, 4 Dec 2026: the "unaudited" wording on mainnet pages fed FUD after the launch article. Mainnet copy no
// longer mentions audits at all (it never claims one either); test-network labels keep their "not audited" note.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('mainnet notices, terms, consent and token pages do not mention audits', () => {
  const app = read('apps/web/app.mjs');
  assert.doesNotMatch(app, /independently audited|unaudited contracts/);
  const terms = read('apps/web/terms.mjs');
  assert.doesNotMatch(terms, /independent (security )?audit/);
  assert.match(terms, /can contain bugs or be exploited/, 'the general contract-risk line stays');
  assert.doesNotMatch(read('apps/web/consent.mjs'), /independent audit/);
  assert.doesNotMatch(read('packages/core/token-seo.mjs'), /not audited/);
  assert.match(read('apps/web/launch-flow.mjs'), /' mainnet beta' : ' test, not audited'/);
});

test('nothing on the site claims the contracts are audited', () => {
  for (const p of ['apps/web/app.mjs', 'apps/web/terms.mjs', 'apps/web/consent.mjs', 'apps/web/launch-flow.mjs', 'apps/web/token-page.mjs', 'packages/core/token-seo.mjs', 'apps/api/site-copy.mjs']) {
    assert.doesNotMatch(read(p), /['"`][^'"`]*\b(contracts are|have been|has been) (fully )?audited/i, p);
  }
});
