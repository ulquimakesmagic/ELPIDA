// Public V2 rewards (analytics page, Rewards section): one read-only rewards index per network that has a pinned V2
// deployment in networks.mjs (`v2.shared`: hook, airdrop, holder, flywheel, block). No deployment, no section: the page
// hides it rather than showing invented figures. Never takes user RPCs or keys.
import { JsonRpcProvider, ZeroAddress, Contract, getAddress } from 'ethers';
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { V2RewardsIndexer, rewardsSyncError, toJson } from '../../packages/indexer/v2-rewards.mjs';
import { feeSplitOf, v2Launchpads, v2LaunchpadKey } from '../../packages/core/v2-economics.mjs';
import { usdOracles } from '../../packages/core/usd-oracles.mjs';
import { payoutStable } from '../../packages/core/payout-stable.mjs';
import { schedule } from '../../packages/core/v2-rounds.mjs';
import { monthOf } from './airdrop-payouts.mjs';
import { testPairReference } from '../../packages/core/pairs.mjs';
import { configuredIndexRpcUrls, serverRpcUrls } from '../../packages/core/mainnets.mjs';

const hostOf = u => { try { return new URL(u).host; } catch { return 'rpc'; } };
const TICK_MS = 60_000, FEED_MAX_AGE = 4 * 86_400, PRICE_TTL_MS = 5 * 60_000;
const FEED_ABI = ['function decimals() view returns(uint8)', 'function latestRoundData() view returns(uint80,int256,uint256,uint256,uint80)'];

/**
 * USD per unit of a stock pair asset, from its price feed (Malik, 11 Nov: every reward figure in USD, never in the pair
 * asset). The feed is the one the V2 factory prices launches with (`quoteFeeds`), else the test stock's own
 * `referenceFeed`. Null when there is no feed, or its answer is invalid or older than four days.
 */
export async function stockUsd(provider, factory, asset) {
  let feed = null;
  if (factory) try { const q = await new Contract(factory, ['function quoteFeeds(address) view returns(address feed,uint256 maxAge)'], provider).quoteFeeds(asset); if (BigInt(q[0]) !== 0n) feed = q[0]; } catch {}
  if (!feed) try { feed = await new Contract(asset, ['function referenceFeed() view returns(address)'], provider).referenceFeed(); } catch {}
  if (!feed || BigInt(feed) === 0n) return null;
  try {
    const f = new Contract(feed, FEED_ABI, provider), [decimals, round] = await Promise.all([f.decimals(), f.latestRoundData()]);
    const age = Math.floor(Date.now() / 1000) - Number(round[3]);
    if (round[1] <= 0n || round[4] < round[0] || age > FEED_MAX_AGE) return null;
    return Number(round[1]) / 10 ** Number(decimals);
  } catch { return null; }
}

export class V2RewardsService {
  /** `dataDir`: where each network's index snapshot is kept, so a deploy resumes instead of re-reading from deployment. */
  constructor({ networks, providerFactory = rpc => new JsonRpcProvider(rpc, undefined, { cacheTimeout: -1, batchMaxCount: 1 }), log = console.log, oracles = usdOracles(), dataDir = null, env = {} }) {
    this.log = log; this.entries = []; this.oracles = oracles; this.dataDir = dataDir;
    // One entry per launchpad (23 November 2026): the current one and any earlier one (`v2.previous`) of the network.
    // The V2.0 entry keeps the network's key (its saved snapshot resumes); a V2.3 entry is "<network>-v23".
    for (const net of networks.filter(n => n.v2?.shared?.hook)) for (const d of v2Launchpads(net).filter(x => x?.hook)) {
      const entryKey = v2LaunchpadKey(net, d), older = d !== net.v2.shared && d !== net.v2.lowcap;
      // Every configured RPC, in order: a node that keeps failing (pruned history after a restart re-sync, rate limits)
      // is swapped for the next one, as the trading indexer does (Malik, 11 Nov: Sepolia's vaults read $0 after a deploy).
      const rpcs = [...new Set([...configuredIndexRpcUrls(net, env), ...(net.mainnet ? serverRpcUrls(net, env) : []), net.rpcUrl, ...(net.rpcFallbacks ?? [])].filter(Boolean))], provider = providerFactory(rpcs[0]);
      this.providerFactory = providerFactory;
      this.entries.push({ net, key: entryKey, label: older ? `${net.name} · earlier launchpad` : net.name, deployment: d, provider, rpcs, rpc: 0, failures: 0, prices: new Map(), index: new V2RewardsIndexer({ provider, split: feeSplitOf(d.model), contracts: { hook: d.hook, airdrop: d.airdrop, holder: d.holder, flywheel: d.flywheel, usdcAirdrop: d.usdcAirdrop, usdcHolder: d.usdcHolder }, keeper: d.keeper, fromBlock: d.block, batchSize: 100, maxBatch: 5000, parallel: 4, onProgress: ix => this.save(entryKey, ix) }), busy: false });
      this.load(entryKey, this.entries.at(-1).index);
    }
  }
  get deployed() { return this.entries.length > 0; }
  start() {
    if (!this.deployed) return this;
    const run = () => {
      for (const entry of this.entries) {
        if (entry.busy) continue;
        entry.busy = true;
        entry.index.sync().then(() => {
          entry.failures = 0;
          this.save(entry.key, entry.index);
          return this.refreshPrices(entry);
        }).catch(error => {
          this.log(`[v2-rewards] ${entry.net.key}: ${rewardsSyncError(error)}`);
          this.failover(entry);
        }).finally(() => { entry.busy = false; });
      }
    };
    run(); this.timer = setInterval(run, TICK_MS); this.timer.unref?.();
    return this;
  }
  stop() { clearInterval(this.timer); }

