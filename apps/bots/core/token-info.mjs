// The token header's launchpad and the (i) info card (Malik, 28 Dec 2026: "ticker, token name and launchpad the coin was
// launched on shows like this (should also change when migrated e.g pumpfun-pumpswap, meteora, launchlabs ...)" and "an
// info (i) button on every token card which shows ... dev ... Dev Hold ... Holders ... Top 10 ... Bundles ... Snipers ...
// burn ... Renounced ... Freeze revoked ... Honeypot ... Dex paid ... token age, 24h volume, also B/S for 1hr and 5
// minutes ... fees paid, ATH ... website, x, github ... token image/banner/icon also token description and also embedded
// bubblemaps link"). Installed onto BotEngine.
//
// Where each field comes from. Nothing is guessed: a field no source answered is left off the card.
// - Codex (one query per part, so a part a plan does not carry leaves the rest): name, creator (dev), creation time,
//   description, image, banner, website/X/GitHub/Telegram, launchpad and whether it migrated, holder count and the top 10
//   wallets, buyers and sellers in the last hour and five minutes, 24h volume and change, bundled/sniper/insider/dev
//   shares where Codex measures them, and daily highs for the all-time high.

// - The chain itself: renounced (Solana: no mint authority; EVM: owner() is zero), freeze revoked (Solana: no freeze
//   authority), total supply, and the dev's own holding when Codex has no figure.
// - Honeypot: Elpida's own test sale (sell-check.mjs), honeypot.is, Codex and GMGN; burned and locked liquidity: the
//   chain (token-safety.mjs).
// - GMGN (gmgn.mjs), for what the others left empty: description, all-time high, top wallets, bundles and snipers.
// Layout (Ulquiorra, 29 Dec 2026): "all fields should be on a straight line with their individual icons", yes or no
// "always and no extra text/data", DEX paid a tick or a cross, each top 10 share linked to its wallet on the next line,
// "ATH: [ATH VALUE] (-/+ x%)", and the paired stock with its icon.
import { Contract, getAddress } from 'ethers';
import { CODEX_NETWORKS, DEX_CHAINS, SOL_MINT } from './any-token.mjs';
import { simulateSale, lpBurned, honeypotLine, lpLines } from './token-safety.mjs';
import { evmSellCheck, solanaSellCheck } from './sell-check.mjs';
import { taxText, wholeCoins } from './position.mjs';
import { chainIcon, quoteIcon, STOCK_ICON_NAMES } from './icons.mjs';
import { carryUnit } from './numbers.mjs';

