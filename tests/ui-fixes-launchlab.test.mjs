// UI fixes from the live-site check (16 December 2026): Raydium LaunchLab token pages used EVM wording (a launch-protection
// fee, liquidity "locked when it graduates to Raydium LaunchLab"), the curve showed two different totals, the launch
// summary priced a total while its fee row was a dash, and the header search read "Search tol" at 1280px.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './helpers/browser-modules.mjs';
import { safetyChecks } from '../apps/web/token-insights.mjs';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('LaunchLab safety and trade copy name the Raydium CPMM pool and LaunchLab\'s real fee', () => {
  const checks = safetyChecks({ launchlab: true, feeBps: 125 }, { dex: 'its Raydium CPMM pool' }).map(c => c.text);
  assert.ok(checks.includes('Liquidity is locked permanently when it graduates to its Raydium CPMM pool.'));
  const page = read('../apps/web/token-page.mjs');
  assert.match(page, /safetyChecks\(token, \{ holders, dex: token\.launchlab \? 'its Raydium CPMM pool' : dex \}\)/);
  assert.match(page, /: token\.launchlab \? launchlabTradeNote\(token\) : token\.graduated \?/);
  assert.match(page, /1% to Elpida \(50% to traders' monthly airdrop, 30% to the creator, 20% treasury\) and the rest to Raydium\. No launch-protection fee\./);
});

test('the LaunchLab curve bar and its sentence use the same remaining amount', () => {
  const page = read('../apps/web/token-page.mjs');
  assert.match(page, /llTarget = token\.launchlab \? Number\(token\.raiseTarget \|\| 0\) : 0/);
  assert.match(page, /About \$\{fmtValue\(remainingNet, token\)\} more completes it, then the liquidity moves into a locked \$\{poolName\} pool\./);
});

test('the launch summary total waits for the market choice like the fee row, and the search keeps its width', () => {
  assert.match(read('../apps/web/launch-flow.mjs'), /h\('dd\.total', chosen \? youPay\(\) : '—'\)/);
  assert.match(read('../apps/web/theme.css'), /\.last-sale \{ display: flex; align-items: center; gap: 14px; flex: 1 1 0; min-width: 0; \}/);
});

test('Rewards: LaunchLab creators see the keeper\'s claimable fees and claim on the token page; the airdrop copy covers Solana', () => {
  const view = read('../apps/web/rewards-view.mjs');
  assert.match(view, /if \(token\.launchlab\) \{/);
  assert.match(view, /launchlabRewardFigure\(ctx, token\), h\('a\.btn\.btn-secondary\.btn-sm', \{ href: tokenUrl \}, 'Claim on token page'\)/);
  assert.match(view, /on Solana in the asset each token trades in \(SOL, or USDC for USDC pairs\)/);
});