  snapshotPath(key) { return this.dataDir ? resolve(this.dataDir, `v2-rewards-${key}.json`) : null; }
  /** Resume from the last snapshot of the same contracts (a different deployment starts over). */
  load(key, index) {
    const path = this.snapshotPath(key); if (!path) return;
    try { if (index.restore(readFileSync(path, 'utf8'))) this.log(JSON.stringify({ event: 'v2_rewards_resumed', network: key, nextBlock: index.next })); }
    catch (e) { if (e.code !== 'ENOENT') this.log(`[v2-rewards] ${key}: snapshot not used`); }
  }
  /** Written atomically (temporary file, then rename) after each sync and every few batches of a catch-up. */
  save(key, index) {
    const path = this.snapshotPath(key); if (!path) return;
    try { mkdirSync(this.dataDir, { recursive: true }); writeFileSync(`${path}.tmp`, index.snapshot()); renameSync(`${path}.tmp`, path); }
    catch { this.log(`[v2-rewards] ${key}: snapshot not saved`); }
  }

  /** After three failed syncs in a row, read from the network's next RPC (reads only; the index keeps its progress). */
  failover(e) {
    e.failures += 1;
    if (e.failures < 3 || e.rpcs.length < 2) return;
    const from = e.rpcs[e.rpc]; e.rpc = (e.rpc + 1) % e.rpcs.length; e.failures = 0;
    const old = e.provider; e.provider = this.providerFactory(e.rpcs[e.rpc]); e.index.provider = e.provider; e.index.maxBatch = e.index.ceiling; old?.destroy?.();
    this.log(JSON.stringify({ event: 'v2_rewards_rpc_failover', network: e.net.key, from: hostOf(from), to: hostOf(e.rpcs[e.rpc]) }));
  }

  /** Prices every non-native, non-stablecoin pair asset seen in the index from its feed (cached five minutes). */
  async refreshPrices(e, nowMs = Date.now()) {
    const stable = payoutStable(e.net, this.oracles)?.address?.toLowerCase(), usdc = this.oracles?.[e.net.key]?.usdc?.toLowerCase?.();
    const quotes = new Set([...e.index.tokens.values()].map(t => String(t.quote).toLowerCase()));
    for (const q of quotes) {
      if (BigInt(q) === 0n || q === stable || q === usdc) continue;
      const cached = e.prices.get(q);
      if (cached && nowMs - cached.at < PRICE_TTL_MS) continue;
      e.prices.set(q, { usd: await stockUsd(e.provider, e.deployment.factory, q), at: nowMs });
    }
  }

