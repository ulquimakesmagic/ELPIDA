// ELPIDA V2.0 rewards indexer: the figures behind the analytics page's Rewards section, read from chain events only.
//  - the V2 hook:      Launched (each token's quote), Fee (fees at the token's rate), FeesWithdrawn;
//  - the distributors: RootPosted, Claimed, ClaimFailed, Expired (trader airdrop and holder rewards);
//  - the flywheel:     BoughtAndBurned;
//  - the USDC payout distributors (when pinned): RootPosted, Claimed, ClaimFailed, Expired, Converted. A finished round's
//    balance moves from the hook's distributor into its USDC distributor (a one-recipient round, hidden here: the money
//    stays in the same vault), is converted (the asset leaves the vault, its USDC arrives) and is paid in USDC.
// A vault's size is what it has earned so far less what it has paid out: earned is its exact share of every token's
// running fee total (splitAccrued, as the hook computes it), whether or not the hook has paid it over yet. Nothing is
// estimated: a chain without a pinned V2 deployment has no Rewards section at all.
import { Contract, Interface, getAddress } from 'ethers';
import { splitAccrued, V2_FEE_SPLIT } from '../core/v2-economics.mjs';
import { schedule, countdown, roundStats } from '../core/v2-rounds.mjs';

export const V2_REWARD_ABIS = Object.freeze({
  hook: ['event Launched(address indexed token,address indexed quote,address indexed creatorVault,uint256 feeBps,int24 upperTick,int24 lowerTick,uint128 saleLiquidity,uint128 upperLiquidity,uint256 dustBurned)',
    'event Fee(address indexed token,address indexed trader,bool buy,uint256 feeBps,uint256 fee,uint256 lockedBonus)',
    'event FeesWithdrawn(address indexed token,uint8 indexed recipient,address to,uint256 amount)'],
  distributor: ['event RootPosted(uint256 indexed round,address indexed asset,bytes32 root,uint256 total,uint256 recipients,string manifestURI)',
    'event Claimed(uint256 indexed round,address indexed asset,address indexed account,uint256 amount)',
    'event ClaimFailed(uint256 indexed round,address indexed asset,address indexed account,uint256 amount)',
    'event Expired(uint256 indexed round,address indexed asset,uint256 returnedToPool)',
    'function period() view returns(uint256)', 'function genesis() view returns(uint256)', 'function CLAIM_WINDOW_ROUNDS() view returns(uint256)'],
  usdc: ['event Converted(address indexed asset,uint256 amountIn,uint256 usdcOut)'],
  flywheel: ['event BoughtAndBurned(address indexed token,address indexed asset,uint256 indexed cycle,uint256 spent,uint256 burned,uint256 supplyAfter)'],
});

const DAY = 86_400;
/** RPC refusals that mean "ask for fewer blocks": range caps, oversized responses, too many results. */
export const RANGE_LIMIT = /range|too large|413|too many|limit exceeded|query returned more than|block range|exceed/i;
const rpcMessage = e => [e?.message, e?.info?.responseBody, e?.error?.message, e?.shortMessage].filter(Boolean).join(' ');
const rewardsRateLimited = error => /\b429\b|monthly capacity|too many requests|rate.?limit|quota/i.test(rpcMessage(error));

/** Rewards status and logs use fixed messages because provider errors can contain private RPC credentials. */
export function rewardsSyncError(error) {
  if (rewardsRateLimited(error)) {
    return 'Rewards RPC rate limited or out of quota; retrying.';
  }
  return 'Rewards indexing unavailable; retrying.';
}

const SHARE = { airdrop: 'traderAirdrop', holder: 'holderRewards', flywheel: 'flywheel' };
const USDC_PARENT = { usdcAirdrop: 'airdrop', usdcHolder: 'holder' }, USDC_OF = { airdrop: 'usdcAirdrop', holder: 'usdcHolder' };
const lower = a => String(a).toLowerCase();

