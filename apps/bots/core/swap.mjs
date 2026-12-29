// Swap (Malik, 28 Dec 2026: "a swap for bridging across chains ... capable of swapping to all supported asset/chain").
// Installed onto BotEngine. /swap → from network → coin or token → amount → to network → coin or token → review.
//
// Every swap uses routes the bot already checks, and charges Elpida's 1% once:
// - From an EVM network: one Relay quote from the default EVM wallet straight to the coin or token asked for, on any
//   network (Solana included), with the 1% as a Relay app fee. The quote is checked as a cash sale is (checkRelayQuote:
//   only Relay's contracts, an exact approval, never more than chosen).
// - From Solana USDC (cash) to another network: one Relay quote, checked as a cash buy is (checkSolanaRelayQuote).
// - From another Solana coin or token to another network: Jupiter into USDC, then Relay from that USDC. The second step is
//   quoted again with what the first gave and held to the review; if it no longer holds, the USDC stays in cash.
// - Solana to Solana: Jupiter, through USDC unless one side is USDC, with the 1% taken in USDC (the cash fee).
// Elpida's own EVM tokens trade on their curves, which no aggregator routes: those are swapped from their token card.
import { getAddress } from 'ethers';
import { RelayError, RELAY_SOLANA_ID, RELAY_NATIVE, RELAY_SOL_NATIVE, RELAY_REFUSE_BPS, RELAY_WARN_BPS, checkRelayQuote, keptBps, relayEta } from './relay.mjs';
import { USDC_MINT, USDC_DECIMALS, SOL_SUGGESTED, checkSolanaRelayQuote, dollars } from './cash.mjs';
import { OUTSIDE_FEE_BPS, SOL_MINT, addressKind } from './any-token.mjs';
import { CURVE_CASH_GAS_RESERVE } from './cash-flow.mjs';
import { chainIcon } from './icons.mjs';
import { fmt, parseNative } from './evm-launch.mjs';
import { parsePercent, shareOf } from './tokens.mjs';
import { friendly } from './engine.mjs';

