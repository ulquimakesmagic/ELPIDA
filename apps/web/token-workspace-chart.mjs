import { h, icon } from './ui.mjs';
import { terminalChart } from './terminal-chart.mjs';

const localChartPreference = new Set(), gmgnChartPreference = new Set();
/** Below this many indexed trades GMGN shows a few lonely candles, so the Elpida chart opens first (Malik, 7 December 2026). */
export const GMGN_MIN_TRADES = 20;

export function workspaceChart(ctx, token, quote, network, priceSource) {
  const stage = h('div.tk-chart-stage');
  const caption = h('p.tk-foot', { role: 'status' });
  const sourceLink = h('a.tk-pill', { target: '_blank', rel: 'noopener noreferrer', hidden: true }, 'Open on GMGN', icon('arrow-up-right', 'icon-sm'));
  const toggle = h('button.tk-pill', { type: 'button', hidden: true });
  const card = h('section.tk-card.tk-pricecard', { 'aria-labelledby': 'tk-chart-title' },
    h('div.tk-chart-header',
      h('div', h('h2#tk-chart-title', 'Price chart'), h('span.small.muted', `${token.symbol} / ${quote}`)),
      h('div.tk-chart-actions', toggle, sourceLink)), stage, caption);
  const key = `${network}:${token.address}`;
  let localChart, chartSource, tradeCount = null, decided = false, waitTimer = null;
  // GMGN is the default once a token has enough trades, or when the visitor picked it; otherwise the Elpida chart.
  const preferGmgn = () => !localChartPreference.has(key) && (gmgnChartPreference.has(key) || tradeCount === null || tradeCount >= GMGN_MIN_TRADES);
  function decide() {
    if (decided || !chartSource) return;
    decided = true; clearTimeout(waitTimer);
    if (preferGmgn()) showGmgn(); else showElpida();
  }

  function showElpida() {
    localChart = terminalChart(ctx, token, quote);
    stage.replaceChildren(localChart);
    caption.textContent = priceSource;
    toggle.textContent = 'GMGN chart';
  }

  function showGmgn() {
    localChart = null;
    const url = new URL(chartSource.embed);
    url.searchParams.set('theme', document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
    const frame = h('iframe.tk-gmgn', { src: url.href, title: `${token.symbol} / ${quote} chart on GMGN`,
      referrerPolicy: 'no-referrer', sandbox: 'allow-scripts allow-same-origin allow-popups' });
    frame.addEventListener('error', showElpida, { once: true });
    stage.replaceChildren(frame);
    caption.textContent = 'Chart data from GMGN';
    toggle.textContent = 'Elpida chart';
  }

  toggle.addEventListener('click', () => {
    if (localChart) {
      localChartPreference.delete(key);
      if (gmgnChartPreference.size >= 100) gmgnChartPreference.delete(gmgnChartPreference.values().next().value);
      gmgnChartPreference.add(key);
      showGmgn();
    } else {
      if (localChartPreference.size >= 100) localChartPreference.delete(localChartPreference.values().next().value);
      localChartPreference.add(key); gmgnChartPreference.delete(key);
      showElpida();
    }
  });
  card.refresh = () => localChart?.refresh?.();
  /** The page reports the indexed trade count ("13", "100+") once the trades load. */
  card.setTradeCount = value => { const n = parseInt(value, 10); if (!Number.isFinite(n)) return; tradeCount = n; decide(); };
  card.updateMarket = (nextToken, nextSource) => { token = nextToken; priceSource = nextSource; };
  if (!/^[a-z0-9-]+-mainnet$/.test(network) || ctx.mode === 'local') {
    showElpida();
  } else {
    stage.append(h('p.tk-chart-loading', { role: 'status' }, 'Loading chart…'));
    fetch(`/api/public/dex-chart?network=${encodeURIComponent(network)}&token=${encodeURIComponent(token.address)}`, { signal: AbortSignal.timeout(5000) })
      .then(response => response.ok ? response.json() : null)
      .then(source => {
        if (!card.isConnected) return;
        if (!source?.embed || !/^https:\/\/www\.gmgn\.cc\/kline\//.test(source.embed)) { showElpida(); return; }
        chartSource = source;
        toggle.hidden = false;
        if (/^https:\/\/gmgn\.ai\/[a-z]+\/token\//.test(source.page)) {
          sourceLink.href = source.page;
          sourceLink.hidden = false;
        }
        // Wait briefly for the trade count so a quiet token does not flash GMGN first; GMGN if it never comes.
        if (tradeCount !== null) decide(); else waitTimer = setTimeout(decide, 2500);
      })
      .catch(() => { if (card.isConnected) showElpida(); });
  }
  return card;
}
