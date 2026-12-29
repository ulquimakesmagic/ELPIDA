// The cash screens and trades (cash.mjs has the checks). Installed onto BotEngine.
// /cash → balance, where to send USDC, SOL for fees, USDC on other networks to move in.
// Token card → $50/$100/$500/$X buys from cash and sells into cash → review → Confirm → trade.
import { getAddress } from 'ethers';
import { RelayClient, RelayError, RELAY_SOLANA_ID, RELAY_NATIVE, RELAY_REFUSE_BPS, RELAY_WARN_BPS, checkRelayQuote, keptBps, waitForRelay, sendRelayTransactions, relayEta } from './relay.mjs';
import { USDC_MINT, USDC_DECIMALS, SOL_LOW, SOL_SUGGESTED, MOVE_EXCLUDED, TOPUP_MIN_USD, usdcMover, dollars, checkSolanaRelayQuote, sendSolanaItems, sendCashFee, sendCashFees } from './cash.mjs';
import { OUTSIDE_FEE_BPS, SOL_MINT, ELPIDA_BOT_FEE_BPS } from './any-token.mjs';
import { GAS_RESERVE as SOL_LAUNCH_RESERVE } from './solana-flow.mjs';
import { SolanaMover } from './transfers.mjs';
import { chainIcon } from './icons.mjs';
import { fmt } from './evm-launch.mjs';
import { shareOf } from './tokens.mjs';
import { readAmount, readAmountData, toUnits, unitsWorth } from './amounts.mjs';

