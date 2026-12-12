// Home / Explore: the Trending strip and the Explore list with sort tabs, pair and chain
// chips, pagination and URL state (the Live feed column was removed on 5 November 2026: the top bar's Last sale strip covers it). One persistent controller per visit: refreshes
// update cards in place (keyed by network and address), so rolling numbers and flashes show real changes.
// Every figure comes from the indexers; a module with nothing to show is hidden, never filled in.
import { h, icon, short, number, avatar, tokenBanner, pricing, fmtMarketCap, fmtValue, progressOf, toast } from './ui.mjs';
import { odometer, setOdometer, changeDirection } from './odometer.mjs';
import { assetIcon, chainIcon, pairAssetIcon } from './chain-ui.mjs';
import { nowSeconds } from './clock.mjs';
import { isOfficial, OFFICIAL_LABEL } from './discovery.mjs';
/** Verification checkmark for Elpida's official token (8 December 2026). */
const officialTick = token => isOfficial(token) ? h('span.official-tick', { role: 'img', title: OFFICIAL_LABEL, 'aria-label': OFFICIAL_LABEL }, icon('badge-check', 'icon-xs')) : null;
import { devLabel } from '/curve-model.mjs';
import { PAIR_LIMITS } from '/pairs.mjs';
import { exploreModel, pageOf, pageButtons, trendingTokens, exploreStateFromHash, exploreHash, PER_PAGE_WIDE, isKothContender, kingOfTheHill, curveProgress, KOTH_PROGRESS } from './discovery.mjs';

const reducedMotion = () => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; } };
const keyOf = t => `${t.network ?? 'local'}:${String(t.address).toLowerCase()}`;
const CHAIN_FILTER_LABELS = { 'bnb-mainnet': 'BNB', 'robinhood-mainnet': 'Robinhood' };

