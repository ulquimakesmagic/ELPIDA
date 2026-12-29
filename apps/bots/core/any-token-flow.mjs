// The token card and its trades (any-token.mjs has the data and the trading). Installed onto BotEngine.
// Paste an address → which network → the card → Buy/Sell buttons → review (with the fee) → Confirm → trade.
import { formatUnits } from 'ethers';
import { addressKind, defaultAnyTools, OUTSIDE_FEE_BPS, ELPIDA_BOT_FEE_BPS, SOL_MINT, DEX_CHAINS } from './any-token.mjs';
import { chainIcon } from './icons.mjs';
import { fmt } from './evm-launch.mjs';
import { SolanaMover } from './transfers.mjs';
import { SolanaTokenMover, solanaTokenInfo } from './token-movers.mjs';
import { shareOf } from './tokens.mjs';
import { positionLines, DETAILS_WAIT_MS } from './position.mjs';
import { readAmount, readAmountData, toUnits, unitsWorth, impactText } from './amounts.mjs';
import { usdcMover, USDC_DECIMALS } from './cash.mjs';
import { carryUnit } from './numbers.mjs';

const esc = s => String(s ?? '').replace(/[*`{}]/g, '');
/** A balance read that gives up (null, shown as ?) after BALANCE_WAIT_MS, so one slow node cannot hold a card. */
const capped = p => Promise.race([Promise.resolve(p).catch(() => null), new Promise(r => { const t = setTimeout(() => r(null), BALANCE_WAIT_MS); t.unref?.(); })]);
const usd = n => n == null ? '--' : carryUnit(n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}K` : n >= 1 ? `$${n.toFixed(2)}` : n > 0 ? `$${n.toPrecision(3)}` : '$0');
export const LOW_LIQUIDITY_USD = 10_000, VERY_LOW_LIQUIDITY_USD = 1_000, MAX_CARDS = 10;
/** Coin kept back for network fees when choosing a wallet for a buy. */
export const EVM_FEE_RESERVE = 3n * 10n ** 14n, SOL_FEE_RESERVE = 5_000_000n;
export const REFRESH_WAIT_MS = 2_500, MARKET_CACHE_MS = 10_000, BALANCE_WAIT_MS = 4_000;
/** How long a price impact is reused on a card that is opened or refreshed (IMPACT_LIVE_MS on one that updates by itself). */
export const IMPACT_MS = 60_000;
/** A token count, short: 300K, 1.25M, 4.2B; small counts keep their digits. */
export const compactCount = n => carryUnit(n >= 1e12 ? `${+(n / 1e12).toFixed(2)}T` : n >= 1e9 ? `${+(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${+(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${+(n / 1e3).toFixed(n >= 1e5 ? 0 : 1)}K` : n >= 1 ? `${+n.toFixed(2)}` : `${+n.toPrecision(3)}`);
const SOLANA = 'solana', impactKey = card => `${card.chain}:${card.address}`;

export function installAnyToken(Engine) {
  const P = Engine.prototype;
  P.anyTools = function () { return this.anyTokenTools ?? defaultAnyTools; };
  /** Elpida's 1% on outside tokens: where it goes, or an error when this server has no treasury for the network. */
  P.outsideFee = function (chain, bps = OUTSIDE_FEE_BPS) {
    if (chain === SOLANA) {
      const receiver = this.solanaLauncher?.net?.launchlab?.launchFee?.treasury;
      if (!receiver) throw new Error('Trading on Solana through the bot needs Elpida\'s fee wallet set up on this server. Nothing was sent.');
      return { bps, receiver };
    }
    const receiver = this.netByKey(chain)?.v2?.shared?.treasury;
    if (!/^0x[0-9a-fA-F]{40}$/.test(String(receiver ?? ''))) throw new Error(`Trading on ${this.chainName(chain)} through the bot needs Elpida's treasury set up for that network. Nothing was sent.`);
    return { bps, receiver };
  };
  /** The bot's fee on a trade: 1% on every token, on top of an Elpida token's own trading fee. */
  P.tradeFee = function (card) { return this.outsideFee(card.chain, card.elpida ? ELPIDA_BOT_FEE_BPS : OUTSIDE_FEE_BPS); };
  P.nativeOf = function (chain) { return chain === SOLANA ? { symbol: 'SOL', decimals: 9 } : { symbol: this.netByKey(chain).nativeCurrency.symbol, decimals: this.netByKey(chain).nativeCurrency.decimals ?? 18 }; };

  /**
   * A pasted address, from anywhere in the bot: finds its network (asks when an EVM token is on several), then shows
   * its card. `chainHint`: the network the user already picked, used when the token is there.
   */
  P.pasteAddress = async function (userId, io, text, chainHint = null) {
    const address = String(text).trim(), kind = addressKind(address), t = this.anyTools();
    if (!kind) throw new Error('That is not a token address.');
    const s = this.session(userId); s.flow = null; s.step = null; s.draft = {};
    if (kind === SOLANA) {
      if (!this.solanaConnection()) throw new Error('Solana is not connected on this server right now.');
      return this.openCard(userId, io, { chain: SOLANA, address });
    }
    const dex = await t.lookup(address, { fetchImpl: this.fetchImpl, codexKey: this.codexKey }).catch(() => []);
    const evmNets = this.networks.filter(n => n.kind !== 'solana');
    let chains = dex.map(d => d.chain).filter(c => evmNets.some(n => n.key === c));
    if (chainHint && evmNets.some(n => n.key === chainHint) && !chains.includes(chainHint)) {
      // The network picked first: is the token there?
      if (await t.evmToken(this.providerFor(this.netByKey(chainHint)), address).catch(() => null)) chains = [chainHint];
    }
    if (!chains.length) {
      // Not on DexScreener: look for the contract on each network.
      const found = await Promise.all(evmNets.map(async n => (await Promise.race([t.evmToken(this.providerFor(n), address).catch(() => null), new Promise(r => setTimeout(r, 6000).unref?.())])) ? n.key : null));
      chains = found.filter(Boolean);
    }
    if (!chains.length) throw new Error('I could not find that token on any network here.');
    if (chainHint && chains.includes(chainHint)) chains = [chainHint];
    if (chains.length === 1) return this.openCard(userId, io, { chain: chains[0], address, dex: dex.find(d => d.chain === chains[0]) });
    const id = this.keepCard(userId, { address, pending: true });
    return io.send({ text: 'That token is on several networks. Which one?', buttons: [...chains.map(c => [{ label: this.chainName(c), data: `xc:${id}:${c}`, icon: chainIcon(c) }]), [{ label: 'Cancel', data: 'cancel', icon: 'cancel' }]] });
  };
  // Cards are saved, so their buttons keep working after the session ends or the bot restarts (ids start with "c";
  // older in-session ids are still read from the session while it lasts). BigInts never reach a card.
  P.keepCard = function (userId, card) {
    // When the card was opened: it refreshes itself for LIVE_FOR_MS from then (position.mjs).
    card = { ...card, openedAt: card.openedAt ?? this.now() };
    const plain = JSON.parse(JSON.stringify(card, (k, v) => (typeof v === 'bigint' ? v.toString() : v))), id = `c${this.store.saveCard(userId, plain).toString(36)}`;
    const s = this.session(userId); s.cards ??= new Map(); s.cards.set(id, plain);
    while (s.cards.size > MAX_CARDS) s.cards.delete(s.cards.keys().next().value);
    return id;
  };
  P.cardOf = function (userId, id) {
    const hit = this.session(userId).cards?.get(id); if (hit) return hit;
    const saved = /^c[0-9a-z]{1,10}$/.test(String(id)) ? this.store.card(userId, parseInt(String(id).slice(1), 36)) : null;
    if (!saved) throw new Error('I no longer have that card. Paste the address again.');
    return saved;
  };
  /** Saves a changed card under the same id (a refresh's new prices). */
  P.saveCardAs = function (userId, id, card) {
    const s = this.session(userId); s.cards?.set(id, card);
    if (/^c[0-9a-z]{1,10}$/.test(String(id))) this.store.updateCard(userId, parseInt(String(id).slice(1), 36), card);
  };

  /** Reads the token on its network (and whether Elpida launched it), keeps it as a card and shows it. */
  P.openCard = async function (userId, io, { chain, address, dex = null }) {
    const t = this.anyTools();
    dex ??= (await t.lookup(address, { fetchImpl: this.fetchImpl, codexKey: this.codexKey }).catch(() => [])).find(d => d.chain === chain) ?? await this.elpidaMarket(chain, address).catch(() => null);
    let token, elpida = null;
    if (chain === SOLANA) {
      const names = await this.tokenNames(SOLANA).catch(() => ({}));
      token = await solanaTokenInfo(this.solanaConnection(), address, names);
      if (names[address]) elpida = { solana: true };
    } else {
      const net = this.netByKey(chain), provider = this.providerFor(net);
      if (this.canTrade(chain)) elpida = await this.tools().findToken(net, provider, address).catch(() => null);
      token = elpida ? { address: elpida.address, symbol: elpida.symbol, name: elpida.name, decimals: 18 } : await t.evmToken(provider, address);
      if (!token) throw new Error(`That address is not a token on ${net.name}.`);
    }
    const card = { chain, address: token.address, symbol: dex?.symbol || token.symbol, name: dex?.name || token.name || '', decimals: token.decimals, program: token.program ?? null, taxBps: token.taxBps ?? null,
      elpida: elpida ? (chain === SOLANA ? { solana: true } : { feeBps: elpida.feeBps, native: elpida.native }) : null, dex,
      // What it is paired with, for a token paired to a tokenized stock (both icons in the header, 28 Dec 2026).
      quoteSymbol: elpida ? (await Promise.resolve(this.market?.rows()).catch(() => []))?.find(r => r.chain === chain && String(r.address).toLowerCase() === String(token.address).toLowerCase())?.quoteSymbol ?? null : dex?.quoteSymbol ?? null };
    const id = this.keepCard(userId, card);
    return this.showCard(userId, io, id);
  };

  /**
   * What the card's balance line shows (Malik, 26 Dec 2026: "the wallet emoji(number of wallets) ... then sol/evm emoji
   * (then balance) then usdc emoji (then usdc balance)"): the network's coin across all the user's wallets there, and
   * cash (what the blue buttons spend: USDC in the default Solana wallet, or USDG in the default EVM wallet on Robinhood
   * Chain). `coin` and `held` stay the default
   * wallet's, which the cash sale checks. Each read is capped in time; one that did not answer is null.
   */
  P.cardBalances = async function (userId, card) {
    const kind = card.chain === SOLANA ? 'solana' : 'evm', w = this.wallets.defaultWallet(userId, kind), nat = this.nativeOf(card.chain);
    // The active profile's wallets (profiles.mjs) for the line; the default wallet's coin and holding for the cash sale.
    const all = this.profileWallets(userId, kind).slice(0, 20), coinOf = this.balanceReader(card, 'buy'), heldOf = this.balanceReader(card, 'sell');
    const sol = this.cashOn?.() ? this.wallets.defaultWallet(userId, 'solana') : null, conn = sol ? this.solanaConnection?.() : null;
    const [coins, own, held, usdc] = await Promise.all([Promise.all(all.map(coinOf)), all.some(x => x.id === w.id) ? null : coinOf(w), heldOf(w), this.cardDollar?.(card.chain) ? capped(this.localDollars(userId, card.chain)) : conn ? capped(usdcMover(conn).balance(sol.address)).then(b => (b == null ? null : BigInt(b))) : null]);
    const coinAll = coins.some(c => c == null) ? null : coins.reduce((a, b) => a + b, 0n), coin = own ?? coins[all.findIndex(x => x.id === w.id)] ?? null;
    return { w, coin, held, nat, coinAll, count: all.length, usdc };
  };

  /** The market row for a card's token, shared by refreshes within MARKET_CACHE_MS; null when there is none. */
  P.marketOf = function (card) {
    this.marketCache ??= new Map();
    const key = `${card.chain}:${card.address}`, hit = this.marketCache.get(key);
    if (hit && this.now() - hit.at < MARKET_CACHE_MS) return hit.row;
    const row = this.anyTools().lookup(card.address, { fetchImpl: this.fetchImpl, codexKey: this.codexKey }).then(r => r.find(d => d.chain === card.chain) ?? null, () => null).then(r => r ?? this.elpidaMarket(card.chain, card.address).catch(() => null));
    if (this.marketCache.size > 500) this.marketCache.clear();
    this.marketCache.set(key, { at: this.now(), row });
    return row;
  };
  P.showCard = async function (userId, io, id, { replace = false, fresh = null, stamp = false } = {}) {
    let card = this.cardOf(userId, id);
    const waited = fresh ? Promise.race([fresh, new Promise(r => { const t = setTimeout(() => r(undefined), REFRESH_WAIT_MS); t.unref?.(); })]) : Promise.resolve(undefined);
    const details = card.pending ? null : Promise.race([this.detailsOf(card), new Promise(r => { const t = setTimeout(r, DETAILS_WAIT_MS); t.unref?.(); })]);
    // The coin's price for the card's quote line, and English for a ticker or name in another script (both cached).
    const [balances, dex, , coinUsd] = await Promise.all([this.cardBalances(userId, card), waited, details, this.nativeUsd?.(card.chain).catch(() => null), this.translate?.([card.symbol, card.name]),
      card.pending ? null : Promise.race([this.impactOf(card), new Promise(r => { const t = setTimeout(r, DETAILS_WAIT_MS); t.unref?.(); })])]);
    if (coinUsd > 0) { card = { ...card, coinUsd }; this.saveCardAs(userId, id, card); }
    const keep = found => {
      // DexScreener did not answer this time: what only it knows (the main pool, its liquidity, links) stays as last read.
      const old = card.dex, row = found?.partial && old ? { ...old, ...Object.fromEntries(Object.entries(found).filter(([, v]) => v != null)), liquidityUsd: old.liquidityUsd ?? found.liquidityUsd } : found;
      if (row) { card = { ...this.cardOf(userId, id), dex: row, symbol: row.symbol || card.symbol, name: row.name || card.name }; this.saveCardAs(userId, id, card); }
    };
    if (dex) keep(dex); else if (fresh) fresh.then(keep).catch(() => {});
    // The position stays on the card for as long as it is held, however often the address is pasted (26 Dec 2026).
    const position = await this.positionFor(userId, card, { known: balances.held == null ? {} : { [balances.w.id]: balances.held } }).catch(() => null);
    const out = await this.show(io, this.cardMessage(userId, id, card, { ...balances, position, stamp }), replace);
    this.goLive?.(userId, io, { id, balances, held: position && !position.unknown ? position.heldUnits : undefined });
    return out;
  };
  /** The card as a message, from what was read. */
  P.cardMessage = function (userId, id, card, { coin, coinAll = coin, count = 1, usdc = null, nat, position = null, stamp = false }) {
    const d = card.dex;
    const liq = d?.liquidityUsd ?? null;
    const warn = liq == null ? null : liq < VERY_LOW_LIQUIDITY_USD ? '{e:warning} **VERY LOW LIQUIDITY**' : liq < LOW_LIQUIDITY_USD ? '{e:warning} **Low liquidity**' : null;
    // The header as Malik showed it (28 Dec 2026): ticker, name, network and where it launched or trades now, then the address.
    const venue = this.venueLine?.(card);
    // On Telegram, Alert, Share, Info and Menu are links in the card's text, as on Cove's (Ulquiorra, 29 Dec 2026: "i want
    // the alert button and the share button and menu button to be on the card instead of buttons side"). Discord opens
    // Telegram links outside the chat, so its cards keep them as buttons.
    const links = this.cardLinks(userId, id);
    const text = [`**${esc(this.tickerText(card.symbol))}**${card.name ? ` · ${esc(this.nameText(card.name))}` : ''} · ${this.headerIcons?.(card) ?? `{e:${chainIcon(card.chain)}}`} ${this.chainName(card.chain)}${venue ? ` · ${venue}` : ''}`, `\`${card.address}\``, '',
      ...(warn ? [warn, ''] : []),
      `{e:mcap} MC: ${usd(d?.mcap)} · {e:liquidity} Liq: ${usd(liq)}`,
      ...(d?.priceUsd ? [`{e:balance} Price: ${usd(d.priceUsd)}`] : []),
      ...this.quoteLine(card, nat),
      '',
      ...(position?.unknown ? ['{e:warning} Your position could not be read right now. Tap Refresh.', ''] : position ? [...positionLines(position, { symbol: card.symbol, native: nat.symbol }), ''] : []),
      // One line for the balances, no wallet name (Malik, 26 Dec 2026: "the main EVM/ SOLANA TEXT should be removed").
      [count > 1 && `{e:wallets}(${count})`, `{e:${chainIcon(card.chain)}} ${coinAll == null ? '?' : fmt(coinAll, nat.decimals, 4)}`, usdc != null && `{e:${this.cardDollar?.(card.chain) ? 'usdg' : 'usdc'}} ${fmt(usdc, USDC_DECIMALS, 2)}`].filter(Boolean).join(' · '), '',
      // Fees, slippage and what the blue (cash) buttons do are in /help and the docs (Malik, 22 Dec 2026: "don't put too
      // much info"); the card keeps the token, its numbers, the wallet and when it was read.
      ...(card.elpida ? ['{e:verified} Launched on Elpida'] : []),
      // When it was read, only on the edit a Refresh makes; the card's own updates every 15 seconds leave it out (Malik,
      // 26 Dec 2026: "the updated text should only show after a refresh and disappear after").
      ...(stamp ? [`{e:clock} updated ${new Date(this.now()).toISOString().slice(11, 19)} UTC`] : []),
      ...(links ? [`${links.alert} · ${links.share} · ${links.info} · ${links.menu}`] : [])].join('\n').replace(/\n+$/, '');
    // The PnL card only once the user has bought this token (Ulquiorra: "pnl card button shouldn't show till a position has been taken").
    const traded = this.profileTrades(userId, card.chain, card.address).some(t => t.side === 'buy');
    const buttons = [
      ...this.presetRow(userId, 'buy', nat.symbol, { prefix: `xb:${id}`, custom: `xx:${id}:buy`, style: 'success' }),
      ...this.presetRow(userId, 'sell', nat.symbol, { prefix: `xs:${id}`, custom: `xx:${id}:sell`, style: 'danger', word: 'Sell' }),
      ...this.cashCardRows(card, id, userId),
      // The active profile and the wallets the card trades with (Malik, 26 Dec 2026; profiles.mjs).
      this.walletRow(userId, card, id),
      [{ label: 'TP / SL', data: `xo:${id}`, icon: 'chart' }, ...(traded ? [{ label: 'PnL card', data: `xp:${id}`, icon: 'pnl' }] : [])],
      ...(links ? [] : [[{ label: 'Alert', data: `xa:${id}`, icon: 'bell' }, { label: 'Share', data: `xsh:${id}`, icon: 'link' }, { label: 'Info', data: `xi:${id}`, icon: 'info' }]]),
      [{ label: 'Refresh', data: `xr:${id}:r`, icon: 'refresh' }, ...(d?.url ? [{ label: 'Chart', url: d.url, icon: 'chart' }] : []), ...(links ? [] : [{ label: 'Home', data: 'menu', icon: 'home' }])]];
    return { text, buttons, card: true };
  };

  /**
   * What one of the network's coins buys at the market price (Malik, 26 Dec 2026: "the token/trade card should show a
   * standard quote depending on the chain e.g. 1 $SOL -> 300k (ticker)"). Before fees and price impact; none without prices.
   */
  P.quoteLine = function (card, nat) {
    const coin = card.coinUsd ?? this.nativePrices?.get(nat.symbol)?.usd, price = card.dex?.priceUsd;
    if (!(coin > 0) || !(price > 0)) return [];
    const impact = this.impactCache?.get(impactKey(card))?.value;
    return [`{e:swap} 1 ${nat.symbol} ≈ **${compactCount(coin / price)}** $${esc(card.symbol)}`, ...(impact != null ? [`{e:chart} Price Impact: **${impactText(impact)}**`] : [])];
  };
  /**
   * The price impact of a 1-coin buy in percent, from the routes a buy would really take (Ulquiorra, 29 Dec 2026: "the
   * price impact exact value placed after a : and not about x%"): Jupiter's own figure on Solana; elsewhere the rate for
   * one coin against the rate for a hundredth of one. Null when no route answers, and the card then leaves the line out.
   */
  P.impactOf = function (card, maxAge = IMPACT_MS) {
    this.impactCache ??= new Map();
    const key = impactKey(card), hit = this.impactCache.get(key);
    if (hit && this.now() - hit.at < maxAge) return hit.wait;
    const entry = { at: this.now(), value: hit?.value ?? null, wait: null };
    entry.wait = this.readImpact(card).then(v => { entry.value = v; return v; }, () => entry.value);
    if (this.impactCache.size > 500) this.impactCache.clear();
    this.impactCache.set(key, entry);
    return entry.wait;
  };
  P.readImpact = async function (card) {
    const t = this.anyTools(), nat = this.nativeOf(card.chain), one = 10n ** BigInt(nat.decimals);
    if (card.chain === SOLANA) {
      const o = await t.solOrder({ apiKey: this.jupiterKey, inputMint: SOL_MINT, outputMint: card.address, amount: one, slippageBps: 300, fetchImpl: this.fetchImpl });
      return o.priceImpact ?? null;
    }
    const net = this.netByKey(card.chain), provider = this.providerFor(net);
    if (card.elpida && !card.elpida.native) return null;
    const token = card.elpida ? await this.tools().findToken(net, provider, card.address) : null;
    const out = v => (token ? this.tools().quoteTrade({ provider, token, side: 'buy', amountIn: v }) : t.evmQuote({ net, token: card.address, side: 'buy', amountIn: v, fee: null, fetchImpl: this.fetchImpl })).then(q => BigInt(q.out));
    const [big, small] = await Promise.all([out(one), out(one / 100n)]);
    if (big <= 0n || small <= 0n) return null;
    const lost = Number(1_000_000n - big * 1_000_000n / (small * 100n)) / 10_000;
    return Math.max(0, lost);
  };
  /** The card's text links on Telegram, or null where they would leave the chat. Tapped, they arrive as /start <payload>. */
  P.cardLinks = function (userId, id) {
    if (!String(userId).startsWith('tg:')) return null;
    const link = (icon, label, payload) => `{e:${icon}} [${label}](https://t.me/${this.botUsername || 'ElpidaLaunchBot'}?start=${payload})`;
    return { alert: link('bell', 'Alert', `t_a_${id}`), share: link('link', 'Share', `t_s_${id}`), info: link('info', 'Info', `t_i_${id}`), menu: link('menu', 'Menu', 't_menu') };
  };
  /**
   * A token's ticker as a link that opens its card in the bot (Ulquiorra, 29 Dec 2026: "alerts should embed the token to bot
   * view when ticker is clicked"). Left plain, Telegram links a $TICKER to its own search. The token travels as its share
   * code, so a link in an old message still opens. Plain text on Discord.
   */
  P.tickerLink = function (userId, chain, token, symbol) {
    const name = `$${esc(symbol).replace(/[\[\]\n]/g, '')}`;
    return String(userId).startsWith('tg:') ? `[${name}](https://t.me/${this.botUsername || 'ElpidaLaunchBot'}?start=t_o_${this.shareCode(chain, token)})` : name;
  };
  /**
   * The Share message (Ulquiorra, 29 Dec 2026, from Cove's "Share $STONK and earn"): the user's own link to this token,
   * what it earns them on Elpida's terms, and buttons to post it.
   */
  P.showShare = async function (userId, io, id) {
    const card = this.cardOf(userId, id), sym = esc(card.symbol), link = this.shareLink(userId, card), tier = this.tierOf(userId), pct = b => `${b / 100}%`;
    const more = this.tierLevels().slice(tier.index + 1).filter(l => l.refBps > tier.refBps).map(l => `${pct(l.refBps)} at ${l.name}`);
    const post = `$${String(card.symbol ?? '').replace(/[^\p{L}\p{N}_.-]/gu, '').slice(0, 12)} on Elpida`;
    return io.send({ text: [`{e:link} **Share $${sym} and earn**`, '', `\`${link}\``, '',
      `Your link opens the $${sym} card. When someone new to this bot joins with it, you earn **up to ${pct(tier.refBps)}** of Elpida's ${ELPIDA_BOT_FEE_BPS / 100}% bot fee on every trade they make, in any token.`,
      `Your tier: **${tier.name}**${more.length ? `. It grows to ${more.join(' and ')}.` : '.'}`, '', 'Claim what you earn in /rewards.'].join('\n'),
      buttons: [[{ label: 'Post on Telegram', url: this.shareUrl(userId, card), icon: 'telegram', style: 'primary' }], [{ label: 'Post on X', url: `https://x.com/intent/post?text=${encodeURIComponent(post)}&url=${encodeURIComponent(link)}`, icon: 'x' }, { label: 'Copy link', copy: link, icon: 'copy' }],
        [{ label: 'Token', data: `xr:${id}`, icon: 'refresh' }, { label: 'Rewards', data: 'rw', icon: 'gem' }]] });
  };

  /** The review: amounts, the expected result, Elpida's fee (outside tokens) and slippage. Confirm runs it. */
  /** Reads one balance per wallet for a card's token (sale) or coin (buy), each capped in time. */
  P.balanceReader = function (card, side) {
    if (card.chain === SOLANA) {
      const conn = this.solanaConnection();
      const m = side === 'buy' ? new SolanaMover(conn) : new SolanaTokenMover(conn, { address: card.address, program: card.program, decimals: card.decimals, symbol: card.symbol });
      return w => capped(m.balance(w.address)).then(b => (b == null ? null : BigInt(b)));
    }
    const provider = this.providerFor(this.netByKey(card.chain));
    return w => capped(side === 'buy' ? provider.getBalance(w.address) : this.tools().tokenBalance(provider, card.address, w.address)).then(b => (b == null ? null : BigInt(b)));
  };
  /**
   * The wallet a card trade runs from (Malik, 22 Dec 2026: "the whole trade" from any wallet with the balance): the
   * default wallet when it holds enough, otherwise the first of the user's other wallets that does. A buy needs the
   * amount plus a little of the coin for network fees; a sale needs the tokens. With none, the default (the trade
   * then says what is missing).
   */
  P.tradeWallet = async function (userId, card, side, amount) {
    const kind = card.chain === SOLANA ? 'solana' : 'evm', def = this.wallets.defaultWallet(userId, kind);
    const all = [def, ...this.store.wallets(userId, kind).filter(w => w.id !== def.id)].slice(0, 20);
    if (all.length === 1) return def;
    const need = side === 'buy' ? amount + (card.chain === SOLANA ? SOL_FEE_RESERVE : EVM_FEE_RESERVE) : amount, read = this.balanceReader(card, side);
    const balances = await Promise.all(all.map(read));
    const i = balances.findIndex(b => b != null && b >= need);
    return i >= 0 ? all[i] : def;
  };
  /** For a share of a holding: the default wallet if it holds the token, otherwise the wallet that holds the most. */
  P.holdingWallet = async function (userId, card) {
    // The active profile's wallets (profiles.mjs), its first wallet first.
    const kind = card.chain === SOLANA ? 'solana' : 'evm', all = this.profileWallets(userId, kind).slice(0, 20), def = all[0], read = this.balanceReader(card, 'sell');
    const held = await Promise.all(all.map(read));
    if (held[0]) return { w: def, held: held[0] };
    let best = { w: def, held: 0n };
    held.forEach((h, i) => { if (h != null && h > best.held) best = { w: all[i], held: h }; });
    return best;
  };
  /** What a trade of `amount` returns now, before slippage: { out, fee } (fee: Elpida's, or null). */
  P.cardQuote = async function (card, side, amount, slippageBps) {
    const t = this.anyTools(), fee = this.tradeFee(card);
    let out;
    if (card.chain === SOLANA) {
      const swapIn = side === 'buy' && fee ? amount - amount * BigInt(fee.bps) / 10000n : amount;
      const o = await t.solOrder({ apiKey: this.jupiterKey, inputMint: side === 'buy' ? SOL_MINT : card.address, outputMint: side === 'buy' ? card.address : SOL_MINT, amount: swapIn, slippageBps, fetchImpl: this.fetchImpl });
      out = o.out; if (side === 'sell' && fee) out -= o.out * BigInt(fee.bps) / 10000n;
    } else {
      const net = this.netByKey(card.chain), q = await t.evmQuote({ net, token: card.address, side, amountIn: amount, fee, fetchImpl: this.fetchImpl });
      out = q.out;
    }
    return { out, fee };
  };
  P.cardReview = async function (userId, io, id, side, amount, { wallet = null, quoted = null, funded = false } = {}) {
    const card = this.cardOf(userId, id), nat = this.nativeOf(card.chain), slippageBps = this.slippageOf(userId);
    const kind = card.chain === SOLANA ? 'solana' : 'evm';
    if (amount <= 0n) throw new Error('Enter an amount above zero.');
    // Wallets picked on the card's wallet screen (Malik, 26 Dec 2026): several run one buy each; one picked wallet trades
    // alone. Elpida's own EVM tokens keep their launchpad review, from the first picked wallet.
    const picked = wallet ? null : this.pickedWallets(userId, kind);
    if (picked && picked.length > 1 && side === 'buy' && !(card.elpida && card.chain !== SOLANA)) return this.multiReview(userId, io, id, 'buy', { amount });
    // A buy the wallet cannot pay is said here, not after Confirm.
    const w = wallet ?? (picked?.chosen ? picked[0] : amount > 0n ? await this.tradeWallet(userId, card, side, amount) : this.wallets.defaultWallet(userId, kind));
    if (side === 'buy' && !funded) {
      const has = await this.balanceReader(card, 'buy')(w);
      if (has != null && has < amount) throw new Error(`${esc(w.label)} holds ${fmt(has, nat.decimals)} ${nat.symbol}, less than ${fmt(amount, nat.decimals)} ${nat.symbol}. Choose a smaller amount, or tap X ${nat.symbol} and send a percent like 25%.`);
    }
    // Elpida's own EVM tokens: the launchpad's own review and fees.
    if (card.elpida && card.chain !== SOLANA) {
      if (!card.elpida.native) throw new Error(`${esc(card.symbol)} trades against a token, not ${nat.symbol}. Trade it on elpida.fun.`);
      const token = await this.tools().findToken(this.netByKey(card.chain), this.providerFor(this.netByKey(card.chain)), card.address);
      const s = this.session(userId); s.flow = side; s.step = 'review'; s.draft = { chain: card.chain, token, wallet: w.id, amount: amount.toString() };
      return this.tokenStep(userId, io);
    }
    const { out, fee } = quoted ?? await this.cardQuote(card, side, amount, slippageBps);
    const outSym = side === 'buy' ? esc(card.symbol) : nat.symbol, outDec = side === 'buy' ? card.decimals : nat.decimals;
    const lines = [`{e:${side}} **Review your ${side}**`, '',
      side === 'buy' ? `Spend ${fmt(amount, nat.decimals)} ${nat.symbol} on $${esc(card.symbol)} on ${this.chainName(card.chain)}` : `Sell ${fmt(amount, card.decimals, 2)} $${esc(card.symbol)} on ${this.chainName(card.chain)}`,
      `You get about ${fmt(out, outDec, side === 'buy' ? 2 : 6)} ${outSym}`, `Wallet: ${esc(w.label)} \`${w.address}\``];
    return this.ask(io, userId, { action: 'xtrade', payload: { card: { ...card, dex: null }, side, amount: amount.toString(), wallet: w.id, slippageBps, fee }, text: lines.join('\n') });
  };

  P.runCardTrade = async function (userId, io, p) {
    const { card, side } = p, amount = BigInt(p.amount), nat = this.nativeOf(card.chain), t = this.anyTools(), w = this.store.wallet(userId, p.wallet);
    if (!w) throw new Error('That wallet is no longer available.');
    // The fee must still be the one shown: a server that lost its treasury refuses rather than trade without it.
    const fee = this.tradeFee(card);
    if (fee.receiver !== p.fee?.receiver || fee.bps !== p.fee?.bps) throw new Error('The fee changed since your review. Nothing was sent; start again.');
    await io.send({ text: `{e:pending} ${side === 'buy' ? 'Buying' : 'Selling'}…` });
    let hash, got;
    if (card.chain === SOLANA) {
      const keypair = this.wallets.solanaKeypair(userId, w.id), swapIn = side === 'buy' && fee ? amount - amount * BigInt(fee.bps) / 10000n : amount;
      const order = await t.solOrder({ apiKey: this.jupiterKey, inputMint: side === 'buy' ? SOL_MINT : card.address, outputMint: side === 'buy' ? card.address : SOL_MINT, amount: swapIn, slippageBps: p.slippageBps, taker: w.address, fetchImpl: this.fetchImpl });
      const r = await t.solExecute({ apiKey: this.jupiterKey, keypair, order, fetchImpl: this.fetchImpl });
      hash = r.signature; got = r.out;
      if (fee) {
        const owed = side === 'buy' ? amount - swapIn : r.out * BigInt(fee.bps) / 10000n;
        if (owed > 0n) {
          try { await this.payTradeFee({ userId, chain: SOLANA, owed, fee, tx: hash, send: async parts => { for (const x of parts) await t.solTransfer({ connection: this.solanaConnection(), keypair, to: x.to, lamports: x.value }); }, many: t.solPay ? parts => t.solPay({ connection: this.solanaConnection(), keypair, parts }) : null }); if (side === 'sell') got -= owed; }
          catch (e) { this.log({ event: 'bot_trade_fee_failed', chain: SOLANA, code: String(e.code ?? e.name ?? 'Error').slice(0, 40) }); this.store.audit(userId, 'trade_fee_unpaid', { chain: SOLANA, token: card.address, owed: owed.toString(), tx: hash }); }
        }
      }
    } else {
      const net = this.netByKey(card.chain), signer = this.wallets.evmSigner(userId, w.id, this.providerFor(net));
      // The reward share of the fee goes to the rewards wallet inside the same swap (Kyber splits it).
      const split = fee && this.kyberRewardFee ? this.kyberRewardFee(userId, fee) : { fee, rewardBps: 0 };
      const r = await t.evmTrade({ net, signer, token: card.address, side, amountIn: amount, slippageBps: p.slippageBps, fee: split.fee, fetchImpl: this.fetchImpl, progress: text => { io.send({ text }).catch(() => {}); } });
      hash = r.hash; got = r.out;
      if (split.rewardBps > 0) this.creditRewards(userId, { chain: card.chain, amount: side === 'buy' ? amount * BigInt(split.rewardBps) / 10000n : got * BigInt(split.rewardBps) / BigInt(10000 - fee.bps), plan: split.plan, tx: hash });
    }
    this.store.recordTrade({ userId, network: card.chain, token: card.address, wallet: w.address, side, native: side === 'buy' ? amount : got, tokens: side === 'buy' ? got : amount, tx: hash, usd: await this.tradeUsd(card.chain, side === 'buy' ? amount : got).catch(() => null) });
    this.store.audit(userId, `outside_${side}`, { network: card.chain, token: card.address, wallet: w.address, amount: p.amount, fee: fee ? fee.bps : 0, tx: hash });
    const text = side === 'buy' ? `{e:check} Bought about ${fmt(got, card.decimals, 2)} $${esc(card.symbol)} for ${fmt(amount, nat.decimals)} ${nat.symbol} on ${this.chainName(card.chain)}.`
      : `{e:check} Sold ${fmt(amount, card.decimals, 2)} $${esc(card.symbol)} for about ${fmt(got, nat.decimals, 6)} ${nat.symbol} on ${this.chainName(card.chain)}.`;
    const id = this.keepCard(userId, card);
    return io.send({ text: `${text}\n${this.txLink(card.chain, hash)}`, buttons: [[{ label: 'Token', data: `xr:${id}`, icon: 'refresh' }, { label: 'Positions', data: 'go:positions', icon: 'positions' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
  };

  /** Card buttons: xc (network), xb (buy amount), xx (type an amount), xs (sell share), xr (refresh). */
  P.cardButton = async function (key, arg, event, io) {
    const { userId } = event, [id, value] = arg.split(':');
    if (key === 'xc') { const c = this.cardOf(userId, id); if (!c.pending) return undefined; return this.openCard(userId, io, { chain: value, address: c.address }); }
    if (key === 'xr') {
      // A refresh reads the market again, so an old card shows today's price, market cap and liquidity. It reads the
      // market and the balances at the same time, and waits at most REFRESH_WAIT_MS for the market (Malik, 22 Dec 2026:
      // "refresh is quite slow/jerky"): a slower answer is kept for the next refresh.
      const card = this.cardOf(userId, id);
      return this.showCard(userId, io, id, { replace: value === 'r', stamp: value === 'r', fresh: card.pending ? null : this.marketOf(card) });
    }
    if (key === 'xi') return this.showTokenInfo(userId, io, id, { replace: value === 'r' });
    if (key === 'xsh') return this.showShare(userId, io, id);
    // Buy and sell buttons. Cards sent before 29 Dec 2026 carry a bare number: an amount on a buy, a percent on a sale.
    if (key === 'xb' || key === 'xs') { const v = readAmountData(value, key === 'xb' ? 'amount' : 'pct'); return v ? this.cardTrade(userId, io, id, key === 'xb' ? 'buy' : 'sell', v) : undefined; }
    if (key === 'xx') return this.askCardAmount(userId, io, id, value === 'buy' ? 'buy' : 'sell');
    return undefined;
  };
  /** Custom on a card: asks for the amount. */
  P.askCardAmount = function (userId, io, id, side) {
    const card = this.cardOf(userId, id), s = this.session(userId), sym = this.nativeOf(card.chain).symbol, tok = esc(card.symbol), eg = this.presetsOf(userId, side, sym).find(v => !v.endsWith('%')) ?? '0.5';
    s.flow = 'card'; s.step = 'amount'; s.draft = { card: id, side };
    return io.send({ text: side === 'buy' ? `{e:buy} How much do you want to spend on **$${tok}**? Send an amount in ${sym}, like **${eg}**, or a percent of your ${sym}, like **25%**.`
      : `{e:sell} How much **$${tok}** do you want to sell? Send a percent, like **25%**, or what it should bring in ${sym}, like **${eg} ${sym}**.`, input: { label: `${sym} amount or percent`, max: 40 } });
  };
  /** A card trade by button or typed amount: { pct }, { amount } in the network's coin, or { tokens } on a sale. */
  P.cardTrade = async function (userId, io, id, side, v) {
    const card = this.cardOf(userId, id), nat = this.nativeOf(card.chain);
    if (side === 'buy') return v.pct ? this.buyShare(userId, io, id, v.pct) : this.cardReview(userId, io, id, 'buy', toUnits(v.amount, nat.decimals, nat.symbol));
    if (v.pct) return this.sellShare(userId, io, id, v.pct);
    if (v.tokens) return this.sellTokens(userId, io, id, toUnits(v.tokens, card.decimals, `$${esc(card.symbol)}`));
    return this.sellWorth(userId, io, id, toUnits(v.amount, nat.decimals, nat.symbol));
  };
  /** A share of a wallet's coin, always leaving the network fee behind. */
  P.spendable = function (chain, balance, pct) {
    const keep = chain === SOLANA ? SOL_FEE_RESERVE : EVM_FEE_RESERVE, most = balance > keep ? balance - keep : 0n, v = shareOf(balance, pct);
    return v < most ? v : most;
  };
  /** Buys with a share of the coin: in each picked wallet, or in the default wallet (the best funded one when it is empty). */
  P.buyShare = async function (userId, io, id, pct) {
    const card = this.cardOf(userId, id), kind = card.chain === SOLANA ? 'solana' : 'evm', nat = this.nativeOf(card.chain), picked = this.pickedWallets(userId, kind), read = this.balanceReader(card, 'buy');
    if (picked.length > 1 && !(card.elpida && card.chain !== SOLANA)) return this.multiReview(userId, io, id, 'buy', { pct });
    const all = picked.chosen ? [picked[0]] : this.profileWallets(userId, kind).slice(0, 20), have = await Promise.all(all.map(read));
    if (have[0] == null) throw new Error('Your balance could not be read right now. Try again shortly.');
    const can = have.map(b => (b == null ? 0n : this.spendable(card.chain, b, pct)));
    const i = can[0] > 0n ? 0 : can.reduce((best, x, j) => (x > can[best] ? j : best), 0);
    if (can[i] <= 0n) throw new Error(`${esc(all[0].label)} holds ${fmt(have[0], nat.decimals)} ${nat.symbol}, too little for a buy and its network fee.`);
    return this.cardReview(userId, io, id, 'buy', can[i], { wallet: all[i] });
  };
  /**
   * Sells a share: from each picked wallet that holds the token when several are picked, from the one picked wallet,
   * or else from the default wallet when it holds the token and the wallet that holds the most otherwise.
   */
  P.sellShare = async function (userId, io, id, pct) {
    const card = this.cardOf(userId, id), picked = this.pickedWallets(userId, card.chain === SOLANA ? 'solana' : 'evm');
    if (picked.length > 1 && !(card.elpida && card.chain !== SOLANA)) return this.multiReview(userId, io, id, 'sell', { pct });
    const { w, held } = await this.sellingWallet(userId, card);
    return this.cardReview(userId, io, id, 'sell', shareOf(held, pct), { wallet: w });
  };
  /** The wallet a sale runs from and what it holds: the one picked wallet, or as holdingWallet finds it. */
  P.sellingWallet = async function (userId, card) {
    const picked = this.pickedWallets(userId, card.chain === SOLANA ? 'solana' : 'evm'), tok = esc(card.symbol);
    const { w, held } = picked.chosen ? { w: picked[0], held: await this.balanceReader(card, 'sell')(picked[0]) } : await this.holdingWallet(userId, card);
    if (held == null && picked.chosen) throw new Error('Your balance could not be read right now. Try again shortly.');
    if (!held) throw new Error(picked.chosen ? `${esc(w.label)} holds no $${tok}.` : `None of your wallets holds $${tok}.`);
    return { w, held };
  };
  /** Sells a typed count of the token itself. */
  P.sellTokens = async function (userId, io, id, units) {
    const card = this.cardOf(userId, id), { w, held } = await this.sellingWallet(userId, card);
    if (units > held) throw new Error(`${esc(w.label)} holds ${fmt(held, card.decimals, 2)} $${esc(card.symbol)}, less than that.`);
    return this.cardReview(userId, io, id, 'sell', units, { wallet: w });
  };
  /** About how many token units bring `target` of the coin (a dollar amount when `usdDecimals` is given), or null without prices. */
  P.unitsGuess = function (card, target, { usdDecimals = null } = {}) {
    const nat = this.nativeOf(card.chain), price = card.dex?.priceUsd, coin = card.coinUsd ?? this.nativePrices?.get(nat.symbol)?.usd;
    const worth = usdDecimals != null ? Number(target) / 10 ** usdDecimals : coin > 0 ? Number(target) / 10 ** nat.decimals * coin : 0, n = price > 0 ? worth * 1.015 / price * 10 ** card.decimals : 0;
    return Number.isFinite(n) && n >= 1 ? BigInt(Math.floor(n)) : null;
  };
  /**
   * Sells as much of the token as brings about `target` of the network's coin after Elpida's fee. The picked wallets sell
   * in proportion to what they hold. A holding worth less is not sold in its place: the user is told, and can sell it all.
   */
  P.sellWorth = async function (userId, io, id, target) {
    const card = this.cardOf(userId, id), nat = this.nativeOf(card.chain), curve = card.elpida && card.chain !== SOLANA, slippageBps = this.slippageOf(userId);
    if (target <= 0n) throw new Error('Enter an amount above zero.');
    if (curve && !card.elpida.native) throw new Error(`${esc(card.symbol)} trades against a token, not ${nat.symbol}. Trade it on elpida.fun.`);
    const picked = this.pickedWallets(userId, card.chain === SOLANA ? 'solana' : 'evm'), many = picked.length > 1 && !curve;
    let w = null, held;
    if (many) { const have = await Promise.all(picked.map(this.balanceReader(card, 'sell'))); held = have.reduce((a, b) => a + (b ?? 0n), 0n); if (!held) throw new Error(`None of the selected wallets holds $${esc(card.symbol)}.`); }
    else ({ w, held } = await this.sellingWallet(userId, card));
    const quote = curve ? await this.curveSaleQuote(card) : units => this.cardQuote(card, 'sell', units, slippageBps);
    const r = await unitsWorth({ target, held, guess: this.unitsGuess(card, target), quote });
    if (r.short) return this.worthLess(io, card, `${fmt(r.short.out, nat.decimals, 4)} ${nat.symbol}`, `${fmt(target, nat.decimals)} ${nat.symbol}`, `xs:${id}:p100`);
    if (many) return this.multiReview(userId, io, id, 'sell', { units: r.units });
    return this.cardReview(userId, io, id, 'sell', r.units, { wallet: w, quoted: r.quote });
  };
  /** What selling units of an Elpida token on its curve returns after the bot's fee. */
  P.curveSaleQuote = async function (card) {
    const net = this.netByKey(card.chain), provider = this.providerFor(net), t = this.tools(), token = await t.findToken(net, provider, card.address), fee = this.tradeFee(card);
    return async units => { const q = await t.quoteTrade({ provider, token, side: 'sell', amountIn: units }), out = BigInt(q.out); return { out: out - out * BigInt(fee.bps) / 10000n, fee }; };
  };
  P.worthLess = function (io, card, worth, asked, all) {
    return io.send({ text: `{e:warning} Your $${esc(card.symbol)} would sell for about **${worth}** now, less than ${asked}. Nothing was sold. Do you want to sell all of it?`,
      buttons: [[{ label: 'Sell 100%', data: all, style: 'danger' }, { label: 'Cancel', data: 'cancel', icon: 'cancel' }]] });
  };
  /** A sale's number that could be a share or an amount: the user says which. */
  P.askShareOrAmount = function (io, n, amount, pctData, amountData) {
    return io.send({ text: `Do you mean ${n}% of what you hold, or ${amount} worth?`, buttons: [[{ label: `Sell ${n}%`, data: pctData, style: 'danger' }, { label: `Sell ${amount}`, data: amountData, style: 'danger' }], [{ label: 'Cancel', data: 'cancel', icon: 'cancel' }]] });
  };
  P.cardInput = async function (userId, io, text) {
    const s = this.session(userId), { card: id, side } = s.draft, card = this.cardOf(userId, id), sym = this.nativeOf(card.chain).symbol;
    const v = readAmount(text, { coin: sym, side, token: card.symbol });
    if (v.ask) return this.askShareOrAmount(io, v.ask, `${v.ask} ${sym}`, `xs:${id}:p${v.ask}`, `xs:${id}:a${v.ask}`);
    // The question stays open when the amount cannot be used, so another can be sent.
    const out = await this.cardTrade(userId, io, id, side, v);
    if (s.flow === 'card') { s.flow = null; s.step = null; }
    return out;
  };
}
export { formatUnits };