export class V2RewardsIndexer {
  /** `contracts`: { hook, airdrop, holder, flywheel, usdcAirdrop?, usdcHolder? } addresses; `fromBlock`: the deployment block. */
  /** `keeper`: the V2 keeper's address; its gas top-ups from the reward vaults are shown apart from payouts. */
  /** `maxBatch` and `parallel`: how far the block range per eth_getLogs may grow, and how many ranges are fetched at once. */
  /** `onProgress(indexer)`: called every few batches during a long catch-up (the service saves a snapshot there). */
  constructor({ provider, contracts, split = V2_FEE_SPLIT, keeper = null, fromBlock = 0, confirmations = 0, batchSize = 2000, maxBatch = 10_000, parallel = 4, onProgress = null }) {
    this.keeper = keeper ? lower(getAddress(keeper)) : null;
    this.split = split; // V2.3 hooks pay 50% traders / 30% creator / 20% Elpida; the V2.0 hook uses V2_FEE_SPLIT
    this.provider = provider; this.fromBlock = fromBlock; this.confirmations = confirmations; this.batchSize = batchSize;
    this.maxBatch = this.ceiling = Math.max(batchSize, maxBatch); this.parallel = Math.max(1, parallel); this.onProgress = onProgress; this.streak = 0;
    this.addresses = Object.fromEntries(Object.entries(contracts).filter(([, v]) => v).map(([k, v]) => [k, lower(getAddress(v))]));
    this.kinds = new Map(Object.entries(this.addresses).map(([k, v]) => [v, k]));
    this.iface = { hook: new Interface(V2_REWARD_ABIS.hook), airdrop: new Interface(V2_REWARD_ABIS.distributor), holder: new Interface(V2_REWARD_ABIS.distributor), flywheel: new Interface(V2_REWARD_ABIS.flywheel) };
    this.iface.usdcAirdrop = this.iface.usdcHolder = new Interface([...V2_REWARD_ABIS.distributor, ...V2_REWARD_ABIS.usdc]);
    this.next = fromBlock; this.blockTimes = new Map(); this.reset();
  }

  reset() {
    this.tokens = new Map();        // token → { quote, accrued }
    this.events = [];               // { time, kind, asset, delta } changes to a vault's size, in order
    this.rounds = { airdrop: new Map(), holder: new Map() };
    this.burns = [];
    this.claims = [];
    this.gas = [];                  // { kind, asset, amount, time, tx } keeper gas taken from a reward vault
    this.schedules = {};
    this.lastSync = null; this.lastError = null;
  }

  async sync() {
    try {
      for (const kind of ['airdrop', 'holder']) if (this.addresses[kind] && !this.schedules[kind]) {
        const c = new Contract(this.addresses[kind], V2_REWARD_ABIS.distributor, this.provider);
        const [period, genesis, window] = await Promise.all([c.period(), c.genesis(), c.CLAIM_WINDOW_ROUNDS()]);
        this.schedules[kind] = { period: Number(period), genesis: Number(genesis), claimWindowRounds: Number(window) };
      }
      const head = Number(await this.provider.send('eth_blockNumber', [])) - this.confirmations;
      // Several ranges are fetched at once and applied in order (Malik, 11 Nov: catching up after a deploy was slow).
      // A range the RPC refuses as too large halves the batch; a run of clean batches doubles it again, up to maxBatch.
      let batches = 0;
      while (this.next <= head) {
        const windows = [];
        for (let from = this.next, i = 0; i < this.parallel && from <= head; i++, from += this.batchSize) windows.push([from, Math.min(head, from + this.batchSize - 1)]);
        const results = await Promise.allSettled(windows.map(([fromBlock, toBlock]) => this.provider.getLogs({ address: [...this.kinds.keys()], fromBlock, toBlock })));
        let refused = null;
        for (let i = 0; i < windows.length; i++) {
          if (results[i].status === 'rejected') { refused = results[i].reason; break; }
          const logs = results[i].value.sort((a, b) => a.blockNumber - b.blockNumber || a.index - b.index);
          for (const log of logs) await this.apply(log);
          this.next = windows[i][1] + 1; batches++;
          if (++this.streak >= 8 && this.batchSize < this.maxBatch) { this.batchSize = Math.min(this.maxBatch, this.batchSize * 2); this.streak = 0; }
        }
        if (refused) {
          // Public RPCs cap eth_getLogs ranges (Base Sepolia: 200 blocks, sometimes less). Halve and retry the range.
          // The refused size becomes the ceiling for this RPC, so the batch does not keep growing back into the cap.
          if (this.batchSize > 1 && !rewardsRateLimited(refused) && RANGE_LIMIT.test(rpcMessage(refused))) { this.batchSize = Math.max(1, Math.floor(this.batchSize / 2)); this.maxBatch = this.batchSize; this.streak = 0; continue; }
          throw refused;
        }
        if (this.onProgress && batches >= 50) { batches = 0; await this.onProgress(this); }
      }
      this.lastSync = Date.now(); this.lastError = null;
    } catch (e) { this.lastError = rewardsSyncError(e); throw e; }
    return this.status();
  }

  status() { return { nextBlock: this.next, lastSync: this.lastSync, error: this.lastError }; }

  /**
   * Everything the index has learned, as JSON (bigints as strings tagged `n:`), so a restart resumes where it was
   * instead of re-reading every block since deployment. `restore` refuses a snapshot of other contracts.
   */
  snapshot() {
    return JSON.stringify({ version: 2, split: this.split, addresses: this.addresses, fromBlock: this.fromBlock, next: this.next, batchSize: this.batchSize,
      tokens: [...this.tokens], events: this.events, rounds: { airdrop: [...this.rounds.airdrop], holder: [...this.rounds.holder] },
      burns: this.burns, claims: this.claims, gas: this.gas, schedules: this.schedules, usdcAsset: this.usdcAsset ?? null },
    (_, v) => (typeof v === 'bigint' ? `n:${v}` : v));
  }