  /**
   * `prices`: the server's price snapshot (native USD per network); USD figures are only given with a fresh price.
   * `quotes(key)`: the network's V2 token records, for the symbol and decimals of ERC-20 pair assets (USDC at $1).
   */
  summary(prices = {}, now = Math.floor(Date.now() / 1000), quotes = () => []) {
    if (!this.deployed) return { deployed: false, chains: [] };
    return { deployed: true, updatedAt: now, chains: this.entries.map(({ net, index, key, label, deployment }) => {
      const p = prices[net.key], fresh = p?.status === 'fresh' && Number.isFinite(p.usd) && p.usd > 0;
      const assets = { [ZeroAddress]: { symbol: net.nativeCurrency.symbol, decimals: 18, usd: fresh ? p.usd : null } };
      // The payout stablecoin (USDC, USDG or a labelled test dollar) is always known, at $1.
      const stable = payoutStable(net, this.oracles);
      if (stable) assets[stable.address.toLowerCase()] = { symbol: stable.symbol, decimals: stable.decimals, usd: 1 };
      const priced = a => this.entries.find(x => x.key === key)?.prices.get(a)?.usd ?? null;
      // A stock's live feed first; a labelled test stock whose feed is unset falls back to its round test price, as the
      // token page does (testPairReference: test networks only).
      for (const t of quotes(net.key) ?? []) if (t?.quoteAddress && t.pair !== 'native' && !assets[t.quoteAddress.toLowerCase()]) { const a = t.quoteAddress.toLowerCase(); assets[a] = { symbol: t.quoteSymbol ?? 'token', decimals: Number(t.quoteDecimals ?? 18), usd: t.pair === 'usdc' ? 1 : priced(a) ?? testPairReference({ ...t, network: net.key })?.usd ?? null }; }
      // Pair assets the index saw that the public listings have not (yet): still priced when their feed answers.
      for (const [a, p] of this.entries.find(x => x.key === key)?.prices ?? []) if (!assets[a] && p.usd) assets[a] = { symbol: 'stock', decimals: 18, usd: p.usd };
      return { key, network: net.key, name: label, launchpad: deployment.model ?? 'v2-hook', split: deployment.split ?? null, explorer: net.explorer ?? null, testnet: !net.mainnet, mainnet: !!net.mainnet, assets, ...toJson(index.summary(now)) };
    }) };
  }

  /** The V2 flywheel's burns on one network (lowercase token → base units); empty where V2 is not deployed. */
  burnedByToken(key) { const out = new Map(); for (const e of this.entries.filter(x => x.net.key === key)) for (const [t, v] of e.index.burnedByToken()) out.set(t, v); return out; }

  /**
   * Each launchpad's trader airdrop payments and what its posted rounds have not sent yet, for the payouts page
   * (airdrop-payouts.mjs). A payment is a Claimed event; moves into a USDC distributor and keeper gas are not payments.
   */
  airdropPayouts(quotes = () => []) {
    return this.entries.map(({ net, index }) => {
      const stable = payoutStable(net, this.oracles), listed = quotes(net.key) ?? [], s = index.schedules.airdrop;
      const month = (round, at) => monthOf(s ? schedule(s).start(round) : at);
      const meta = asset => {
        if (BigInt(asset) === 0n) return { asset: 'native', symbol: net.nativeCurrency.symbol, decimals: 18, dollar: false };
        if (stable && stable.address.toLowerCase() === asset) return { asset, symbol: stable.symbol, decimals: stable.decimals, dollar: true };
        const t = listed.find(x => String(x?.quoteAddress).toLowerCase() === asset);
        return { asset, symbol: t?.quoteSymbol ?? 'token', decimals: Number(t?.quoteDecimals ?? 18), dollar: t?.pair === 'usdc' };
      };
      return { network: net.key, name: net.name, explorer: net.explorer ?? null, mainnet: !!net.mainnet, error: !!index.lastError || !index.lastSync,
        payouts: index.claims.filter(c => c.kind === 'airdrop').map(c => ({ month: month(c.round, c.time), wallet: getAddress(c.account), ...meta(c.asset), amount: c.amount, time: c.time, tx: c.tx })),
        unsent: [...index.rounds.airdrop.values()].filter(r => !r.expired).map(r => ({ month: month(r.round, r.postedAt), count: Math.max(0, r.recipients - r.paid.length) })) };
    });
  }

  payouts(wallet) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(String(wallet ?? ''))) throw new Error('Enter a wallet address.');
    // The network's payout dollar, coin and explorer come along, so the Portfolio can name amounts and link payments.
    return { wallet: wallet.toLowerCase(), chains: this.entries.map(({ net, index, key, label }) => {
      const stable = payoutStable(net, this.oracles);
      return { key, network: net.key, name: label, mainnet: !!net.mainnet, explorer: net.explorer ?? null, nativeSymbol: net.nativeCurrency?.symbol ?? null,
        stable: stable ? { address: stable.address.toLowerCase(), symbol: stable.symbol, decimals: stable.decimals } : null, payouts: toJson(index.payoutsOf(wallet)) };
    }) };
  }
}
