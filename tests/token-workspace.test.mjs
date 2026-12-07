import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { installFakeDom } from './helpers/fake-dom.mjs';
import { holderTerminal } from '../apps/web/holder-terminal.mjs';
import { tokenMarket } from '../apps/web/token-market.mjs';
import { workspaceChart } from '../apps/web/token-workspace-chart.mjs';

const token = {
  address: '0x1111111111111111111111111111111111111111',
  symbol: 'GARDEN', network: 'base-mainnet', quoteSymbol: 'ETH',
  supply: '1000000000', spotPrice: '0.005', reserve: '2', liquidityLocked: true,
  usdReference: { status: 'fresh', usd: 2000, updatedAt: 1800000000 },
  volume24h: 7, trades24h: 4, buys24h: 3, sells24h: 1, priceChange24h: { interval: '24h', percent: 11 }
};
const day = { buys: 5, sells: 3, buyVolume: 9, sellVolume: 6, buyers: 4, sellers: 2, traders: 5, change: 25 };
const fiveMinutes = { buys: 1, sells: 2, buyVolume: 0.25, sellVolume: 0.5, buyers: 1, sellers: 2, traders: 3, change: -6 };
const market = { '5m': fiveMinutes, '1h': { ...day, change: 0 }, '6h': { ...day, change: null }, '24h': day };
const button = (panel, name) => panel.querySelectorAll('button').find(node => node.textContent.startsWith(name));
const value = (panel, label) => panel.querySelectorAll('.tk-market-cell')
  .find(cell => cell.firstChild.textContent === label).querySelector('strong').textContent;

test('market window data uses indexed totals and retains the selected window through a refresh', async t => {
  const dom = installFakeDom();
  t.after(() => dom.body.replaceChildren());
  const { panel, setActivity, setHolders } = tokenMarket({ ...token, circulatingSupply: '2000000', stale: true }, 'ETH');
  const metrics = panel.querySelector('.tk-market-key-values').querySelectorAll('.tk-market-tile');
  assert.equal(metrics[1].textContent, 'FDV$10B');
  assert.equal(metrics[2].textContent, 'Float cap$20M');
  assert.match(panel.textContent, /Indexed market data is delayed/);
  assert.equal(panel.dataset.period, '24h');
  assert.equal(value(panel, 'Volume'), '$14K');
  assert.equal(value(panel, 'Traders'), '—');
  assert.equal(button(panel, '24h').getAttribute('aria-label'), '24 hours, +11%');
  assert.match(panel.querySelector('.tk-market-liquidity').textContent, /\$4K/);
  assert.equal(panel.querySelector('.tk-market-liquidity').querySelector('span').getAttribute('aria-label'), 'Liquidity locked');

  const five = button(panel, '5m');
  five.click();
  assert.equal(value(panel, 'Volume'), '—');
  const api = t.mock.fn(async url => {
    assert.equal(url, `terminal?network=${token.network}&token=${token.address}`);
    if (api.mock.callCount() === 0) throw Error('Index temporarily unavailable');
    return { market };
  });
  const ctx = { api, currentChain: () => token.network, mode: 'testnet', wallet: { address: null }, state: { disconnected: true } };
  const { position } = holderTerminal(ctx, token, { onMarket: setActivity });
  dom.body.replaceChildren(panel, position);
  await setImmediate();
  button(position, 'Retry').click();
  await setImmediate();
  assert.equal(api.mock.callCount(), 2);
  assert.match(position.textContent, /Connect a wallet to see your holdings/);
  assert.equal(five.getAttribute('aria-pressed'), 'true');
  assert.equal(five.getAttribute('aria-label'), '5 minutes, -6%');
  assert.equal(button(panel, '24h').getAttribute('aria-pressed'), 'false');
  assert.equal(value(panel, 'Trades'), '3');
  assert.equal(value(panel, 'Sell volume'), '$1K');
  assert.equal(value(panel, 'Sellers'), '2');
  const [tradeMeter, volumeMeter] = panel.querySelectorAll('.tk-market-meter');
  for (const meter of [tradeMeter, volumeMeter]) assert.deepEqual(meter.children.map(child => child.style.flexGrow), [1 / 3, 2 / 3]);
  setHolders('50+');
  assert.equal(panel.querySelector('.tk-market-holders').querySelector('strong').textContent, '50+');

  const updated = tokenMarket(token, 'ETH', { previous: panel }).panel;
  assert.equal(updated.dataset.period, '5m');
  assert.equal(value(updated, 'Trades'), '3');
  button(updated, '24h').click();
  assert.equal(value(updated, 'Trades'), '8');
  assert.equal(value(updated, 'Volume'), '$30K');
  assert.equal(value(updated, 'Traders'), '5');
});