/* ---------- Relative times ---------- */
function ago(seconds, { long = false } = {}) {
  const s = Math.max(0, Math.round(seconds));
  if (long) {
    const unit = s < 60 ? ['second', s] : s < 3600 ? ['minute', Math.floor(s / 60)] : s < 86400 ? ['hour', Math.floor(s / 3600)] : ['day', Math.floor(s / 86400)];
    return unit[1] === 0 ? 'just now' : `${unit[1]} ${unit[0]}${unit[1] === 1 ? '' : 's'} ago`;
  }
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`;
}
const TIME_FORMATS = {
  age: at => ago(nowSeconds() - at),
  'age-long': at => ago(nowSeconds() - at, { long: true }),
  bought: at => `Bought ${ago(nowSeconds() - at)}`,
};
/** <time> that keeps itself current (see tickTimes). `at` is in seconds. */
function timeNode(spec, at, format) {
  if (!at) return null;
  return h(spec, { dateTime: new Date(at * 1000).toISOString(), 'data-at': String(at), 'data-format': format, title: new Date(at * 1000).toLocaleString() }, TIME_FORMATS[format](at));
}
function tickTimes(root) { for (const node of root.querySelectorAll('time[data-at]')) { const text = TIME_FORMATS[node.dataset.format]?.(Number(node.dataset.at)); if (text && node.textContent !== text) node.textContent = text; } }

/* ---------- Small pieces ---------- */
function pairStack(token, nativeSymbol, networkName) {
  const label = `${token.quoteSymbol ?? nativeSymbol} pair on ${networkName}`;
  return h('span.pair-stack', { role: 'img', 'aria-label': label, title: label }, pairAssetIcon(token, nativeSymbol), chainIcon(token.network ?? 'local'));
}
function changePill(token) {
  const change = token.priceChange24h;
  // No "+0%" chip: an unchanged price shows nothing (Malik, 7 December 2026).
  if (!change || !Number.isFinite(change.percent) || Math.abs(change.percent) < 0.005) return null;
  const up = change.percent >= 0;
  return h(`span.pct-pill.${up ? 'pct-up' : 'pct-down'}`, { title: `${change.basis ?? '24h change'}` }, `${up ? '+' : ''}${number(change.percent, 2)}%`);
}
function curveLine(token) {
  if (token.graduated) return h('span.curve-done', icon('circle-check', 'icon-xs'), 'Graduated');
  const pct = progressOf(token);
  const fill = h('span', { style: `width:${pct}%` });
  return h('span.curve-line', { 'data-state': token.complete ? 'done' : 'open' },
    h('span.curve-track', { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(pct)), 'aria-label': 'Bonding curve progress' }, fill),
    h('span.curve-pct', token.complete ? 'Migrating' : `${number(pct, pct < 10 ? 1 : 0)}%`));
}
function updateCurve(node, token) {
  const bar = node.querySelector('.curve-track'), label = node.querySelector('.curve-pct');
  if (!bar || token.graduated) return;
  const pct = progressOf(token);
  bar.firstElementChild.style.width = `${pct}%`;
  bar.setAttribute('aria-valuenow', String(Math.round(pct)));
  label.textContent = token.complete ? 'Migrating' : `${number(pct, pct < 10 ? 1 : 0)}%`;
}
/** Figures shown on cards, with the raw numbers used to decide which way a change rolls. */
function figures(token) {
  const cap = pricing(token).marketCap, volume = token.volume24h;
  // A missing figure is left empty rather than a dash (Malik, 7 December 2026); a real zero still reads $0.
  const blank = text => (text === '—' ? '' : text);
  return { cap, capText: cap > 0 ? blank(fmtMarketCap(token)) : '', volume: volume == null ? null : Number(volume), volumeText: volume == null ? '' : blank(fmtValue(Number(volume), token)) };
}
function devBadge(token) {
  if (token.devBoughtPct == null) return null;
  const pct = Number(token.devHoldingPct ?? token.devBoughtPct);
  return h('span.dev-badge', { 'data-level': pct > 10 ? 'high' : 'ok', title: devLabel(token.devBoughtPct, token.devHoldingPct) }, `Dev ${number(pct, 1)}%`);
}
/** King of the Hill: a crown on every token with 80% or more of its curve sold (and on the king itself). */
function kothBadge(token, king) {
  if (!isKothContender(token)) return null;
  const crowned = king && keyOf(king) === keyOf(token);
  return h('span.koth-badge', { 'data-king': crowned ? 'true' : undefined, title: crowned ? 'King of the Hill: the token closest to graduating' : `King of the Hill contender: ${Math.round(KOTH_PROGRESS * 100)}% or more of its curve sold` }, icon('crown', 'icon-xs'), crowned ? 'King' : 'KOTH');
}
// No flywheel burn badge: the 50 / 30 / 20 model has no flywheel (Malik, 23 November 2026).
const burnBadge = () => null;
/** A scroller with prev/next buttons and edge fades that only show while there is more to scroll. */
function scroller(track, prev, next) {
  const sync = () => {
    const max = track.scrollWidth - track.clientWidth - 2;
    prev.disabled = track.scrollLeft <= 2; next.disabled = track.scrollLeft >= max;
    track.parentElement?.toggleAttribute('data-fade-start', track.scrollLeft > 2);
    track.parentElement?.toggleAttribute('data-fade-end', track.scrollLeft < max);
  };
  const go = way => track.scrollBy({ left: way * Math.max(160, track.clientWidth * 0.9), behavior: reducedMotion() ? 'auto' : 'smooth' });
  prev.addEventListener('click', () => go(-1)); next.addEventListener('click', () => go(1));
  track.addEventListener('scroll', sync, { passive: true });
  return sync;
}

/* ---------- Cards ---------- */
// Values roll only between two figures in the same unit (dollars, or the same pair asset).
const sameUnit = (a, b) => a.startsWith('$') === b.startsWith('$');
function staticSignature(t) { return JSON.stringify([isKothContender(t), t._king === true, t.name, t.symbol, t.metadata?.image ?? t.image ?? '', t.metadata?.banner, t.metadata?.brandingVersion, t.network, t.pair, t.quoteSymbol, !!t.graduated, !!t.complete, t.devBoughtPct, t.devHoldingPct, t.created, t.creator, t.flywheelBurned]); }

function listCard(token, ctx) {
  const f = figures(token), href = ctx.tokenHref(token), name = token.metadata?.name ?? token.name, symbol = token.metadata?.symbol ?? token.symbol;
  const isNew = token.created && nowSeconds() - token.created / 1000 < 86400;
  const cap = odometer(f.capText, 'lc-cap'), volume = odometer(f.volumeText, 'lc-volume'), change = h('span.lc-change', changePill(token));
  const bought = h('span.lc-bought', icon('clock', 'icon-xs'), token.lastBuyAt ? timeNode('time', token.lastBuyAt, 'bought') : h('span', 'No buys yet'));
  const card = h('article.list-card', { 'data-key': keyOf(token) },
    h('div.lc-media', avatar(token, 'lc-avatar'), isNew ? h('span.new-chip', 'New') : null, kothBadge(token, ctx.king?.())),
    h('div.lc-body',
      h('div.lc-top', h('h3.lc-name', h('a.lc-link', { href }, name), officialTick(token)), icon('arrow-up-right', 'icon-sm lc-go')),
      h('div.lc-meta', h('span.lc-pair', h('span.lc-ticker', `$${symbol}`), pairStack(token, ctx.nativeSymbol(token), ctx.networkName(token))), token.created ? [h('span.sep', { 'aria-hidden': 'true' }, '·'), timeNode('time.lc-age', Math.floor(token.created / 1000), 'age')] : null, devBadge(token), burnBadge(token)),
      h('div.lc-figures',
        h('div', h('span.lc-label', { title: 'Price × current total supply (FDV)' }, 'Market cap'), h('span.lc-cap-row', cap, change)),
        h('div.lc-right', h('span.lc-label', '24h volume'), volume)),
      curveLine(token)),
    h('div.lc-foot', bought, h('button.lc-copy', { type: 'button', 'aria-label': `Copy token address ${token.address}`, on: { click: () => copy(token.address) } }, h('span.mono', short(token.address)), icon('copy', 'icon-xs'))));
  card._sig = staticSignature(token);
  card._raw = f;
  card._update = next => {
    const g = figures(next), unit = sameUnit(g.capText, card._raw.capText);
    setOdometer(cap, g.capText, unit ? changeDirection(card._raw.cap, g.cap) : 0);
    setOdometer(volume, g.volumeText, unit && g.volume !== null && card._raw.volume !== null ? changeDirection(card._raw.volume, g.volume) : 0);
    updateCurve(card, next);
    change.replaceChildren(changePill(next) ?? '');
    const time = card.querySelector('.lc-bought time');
    if (next.lastBuyAt && Number(time?.dataset.at) !== next.lastBuyAt) bought.replaceChildren(icon('clock', 'icon-xs'), timeNode('time', next.lastBuyAt, 'bought'));
    card._raw = g;
  };
  return card;
}

function trendCard(token, rank, ctx) {
  const f = figures(token), href = ctx.tokenHref(token), name = token.metadata?.name ?? token.name, symbol = token.metadata?.symbol ?? token.symbol;
  const cap = odometer(f.capText, 'tc-value'), volume = odometer(f.volumeText, 'tc-value');
  const rankChip = h('span.rank-chip', `#${rank}`), pill = h('span.tc-pill', changePill(token));
  const priority = rank <= 2;
  const artwork = h('div.tc-media');
  const fallback = () => artwork.replaceChildren(avatar(token, 'tc-image', { priority }));
  const banner = tokenBanner(token, { priority, compact: true, onMissing: fallback });
  if (banner) artwork.append(banner); else fallback();
  const card = h('li.trend-item', { 'data-key': keyOf(token) }, h('article.trend-card',
    // The whole card opens the token; the name link is the one keyboard and screen reader users get.
    h('a.card-cover', { href, tabIndex: -1, 'aria-hidden': 'true' }),
    // The first trending logos are the home page's largest image on most screens: fetch them first, not lazily.
    artwork,
    h('div.tc-band',
      h('div.tc-heading', rankChip, h('h3.tc-name', h('a.tc-link', { href }, name), officialTick(token)), pill),
      h('span.tc-ticker', `$${symbol}`, pairStack(token, ctx.nativeSymbol(token), ctx.networkName(token)), kothBadge(token, ctx.king?.())),
      curveLine(token)),
    h('div.tc-stats', h('div', h('span.label-xs', { title: 'Price × current total supply (FDV)' }, 'Market cap'), cap), h('div', h('span.label-xs', '24h volume'), volume)),
    h('div.tc-foot', h('span.mono.tc-address', short(token.address)), token.created ? timeNode('time.mono.tc-age', Math.floor(token.created / 1000), 'age-long') : null)));
  card._sig = staticSignature(token);
  card._raw = f;
  card._update = (next, nextRank) => {
    const g = figures(next), unit = sameUnit(g.capText, card._raw.capText);
    setOdometer(cap, g.capText, unit ? changeDirection(card._raw.cap, g.cap) : 0);
    setOdometer(volume, g.volumeText, unit && g.volume !== null && card._raw.volume !== null ? changeDirection(card._raw.volume, g.volume) : 0);
    rankChip.textContent = `#${nextRank}`;
    pill.replaceChildren(changePill(next) ?? '');
    updateCurve(card, next);
    card._raw = g;
  };
  return card;
}

