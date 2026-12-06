import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import './helpers/browser-modules.mjs';
import { installFakeDom } from './helpers/fake-dom.mjs';
const { renderToken } = await import('../apps/web/token-page.mjs');

const token = {
  address: '0x1111111111111111111111111111111111111111',
  creator: '0x2222222222222222222222222222222222222222',
  name: 'Garden Markets', symbol: 'GARDEN', network: 'base-mainnet', pair: 'native', quoteSymbol: 'ETH',
  supply: '1000000000', sold: '200', spotPrice: '0.005', reserve: '2', liquidityLocked: true,
  usdReference: { status: 'fresh', usd: 2000, updatedAt: 1800000000 },
  metadata: { image: 'https://example.com/icon.png', banner: 'https://example.com/banner.png',
    description: 'A community for on-chain markets.', website: 'https://example.com' }
};
const trade = { side: 'buy', account: token.creator, timestamp: 1800000000, tokenAmount: '200', quoteAmount: '1' };
const holders = [{ address: token.creator, balance: '200', supplyShare: 0.0000002 }];
const day = { buys: 5, sells: 3, buyVolume: 9, sellVolume: 6, buyers: 4, sellers: 2, traders: 5, change: 25 };
const fiveMinutes = { buys: 1, sells: 2, buyVolume: 1, sellVolume: 2, buyers: 1, sellers: 2, traders: 3, change: -6 };
const market = { '5m': fiveMinutes, '1h': { ...day, change: 0 }, '6h': { ...day, change: null }, '24h': day };

function fixture(t, listed = token, { rejectMarket = false, useEmbed = true } = {}) {
  const doc = installFakeDom();
  doc.documentElement.dataset.theme = 'light';
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const globals = {
    window: new EventTarget(), location: { origin: 'https://elpida.example', hash: '#/token' },
    requestAnimationFrame: callback => queueMicrotask(callback),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    MutationObserver: class { disconnect() {} }
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (original) Object.defineProperty(globalThis, key, original); else delete globalThis[key]; });
  }
  const embed = `https://www.gmgn.cc/kline/base/${listed.address}?theme=dark&interval=15`;
  const pageLink = `https://gmgn.ai/base/token/${listed.address}`;
  const lookup = t.mock.method(globalThis, 'fetch', async path => {
    assert.match(path, new RegExp(`^/api/public/dex-chart\\?network=${listed.network}&token=${listed.address}$`));
    return Response.json(useEmbed ? { embed, page: pageLink } : { embed: null, page: null });
  });
  const wallet = { address: null, net: { key: listed.network, mainnet: true, nativeCurrency: { symbol: 'ETH' } },
    dex: { name: 'Uniswap v4' } };
  const requests = [];
  const ctx = {
    config: { siteMode: 'mainnet' }, state: { tokens: [listed], disconnected: true }, mode: 'testnet', wallet,
    currentChain: () => listed.network, envLabel: () => 'Base',
    api: async path => {
      requests.push(path);
      if (path.startsWith('terminal?')) {
        if (rejectMarket) { rejectMarket = false; throw Error('Index temporarily unavailable'); }
        return { market };
      }
      if (path.startsWith('creator-fees?')) return { status: 'ready', assets: [{ amount: '0.01', symbol: 'ETH' }], indexedBlock: 50 };
      if (path.includes('/holders')) return holders;
      if (path.includes('/trades')) return [trade];
      if (path.includes('/candles')) return [];
      throw Error(`Unexpected request: ${path}`);
    }
  };
  function render(previousPage) {
    const page = renderToken(ctx, listed.address, { previousPage });
    if (page !== previousPage) doc.body.replaceChildren(page);
    return page;
  }
  t.after(() => doc.body.replaceChildren());
  return { render, lookup, requests };
}

const button = (panel, name) => panel.querySelectorAll('button').find(node => node.textContent.startsWith(name));
const value = (panel, label) => panel.querySelectorAll('.tk-market-cell')
  .find(cell => cell.firstChild.textContent === label)?.querySelector('strong').textContent;

