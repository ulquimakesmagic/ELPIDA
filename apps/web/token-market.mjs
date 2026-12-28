import { h, icon, fmtPrice, fmtValue, formatPrice, number, pricing } from './ui.mjs';
import { tr } from './i18n.mjs';
import { odometer } from './odometer.mjs';

const WINDOWS = [['5m', '5 minutes'], ['1h', '1 hour'], ['6h', '6 hours'], ['24h', '24 hours']];
const WALLET_COUNT_SOURCE = 'Distinct accounts recorded by the indexer. Pool recipients can be routers.';

export function tokenMarket(token, quote, { priceSource, liquidityNote, liquidityLabel = 'Liquidity', graduation = null, previous } = {}) {
  const price = pricing(token);
  const metric = (label, value, title) => h('div.tk-market-tile', { title }, h('span', label), value);
  const holders = h('strong', '—');
  const summary = h('div.tk-market-activity', { 'aria-live': 'polite' });
  const buttons = new Map();
  let selected = previous?.dataset.period ?? '24h';
  const periods = h('div.tk-market-periods', { role: 'group', 'aria-label': 'Market activity period' });
  const panel = h('section.tk-market', { 'aria-label': 'Market data' },
    token.stale ? h('p.callout.callout-warn.small', 'Indexed market data is delayed.') : null,
    h('div.tk-market-prices',
      metric('Price USD', odometer(fmtPrice(token), 'tk-price-value'), priceSource),
      metric(`${tr('Price')} ${quote}`, h('strong.tk-price-value', formatPrice(price.price, '')), 'Spot price in the trading pair')),
    h('div.tk-market-key-values',
      // The pair asset actually in the pool, $0 on a new token (Malik, 7 December 2026: the token side at today's price misled).
      // A Solana token still on its LaunchLab curve shows the SOL in the curve, labelled as such (Malik, 22 Dec 2026: a
      // new token's $0 read like a bug).
      metric(liquidityLabel, h('strong.tk-market-liquidity', token.reserve == null ? '—' : fmtValue(token.reserve, token),
        token.liquidityLocked === true ? h('span', { role: 'img', 'aria-label': 'Liquidity locked', title: 'Liquidity locked' }, icon('lock', 'icon-xs')) : null), liquidityNote),
      // Liquidity, Market cap, FDV (Malik, 8 December 2026). Market cap and FDV are the same figure, price × total supply:
      // the supply is fixed and fully minted at launch, so nothing is locked away from the market (as on Explore).
      metric('Market cap', h('strong', Number.isFinite(price.fdv) ? fmtValue(price.fdv, token) : '—'), 'Price × total supply'),
      metric('FDV', h('strong', Number.isFinite(price.fdv) ? fmtValue(price.fdv, token) : '—'), 'Price × total supply (fully diluted value)')),
    periods, summary,
    h('div.tk-market-holders', h('span', 'Holders'), holders),
    // Where the token graduates, by market cap, from its launchpad's terms (moved here from the swap, 7 December 2026).
    graduation ? h('div.tk-market-holders.tk-market-graduation', { title: 'Market cap at which the curve completes and the token graduates' }, h('span', 'Graduates at'), h('strong', `${graduation} market cap`)) : null);

  for (const [key, label] of WINDOWS) {
    const change = h('strong');
    const button = h('button', { type: 'button', on: { click: () => { selected = key; draw(); } } },
      h('span', key), change);
    buttons.set(key, { button, change, label });
    periods.append(button);
  }

  const count = value => value == null ? '—' : number(value, 0);
  const volume = value => value == null ? '—' : fmtValue(value, token);
  const cell = (label, text) => h('div.tk-market-cell', h('span', label), h('strong', text));
  function breakdown(totalLabel, total, leftLabel, left, rightLabel, right, leftShare, rightShare, title) {
    const sum = leftShare + rightShare;
    const hasSplit = leftShare >= 0 && rightShare >= 0 && sum > 0;
    return h('div.tk-market-breakdown', { title },
      cell(totalLabel, total),
      h('div.tk-market-split', h('div.tk-market-sides', cell(leftLabel, left), cell(rightLabel, right)),
        hasSplit ? h('div.tk-market-meter', { 'aria-hidden': 'true' },
          h('span', { style: { flexGrow: leftShare / sum } }), h('span', { style: { flexGrow: rightShare / sum } })) : null));
  }
  function draw() {
    panel.dataset.period = selected;
    for (const [key, { button, change, label }] of buttons) {
      const pct = panel.activity ? panel.activity[key]?.change
        : key === '24h' && token.priceChange24h?.interval === '24h' ? token.priceChange24h.percent : null;
      const hasChange = Number.isFinite(pct);
      change.className = hasChange && pct !== 0 ? (pct > 0 ? 'up' : 'down') : '';
      change.textContent = hasChange ? `${pct > 0 ? '+' : ''}${number(pct, 2)}%` : '—';
      button.setAttribute('aria-label', `${label}, ${hasChange ? change.textContent : 'price change unavailable'}`);
      button.setAttribute('aria-pressed', String(selected === key));
    }
    const data = panel.activity?.[selected], day = selected === '24h' ? token : null;
    const buys = data?.buys ?? day?.buys24h, sells = data?.sells ?? day?.sells24h;
    const totalVolume = data ? data.buyVolume + data.sellVolume : day?.volume24h;
    summary.replaceChildren(
      breakdown('Trades', count(data ? buys + sells : day?.trades24h), 'Buys', count(buys), 'Sells', count(sells), buys, sells),
      breakdown('Volume', volume(totalVolume), 'Buy volume', volume(data?.buyVolume), 'Sell volume', volume(data?.sellVolume), data?.buyVolume, data?.sellVolume),
      breakdown('Traders', count(data?.traders), 'Buyers', count(data?.buyers), 'Sellers', count(data?.sellers), data?.buyers, data?.sellers, WALLET_COUNT_SOURCE));
  }

  panel.activity = previous?.activity;
  draw();
  return {
    panel,
    setHolders: value => { holders.textContent = value ?? '—'; },
    setActivity: data => { panel.activity = data; draw(); }
  };
}
