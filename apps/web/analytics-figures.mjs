// Figures for the analytics page (Pons-style layout, Malik, 18 December 2026), worked out from the public analytics and
// fees APIs. Pure functions: no DOM, so they are tested on their own (tests/analytics-figures.test.mjs).

/** Dollars the way the page prints them: cents under $100, whole dollars under $1,000, then $1.57K, $2.4M. */
export function usd(n) {
  const v = Number(n) || 0;
  if (v > 0 && v < 0.01) return '<$0.01';
  if (v < 100) return '$' + v.toFixed(2);
  if (v < 1000) return '$' + Math.round(v).toLocaleString('en-US');
  return '$' + v.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 2 });
}

/** Whole numbers: 951, 1.2K, 79.81K. */
export const count = n => (Number(n) || 0).toLocaleString('en-US', { notation: (Number(n) || 0) >= 10000 ? 'compact' : 'standard', maximumFractionDigits: 2 });

/** Percent change from `previous` to `current`, or null when there is nothing to compare with. */
export function change(current, previous) {
  const c = Number(current), p = Number(previous);
  if (!Number.isFinite(c) || !Number.isFinite(p) || p <= 0) return null;
  return (c - p) / p;
}

/** "+13%", "−46%", "0%". */
export const changeText = r => r === null ? '' : `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(Math.round(r * 100))}%`;

const PAIRS = [['native', 'Native coins'], ['xstock', 'Stocks'], ['usdc', 'USDC']];
const pairOf = a => a.pair === 'xstock' ? 'xstock' : /USD/i.test(a.symbol ?? '') ? 'usdc' : 'native';

/** Volume or launches split by what the coins are paired with, largest first, with each part's share. */
export function pairSplit(assets, field = 'volumeUsd') {
  const sums = new Map(PAIRS.map(([k]) => [k, 0]));
  for (const a of assets ?? []) sums.set(pairOf(a), sums.get(pairOf(a)) + (Number(a[field]) || 0));
  return shares(PAIRS.map(([key, label]) => ({ key, label, value: sums.get(key) })));
}

/** Volume by chain (keyed by network, so each row can show the chain's icon): the three largest, then "Other chains". */
export function chainSplit(assets) {
  const sums = new Map();
  for (const a of assets ?? []) { const k = a.network ?? a.chain; const x = sums.get(k) ?? { key: k, label: a.chain ?? k, value: 0 }; x.value += Number(a.volumeUsd) || 0; sums.set(k, x); }
  const list = [...sums.values()].filter(x => x.value > 0).sort((a, b) => b.value - a.value);
  const top = list.slice(0, 3), rest = list.slice(3).reduce((s, x) => s + x.value, 0);
  return shares(rest > 0 ? [...top, { key: 'other', label: 'Other chains', value: rest }] : top);
}

function shares(parts) {
  const total = parts.reduce((s, x) => s + x.value, 0);
  return parts.map(x => ({ ...x, share: total > 0 ? x.value / total : 0 }));
}

/** Stocks that Elpida coins are paired with: the network, the stock token's address and the coins launched against it. */
export function stockPairs(assets) {
  const map = new Map();
  for (const a of assets ?? []) {
    if (a.pair !== 'xstock') continue;
    const k = `${a.network}:${a.symbol}`, x = map.get(k) ?? { symbol: a.symbol, network: a.network, chain: a.chain, address: String(a.key ?? '').split(':')[1] ?? null, launches: 0, volumeUsd: 0 };
    x.launches += Number(a.launches) || 0; x.volumeUsd += Number(a.volumeUsd) || 0; map.set(k, x);
  }
  return [...map.values()].sort((a, b) => b.launches - a.launches || a.symbol.localeCompare(b.symbol));
}

/**
 * Where the fees went, from one scope of /api/public/fees (`mainnet` or `testnet`). Paid on: trading fees and launch
 * fees. Went to: the trader airdrop, creators, Elpida (its share plus launch fees) and, when a partner token has one,
 * buyback burns. Flows are the links between the two sides; amounts that are zero are left out.
 */