test('token workspace loads creator branding, indexed activity, and the chart on the token network', async t => {
  const { render, lookup } = fixture(t);
  const page = render();
  await setImmediate();
  const profile = page.querySelector('.tk-profile');
  assert.equal(profile.querySelector('h1').textContent, token.name);
  assert.equal(profile.querySelector('img.token-banner').getAttribute('src'), token.metadata.banner);
  assert.equal(profile.querySelector('.tk-avatar img').getAttribute('src'), token.metadata.image);
  assert.match(page.querySelector('.tk-description').textContent, /A community for on-chain markets/);
  assert.match(page.querySelector('.tk-records').textContent, /1 of 1 recent trades/);
  const panel = page.querySelector('.tk-market');
  assert.equal(panel.dataset.period, '24h');
  assert.equal(value(panel, 'Trades'), '8');
  assert.equal(value(panel, 'Volume'), '$30K');
  assert.equal(value(panel, 'Traders'), '5');
  assert.equal(panel.querySelector('.tk-market-holders strong').textContent, '1');
  assert.match(panel.querySelector('.tk-market-liquidity').textContent, /\$4K/);
  const frame = page.querySelector('iframe.tk-gmgn');
  assert.equal(new URL(frame.getAttribute('src')).searchParams.get('theme'), 'light');
  assert.equal(lookup.mock.callCount(), 1);

  const five = button(panel, '5m');
  five.click();
  assert.equal(five.getAttribute('aria-pressed'), 'true');
  assert.equal(five.getAttribute('aria-label'), '5 minutes, -6%');
  assert.equal(button(panel, '24h').getAttribute('aria-pressed'), 'false');
  assert.equal(value(panel, 'Buys'), '1');
  assert.equal(value(panel, 'Sell volume'), '$4K');
  assert.equal(value(panel, 'Sellers'), '2');
  assert.deepEqual(panel.querySelector('.tk-market-meter').children.map(child => child.style.flexGrow), [1, 2]);

  assert.equal(render(page), page);
  await setImmediate();
  assert.equal(page.querySelector('iframe.tk-gmgn'), frame);
  assert.equal(lookup.mock.callCount(), 1);
  assert.equal(page.querySelector('.tk-market').dataset.period, '5m');
  assert.equal(value(page.querySelector('.tk-market'), 'Trades'), '3');
  button(page.querySelector('.tk-tabs'), 'Holders').click();
  await setImmediate();
  assert.match(page.querySelector('.tk-records').textContent, /1 holders/);
});

test('token workspace keeps indexed activity available through chart switching and terminal API retry', async t => {
  const listed = { ...token, metadata: { image: token.metadata.image }, volume24h: 7, trades24h: 4, buys24h: 3, sells24h: 1,
    priceChange24h: { interval: '24h', percent: 11 } };
  const { render, requests } = fixture(t, listed, { rejectMarket: true });
  const page = render();
  await setImmediate();
  assert.equal(page.querySelector('img.token-banner'), null);
  const panel = page.querySelector('.tk-market');
  assert.equal(value(panel, 'Volume'), '$14K');
  assert.equal(value(panel, 'Traders'), '—');
  assert.equal(button(panel, '24h').getAttribute('aria-label'), '24 hours, +11%');
  button(panel, '5m').click();
  assert.equal(value(panel, 'Volume'), '—');
  button(page.querySelector('.position-panel'), 'Retry').click();
  await setImmediate();
  assert.equal(panel.dataset.period, '5m');
  assert.equal(value(panel, 'Volume'), '$6K');
  assert.equal(requests.filter(path => path.startsWith('terminal?')).length, 2);
  button(page.querySelector('.tk-chart-actions'), 'Elpida chart').click();
  await setImmediate();
  assert.ok(page.querySelector('.terminal-chart'));
  assert.equal(page.querySelector('iframe.tk-gmgn'), null);
  assert.match(page.querySelector('.chart-note').textContent, /Executed trades only/);
  button(page.querySelector('.tk-chart-actions'), 'GMGN chart').click();
  assert.ok(page.querySelector('iframe.tk-gmgn'));
  assert.equal(panel.dataset.period, '5m');
});

test('networks without a GMGN chart use Elpida candles and leave unpriced USD values blank', async t => {
  const listed = { ...token, network: 'hyperevm-mainnet', quoteSymbol: 'HYPE', usdReference: null };
  const { render } = fixture(t, listed, { useEmbed: false });
  const page = render();
  await setImmediate();
  assert.equal(page.querySelector('iframe.tk-gmgn'), null);
  assert.ok(page.querySelector('.terminal-chart'));
  assert.ok(page.querySelector('.tk-chart-actions').querySelectorAll('button').every(control => control.hidden));
  assert.match(page.querySelector('.chart-overlay').textContent, /HYPE has no dollar price reference/);
  assert.equal(value(page.querySelector('.tk-market'), 'Volume'), '—');
  assert.equal(value(page.querySelector('.tk-market'), 'Trades'), '8');
});