function chartFixture(t, network, source, subject = token) {
  const dom = installFakeDom();
  dom.documentElement.dataset.theme = 'light';
  t.mock.timers.enable({ apis: ['setInterval'] });
  const globals = {
    window: new EventTarget(), requestAnimationFrame: callback => queueMicrotask(callback),
    getComputedStyle: () => ({ getPropertyValue: () => '' }), MutationObserver: class { disconnect() {} }
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (original) Object.defineProperty(globalThis, key, original); else delete globalThis[key]; });
  }
  t.mock.method(globalThis, 'fetch', async path => {
    assert.equal(path, `/api/public/dex-chart?network=${network}&token=${subject.address}`);
    return Response.json(source);
  });
  t.after(() => dom.body.replaceChildren());
  return {
    dom,
    ctx: { mode: 'testnet', api: async () => [] }
  };
}

test('GMGN chart switches to indexed candles and back, keeping the latest price source', async t => {
  const embed = `https://www.gmgn.cc/kline/base/${token.address}?theme=dark&interval=15`;
  const page = `https://gmgn.ai/base/token/${token.address}`;
  const { dom, ctx } = chartFixture(t, token.network, { embed, page });
  const chart = workspaceChart(ctx, token, 'ETH', token.network, 'First price reference');
  dom.body.replaceChildren(chart);
  chart.setTradeCount('100+');
  await setImmediate();
  const frame = chart.querySelector('iframe.tk-gmgn');
  assert.equal(new URL(frame.getAttribute('src')).searchParams.get('theme'), 'light');
  assert.equal(chart.querySelector('a.tk-pill').href, page);
  chart.updateMarket(token, 'Updated price reference');
  const actions = chart.querySelector('.tk-chart-actions');
  button(actions, 'Elpida chart').click();
  await setImmediate();
  assert.equal(chart.querySelector('iframe.tk-gmgn'), null);
  assert.ok(chart.querySelector('.terminal-chart'));
  assert.match(chart.querySelector('.chart-note').textContent, /Executed trades only/);
  assert.equal(chart.querySelector('.tk-foot').textContent, 'Updated price reference');
  button(actions, 'GMGN chart').click();
  assert.ok(chart.querySelector('iframe.tk-gmgn'));
});

test('an unsupported chart network falls back to Elpida and unpriced totals stay blank', async t => {
  const listed = { ...token, network: 'hyperevm-mainnet', quoteSymbol: 'HYPE', usdReference: null };
  const { dom, ctx } = chartFixture(t, listed.network, { embed: null, page: null });
  const chart = workspaceChart(ctx, listed, 'HYPE', listed.network, 'No dollar price reference');
  const { panel, setActivity } = tokenMarket(listed, 'HYPE');
  setActivity(market);
  dom.body.replaceChildren(chart, panel);
  await setImmediate();
  assert.ok(chart.querySelector('.terminal-chart'));
  assert.equal(chart.querySelector('iframe.tk-gmgn'), null);
  assert.ok(chart.querySelector('.tk-chart-actions').querySelectorAll('button').every(control => control.hidden));
  assert.match(chart.querySelector('.chart-overlay').textContent, /HYPE has no dollar price reference/);
  assert.equal(value(panel, 'Volume'), '—');
  assert.equal(value(panel, 'Trades'), '8');
});

test('Liquidity is the whole locked pool at today\'s price, with what buyers paid in under it (7 December 2026)', t => {
  const dom = installFakeDom();
  t.after(() => dom.body.replaceChildren());
  // 2 ETH paid in, 600M tokens still in the pool at 0.000001 ETH: 2 + 600 = 602 ETH, at $2,000.
  const { panel } = tokenMarket({ ...token, spotPrice: '0.000001', poolTokens: '600000000' }, 'ETH');
  const cell = panel.querySelector('.tk-market-liquidity');
  assert.match(cell.textContent, /^\$1\.2M/);
  assert.equal(cell.querySelector('.tk-market-paid').textContent, '$4K paid in');
  // Nothing bought yet: 1B tokens at 0.000001 ETH = 1,000 ETH, all on the token side; paid in is $0.
  const fresh = tokenMarket({ ...token, spotPrice: '0.000001', poolTokens: '1000000000', reserve: '0' }, 'ETH').panel.querySelector('.tk-market-liquidity');
  assert.match(fresh.textContent, /^\$2M/); assert.equal(fresh.querySelector('.tk-market-paid').textContent, '$0 paid in');
});

