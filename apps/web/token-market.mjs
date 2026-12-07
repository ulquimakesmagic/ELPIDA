import { h, icon, fmtPrice, fmtValue, formatPrice, number, pricing } from './ui.mjs';
import { odometer } from './odometer.mjs';

const WINDOWS = [['5m', '5 minutes'], ['1h', '1 hour'], ['6h', '6 hours'], ['24h', '24 hours']];
const WALLET_COUNT_SOURCE = 'Distinct accounts recorded by the indexer. Pool recipients can be routers.';

export function tokenMarket(token, quote, { priceSource, liquidityNote, previous } = {}) {
  const price = pricing(token), floatCap = price.price * price.circulating;
  // A V2 pool holds the pair asset buyers paid in plus the token supply not yet bought; both are locked for good.
  const poolTokens = Number(token.poolTokens ?? 0) > 0 && Number.isFinite(price.price) ? Number(token.poolTokens) : 0;
  const poolValue = token.reserve == null ? null : Number(token.reserve) + poolTokens * price.price;
  const metric = (label, value, title) => h('div.tk-market-tile', { title }, h('span', label), value);
  const holders = h('strong', '—'), holderNote = h('small.tk-market-holder-note');
  const summary = h('div.tk-market-activity', { 'aria-live': 'polite' });
  const buttons = new Map();
  let selected = previous?.dataset.period ?? '24h';
  const periods = h('div.tk-market-periods', { role: 'group', 'aria-label': 'Market activity period' });
  const panel = h('section.tk-market', { 'aria-label': 'Market data' },
    token.stale ? h('p.callout.callout-warn.small', 'Indexed market data is delayed.') : null,
    h('div.tk-market-prices',
      metric('Price USD', odometer(fmtPrice(token), 'tk-price-value'), priceSource),
      metric(`Price ${quote}`, h('strong.tk-price-value', formatPrice(price.price, '')), 'Spot price in the trading pair')),
    h('div.tk-market-key-values',
      metric('Liquidity', h('strong.tk-market-liquidity', poolValue === null ? '—' : fmtValue(poolValue, token),
        token.liquidityLocked === true ? h('span', { role: 'img', 'aria-label': 'Liquidity locked', title: 'Liquidity locked' }, icon('lock', 'icon-xs')) : null,
        // The whole locked pool at today's price (Malik, 7 December 2026), and under it what buyers have actually paid in.
        poolTokens > 0 && token.reserve != null ? h('small.tk-market-paid', `${fmtValue(token.reserve, token)} paid in`) : null), liquidityNote),
      metric('FDV', h('strong', Number.isFinite(price.fdv) ? fmtValue(price.fdv, token) : '—'), 'Price × total supply'),
      // No Float cap tile until there is a circulating figure (Malik, 7 December 2026): "$0" read like a broken page.
      Number.isFinite(floatCap) && floatCap > 0 ? metric('Float cap', h('strong', fmtValue(floatCap, token)),
        'Price × indexed circulating supply, excluding curve or pool inventory and known dead balances') : null),
    periods, summary,
    h('div.tk-market-holders', h('span', 'Holders', holderNote), holders));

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
    // 0 holders after trades is right when every buyer sold, but reads like a bug without a word (7 December 2026).
    setHolders: (value, trades) => { holders.textContent = value ?? '—'; holderNote.textContent = String(value) === '0' && parseInt(trades, 10) > 0 ? ' · every buyer has sold' : ''; },
    setActivity: data => { panel.activity = data; draw(); }
  };
}
