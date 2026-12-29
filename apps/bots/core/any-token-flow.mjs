// The token card and its trades (any-token.mjs has the data and the trading). Installed onto BotEngine.
// Paste an address → which network → the card → Buy/Sell buttons → review (with the fee) → Confirm → trade.
import { formatUnits } from 'ethers';
import { addressKind, defaultAnyTools, OUTSIDE_FEE_BPS, ELPIDA_BOT_FEE_BPS, SOL_MINT, DEX_CHAINS } from './any-token.mjs';
import { chainIcon } from './icons.mjs';
import { fmt, parseNative } from './evm-launch.mjs';
import { SolanaMover } from './transfers.mjs';
import { SolanaTokenMover, solanaTokenInfo } from './token-movers.mjs';
import { shareOf, parsePercent } from './tokens.mjs';
import { positionLines, detailLines, DETAILS_WAIT_MS } from './position.mjs';
import { usdcMover, USDC_DECIMALS } from './cash.mjs';
import { carryUnit } from './numbers.mjs';

const esc = s => String(s ?? '').replace(/[*`{}]/g, '');
/** A balance read that gives up (null, shown as ?) after BALANCE_WAIT_MS, so one slow node cannot hold a card. */
const capped = p => Promise.race([Promise.resolve(p).catch(() => null), new Promise(r => { const t = setTimeout(() => r(null), BALANCE_WAIT_MS); t.unref?.(); })]);
const usd = n => n == null ? '--' : carryUnit(n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(1)}K` : n >= 1 ? `$${n.toFixed(2)}` : n > 0 ? `$${n.toPrecision(3)}` : '$0');
/** Quick-buy amounts in each native coin (Cove shows dollar amounts; these are the coin the wallet pays in). */
const BUY_AMOUNTS = { SOL: ['0.1', '0.5', '1', '2'], ETH: ['0.01', '0.05', '0.1', '0.5'], BNB: ['0.05', '0.1', '0.5', '1'] };
export const LOW_LIQUIDITY_USD = 10_000, VERY_LOW_LIQUIDITY_USD = 1_000, MAX_CARDS = 10;
/** Coin kept back for network fees when choosing a wallet for a buy. */
export const EVM_FEE_RESERVE = 3n * 10n ** 14n, SOL_FEE_RESERVE = 5_000_000n;
export const REFRESH_WAIT_MS = 2_500, MARKET_CACHE_MS = 10_000, BALANCE_WAIT_MS = 4_000;
/** A token count, short: 300K, 1.25M, 4.2B; small counts keep their digits. */
export const compactCount = n => carryUnit(n >= 1e12 ? `${+(n / 1e12).toFixed(2)}T` : n >= 1e9 ? `${+(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${+(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${+(n / 1e3).toFixed(n >= 1e5 ? 0 : 1)}K` : n >= 1 ? `${+n.toFixed(2)}` : `${+n.toPrecision(3)}`);
const SOLANA = 'solana';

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
   * cash (USDC on Solana in the default wallet, which the blue buttons spend). `coin` and `held` stay the default
   * wallet's, which the cash sale checks. Each read is capped in time; one that did not answer is null.
   */
  P.cardBalances = async function (userId, card) {
    const kind = card.chain === SOLANA ? 'solana' : 'evm', w = this.wallets.defaultWallet(userId, kind), nat = this.nativeOf(card.chain);
    // The active profile's wallets (profiles.mjs) for the line; the default wallet's coin and holding for the cash sale.
    const all = this.profileWallets(userId, kind).slice(0, 20), coinOf = this.balanceReader(card, 'buy'), heldOf = this.balanceReader(card, 'sell');
    const sol = this.cashOn?.() ? this.wallets.defaultWallet(userId, 'solana') : null, conn = sol ? this.solanaConnection?.() : null;
    const [coins, own, held, usdc] = await Promise.all([Promise.all(all.map(coinOf)), all.some(x => x.id === w.id) ? null : coinOf(w), heldOf(w), conn ? capped(usdcMover(conn).balance(sol.address)).then(b => (b == null ? null : BigInt(b))) : null]);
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
    const [balances, dex, , coinUsd] = await Promise.all([this.cardBalances(userId, card), waited, details, this.nativeUsd?.(card.chain).catch(() => null), this.translate?.([card.symbol, card.name])]);
    if (coinUsd > 0) { card = { ...card, coinUsd }; this.saveCardAs(userId, id, card); }
    const keep = row => { if (row) { card = { ...this.cardOf(userId, id), dex: row, symbol: row.symbol || card.symbol, name: row.name || card.name }; this.saveCardAs(userId, id, card); } };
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
    const details = detailLines(this.detailsNow(card));
    // The header as Malik showed it (28 Dec 2026): ticker, name, network and where it launched or trades now, then the address.
    const venue = this.venueLine?.(card);
    const text = [`**${esc(this.tickerText(card.symbol))}**${card.name ? ` · ${esc(this.nameText(card.name))}` : ''} · ${this.headerIcons?.(card) ?? `{e:${chainIcon(card.chain)}}`} ${this.chainName(card.chain)}${venue ? ` · ${venue}` : ''}`, `\`${card.address}\``, '',
      ...(warn ? [warn, ''] : []),
      `{e:mcap} MC: ${usd(d?.mcap)} · {e:liquidity} Liq: ${usd(liq)}${d?.priceUsd ? ` · Price: ${usd(d.priceUsd)}` : ''}`,
      ...this.quoteLine(card, nat),
      ...details, '',
      ...(position?.unknown ? ['{e:warning} Your position could not be read right now. Tap Refresh.', ''] : position ? [...positionLines(position, { symbol: card.symbol, native: nat.symbol }), ''] : []),
      // One line for the balances, no wallet name (Malik, 26 Dec 2026: "the main EVM/ SOLANA TEXT should be removed").
      [count > 1 && `{e:wallets}(${count})`, `{e:${chainIcon(card.chain)}} ${coinAll == null ? '?' : fmt(coinAll, nat.decimals, 4)}`, usdc != null && `{e:usdc} ${fmt(usdc, USDC_DECIMALS, 2)}`].filter(Boolean).join(' · '), '',
      // Fees, slippage and what the blue (cash) buttons do are in /help and the docs (Malik, 22 Dec 2026: "don't put too
      // much info"); the card keeps the token, its numbers, the wallet and when it was read.
      ...(card.elpida ? ['{e:verified} Launched on Elpida'] : []),
      // When it was read, only on the edit a Refresh makes; the card's own updates every 15 seconds leave it out (Malik,
      // 26 Dec 2026: "the updated text should only show after a refresh and disappear after").
      ...(stamp ? [`{e:clock} updated ${new Date(this.now()).toISOString().slice(11, 19)} UTC`] : [])].join('\n').replace(/\n+$/, '');
    const amounts = BUY_AMOUNTS[nat.symbol] ?? ['1', '5', '10', '50'];
    const buttons = [amounts.slice(0, 3).map(a => ({ label: `${a} ${nat.symbol}`, data: `xb:${id}:${a}`, style: 'success' })), [{ label: `${amounts[3]} ${nat.symbol}`, data: `xb:${id}:${amounts[3]}`, style: 'success' }, { label: `X ${nat.symbol}`, data: `xx:${id}:buy`, style: 'success' }],
      // The four sells on one row (Malik, 22 Dec 2026), red like the sales below: "Sell" on the first only, to fit a phone.
      [...this.sellPresetsOf(userId).map((p, i) => ({ label: i ? `${p}%` : `Sell ${p}%`, data: `xs:${id}:${p}`, style: 'danger' })), { label: 'X%', data: `xx:${id}:pct`, style: 'danger' }],
      ...this.cashCardRows(card, id),
      // The active profile and the wallets the card trades with (Malik, 26 Dec 2026; profiles.mjs).
      this.walletRow(userId, card, id),
      [{ label: 'TP / SL', data: `xo:${id}`, icon: 'chart' }, { label: 'Alert', data: `xa:${id}`, icon: 'bell' }, { label: 'PnL card', data: `xp:${id}`, icon: 'pnl' }, { label: 'Info', data: `xi:${id}`, icon: 'info' }],
      // Shares a link that opens this card for others, with the user's referral code in it (Malik, 26 Dec 2026).
      [{ label: `Share $${esc(card.symbol)}`.slice(0, 24), url: this.shareUrl(userId, card), icon: 'link' }],
      [{ label: 'Refresh', data: `xr:${id}:r`, icon: 'refresh' }, ...(d?.url ? [{ label: 'Chart', url: d.url, icon: 'chart' }] : []), { label: 'Home', data: 'menu', icon: 'home' }]];
    return { text, buttons, card: true };
  };

  /**
   * What one of the network's coins buys at the market price (Malik, 26 Dec 2026: "the token/trade card should show a
   * standard quote depending on the chain e.g. 1 $SOL -> 300k (ticker)"). Before fees and price impact; none without prices.
   */
  P.quoteLine = function (card, nat) {
    const coin = card.coinUsd ?? this.nativePrices?.get(nat.symbol)?.usd, price = card.dex?.priceUsd;
    if (!(coin > 0) || !(price > 0)) return [];
    const line = `{e:swap} 1 ${nat.symbol} ≈ **${compactCount(coin / price)}** $${esc(card.symbol)}`;
    // Price impact of that buy (Malik, 28 Dec 2026: "add price impact under quote"): a constant-product estimate from the
    // pool's liquidity, half of it on the coin's side. The review quotes the real route before anything is sent.
    const liq = card.dex?.liquidityUsd;
    if (!(liq > 0)) return [line];
    const impact = coin / (liq / 2 + coin) * 100;
    return [line, `{e:chart} Price impact: about **${impact < 0.01 ? '<0.01' : impact < 10 ? impact.toFixed(2) : impact.toFixed(1)}%** on 1 ${nat.symbol}`];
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
  P.cardReview = async function (userId, io, id, side, amount, { wallet = null } = {}) {
    const card = this.cardOf(userId, id), nat = this.nativeOf(card.chain), slippageBps = this.slippageOf(userId);
    const kind = card.chain === SOLANA ? 'solana' : 'evm';
    if (amount <= 0n) throw new Error('Enter an amount above zero.');
    // Wallets picked on the card's wallet screen (Malik, 26 Dec 2026): several run one buy each; one picked wallet trades
    // alone. Elpida's own EVM tokens keep their launchpad review, from the first picked wallet.
    const picked = wallet ? null : this.pickedWallets(userId, kind);
    if (picked && picked.length > 1 && side === 'buy' && !(card.elpida && card.chain !== SOLANA)) return this.multiReview(userId, io, id, 'buy', { amount });
    const w = wallet ?? (picked?.chosen ? picked[0] : amount > 0n ? await this.tradeWallet(userId, card, side, amount) : this.wallets.defaultWallet(userId, kind));
    // Elpida's own EVM tokens: the launchpad's own review and fees.
    if (card.elpida && card.chain !== SOLANA) {
      if (!card.elpida.native) throw new Error(`${esc(card.symbol)} trades against a token, not ${nat.symbol}. Trade it on elpida.fun.`);
      const token = await this.tools().findToken(this.netByKey(card.chain), this.providerFor(this.netByKey(card.chain)), card.address);
      const s = this.session(userId); s.flow = side; s.step = 'review'; s.draft = { chain: card.chain, token, wallet: w.id, amount: amount.toString() };
      return this.tokenStep(userId, io);
    }
    const { out, fee } = await this.cardQuote(card, side, amount, slippageBps);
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
    if (key === 'xb') return this.cardReview(userId, io, id, 'buy', parseNative(value, this.nativeOf(this.cardOf(userId, id).chain).decimals));
    if (key === 'xs') {
      const card = this.cardOf(userId, id), pct = Number(value);
      if (!this.sellPresetsOf(userId).includes(pct)) return undefined;
      return this.sellShare(userId, io, id, pct);
    }
    if (key === 'xx') {
      const card = this.cardOf(userId, id), s = this.session(userId);
      if (value === 'pct') { s.flow = 'card'; s.step = 'amount'; s.draft = { card: id, side: 'sell', pct: true }; return io.send({ text: `What percent of your $${esc(card.symbol)} do you want to sell? Send a number from 1 to 100. Change your sell buttons in /settings.`, input: { label: 'Percent to sell', max: 6 } }); }
      s.flow = 'card'; s.step = 'amount'; s.draft = { card: id, side: value === 'sell' ? 'sell' : 'buy' };
      const nat = this.nativeOf(card.chain);
      return io.send({ text: s.draft.side === 'buy' ? `How much ${nat.symbol} do you want to spend on $${esc(card.symbol)}?` : `How much $${esc(card.symbol)} do you want to sell?`, input: { label: s.draft.side === 'buy' ? `${nat.symbol} to spend` : `${card.symbol} to sell`, max: 30 } });
    }
    return undefined;
  };
  /**
   * Sells a share: from each picked wallet that holds the token when several are picked, from the one picked wallet,
   * or else from the default wallet when it holds the token and the wallet that holds the most otherwise.
   */
  P.sellShare = async function (userId, io, id, pct) {
    const card = this.cardOf(userId, id), picked = this.pickedWallets(userId, card.chain === SOLANA ? 'solana' : 'evm');
    if (picked.length > 1 && !(card.elpida && card.chain !== SOLANA)) return this.multiReview(userId, io, id, 'sell', { pct });
    let w, held;
    if (picked.chosen) { w = picked[0]; held = await this.balanceReader(card, 'sell')(w); }
    else ({ w, held } = await this.holdingWallet(userId, card));
    if (!held) throw new Error(picked.chosen ? `${esc(w.label)} holds no $${esc(card.symbol)}.` : `None of your wallets holds $${esc(card.symbol)}.`);
    return this.cardReview(userId, io, id, 'sell', shareOf(held, pct), { wallet: w });
  };
  P.cardInput = async function (userId, io, text) {
    const s = this.session(userId), d = s.draft, card = this.cardOf(userId, d.card);
    if (d.pct) {
      const pct = parsePercent(text);
      s.flow = null; s.step = null;
      return this.sellShare(userId, io, d.card, pct);
    }
    const amount = parseNative(text, d.side === 'buy' ? this.nativeOf(card.chain).decimals : card.decimals);
    s.flow = null; s.step = null;
    return this.cardReview(userId, io, d.card, d.side, amount);
  };
}
export { formatUnits };
