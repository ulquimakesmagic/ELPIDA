// Figures for the analytics page's market-dashboard layout (18 December 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { usd, count, change, changeText, pairSplit, chainSplit, stockPairs, feeFlow, pctText, milestones, gridLines, airdropPool, monthFlow } from '../apps/web/analytics-figures.mjs';

test('dollars and counts read like a dashboard', () => {
  assert.equal(usd(0), '$0.00'); assert.equal(usd(0.004), '<$0.01'); assert.equal(usd(42.577), '$42.58');
  assert.equal(usd(293.09), '$293'); assert.equal(usd(7708.56), '$7.71K'); assert.equal(usd(104_630_000), '$104.63M');
  assert.equal(count(217), '217'); assert.equal(count(79_810), '79.81K');
});

test('change against the period before', () => {
  assert.equal(change(2171, 0), null, 'nothing to compare with');
  assert.equal(changeText(change(2171.44, 4041.66)), '−46%');
  assert.equal(changeText(change(113, 100)), '+13%');
  assert.equal(changeText(change(5, 5)), '0%');
  assert.equal(changeText(null), '');
});

const assets = [
  { network: 'solana-mainnet', chain: 'Solana', symbol: 'SOL', pair: 'native', volumeUsd: 2031, launches: 3 },
  { network: 'robinhood-mainnet', chain: 'Robinhood Chain', symbol: 'ETH', pair: 'native', volumeUsd: 3746, launches: 2 },
  { key: 'robinhood-mainnet:0x4a0e', network: 'robinhood-mainnet', chain: 'Robinhood Chain', symbol: 'SPCX', pair: 'xstock', volumeUsd: 39, launches: 1 },
  { key: 'bnb-mainnet:0xa9ee', network: 'bnb-mainnet', chain: 'BNB Chain', symbol: 'NVDAon', pair: 'xstock', volumeUsd: 254, launches: 1 },
  { network: 'bnb-mainnet', chain: 'BNB Chain', symbol: 'BNB', pair: 'native', volumeUsd: 101, launches: 2 },
  { network: 'base-mainnet', chain: 'Base', symbol: 'ETH', pair: 'native', volumeUsd: 11, launches: 1 },
  { network: 'base-mainnet', chain: 'Base', symbol: 'USDC', pair: 'native', volumeUsd: 5, launches: 0 },
];

test('volume and launches by pair', () => {
  const v = pairSplit(assets);
  assert.deepEqual(v.map(x => x.key), ['native', 'xstock', 'usdc']);
  assert.equal(Math.round(v[1].value), 293);
  assert.equal(v[2].value, 5, 'a USD-quoted pool counts as USDC');
  assert.ok(Math.abs(v.reduce((s, x) => s + x.share, 0) - 1) < 1e-9);
  assert.deepEqual(pairSplit(assets, 'launches').map(x => x.value), [8, 2, 0]);
  assert.deepEqual(pairSplit([]).map(x => x.share), [0, 0, 0]);
});

test('volume by chain keeps the three largest and groups the rest', () => {
  const c = chainSplit(assets);
  assert.deepEqual(c.map(x => x.label), ['Robinhood Chain', 'Solana', 'BNB Chain', 'Other chains']);
  assert.deepEqual(c.map(x => x.key), ['robinhood-mainnet', 'solana-mainnet', 'bnb-mainnet', 'other'], 'keyed by network for the chain icon');
  assert.equal(c[3].value, 16);
});

test('stocks and the coins paired with them', () => {
  assert.deepEqual(stockPairs(assets).map(s => [s.symbol, s.network, s.address, s.launches, s.volumeUsd]), [['NVDAon', 'bnb-mainnet', '0xa9ee', 1, 254], ['SPCX', 'robinhood-mainnet', '0x4a0e', 1, 39]]);
});

