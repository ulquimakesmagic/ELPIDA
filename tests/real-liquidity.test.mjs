// Real liquidity on V2 token pages and the FAQ (20 November 2026, after the first Base mainnet token).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('liquidity: V2 token pages show the whole locked pool and, under it, the pair asset paid in; the FAQ explains both', async () => {
  const page = read('apps/web/token-page.mjs');
  const panel = read('apps/web/token-market.mjs');
  assert.match(panel, /const poolValue = token\.reserve == null \? null : Number\(token\.reserve\) \+ poolTokens \* price\.price;/);
  assert.match(panel, /`\$\{fmtValue\(token\.reserve, token\)\} paid in`/);
  assert.match(page, /"Paid in" is the \$\{q\} side alone/);
  const { FAQ } = await import('../packages/core/seo.mjs');
  const entry = FAQ.find(([q]) => /scanners show more liquidity/.test(q));
  assert.ok(entry); assert.match(entry[1], /There is no LP token/);
});