export function feeFlow(g) {
  const s = g?.shares ?? {}, earned = k => Number(s[k]?.earnedUsd) || 0;
  const trading = Number(g?.feesGeneratedUsd) || 0, launch = Number(g?.launchFeesUsd) || 0, total = trading + launch;
  const sources = [{ key: 'trading', label: 'Trading fees', value: trading }, { key: 'launch', label: 'Launch fees', value: launch }].filter(x => x.value > 0);
  const targets = [
    { key: 'traderAirdrop', label: 'Trader airdrop', value: earned('traderAirdrop') },
    { key: 'creator', label: 'Creators', value: earned('creator') },
    { key: 'buybackBurn', label: 'Partner buybacks', value: earned('buybackBurn') },
    { key: 'elpida', label: 'Elpida', value: earned('treasury') + launch },
  ].filter(x => x.value > 0);
  const links = [
    ...['traderAirdrop', 'creator', 'buybackBurn'].map(k => ({ from: 'trading', to: k, value: earned(k) })),
    { from: 'trading', to: 'elpida', value: earned('treasury') },
    { from: 'launch', to: 'elpida', value: launch },
  ].filter(x => x.value > 0);
  const pct = v => total > 0 ? v / total : 0;
  return { total, kept: earned('treasury') + launch, sources: sources.map(x => ({ ...x, share: pct(x.value) })), targets: targets.map(x => ({ ...x, share: pct(x.value) })), links };
}

/** "40%", "<1%". */
export const pctText = r => r > 0 && r < 0.01 ? '<1%' : `${Math.round(r * 100)}%`;

const STEPS = [1e3, 5e3, 1e4, 25e3, 5e4, 1e5, 25e4, 5e5, 1e6, 25e5, 5e6, 1e7, 25e6, 5e7, 1e8];

/**
 * Volume milestones from the all-time daily series: how many days after the first trade the running total first
 * reached each level, and the next level still ahead. Levels below the first one reached are not listed.
 */
export function milestones(series) {
  const days = (series ?? []).filter(b => Number.isFinite(b.timestamp));
  const first = days.find(b => (Number(b.volumeUsd) || 0) > 0);
  if (!first) return { reached: [], next: STEPS[0], total: 0 };
  let total = 0; const reached = [];
  for (const b of days) {
    total += Number(b.volumeUsd) || 0;
    for (const level of STEPS) if (total >= level && !reached.some(r => r.level === level)) reached.push({ level, days: Math.round((b.timestamp - first.timestamp) / 86400) + 1, at: b.timestamp });
  }
  return { reached, next: STEPS.find(l => l > total) ?? null, total };
}

/** Grid lines for a bar chart: the top of the scale and two thirds below it. */
export function gridLines(max) {
  const m = Number(max) || 0;
  return m > 0 ? [m, m * 2 / 3, m / 3] : [];
}

const unitsOf = (raw, decimals) => { try { return Number(BigInt(raw ?? 0)) / 10 ** decimals; } catch { return 0; } };
const metaOf = (chain, asset) => chain.assets?.[asset] ?? chain.assets?.[String(asset).toLowerCase()] ?? null;

/**
 * The trader airdrop pool from /api/public/v2-rewards, the same figures the Rewards section shows: what every chain's
 * airdrop vault holds now in dollars, what it held at `since` (from each vault's daily series), each network's part, and
 * what has been paid to traders in posted rounds. Assets without a price, and negative balances, are left out.
 */
export function airdropPool(rewards, since = null) {
  const out = { usd: 0, before: since === null ? null : 0, byNetwork: new Map(), paidUsd: 0, unpriced: new Set() };
  if (!rewards?.deployed) return out;
  for (const c of rewards.chains ?? []) {
    const network = c.network ?? c.key;
    for (const a of c.airdrop?.assets ?? []) {
      const m = metaOf(c, a.asset);
      if (!m?.usd) { if (unitsOf(a.size, m?.decimals ?? 18) > 0) out.unpriced.add(m?.symbol ?? 'an asset'); continue; }
      const now = Math.max(0, unitsOf(a.size, m.decimals)) * m.usd;
      out.usd += now; out.byNetwork.set(network, (out.byNetwork.get(network) ?? 0) + now);
      if (since !== null) {
        const past = [...(a.series ?? [])].filter(p => p.day <= since).at(-1);
        out.before += past ? Math.max(0, unitsOf(past.size, m.decimals)) * m.usd : 0;
      }
    }
    for (const r of c.airdrop?.rounds ?? []) { const m = metaOf(c, r.asset); if (m?.usd) out.paidUsd += Math.max(0, unitsOf(r.claimed, m.decimals)) * m.usd; }
  }
  return out;
}

/** One calendar month of /api/public/fees as a fee flow: the airdrop's part is what is left of trading fees. */
export function monthFlow(m) {
  const fees = Number(m.feesUsd) || 0, launch = Number(m.launchFeesUsd) || 0, creator = Number(m.creatorUsd) || 0, treasury = Math.max(0, (Number(m.revenueUsd) || 0) - launch);
  return feeFlow({ feesGeneratedUsd: fees, launchFeesUsd: launch, shares: { creator: { earnedUsd: creator }, treasury: { earnedUsd: treasury }, traderAirdrop: { earnedUsd: Math.max(0, fees - creator - treasury) } } });
}
