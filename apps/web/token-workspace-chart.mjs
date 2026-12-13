import { h, icon } from './ui.mjs';
import { terminalChart } from './terminal-chart.mjs';

const localChartPreference = new Set();
const sourceKey='elpida:chart-provider';
function provider(value){try{if(value)localStorage.setItem(sourceKey,value);return localStorage.getItem(sourceKey);}catch{return null;}}

export function workspaceChart(ctx, token, quote, network, priceSource) {
  const stage = h('div.tk-chart-stage');
  const caption = h('p.tk-foot', { role: 'status' });
  const sourceLink = h('a.tk-pill', { target: '_blank', rel: 'noopener noreferrer', hidden: true }, 'Open on GMGN', icon('arrow-up-right', 'icon-sm'));
  const toggle = h('button.tk-pill', { type: 'button', hidden: true });
  const card = h('section.tk-card.tk-pricecard', { 'aria-labelledby': 'tk-chart-title' },
    h('div.tk-chart-header',
      h('div', h('h2#tk-chart-title', 'Price chart'), h('span.small.muted', `${token.symbol} / ${quote}`)),
      h('div.tk-chart-actions', toggle, sourceLink)), stage, caption);
  const expand = h('button.tk-pill',{type:'button','aria-pressed':'false',on:{click:()=>{
    if (card.classList.contains('hub-expanded')) collapse();
    else {
      card.classList.add('hub-expanded'); expand.textContent='Exit fullscreen';
      expand.setAttribute('aria-pressed','true');
    }
  }}},'Fullscreen');
  function collapse(){
    card.classList.remove('hub-expanded'); expand.textContent='Fullscreen';expand.setAttribute('aria-pressed','false');
  }
  card.addEventListener('keydown',e=>{if(e.key==='Escape')collapse();});
  card.querySelector('.tk-chart-header').append(expand);
  const key = `${network}:${token.address}`;
  let localChart, chartSource;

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
      provider('gmgn');localChartPreference.clear();
      showGmgn();
    } else {
      if (localChartPreference.size >= 100) localChartPreference.delete(localChartPreference.values().next().value);
      provider('elpida');localChartPreference.add(key);
      showElpida();
    }
  });
  card.refresh = () => localChart?.refresh?.();
  card.updateMarket = (nextToken, nextSource) => { token = nextToken; priceSource = nextSource; if(localChart){localChart.updateMarket?.(token);caption.textContent=nextSource;} };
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
        if (provider()==='elpida'||localChartPreference.has(key)||globalThis.location?.hash?.includes('chart=')) showElpida(); else showGmgn();
      })
      .catch(() => { if (card.isConnected) showElpida(); });
  }
  return card;
}
