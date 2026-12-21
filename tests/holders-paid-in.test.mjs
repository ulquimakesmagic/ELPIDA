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
  assert.match(flow, /row\('Paid in', solanaLL\(\) \? llPaidIn\(\) : draft\.rewardMode === 'paired'/);
  assert.match(flow, /Pay them in the trading asset, the network coin, USDC, or an approved token or stock\./);
});

test('tokens already launched with the reward-token strategy show as "Share fees with holders"', () => {
  assert.match(read('apps/web/rewards-view.mjs'), /paired: \{ name: 'Share fees with holders', glyph: 'users' \}/);
  assert.match(read('apps/web/creator-split.mjs'), /paired: 'Share fees with holders'/);
  assert.match(read('apps/web/solana-creator-vault-view.mjs'), /paired: 'Share fees with holders'/);
  for (const f of ['apps/web/launch-flow.mjs', 'apps/web/rewards-view.mjs', 'apps/web/creator-split.mjs', 'apps/web/solana-creator-vault-view.mjs'])
    assert.doesNotMatch(read(f), /name: 'Buy a reward token|paired: 'Buy a reward token/, f);
});

test('EVM holder payouts are not limited to assets with a direct Uniswap v3 pool (vault version 3, KyberSwap)', () => {
  const web = read('apps/web/v2-launchpad.mjs'), keeper = read('apps/api/v2-keeper.mjs');
  assert.match(web, /aggregator = KYBER_ROUTER;/, 'mainnet vaults get Kyber\'s router when Kyber routes the pair');
  assert.match(web, /if \(!poolFee && aggregator === ZeroAddress\) throw new Error\('There is no swap route/, 'refused only when neither route exists');
  assert.match(web, /minimumHoldingUsdE6, aggregator\);/, 'the aggregator is the last constructor argument');
  assert.match(web, /if \(version < 1n \|\| version > 3n\) return null;/, 'token pages read version 3 vaults');
  assert.match(keeper, /\[1n, 2n, 3n\]\.includes\(await c\.CREATOR_REWARDS_VERSION\(\)\)/, 'the keeper runs version 3 vaults');
  assert.match(keeper, /vault\.swapVia\(fees, expected \* 97n \/ 100n, route\.data\)/);
  assert.match(keeper, /routeFor: kyberVaultRoute\(\)/);
});

test('the keeper\'s Kyber route: no Elpida fee, the vault as sender and recipient, only Kyber\'s router', async () => {
  const { kyberVaultRoute } = await import('../apps/api/v2-keeper.mjs');
  const VAULT = '0x' + '12'.repeat(20), USDC = '0x' + '34'.repeat(20), ROUTER = '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5', calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
    return { ok: true, json: async () => ({ data: String(url).includes('/build') ? { routerAddress: ROUTER, data: '0xe21fd0e9aabbccdd', amountOut: '99' } : { routerAddress: ROUTER, routeSummary: { tokenIn: 'x' } } }) }; };
  const route = await kyberVaultRoute({ fetchImpl })({ network: 'base-mainnet', tokenIn: '0x0000000000000000000000000000000000000000', tokenOut: USDC, amountIn: 10n ** 16n, recipient: VAULT });
  assert.deepEqual(route, { to: ROUTER, data: '0xe21fd0e9aabbccdd', amountOut: '99' });
  assert.match(calls[0].url, /\/base\/api\/v1\/routes\?tokenIn=0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE&tokenOut=0x3434/, 'native in as Kyber\'s marker');
  assert.doesNotMatch(calls[0].url, /feeAmount|feeReceiver/, 'no Elpida swap fee on holder payouts');
  assert.equal(calls[1].body.sender, VAULT); assert.equal(calls[1].body.recipient, VAULT); assert.equal(calls[1].body.slippageTolerance, 300);
  const bad = async () => ({ ok: true, json: async () => ({ data: { routerAddress: '0x' + '99'.repeat(20), routeSummary: {} } }) });
  await assert.rejects(kyberVaultRoute({ fetchImpl: bad })({ network: 'base-mainnet', tokenIn: USDC, tokenOut: VAULT, amountIn: 1n, recipient: VAULT }), /Unexpected aggregator router/);
  await assert.rejects(kyberVaultRoute({ fetchImpl })({ network: 'base-sepolia', tokenIn: USDC, tokenOut: VAULT, amountIn: 1n, recipient: VAULT }), /No aggregator/);
});
