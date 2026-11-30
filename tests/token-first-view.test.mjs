// Token page swap panel (Malik, 20 November 2026). The first-view sizing (#327) was undone at his request.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('EVM V2 token pages show no fee note under the swap panel', () => {
  const page = readFileSync(new URL('../apps/web/token-page.mjs', import.meta.url), 'utf8');
  assert.match(page, /isV2Token\(token\) && !token\.solanaV2 \? null : h\('p\.small\.muted\.tk-trade-note'/);
});

// Malik, 30 Nov 2026: trades and holders page by 20 with Prev / Next; the allocation card survives a failed read;
// the footer prices include HYPE.
test('token page pages trades and holders, keeps the allocation card on a failed read, footer shows HYPE', async () => {
  const { readFileSync } = await import('node:fs');
  const page = readFileSync(new URL('../apps/web/token-page.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(page, /Show more trades|Show more holders/);
  assert.match(page, /const PAGE_SIZE = 20;/);
  assert.match(page, /pager\(all\.length,'trades'\)/); assert.match(page, /pager\(fetched\.length,'holders'\)/);
  assert.match(page, /Page \$\{pageNo\+1\} of \$\{pages\}/);
  const split = readFileSync(new URL('../apps/web/creator-split.mjs', import.meta.url), 'utf8');
  assert.match(split, /export const ALLOCATION_RETRIES = 4, ALLOCATION_RETRY_MS = 2500;/);
  assert.doesNotMatch(split.slice(split.indexOf('export function creatorWalletCard'), split.indexOf('const claimHref')), /state = quiet \? undefined : null/, 'a failed read no longer hides the card');
  const app = readFileSync(new URL('../apps/web/app.mjs', import.meta.url), 'utf8');
  assert.match(app, /\['ETH', 'BNB', 'HYPE', 'SOL'\]/);
});
