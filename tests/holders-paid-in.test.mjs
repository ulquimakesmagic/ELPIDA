// 17 December 2026 (Malik): "Buy a reward token for holders" is fused into "Share fees with holders", which gets a
// "Paid in" picker (the trading asset, the network coin, USDC, or an approved token or stock) on every chain.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('the launch form offers one holder option, with a Paid in picker that maps onto the existing strategies', () => {
  const flow = read('apps/web/launch-flow.mjs');
  assert.match(flow, /Object\.entries\(STRATEGIES\)\.filter\(\(\[key\]\) => key !== 'paired'\)/, 'no separate "Buy a reward token" card');
  assert.doesNotMatch(flow, /paired: 'At the threshold, creator fees buy a reward asset/);
  assert.match(flow, /checked: key === 'holders' \? HOLDER_MODES\.includes\(draft\.rewardMode\)/, 'the holder card stays selected when paid in another asset');
  assert.match(flow, /draft\.rewardMode = address \? 'paired' : 'holders'/, 'the trading asset pays directly; anything else is the swap strategy');
  assert.match(flow, /const paidIn = \[\{ address: '', symbol: pairSymbol\(\)/, 'the trading asset is the first and default choice');
  assert.match(flow, /strategyAllowed\('paired'\) \? publicRewardAssets\(\) : \[\]/, 'other assets only where holder vaults can swap');
  assert.match(flow, /\{ draft\.rewardMode = 'holders'; draft\.rewardToken = ''; \}/, 'a payout asset no longer offered falls back to the trading asset');
  assert.match(flow, /row\('Paid in', draft\.rewardMode === 'paired'/);
  assert.match(flow, /Pay them in the trading asset, the network coin, USDC, or an approved token or stock\./);
});

test('tokens already launched with the reward-token strategy show as "Share fees with holders"', () => {
  assert.match(read('apps/web/rewards-view.mjs'), /paired: \{ name: 'Share fees with holders', glyph: 'users' \}/);
  assert.match(read('apps/web/creator-split.mjs'), /paired: 'Share fees with holders'/);
  assert.match(read('apps/web/solana-creator-vault-view.mjs'), /paired: 'Share fees with holders'/);
  for (const f of ['apps/web/launch-flow.mjs', 'apps/web/rewards-view.mjs', 'apps/web/creator-split.mjs', 'apps/web/solana-creator-vault-view.mjs'])
    assert.doesNotMatch(read(f), /name: 'Buy a reward token|paired: 'Buy a reward token/, f);
});