  restore(text) {
    const s = JSON.parse(text, (_, v) => (typeof v === 'string' && /^n:-?\d+$/.test(v) ? BigInt(v.slice(2)) : v));
    if (s?.version !== 2 || JSON.stringify(s.split) !== JSON.stringify(this.split) || s.fromBlock !== this.fromBlock || JSON.stringify(s.addresses) !== JSON.stringify(this.addresses)) return false;
    this.next = Math.max(this.fromBlock, Number(s.next)); this.batchSize = Math.max(1, Number(s.batchSize) || this.batchSize);
    this.tokens = new Map(s.tokens); this.events = s.events; this.rounds = { airdrop: new Map(s.rounds.airdrop), holder: new Map(s.rounds.holder) };
    this.burns = s.burns; this.claims = s.claims; this.gas = s.gas; this.schedules = s.schedules ?? {};
    if (s.usdcAsset) this.usdcAsset = s.usdcAsset;
    return true;
  }

  async time(blockNumber) {
    if (!this.blockTimes.has(blockNumber)) this.blockTimes.set(blockNumber, (await this.provider.getBlock(blockNumber)).timestamp);
    return this.blockTimes.get(blockNumber);
  }

  async apply(log) {
    const source = this.kinds.get(lower(log.address));
    let ev; try { ev = this.iface[source].parseLog(log); } catch { return; }
    if (!ev) return;
    // A USDC distributor's events count for the vault it pays (the trader airdrop or holder rewards).
    const kind = USDC_PARENT[source] ?? source, at = lower(log.address), key = a => `${at}:${a.round}:${lower(a.asset)}`;
    const time = await this.time(log.blockNumber), tx = log.transactionHash, a = ev.args;
    if (kind === 'hook' && ev.name === 'Launched') this.tokens.set(lower(a.token), { quote: lower(a.quote), accrued: 0n, feeBps: Number(a.feeBps) });
    if (kind === 'hook' && ev.name === 'Fee') {
      const t = this.tokens.get(lower(a.token)); if (!t) return;
      const before = splitAccrued(t.accrued, 0n, this.split); t.accrued += a.fee - a.lockedBonus; const after = splitAccrued(t.accrued, 0n, this.split);
      for (const [vault, key] of Object.entries(SHARE)) if (after[key] > before[key]) this.events.push({ time, kind: vault, asset: t.quote, delta: after[key] - before[key] });
    }
    if ((kind === 'airdrop' || kind === 'holder') && ev.name === 'RootPosted')
      this.rounds[kind].set(key(a), { round: Number(a.round), asset: lower(a.asset), root: a.root, total: a.total, recipients: Number(a.recipients), manifestURI: a.manifestURI, postedAt: time, postTx: tx, paid: [], failed: 0, expired: false });
    if ((kind === 'airdrop' || kind === 'holder') && ev.name === 'Claimed' && lower(a.account) === this.addresses[USDC_OF[kind]]) {
      // Moved into this vault's USDC distributor: the same vault's money, so not a payout. Its one-recipient round is hidden.
      this.rounds[kind].delete(key(a));
      return;
    }
    if ((kind === 'airdrop' || kind === 'holder') && ev.name === 'Claimed' && this.keeper && lower(a.account) === this.keeper && this.addresses[USDC_OF[kind]]) {
      // The keeper's gas, taken in the same published round as a move to USDC: it leaves the vault, but is not a payout.
      this.rounds[kind].delete(key(a));
      this.events.push({ time, kind, asset: lower(a.asset), delta: -a.amount });
      this.gas.push({ kind, asset: lower(a.asset), amount: a.amount, time, tx });
      return;
    }
    if ((kind === 'airdrop' || kind === 'holder') && ev.name === 'Converted') {
      this.events.push({ time, kind, asset: lower(a.asset), delta: -a.amountIn }, { time, kind, asset: this.usdcAsset ?? (this.usdcAsset = lower(await new Contract(at, ['function usdc() view returns(address)'], this.provider).usdc())), delta: a.usdcOut });
      return;
    }
    if ((kind === 'airdrop' || kind === 'holder') && ev.name === 'Claimed') {
      const r = this.rounds[kind].get(key(a)); if (r) r.paid.push(a.amount);
      this.events.push({ time, kind, asset: lower(a.asset), delta: -a.amount });
      this.claims.push({ kind, round: Number(a.round), asset: lower(a.asset), account: lower(a.account), amount: a.amount, time, tx });
    }
    if ((kind === 'airdrop' || kind === 'holder') && ev.name === 'ClaimFailed') { const r = this.rounds[kind].get(key(a)); if (r) r.failed++; }
    if ((kind === 'airdrop' || kind === 'holder') && ev.name === 'Expired') { const r = this.rounds[kind].get(key(a)); if (r) { r.expired = true; r.returnedToPool = a.returnedToPool; } }
    if (kind === 'flywheel' && ev.name === 'BoughtAndBurned') {
      this.events.push({ time, kind: 'flywheel', asset: lower(a.asset), delta: -a.spent });
      this.burns.push({ token: lower(a.token), asset: lower(a.asset), cycle: Number(a.cycle), spent: a.spent, burned: a.burned, supplyAfter: a.supplyAfter, time, tx });
    }
  }