const SOLANA = 'solana';
const esc = s => String(s ?? '').replace(/[*`{}]/g, '');
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms).unref?.())]);
/** The smallest USDC balance on another network worth offering to move (Relay's own fee eats smaller ones). */
export const MOVE_MIN_UNITS = 2_000_000n;
/** Extra native coin asked for when cash funds a launch, over what the launch review says it needs (prices move). */
export const FUEL_MARGIN_BPS = 500n;
/** Dollars Relay carries that cash takes in: USDC, and USDG on Robinhood Chain (the only dollar Relay lists there). */
export const MOVABLE_DOLLARS = new Set(['USDC', 'USDG']);
/** Share of the delivered coin a cash buy of an Elpida EVM token spends; the rest stays for the trade's gas. */
export const FUEL_SPEND_BPS = 9700n;
const big = v => { try { return v == null ? null : BigInt(v); } catch { return null; } };
/** How long a network that failed the admin's Relay check stays without cash buttons (28 Dec 2026). */
export const CHECK_HOLD_MS = 6 * 60 * 60_000;
/** The coin left in the EVM wallet after an Elpida token's sale to cash, for the Relay transaction's gas. */
export const CURVE_CASH_GAS_RESERVE = 3n * 10n ** 14n;
/** Cash spent on each network in the admin's Relay check. */
export const CHECK_USD = 5;

export const defaultCashTools = {
  client: engine => (engine.relayClient ??= new RelayClient({ fetchImpl: engine.fetchImpl, apiKey: engine.relayKey, backupKey: engine.relayBackupKey,
    onFailover: status => engine.relayKeyFailed(status) })),
  sendSolana: sendSolanaItems,
  sendEvm: sendRelayTransactions,
  wait: waitForRelay,
  fee: sendCashFee,
  feeSplit: sendCashFees,
};

export function installCash(Engine) {
  const P = Engine.prototype;
  P.cashOn = function () { return !!this.solanaConnection(); };
  /**
   * Relay's networks as last read, refreshed in the background every ten minutes; null until the first answer (28 Dec
   * 2026: "test a Relay quote per chain, skip chains that fail"). Only on a server with a Relay key or test tools.
   */
  P.relayKnown = function () {
    const seen = this.relayChainsSeen;
    if ((this.relayKey || this.cashTools) && (!seen || this.now() - seen.at > 10 * 60_000) && !this.relayChainsAsking) {
      this.relayChainsAsking = Promise.resolve().then(() => this.relay().chains()).then(map => { this.relayChainsSeen = { at: this.now(), map }; }, () => {}).finally(() => { this.relayChainsAsking = null; });
    }
    return seen?.map ?? null;
  };
  /**
   * Whether cash reaches `chain`: Solana always; another network unless Relay does not list it, lists it as off, or the
   * admin's Relay check failed there in the last CHECK_HOLD_MS. Unknown yet counts as yes (the trade checks again).
   */
  P.cashReaches = function (chain) {
    if (chain === SOLANA) return true;
    const net = this.netByKey(chain), mark = this.cashChecks?.get(chain);
    if (!net?.chainId) return false;
    if (mark && !mark.ok && this.now() - mark.at < CHECK_HOLD_MS) return false;
    const map = this.relayKnown(); if (!map) return true;
    const c = map.get(Number(net.chainId));
    return !!c && !c.disabled;
  };
  /**
   * The admin's Relay check: on each EVM network, a quote for $CHECK_USD of cash into its coin, and for the same value of
   * its coin back into cash, with the admin's own wallets (nothing is sent). A network that fails loses its cash buttons
   * for CHECK_HOLD_MS. [{ key, name, buy: { ok, why }, sell: { ok, why } }].
   */
  P.cashCheck = async function (userId) {
    const sol = this.wallets.defaultWallet(userId, 'solana'), evm = this.wallets.defaultWallet(userId, 'evm'), relay = this.relay();
    let chains; try { chains = await relay.chains(); } catch (e) { return this.networks.filter(n => n.kind !== 'solana' && n.chainId).map(n => ({ key: n.key, name: n.name, buy: { ok: false, why: e.message }, sell: { ok: false, why: e.message } })); }
    this.relayChainsSeen = { at: this.now(), map: chains }; this.cashChecks ??= new Map();
    const solChain = chains.get(RELAY_SOLANA_ID), why = e => String(e?.message ?? e).replace(/^Relay: /, '').replace(/[*`{}]/g, '').slice(0, 90);
    return Promise.all(this.networks.filter(n => n.kind !== 'solana' && n.chainId).map(async net => {
      const other = chains.get(Number(net.chainId)), row = { key: net.key, name: net.name, buy: { ok: false, why: null }, sell: { ok: false, why: null } };
      if (!solChain || solChain.disabled) { row.buy.why = row.sell.why = 'Relay is not carrying Solana'; }
      else if (!other || other.disabled) { row.buy.why = row.sell.why = other ? 'Relay has this network switched off' : 'Relay does not list this network'; }
      else {
        const usdc = BigInt(CHECK_USD) * 1_000_000n;
        try {
          const raw = await relay.quote({ tradeType: 'EXACT_INPUT', amount: usdc.toString(), slippageTolerance: '100', user: sol.address, recipient: evm.address, refundTo: sol.address, originChainId: RELAY_SOLANA_ID, destinationChainId: Number(net.chainId), originCurrency: USDC_MINT, destinationCurrency: RELAY_NATIVE });
          checkSolanaRelayQuote(raw, { user: sol.address, amount: usdc, targets: solChain.targets }); row.buy.ok = true;
          const coin = big(raw?.details?.currencyOut?.amount);
          if (!coin) throw new RelayError('Relay gave no amount to check the way back');
          const back = await relay.quote({ tradeType: 'EXACT_INPUT', amount: coin.toString(), slippageTolerance: '100', user: evm.address, recipient: sol.address, refundTo: evm.address, originChainId: Number(net.chainId), destinationChainId: RELAY_SOLANA_ID, originCurrency: RELAY_NATIVE, destinationCurrency: USDC_MINT });
          checkRelayQuote(back, { originChainId: Number(net.chainId), user: evm.address, currency: RELAY_NATIVE, amount: coin, targets: other.targets }); row.sell.ok = true;
        } catch (e) { if (!row.buy.ok) row.buy.why = why(e); else row.sell.why = why(e); if (!row.sell.ok && !row.sell.why) row.sell.why = 'not checked: the buy failed'; }
      }
      this.cashChecks.set(net.key, { ok: row.buy.ok && row.sell.ok, at: this.now() });
      return row;
    }));
  };
  /** The main Relay key was refused: the client now uses the backup key. Logged, and every admin is told once. */
  P.relayKeyFailed = function (status) {
    this.log({ event: 'bot_relay_key_failover', status });
    const text = `{e:warning} Relay refused Elpida's main API key (HTTP ${status}). The bot switched to the backup key (RELAY_API_KEY_BACKUP). Check the main key in Relay's dashboard, then restart the bot to use it again.`;
    for (const id of this.admins ?? []) if (String(id).startsWith('tg:')) this.deliver?.(id, { text })?.catch?.(() => {});
  };
  P.cash = function () { return { ...defaultCashTools, ...(this.cashTools ?? {}) }; };
  P.relay = function () { return this.cash().client(this); };
  /** The default Solana wallet's cash (USDC) and SOL. Either is null when Solana did not answer. */
  P.cashBalances = async function (userId) {
    const conn = this.solanaConnection(), w = this.wallets.defaultWallet(userId, 'solana');
    if (!conn || !w) return { w, usdc: null, sol: null };
    const [usdc, sol] = await Promise.all([withTimeout(usdcMover(conn).balance(w.address), 6000).catch(() => null), withTimeout(new SolanaMover(conn).balance(w.address), 6000).catch(() => null)]);
    return { w, usdc, sol };
  };
  /** The home card's cash lines. */
  P.cashLines = async function (userId) {
    if (!this.cashOn()) return [];
    const { usdc, sol } = await this.cashBalances(userId);
    const lines = [`{e:usdc} **Cash:** ${usdc == null ? 'could not read right now' : `${dollars(usdc)} USDC`} · {e:fuel} ${sol == null ? '?' : fmt(sol, 9, 4)} SOL for fees`];
    if (sol != null && sol < SOL_LOW) lines.push(`{e:warning} Keep about ${fmt(SOL_SUGGESTED, 9)} SOL in your Solana wallet for network fees.`);
    return lines;
  };
  /** Each EVM network's dollar (USDC, or USDG on Robinhood Chain) in the default EVM wallet, which Relay can move into cash. */
  P.usdcElsewhere = async function (userId) {
    const evm = this.wallets.defaultWallet(userId, 'evm'), rows = [];
    await Promise.all(this.networks.filter(n => n.kind !== 'solana' && !MOVE_EXCLUDED.has(n.key) && MOVABLE_DOLLARS.has(n.payoutStable?.symbol) && /^0x[0-9a-fA-F]{40}$/.test(String(n.payoutStable.address))).map(async net => {
      try { const b = BigInt(await withTimeout(this.tools().tokenBalance(this.providerFor(net), net.payoutStable.address, evm.address), 6000)); if (b > 0n) rows.push({ net, units: b }); } catch { /* skipped */ }
    }));
    return rows.sort((a, b) => a.net.name.localeCompare(b.net.name));
  };
  P.showCash = async function (userId, io, { replace = false } = {}) {
    if (!this.cashOn()) throw new Error('Cash needs Solana, which is not connected on this server right now.');
    const { w, usdc, sol } = await this.cashBalances(userId), elsewhere = await this.usdcElsewhere(userId);
    const lines = ['{e:usdc} **Cash**', '', `${usdc == null ? 'Your balance could not be read right now.' : `**${dollars(usdc)}** USDC`} in your default Solana wallet. Buy any token on any network with it: paste a token's address and tap a dollar amount.`, '',
      `{e:fuel} SOL for network fees: ${sol == null ? '?' : fmt(sol, 9, 4)} SOL${sol != null && sol < SOL_LOW ? ` {e:warning} keep about ${fmt(SOL_SUGGESTED, 9)} SOL here` : ''}`, '',
      '{e:deposit} **Add cash:** send USDC on Solana to', `\`${w.address}\``];
    const buttons = [[{ label: 'Copy address', copy: w.address, icon: 'copy' }]];
    const movable = elsewhere.filter(r => r.units * 1_000_000n / 10n ** BigInt(r.net.payoutStable.decimals ?? 6) >= MOVE_MIN_UNITS);
    if (movable.length) {
      lines.push('', '{e:bridge} **Dollars on other networks** (move them into cash; Relay takes a small fee):');
      for (const r of movable) {
        lines.push(`{e:${chainIcon(r.net.key)}} ${r.net.name}: ${fmt(r.units, r.net.payoutStable.decimals ?? 6, 2)} ${r.net.payoutStable.symbol}`);
        buttons.push([{ label: `Move from ${r.net.name.replace(/ Chain$/, '')}`, data: `cm:${r.net.key}`, icon: 'bridge' }]);
      }
    }
    // Every network at once (Malik, 28 Dec 2026: rewards paid in EVM wallets, "add a button").
    if (movable.length > 1) buttons.push([{ label: 'Move all to cash', data: 'cma', icon: 'bridge', style: 'primary' }]);
    buttons.push([{ label: 'Refresh', data: 'cash:r', icon: 'refresh' }, { label: 'Home', data: 'menu', icon: 'home' }]);
    return this.show(io, { text: lines.join('\n'), buttons }, replace);
  };

  /**
   * The dollar a network's cards trade with when it is not cash on Solana: USDG on Robinhood Chain, held in the user's
   * default EVM wallet there (Ulquiorra, 29 Dec 2026: "robinhood tokens trade/token card should show the usdg icon instead
   * of usdc"). The buttons then spend USDG and sales come back as USDG, so the icon is what really moves. Null elsewhere.
   */
  P.cardDollar = function (chain) {
    const p = chain === SOLANA ? null : this.netByKey(chain)?.payoutStable;
    return p?.symbol === 'USDG' && Number(p.decimals ?? 6) === USDC_DECIMALS && /^0x[0-9a-fA-F]{40}$/.test(String(p.address)) ? { address: getAddress(p.address), symbol: 'USDG', decimals: USDC_DECIMALS } : null;
  };
  /** That dollar in the default EVM wallet, in base units. */
  P.localDollars = async function (userId, chain) {
    return BigInt(await this.tools().tokenBalance(this.providerFor(this.netByKey(chain)), this.cardDollar(chain).address, this.wallets.defaultWallet(userId, 'evm').address));
  };
  /**
   * Cash buttons for a token card, or none when cash cannot reach its network. Elpida's own EVM tokens trade on their
   * curve against the network's coin: a cash buy gets that coin first, and a sale to cash sells on the curve and then
   * sends the coin back into cash through Relay (28 Dec 2026).
   */
  // The sell row has the dollar's icon and no word: its red marks it as the sale (Ulquiorra, 29 Dec 2026).
  P.cashCardRows = function (card, id, userId) {
    if (!this.cashOn() || !this.cashReaches(card.chain)) return [];
    const icon = this.cardDollar(card.chain) ? 'usdg' : 'usdc';
    return [...this.presetRow(userId, 'buy', 'USD', { prefix: `cb:${id}`, custom: `cx:${id}`, style: 'primary', icon }),
      ...this.presetRow(userId, 'sell', 'USD', { prefix: `cs:${id}`, custom: `cs:${id}:x`, style: 'danger', icon })];
  };
  P.relayFeeFor = function (card) {
    if (card.elpida) return null;
    if (!this.relayFeeAddress) throw new Error('Trading this token with cash needs Elpida\'s Relay fee address set up on this server. Nothing was sent.');
    return { bps: OUTSIDE_FEE_BPS, recipient: this.relayFeeAddress };
  };
  /** Elpida's fee on Move rewards to cash, as a Relay app fee to the fee address. */
  P.moveFee = function () {
    if (!this.relayFeeAddress) throw new Error('Moving rewards into cash needs Elpida\'s Relay fee address set up on this server. Nothing was sent.');
    return { bps: ELPIDA_BOT_FEE_BPS, recipient: this.relayFeeAddress };
  };
  P.needSol = async function (userId) {
    const { sol } = await this.cashBalances(userId);
    if (sol == null) throw new Error('Solana did not answer. Try again shortly.');
    if (sol < SOL_LOW) throw new Error(`Keep about ${fmt(SOL_SUGGESTED, 9)} SOL in your Solana wallet for network fees (it has ${fmt(sol, 9, 4)}). Tap Cash for its address.`);
  };

  /**
   * Plans one cash trade and quotes it. kind: 'buy' (units of USDC), 'sell' (units of the token), 'move' (USDC units
   * on `chain`). Returns what the review shows and what the run needs. Called again at Confirm with fresh quotes.
   */
  P.cashPlan = async function (userId, { kind, card, units, chain, keep = false, address = null, need = null, moveFee = false, local = false }) {
    if (kind === 'fuel') return this.fuelPlan(userId, { chain, address, need, units, keep, local });
    const sol = this.wallets.defaultWallet(userId, 'solana'), evm = this.wallets.defaultWallet(userId, 'evm'), slippageBps = this.slippageOf(userId);
    const t = this.anyTools();
    if (kind !== 'move' && card.chain === SOLANA) {
      // Same chain: Jupiter, fee in USDC.
      const fee = this.tradeFee(card);
      if (kind === 'buy') {
        const feeUnits = fee ? units * BigInt(fee.bps) / 10000n : 0n, swapIn = units - feeUnits;
        const o = await t.solOrder({ apiKey: this.jupiterKey, inputMint: USDC_MINT, outputMint: card.address, amount: swapIn, slippageBps, fetchImpl: this.fetchImpl });
        return { route: 'jupiter', kind, card, units: units.toString(), swapIn: swapIn.toString(), feeUnits: feeUnits.toString(), fee, out: o.out.toString(), wallet: sol.id, slippageBps };
      }
      const o = await t.solOrder({ apiKey: this.jupiterKey, inputMint: card.address, outputMint: USDC_MINT, amount: units, slippageBps, fetchImpl: this.fetchImpl });
      const feeUnits = fee ? o.out * BigInt(fee.bps) / 10000n : 0n;
      return { route: 'jupiter', kind, card, units: units.toString(), swapIn: units.toString(), feeUnits: feeUnits.toString(), fee, out: (o.out - feeUnits).toString(), wallet: sol.id, slippageBps };
    }
    // Across chains: Relay.
    const relay = this.relay(), chains = await relay.chains(), solChain = chains.get(RELAY_SOLANA_ID);
    if (!solChain || solChain.disabled) throw new RelayError('Relay is not carrying Solana right now. Try again later.');
    const net = this.netByKey(kind === 'move' ? chain : card.chain), other = net && chains.get(Number(net.chainId));
    if (!net || !other || other.disabled) throw new RelayError(`Relay does not carry ${net?.name ?? 'that network'} right now.`);
    // The reward share of Elpida's fee is a second app fee, to the rewards wallet (22 Dec 2026).
    // A move carries no fee, except Move rewards to cash: Elpida's 1% (Malik, 28 Dec 2026: "take the 1%").
    const fee = kind === 'move' ? (moveFee ? this.moveFee() : null) : this.relayFeeFor(card), split = kind === 'move' ? null : fee && this.relayRewardFees ? this.relayRewardFees(userId, fee) : null;
    const appFees = split ? split.appFees : fee ? [{ recipient: fee.recipient, fee: String(fee.bps) }] : [];
    const common = { tradeType: 'EXACT_INPUT', amount: units.toString(), slippageTolerance: String(slippageBps), ...(appFees.length ? { appFees } : {}) };
    // USDG on Robinhood Chain: one Relay quote on that network alone, from and to the default EVM wallet.
    if (local) {
      const usdg = this.cardDollar(net.key); if (!usdg) throw new Error('Unknown dollar.');
      const token = getAddress(card.address), [from, to] = kind === 'buy' ? [usdg.address, token] : [token, usdg.address];
      const body = { ...common, user: evm.address, recipient: evm.address, refundTo: evm.address, originChainId: Number(net.chainId), destinationChainId: Number(net.chainId), originCurrency: from, destinationCurrency: to };
      const q = checkRelayQuote(await relay.quote(body), { originChainId: Number(net.chainId), user: evm.address, currency: from, amount: units, targets: other.targets });
      return { route: 'relay-evm', kind, card, chain: net.key, local: true, units: units.toString(), fee, body, wallet: evm.id, reward: this.relayReward?.(split, kind === 'buy' ? units : null, q.inUsd), ...summary(q), ...(keep ? { checked: q } : {}) };
    }
    if (kind === 'buy') {
      let topup = false;
      if (units >= BigInt(TOPUP_MIN_USD) * 1_000_000n) topup = (await withTimeout(this.providerFor(net).getBalance(evm.address), 6000).catch(() => 1n)) === 0n;
      const body = { ...common, user: sol.address, recipient: evm.address, refundTo: sol.address, originChainId: RELAY_SOLANA_ID, destinationChainId: Number(net.chainId),
        originCurrency: USDC_MINT, destinationCurrency: getAddress(card.address), ...(topup ? { topupGas: true } : {}) };
      const q = checkSolanaRelayQuote(await relay.quote(body), { user: sol.address, amount: units, targets: solChain.targets });
      return { route: 'relay-sol', kind, card, units: units.toString(), fee, body, topup, wallet: sol.id, reward: this.relayReward?.(split, units), ...summary(q), ...(keep ? { checked: q } : {}) };
    }
    const token = kind === 'move' ? getAddress(net.payoutStable.address) : getAddress(card.address);
    const body = { ...common, user: evm.address, recipient: sol.address, refundTo: evm.address, originChainId: Number(net.chainId), destinationChainId: RELAY_SOLANA_ID,
      originCurrency: token, destinationCurrency: USDC_MINT };
    const q = checkRelayQuote(await relay.quote(body), { originChainId: Number(net.chainId), user: evm.address, currency: token, amount: units, targets: other.targets });
    return { route: 'relay-evm', kind, card, chain: net.key, units: units.toString(), fee, ...(moveFee ? { moveFee: true } : {}), body, wallet: evm.id, reward: this.relayReward?.(split, null, q.inUsd), ...summary(q), ...(keep ? { checked: q } : {}) };
  };
  const summary = q => {
    const kept = keptBps(q);
    if (kept != null && kept < RELAY_REFUSE_BPS) throw new RelayError(`Relay's price gives back only about ${Math.round(kept / 100)}% of the value. Nothing was sent; try a smaller amount or later.`);
    return { out: q.out.toString(), minOut: q.minOut.toString(), inUsd: q.inUsd, outUsd: q.outUsd, kept, seconds: q.seconds, requestId: q.requestId };
  };

  /**
   * The native coin of `chain` bought with cash and delivered to `address`: `need` of it exactly (a launch), or
   * whatever `units` of USDC buys (an Elpida token's curve buy). Solana goes through Jupiter, into the cash wallet only.
   */
  P.fuelPlan = async function (userId, { chain, address, need = null, units = null, keep = false, local = false }) {
    if (local) return this.localFuelPlan(userId, { chain, units, keep });
    const sol = this.wallets.defaultWallet(userId, 'solana'), slippageBps = this.slippageOf(userId), { usdc } = await this.cashBalances(userId);
    if (usdc == null) throw new Error('Your cash could not be read right now. Try again shortly.');
    const short = n => new Error(`That needs about ${dollars(n)} of cash, and you have ${dollars(usdc)}. Tap Cash to add USDC on Solana.`);
    if (chain === SOLANA) {
      if (address !== sol.address) throw new Error('Cash can fund only your default Solana wallet. Choose it for this launch, or send SOL to the other wallet.');
      const t = this.anyTools();
      if (need != null) units = (await t.solOrder({ apiKey: this.jupiterKey, inputMint: SOL_MINT, outputMint: USDC_MINT, amount: need, slippageBps, fetchImpl: this.fetchImpl })).out * 103n / 100n + 10_000n;
      if (units > usdc) throw short(units);
      const o = await t.solOrder({ apiKey: this.jupiterKey, inputMint: USDC_MINT, outputMint: SOL_MINT, amount: units, slippageBps, fetchImpl: this.fetchImpl });
      if (need != null && o.out < need) throw new Error('Jupiter\'s price moved while quoting. Try again.');
      return { route: 'jupiter', kind: 'fuel', chain, address, need: need?.toString() ?? null, units: units.toString(), swapIn: units.toString(), feeUnits: '0', fee: null, out: o.out.toString(), wallet: sol.id, slippageBps };
    }
    const relay = this.relay(), chains = await relay.chains(), solChain = chains.get(RELAY_SOLANA_ID), net = this.netByKey(chain), other = net && chains.get(Number(net.chainId));
    if (!solChain || solChain.disabled) throw new RelayError('Relay is not carrying Solana right now. Try again later.');
    if (!net || !other || other.disabled) throw new RelayError(`Relay does not carry ${net?.name ?? 'that network'} right now.`);
    const body = { tradeType: need != null ? 'EXACT_OUTPUT' : 'EXACT_INPUT', amount: String(need ?? units), slippageTolerance: String(slippageBps),
      user: sol.address, recipient: getAddress(address), refundTo: sol.address, originChainId: RELAY_SOLANA_ID, destinationChainId: Number(net.chainId), originCurrency: USDC_MINT, destinationCurrency: RELAY_NATIVE };
    const raw = await relay.quote(body), inUnits = need != null ? big(raw?.details?.currencyIn?.amount) : units;
    if (inUnits == null || inUnits <= 0n) throw new RelayError('Relay\'s quote had no usable amount.');
    if (inUnits > usdc) throw short(inUnits);
    // An exact-output quote may take a little more USDC than quoted (its slippage); never more than that.
    const cap = need != null ? inUnits * (10000n + BigInt(slippageBps)) / 10000n : inUnits;
    const q = checkSolanaRelayQuote(raw, { user: sol.address, amount: cap, targets: solChain.targets });
    if (need != null && q.out < need) throw new RelayError('Relay\'s quote delivers less than the launch needs. Try again.');
    return { route: 'relay-sol', kind: 'fuel', chain, address, need: need?.toString() ?? null, units: inUnits.toString(), cap: cap.toString(), fee: null, body, wallet: sol.id, ...summary(q), ...(keep ? { checked: q } : {}) };
  };
  /** The network's coin from `units` of its own dollar (USDG on Robinhood Chain), in the default EVM wallet. */
  P.localFuelPlan = async function (userId, { chain, units, keep }) {
    const relay = this.relay(), net = this.netByKey(chain), other = (await relay.chains()).get(Number(net.chainId)), evm = this.wallets.defaultWallet(userId, 'evm'), usdg = this.cardDollar(chain);
    if (!other || other.disabled) throw new RelayError(`Relay does not carry ${net.name} right now.`);
    const body = { tradeType: 'EXACT_INPUT', amount: units.toString(), slippageTolerance: String(this.slippageOf(userId)), user: evm.address, recipient: evm.address, refundTo: evm.address,
      originChainId: Number(net.chainId), destinationChainId: Number(net.chainId), originCurrency: usdg.address, destinationCurrency: RELAY_NATIVE };
    const q = checkRelayQuote(await relay.quote(body), { originChainId: Number(net.chainId), user: evm.address, currency: usdg.address, amount: units, targets: other.targets });
    return { route: 'relay-evm', kind: 'fuel', chain, local: true, address: evm.address, need: null, units: units.toString(), fee: null, body, wallet: evm.id, ...summary(q), ...(keep ? { checked: q } : {}) };
  };
  /** What a launch on the reviewed draft still needs, in the launch wallet's native coin (0n when it is funded). */
  P.launchShortfall = async function (userId) {
    const d = this.session(userId).draft, w = this.store.wallet(userId, d.wallet);
    if (!w || !d.firstBuy) throw new Error('Start the launch again from /launch.');
    if (d.chain === SOLANA) {
      const t = d.solTiers?.find(x => x.id === d.tier); if (!t) throw new Error('Choose a starting market cap again.');
      const bal = BigInt(await this.solanaLauncher.connection().getBalance(new (await import('@solana/web3.js')).PublicKey(w.address)));
      const need = BigInt(t.feeLamports) + BigInt(d.firstBuy) + SOL_LAUNCH_RESERVE;
      return { w, need: need > bal ? need - bal : 0n };
    }
    const net = this.netByKey(d.chain), q = await this.launcher.quote({ net, tier: d.tier, provider: this.providerFor(net), feeBps: d.feeBps, firstBuy: BigInt(d.firstBuy), from: w.address });
    const gap = q.total + q.gasCost - q.balance;
    return { w, need: gap > 0n ? gap * (10000n + FUEL_MARGIN_BPS) / 10000n : 0n };
  };
  /** "Fund from cash" on a launch review that is short: buys exactly the missing coin, then shows the review again. */
  P.fundLaunchFromCash = async function (userId, io) {
    const s = this.session(userId);
    if (s.flow !== 'launch' || s.step !== 'review') return undefined;
    const { w, need } = await this.launchShortfall(userId);
    if (need === 0n) return this.launchReview(userId, io);
    this.savedLaunches ??= new Map();
    this.savedLaunches.set(userId, { ...s.draft });
    return this.cashReview(userId, io, { kind: 'fuel', chain: s.draft.chain, address: w.address, need, purpose: { launch: true } });
  };

  P.cashReview = async function (userId, io, { kind, id = null, units = null, pct = null, chain = null, address = null, need = null, purpose = null, worth = null, usdc: fromUsdc = false }) {
    if (!this.cashOn()) throw new Error('Cash needs Solana, which is not connected on this server right now.');
    const card = id ? this.cardOf(userId, id) : null;
    const reach = card?.chain ?? (kind === 'move' || kind === 'fuel' ? chain : null);
    if (reach && !this.cashReaches(reach)) throw new Error(`Cash cannot reach ${this.chainName(reach)} right now: Relay is not carrying it. Nothing was sent.`);
    if (card && card.elpida && card.chain !== SOLANA) {
      // A sale: on the curve for the network's coin, then that coin into cash through Relay.
      if (kind === 'sell') return this.curveCashReview(userId, io, { id, card, pct, worth });
      // Two steps: cash buys the network's coin into the default EVM wallet, then the curve buy is reviewed as usual.
      if (kind !== 'buy') throw new Error(`$${esc(card.symbol)} trades on its Elpida curve. Sell it for ${this.nativeOf(card.chain).symbol} on its card.`);
      if (pct != null) units = await this.cashShare(userId, card, pct, fromUsdc);
      return this.cashReview(userId, io, { kind: 'fuel', id: null, chain: card.chain, address: this.wallets.defaultWallet(userId, 'evm').address, units, purpose: { card, id }, usdc: fromUsdc });
    }
    // Robinhood Chain cards spend and receive USDG there; USDC cash only when the user picks it (or for a launch).
    const place = card ?? (kind === 'fuel' ? purpose?.card : null), local = !!place && !(fromUsdc && kind !== 'sell') && !!this.cardDollar(place.chain);
    const usdc = local ? null : (await this.cashBalances(userId)).usdc;
    if (kind === 'buy' && pct != null) units = await this.cashShare(userId, card, pct, fromUsdc);
    if (local && kind !== 'sell') { const short = await this.localShort(userId, io, place.chain, units, id ?? purpose?.id); if (short) return short.sent; }
    else if (kind === 'buy') {
      if (usdc == null) throw new Error('Your cash could not be read right now. Try again shortly.');
      if (usdc < units) throw new Error(`You have ${dollars(usdc)} in cash. Tap Cash to add USDC on Solana.`);
    }
    if (!local && (kind === 'buy' || kind === 'fuel' || card?.chain === SOLANA)) await this.needSol(userId);
    let ready = null;
    if (kind === 'sell') {
      const { held, coin, nat } = await this.cardBalances(userId, card);
      if (!held) throw new Error(`Your default wallet holds no $${esc(card.symbol)}.`);
      if (card.chain !== SOLANA && !coin) throw new Error(`Selling on ${this.chainName(card.chain)} needs a little ${nat.symbol} there for the network fee.`);
      if (worth != null) {
        const r = await unitsWorth({ target: worth, held: BigInt(held), guess: this.unitsGuess(card, worth, { usdDecimals: USDC_DECIMALS }), quote: async u => { const p = await this.cashPlan(userId, { kind, card, units: u, local }); return { out: BigInt(p.out), plan: p }; } });
        if (r.short) return this.worthLess(io, card, dollars(r.short.out), dollars(worth), `cs:${id}:p100`);
        units = r.units; ready = r.quote.plan;
      } else units = shareOf(BigInt(held), pct);
      if (units <= 0n) throw new Error('That share is too small to sell.');
    }
    let netName = null, decimals = USDC_DECIMALS, dollarSym = 'USDC';
    if (kind === 'move') {
      const net = this.netByKey(chain); if (!net?.payoutStable) throw new Error('Unknown network.');
      const row = (await this.usdcElsewhere(userId)).find(r => r.net.key === chain);
      if (!row) throw new Error(`Your default EVM wallet holds no ${net.payoutStable.symbol} on ${net.name}.`);
      if (!(await withTimeout(this.providerFor(net).getBalance(this.wallets.defaultWallet(userId, 'evm').address), 6000).catch(() => 0n))) throw new Error(`Moving USDC from ${net.name} needs a little ${net.nativeCurrency.symbol} there for the network fee.`);
      units = row.units; netName = net.name; decimals = net.payoutStable.decimals ?? 6; dollarSym = net.payoutStable.symbol;
    }
    const plan = ready ?? await this.cashPlan(userId, { kind, card, units, chain, address, need, local }), money = local ? 'USDG' : 'cash', evmAt = place ? `your EVM wallet on ${this.chainName(place.chain)}` : '';
    const lines = [];
    if (kind === 'buy') {
      lines.push(`{e:buy} **Review your buy with ${money}**`, '', `Spend ${dollars(units)} of ${money}${local ? '' : ' (USDC)'} on $${esc(card.symbol)} on ${this.chainName(card.chain)}`,
        `You get about ${fmt(BigInt(plan.out), card.decimals, 2)} $${esc(card.symbol)}`);
      if (card.chain !== SOLANA) lines.push(`It arrives in your EVM wallet \`${this.wallets.defaultWallet(userId, 'evm').address}\``);
      if (plan.topup) lines.push(`Includes a little ${this.nativeOf(card.chain).symbol} for gas on ${this.chainName(card.chain)}, so you can sell later`);
    } else if (kind === 'sell') {
      lines.push(`{e:sell} **Review your sale to ${money}**`, '', `Sell ${fmt(units, card.decimals, 2)} $${esc(card.symbol)} on ${this.chainName(card.chain)}`,
        `You get about ${dollars(BigInt(plan.out))} in ${local ? `USDG, in ${evmAt}` : 'cash (USDC)'}`);
    } else if (kind === 'fuel') {
      const nat = this.nativeOf(chain), name = this.chainName(chain);
      lines.push(`{e:${local ? 'usdg' : 'usdc'}} **Review: ${nat.symbol} from your ${money}**`, '', `Spend ${plan.need && plan.cap ? `about ${dollars(BigInt(plan.units))} (at most ${dollars(BigInt(plan.cap))})` : dollars(BigInt(plan.units))} of ${money}${local ? ` from ${evmAt}` : ''}`,
        `You get ${plan.need ? '' : 'about '}${fmt(BigInt(plan.need ?? plan.out), nat.decimals, 6)} ${nat.symbol} on ${name}, in \`${address}\``,
        purpose?.launch ? 'Then your launch review comes back, ready to confirm.' : `Then you review the buy of $${esc(purpose.card.symbol)} with it.`,
        'No Elpida fee on this step.');
    } else {
      lines.push(`{e:bridge} **Review: move ${dollarSym} into cash**`, '', `Move ${fmt(units, decimals, 2)} ${dollarSym} from ${netName} into your Solana cash`, `You get about ${dollars(BigInt(plan.out))}${plan.minOut ? `, at least ${dollars(BigInt(plan.minOut))}` : ''}`);
    }
    if (plan.route !== 'jupiter') {
      if (plan.kept != null && plan.kept < RELAY_WARN_BPS) lines.push(`{e:warning} About ${((10000 - plan.kept) / 100).toFixed(1)}% of the value goes to fees and price impact.`);
      lines.push(`Arrives in ${relayEta(plan.seconds)}`);
    }
    const keepCard = c => (c ? { ...c, dex: null } : null);
    return this.ask(io, userId, { action: 'cash', payload: { ...plan, card: keepCard(card), cardId: id, purpose: purpose?.card ? { card: keepCard(purpose.card) } : purpose }, text: lines.join('\n') });
  };

  /** What a card's cash buttons can spend: USDG there on Robinhood Chain, otherwise USDC in the default Solana wallet. */
  P.cashShare = async function (userId, card, pct, fromUsdc = false) {
    const local = !fromUsdc && this.cardDollar(card.chain), have = local ? await withTimeout(this.localDollars(userId, card.chain), 6000).catch(() => null) : (await this.cashBalances(userId)).usdc;
    if (have == null) throw new Error(`Your ${local ? 'USDG' : 'cash'} could not be read right now. Try again shortly.`);
    const units = shareOf(BigInt(have), pct);
    if (units <= 0n) throw new Error(local ? `Your default EVM wallet holds no USDG on ${this.chainName(card.chain)}.` : 'You have no cash. Tap Cash to add USDC on Solana.');
    return units;
  };
  /**
   * When the default EVM wallet cannot pay `units` of USDG (or has no coin for the network fee), says so and offers the
   * same buy from USDC cash as a button of its own: the bot never swaps one dollar for the other unasked.
   */
  P.localShort = async function (userId, io, chain, units, id) {
    const name = this.chainName(chain), nat = this.nativeOf(chain).symbol, w = this.wallets.defaultWallet(userId, 'evm');
    const [have, gas] = await Promise.all([withTimeout(this.localDollars(userId, chain), 6000).catch(() => null), withTimeout(this.providerFor(this.netByKey(chain)).getBalance(w.address), 6000).catch(() => null)]);
    if (have == null || gas == null) throw new Error(`${name} did not answer. Try again shortly.`);
    if (have >= units && gas > 0n) return null;
    const usdc = (await this.cashBalances(userId)).usdc, other = id && usdc != null && usdc >= units;
    const why = have < units ? `Your EVM wallet holds ${dollars(have)} of USDG on ${name}, less than ${dollars(units)}.` : `Spending USDG on ${name} needs a little ${nat} there for the network fee.`;
    return { sent: await io.send({ text: `{e:usdg} ${why}\n\nSend ${have < units ? 'USDG' : nat} on ${name} to \`${w.address}\`${other ? `, or pay with your USDC cash on Solana (${dollars(usdc)})` : ''}.`,
      buttons: [...(other ? [[{ label: `Use ${dollars(units).replace(/\.00$/, '')} of USDC`, data: `cb:${id}:a${fmt(units, USDC_DECIMALS)}:u`, icon: 'usdc', style: 'primary' }]] : []), [{ label: 'Copy address', copy: w.address, icon: 'copy' }, ...(id ? [{ label: 'Token', data: `xr:${id}`, icon: 'refresh' }] : [])]] }) };
  };

  P.runCash = async function (userId, io, p) {
    const kind = p.kind, card = p.card, units = BigInt(p.units), w = this.store.wallet(userId, p.wallet);
    if (!w) throw new Error('That wallet is no longer available.');
    // The fee must still be the one shown.
    const feeNow = kind === 'move' ? (p.moveFee ? this.moveFee() : null) : kind === 'fuel' ? null : card.chain === SOLANA && p.route === 'jupiter' ? this.tradeFee(card) : this.relayFeeFor(card);
    if (JSON.stringify(feeNow) !== JSON.stringify(p.fee ?? null)) throw new Error('The fee changed since your review. Nothing was sent; start again.');
    const nat = kind === 'fuel' ? this.nativeOf(p.chain) : null;
    await io.send({ text: `{e:pending} ${kind === 'buy' ? `Buying with ${p.local ? 'USDG' : 'cash'}` : kind === 'sell' ? `Selling to ${p.local ? 'USDG' : 'cash'}` : kind === 'fuel' ? `Getting ${nat.symbol} with ${p.local ? 'USDG' : 'cash'}` : 'Moving USDC into cash'}…` });
    const conn = this.solanaConnection(), t = this.anyTools(), c = this.cash();
    if (p.route === 'curve-relay') return this.runCurveCash(userId, io, p);
    if (p.route === 'jupiter') {
      const keypair = this.wallets.solanaKeypair(userId, w.id), swapIn = BigInt(p.swapIn), buying = kind === 'buy' || kind === 'fuel';
      const outMint = kind === 'fuel' ? SOL_MINT : buying ? card.address : USDC_MINT;
      const order = await t.solOrder({ apiKey: this.jupiterKey, inputMint: buying ? USDC_MINT : card.address, outputMint: outMint, amount: swapIn, slippageBps: p.slippageBps, taker: w.address, fetchImpl: this.fetchImpl });
      if (kind === 'fuel' && p.need && order.out < BigInt(p.need)) throw new Error('The price moved since your review. Nothing was sent; review it again.');
      const r = await t.solExecute({ apiKey: this.jupiterKey, keypair, order, fetchImpl: this.fetchImpl });
      if (kind === 'fuel') {
        this.store.audit(userId, 'cash_fuel', { network: SOLANA, units: p.units, tx: r.signature });
        await io.send({ text: `{e:check} Swapped ${dollars(units)} of cash for about ${fmt(r.out, 9, 4)} SOL.\n${this.txLink(SOLANA, r.signature)}` });
        return this.afterFuel(userId, io, p);
      }
      let got = r.out;
      if (p.fee) {
        const owed = kind === 'buy' ? BigInt(p.feeUnits) : r.out * BigInt(p.fee.bps) / 10000n;
        if (owed > 0n) {
          try { await this.payCashFee({ userId, connection: conn, keypair, owed, fee: p.fee, tx: r.signature, c }); if (kind === 'sell') got -= owed; }
          catch (e) { this.log({ event: 'bot_trade_fee_failed', chain: SOLANA, code: String(e.code ?? e.name ?? 'Error').slice(0, 40) }); this.store.audit(userId, 'trade_fee_unpaid', { chain: SOLANA, token: card.address, owed: owed.toString(), currency: 'USDC', tx: r.signature }); }
        }
      }
      this.store.recordTrade({ userId, network: SOLANA, token: card.address, wallet: w.address, side: kind, native: 0n, tokens: kind === 'buy' ? got : units, tx: r.signature, usd: Number(kind === 'buy' ? units : got) / 1e6 });
      this.store.audit(userId, `cash_${kind}`, { network: SOLANA, token: card.address, units: p.units, fee: p.fee ? p.fee.bps : 0, tx: r.signature });
      const text = kind === 'buy' ? `{e:check} Bought about ${fmt(got, card.decimals, 2)} $${esc(card.symbol)} with ${dollars(units)} of cash.` : `{e:check} Sold ${fmt(units, card.decimals, 2)} $${esc(card.symbol)} for about ${dollars(got)} in cash.`;
      return io.send({ text: `${text}\n${this.txLink(SOLANA, r.signature)}`, buttons: this.afterCashButtons(userId, card) });
    }
    // Relay: quote again (checked the same way) and hold it to the review: no less out, no more cash in.
    const fresh = await this.cashPlan(userId, { kind, card, units, chain: p.chain, address: p.address, need: p.need != null ? BigInt(p.need) : null, keep: true, moveFee: !!p.moveFee, local: !!p.local }), q = fresh.checked;
    if (q.out < BigInt(p.minOut ?? p.out) || (p.cap && BigInt(fresh.units) > BigInt(p.cap))) throw new Error('The price moved since your review. Nothing was sent; review it again.');
    if (fresh.wallet !== w.id) throw new Error('Your default wallet changed since your review. Nothing was sent; review it again.');
    let hash, origin;
    if (p.route === 'relay-sol') {
      hash = await c.sendSolana(conn, this.wallets.solanaKeypair(userId, w.id), q.items, { amount: BigInt(p.cap ?? p.units) }); origin = SOLANA;
    } else {
      const net = this.netByKey(p.chain), signer = this.wallets.evmSigner(userId, w.id, this.providerFor(net));
      hash = await c.sendEvm(signer, q.transactions, { progress: text => { io.send({ text }).catch(() => {}); } }); origin = net.key;
    }
    if (card && kind === 'buy') this.store.recordTrade({ userId, network: card.chain, token: card.address, wallet: this.wallets.defaultWallet(userId, 'evm').address, side: 'buy', native: 0n, tokens: BigInt(p.out), tx: hash, usd: Number(BigInt(p.units)) / 1e6 });
    if (card && kind === 'sell') this.store.recordTrade({ userId, network: card.chain, token: card.address, wallet: w.address, side: 'sell', native: 0n, tokens: units, tx: hash, usd: Number(BigInt(p.out)) / 1e6 });
    this.store.audit(userId, `cash_${kind}`, { network: kind === 'fuel' ? p.chain : origin, token: card?.address ?? null, units: p.units, fee: p.fee ? p.fee.bps : 0, tx: hash });
    await io.send({ text: `{e:pending} Sent. Relay is delivering it now, usually in ${relayEta(p.seconds)}. You'll be alerted when it lands.\n${this.txLink(origin, hash)}` });
    this.watchRelay(userId, io, q.requestId, { kind, card, units, origin, plan: p, reward: fresh.reward });
    return undefined;
  };
  /** A quote for `units` of `chain`'s coin from the default EVM wallet into Solana cash (`local`: into USDG there), checked (nothing is sent). */
  P.nativeCashPlan = async function (userId, { chain, units, keep = false, local = false }) {
    const relay = this.relay(), chains = await relay.chains(), solChain = chains.get(RELAY_SOLANA_ID), net = this.netByKey(chain), other = net && chains.get(Number(net.chainId));
    if (!local && (!solChain || solChain.disabled)) throw new RelayError('Relay is not carrying Solana right now. Try again later.');
    if (!net || !other || other.disabled) throw new RelayError(`Relay does not carry ${net?.name ?? 'that network'} right now.`);
    const sol = this.wallets.defaultWallet(userId, 'solana'), evm = this.wallets.defaultWallet(userId, 'evm');
    const body = { tradeType: 'EXACT_INPUT', amount: units.toString(), slippageTolerance: String(this.slippageOf(userId)), user: evm.address, recipient: local ? evm.address : sol.address, refundTo: evm.address,
      originChainId: Number(net.chainId), destinationChainId: local ? Number(net.chainId) : RELAY_SOLANA_ID, originCurrency: RELAY_NATIVE, destinationCurrency: local ? this.cardDollar(chain).address : USDC_MINT };
    const q = checkRelayQuote(await relay.quote(body), { originChainId: Number(net.chainId), user: evm.address, currency: RELAY_NATIVE, amount: units, targets: other.targets });
    return { body, wallet: evm.id, ...summary(q), ...(keep ? { checked: q } : {}) };
  };
  /**
   * The review of an Elpida EVM token's sale to cash: `pct` of what the default EVM wallet holds, sold on the token's
   * curve (with the bot's fee, as on its card), then the coin it brings sent into cash through Relay.
   */
  P.curveCashReview = async function (userId, io, { id, card, pct, worth = null }) {
    const net = this.netByKey(card.chain), provider = this.providerFor(net), w = this.wallets.defaultWallet(userId, 'evm'), nat = this.nativeOf(card.chain), t = this.tools();
    if (!card.elpida.native) throw new Error(`$${esc(card.symbol)} trades against a token, not ${nat.symbol}. Trade it on elpida.fun.`);
    const token = await t.findToken(net, provider, card.address), held = BigInt(await t.tokenBalance(provider, token.address, w.address));
    if (!held) throw new Error(`Your default EVM wallet holds no $${esc(card.symbol)}.`);
    if (!(await withTimeout(provider.getBalance(w.address), 6000).catch(() => 0n))) throw new Error(`Selling on ${net.name} needs a little ${nat.symbol} there for the network fee.`);
    const botFee = this.outsideFee(net.key, ELPIDA_BOT_FEE_BPS), slippageBps = this.slippageOf(userId), local = !!this.cardDollar(net.key), money = local ? 'USDG' : 'cash';
    // One size of the sale: what the curve gives after the fee, and what that coin becomes in dollars.
    const quote = async u => {
      const q = await t.quoteTrade({ provider, token, side: 'sell', amountIn: u, slippageBps }), est = q.out - q.out * BigInt(botFee.bps) / 10000n;
      if (est <= 0n) throw new Error(`That sale brings too little to move into ${money}.`);
      const plan = await this.nativeCashPlan(userId, { chain: net.key, units: est, local });
      return { out: BigInt(plan.out), est, plan };
    };
    let units, sized;
    if (worth != null) {
      const r = await unitsWorth({ target: worth, held, guess: this.unitsGuess(card, worth, { usdDecimals: USDC_DECIMALS }), quote });
      if (r.short) return this.worthLess(io, card, dollars(r.short.out), dollars(worth), `cs:${id}:p100`);
      units = r.units; sized = r.quote;
    } else { units = shareOf(held, pct); if (units <= 0n) throw new Error('That share is too small to sell.'); sized = await quote(units); }
    const { est, plan } = sized;
    const lines = [`{e:sell} **Review your sale to ${money}**`, '', `Sell ${fmt(units, 18, 2)} $${esc(card.symbol)} on its Elpida curve on ${net.name}`,
      `Then about ${fmt(est, nat.decimals, 6)} ${nat.symbol} ${local ? 'becomes USDG in the same wallet' : 'goes into your cash'} through Relay`, `You get about ${dollars(BigInt(plan.out))} in ${local ? 'USDG' : 'cash (USDC)'}`,
      ...(plan.kept != null && plan.kept < RELAY_WARN_BPS ? [`{e:warning} About ${((10000 - plan.kept) / 100).toFixed(1)}% of the value goes to fees and price impact.`] : []),
      `Arrives in ${relayEta(plan.seconds)} after the sale`, `If Relay cannot take it, the ${nat.symbol} stays in your wallet.`];
    return this.ask(io, userId, { action: 'cash', payload: { route: 'curve-relay', kind: 'sell', local, card: { ...card, dex: null }, cardId: id, chain: net.key, wallet: w.id, token, units: units.toString(), est: est.toString(), botFee, slippageBps, fee: null, out: plan.out, minOut: plan.minOut, seconds: plan.seconds }, text: lines.join('\n') });
  };
  /** Runs it: the curve sale first (its own receipt), then whatever coin it brought into cash, held to the review. */
  P.runCurveCash = async function (userId, io, p) {
    const net = this.netByKey(p.chain), provider = this.providerFor(net), w = this.store.wallet(userId, p.wallet), nat = this.nativeOf(p.chain), card = p.card;
    if (!w || w.id !== this.wallets.defaultWallet(userId, 'evm').id) throw new Error('Your default EVM wallet changed since your review. Nothing was sent; review it again.');
    const before = BigInt(await provider.getBalance(w.address));
    await this.runTokenAction(userId, io, 'sell', { chain: p.chain, wallet: p.wallet, token: p.token, amount: p.units, botFee: p.botFee, slippageBps: p.slippageBps });
    const after = BigInt(await provider.getBalance(w.address).catch(() => before)), got = after > before ? after - before : 0n;
    const send = got < after - CURVE_CASH_GAS_RESERVE ? got : after - CURVE_CASH_GAS_RESERVE;
    const left = text => io.send({ text: `{e:warning} You sold $${esc(card.symbol)}, but ${text} The ${nat.symbol} is in your wallet on ${net.name}.`, buttons: this.afterCashButtons(userId, card) });
    const money = p.local ? 'USDG' : 'cash';
    if (send <= 0n) return left(`it brought too little ${nat.symbol} to move into ${money} after gas.`);
    try {
      const fresh = await this.nativeCashPlan(userId, { chain: p.chain, units: send, keep: true, local: !!p.local }), q = fresh.checked;
      // The same price as the review, for what the sale actually brought.
      if (q.out < BigInt(p.minOut) * send / BigInt(p.est)) throw new RelayError('Relay\'s price moved since your review.');
      const hash = await this.cash().sendEvm(this.wallets.evmSigner(userId, w.id, provider), q.transactions, { progress: text => { io.send({ text }).catch(() => {}); } });
      this.store.audit(userId, 'cash_sell', { network: p.chain, token: card.address, units: p.units, coin: send.toString(), fee: p.botFee?.bps ?? 0, tx: hash });
      await io.send({ text: `{e:pending} Sent ${fmt(send, nat.decimals, 6)} ${nat.symbol} to Relay. It lands in your ${money}, usually in ${relayEta(fresh.seconds)}. You'll be alerted when it does.\n${this.txLink(p.chain, hash)}` });
      this.watchRelay(userId, io, q.requestId, { kind: 'sell', card, units: BigInt(p.units), origin: p.chain, plan: p });
      return undefined;
    } catch (e) {
      this.log({ event: 'bot_curve_cash_failed', chain: p.chain, code: String(e.code ?? e.name ?? 'Error').slice(0, 40) });
      return left(`moving it into ${money} did not go through (${String(e.message ?? e).replace(/[*`{}]/g, '').slice(0, 120)}).`);
    }
  };
  /** Waits for Relay in the background and reports the outcome (this.relayWatch is the last one, for tests). */
  P.watchRelay = function (userId, io, requestId, { kind, card, units, origin, plan = null, reward = null }) {
    const what = kind === 'buy' ? `Your $${esc(card.symbol)} from ${dollars(units)} of ${plan?.local ? 'USDG' : 'cash'}` : kind === 'sell' ? `Your ${plan?.local ? 'USDG' : 'cash'} from selling $${esc(card.symbol)}`
      : kind === 'fuel' ? `Your ${this.nativeOf(plan.chain).symbol} on ${this.chainName(plan.chain)}` : kind === 'swap' ? `Your ${esc(plan.toLabel)}` : 'Your USDC';
    this.relayWatch = this.cash().wait(this.relay(), requestId, { now: this.now }).then(async r => {
      this.store.audit(userId, 'cash_relay', { requestId, phase: r.phase });
      // Relay charged the app fees only on a trade that went through: the rewards are booked then.
      if (r.phase === 'done' && reward) this.creditRewards(userId, { chain: 'cash-relay', amount: BigInt(reward.units), plan: reward.plan, tx: requestId });
      if (r.phase === 'done' && kind === 'fuel') { await io.send({ text: `{e:check} ${what} arrived.` }); return this.afterFuel(userId, io, plan); }
      const text = r.phase === 'done' ? `{e:check} ${what} arrived.${(card && kind === 'buy') ? '' : kind === 'swap' ? ' It is in your wallet now.' : plan?.local ? ` It is in your EVM wallet on ${this.chainName(origin)} now.` : ' It is in your cash now.'}`
        : r.phase === 'refunded' ? `{e:warning} Relay could not complete this and refunded it to your wallet on ${this.chainName(origin)}.`
          : `{e:clock} Relay has not finished yet. It refunds anything it cannot deliver. Your request id is \`${requestId}\`.`;
      await io.send({ text, buttons: this.afterCashButtons(userId, card) });
    }).catch(e => this.log({ event: 'bot_relay_watch_failed', code: String(e.code ?? e.name ?? 'Error').slice(0, 40) }));
    return this.relayWatch;
  };
  /** After cash bought a network's coin: the launch review comes back, or the curve buy is reviewed. */
  P.afterFuel = async function (userId, io, p) {
    if (p.purpose?.launch) {
      const saved = this.savedLaunches?.get(userId);
      if (!saved) return io.send({ text: 'Your launch details expired. Start again with /launch; the coin is in your wallet.' });
      this.savedLaunches.delete(userId);
      const s = this.session(userId); s.draft = saved; s.flow = 'launch'; s.step = 'review';
      return this.launchReview(userId, io);
    }
    if (p.purpose?.card) {
      const id = this.keepCard(userId, p.purpose.card), spend = BigInt(p.minOut ?? p.out) * FUEL_SPEND_BPS / 10000n;
      return this.cardReview(userId, io, id, 'buy', spend, { funded: true });
    }
    return undefined;
  };
  P.afterCashButtons = function (userId, card) {
    const row = [{ label: 'Cash', data: 'cash', icon: 'usdc' }, { label: 'Home', data: 'menu', icon: 'home' }];
    if (card) row.unshift({ label: 'Token', data: `xr:${this.keepCard(userId, card)}`, icon: 'refresh' });
    return [row];
  };

  /** Buttons: cash (screen), cb (buy $), cx (type an amount), cs (sell to cash), cm (move USDC from a network). */
  P.cashButton = async function (key, arg, event, io) {
    const { userId } = event, [id, value, more] = arg.split(':');
    if (key === 'cash') return this.showCash(userId, io, { replace: arg === 'r' });
    // Cards sent before 29 Dec 2026 carry a bare number: dollars on a buy, a percent on a sale.
    if (key === 'cb') { const v = readAmountData(value, 'amount'); return v ? this.cashTrade(userId, io, id, 'buy', v, more === 'u') : undefined; }
    if (key === 'cx' || (key === 'cs' && value === 'x')) return this.askCashAmount(userId, io, id, key === 'cx' ? 'buy' : 'sell');
    if (key === 'cs') { const v = readAmountData(value, 'pct'); return v ? this.cashTrade(userId, io, id, 'sell', v) : undefined; }
    if (key === 'cm') return this.cashReview(userId, io, { kind: 'move', chain: arg });
    return undefined;
  };
  /** Custom on a card's cash row: asks for the amount. */
  P.askCashAmount = function (userId, io, id, side) {
    const card = this.cardOf(userId, id), s = this.session(userId), usd = this.cardDollar(card.chain) ? 'USDG' : 'USDC', tok = esc(card.symbol);
    s.flow = 'cash'; s.step = 'amount'; s.draft = { card: id, side };
    return io.send({ text: side === 'buy' ? `{e:buy} How much ${usd} do you want to spend on **$${tok}**? Send an amount, like **30**, or a percent of your ${usd}, like **25%**.`
      : `{e:sell} How much **$${tok}** do you want to sell into ${usd}? Send a percent, like **25%**, or what it should bring in dollars, like **$30**.`, input: { label: `${usd} amount or percent`, max: 20 } });
  };
  /** A cash trade by button or typed amount: { pct } or { amount } in dollars. `usdc`: from USDC cash on a card that spends USDG. */
  P.cashTrade = async function (userId, io, id, side, v, usdc = false) {
    const card = this.cardOf(userId, id), units = v.amount ? toUnits(v.amount, USDC_DECIMALS, this.cardDollar(card.chain) && !usdc ? 'USDG' : 'USDC') : null;
    if (side === 'buy') return this.cashReview(userId, io, { kind: 'buy', id, units, pct: v.pct ?? null, usdc });
    return this.cashReview(userId, io, { kind: 'sell', id, pct: v.pct ?? null, worth: units });
  };
  P.cashInput = async function (userId, io, text) {
    const s = this.session(userId), { card: id, side } = s.draft, card = this.cardOf(userId, id);
    const v = readAmount(text, { coin: 'USD', dollar: this.cardDollar(card.chain) ? 'USDG' : 'USDC', side });
    if (v.ask) return this.askShareOrAmount(io, v.ask, `$${v.ask}`, `cs:${id}:p${v.ask}`, `cs:${id}:a${v.ask}`);
    const out = await this.cashTrade(userId, io, id, side, v);
    if (s.flow === 'cash') { s.flow = null; s.step = null; }
    return out;
  };
}
