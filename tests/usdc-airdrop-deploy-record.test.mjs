// 7 December 2026: BNB's USDC distributor was deployed, then the public RPC refused a read and the script stopped
// before writing the record. The deploy now records the address and transaction as soon as it is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../scripts/v2-usdc-airdrop.mjs', import.meta.url), 'utf8');

test('the USDC distributor deploy records the address before waiting or reading back', () => {
  const sent = src.indexOf('await onSent({ address: await c.getAddress(), hash: tx.hash });');
  assert.ok(sent > 0, 'onSent is called with the address and transaction');
  assert.ok(sent < src.indexOf('const receipt = await tx.wait(confirmations);'), 'before waiting for confirmations');
  assert.ok(sent < src.indexOf("['operator', (await d.operator())"), 'before any read-back');
  assert.match(src, /early\.contracts\.usdcAirdrop = address; early\.txs\.usdcAirdrop = \{ hash \};/);
  assert.match(src, /readBack: 'pending'/);
  assert.match(src, /do not deploy again/);
});

test('a pending record blocks a second deploy: the check requires no recorded distributor', () => {
  assert.match(src, /ok\('no USDC airdrop distributor recorded yet', !record\?\.contracts\?\.usdcAirdrop/);
});
