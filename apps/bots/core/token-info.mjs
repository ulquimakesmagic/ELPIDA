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
// - Honeypot and burned/locked liquidity: token-safety.mjs. These two lines always show, and say so when not measured.
import { Contract, getAddress } from 'ethers';
import { CODEX_NETWORKS, DEX_CHAINS, SOL_MINT } from './any-token.mjs';
import { simulateSale, lpBurned, honeypotLine, lpLine } from './token-safety.mjs';
import { chainIcon, quoteIcon, STOCK_ICON_NAMES } from './icons.mjs';
import { carryUnit } from './numbers.mjs';

const SOLANA = 'solana';
const CODEX_API = 'https://graph.codex.io/graphql';
const esc = s => String(s ?? '').replace(/[*`{}[\]]/g, '');
const num = v => { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) && n >= 0 && n < 1e15 ? n : null; };
const short = a => `${String(a).slice(0, 4)}…${String(a).slice(-4)}`;
const safeUrl = v => { try { const u = new URL(String(v)); return u.protocol === 'https:' && !u.username && !u.password && u.href.length <= 300 ? u.href : null; } catch { return null; } };

/**
 * Launchpads and DEXes by the names Codex and DexScreener use: the icon and the name to show. Matched on the name in
 * lower case with only letters and digits.
 */
export const VENUES = Object.freeze([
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
  const hit = VENUES.find(([m]) => k === m) ?? VENUES.find(([m]) => k.startsWith(m)) ?? VENUES.find(([m]) => m.length >= 5 && k.includes(m));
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
  stats: ['filterTokens(tokens:$ids,useAggregatedStats:true){results{holders change24 volume24 uniqueBuys1 uniqueSells1}}', ['ids']],
  flow5m: ['filterTokens(tokens:$ids,useAggregatedStats:true){results{uniqueBuys5m uniqueSells5m}}', ['ids']],
  traders: ['filterTokens(tokens:$ids,useAggregatedStats:true){results{sniperHeldPercentage bundlerHeldPercentage insiderHeldPercentage devHeldPercentage}}', ['ids']],
  // The same wallets as raw amounts over the supply, so the unit is certain, and `covered` tells zero from not measured.
  wallets: ['tokenWalletStats(input:{tokenAddress:$address,networkId:$network}){covered tokenTotalSupply sniperHeldAmount bundlerHeldAmount insiderHeldAmount devHeldAmount}', ['address', 'network']],
  top: ['holders(input:{tokenId:$tokenId}){count items{address shiftedBalance}}', ['tokenId']],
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

export function installTokenInfo(Engine) {
  const P = Engine.prototype;

  /** An explorer link for a wallet. */
  P.walletUrl = function (chain, address) {
    if (chain === SOLANA) return `https://solscan.io/account/${address}`;
    const ex = this.netByKey(chain)?.explorer; return ex ? `${ex.replace(/\/$/, '')}/address/${address}` : null;
  };
  P.infoTools = function () { return { codexInfo, chainFacts, simulateSale, lpBurned, ...(this.tokenInfoTools ?? {}) }; };

  /** Everything the info card shows, from every source at once, each capped in time. */
  P.tokenFacts = async function (card) {
    const t = this.infoTools();
    const [cx, details, dex] = await Promise.all([
      t.codexInfo(card.address, { chain: card.chain, apiKey: this.codexKey, fetchImpl: this.fetchImpl, now: this.now(), log: e => this.log(e) }).catch(() => ({})),
      Promise.resolve(this.detailsOf?.(card)).catch(() => null),
      this.anyTools().lookup(card.address, { fetchImpl: this.fetchImpl, codexKey: null }).then(rows => rows.find(r => r.chain === card.chain) ?? null).catch(() => null),
    ]);
    const about = cx.about ?? {}, dev = about.creatorAddress ?? null;
    const node = card.chain === SOLANA ? { connection: this.solanaConnection() } : { provider: this.providerFor(this.netByKey(card.chain)) };
    const [chain, sale, lp, gm] = await Promise.all([
      t.chainFacts({ chain: card.chain, address: card.address, decimals: card.decimals, dev, ...node }).catch(() => ({})),
      card.elpida ? null : t.simulateSale(card.address, { chain: card.chain, fetchImpl: this.fetchImpl }).catch(() => null),
      card.elpida && card.chain !== SOLANA ? null : t.lpBurned({ chain: card.chain, pool: dex?.pool ?? null, ...node }).catch(() => null),
      card.elpida ? null : this.gmgn?.security(card.address, card.chain) ?? null,
    ]);
    return { cx, about, dev, chain, sale, lp, gm, dex, details: this.detailsNow(card), fetchedDetails: details };
  };

  /** The (i) card: one fact to a line, with links, the banner above when there is one, and Refresh. */
  P.showTokenInfo = async function (userId, io, id, { replace = false } = {}) {
    const card = this.cardOf(userId, id), f = await this.tokenFacts(card), { cx, about, chain, dex, details } = f;
    const s = cx.stats?.results?.[0] ?? {}, s5 = cx.flow5m?.results?.[0] ?? {}, tr = cx.traders?.results?.[0] ?? {};
    const lines = [`{e:info} **${esc(this.tickerText(card.symbol))}**${card.name ? ` · ${esc(this.nameText(card.name))}` : ''}`,
      `${this.headerIcons(card)} ${this.chainName(card.chain)}${this.venueLine(card, cx, dex) ? ` · ${this.venueLine(card, cx, dex)}` : ''}`, `\`${card.address}\``];
    const desc = String(about.info?.description ?? '').replace(/\s+/g, ' ').trim();
    if (desc) lines.push('', esc(desc.length > 280 ? `${desc.slice(0, 277)}…` : desc));
    lines.push('');
    const pct = v => `${v >= 10 ? v.toFixed(1) : v.toFixed(2)}%`, ws = cx.wallets?.covered ? cx.wallets : null;
    // Codex does not say whether its percentages run to 1 or to 100, so only a figure that reads one way is used.
    const share = v => (v === 0 || (v > 1 && v <= 100) ? v : null);
    const heldBy = (raw, v) => { try { const all = BigInt(ws.tokenTotalSupply), part = BigInt(raw); if (all > 0n && part <= all) return Number(part * 1_000_000n / all) / 10_000; } catch { /* not measured */ } return share(num(v)); };
    const total = (() => { const ts = num(about.info?.totalSupply); if (ts) return ts; if (chain.supply != null && card.decimals != null) return Number(chain.supply) / 10 ** card.decimals; return null; })();
    // Dev, with the share of supply the dev wallet holds: Codex's figure, or the chain's balance over supply.
    if (f.dev) {
      const url = this.walletUrl(card.chain, f.dev), codexDev = heldBy(ws?.devHeldAmount, tr.devHeldPercentage);
      const held = codexDev ?? (chain.devUnits != null && chain.supply ? Number(chain.devUnits * 1_000_000n / chain.supply) / 10_000 : null);
      lines.push(`{e:user} Dev: ${url ? `[${short(f.dev)}](${url})` : `\`${short(f.dev)}\``}${held != null ? ` · Dev hold: **${pct(held)}**` : ''}`);
    }
    const holders = num(s.holders) ?? num(cx.top?.count);
    if (holders != null) lines.push(`{e:holders} Holders: **${Math.round(holders).toLocaleString('en-US')}**`);
    const items = (cx.top?.items ?? []).filter(x => x?.address).slice(0, 10), shares = total ? items.map(x => ({ a: x.address, p: (num(x.shiftedBalance) ?? 0) / total * 100 })) : [];
    // Ten wallets cannot hold more than there is: a stale supply, not a share.
    if (shares.length && shares.reduce((a, b) => a + b.p, 0) <= 100.5) {
      lines.push(`{e:trophy} Top 10: **${pct(shares.reduce((a, b) => a + b.p, 0))}** · ${shares.map(x => { const u = this.walletUrl(card.chain, x.a); return u ? `[${x.p.toFixed(1)}](${u})` : x.p.toFixed(1); }).join(', ')}`);
    } else if (details.top10 != null) lines.push(`{e:trophy} Top 10: **${pct(details.top10)}**`);
    else if (f.gm?.top10 != null) lines.push(`{e:trophy} Top 10: **${pct(f.gm.top10)}** (GMGN)`);
    const parts = [['Bundles', heldBy(ws?.bundlerHeldAmount, tr.bundlerHeldPercentage)], ['Snipers', heldBy(ws?.sniperHeldAmount, tr.sniperHeldPercentage)], ['Insiders', heldBy(ws?.insiderHeldAmount, tr.insiderHeldPercentage)]].filter(([, v]) => v != null);
    // GMGN measures bundles by volume and snipers by count, so they keep their own names.
    const has = k => parts.some(([n]) => n === k), gm = f.gm ?? {}, extra = [!has('Bundles') && gm.bundledVolume != null && `Bundled volume: **${pct(gm.bundledVolume)}**`, !has('Snipers') && gm.sniperWallets != null && `Sniper wallets: **${gm.sniperWallets}**`, !has('Insiders') && gm.insiders != null && `Insiders: **${pct(gm.insiders)}**`].filter(Boolean);
    if (parts.length || !extra.length) lines.push(`{e:eye} ${parts.length ? parts.map(([k, v]) => `${k}: **${pct(v)}**`).join(' · ') : 'Bundles, snipers: not available'}`);
    if (extra.length) lines.push(`{e:eye} ${extra.join(' · ')} (GMGN)`);
    lines.push(lpLine({ elpida: !!card.elpida && card.chain !== SOLANA, lp: f.lp, gmgn: f.gm }));
    const yn = v => (v ? 'Yes' : 'No');
    const flags = [chain.renounced != null && (chain.renounced === 'none' ? (card.elpida ? 'Renounced: **Yes**' : 'Owner: **none in the contract**') : `Renounced: **${yn(chain.renounced)}**`), chain.freezeRevoked != null && `Freeze revoked: **${yn(chain.freezeRevoked)}**`].filter(Boolean);
    if (flags.length) lines.push(`{e:key} ${flags.join(' · ')}`);
    if (!card.elpida) lines.push(honeypotLine({ chain: card.chain, sale: f.sale, sellTax: details.sellTax ?? f.gm?.sellTax ?? null, gmgn: f.gm }));
    if (details.dexPaid != null) lines.push(`{e:check} DEX paid: **${yn(details.dexPaid)}**`);
    const created = num(about.createdAt) ?? (cx.ath?.t?.[0] != null ? num(cx.ath.t[0]) : null);
    if (created) lines.push(`{e:calendar} Age: **${ageText(this.now() / 1000 - created)}**`);
    const vol = num(s.volume24) ?? details.volume24, ch = s.change24 != null && Number.isFinite(Number(s.change24)) ? Number(s.change24) * 100 : null;
    if (vol != null || ch != null) lines.push(`{e:volume} 24h volume: **${vol != null ? usdShort(vol) : '?'}**${ch != null ? ` · 24h: **${ch >= 0 ? '+' : ''}${ch.toFixed(1)}%**` : ''}`);
    const bs = (b, x) => (num(b) != null && num(x) != null ? `${num(b)}/${num(x)}` : null), h1 = bs(s.uniqueBuys1, s.uniqueSells1), m5 = bs(s5.uniqueBuys5m, s5.uniqueSells5m);
    if (h1 || m5) lines.push(`{e:swap} Buyers/sellers: ${[h1 && `1h **${h1}**`, m5 && `5m **${m5}**`].filter(Boolean).join(' · ')}`);
    // DexScreener counts trades, not wallets, so it has its own name and fills only what Codex left out.
    const t1 = !h1 && bs(dex?.trades?.h1?.buys, dex?.trades?.h1?.sells), t5 = !m5 && bs(dex?.trades?.m5?.buys, dex?.trades?.m5?.sells);
    if (t1 || t5) lines.push(`{e:swap} Buys/sells: ${[t1 && `1h **${t1}**`, t5 && `5m **${t5}**`].filter(Boolean).join(' · ')}`);
    if (details.feesTotal != null) lines.push(`{e:fee} Fees paid: **${usdShort(details.feesTotal)}**`);
    // All-time high: the highest daily high as a market cap, against the price now.
    const highs = (cx.ath?.h ?? []).map(num).filter(v => v != null), price = card.dex?.priceUsd ?? dex?.priceUsd ?? null;
    if (highs.length && total) {
      const ath = Math.max(...highs), now = price ?? null;
      lines.push(`{e:star} ATH: **${usdShort(ath * total)}** market cap${now ? ` · now ${now >= ath ? 'at its high' : `${((1 - now / ath) * 100).toFixed(0)}% below`}` : ''}`);
    }
    // Links: Codex first, DexScreener's when Codex has none.
    const soc = about.socialLinks ?? {}, links = [['Website', soc.website ?? dex?.website], ['X', soc.twitter ?? dex?.twitter], ['GitHub', soc.github], ['Telegram', soc.telegram ?? dex?.telegram]]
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
    const pair = quoteIcon(card.quoteSymbol ?? card.dex?.quoteSymbol ?? null, card.chain);
    return `{e:${chainIcon(card.chain)}}${pair && STOCK_ICON_NAMES.includes(pair) ? `{e:${pair}}` : ''}`;
  };
}
const usdShort = v => carryUnit(v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `$${(v / 1e3).toFixed(1)}K` : `$${v.toFixed(2)}`);
void SOL_MINT; void DEX_CHAINS;