/** Re-uses cards whose identity is unchanged, so their numbers roll instead of re-rendering. */
/**
 * Trending glides sideways on its own, without end (Malik, 11 Nov): the cards are followed by a copy of themselves and
 * the strip wraps back by one set's width, so it never reaches an edge. The copies are hidden from assistive tech and
 * keyboard focus. Paused while the pointer, a finger or keyboard focus is on it, while the tab is hidden, and never
 * started for people who ask for reduced motion. The arrows still move it by hand.
 */
function loopCopies(track, enabled) {
  track.querySelectorAll(':scope > .trend-copy').forEach(n => n.remove());
  const originals = [...track.children];
  // Only when the cards overflow the strip; a short list stays still.
  if (!enabled || originals.length < 2 || track.scrollWidth <= track.clientWidth + 4) { track.classList.remove('auto-scroll'); return; }
  for (const node of originals) {
    const copy = node.cloneNode(true);
    copy.classList.add('trend-copy'); copy.classList.remove('card-enter'); copy.removeAttribute('data-key'); copy.setAttribute('aria-hidden', 'true');
    copy.querySelectorAll('a, button, [tabindex]').forEach(el => el.setAttribute('tabindex', '-1'));
    track.append(copy);
  }
  track.classList.add('auto-scroll');
}
function autoScroll(track, motion, pxPerSecond = 28) {
  let held = 0, last = 0, carry = 0, resumeTimer = null, frameId = 0;
  const hold = () => { held++; }, release = () => { held = Math.max(0, held - 1); last = 0; };
  const pauseFor = ms => { clearTimeout(resumeTimer); resumeTimer = setTimeout(() => { resumeTimer = null; last = 0; }, ms); };
  track.addEventListener('pointerenter', hold); track.addEventListener('pointerleave', release);
  track.addEventListener('focusin', hold); track.addEventListener('focusout', release);
  track.addEventListener('touchstart', () => pauseFor(4000), { passive: true });
  track.addEventListener('wheel', () => pauseFor(2500), { passive: true });
  const frame = time => {
    frameId = 0;
    if (!track.isConnected || !motion.matches) { last = 0; return; }
    schedule();
    const first = track.querySelector(':scope > .trend-copy');
    if (held || resumeTimer || document.hidden || !first) { last = 0; return; }
    if (!last) { last = time; return; }
    carry += Math.min(64, time - last) * pxPerSecond / 1000; last = time;
    const step = Math.floor(carry); if (!step) return;
    carry -= step; track.scrollLeft += step;
    const span = first.offsetLeft - track.firstElementChild.offsetLeft;
    if (span > 0 && track.scrollLeft >= span) track.scrollLeft -= span;
  };
  const schedule = () => { if (motion.matches && !frameId) frameId = requestAnimationFrame(frame); };
  motion.addEventListener('change', schedule);
  schedule();
  return () => { motion.removeEventListener('change', schedule); cancelAnimationFrame(frameId); clearTimeout(resumeTimer); };
}