test('the swap button connects the wallet when none is connected, and the curve uses plain words', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../apps/web/token-page.mjs', import.meta.url), 'utf8');
  assert.match(src, /submit\.textContent = connected \? `\$\{side === 'buy' \? 'Buy' : 'Sell'\} \$\$\{token\.symbol\}` : 'Connect wallet';/);
  assert.match(src, /if \(!connected\) submit\.addEventListener\('click', event => \{ event\.preventDefault\(\); document\.getElementById\('account-button'\)\?\.click\(\); \}\);/);
  assert.doesNotMatch(src, /Connect your wallet using the button above/);
  assert.match(src, /Left until graduation: /); assert.match(src, /'Buy all remaining'/);
  assert.doesNotMatch(src, /Curve remaining: |'Complete curve'/);
});

test('a quiet token opens on the Elpida chart, with GMGN one click away (7 December 2026)', async t => {
  const quiet = { ...token, address: '0x2222222222222222222222222222222222222222' };
  const embed = `https://www.gmgn.cc/kline/base/${quiet.address}?theme=dark&interval=15`;
  const { dom, ctx } = chartFixture(t, quiet.network, { embed, page: `https://gmgn.ai/base/token/${quiet.address}` }, quiet);
  const chart = workspaceChart(ctx, quiet, 'ETH', quiet.network, 'Price reference');
  dom.body.replaceChildren(chart);
  chart.setTradeCount('13');
  await setImmediate();
  assert.equal(chart.querySelector('iframe.tk-gmgn'), null);
  assert.ok(chart.querySelector('.terminal-chart'));
  const actions = chart.querySelector('.tk-chart-actions');
  button(actions, 'GMGN chart').click();
  assert.ok(chart.querySelector('iframe.tk-gmgn'));
});

test('Float cap hides without a circulating figure; 0 holders after trades says every buyer sold', t => {
  const dom = installFakeDom();
  t.after(() => dom.body.replaceChildren());
  const { panel, setHolders } = tokenMarket({ ...token }, 'ETH');
  assert.equal(panel.querySelector('.tk-market-key-values').querySelectorAll('.tk-market-tile').length, 2);
  setHolders('0', '13');
  assert.match(panel.querySelector('.tk-market-holders').textContent, /every buyer has sold/);
  setHolders('4', '13');
  assert.doesNotMatch(panel.querySelector('.tk-market-holders').textContent, /every buyer/);
});

test('the swap shows where a V2 token graduates, from its own launchpad terms (7 December 2026)', async () => {
  await import('./helpers/browser-modules.mjs');
  const { graduationCap } = await import('../apps/web/token-page.mjs');
  const low = { factory: '0x84B5af2d2fa874833838Ad0BF7bAEaDA075A129A', hook: '0x00000000000000000000000000000000000000aa', model: 'lowcap-hook',
    terms: { startMcapUsd: 3000, graduationMcapUsd: 30000, launchFeeUsd: 10, virtualToken: '1111111111111111111111111111' } };
  const ctx = { networkByKey: key => key === 'bnb-mainnet' ? { key, v2: { lowcap: low } } : null };
  const v2 = { network: 'bnb-mainnet', deploymentModel: 'v2-hook', launchpad: 'lowcap-hook', factory: low.factory.toLowerCase(), v2FeeBps: 125 };
  const grad = graduationCap(ctx, v2);
  assert.ok(grad, 'a $3K launchpad token has a graduation line');
  assert.equal(grad.label, '$30K');
  assert.equal(graduationCap(ctx, { ...v2, graduated: true }), null);
  assert.equal(graduationCap(ctx, { ...v2, factory: '0x0000000000000000000000000000000000000001' }), null);
  const src = (await import('node:fs')).readFileSync(new URL('../apps/web/token-page.mjs', import.meta.url), 'utf8');
  assert.match(src, /`Market cap \$\$\{compact\(capUsd\)\} · graduates at \$\{grad\.label\}`/);
});
