// EVM mainnets (17 November 2026; BNB Chain, Robinhood Chain and Ethereum added 18 November). A mainnet appears on the mainnet site (ELPIDA_MODE=mainnet) only once its V2
// deployment record says "ready": deployed by scripts/v2-mainnet-deploy.mjs, wired by the treasury Safe's batch and
// checked by `verify`. Until then it is not listed, so the mainnet site never shows a chain it cannot use.
// Chains move from the testnet site to the mainnet site one at a time, as each gets its record (Malik, 17 Nov).
//
// Pure: no I/O. The server reads deployments/<planKey>.json and deployments/plans/<planKey>.json and passes them in.
// The browser gets the built network from the server's runtime config.

import { inkDex } from './ink-payout.mjs';
import { lowCapTerms } from './lowcap-economics.mjs';

/** Static facts per chain. `rpcUrl` is a public endpoint for browsers; the server uses ELPIDA_RPC_<chainId>. */
export const EVM_MAINNETS = Object.freeze([
  Object.freeze({
    key: 'base-mainnet', planKey: 'base-mainnet', name: 'Base', short: 'BASE', kind: 'evm', mainnet: true,
    chainId: 8453, rpcUrl: 'https://mainnet.base.org', explorer: 'https://basescan.org',
    nativeCurrency: Object.freeze({ name: 'Ether', symbol: 'ETH', decimals: 18 }), gasFaucet: null,
    // How old the Chainlink ETH/USD answer may be for the site's prices (Base heartbeat 20 minutes, as on Base Sepolia).
    usdMaxAge: 1500,
    // Uniswap v3 on Base (developers.uniswap.org, Base deployments): the market a "Buy a reward token" holder strategy
    // swaps the creator share through. SwapRouter02 (no deadline field), as ElpidaV2CreatorRewards expects.
    rewardDex: Object.freeze({ factory: '0x33128a8fC17869897dcE68Ed026d694621f6FDfD', router: '0x2626664c2603336E57B271c5C0b26F421741e481', weth: '0x4200000000000000000000000000000000000006', routerVersion: 2 }),
    // Where the trader airdrop converts its fees into USDC (Malik, 22 November 2026): Uniswap v3 on Base, SwapRouter02 and
    // QuoterV2 (developers.uniswap.org, Base deployments). `rehearse-usdc-airdrop` checks them on a fork before deploying.
    payoutDex: Object.freeze({ name: 'Uniswap v3', router: '0x2626664c2603336E57B271c5C0b26F421741e481', quoter: '0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a', weth: '0x4200000000000000000000000000000000000006', routerVersion: 2 }),
  }),
  Object.freeze({
    key: 'bnb-mainnet', planKey: 'bnb-mainnet', name: 'BNB Chain', short: 'BNB', kind: 'evm', mainnet: true,
    chainId: 56, rpcUrl: 'https://bsc-dataseed.bnbchain.org', explorer: 'https://bscscan.com',
    nativeCurrency: Object.freeze({ name: 'BNB', symbol: 'BNB', decimals: 18 }), gasFaucet: null,
    usdMaxAge: 3600,
    // PancakeSwap v3 on BNB Chain (developer.pancakeswap.finance, v3 addresses): its SwapRouter takes a deadline
    // (routerVersion 1), QuoterV2, WBNB. Used to convert the trader airdrop into USDC.
    payoutDex: Object.freeze({ name: 'PancakeSwap v3', router: '0x1b81D678ffb9C0263b24A97847620C99d213eB14', quoter: '0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997', weth: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', routerVersion: 1 }),
  }),
  Object.freeze({
    key: 'robinhood-mainnet', planKey: 'robinhood-mainnet', name: 'Robinhood Chain', short: 'ROBINHOOD', kind: 'evm', mainnet: true,
    chainId: 4663, rpcUrl: 'https://rpc.mainnet.chain.robinhood.com', explorer: 'https://robinhoodchain.blockscout.com',
    nativeCurrency: Object.freeze({ name: 'Ether', symbol: 'ETH', decimals: 18 }), gasFaucet: null,
    // Chainlink's Robinhood Chain ETH / USD heartbeat is not published with the address; allow a day, as the plan does.
    usdMaxAge: 86400,
    // Robinhood Chain's dollar is USDG (Global Dollar), not USDC; the plan's usdc field holds its address.
    stable: Object.freeze({ symbol: 'USDG', name: 'Global Dollar' }),
    // Uniswap v3 on Robinhood Chain (developers.uniswap.org, v3 Robinhood Chain deployments): SwapRouter02 and QuoterV2;
    // WETH read from SwapRouter02.WETH9() on chain by Malik (24 November 2026). The airdrop converts ETH into USDG here.
    payoutDex: Object.freeze({ name: 'Uniswap v3', router: '0xCaf681a66D020601342297493863E78C959E5cb2', quoter: '0x33e885eD0Ec9bF04EcfB19341582aADCb4c8A9E7', weth: '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73', routerVersion: 2 }),
  }),
  Object.freeze({
    key: 'ethereum-mainnet', planKey: 'ethereum-mainnet', name: 'Ethereum', short: 'ETH', kind: 'evm', mainnet: true,
    chainId: 1, rpcUrl: 'https://ethereum-rpc.publicnode.com', explorer: 'https://etherscan.io',
    nativeCurrency: Object.freeze({ name: 'Ether', symbol: 'ETH', decimals: 18 }), gasFaucet: null,
    // Chainlink ETH / USD on Ethereum updates at least hourly.
    usdMaxAge: 3900,
    // Uniswap v3 on Ethereum (developers.uniswap.org, v3 Ethereum deployments): SwapRouter02 and QuoterV2, WETH9.
    payoutDex: Object.freeze({ name: 'Uniswap v3', router: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45', quoter: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e', weth: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', routerVersion: 2 }),
  }),
  Object.freeze({
    // Live 27 Nov, retired 30 Nov 2026, brought back 1 Jan 2027 (Ulquiorra: "The site should bring back Arbitrum"). The
    // V2.3 contracts never changed. `retired: true` on a template hides a chain again without touching its contracts.
    key: 'arbitrum-mainnet', planKey: 'arbitrum-mainnet', name: 'Arbitrum One', short: 'ARB', kind: 'evm', mainnet: true,
    chainId: 42161, rpcUrl: 'https://arb1.arbitrum.io/rpc', explorer: 'https://arbiscan.io',
    nativeCurrency: Object.freeze({ name: 'Ether', symbol: 'ETH', decimals: 18 }), gasFaucet: null,
    // Without a usable private RPC the server starts with this chain off instead of refusing to start (1 Jan 2027).
    offWithoutRpc: true,
    usdMaxAge: 3600,
    payoutDex: Object.freeze({ name: 'Uniswap v3', router: '0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45', quoter: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e', weth: '0x82aF49447D8a07e3bd95BD0d56f35241523fBab1', routerVersion: 2 }),
  }),
  Object.freeze({
    key: 'hyperevm-mainnet', planKey: 'hyperevm-mainnet', name: 'HyperEVM', short: 'HYPE', kind: 'evm', mainnet: true,
    chainId: 999, rpcUrl: 'https://rpc.hyperliquid.xyz/evm', explorer: 'https://hyperevmscan.io',
    nativeCurrency: Object.freeze({ name: 'Hyperliquid', symbol: 'HYPE', decimals: 18 }), gasFaucet: null,
    usdMaxAge: 86400,
    payoutDex: Object.freeze({ name: 'HyperSwap v3', router: '0x6D99e7f6747AF2cDbB5164b6DD50e40D4fDe1e77', quoter: '0x03A918028f22D9E1473B7959C927AD7425A45C7C', weth: '0x5555555555555555555555555555555555555555', routerVersion: 2 }),
  }),
  Object.freeze({
    key: 'elysium-mainnet', planKey: 'elysium-mainnet', name: 'Elysium', short: 'ELYSIUM', kind: 'evm', mainnet: true,
    chainId: 99901, rpcUrl: 'https://elysium-rpc.publicnode.com', explorer: 'https://elysiumexplore.com',
    nativeCurrency: Object.freeze({ name: 'Hyperliquid', symbol: 'HYPE', decimals: 18 }), gasFaucet: null,
    usdMaxAge: 86400, usdSource: 'Chainlink HYPE / USD relayed from HyperEVM', explorerSourceVerified: false,
    // Uniswap v3 on Elysium (developers.uniswap.org, Elysium deployments; checked on-chain 1 Dec 2026: the quoter and
    // SwapRouter02 both use WHYPE 0xBA87…5E81 and factory 0x1707…7a9f; the WHYPE/USDC 0.05% pool holds liquidity).
    payoutDex: Object.freeze({ name: 'Uniswap v3', router: '0x2d01411773c8C24805306E89A41F7855C3c4Fe65', quoter: '0x204FAca1764B154221e35c0d20aBb3c525710498', weth: '0xbA876237B0F021A6c6D852d6c26E107997cC5E81', routerVersion: 2 }),
  }),
  // X Layer and Ink (Malik, 27 Dec 2026: "check what chains are xlayer and ink and can we integrate them into elpida").
  // Staged only: neither has a deployment record, so both stay hidden until the approved deploy, the Safe batch and
  // `verify` publish a "ready" record. Addresses from the projects' own docs, read 27 Dec 2026; `check` reads them on chain.
  Object.freeze({
    // OKX's X Layer: OP Stack (with AggLayer), gas in OKB. PoolManager from Uniswap's v4 deployments (X Layer: 196).
    key: 'xlayer-mainnet', planKey: 'xlayer-mainnet', name: 'X Layer', short: 'XLAYER', kind: 'evm', mainnet: true,
    chainId: 196, rpcUrl: 'https://rpc.xlayer.tech', explorer: 'https://www.oklink.com/x-layer',
    nativeCurrency: Object.freeze({ name: 'OKB', symbol: 'OKB', decimals: 18 }), gasFaucet: null,
    // Chainlink OKB / USD on X Layer: 24-hour heartbeat, 0.5% deviation (Chainlink's X Layer reference data directory).
    // Source goes to Sourcify, not to X Layer's own explorer, so the launch page does not claim the explorer shows it.
    usdMaxAge: 86400, explorerSourceVerified: false,
    // Uniswap v3 on X Layer (developers.uniswap.org, v3 X Layer deployments): SwapRouter02 and QuoterV2, WOKB.
    payoutDex: Object.freeze({ name: 'Uniswap v3', router: '0x4f0C28f5926AFDA16bf2506D5D9e57Ea190f9bcA', quoter: '0xD1b797D92d87B688193A2B976eFc8D577D204343', weth: '0xe538905cf8410324e03A5A23C1c177a474D59b2b', routerVersion: 2 }),
  }),
  Object.freeze({
    // Kraken's Ink: OP Stack (Superchain), gas in ETH. PoolManager from Uniswap's v4 deployments (Ink: 57073).
    key: 'ink-mainnet', planKey: 'ink-mainnet', name: 'Ink', short: 'INK', kind: 'evm', mainnet: true,
    chainId: 57073, rpcUrl: 'https://rpc-gel.inkonchain.com', explorer: 'https://explorer.inkonchain.com',
    nativeCurrency: Object.freeze({ name: 'Ether', symbol: 'ETH', decimals: 18 }), gasFaucet: null,
    // Chainlink ETH / USD on Ink (standard proxy, not SVR): 1-hour heartbeat, 0.1% deviation.
    usdMaxAge: 3900, explorerSourceVerified: false,
    payoutDex: inkDex,
  }),
]);

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const CONTRACTS = ['factory', 'hook', 'router', 'airdrop', 'holder', 'flywheel'];
/** V2.3 launchpads (23 November 2026) have no holder-reward distributor and no flywheel vault. */
const CONTRACTS_V23 = ['factory', 'hook', 'router', 'airdrop'];
const isV23Record = record => record?.model === 'v2.3-hook' || isLowCapRecord(record);
/** The low-cap launchpad (7 December 2026) has V2.3's contracts: factory, hook, router and one trader-airdrop distributor. */
const isLowCapRecord = record => record?.model === 'lowcap-hook';

/** Why a deployment record cannot be used, or null. */
function unusable(template, record, plan) {
  if (!record) return `${template.name}: no mainnet deployment record yet.`;
  if (record.status !== 'ready') return `${template.name}: the deployment record is "${record.status ?? 'unknown'}", not "ready" (run the Safe batch, then verify).`;
  if (Number(record.chainId) !== template.chainId) return `${template.name}: the deployment record is for chain ${record.chainId}, not ${template.chainId}.`;
  if (!plan || Number(plan.chainId) !== template.chainId) return `${template.name}: the deployment plan is missing or for another chain.`;
  const c = record.contracts ?? {};
  const missing = (isV23Record(record) ? CONTRACTS_V23 : CONTRACTS).filter(k => !ADDRESS.test(String(c[k] ?? '')));
  if (missing.length) return `${template.name}: the deployment record has no ${missing.join(', ')}.`;
  for (const k of ['poolManager', 'usdFeed', 'usdc', 'keeper', 'treasury']) if (!ADDRESS.test(String(plan[k] ?? ''))) return `${template.name}: the plan has no ${k}.`;
  if (!Number.isInteger(record.block) || record.block <= 0) return `${template.name}: the deployment record has no deploy block.`;
  return null;
}

/**
 * The first block the indexer and keeper read: the deploy block, or the record's later `scanFrom`. That field is only for
 * a launchpad checked to have had no launch before it (Arbitrum sat unused for 10.9 million blocks).
 */
const scanStart = record => (Number.isInteger(record.scanFrom) && record.scanFrom > record.block ? record.scanFrom : record.block);

/** One launchpad's `v2.shared` entry from its record and plan. */
function sharedOf(record, plan) {
  const c = record.contracts, v23 = isV23Record(record);
  return { factory: c.factory, hook: c.hook, router: c.router, airdrop: c.airdrop, ...(v23 ? {} : { holder: c.holder, flywheel: c.flywheel }),
    model: isLowCapRecord(record) ? 'lowcap-hook' : v23 ? 'v2.3-hook' : 'v2-hook', split: v23 ? { creator: 30, traders: 50, treasury: 20 } : { creator: 30, traders: 30, flywheel: 10, holders: 10, treasury: 20 },
    keeper: plan.keeper, treasury: plan.treasury, block: scanStart(record), minFeeBps: Number(plan.minFeeBps ?? 100), distributions: false,
    // The USDC trader-airdrop distributor, once `usdc-airdrop` has deployed and recorded it (22 November 2026).
    ...(ADDRESS.test(String(c.usdcAirdrop ?? '')) ? { usdcAirdrop: c.usdcAirdrop } : {}),
    // The low-cap launchpad's terms as deployed (never read from the environment): the site, indexer and token pages use these.
    ...(isLowCapRecord(record) ? { terms: lowCapTermsOf(record) } : {}) };
}

/** The deployed terms of a low-cap record, from the record itself; throws when it does not carry valid ones. */
function lowCapTermsOf(record) {
  const t = record.terms ?? {}, terms = lowCapTerms({ startMcapUsd: t.startMcapUsd, graduationMcapUsd: t.graduationMcapUsd, launchFeeUsd: t.launchFeeUsd });
  if (String(t.virtualToken) !== String(terms.virtualToken) || Number(t.saleTicks) !== terms.saleTicks) throw new Error('the low-cap record\'s curve does not match its terms');
  return { startMcapUsd: terms.startMcapUsd, graduationMcapUsd: terms.graduationMcapUsd, launchFeeUsd: terms.launchFeeUsd, multiple: terms.multiple, virtualToken: String(terms.virtualToken), saleTicks: terms.saleTicks, modelVersion: terms.modelVersion };
}

/**
 * The network entry for `template` from its deployment `record` and `plan`, or `{ net: null, reason }` while it is not
 * usable: no record yet, not "ready", another chain, or a contract or plan address missing.
 * `next`: the chain's V2.3 launchpad ({ record, plan }, 23 November 2026). Once ready the chain runs on V2.3 alone
 * (Malik: "totally remove previous version and only implement the 50, 30, 20"): the V2.0 launchpad is no longer
 * indexed, traded, kept or shown on the site. Its contracts stay on chain, untouched.
 */
export function mainnetNetwork(template, record, plan, next = null, lowcap = null) {
  const nextReady = next?.record && !unusable(template, next.record, next.plan) ? next : null;
  const why = unusable(template, record, plan);
  if (why && !nextReady) return { net: null, reason: why };
  const main = nextReady ?? { record, plan }, previous = [];
  // The low-cap launchpad beside it: only once its own record is ready and matches its plan; otherwise the chain runs without it.
  let lowcapEntry = null;
  if (lowcap?.record && isLowCapRecord(lowcap.record) && !unusable(template, lowcap.record, lowcap.plan)) { try { lowcapEntry = sharedOf(lowcap.record, lowcap.plan); } catch { lowcapEntry = null; } }
  const { planKey, usdMaxAge, usdSource, payoutDex, stable, retired, offWithoutRpc, ...facts } = template, p = main.plan, r = main.record;
  return {
    net: {
      ...facts, enabled: true,
      v4: { poolManager: p.poolManager },
      v2: { shared: sharedOf(r, p), ...(lowcapEntry ? { lowcap: lowcapEntry } : {}), ...(previous.length ? { previous } : {}) },
      usd: { feed: p.usdFeed, usdc: p.usdc, maxAge: usdMaxAge ?? 3600, ...(usdSource ? { source: usdSource } : {}) },
      // The plan's dollar: USDC (18 decimals on BNB Chain), or USDG on Robinhood Chain. Pinned so payouts and amounts use
      // the plan's own symbol and decimals instead of assuming a 6-decimal USDC.
      payoutStable: { address: p.usdc, symbol: p.usdcSymbol ?? stable?.symbol ?? 'USDC', name: stable?.name ?? 'USD Coin', decimals: Number(p.usdcDecimals ?? 6), test: false },
      ...(payoutDex ? { payoutDex } : {}),
      deployment: { planSha256: r.planSha256 ?? null, approval: r.approval ?? null, gitCommit: r.gitCommit ?? null },
    },
    reason: null,
  };
}

/**
 * Alchemy's host name for each chain (https://<host>.g.alchemy.com/v2/<key>). With ALCHEMY_API_KEYS set, the server
 * builds every chain's Alchemy URL from each key by itself (Malik, 21 Dec 2026: "i add the keys and the url's get
 * computed for all chains for each keys").
 */
export const ALCHEMY_HOSTS = Object.freeze({ 1: 'eth-mainnet', 56: 'bnb-mainnet', 999: 'hyperliquid-mainnet', 4663: 'robinhood-mainnet', 8453: 'base-mainnet', 42161: 'arb-mainnet', 99901: 'elysium-mainnet', 196: 'xlayer-mainnet', 57073: 'ink-mainnet' });
const ALCHEMY_URL = /^(https:\/\/[a-z0-9-]+\.g\.alchemy\.com\/v2\/)[^/?#]+$/;
/** The keys in ALCHEMY_API_KEYS (comma-separated), in order, malformed ones dropped. */
export const alchemyKeys = (env = {}) => [...new Set(String(env.ALCHEMY_API_KEYS ?? '').split(',').map(k => k.trim()).filter(k => /^[A-Za-z0-9_-]{8,128}$/.test(k)))];
/** True when the server has a private RPC for the network: ELPIDA_RPC_<chainId>, or Alchemy keys for a chain Alchemy serves. */
export const hasPrivateRpc = (net, env = {}) => String(env[`ELPIDA_RPC_${net.chainId}`] ?? '').trim() !== '' || (Boolean(ALCHEMY_HOSTS[net.chainId]) && alchemyKeys(env).length > 0);
/**
 * What is wrong with the network's private RPC settings: 'missing' (none, and no Alchemy key covers the chain), 'invalid'
 * (ELPIDA_RPC_<chainId> has an entry that is not hosted HTTPS), or null when it can be used.
 */
export function privateRpcProblem(net, env = {}) {
  const own = String(env[`ELPIDA_RPC_${net.chainId}`] ?? '');
  if (!own) return hasPrivateRpc(net, env) ? null : 'missing';
  const urls = own.split(',').map(x => x.trim()).filter(Boolean);
  const hosted = url => { try { const u = new URL(url); return u.protocol === 'https:' && !['127.0.0.1', 'localhost'].includes(u.hostname); } catch { return false; } };
  return urls.length && urls.every(hosted) ? null : 'invalid';
}

/**
 * Every server-side RPC for a network, in the order they are tried (Malik, 25 Nov 2026: rotate Alchemy keys when one
 * runs out of its monthly compute). In order:
 *  1. ELPIDA_RPC_<chainId>, which may list several URLs separated by commas; each Alchemy URL among them is also tried
 *     with every key in ALCHEMY_API_KEYS.
 *  2. Without an Alchemy URL there, the chain's Alchemy URL built from each key in ALCHEMY_API_KEYS (tried first), so
 *     the keys alone cover every chain Alchemy serves.
 *  3. The network's public RPC, last, so the site keeps reading when every key has run out.
 * With nothing configured, only the public RPC. Never sent to browsers.
 */
export function serverRpcUrls(net, env = {}) {
  const own = String(env[`ELPIDA_RPC_${net.chainId}`] ?? '').split(',').map(u => u.trim()).filter(Boolean);
  const keys = alchemyKeys(env), host = ALCHEMY_HOSTS[net.chainId];
  const out = [];
  if (host && !own.some(u => ALCHEMY_URL.test(u))) for (const k of keys) out.push(`https://${host}.g.alchemy.com/v2/${k}`);
  for (const u of own) {
    out.push(u);
    const m = ALCHEMY_URL.exec(u);
    if (m) for (const k of keys) out.push(m[1] + k);
  }
  if (net.rpcUrl) out.push(net.rpcUrl);
  const list = [...new Set(out)];
  return list.length ? list : [net.rpcUrl];
}

/** Dedicated HTTPS endpoints for read-only indexers that scan historical logs. */
export function configuredIndexRpcUrls(net, env = {}) {
  return String(env[`ELPIDA_INDEX_RPC_${net.chainId}`] ?? '').split(',').map(url => url.trim()).filter(url => /^https:\/\//.test(url));
}

// The RPC each chain uses now: shared by the keeper, prices and rewards, so when one of them finds a key exhausted all
// of them move to the next. In memory only: a restart starts again from the first URL.
const current = new Map();
/** The server-side RPC a network uses now (the first of serverRpcUrls until one runs out). */
export const serverRpcUrl = (net, env = {}) => { const list = serverRpcUrls(net, env); return list[(current.get(net.chainId) ?? 0) % list.length]; };
/**
 * Moves the network to its next RPC after `failed` ran out (rate limit, monthly capacity, revoked key). Returns false
 * when there is no other RPC. If another caller already moved on from `failed`, nothing changes.
 */
export function rotateServerRpc(net, env = {}, failed) {
  const list = serverRpcUrls(net, env);
  if (list.length < 2) return false;
  const i = current.get(net.chainId) ?? 0;
  if (failed !== undefined && list[i % list.length] !== failed) return true;
  current.set(net.chainId, (i + 1) % list.length);
  return true;
}
/** An RPC answer that means "this endpoint or key is used up or refused", not a real chain error. */
export const rpcExhausted = e => /\b(401|402|403|429)\b|capacity|exceeded your|limit exceeded|quota|rate.?limit|too many requests|unauthori[sz]ed|invalid api key|must be authenticated/i
  .test([e?.info?.responseStatus, e?.code, e?.status, e?.shortMessage, e?.message, e?.error?.message].filter(x => x !== undefined && x !== null).join(' '));