function reconcile(container, items, cache, build, update) {
  const seen = new Set(), nodes = [];
  items.forEach((token, i) => {
    const key = keyOf(token); seen.add(key);
    let node = cache.get(key);
    if (node && node._sig !== staticSignature(token)) node = null;
    if (node) update(node, token, i);
    else {
      node = build(token, i); cache.set(key, node);
      // Enter once: drop the class when its own animation ends, so moving the card later does not replay it.
      node.classList.add('card-enter'); node.style.setProperty('--i', String(Math.min(i, 11)));
      const done = event => { if (event.target === node) { node.classList.remove('card-enter'); node.removeEventListener('animationend', done); } };
      node.addEventListener('animationend', done);
    }
    nodes.push(node);
  });
  for (const key of [...cache.keys()]) if (!seen.has(key)) cache.delete(key);
  // Move only what is out of place so focus and running animations survive a refresh.
  nodes.forEach((node, i) => { if (container.children[i] !== node) container.insertBefore(node, container.children[i] ?? null); });
  while (container.children.length > nodes.length) container.lastElementChild.remove();
}
async function copy(value) { try { await navigator.clipboard.writeText(value); toast('Address copied.', { kind: 'success' }); } catch { toast(value); } }

/* ---------- Controller ---------- */
/**
 * source: {
 *   tokens(): listed tokens (with 24h activity), networks(): chains for the chain chips,
 *   mode(): 'local' | 'testnet', errors(): networks that failed to load, tokenHref(token),
 *   nativeSymbol(token), networkName(token), prices(): [{symbol, usd, source, updatedAt}],
 *   onQuery(text): keeps the top bar search in step
 * }
 */