test('where the fees went adds up, and launch fees go to Elpida', () => {
  const g = { feesGeneratedUsd: 74.76, launchFeesUsd: 109.97, shares: { traderAirdrop: { earnedUsd: 37.38 }, creator: { earnedUsd: 22.43 }, treasury: { earnedUsd: 14.95 }, buybackBurn: { earnedUsd: 0 } } };
  const f = feeFlow(g);
  assert.ok(Math.abs(f.total - 184.73) < 1e-9);
  assert.ok(Math.abs(f.kept - 124.92) < 1e-9);
  assert.deepEqual(f.targets.map(t => t.key), ['traderAirdrop', 'creator', 'elpida'], 'a zero share is left out');
  const into = k => f.links.filter(l => l.to === k).reduce((s, l) => s + l.value, 0);
  for (const t of f.targets) assert.ok(Math.abs(into(t.key) - t.value) < 1e-9, t.key);
  const out = k => f.links.filter(l => l.from === k).reduce((s, l) => s + l.value, 0);
  for (const s of f.sources) assert.ok(Math.abs(out(s.key) - s.value) < 1e-9, s.key);
  assert.equal(pctText(f.kept / f.total), '68%');
  assert.equal(pctText(0.004), '<1%');
  assert.deepEqual(feeFlow({ feesGeneratedUsd: 0, launchFeesUsd: 0, shares: {} }), { total: 0, kept: 0, sources: [], targets: [], links: [] });
});

test('volume milestones count days from the first trade', () => {
  const day = 86400, t0 = 1795651200;
  const series = [0, 28.5, 6.3, 1.4, 25, 1385.3, 0, 142.6, 367.1, 9, 2.5, 3393.9].map((v, i) => ({ timestamp: t0 + i * day, volumeUsd: v }));
  const m = milestones(series);
  assert.deepEqual(m.reached.map(r => [r.level, r.days]), [[1000, 5], [5000, 11]]);
  assert.equal(m.next, 10000);
  assert.deepEqual(milestones([]), { reached: [], next: 1000, total: 0 });
});

test('grid lines for the chart', () => {
  assert.deepEqual(gridLines(0), []);
  assert.deepEqual(gridLines(300), [300, 200, 100]);
});

test('the airdrop pool matches the Rewards section: priced vaults now, at a past day, by network, and paid rounds', () => {
  const rewards = { deployed: true, chains: [
    { key: 'base-v23', network: 'base-mainnet', assets: { '0x0': { symbol: 'ETH', decimals: 18, usd: 2000 } }, airdrop: { assets: [{ asset: '0x0', size: '10000000000000000', series: [{ day: 100, size: '5000000000000000' }, { day: 200, size: '10000000000000000' }] }], rounds: [{ asset: '0x0', claimed: '1000000000000000' }] } },
    { key: 'elysium', network: 'elysium-mainnet', assets: { '0x0': { symbol: 'HYPE', decimals: 18, usd: 60 } }, airdrop: { assets: [{ asset: '0x0', size: '-312500000000000', series: [] }], rounds: [] } },
    { key: 'solana', name: 'Solana', assets: { So1: { symbol: 'SOL', decimals: 9, usd: 50 } }, airdrop: { assets: [{ asset: 'So1', size: '200000000', series: [{ day: 150, size: '100000000' }] }], rounds: [] } },
    { key: 'bnb', network: 'bnb-mainnet', assets: { s: { symbol: 'NVDAon', decimals: 18, usd: null } }, airdrop: { assets: [{ asset: 's', size: '1000000000000000000' }], rounds: [] } },
  ] };
  const p = airdropPool(rewards, 160);
  assert.equal(p.usd, 20 + 10, 'a negative balance counts as nothing');
  assert.equal(p.before, 10 + 5, 'each vault at the latest day on or before the cut-off');
  assert.deepEqual([...p.byNetwork], [['base-mainnet', 20], ['elysium-mainnet', 0], ['solana', 10]]);
  assert.equal(p.paidUsd, 2);
  assert.deepEqual([...p.unpriced], ['NVDAon']);
  assert.equal(airdropPool(null).usd, 0);
  assert.equal(airdropPool(rewards).before, null);
});

test('a month of fees becomes a fee flow; the airdrop is what is left of trading fees', () => {
  const f = monthFlow({ feesUsd: 53.98, launchFeesUsd: 49.91, creatorUsd: 16.19, revenueUsd: 60.71 });
  const by = k => f.targets.find(t => t.key === k)?.value;
  assert.ok(Math.abs(by('creator') - 16.19) < 1e-9);
  assert.ok(Math.abs(by('elpida') - 60.71) < 1e-9);
  assert.ok(Math.abs(by('traderAirdrop') - (53.98 - 16.19 - 10.8)) < 1e-9);
  assert.ok(Math.abs(f.total - (53.98 + 49.91)) < 1e-9);
});