  /** A vault's size per asset at the end of each UTC day, from its first event to `now`. */
  series(kind, now) {
    const events = this.events.filter(e => e.kind === kind);
    const assets = [...new Set(events.map(e => e.asset))], out = {};
    for (const asset of assets) {
      const mine = events.filter(e => e.asset === asset), points = [];
      let size = 0n, i = 0;
      for (let day = mine[0].time - mine[0].time % DAY; day <= now; day += DAY) {
        while (i < mine.length && mine[i].time < day + DAY) size += mine[i++].delta;
        points.push({ day, size });
      }
      out[asset] = points;
    }
    return out;
  }

  /** Everything the Rewards section shows, at `now` (seconds). Amounts are base units of each asset. */
  summary(now = Math.floor(Date.now() / 1000)) {
    const vault = kind => {
      const series = this.series(kind, now);
      return { assets: Object.entries(series).map(([asset, points]) => ({ asset, size: points.at(-1)?.size ?? 0n, series: points })) };
    };
    const distributor = kind => {
      const s = this.schedules[kind];
      const rounds = [...this.rounds[kind].values()].sort((x, y) => y.round - x.round || (x.asset < y.asset ? -1 : 1)).map(r => {
        const claimed = r.paid.reduce((t, v) => t + v, 0n);
        return { round: r.round, asset: r.asset, total: r.total, recipients: r.recipients, paidRecipients: r.paid.length, claimed, unclaimed: r.total - claimed - (r.returnedToPool ?? 0n), failed: r.failed, expired: r.expired,
          postedAt: r.postedAt, postTx: r.postTx, manifestURI: r.manifestURI, start: s ? schedule(s).start(r.round) : null, end: s ? schedule(s).end(r.round) : null, stats: roundStats(r.paid) };
      });
      const gas = new Map(); for (const g of this.gas) if (g.kind === kind) gas.set(g.asset, (gas.get(g.asset) ?? 0n) + g.amount);
      return { schedule: s ?? null, countdown: s ? countdown(schedule(s), now) : null, ...vault(kind), rounds, keeperGas: [...gas].map(([asset, amount]) => ({ asset, amount })) };
    };
    const burned = new Map(), spent = new Map();
    for (const b of this.burns) { burned.set(b.token, (burned.get(b.token) ?? 0n) + b.burned); spent.set(b.asset, (spent.get(b.asset) ?? 0n) + b.spent); }
    // Every V2 fee so far, per pair asset, and the creators' 30% of it (splitAccrued, as the hook computes it).
    const fees = new Map();
    for (const t of this.tokens.values()) { const f = fees.get(t.quote) ?? { asset: t.quote, total: 0n, creator: 0n, tokens: 0 }; f.total += t.accrued; f.creator += splitAccrued(t.accrued, 0n, this.split).creator; f.tokens++; fees.set(t.quote, f); }
    return {
      fees: [...fees.values()],
      airdrop: this.addresses.airdrop ? distributor('airdrop') : null,
      holder: this.addresses.holder ? distributor('holder') : null,
      flywheel: this.addresses.flywheel ? { ...vault('flywheel'), burns: [...this.burns].reverse().slice(0, 50), burnedByToken: [...burned].map(([token, amount]) => ({ token, amount })), spentByAsset: [...spent].map(([asset, amount]) => ({ asset, amount })), cycles: new Set(this.burns.map(b => b.cycle)).size } : null,
      status: this.status(),
    };
  }

  /** Tokens the flywheel vault bought and burned, per token (lowercase address → base units). */
  burnedByToken() {
    const out = new Map();
    for (const b of this.burns) out.set(b.token, (out.get(b.token) ?? 0n) + b.burned);
    return out;
  }

  /** Payouts a wallet has received, newest first. */
  payoutsOf(wallet) {
    const w = lower(wallet);
    return this.claims.filter(c => c.account === w).reverse();
  }
}

/** JSON-safe copy (BigInt as decimal strings) for the public API. */
export const toJson = value => JSON.parse(JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? v.toString() : v)));