export function createExplore(source) {
  const state = { ...exploreStateFromHash(location.hash) };
  const listCache = new Map(), trendCache = new Map();
  let king = null;
  const ctx = { tokenHref: source.tokenHref, nativeSymbol: source.nativeSymbol, networkName: source.networkName, king: () => king };
  /* King of the Hill spotlight: the token closest to graduating, with every contender one click away. */
  const kothBody = h('div.koth-body');
  const kothSection = h('section.home-section.koth', { 'aria-labelledby': 'koth-title', hidden: true },
    h('div.section-head', h('div.section-title', h('h2#koth-title', icon('crown', 'icon-sm koth-crown'), 'King of the Hill'), h('span.section-sub', `Closest to graduating · ${Math.round(KOTH_PROGRESS * 100)}%+ of the curve sold`))),
    kothBody);
  function drawKoth(tokens) {
    king = kingOfTheHill(tokens);
    const contenders = tokens.filter(isKothContender).length;
    kothSection.hidden = !king;
    if (!king) { kothBody.replaceChildren(); return; }
    const pct = curveProgress(king) * 100, f = figures(king), name = king.metadata?.name ?? king.name, symbol = king.metadata?.symbol ?? king.symbol;
    kothBody.replaceChildren(h('article.koth-card',
      h('a.card-cover', { href: source.tokenHref(king), tabIndex: -1, 'aria-hidden': 'true' }),
      avatar(king, 'koth-avatar'),
      h('div.koth-main',
        h('h3.koth-name', h('a', { href: source.tokenHref(king) }, name), h('span.koth-ticker', `$${symbol}`)),
        h('span.koth-meta', pairStack(king, source.nativeSymbol(king), source.networkName(king)), h('span', `Market cap ${f.capText}`)),
        h('span.curve-line.koth-curve', { 'data-state': 'open' },
          h('span.curve-track', { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(pct)), 'aria-label': 'Bonding curve progress' }, h('span', { style: `width:${pct}%` })),
          h('span.curve-pct', `${number(pct, 1)}%`))),
      h('button.btn.btn-secondary.btn-sm.koth-all', { type: 'button', on: { click: () => { set({ tab: 'koth', page: 1 }); jumpToList(); } } },
        contenders > 1 ? `All ${number(contenders, 0)} contenders` : 'View contenders', icon('arrow-right', 'icon-sm accent-icon'))));
  }

  /* Trending */
  const trendTrack = h('ol.trend-track', { 'aria-label': 'Trending tokens' });
  const trendPrev = h('button.round-button', { type: 'button', 'aria-label': 'Previous trending tokens' }, icon('chevron-left', 'icon-sm'));
  const trendNext = h('button.round-button', { type: 'button', 'aria-label': 'Next trending tokens' }, icon('chevron-right', 'icon-sm'));
  const trending = h('section.home-section.trending', { 'aria-labelledby': 'trending-title', hidden: true },
    h('div.section-head', h('div.section-title', h('h2#trending-title', 'Trending'), h('span.section-sub', 'By 24h volume')),
      h('div.section-actions', h('button.btn.btn-secondary.btn-sm.view-all', { type: 'button', on: { click: () => { set({ tab: 'trending', page: 1 }); jumpToList(); } } }, 'View all', icon('arrow-right', 'icon-sm accent-icon')), trendPrev, trendNext)),
    h('div.scroll-fade', trendTrack));
  const syncTrend = scroller(trendTrack, trendPrev, trendNext);
  const trendMotion = matchMedia('(min-width: 601px) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
  const stopTrendMotion = autoScroll(trendTrack, trendMotion);

  /* Explore list */
  const launched = h('span.launched');
  const tabs = h('div.sort-tabs', { role: 'group', 'aria-label': 'Sort tokens' },
    [['trending', 'flame', 'Trending'], ['marketcap', 'chart-column', 'Market cap'], ['new', 'sprout', 'New pairs'], ['lastsale', 'clock', 'Last sale'], ['koth', 'crown', 'King of the Hill']].map(([key, glyph, label]) =>
      h('button.sort-tab', { type: 'button', 'data-tab': key, 'aria-pressed': 'false', on: { click: () => set({ tab: key, page: 1 }) } }, icon(glyph, 'icon-sm'), label)));
  const filter = h('input', { type: 'search', placeholder: 'Filter by name, ticker or address', 'aria-label': 'Filter tokens by name, ticker or address', autocomplete: 'off', value: state.query, on: { input: e => { set({ query: e.target.value, page: 1 }, { fromFilter: true }); } } });
  filter.spellcheck = false;
  const pairChips = h('div.chip-scroll', { role: 'group', 'aria-label': 'Paired with' });
  const chainChips = h('div.chip-scroll', { role: 'group', 'aria-label': 'Chain' });
  const pairRow = h('div.chip-row', h('span.chip-row-label', icon('sliders-horizontal', 'icon-xs'), 'Paired with'), pairChips);
  const chainRow = h('div.chip-row', { hidden: true }, h('span.chip-row-label', icon('globe', 'icon-xs'), 'Chain'), chainChips);
  const errors = h('p.small.error-text.explore-errors', { role: 'status' });
  const meta = h('div.list-meta', { 'aria-live': 'polite' });
  const grid = h('div.list-grid');
  const empty = h('div.list-empty');
  const pager = h('nav.pagination', { 'aria-label': 'Token pages' });
  const prices = h('div.price-note');

  const listSection = h('section.home-section.explore-section#explore', { 'aria-labelledby': 'explore-title' },
    h('div.explore-head', h('h2#explore-title', 'Explore'), launched),
    h('div.explore-controls', tabs, h('div.explore-tools', h('label.filter-field', icon('search', 'icon-sm'), filter))),
    pairRow, chainRow, errors,
    h('div.explore-body', { 'data-feed': 'false' }, h('div.explore-layout',
      h('div.explore-list', meta, grid, empty, pager))),
    prices);
  const tools = h('nav.hub-nav', { 'aria-label': 'Elpida tools' },
    ...[['pulse','Pulse','chart-candlestick'],['traders','Trader rewards','gift'],['studio','Launch Studio','sparkles'],['practice','Academy','book-open'],['transparency','Transparency','shield-check']]
      .map(([slug,title,glyph]) => h('a', { href: '#/'+slug }, icon(glyph,'icon-sm'), title)));
  const root = h('div.explore', h('h1.visually-hidden', 'Explore tokens'), tools, kothSection, trending, listSection);

  function jumpToList() { listSection.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' }); }
  function writeUrl() { const next = exploreHash(state); if (location.hash !== next && (location.hash || '#/') !== next) history.replaceState(history.state, '', next); }
  function set(patch, { fromFilter = false } = {}) {
    Object.assign(state, patch);
    if (!fromFilter && 'query' in patch && filter.value !== state.query) filter.value = state.query;
    if ('query' in patch) source.onQuery?.(state.query);
    writeUrl(); draw();
  }
  function perPage() { return PER_PAGE_WIDE; }

  function refreshTrendingScroll(left = trendTrack.scrollLeft) {
    loopCopies(trendTrack, trendMotion.matches);
    trendTrack.scrollLeft = left;
    syncTrend();
  }
  function drawTrending(tokens) {
    const list = trendingTokens(tokens, 10);
    trending.hidden = !list.length;
    if (!list.length) { trendTrack.replaceChildren(); trendCache.clear(); return; }
    // Rebuild the looping copies in the same task as the refresh and keep the strip where it was. Rebuilding them a frame
    // later (as before) painted the strip without its copies for a frame and snapped a scrolled strip back to its end,
    // so every data refresh made the row jump (live site, 15 Nov: 20 cards, then 10, then 20 again).
    const left = trendTrack.scrollLeft;
    reconcile(trendTrack, list, trendCache, (t, i) => trendCard(t, i + 1, ctx), (node, t, i) => node._update(t, i + 1));
    if (trendTrack.isConnected) refreshTrendingScroll(left);
    else requestAnimationFrame(() => { if (trendTrack.isConnected) refreshTrendingScroll(left); });
  }
  function drawChips(counts) {
    const nets = source.networks();
    const singleChain = state.chain !== 'all' && nets.length === 1 ? nets[0] : nets.find(n => n.key === state.chain);
    const limitFor = kind => singleChain && PAIR_LIMITS[singleChain.kind]?.[kind];
    pairChips.replaceChildren(...[['all', 'All'], ['native', 'Native'], ['usdc', 'USDC'], ['xstock', 'Stocks']].map(([key, label]) => {
      const limit = key !== 'all' && limitFor(key), count = counts.pair[key] ?? 0, active = state.pair === key;
      const glyph = key === 'all' ? icon('layers', 'icon-sm') : key === 'native' ? icon('coins', 'icon-sm') : key === 'usdc' ? assetIcon('USDC') : key === 'xstock' ? icon('chart-candlestick', 'icon-sm') : icon('layers', 'icon-sm');
      return h('button.filter-chip', { type: 'button', 'aria-pressed': String(active), disabled: !active && (!!limit || (key !== 'all' && count === 0)), title: limit || (key !== 'all' && count === 0 ? `No ${{ native: 'native-coin', usdc: 'USDC', xstock: 'stock-paired' }[key]} launches here yet` : undefined), on: { click: () => set({ pair: key, page: 1 }) } },
        key === 'all' ? null : glyph, h('span', label), h('span.chip-count', number(count, 0)));
    }));
    const showChains = source.mode() === 'testnet' && nets.length > 1;
    chainRow.hidden = !showChains;
    if (!showChains) { chainChips.replaceChildren(); return; }
    chainChips.replaceChildren(...[{ key: 'all', name: 'All chains' }, ...nets].map(net => {
      const count = counts.chain[net.key] ?? 0, active = state.chain === net.key;
      return h('button.filter-chip', { type: 'button', 'aria-pressed': String(active), disabled: !active && net.key !== 'all' && count === 0, title: net.key !== 'all' && count === 0 ? `No launches on ${net.name} yet` : undefined, on: { click: () => set({ chain: net.key, page: 1 }) } },
        net.key === 'all' ? icon('globe', 'icon-sm') : chainIcon(net.key), h('span', CHAIN_FILTER_LABELS[net.key] ?? net.name), h('span.chip-count', number(count, 0)));
    }));
  }
  function drawPager(view) {
    if (view.pages <= 1) { pager.replaceChildren(); pager.hidden = true; return; }
    pager.hidden = false;
    const go = page => () => { set({ page }); jumpToList(); };
    pager.replaceChildren(
      h('span.pager-note', `Showing ${number(view.from, 0)}–${number(view.to, 0)} of ${number(view.total, 0)} tokens`, h('small', `${perPage()} per page`)),
      h('div.pager-buttons',
        h('button.page-button', { type: 'button', 'aria-label': 'Previous page', disabled: view.page <= 1, on: { click: go(view.page - 1) } }, icon('chevron-left', 'icon-sm')),
        pageButtons(view.page, view.pages).map(p => p === '…' ? h('span.page-gap', { 'aria-hidden': 'true' }, '…') : h('button.page-button', { type: 'button', 'aria-label': `Page ${p}`, 'aria-current': p === view.page ? 'page' : undefined, on: { click: go(p) } }, String(p))),
        h('button.page-button', { type: 'button', 'aria-label': 'Next page', disabled: view.page >= view.pages, on: { click: go(view.page + 1) } }, icon('chevron-right', 'icon-sm'))));
  }
  function drawPrices() {
    const list = source.prices();
    if (!list.length) { prices.replaceChildren(); return; }
    prices.replaceChildren(h('details',
      h('summary', h('span', 'Dollar values use'), list.map(p => h('span.price-ref', assetIcon(p.symbol), h('strong', p.symbol), p.usd ? `$${number(p.usd, 2)}` : 'unavailable')), h('span.price-more', 'Sources')),
      h('ul', list.map(p => h('li', `${p.symbol}: ${p.source ?? 'Unavailable'}${p.updatedAt ? ` · updated ${new Date(p.updatedAt * 1000).toLocaleString()}` : ''}.`)),
        h('li', 'USDC pairs are valued at $1 (assumed parity). Other pairs stay in their own asset. Display reference only; launch fees are verified separately by the contracts.'))));
  }

  function draw() {
    const tokens = source.tokens() ?? [];
    // A chain chip from a shared link that this environment does not list falls back to all chains.
    if (state.chain !== 'all' && !source.networks().some(n => n.key === state.chain)) state.chain = 'all';
    launched.textContent = `· ${number(tokens.length, 0)} launched`;
    tabs.querySelectorAll('[data-tab]').forEach(b => { const on = b.dataset.tab === state.tab; b.setAttribute('aria-pressed', String(on)); b.classList.toggle('is-active', on); });
    const model = exploreModel(tokens, state);
    const view = { ...pageOf(model.items, state.page, perPage()), total: model.items.length };
    if (view.page !== state.page) { state.page = view.page; writeUrl(); }
    drawKoth(tokens);
    for (const t of tokens) t._king = !!king && keyOf(t) === keyOf(king);
    drawTrending(tokens);
    drawChips(model.counts);
    const failed = source.errors();
    errors.textContent = failed.length ? `Some networks could not load: ${failed.join(', ')}. Refresh to retry.` : '';
    errors.hidden = !failed.length;
    meta.hidden = !view.total;
    meta.replaceChildren(h('span', `Showing ${number(view.from, 0)}–${number(view.to, 0)} of ${number(view.total, 0)}`), ...(view.pages > 1 ? [h('span', `Page ${view.page} of ${view.pages}`)] : []));
    reconcile(grid, view.items, listCache, t => listCard(t, ctx), (node, t) => node._update(t));
    const filtered = state.query.trim() || state.pair !== 'all' || state.chain !== 'all' || state.tab === 'koth';
    empty.replaceChildren(view.total ? '' : tokens.length && filtered
      ? h('div.empty.empty-compact', h('h3', 'No tokens match'), h('p', state.tab === 'koth' && !state.query.trim() && state.pair === 'all' && state.chain === 'all' ? `No token has ${Math.round(KOTH_PROGRESS * 100)}% of its curve sold right now. The hill is open.` : 'Try another name, ticker or address, or clear the filters.'),
        h('button.btn.btn-secondary', { type: 'button', on: { click: () => set({ query: '', pair: 'all', chain: 'all', tab: state.tab === 'koth' ? 'trending' : state.tab, page: 1 }) } }, 'Clear filters'))
      : h('div.empty', h('img.brand-dark', { src: '/assets/brand/elpida-mark-dark.svg?v=mark-20261019', alt: '' }), h('img.brand-light', { src: '/assets/brand/elpida-mark.svg?v=mark-20261019', alt: '' }), h('h3', 'No launches yet'), h('p', source.mode() === 'local' ? 'Tokens you launch in the simulation appear here.' : 'Tokens launched on Elpida networks appear here as soon as they are indexed.'),
        h('a.btn-accent', { href: '#/launch' }, icon('plus', 'icon-sm'), 'Create a token')));
    empty.hidden = !!view.total;
    drawPager(view);
    drawPrices();
  }

  const timer = setInterval(() => { if (document.visibilityState === 'visible') tickTimes(root); }, 15000);
  const onResize = () => refreshTrendingScroll();
  addEventListener('resize', onResize, { passive: true });
  trendMotion.addEventListener('change', onResize);
  draw();
  return {
    root,
    /** New data from a refresh: cards update in place. */
    update() { draw(); },
    /** Kept for the app's refresh loop; Explore no longer shows a Live feed. */
    setTrades() {},
    /** A query typed in the top bar search. */
    setQuery(query,{reveal=false}={}) { if(query!==state.query||reveal){Object.assign(state,{query,page:1,...(reveal?{chain:'all',pair:'all',tab:'trending'}:{})});if(filter.value!==query)filter.value=query;writeUrl();draw();}if(reveal)jumpToList(); },
    revealSearch(){jumpToList();},
    /** The hash changed (a pasted or shared link): adopt its view state. */
    readUrl() { const next = exploreStateFromHash(location.hash); const changed = ['tab', 'pair', 'chain', 'query', 'page'].some(k => next[k] !== state[k]); if (!changed) return; Object.assign(state, next); if (filter.value !== state.query) filter.value = state.query; source.onQuery?.(state.query); draw(); },
    get query() { return state.query; },
    dispose() { clearInterval(timer); removeEventListener('resize', onResize); trendMotion.removeEventListener('change', onResize); stopTrendMotion(); },
  };
}

/** Placeholder while the first data loads: the Explore frame with shimmering cards. */
/**
 * The page's shape while tokens load: the Trending row and the Explore list at their real heights, so the real page
 * replaces it without moving anything below (PageSpeed, 14 Nov).
 */
export function exploreSkeleton() {
  return h('div.explore', { 'aria-busy': 'true' }, h('h1.visually-hidden', 'Explore tokens'),
    h('section.home-section.trending', { 'aria-hidden': 'true' }, h('div.section-head', h('div.section-title', h('h2', 'Trending'), h('span.section-sub', 'By 24h volume'))),
      h('div.scroll-fade', h('ul.trend-track', Array.from({ length: 5 }, () => h('li.trend-card.trend-skeleton', h('div.tc-media.skeleton'), h('div.tc-band'), h('div.skeleton.trend-skeleton-line')))))),
    h('section.home-section.explore-section', h('div.explore-head', h('h2', 'Explore'), h('span.launched', 'Loading…')),
      h('div.skeleton.explore-controls-skeleton', { 'aria-hidden': 'true' }),
      h('div.list-grid', Array.from({ length: 6 }, () => h('div.skeleton.list-skeleton', { 'aria-hidden': 'true' })))));
}