const SOLANA = 'solana';
const CODEX_API = 'https://graph.codex.io/graphql';
const esc = s => String(s ?? '').replace(/[*`{}[\]]/g, '');
const num = v => { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) && n >= 0 && n < 1e15 ? n : null; };
const short = a => `${String(a).slice(0, 4)}…${String(a).slice(-4)}`;
const safeUrl = v => { try { const u = new URL(String(v)); return u.protocol === 'https:' && !u.username && !u.password && u.href.length <= 300 ? u.href : null; } catch { return null; } };

// Added 29 Dec 2026. A name under six letters here (rise, arena, float) must be the whole name, as it can start another's.
const MORE_VENUES = [
  ['stonkfun', 'stonkfun', 'StonkFun'], ['stonk', 'stonkfun', 'StonkFun'], ['pons', 'pons', 'Pons'], ['flap', 'flap', 'Flap'], ['flapstocks', 'flap', 'Flap'], ['brew', 'brew', 'Brew'],
  ['floatlaunch', 'floatlaunch', 'FloatLaunch'], ['float', 'floatlaunch', 'FloatLaunch'], ['bankr', 'bankr', 'Bankr'],
  ['flaunch', 'flaunch', 'Flaunch'], ['noxa', 'noxa', 'NOXA'], ['nadfun', 'nadfun', 'Nad.fun'], ['bonad', 'nadfun', 'Nad.fun'],
  ['o1exchange', 'o1exchange', 'o1'], ['o1launchpad', 'o1exchange', 'o1'], ['o1', 'o1exchange', 'o1'], ['montra', 'montra', 'Montra'],
  ['ascend', 'ascend', 'Ascend'], ['hookit', 'hookit', 'Hookit'], ['stockereum', 'stockereum', 'Stockereum'], ['legion', 'legion', 'Legion'],
  ['metaplex', 'metaplex', 'Metaplex'], ['genesis', 'metaplex', 'Metaplex'], ['binancealpha', 'binancealpha', 'Binance Alpha'],
  ['otc', 'otcfun', 'OTC'], ['rapidlaunch', 'rapidlaunch', 'Rapid Launch'], ['rapid', 'rapidlaunch', 'Rapid Launch'],
  ['glazecorp', 'glazecorp', 'GlazeCorp'], ['glaze', 'glazecorp', 'GlazeCorp'], ['graphite', 'graphite', 'Graphite'], ['argus', 'argus', 'Argus'],
  ['stonkbrokers', 'stonkbrokers', 'StonkBrokers'], ['ignix', 'ignix', 'Ignix'], ['poolsfun', 'poolsfun', 'Pools'], ['pools', 'poolsfun', 'Pools'],
  ['volta', 'volta', 'Volta'], ['riserich', 'riserich', 'Rise'], ['rise', 'riserich', 'Rise'], ['hololaunch', 'hololaunch', 'HoloLaunch'],
  ['holo', 'hololaunch', 'HoloLaunch'], ['stoxes', 'stoxes', 'Stoxes'], ['basestonk', 'basestonk', 'BaseStonk'], ['genius', 'geniusfun', 'Genius'],
  ['smithii', 'smithii', 'Smithii'], ['statics', 'statics', 'Statics'], ['kalos', 'kalos', 'Kalos'], ['tsunami', 'tsunami', 'Tsunami'],
  ['squeeze', 'squeeze', 'Squeeze'], ['fobo', 'fobo', 'FOBO'], ['faze', 'faze', 'Faze'], ['sentry', 'sentry', 'Sentry'],
  ['sunpump', 'sunpump', 'SunPump'], ['frontier', 'frontier', 'Frontier'], ['kleos', 'kleos', 'Kleos'], ['pinksale', 'pinksale', 'PinkSale'],
  ['qhooks', 'qhooks', 'qHooks'], ['coinbarrel', 'coinbarrel', 'Coinbarrel'], ['basedbid', 'basedbid', 'Based.bid'],
  ['jupstudio', 'jupstudio', 'Jup Studio'], ['jupiterstudio', 'jupstudio', 'Jup Studio'], ['umia', 'umia', 'Umia'], ['fillfun', 'fillfun', 'Fill'],
  ['fill', 'fillfun', 'Fill'], ['elyspump', 'elyspump', 'ElysPump'], ['clink', 'clink', 'Clink'], ['tolly', 'tolly', 'Tolly'],
  ['leanlaunch', 'leanlaunch', 'Lean Launch'], ['lean', 'leanlaunch', 'Lean Launch'], ['orynth', 'orynth', 'Orynth'],
  ['tokenselect', 'tokenselect', 'Token.select'], ['letscash', 'letscash', 'LetsCash'], ['creatorbid', 'creatorbid', 'Creator.bid'],
  ['liquidlaunch', 'liquidlaunch', 'LiquidLaunch'], ['gaspump', 'gaspump', 'GasPump'], ['blum', 'blum', 'Blum'], ['timefun', 'timefun', 'time.fun'],
  ['tokenmill', 'tokenmill', 'Token Mill'], ['sendfun', 'sendfun', 'send.fun'], ['trench', 'trench', 'Trench'], ['foci', 'foci', 'Foci'],
  ['rainbow', 'rainbow', 'Rainbow'], ['easyakickstart', 'easya', 'EasyA Kickstart'], ['easya', 'easya', 'EasyA Kickstart'],
  ['anoncoin', 'anoncoin', 'Anoncoin'], ['arenatrade', 'arenatrade', 'Arena'], ['arena', 'arenatrade', 'Arena'], ['likwid', 'likwid', 'Likwid'],
  ['printr', 'printr', 'Printr'], ['moto', 'motofun', 'moto.fun'], ['peach', 'peach', 'Peach'], ['lift', 'liftfun', 'Lift'],
  ['kumbaya', 'kumbaya', 'Kumbaya'], ['trends', 'trends', 'Trends'], ['hoodpump', 'hoodpump', 'HoodPump'], ['hoodmint', 'hoodmint', 'HoodMint'],
  ['raisehood', 'raisehood', 'RaiseHood'], ['rhfun', 'rhfun', 'RH.fun'], ['unihood', 'unihood', 'UniHood'], ['heks', 'heksfun', 'heks.fun'],
  ['arrowpad', 'arrowpad', 'Arrowpad'], ['storyfun', 'storyfun', 'story.fun'], ['solstocker', 'solstocker', 'SolStocker'],
  ['metadao', 'metadao', 'MetaDAO'], ['futarchy', 'metadao', 'MetaDAO'], ['america', 'americafun', 'America.fun'], ['luna', 'lunafun', 'Luna.fun'],
  ['sushilaunch', 'sushilaunch', 'Sushi Launch'], ['camelot', 'camelot', 'Camelot'], ['thena', 'thena', 'THENA'], ['biswap', 'biswap', 'Biswap'],
  ['balancer', 'balancer', 'Balancer'], ['byreal', 'byreal', 'Byreal'], ['quickswap', 'quickswap', 'QuickSwap'], ['projectx', 'projectx', 'Project X'],
  ['prjx', 'projectx', 'Project X'], ['lifinity', 'lifinity', 'Lifinity'], ['saber', 'saberdex', 'Saber'], ['manifest', 'manifest', 'Manifest'],
  ['alienbase', 'alienbase', 'Alien Base'], ['baseswap', 'baseswap', 'BaseSwap'], ['fluid', 'fluid', 'Fluid'], ['fluxbeam', 'fluxbeam', 'FluxBeam'],
  ['humidifi', 'humidifi', 'HumidiFi'], ['hydrex', 'hydrex', 'Hydrex'], ['goosefx', 'goosefx', 'GooseFX'],
  ['gliquid', 'gliquid', 'Gliquid'], ['openbook', 'openbook', 'OpenBook'], ['phoenix', 'phoenixdex', 'Phoenix'], ['solfi', 'solfi', 'SolFi'],
  ['obric', 'obric', 'Obric'], ['stabble', 'stabble', 'Stabble'], ['equalizer', 'equalizer', 'Equalizer'], ['solidly', 'solidly', 'Solidly'],
  ['apeswap', 'apeswap', 'ApeSwap'], ['dodo', 'dododex', 'DODO'], ['topaz', 'topazdex', 'Topaz'],
];
/**
 * Launchpads and DEXes by the names Codex and DexScreener use: the icon and the name to show. Matched on the name in
 * lower case with only letters and digits.
 */
export const VENUES = Object.freeze([
  ...MORE_VENUES,
  ['pumpswap', 'pumpswap', 'PumpSwap'], ['pumpamm', 'pumpswap', 'PumpSwap'], ['pumpfun', 'pumpfun', 'Pump.fun'], ['pump', 'pumpfun', 'Pump.fun'],
  ['launchlab', 'launchlab', 'LaunchLab'], ['raydiumlaunch', 'launchlab', 'LaunchLab'], ['bonk', 'letsbonk', 'LetsBonk'], ['letsbonk', 'letsbonk', 'LetsBonk'],
  ['raydium', 'raydium', 'Raydium'], ['meteoradbc', 'meteora', 'Meteora DBC'], ['meteora', 'meteora', 'Meteora'], ['dynamicbonding', 'meteora', 'Meteora DBC'],
  ['moonshot', 'moonshot', 'Moonshot'], ['believe', 'believe', 'Believe'], ['boop', 'boop', 'Boop'], ['heaven', 'heaven', 'Heaven'], ['bags', 'bags', 'Bags'],
  ['orca', 'orca', 'Orca'], ['jupiter', 'jupiter', 'Jupiter'], ['jupstudio', 'jupiter', 'Jup Studio'], ['fourmeme', 'fourmeme', 'Four.meme'], ['four', 'fourmeme', 'Four.meme'],
  ['pancakeswap', 'pancakeswap', 'PancakeSwap'], ['pancake', 'pancakeswap', 'PancakeSwap'], ['uniswap', 'uniswap', 'Uniswap'], ['aerodrome', 'aerodrome', 'Aerodrome'],
  ['clanker', 'clanker', 'Clanker'], ['zora', 'zora', 'Zora'], ['virtuals', 'virtuals', 'Virtuals'], ['sushiswap', 'sushiswap', 'SushiSwap'], ['curve', 'curvefi', 'Curve'],
  ['hyperswap', 'hyperswap', 'HyperSwap'], ['kittenswap', 'kittenswap', 'KittenSwap'], ['velodrome', 'velodrome', 'Velodrome'], ['traderjoe', 'traderjoe', 'Trader Joe'],
  ['elpida', 'elpida', 'Elpida'],
]);
/** { icon, name } for a launchpad or DEX name, or null when it is not one Elpida knows. */
export function venueOf(name) {
  const k = String(name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!k) return null;
  const bare = k.replace(/(launchpad|launch|protocol|family|finance|world|trade|dex|fun|xyz|sh|amm|clmm|v\d+)+$/, ''), loose = VENUES.filter(v => v[0].length >= 6 || !MORE_VENUES.includes(v));
  const hit = VENUES.find(([m]) => k === m) ?? VENUES.find(([m]) => bare === m) ?? loose.find(([m]) => k.startsWith(m)) ?? loose.find(([m]) => m.length >= 5 && k.includes(m));
  return hit ? { icon: hit[1], name: hit[2] } : { icon: null, name: String(name).replace(/[^\p{L}\p{N} .+-]/gu, '').slice(0, 24) };
}
/** Where a token trades now: its launchpad, and the DEX it moved to once it migrated. "Pump.fun → PumpSwap". */
export function venueText({ launchpad = null, migrated = false, dex = null, elpida = false } = {}) {
  const lp = elpida ? venueOf('elpida') : venueOf(launchpad), dx = venueOf(dex);
  const mark = v => `${v.icon ? `{e:${v.icon}} ` : ''}${v.name}`;
  if (lp && dx && migrated && dx.name !== lp.name) return `${mark(lp)} → ${mark(dx)}`;
  if (lp) return mark(lp);
  return dx ? mark(dx) : null;
}
/** Bubblemaps' map for a token, on the chains it covers. */
export const BUBBLEMAPS_CHAINS = Object.freeze({ solana: 'sol', 'bnb-mainnet': 'bsc', 'base-mainnet': 'base', 'ethereum-mainnet': 'eth', 'arbitrum-mainnet': 'arbitrum' });
export const bubblemapsUrl = (chain, address) => (BUBBLEMAPS_CHAINS[chain] ? `https://app.bubblemaps.io/${BUBBLEMAPS_CHAINS[chain]}/token/${address}` : null);
/** 3d 4h, 5h 12m, 9m. */
export function ageText(seconds) {
  const s = Math.max(0, Math.floor(seconds)), d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
  return d >= 365 ? `${Math.floor(d / 365)}y ${Math.floor(d % 365 / 30)}mo` : d >= 30 ? `${Math.floor(d / 30)}mo ${d % 30}d` : d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

// Codex parts (schema of @codex-data/sdk 2.7 and docs.codex.io; each asked alone, see codexInfo).
const INFO_PARTS = {
  about: ['token(input:{address:$address,networkId:$network}){name symbol createdAt creatorAddress info{description imageLargeUrl imageBannerUrl totalSupply circulatingSupply} socialLinks{website twitter github telegram discord}}', ['address', 'network']],
  launch: ['token(input:{address:$address,networkId:$network}){launchpad{launchpadName launchpadProtocol migrated completed graduationPercent}}', ['address', 'network']],
  stats: ['filterTokens(tokens:$ids,useAggregatedStats:true){results{holders change24 volume24 uniqueBuys1 uniqueSells1 uniqueBuys24 uniqueSells24}}', ['ids']],
  flow5m: ['filterTokens(tokens:$ids,useAggregatedStats:true){results{uniqueBuys5m uniqueSells5m}}', ['ids']],
  traders: ['filterTokens(tokens:$ids,useAggregatedStats:true){results{sniperHeldPercentage bundlerHeldPercentage insiderHeldPercentage devHeldPercentage}}', ['ids']],
  // The same wallets as raw amounts over the supply, so the unit is certain, and `covered` tells zero from not measured.
  wallets: ['tokenWalletStats(input:{tokenAddress:$address,networkId:$network}){covered tokenTotalSupply sniperHeldAmount bundlerHeldAmount insiderHeldAmount devHeldAmount}', ['address', 'network']],
  top: ['holders(input:{tokenId:$tokenId,limit:10,filterContracts:true}){count items{address shiftedBalance}}', ['tokenId']],
  risk: ['token(input:{address:$address,networkId:$network}){risk{coverage reasons sellTax}}', ['address', 'network']],
  ath: ['getTokenBars(symbol:$symbol,from:$past,to:$now,resolution:"1D",removeEmptyBars:true){t h}', ['symbol', 'past', 'now']],
};
const VAR_TYPES = { ids: '[String]', address: 'String!', network: 'Int!', tokenId: 'String!', symbol: 'String!', now: 'Int!', past: 'Int!' };
export const INFO_PART_NAMES = Object.freeze(Object.keys(INFO_PARTS));

/** Codex's answers for the info card, part by part: { about, launch, stats, flow5m, traders, top, ath }, each null when not answered. */
export async function codexInfo(address, { chain, apiKey, fetchImpl = fetch, now = Date.now(), log = () => {} } = {}) {
  const network = CODEX_NETWORKS[chain]; if (!apiKey || !network) return {};
  const t = Math.floor(now / 1000), id = `${address}:${network}`;
  const values = { ids: [id], address, network, tokenId: id, symbol: id, now: t, past: t - 3 * 365 * 86_400 };
  const ask = async ([q, vars], part) => {
    const query = `query(${vars.map(v => `$${v}:${VAR_TYPES[v]}`).join(',')}){x:${q}}`;
    const r = await fetchImpl(CODEX_API, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8_000), headers: { 'content-type': 'application/json', accept: 'application/json', Authorization: apiKey }, body: JSON.stringify({ query, variables: Object.fromEntries(vars.map(v => [v, values[v]])) }) });
    const j = await r.json().catch(() => null);
    if (j?.errors?.length) log({ event: 'bot_codex_info_error', part, why: String(j.errors[0]?.message ?? '').replace(/[\u0000-\u001f]/g, ' ').slice(0, 120) });
    return j?.data?.x ?? null;
  };
  const out = {};
  await Promise.all(Object.entries(INFO_PARTS).map(async ([part, spec]) => { out[part] = await ask(spec, part).catch(() => null); }));
  return out;
}

/** The info card's Codex parts as the admin's Data sources screen shows them: [{ part, ok, why }] on wrapped SOL. */
export async function codexInfoProbe({ apiKey, fetchImpl = fetch, now = Date.now() } = {}) {
  if (!apiKey) return INFO_PART_NAMES.map(part => ({ part, ok: false, why: 'CODEX_API_KEY is not set on this server' }));
  const why = {};
  const out = await codexInfo(SOL_MINT, { chain: SOLANA, apiKey, fetchImpl, now, log: e => { why[e.part] = e.why; } }).catch(() => ({}));
  return INFO_PART_NAMES.map(part => ({ part, ok: out[part] != null, why: out[part] != null ? null : String(why[part] ?? 'no answer').replace(/[*`{}]/g, ' ').slice(0, 90) }));
}

const OWNER = ['function owner() view returns (address)', 'function totalSupply() view returns (uint256)', 'function balanceOf(address) view returns (uint256)'];
/** What the chain itself says: { renounced, freezeRevoked, supply, devUnits } (null where it could not tell). */
export async function chainFacts({ chain, address, decimals, dev, connection = null, provider = null, timeoutMs = 6000 }) {
  const cap = p => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), timeoutMs).unref?.())]);
  const out = { renounced: null, freezeRevoked: null, supply: null, devUnits: null };
  if (chain === SOLANA) {
    if (!connection) return out;
    const { PublicKey } = await import('@solana/web3.js');
    const mint = new PublicKey(address);
    const info = await cap(connection.getParsedAccountInfo(mint)).catch(() => null), p = info?.value?.data?.parsed?.info;
    if (p) { out.renounced = p.mintAuthority == null; out.freezeRevoked = p.freezeAuthority == null; try { out.supply = BigInt(p.supply); } catch { /* unknown */ } }
    if (dev) {
      try {
        const r = await cap(connection.getParsedTokenAccountsByOwner(new PublicKey(dev), { mint }));
        out.devUnits = (r?.value ?? []).reduce((a, x) => a + BigInt(x.account?.data?.parsed?.info?.tokenAmount?.amount ?? 0), 0n);
      } catch { /* unknown */ }
    }
    return out;
  }
  if (!provider) return out;
  const c = new Contract(getAddress(address), OWNER, provider);
  const [owner, supply, devUnits] = await Promise.all([cap(c.owner()).catch(e => (['CALL_EXCEPTION', 'BAD_DATA'].includes(e?.code) ? 'none' : null)), cap(c.totalSupply()).catch(() => null), dev ? cap(c.balanceOf(getAddress(dev))).catch(() => null) : null]);
  // No owner() is not proof of a renounced contract (it may use roles or a proxy admin), so it has its own answer.
  out.renounced = owner === 'none' ? 'none' : owner == null ? null : /^0x0{40}$/i.test(String(owner)) || String(owner).toLowerCase() === '0x000000000000000000000000000000000000dead';
  out.supply = supply == null ? null : BigInt(supply); out.devUnits = devUnits == null ? null : BigInt(devUnits);
  void decimals;
  return out;
}

/** The ten largest wallets of a Solana token from the chain: [{ address, pct }], or null. Pools and other programs' accounts are left out. */
export async function solanaTop({ connection, address, supply, timeoutMs = 6000 }) {
  if (!connection || !supply) return null;
  const cap = p => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), timeoutMs).unref?.())]);
  try {
    const { PublicKey } = await import('@solana/web3.js');
    const rows = (await cap(connection.getTokenLargestAccounts(new PublicKey(address)))).value.slice(0, 20);
    const accounts = (await cap(connection.getMultipleParsedAccounts(rows.map(r => r.address)))).value, by = new Map();
    for (const [i, a] of accounts.entries()) {
      const owner = a?.data?.parsed?.info?.owner;
      // A pool holds its tokens from an address no key can sign for; the burn address is nobody's.
      if (!owner || /^1nc1nerator/.test(owner) || !PublicKey.isOnCurve(new PublicKey(owner).toBytes())) continue;
      by.set(owner, (by.get(owner) ?? 0n) + BigInt(rows[i].amount));
    }
    const out = [...by].map(([a, v]) => ({ address: a, pct: Number(v * 1_000_000n / supply) / 10_000 })).filter(x => x.pct > 0).sort((a, b) => b.pct - a.pct).slice(0, 10);
    return out.length ? out : null;
  } catch { return null; }
}
/** A description as one line without marks or web addresses: whoever made the token wrote it. */
const plainText = (v, n = 280) => { const d = esc(String(v ?? '').replace(/(https?:\/\/|t\.me\/|www\.)\S+/gi, '').replace(/\s+/g, ' ')).trim(); return d.length > n ? `${d.slice(0, n - 1)}…` : d; };

export function installTokenInfo(Engine) {
  const P = Engine.prototype;

  /** An explorer link for a wallet. */
  P.walletUrl = function (chain, address) {
    if (chain === SOLANA) return `https://solscan.io/account/${address}`;
    const ex = this.netByKey(chain)?.explorer; return ex ? `${ex.replace(/\/$/, '')}/address/${address}` : null;
  };
  P.infoTools = function () { return { codexInfo, chainFacts, simulateSale, lpBurned, evmSellCheck, solanaSellCheck, solanaTop, ...(this.tokenInfoTools ?? {}) }; };

  /** Everything the info card shows, from every source at once, each capped in time. */
  P.tokenFacts = async function (card) {
    const t = this.infoTools();
    const [cx, details, dex] = await Promise.all([
      t.codexInfo(card.address, { chain: card.chain, apiKey: this.codexKey, fetchImpl: this.fetchImpl, now: this.now(), log: e => this.log(e) }).catch(() => ({})),
      Promise.resolve(this.detailsOf?.(card)).catch(() => null),
      this.anyTools().lookup(card.address, { fetchImpl: this.fetchImpl, codexKey: this.codexKey }).then(rows => rows.find(r => r.chain === card.chain) ?? null).catch(() => null),
    ]);
    const about = cx.about ?? {}, dev = about.creatorAddress ?? null;
    const node = card.chain === SOLANA ? { connection: this.solanaConnection() } : { provider: this.providerFor(this.netByKey(card.chain)) };
    const s = cx.stats?.results?.[0] ?? {}, sellers = num(s.uniqueSells24), buyers = num(s.uniqueBuys24), nat = this.nativeOf(card.chain)?.symbol;
    const wrapped = dex?.quoteAddress && [nat, `W${nat}`].includes(dex.quoteSymbol) ? dex.quoteAddress : null;
    const [chain, sale, own, lp, gm, gi] = await Promise.all([
      t.chainFacts({ chain: card.chain, address: card.address, decimals: card.decimals, dev, ...node }).catch(() => ({})),
      card.elpida ? null : t.simulateSale(card.address, { chain: card.chain, fetchImpl: this.fetchImpl }).catch(() => null),
      Promise.resolve(card.chain === SOLANA ? t.solanaSellCheck({ ...node, address: card.address, sellers, buyers })
        : t.evmSellCheck({ ...node, pool: dex?.pool ?? null, token: card.address, wrapped, v4Manager: this.netByKey(card.chain)?.v4?.poolManager ?? null, sellers, buyers })).catch(() => null),
      card.elpida && card.chain !== SOLANA ? null : t.lpBurned({ chain: card.chain, pool: dex?.pool ?? null, ...node }).catch(() => null),
      card.elpida ? null : this.gmgn?.security(card.address, card.chain) ?? null,
      this.gmgn?.info?.(card.address, card.chain) ?? null,
    ]);
    // The largest wallets: Codex, then the chain, then GMGN.
    const supply = chain.supply != null && card.decimals != null ? Number(chain.supply) / 10 ** card.decimals : num(about.info?.totalSupply);
    let top = supply ? (cx.top?.items ?? []).filter(x => x?.address).slice(0, 10).map(x => ({ address: x.address, pct: (num(x.shiftedBalance) ?? 0) / supply * 100 })) : [];
    // Ten wallets cannot hold more than there is: a stale supply, not a share.
    const sane = list => list?.length && list.reduce((a, b) => a + b.pct, 0) <= 100.5;
    if (!sane(top) && card.chain === SOLANA) top = await t.solanaTop({ ...node, address: card.address, supply: chain.supply ?? null }).catch(() => null);
    if (!sane(top)) top = await Promise.resolve(this.gmgn?.holders?.(card.address, card.chain) ?? null).catch(() => null);
    return { cx, about, dev, chain, sale, own, lp, gm, gi, dex, supply, sellers, buyers, top: sane(top) ? top : [], details: this.detailsNow(card), fetchedDetails: details };
  };

  /** The (i) card: one fact to a line, with links, the banner above when there is one, and Refresh. */
  P.showTokenInfo = async function (userId, io, id, { replace = false } = {}) {
    const card = this.cardOf(userId, id), f = await this.tokenFacts(card), { cx, about, chain, dex, details, gi } = f, gm = f.gm ?? {};
    const s = cx.stats?.results?.[0] ?? {}, s5 = cx.flow5m?.results?.[0] ?? {}, tr = cx.traders?.results?.[0] ?? {};
    const lines = [`{e:info} **${esc(this.tickerText(card.symbol))}**${card.name ? ` · ${esc(this.nameText(card.name))}` : ''}`,
      `${this.headerIcons(card)} ${this.chainName(card.chain)}${this.venueLine(card, cx, dex) ? ` · ${this.venueLine(card, cx, dex)}` : ''}`, `\`${card.address}\``];
    const desc = plainText(about.info?.description) || plainText(gi?.description);
    // "None" only when a source was read and has none; no answer leaves the line off.
    if (desc || cx.about || gi) lines.push('', `{e:description} Description: ${desc || 'None'}`);
    lines.push('');
    const add = (icon, label, value) => { if (value != null && value !== false) lines.push(`{e:${icon}} ${label}: **${value}**`); };
    const yn = v => (v ? 'Yes' : 'No'), pct = v => `${v >= 10 ? v.toFixed(1) : v.toFixed(2)}%`, signed = v => `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`;
    const ws = cx.wallets?.covered ? cx.wallets : null;
    // Codex does not say whether its percentages run to 1 or to 100, so only a figure that reads one way is used.
    const share = v => (v === 0 || (v > 1 && v <= 100) ? v : null);
    const heldBy = (raw, v) => { try { const all = BigInt(ws.tokenTotalSupply), part = BigInt(raw); if (all > 0n && part <= all) return Number(part * 1_000_000n / all) / 10_000; } catch { /* not measured */ } return share(num(v)); };

    // The market.
    const price = dex?.priceUsd ?? card.dex?.priceUsd ?? null, mcap = dex?.mcap ?? card.dex?.mcap ?? null, coin = this.nativeOf(card.chain)?.symbol;
    add('mcap', 'MC', mcap != null && usdShort(mcap));
    add('balance', 'Price', price != null && priceText(price));
    add('liquidity', 'Liquidity', (dex?.liquidityUsd ?? gi?.liquidity ?? card.dex?.liquidityUsd) != null && usdShort(dex?.liquidityUsd ?? gi?.liquidity ?? card.dex.liquidityUsd));
    // The all-time high as a market cap, at the supply the market cap now is counted with, and how far off it is.
    const highs = (cx.ath?.h ?? []).map(num).filter(v => v > 0), ath = highs.length ? Math.max(...highs) : gi?.athPrice ?? null, count = mcap && price ? mcap / price : f.supply;
    if (ath && count) lines.push(`{e:star} ATH: **${usdShort(ath * count)}**${price ? ` (${signed((price / ath - 1) * 100)})` : ''}`);
    const vol = num(s.volume24) ?? details.volume24 ?? dex?.volume24Usd ?? null, ch = s.change24 != null && Number.isFinite(Number(s.change24)) ? Number(s.change24) * 100 : null;
    add('volume', '24h volume', vol != null && usdShort(vol));
    add(ch >= 0 ? 'up' : 'down', '24h change', ch != null && signed(ch));
    const bs = (b, x) => (num(b) != null && num(x) != null ? `${num(b)}/${num(x)}` : null), h1 = bs(s.uniqueBuys1, s.uniqueSells1), m5 = bs(s5.uniqueBuys5m, s5.uniqueSells5m);
    // DexScreener counts trades, not wallets, so it has its own name and fills only what Codex left out.
    const t1 = bs(dex?.trades?.h1?.buys, dex?.trades?.h1?.sells), t5 = bs(dex?.trades?.m5?.buys, dex?.trades?.m5?.sells);
    add('swap', h1 ? 'Buyers/sellers 1h' : 'Buys/sells 1h', h1 ?? t1); add('live', m5 ? 'Buyers/sellers 5m' : 'Buys/sells 5m', m5 ?? t5);
    // What traders paid to land their trades, in dollars and the network's coin (codexDetails).
    const paid = (usd, n) => `${usdShort(usd)}**${n != null && coin ? ` (${wholeCoins(n)} ${coin})` : ''}`;
    if (details.feesTotal != null) lines.push(`{e:fee} Fees paid: **${paid(details.feesTotal, details.feesTotalNative)}`);
    else if (details.fees24 != null) lines.push(`{e:fee} Fees paid 24h: **${paid(details.fees24, details.fees24Native)}`);
    const tax = taxText(details); if (tax) add('receipt', tax.label, tax.text);
    const stock = this.stockPairOf(card, dex);
    if (stock) lines.push(`{e:chart} Paired Stock: {e:${stock.icon}} **${esc(stock.symbol)}**`);

    // Who holds it.
    lines.push('');
    if (f.dev) {
      const url = this.walletUrl(card.chain, f.dev), codexDev = heldBy(ws?.devHeldAmount, tr.devHeldPercentage);
      const held = codexDev ?? (chain.devUnits != null && chain.supply ? Number(chain.devUnits * 1_000_000n / chain.supply) / 10_000 : null);
      lines.push(`{e:user} Dev: ${url ? `[${short(f.dev)}](${url})` : `\`${short(f.dev)}\``}`);
      add('wallets', 'Dev hold', held != null && pct(held));
    }
    const holders = num(s.holders) ?? num(cx.top?.count) ?? gi?.holders ?? null;
    add('holders', 'Holders', holders != null && Math.round(holders).toLocaleString('en-US'));
    // Fewer than ten wallets read add up to the top 10 only when the token has no more.
    const whole = f.top.length === 10 || (f.top.length && holders != null && holders <= f.top.length), sum = whole ? f.top.reduce((a, b) => a + b.pct, 0) : details.top10 ?? gm.top10 ?? null;
    add('trophy', 'Top 10', sum != null && pct(sum));
    if (f.top.length) lines.push(`{e:pin} ${f.top.map(x => { const u = this.walletUrl(card.chain, x.address), v = x.pct.toFixed(1); return u ? `[${v}](${u})` : v; }).join(', ')}`);
    // GMGN measures bundles by volume and snipers by count, so those keep their own names.
    const bundles = heldBy(ws?.bundlerHeldAmount, tr.bundlerHeldPercentage), snipers = heldBy(ws?.sniperHeldAmount, tr.sniperHeldPercentage), insiders = heldBy(ws?.insiderHeldAmount, tr.insiderHeldPercentage) ?? gm.insiders ?? null;
    if (bundles != null) add('consolidate', 'Bundles', pct(bundles)); else add('consolidate', 'Bundled volume', gm.bundledVolume != null && pct(gm.bundledVolume));
    if (snipers != null) add('runners', 'Snipers', pct(snipers)); else add('runners', 'Sniper wallets', gm.sniperWallets);
    add('eye', 'Insiders', insiders != null && pct(insiders));

    // Safety: Yes or No, and no line for what nothing measured.
    lines.push('');
    const line = honeypotLine({ own: f.own, sale: f.sale, codex: cx.risk?.risk, gmgn: f.gm, sellTax: details.sellTax ?? gm.sellTax ?? null, sellers: f.sellers, buyers: f.buyers });
    if (line) lines.push(line);
    // No owner() proves nothing by itself (roles, a proxy admin), so GMGN's reading of the contract decides, or no line.
    const renounced = chain.renounced === 'none' ? (card.elpida ? true : gm.renounced ?? null) : chain.renounced ?? gm.renounced ?? null;
    add('key', 'Renounced', renounced != null && yn(renounced)); add('unlock', 'Freeze revoked', chain.freezeRevoked != null && yn(chain.freezeRevoked));
    lines.push(...lpLines({ elpida: !!card.elpida && card.chain !== SOLANA, lp: f.lp, gmgn: f.gm }));
    if (details.dexPaid != null) lines.push(`{e:verified} DEX paid: {e:${details.dexPaid ? 'yes' : 'no'}}`);
    const created = num(about.createdAt) ?? (cx.ath?.t?.[0] != null ? num(cx.ath.t[0]) : null);
    add('calendar', 'Age', created && ageText(this.now() / 1000 - created));
    // Links: Codex first, DexScreener's when Codex has none.
    const soc = about.socialLinks ?? {}, links = [['Website', soc.website ?? dex?.website ?? gi?.website], ['X', soc.twitter ?? dex?.twitter ?? gi?.twitter], ['GitHub', soc.github], ['Telegram', soc.telegram ?? dex?.telegram ?? gi?.telegram]]
      .map(([k, v]) => [k, safeUrl(v && !/^https?:/i.test(v) && k === 'X' ? `https://x.com/${String(v).replace(/^@/, '')}` : v)]).filter(([, u]) => u);
    const bm = bubblemapsUrl(card.chain, card.address), image = safeUrl(about.info?.imageLargeUrl ?? dex?.icon), banner = safeUrl(about.info?.imageBannerUrl ?? dex?.header);
    const linkLine = [...links.map(([k, u]) => `[${k}](${u})`), bm && `[Bubblemaps](${bm})`, image && `[Image](${image})`, banner && `[Banner](${banner})`].filter(Boolean);
    if (linkLine.length) lines.push('', `{e:link} ${linkLine.join(' · ')}`);
    lines.push('', `{e:clock} read ${new Date(this.now()).toISOString().slice(11, 19)} UTC`);
    const buttons = [[{ label: 'Refresh', data: `xi:${id}:r`, icon: 'refresh' }, { label: 'Token', data: `xr:${id}`, icon: 'back' }], ...(bm ? [[{ label: 'Bubblemaps', url: bm, icon: 'eye' }]] : [])];
    return this.show(io, { text: lines.join('\n').replace(/\n{3,}/g, '\n\n'), buttons, preview: banner ?? image }, replace);
  };

  /** "Pump.fun → PumpSwap" from what Codex and DexScreener say, or Elpida for Elpida's own tokens. */
  P.venueLine = function (card, cx = null, dex = null) {
    const lp = cx?.launch?.launchpad ?? null, known = this.detailsNow(card).launchpad ?? null;
    const name = lp?.launchpadName ?? lp?.launchpadProtocol ?? known?.name ?? null, migrated = lp ? !!(lp.migrated || lp.completed) : !!known?.migrated;
    return venueText({ launchpad: name, migrated, dex: dex?.dexId ?? card.dex?.dexId ?? null, elpida: !!card.elpida });
  };
  /** The icons in a token's header: its network, and the tokenized stock it is paired with, if any (28 Dec 2026). */
  P.headerIcons = function (card) {
    const pair = this.stockPairOf(card);
    return `{e:${chainIcon(card.chain)}}${pair ? `{e:${pair.icon}}` : ''}`;
  };
  /** The tokenized stock a token is paired with, in its main pool or a deep one beside it: { symbol, icon } or null. */
  P.stockPairOf = function (card, dex = null) {
    for (const symbol of [card.quoteSymbol, dex?.quoteSymbol, dex?.stockPair, card.dex?.quoteSymbol, card.dex?.stockPair]) {
      const icon = quoteIcon(symbol ?? null, card.chain); if (icon && STOCK_ICON_NAMES.includes(icon)) return { symbol, icon };
    }
    return null;
  };
}
const usdShort = v => carryUnit(v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(1)}K` : `$${v.toFixed(2)}`);
const priceText = v => (v >= 1 ? `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}` : `$${v.toFixed(Math.min(18, 3 - Math.floor(Math.log10(v || 1)))).replace(/\.?0+$/, '') || '0'}`);
void SOL_MINT; void DEX_CHAINS;
