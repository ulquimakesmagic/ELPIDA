// Payout messages and "Move rewards to cash" (Malik, 28 Dec 2026). Installed onto BotEngine.
//
// - Every payout a keeper sends (the monthly trader airdrop, weekly holder rewards, a token's holder rewards and
//   creator fees, on every network) is told to each bot user whose wallet it paid: "for every payout round user gets
//   notified even for send aswell". The keepers call notifyPayout after each send that went through (server.mjs); it
//   never holds up or fails a payout. Each payment is told once: a keeper that resumes a round does not repeat it.
// - Rewards paid in a network's dollar (USDC, or USDG on Robinhood Chain) land in the user's EVM wallet. "Move rewards
//   to cash" (his pick: "add a button") moves every network's dollars into Solana cash through Relay in one review: each
//   network is quoted, networks that cannot move now are listed with the reason, and each move is quoted again and held
//   to its review when it runs, as a single move from /cash is. Elpida takes its 1% as a Relay app fee ("take the
//   1%"); a single move from /cash stays free.
import { fmt } from './evm-launch.mjs';
import { chainIcon } from './icons.mjs';
import { USDC_MINT, dollars } from './cash.mjs';
import { MOVE_MIN_UNITS } from './cash-flow.mjs';
import { ELPIDA_BOT_FEE_BPS } from './any-token.mjs';