const SOLANA = 'solana';
const CANCEL = Object.freeze({ label: 'Cancel', data: 'cancel', icon: 'cancel' });
const esc = s => String(s ?? '').replace(/[*`{}]/g, '');
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms).unref?.())]);
const amt = (v, decimals) => { const s = fmt(v, decimals, 6); return s === '0' && v > 0n ? fmt(v, decimals, decimals) : s; };
/** Elpida's fee on a swap: 1%, once. */
export const SWAP_FEE_BPS = OUTSIDE_FEE_BPS;
const isCash = side => side.chain === SOLANA && side.asset?.address === USDC_MINT;
const sameAsset = (a, b) => a.chain === b.chain && String(a.asset?.address ?? 'native').toLowerCase() === String(b.asset?.address ?? 'native').toLowerCase();

export function installSwap(Engine) {
  const P = Engine.prototype;

  /* ---------- names and balances ---------- */
  P.swapSymbol = function (side) { return side.asset ? side.asset.symbol : this.nativeOf(side.chain).symbol; };
  P.swapDecimals = function (side) { return side.asset ? side.asset.decimals : this.nativeOf(side.chain).decimals; };
  /** The wallet a side uses: the default one for its kind of network. */
  P.swapWallet = function (userId, chain) { return this.wallets.defaultWallet(userId, this.kindOf(chain)); };
  P.swapBalance = async function (userId, side) {
    const w = this.swapWallet(userId, side.chain);
    return BigInt(await withTimeout(this.assetMover(side.chain, side.asset).balance(w.address), 8000));
  };
  /** Relay's name for a coin or token. */
  const relayCurrency = side => side.chain === SOLANA ? (side.asset ? side.asset.address : RELAY_SOL_NATIVE) : (side.asset ? getAddress(side.asset.address) : RELAY_NATIVE);
  /** Jupiter's name for a Solana coin or token. */
  const jupMint = side => side.asset ? side.asset.address : SOL_MINT;
  /** Whether an EVM token is one of Elpida's own, which trade on their curve. */
  P.swapIsCurve = async function (side) {
    if (side.chain === SOLANA || !side.asset) return false;
    const rows = await Promise.resolve(this.market?.rows?.()).catch(() => []) ?? [];
    return rows.some(r => r.chain === side.chain && String(r.address).toLowerCase() === side.asset.address.toLowerCase());
  };

  /* ---------- the plan ---------- */
  /**
   * Quotes a swap of `units` from `from` to `to` ({ chain, asset | null }). Returns what the review shows and what the
   * run needs: { route, out, minOut, fee, ... }. Called again when the swap runs, with fresh quotes.
   */
  P.swapPlan = async function (userId, { from, to, units, keep = false }) {
    if (sameAsset(from, to)) throw new Error('That is the same coin on the same network. Choose something else to swap to.');
    for (const side of [from, to]) if (await this.swapIsCurve(side)) throw new Error(`$${esc(side.asset.symbol)} trades on its Elpida curve. Buy or sell it from its token card: paste its address.`);
    const sol = this.wallets.defaultWallet(userId, 'solana'), evm = this.wallets.defaultWallet(userId, 'evm'), slippageBps = this.slippageOf(userId);
    const recipient = to.chain === SOLANA ? sol?.address : evm?.address;
    if (!recipient || (from.chain === SOLANA ? !sol : !evm)) throw new Error('Your wallets are not ready yet. Open /wallets once, then try again.');
    // Solana to Solana: Jupiter, the 1% in USDC.
    if (from.chain === SOLANA && to.chain === SOLANA) {
      const fee = this.outsideFee(SOLANA, SWAP_FEE_BPS), t = this.anyTools(), cut = v => v * BigInt(fee.bps) / 10000n;
      if (isCash(from)) {
        const feeUnits = cut(units), o = await t.solOrder({ apiKey: this.jupiterKey, inputMint: USDC_MINT, outputMint: jupMint(to), amount: units - feeUnits, slippageBps, fetchImpl: this.fetchImpl });
        return { route: 'jup', from, to, units: units.toString(), fee, feeUnits: feeUnits.toString(), feeOn: 'in', out: o.out.toString(), minOut: o.out.toString(), wallet: sol.id, slippageBps };
      }
      const a = await t.solOrder({ apiKey: this.jupiterKey, inputMint: jupMint(from), outputMint: USDC_MINT, amount: units, slippageBps, fetchImpl: this.fetchImpl });
      const feeUnits = cut(a.out), mid = a.out - feeUnits;
      if (isCash(to)) return { route: 'jup', from, to, units: units.toString(), fee, feeUnits: feeUnits.toString(), feeOn: 'out', out: mid.toString(), minOut: mid.toString(), wallet: sol.id, slippageBps };
      const b = await t.solOrder({ apiKey: this.jupiterKey, inputMint: USDC_MINT, outputMint: jupMint(to), amount: mid, slippageBps, fetchImpl: this.fetchImpl });
      return { route: 'jup2', from, to, units: units.toString(), fee, feeUnits: feeUnits.toString(), mid: a.out.toString(), out: b.out.toString(), minOut: b.out.toString(), wallet: sol.id, slippageBps };
    }
    // Across networks, or on one EVM network: Relay, with the 1% as an app fee.
    if (!this.relayFeeAddress) throw new Error('Swapping through Relay needs Elpida\'s Relay fee address set up on this server. Nothing was sent.');
    const relay = this.relay(), chains = await relay.chains(), solChain = chains.get(RELAY_SOLANA_ID);
    const chainOf = c => (c === SOLANA ? solChain : chains.get(Number(this.netByKey(c)?.chainId)));
    for (const c of [from.chain, to.chain]) { const x = chainOf(c); if (!x || x.disabled) throw new RelayError(`Relay is not carrying ${this.chainName(c)} right now. Try again later.`); }
    const fee = { bps: SWAP_FEE_BPS, recipient: this.relayFeeAddress };
    const relayBody = (amount, user, refundTo, origin) => ({ tradeType: 'EXACT_INPUT', amount: amount.toString(), slippageTolerance: String(slippageBps), appFees: [{ recipient: fee.recipient, fee: String(fee.bps) }],
      user, recipient, refundTo, originChainId: origin.chain === SOLANA ? RELAY_SOLANA_ID : Number(this.netByKey(origin.chain).chainId),
      destinationChainId: to.chain === SOLANA ? RELAY_SOLANA_ID : Number(this.netByKey(to.chain).chainId), originCurrency: relayCurrency(origin), destinationCurrency: relayCurrency(to) });
    const sum = q => {
      const kept = keptBps(q);
      if (kept != null && kept < RELAY_REFUSE_BPS) throw new RelayError(`Relay's price gives back only about ${Math.round(kept / 100)}% of the value. Nothing was sent; try a smaller amount or later.`);
      return { out: q.out.toString(), minOut: q.minOut.toString(), inUsd: q.inUsd, outUsd: q.outUsd, kept, seconds: q.seconds, requestId: q.requestId };
    };
    if (from.chain !== SOLANA) {
      const body = relayBody(units, evm.address, evm.address, from), net = this.netByKey(from.chain);
      const q = checkRelayQuote(await relay.quote(body), { originChainId: Number(net.chainId), user: evm.address, currency: relayCurrency(from), amount: units, targets: chainOf(from.chain).targets });
      return { route: 'relay-evm', from, to, units: units.toString(), fee, wallet: evm.id, ...sum(q), ...(keep ? { checked: q } : {}) };
    }
    if (isCash(from)) {
      const body = relayBody(units, sol.address, sol.address, from);
      const q = checkSolanaRelayQuote(await relay.quote(body), { user: sol.address, amount: units, targets: solChain.targets });
      return { route: 'relay-sol', from, to, units: units.toString(), fee, wallet: sol.id, ...sum(q), ...(keep ? { checked: q } : {}) };
    }
    // Another Solana coin or token: Jupiter into USDC first, then Relay from that USDC.
    const a = await this.anyTools().solOrder({ apiKey: this.jupiterKey, inputMint: jupMint(from), outputMint: USDC_MINT, amount: units, slippageBps, fetchImpl: this.fetchImpl });
    const cash = { chain: SOLANA, asset: { address: USDC_MINT, symbol: 'USDC', decimals: USDC_DECIMALS } };
    const q = checkSolanaRelayQuote(await relay.quote(relayBody(a.out, sol.address, sol.address, cash)), { user: sol.address, amount: a.out, targets: solChain.targets });
    return { route: 'jup-relay', from, to, units: units.toString(), fee, mid: a.out.toString(), wallet: sol.id, ...sum(q) };
  };

  /* ---------- the steps ---------- */
  P.startSwap = async function (userId, io, preset = null) {
    const s = this.session(userId); s.flow = 'swap'; s.draft = {};
    if (preset) { s.draft.from = preset; s.step = 'amount'; return this.swapStep(userId, io); }
    s.step = 'from';
    return io.send({ text: '{e:swap} **Swap.** Any coin or token you hold, into any coin or token on any network. Swap from which network?', buttons: [...this.chainButtons('sw:f'), [CANCEL]] });
  };
  /** The coins and tokens to pick on a network: its coin, its dollar, and what the default wallet holds. */
  P.swapAssetButtons = async function (userId, chain, op, { held = true } = {}) {
    const w = this.swapWallet(userId, chain), dollar = this.dollarOf(chain);
    const found = held ? (await this.holdings(userId, chain, [w.address]).catch(() => [])).filter(t => t.amount > 0n) : [];
    const items = [{ label: this.nativeOf(chain).symbol, data: `sw:${op}:native`, icon: chainIcon(chain) }];
    if (dollar && !found.some(t => t.address.toLowerCase() === dollar.address.toLowerCase())) items.push({ label: dollar.symbol, data: `sw:${op}:${dollar.address}`, icon: dollar.symbol === 'USDG' ? 'usdg' : 'usdc' });
    for (const t of found.slice(0, 8)) items.push({ label: String(t.symbol).slice(0, 12), data: `sw:${op}:${t.address}` });
    const rows = []; for (let i = 0; i < items.length; i += 2) rows.push(items.slice(i, i + 2));
    rows.push([{ label: 'Other token', data: `sw:${op}:other`, icon: 'search' }, CANCEL]);
    return { rows, found };
  };
  P.swapStep = async function (userId, io) {
    const s = this.session(userId), d = s.draft;
    if (s.step === 'fromAsset') {
      const { rows, found } = await this.swapAssetButtons(userId, d.from.chain, 'a');
      return io.send({ text: [`What do you want to swap on ${this.chainName(d.from.chain)}?`, ...(found.length ? ['', ...found.slice(0, 8).map(t => `${esc(t.symbol)}: ${amt(t.amount, t.decimals)}`)] : [])].join('\n'), buttons: rows, input: { label: 'Or paste a token address', max: 64 } });
    }
    if (s.step === 'amount') {
      const b = await this.swapBalance(userId, d.from);
      if (b <= 0n) { s.step = 'fromAsset'; throw new Error(`Your default ${this.chainName(d.from.chain)} wallet holds no ${esc(this.swapSymbol(d.from))}. Choose something else, or add funds.`); }
      return io.send({ text: `{e:swap} Your wallet holds ${amt(b, this.swapDecimals(d.from))} ${esc(this.swapSymbol(d.from))} on ${this.chainName(d.from.chain)}. How much do you want to swap? Tap a share, or type an amount or a share like 37%.`,
        buttons: [[...[25, 50, 100].map(p => ({ label: `${p}%`, data: `sw:p:${p}` })), { label: 'Custom', data: 'sw:p:x' }], [CANCEL]], input: { label: `Amount in ${this.swapSymbol(d.from)}, or a %`, max: 40 } });
    }
    if (s.step === 'to') return io.send({ text: `Swap ${amt(BigInt(d.units), this.swapDecimals(d.from))} ${esc(this.swapSymbol(d.from))} into what? First, which network?`, buttons: [...this.chainButtons('sw:t'), [CANCEL]] });
    if (s.step === 'toAsset') {
      const { rows } = await this.swapAssetButtons(userId, d.to.chain, 'o', { held: false });
      return io.send({ text: `Which coin or token on ${this.chainName(d.to.chain)}? Pick one, or paste a token's address.`, buttons: rows, input: { label: 'Token address', max: 64 } });
    }
    if (s.step === 'review') return this.swapReview(userId, io);
    return undefined;
  };
  P.swapReview = async function (userId, io) {
    const s = this.session(userId), d = s.draft, units = BigInt(d.units);
    if (d.from.chain === SOLANA) await this.needSol(userId);
    else if (d.from.asset && !(await withTimeout(this.providerFor(this.netByKey(d.from.chain)).getBalance(this.swapWallet(userId, d.from.chain).address), 6000).catch(() => 0n))) {
      throw new Error(`Swapping from ${this.chainName(d.from.chain)} needs a little ${this.nativeOf(d.from.chain).symbol} there for the network fee.`);
    }
    let plan;
    try { plan = await this.swapPlan(userId, { from: d.from, to: d.to, units }); }
    catch (e) { s.step = 'toAsset'; throw Object.assign(e, { message: `${friendly(e)} Choose something else, or go back.` }); }
    const outDec = this.swapDecimals(d.to), toSym = esc(this.swapSymbol(d.to)), fromSym = esc(this.swapSymbol(d.from));
    const lines = ['{e:swap} **Review your swap**', '',
      `{e:${chainIcon(d.from.chain)}} Swap **${amt(units, this.swapDecimals(d.from))} ${fromSym}** on ${this.chainName(d.from.chain)}`,
      `{e:${chainIcon(d.to.chain)}} You get about **${amt(BigInt(plan.out), outDec)} ${toSym}** on ${this.chainName(d.to.chain)}${plan.minOut && plan.minOut !== plan.out ? `, at least ${amt(BigInt(plan.minOut), outDec)}` : ''}`,
      `Into your wallet ${esc(this.swapWallet(userId, d.to.chain).label)}`,
      ...(d.to.asset && !(await this.knownAsset(d.to.chain, d.to.asset)) ? [`{e:warning} Elpida does not know this token. Check its address: \`${d.to.asset.address}\``] : []),
      `Includes Elpida's ${SWAP_FEE_BPS / 100}% fee${plan.route.startsWith('relay') || plan.route === 'jup-relay' ? ' and Relay\'s fee' : ''}.`];
    if (plan.route === 'jup-relay' || plan.route === 'jup2') lines.push(`Two steps: first into USDC (about ${dollars(BigInt(plan.mid))}), then into ${toSym}. If the price moves between them, the USDC stays in your cash.`);
    if (plan.kept != null && plan.kept < RELAY_WARN_BPS) lines.push(`{e:warning} About ${((10000 - plan.kept) / 100).toFixed(1)}% of the value goes to fees and price impact.`);
    if (plan.route !== 'jup' && plan.route !== 'jup2') lines.push(`Arrives in ${relayEta(plan.seconds)}`);
    return this.ask(io, userId, { action: 'swap', payload: plan, text: lines.join('\n') });
  };

  P.swapButton = async function (arg, event, io) {
    const { userId } = event, s = this.session(userId), d = s.draft ?? {}, [op, ...rest] = arg.split(':'), v = rest.join(':');
    // From a payout message: swap what was paid (Malik, 28 Dec 2026: stock payouts "be able to swap stocks to native token/usdc").
    if (op === 'r') {
      const row = this.store.payoutRow(userId, Number(v));
      if (!row?.asset) throw new Error('That payout is no longer known. Start a swap with /swap.');
      const asset = row.asset === 'native' ? null : await this.tokenInfo(row.chain, row.asset);
      return this.startSwap(userId, io, { chain: row.chain, asset });
    }
    if (s.flow !== 'swap') return undefined;
    if (op === 'f' && s.step === 'from') {
      if (v !== SOLANA && !this.netByKey(v)) throw new Error('Choose a network from the list.');
      this.mover(v);
      d.from = { chain: v, asset: null }; s.step = 'fromAsset'; return this.swapStep(userId, io);
    }
    if (op === 'a' && s.step === 'fromAsset') {
      if (v === 'other') return io.send({ text: `Paste the token's address on ${this.chainName(d.from.chain)}.`, buttons: [[CANCEL]], input: { label: 'Token address', max: 64 } });
      d.from.asset = v === 'native' ? null : await this.tokenInfo(d.from.chain, v); s.step = 'amount'; return this.swapStep(userId, io);
    }
    if (op === 'p' && v === 'x' && s.step === 'amount') return io.send({ text: `How much ${esc(this.swapSymbol(d.from))} do you want to swap? Send an amount, like ${d.from.asset ? '100' : '0.2'}, or a percent, like 25%.`, input: { label: 'Amount or percent', max: 40 } });
    if (op === 'p' && s.step === 'amount') return this.swapInput(userId, io, `${v}%`);
    if (op === 't' && s.step === 'to') {
      if (v !== SOLANA && !this.netByKey(v)) throw new Error('Choose a network from the list.');
      d.to = { chain: v, asset: null }; s.step = 'toAsset'; return this.swapStep(userId, io);
    }
    if (op === 'o' && s.step === 'toAsset') {
      if (v === 'other') return io.send({ text: `Paste the token's address on ${this.chainName(d.to.chain)}.`, buttons: [[CANCEL]], input: { label: 'Token address', max: 64 } });
      d.to.asset = v === 'native' ? null : await this.tokenInfo(d.to.chain, v); s.step = 'review'; return this.swapStep(userId, io);
    }
    return undefined;
  };
  P.swapInput = async function (userId, io, text) {
    const s = this.session(userId), d = s.draft;
    if (s.step === 'fromAsset' || s.step === 'toAsset') {
      const side = s.step === 'fromAsset' ? d.from : d.to;
      if (!addressKind(text)) throw new Error('Paste a token address, or tap one of the buttons.');
      side.asset = await this.tokenInfo(side.chain, String(text).trim());
      s.step = s.step === 'fromAsset' ? 'amount' : 'review';
      return this.swapStep(userId, io);
    }
    if (s.step === 'amount') {
      const b = await this.swapBalance(userId, d.from), dec = this.swapDecimals(d.from);
      let value;
      if (/%$/.test(String(text).trim())) { const p = parsePercent(text); value = p === 100 ? b : shareOf(b, p); }
      else { try { value = parseNative(text, dec); } catch (e) { throw /decimals/i.test(e.message) ? new Error(`${esc(this.swapSymbol(d.from))} has at most ${dec} decimals.`) : e; } }
      // A network's coin keeps enough behind for the network fees.
      if (!d.from.asset) { const keep = d.from.chain === SOLANA ? SOL_SUGGESTED : CURVE_CASH_GAS_RESERVE; if (value > b - keep) value = b > keep ? b - keep : 0n; }
      if (value <= 0n) throw new Error(d.from.asset ? 'Enter an amount above zero.' : `Keep a little ${this.nativeOf(d.from.chain).symbol} for network fees: that leaves nothing to swap.`);
      if (value > b) throw new Error(`That is more than your wallet holds (${amt(b, dec)} ${esc(this.swapSymbol(d.from))}).`);
      d.units = value.toString(); s.step = 'to';
      return this.swapStep(userId, io);
    }
    return io.send({ text: 'Tap one of the buttons above, or send /cancel.' });
  };

  /* ---------- after Confirm ---------- */
  P.runSwap = async function (userId, io, p) {
    const from = p.from, to = p.to, units = BigInt(p.units), w = this.store.wallet(userId, p.wallet);
    if (!w) throw new Error('That wallet is no longer available.');
    const fromSym = esc(this.swapSymbol(from)), toSym = esc(this.swapSymbol(to)), outDec = this.swapDecimals(to), c = this.cash(), t = this.anyTools(), conn = this.solanaConnection();
    await io.send({ text: `{e:pending} Swapping ${amt(units, this.swapDecimals(from))} ${fromSym} into ${toSym}…` });
    const done = (got, sig, chain) => {
      this.store.audit(userId, 'swap', { from: from.chain, fromAsset: from.asset?.address ?? 'native', to: to.chain, toAsset: to.asset?.address ?? 'native', units: p.units, out: String(got), tx: sig });
      return io.send({ text: `{e:check} Swapped ${amt(units, this.swapDecimals(from))} ${fromSym} for about ${amt(got, outDec)} ${toSym}.\n${this.txLink(chain, sig)}`, buttons: [[{ label: 'Swap again', data: 'go:swap', icon: 'swap' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
    };
    if (p.route === 'jup' || p.route === 'jup2') {
      const keypair = this.wallets.solanaKeypair(userId, w.id), fee = this.outsideFee(SOLANA, SWAP_FEE_BPS);
      if (JSON.stringify(fee) !== JSON.stringify(p.fee)) throw new Error('The fee changed since your review. Nothing was sent; start again.');
      const pay = async (owed, tx) => { if (owed <= 0n) return; try { await this.payCashFee({ userId, connection: conn, keypair, owed, fee, tx, c }); } catch (e) { this.log({ event: 'bot_trade_fee_failed', chain: SOLANA, code: String(e.code ?? e.name ?? 'Error').slice(0, 40) }); this.store.audit(userId, 'trade_fee_unpaid', { chain: SOLANA, owed: owed.toString(), currency: 'USDC', tx }); } };
      const swap = async (inputMint, outputMint, amount) => t.solExecute({ apiKey: this.jupiterKey, keypair, order: await t.solOrder({ apiKey: this.jupiterKey, inputMint, outputMint, amount, slippageBps: p.slippageBps, taker: w.address, fetchImpl: this.fetchImpl }), fetchImpl: this.fetchImpl });
      if (p.route === 'jup' && p.feeOn === 'in') {
        const feeUnits = BigInt(p.feeUnits), o = await t.solOrder({ apiKey: this.jupiterKey, inputMint: USDC_MINT, outputMint: jupMint(to), amount: units - feeUnits, slippageBps: p.slippageBps, taker: w.address, fetchImpl: this.fetchImpl });
        if (o.out * 10000n < BigInt(p.minOut) * BigInt(10000 - p.slippageBps)) throw new Error('The price moved since your review. Nothing was sent; review it again.');
        const r = await t.solExecute({ apiKey: this.jupiterKey, keypair, order: o, fetchImpl: this.fetchImpl });
        await pay(feeUnits, r.signature);
        return done(r.out, r.signature, SOLANA);
      }
      const a = await swap(jupMint(from), USDC_MINT, units), feeUnits = a.out * BigInt(fee.bps) / 10000n;
      await pay(feeUnits, a.signature);
      if (p.route === 'jup') return done(a.out - feeUnits, a.signature, SOLANA);
      // Second step, held to the review in proportion to what the first gave.
      const mid = a.out - feeUnits, planned = BigInt(p.mid) - BigInt(p.feeUnits), o = await t.solOrder({ apiKey: this.jupiterKey, inputMint: USDC_MINT, outputMint: jupMint(to), amount: mid, slippageBps: p.slippageBps, taker: w.address, fetchImpl: this.fetchImpl });
      if (planned > 0n && o.out * planned * 10000n < BigInt(p.minOut) * mid * BigInt(10000 - p.slippageBps)) return this.swapLeftInCash(userId, io, mid, a.signature);
      const b = await t.solExecute({ apiKey: this.jupiterKey, keypair, order: o, fetchImpl: this.fetchImpl });
      return done(b.out, b.signature, SOLANA);
    }
    if (JSON.stringify({ bps: SWAP_FEE_BPS, recipient: this.relayFeeAddress }) !== JSON.stringify(p.fee)) throw new Error('The fee changed since your review. Nothing was sent; start again.');
    if (p.route === 'jup-relay') {
      const keypair = this.wallets.solanaKeypair(userId, w.id);
      const a = await t.solExecute({ apiKey: this.jupiterKey, keypair, order: await t.solOrder({ apiKey: this.jupiterKey, inputMint: jupMint(from), outputMint: USDC_MINT, amount: units, slippageBps: p.slippageBps, taker: w.address, fetchImpl: this.fetchImpl }), fetchImpl: this.fetchImpl });
      let fresh;
      try { fresh = await this.swapPlan(userId, { from: { chain: SOLANA, asset: { address: USDC_MINT, symbol: 'USDC', decimals: USDC_DECIMALS } }, to, units: a.out, keep: true }); }
      catch { return this.swapLeftInCash(userId, io, a.out, a.signature); }
      if (BigInt(fresh.out) * BigInt(p.mid) < BigInt(p.minOut) * a.out) return this.swapLeftInCash(userId, io, a.out, a.signature);
      const hash = await c.sendSolana(conn, keypair, fresh.checked.items, { amount: a.out });
      return this.swapSent(userId, io, p, fresh, hash, SOLANA);
    }
    // One Relay quote, quoted again and held to the review.
    const fresh = await this.swapPlan(userId, { from, to, units, keep: true }), q = fresh.checked;
    if (q.out < BigInt(p.minOut ?? p.out)) throw new Error('The price moved since your review. Nothing was sent; review it again.');
    if (fresh.wallet !== w.id) throw new Error('Your default wallet changed since your review. Nothing was sent; review it again.');
    let hash, origin;
    if (p.route === 'relay-sol') { hash = await c.sendSolana(conn, this.wallets.solanaKeypair(userId, w.id), q.items, { amount: units }); origin = SOLANA; }
    else { const net = this.netByKey(from.chain); hash = await c.sendEvm(this.wallets.evmSigner(userId, w.id, this.providerFor(net)), q.transactions, { progress: text => { io.send({ text }).catch(() => {}); } }); origin = from.chain; }
    return this.swapSent(userId, io, p, fresh, hash, origin);
  };
  /** A Relay step went out: tell the user, then wait for Relay in the background. */
  P.swapSent = async function (userId, io, p, fresh, hash, origin) {
    this.store.audit(userId, 'swap', { from: p.from.chain, fromAsset: p.from.asset?.address ?? 'native', to: p.to.chain, toAsset: p.to.asset?.address ?? 'native', units: p.units, tx: hash, requestId: fresh.requestId });
    await io.send({ text: `{e:pending} Sent. Relay is delivering it now, usually in ${relayEta(fresh.seconds)}. You'll be alerted when it lands.\n${this.txLink(origin, hash)}` });
    this.watchRelay(userId, io, fresh.requestId ?? fresh.checked?.requestId, { kind: 'swap', card: null, units: BigInt(p.units), origin, plan: { ...p, toLabel: `${this.swapSymbol(p.to)} on ${this.chainName(p.to.chain)}` } });
    return undefined;
  };
  /** The second step did not hold to the review: what the first gave stays as cash. */
  P.swapLeftInCash = async function (userId, io, units, sig) {
    this.store.audit(userId, 'swap_left_in_cash', { units: units.toString(), tx: sig });
    return io.send({ text: `{e:warning} The first step went through: you now have about ${dollars(units)} more in cash. The price for the second step moved past your review, so the swap stopped there. Nothing else was sent.\n${this.txLink(SOLANA, sig)}`,
      buttons: [[{ label: 'Swap again', data: 'go:swap', icon: 'swap' }, { label: 'Cash', data: 'cash', icon: 'usdc' }]] });
  };
}