const SOLANA = 'solana';
const WSOL_MINT = 'So11111111111111111111111111111111111111112';
const ZERO = '0x0000000000000000000000000000000000000000';
const esc = s => String(s ?? '').replace(/[*`{}]/g, '');
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms).unref?.())]);
/** What each kind of payout is called in the message. */
export const PAYOUT_KINDS = Object.freeze({
  airdrop: 'Trader airdrop', holder: 'Holder rewards', token: 'Token holder rewards', creator: 'Creator fees', rewards: 'Elpida rewards',
});
/** The most payments one keeper report is matched against at once (a round is pushed in batches). */
export const MAX_PAYMENTS_PER_EVENT = 5000;
export const MOVE_ALL_BUTTON = Object.freeze({ label: 'Move rewards to cash', data: 'cma', icon: 'bridge', style: 'primary' });

const isEvm = a => /^0x[0-9a-fA-F]{40}$/.test(String(a ?? ''));
const isSol = a => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(a ?? ''));

export function installPayouts(Engine) {
  const P = Engine.prototype;

  /** The coin or token a payout was made in: { symbol, decimals, dollar, native } (dollar: it can move into cash). */
  P.payoutAsset = async function (chain, e) {
    const a = String(e.asset ?? '');
    if (chain === SOLANA) {
      if (!a || a === 'native' || a === WSOL_MINT) return { symbol: 'SOL', decimals: 9, native: true };
      if (a === USDC_MINT) return { symbol: 'USDC', decimals: 6, cash: true };
      if (e.symbol && Number.isInteger(e.decimals)) return { symbol: e.symbol, decimals: e.decimals, stock: !!e.stock };
      try { const t = await withTimeout(this.tokenInfo(SOLANA, a), 6000); return { symbol: t.symbol, decimals: t.decimals, stock: !!e.stock }; } catch { return null; }
    }
    const net = this.netByKey(chain); if (!net) return null;
    if (!a || a === 'native' || a.toLowerCase() === ZERO) return { symbol: net.nativeCurrency.symbol, decimals: net.nativeCurrency.decimals ?? 18, native: true };
    const d = this.dollarOf(chain);
    if (d && d.address.toLowerCase() === a.toLowerCase()) return { symbol: d.symbol, decimals: d.decimals, dollar: true };
    const stock = !!e.stock || this.chainStocks(chain).some(x => String(x).toLowerCase() === a.toLowerCase());
    try { const t = await withTimeout(this.tokenInfo(chain, a), 6000); return { symbol: t.symbol, decimals: t.decimals, stock }; } catch { return null; }
  };

  /**
   * One keeper report: { network, kind, round, asset, token?, tx, payments: [{ account, amount }] }. Each bot user it
   * paid gets one message. Returns how many users were told (for tests and the log).
   */
  P.notifyPayout = async function (e) {
    const chain = String(e?.network ?? ''), payments = Array.isArray(e?.payments) ? e.payments.slice(0, MAX_PAYMENTS_PER_EVENT) : [];
    if (!this.deliver || !payments.length || (chain !== SOLANA && !this.netByKey(chain))) return 0;
    const kind = chain === SOLANA ? 'solana' : 'evm', valid = chain === SOLANA ? isSol : isEvm;
    // Whose wallets were paid, and what each got. A system wallet (Elpida's own) is never told.
    const byUser = new Map();
    for (const p of payments) {
      if (!valid(p?.account)) continue;
      let amount; try { amount = BigInt(p.amount); } catch { continue; }
      if (amount <= 0n) continue;
      for (const w of this.store.walletsAt(kind, p.account)) {
        if (String(w.user_id).startsWith('sys:')) continue;
        const key = [chain, e.kind ?? 'rewards', String(e.token ?? ''), String(e.round ?? ''), String(e.asset ?? 'native'), w.address].join('|');
        if (!this.store.firstPayout(key)) continue;
        if (!byUser.has(w.user_id)) byUser.set(w.user_id, []);
        byUser.get(w.user_id).push({ wallet: w, amount });
      }
    }
    if (!byUser.size) return 0;
    const asset = await this.payoutAsset(chain, e);
    if (!asset) { this.log({ event: 'bot_payout_unknown_asset', chain }); return 0; }
    let tokenName = null;
    if (e.token) { try { tokenName = (await withTimeout(this.tokenInfo(chain, e.token), 6000)).symbol; } catch { tokenName = null; } }
    // Dollars per whole unit, for the stats: $1 for a dollar, today's price for a network's coin, unknown for a token.
    const usdPer = asset.dollar || asset.cash ? 1 : asset.native ? await withTimeout(Promise.resolve(this.nativeUsd?.(chain)), 6000).catch(() => null) ?? null : null;
    let told = 0;
    for (const [userId, rows] of byUser) {
      const amount = rows.reduce((x, r) => x + r.amount, 0n);
      const id = this.store.recordPayout({ userId, chain, kind: e.kind ?? 'rewards', symbol: asset.symbol, asset: asset.native ? 'native' : String(e.asset), amount, usd: usdPer == null ? null : Number(amount) / 10 ** asset.decimals * usdPer, tx: e.tx ?? null });
      try { if (await withTimeout(this.deliverAs(userId, 'payouts', this.payoutMessage(userId, chain, e, asset, tokenName, rows, id)), 15_000) !== 'off') told++; }
      catch (err) { this.log({ event: 'bot_payout_notify_failed', code: String(err.code ?? err.name ?? 'Error').slice(0, 40) }); }
      this.store.audit(userId, 'payout_received', { chain, kind: e.kind ?? 'rewards', round: e.round ?? null, asset: e.asset ?? 'native', amount: rows.reduce((x, r) => x + r.amount, 0n).toString(), tx: e.tx ?? null });
    }
    this.log({ event: 'bot_payout_told', chain, kind: e.kind ?? 'rewards', users: told });
    return told;
  };

  /** The message for one user: what was paid, into which wallets, and where it is now. */
  P.payoutMessage = function (userId, chain, e, asset, tokenName, rows, payoutId = null) {
    const total = rows.reduce((x, r) => x + r.amount, 0n), what = PAYOUT_KINDS[e.kind] ?? PAYOUT_KINDS.rewards;
    const d = asset.decimals >= 6 ? 4 : asset.decimals, shown = (v) => { const s = fmt(v, asset.decimals, asset.dollar || asset.cash ? 2 : d); return s === '0' && v > 0n ? fmt(v, asset.decimals, asset.decimals) : s; };
    const from = tokenName ? ` from $${esc(tokenName)}` : '';
    const lines = [`{e:gift} **Elpida paid you: ${what}${from}**`, '', `**${shown(total)} ${esc(asset.symbol)}** on {e:${chainIcon(chain)}} ${this.chainName(chain)}`];
    lines.push(rows.length === 1 ? `To your wallet ${esc(rows[0].wallet.label)}` : `To your wallets ${rows.map(r => `${esc(r.wallet.label)} (${shown(r.amount)})`).join(', ')}`);
    const defSol = chain === SOLANA ? this.wallets.defaultWallet(userId, 'solana') : null;
    const buttons = [];
    if (asset.cash && rows.some(r => r.wallet.address === defSol?.address)) lines.push('It is in your cash now.');
    else if (asset.dollar && this.cashOn() && this.cashReaches(chain)) { lines.push('Move it into your Solana cash in one tap.'); buttons.push([MOVE_ALL_BUTTON]); }
    else if (payoutId != null && this.startSwap) {
      // A coin, a token or a tokenized stock (Malik, 28 Dec 2026: "tokens that pay users out in the stock pair ... be able
      // to swap stocks to native token/usdc and also ... to all supported asset/chain").
      if (asset.stock) lines.push('This is a tokenized stock. Keep it, or swap it into the network\'s coin, USDC cash or anything else.');
      buttons.push([{ label: `Swap ${esc(asset.symbol).slice(0, 10)}`, data: `sw:r:${payoutId}`, icon: 'swap', style: 'primary' }]);
    }
    if (e.tx) lines.push(this.txLink(chain, e.tx));
    buttons.push([{ label: 'Balances', data: 'bal', icon: 'balance' }, { label: 'Home', data: 'menu', icon: 'home' }]);
    return { text: lines.join('\n'), buttons };
  };

  /**
   * The review for moving every network's dollars into cash. Networks that cannot move now (no coin for the network
   * fee, Relay not carrying them, a quote that failed) are listed with the reason and left out.
   */
  P.moveAllReview = async function (userId, io) {
    if (!this.cashOn()) throw new Error('Cash needs Solana, which is not connected on this server right now.');
    const evm = this.wallets.defaultWallet(userId, 'evm');
    const rows = (await this.usdcElsewhere(userId)).filter(r => r.units * 1_000_000n / 10n ** BigInt(r.net.payoutStable.decimals ?? 6) >= MOVE_MIN_UNITS);
    if (!rows.length) throw new Error(`Your EVM wallet ${evm ? esc(evm.label) : ''} holds no rewards to move: no network has at least ${dollars(MOVE_MIN_UNITS)} of USDC or USDG. Rewards paid in other tokens stay in your wallet; sell them from their token card.`.replace('  ', ' '));
    const plans = [], skipped = [];
    await Promise.all(rows.map(async r => {
      const net = r.net, amount = `${fmt(r.units, net.payoutStable.decimals ?? 6, 2)} ${net.payoutStable.symbol}`;
      if (!this.cashReaches(net.key)) { skipped.push({ net, amount, why: 'Relay is not carrying this network right now' }); return; }
      const gas = await withTimeout(this.providerFor(net).getBalance(evm.address), 6000).catch(() => null);
      if (gas == null) { skipped.push({ net, amount, why: 'the network did not answer' }); return; }
      if (gas === 0n) { skipped.push({ net, amount, why: `it needs a little ${net.nativeCurrency.symbol} there for the network fee` }); return; }
      try { plans.push({ net, amount, plan: await this.cashPlan(userId, { kind: 'move', units: r.units, chain: net.key, moveFee: true }) }); }
      catch (e) { skipped.push({ net, amount, why: String(e.message ?? e).replace(/[*`{}]/g, '').replace(/\.$/, '').slice(0, 120) }); }
    }));
    plans.sort((a, b) => a.net.name.localeCompare(b.net.name)); skipped.sort((a, b) => a.net.name.localeCompare(b.net.name));
    const skipLines = skipped.map(s => `{e:${chainIcon(s.net.key)}} ${s.net.name}: ${s.amount} stays, ${s.why}.`);
    if (!plans.length) return io.send({ text: ['{e:warning} None of your rewards can move into cash right now. Nothing was sent.', '', ...skipLines].join('\n'), buttons: [[{ label: 'Cash', data: 'cash', icon: 'usdc' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
    const out = plans.reduce((x, p) => x + BigInt(p.plan.out), 0n), min = plans.reduce((x, p) => x + BigInt(p.plan.minOut ?? p.plan.out), 0n);
    const lines = ['{e:bridge} **Review: move your rewards into cash**', '', ...plans.map(p => `{e:${chainIcon(p.net.key)}} ${p.net.name}: ${p.amount} → about ${dollars(BigInt(p.plan.out))}`), '',
      `You get about **${dollars(out)}** in your Solana cash, at least ${dollars(min)}.`, `Includes Elpida's ${ELPIDA_BOT_FEE_BPS / 100}% fee and Relay's small fee on each network.`];
    if (skipLines.length) lines.push('', '**Not moving now:**', ...skipLines);
    return this.ask(io, userId, { action: 'cashall', payload: { plans: plans.map(p => p.plan) }, text: lines.join('\n') });
  };

  /** Runs each network's move in turn; one that fails is reported and the others still run. */
  P.runMoveAll = async function (userId, io, payload) {
    const failed = [];
    for (const p of payload.plans ?? []) {
      try { await this.runCash(userId, io, p); }
      catch (e) { failed.push(`${this.chainName(p.chain)}: ${String(e.message ?? e).replace(/[*`{}]/g, '').slice(0, 140)}`); }
    }
    if (failed.length) return io.send({ text: ['{e:warning} **Some rewards did not move:**', ...failed, '', 'Nothing was sent from those networks. Try them again from /cash.'].join('\n'), buttons: [[{ label: 'Cash', data: 'cash', icon: 'usdc' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
    return undefined;
  };
}
