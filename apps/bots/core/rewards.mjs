// Referral and cashback (Malik, 22 Dec 2026: "a regular user get's 30% of all referrals fee and 15% cashback on every
// trade"; partners, set only by an admin, get 30% or 50% referral and 20%, 35% or 50% cashback; "Keep the 70% cap";
// "Paid inside each trade but claimed later, balance should be visible and available to claim").
// - Shares are of Elpida's own bot fee on a trade (1% on outside tokens, 0.45% on Elpida's tokens), never of a token's
//   own trading fee, so the creators' and the monthly airdrop's shares are untouched.
// - Cashback goes to the trader, referral to whoever referred them (one level). Together they are capped at the admin's
//   cap (70% unless changed); above it both shrink in proportion.
// - Inside each trade the reward share of the fee goes to Elpida's rewards wallet instead of the treasury, so every
//   balance is already funded. A balance is per network, in that network's coin, and the user claims it from the menu:
//   the rewards wallet sends it to their default wallet, less that transfer's network fee.
// - Trades paid in cash (USDC) earn no rewards yet.
import { randomBytes } from 'node:crypto';
import { fmt, parseNative } from './evm-launch.mjs';
import { chainIcon } from './icons.mjs';
import { SOL_RENT_FLOOR } from './transfers.mjs';

export const DEFAULT_TIER = Object.freeze({ refBps: 3000, cashBps: 1500 });
export const PARTNER_REF_BPS = Object.freeze([3000, 5000]);
export const PARTNER_CASH_BPS = Object.freeze([2000, 3500, 5000]);
export const DEFAULT_REWARD_CAP_BPS = 7000;
/** Elpida's rewards wallet: one EVM address for every EVM network and one Solana address, held like users' wallets. */
export const VAULT_USER = 'sys:rewards';
const GLOBAL = 'sys:global';
/** The smallest claim, in each coin, so a transfer's network fee stays a small part of it. */
export const MIN_CLAIM = Object.freeze({ SOL: '0.01', BNB: '0.005', ETH: '0.002', HYPE: '0.1' });
const SOLANA = 'solana';
const esc = s => String(s ?? '').replace(/[*`{}]/g, '');
const pct = bps => `${bps / 100}%`;

/**
 * The shares of the fee for one trade, in basis points of the fee: the trader's cashback and their referrer's share,
 * together at most `capBps` (both shrink in proportion above it).
 */
export function rewardShares({ cashBps, refBps, capBps }) {
  const sum = cashBps + refBps;
  if (sum <= capBps || sum === 0) return { cashBps, refBps };
  const cash = Math.floor(cashBps * capBps / sum);
  return { cashBps: cash, refBps: Math.floor(refBps * capBps / sum) };
}

export function installRewards(Engine) {
  const P = Engine.prototype;

  P.rewardCap = function () { const v = Number(this.store.settings(GLOBAL).rewardCapBps); return Number.isInteger(v) && v >= 0 && v <= 10000 ? v : DEFAULT_REWARD_CAP_BPS; };
  P.tierOf = function (userId) { return this.store.tier(userId) ?? DEFAULT_TIER; };
  /** Who earns what on this user's trades: { cashBps, refBps, referrer } as shares of the fee, capped. */
  P.rewardPlan = function (userId) {
    const ref = this.store.referrer(userId), referrer = ref && !this.store.banned(ref) ? ref : null;
    const shares = rewardShares({ cashBps: this.tierOf(userId).cashBps, refBps: referrer ? this.tierOf(referrer).refBps : 0, capBps: this.rewardCap() });
    return { ...shares, referrer, totalBps: shares.cashBps + shares.refBps };
  };
  /** The rewards wallet for EVM or Solana, made the first time it is needed. */
  P.rewardVault = function (kind) {
    return this.store.wallets(VAULT_USER, kind)[0] ?? this.wallets.generate(VAULT_USER, kind, 'Elpida rewards');
  };
  /**
   * A KyberSwap fee split for an outside-token trade: the treasury's part and the rewards wallet's part, in whole basis
   * points of the trade (the reward part rounds down). Returns { fee, rewardBps, plan } with fee ready for Kyber.
   */
  P.kyberRewardFee = function (userId, fee) {
    const plan = this.rewardPlan(userId), rewardBps = fee ? Math.floor(fee.bps * plan.totalBps / 10000) : 0;
    if (rewardBps <= 0) return { fee, rewardBps: 0, plan };
    const vault = this.rewardVault('evm').address;
    return { fee: { ...fee, parts: [{ bps: fee.bps - rewardBps, receiver: fee.receiver }, { bps: rewardBps, receiver: vault }] }, rewardBps, plan };
  };
  /** The reward part of a fee already worked out in the coin (Solana trades and Elpida's EVM tokens). */
  P.rewardPart = function (userId, owed) {
    const plan = this.rewardPlan(userId);
    return { plan, reward: owed * BigInt(plan.totalBps) / 10000n };
  };
  /** Books `amount` (what reached the rewards wallet) to the trader's cashback and the referrer's share. */
  P.creditRewards = function (userId, { chain, amount, plan, tx }) {
    if (!(amount > 0n) || !plan.totalBps) return;
    const cash = amount * BigInt(plan.cashBps) / BigInt(plan.totalBps), ref = amount - cash;
    this.store.credit({ userId, chain, kind: 'cash', amount: cash, source: userId, tx });
    if (plan.referrer && ref > 0n) this.store.credit({ userId: plan.referrer, chain, kind: 'ref', amount: ref, source: userId, tx });
  };

  /**
   * Pays a fee worked out in the coin (Solana trades, Elpida's EVM tokens): the treasury's part and the rewards wallet's
   * part, then books the reward. `many(parts)` sends both in one transaction where the network allows it, else `send`.
   * A new Solana rewards wallet below the rent minimum cannot take a small payment, so until it is funded the whole fee
   * goes to the treasury and nothing is booked.
   */
  P.payTradeFee = async function ({ userId, chain, owed, fee, tx, send, many = null }) {
    const { plan, reward } = this.rewardPart(userId, owed);
    let vault = reward > 0n ? this.rewardVault(chain === SOLANA ? 'solana' : 'evm') : null;
    if (vault && chain === SOLANA && await this.mover(SOLANA).belowRent(vault.address, reward).catch(() => true)) { this.log({ event: 'bot_rewards_vault_unfunded', chain }); vault = null; }
    const parts = vault ? [{ to: fee.receiver, value: owed - reward }, { to: vault.address, value: reward }] : [{ to: fee.receiver, value: owed }];
    if (many) { await many(parts.map(x => ({ to: x.to, lamports: x.value }))); if (vault) this.creditRewards(userId, { chain, amount: reward, plan, tx }); return; }
    await send(parts.slice(0, 1));
    if (!vault) return;
    // Sent apart, the reward part can fail on its own: the trader keeps it and nothing is booked.
    try { await send(parts.slice(1)); this.creditRewards(userId, { chain, amount: reward, plan, tx }); }
    catch (e) { this.log({ event: 'bot_reward_unpaid', chain, code: String(e.code ?? e.name ?? 'Error').slice(0, 40) }); this.store.audit(userId, 'reward_unpaid', { chain, reward: reward.toString(), tx }); }
  };
  /** The review's line on what comes back to the trader. */
  P.cashbackLine = function (userId, feeAmount, nat) {
    const plan = this.rewardPlan(userId);
    if (!plan.cashBps || !(feeAmount > 0n)) return null;
    return `{e:gift} Cashback: ${pct(plan.cashBps)} of the fee (about ${fmt(feeAmount * BigInt(plan.cashBps) / 10000n, nat.decimals, 6)} ${nat.symbol}) to claim in /rewards`;
  };

  /* ---------- referral links ---------- */
  P.refCodeOf = function (userId) {
    const have = this.store.refCode(userId);
    if (have) return have;
    for (let i = 0; i < 5; i++) {
      const code = randomBytes(5).toString('base64url').replace(/[-_]/g, '').slice(0, 7).toLowerCase();
      if (code.length >= 6 && !this.store.userByRefCode(code)) return this.store.setRefCode(userId, code);
    }
    throw new Error('Could not make your referral link just now. Try again.');
  };
  P.refLink = function (userId) { return `https://t.me/${this.botUsername || 'ElpidaLaunchBot'}?start=ref_${this.refCodeOf(userId)}`; };
  /**
   * Links a new user to whoever's link they opened. Only once, only before their first trade, never to themselves or to
   * someone they referred. Returns the referrer's id, or null.
   */
  P.bindReferral = function (userId, code) {
    const ref = this.store.userByRefCode(String(code ?? '').toLowerCase());
    if (!ref || ref === userId || this.store.referrer(userId) || this.store.tradeCount(userId) > 0 || this.store.referrer(ref) === userId) return null;
    if (!this.store.setReferrer(userId, ref)) return null;
    this.store.audit(userId, 'referral_joined', { referrer: ref });
    return ref;
  };

  /* ---------- the menu ---------- */
  P.minClaim = function (chain) {
    const nat = this.nativeOf(chain);
    return parseNative(MIN_CLAIM[nat.symbol] ?? MIN_CLAIM.ETH, nat.decimals);
  };
  P.showRewards = async function (userId, io) {
    const tier = this.tierOf(userId), partner = !!this.store.tier(userId), plan = this.rewardPlan(userId);
    const balances = this.store.rewardBalances(userId).filter(b => b.cash + b.ref > 0n);
    const lines = ['{e:gem} **Referral and cashback**', '',
      `${partner ? 'Partner' : 'Your'} rates: ${pct(tier.cashBps)} cashback on your trades, ${pct(tier.refBps)} of the fees from people you refer. Both are shares of Elpida's bot fee.`,
      plan.cashBps < tier.cashBps ? `With your referrer's share, your cashback is ${pct(plan.cashBps)} (rewards on a trade stop at ${pct(this.rewardCap())} of the fee).` : null,
      '', `{e:link} **Your link** (${this.store.referralCount(userId)} joined)`, `\`${this.refLink(userId)}\``, ''];
    const buttons = [];
    if (!balances.length) lines.push('{e:balance} **To claim:** nothing yet. Rewards appear here after each trade.');
    else {
      lines.push('{e:balance} **To claim**');
      for (const b of balances) {
        const nat = this.nativeOf(b.chain), min = this.minClaim(b.chain);
        lines.push(`{e:${chainIcon(b.chain)}} ${this.chainName(b.chain)}: **${fmt(b.available, nat.decimals, 6)} ${nat.symbol}** (cashback ${fmt(b.cash, nat.decimals, 6)}, referral ${fmt(b.ref, nat.decimals, 6)}, claimed ${fmt(b.claimed, nat.decimals, 6)})`);
        if (b.available >= min) buttons.push({ label: `Claim ${nat.symbol}`, data: `rw:c:${b.chain}`, icon: 'withdraw', style: 'success' });
      }
      lines.push('', `Claims start at ${[...new Set(balances.map(b => `${fmt(this.minClaim(b.chain), this.nativeOf(b.chain).decimals)} ${this.nativeOf(b.chain).symbol}`))].join(', ')}. The transfer's network fee comes out of the claim.`);
    }
    const rows = []; for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
    return io.send({ text: lines.filter(l => l !== null).join('\n'), buttons: [...rows, [{ label: 'Refresh', data: 'rw', icon: 'refresh' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
  };
  P.rewardsButton = async function (arg, event, io) {
    const { userId } = event, [op, chain] = String(arg ?? '').split(':');
    if (!op) return this.showRewards(userId, io);
    if (op === 'c') return this.claimReview(userId, io, chain);
    return undefined;
  };

  /* ---------- claims ---------- */
  /** What a claim would send: { amount (from the balance), fee, value (what arrives), to }. */
  P.claimQuote = async function (userId, chain) {
    const b = this.store.rewardBalances(userId).find(r => r.chain === chain);
    if (!b || !(chain === SOLANA || this.netByKey(chain))) throw new Error('Nothing to claim on that network.');
    const nat = this.nativeOf(chain), min = this.minClaim(chain);
    if (b.available < min) throw new Error(`Claims on ${this.chainName(chain)} start at ${fmt(min, nat.decimals)} ${nat.symbol}.`);
    const to = this.wallets.defaultWallet(userId, chain === SOLANA ? 'solana' : 'evm');
    const mover = this.mover(chain), fee = await mover.feePerTransfer() * 12n / 10n;
    if (b.available <= fee * 2n) throw new Error('The network fee is too high for this claim right now. Try again later.');
    const value = b.available - fee;
    if (chain === SOLANA && await mover.belowRent(to.address, value)) throw new Error(`Your Solana wallet needs at least ${fmt(SOL_RENT_FLOOR, 9)} SOL after the claim. Deposit a little SOL first.`);
    return { amount: b.available, fee, value, to };
  };
  P.claimReview = async function (userId, io, chain) {
    const q = await this.claimQuote(userId, chain), nat = this.nativeOf(chain);
    return this.ask(io, userId, { action: 'rclaim', payload: { chain, amount: q.amount.toString() }, text: [`{e:gem} **Claim your rewards on ${this.chainName(chain)}**`, '',
      `Balance: ${fmt(q.amount, nat.decimals, 6)} ${nat.symbol}`, `Network fee: about ${fmt(q.fee, nat.decimals, 6)} ${nat.symbol}`,
      `You get: about **${fmt(q.value, nat.decimals, 6)} ${nat.symbol}**`, `To: ${esc(q.to.label)} \`${q.to.address}\``].join('\n') });
  };
  /** Sends a claim from the rewards wallet. Claims from one rewards wallet go one at a time. */
  P.runClaim = async function (userId, io, p) {
    const chain = p.chain, kind = chain === SOLANA ? 'solana' : 'evm';
    this.claimQueues ??= new Map();
    const run = (this.claimQueues.get(kind) ?? Promise.resolve()).catch(() => {}).then(() => this.sendClaim(userId, io, chain, BigInt(p.amount)));
    this.claimQueues.set(kind, run.catch(() => {}));
    return run;
  };
  P.sendClaim = async function (userId, io, chain, reviewed) {
    const q = await this.claimQuote(userId, chain), nat = this.nativeOf(chain);
    if (q.amount !== reviewed) throw new Error('Your balance changed since the review. Nothing was sent; open the rewards menu again.');
    const vault = this.rewardVault(chain === SOLANA ? 'solana' : 'evm'), mover = this.mover(chain);
    if (await mover.balance(vault.address) < q.amount) {
      this.log({ event: 'bot_rewards_short', chain });
      throw new Error(`Claims on ${this.chainName(chain)} are paused for a moment. Your balance is safe; try again later.`);
    }
    await io.send({ text: '{e:pending} Sending your rewards…' });
    // The whole amount leaves the balance now (the fee is paid from it); a failed transfer gives it back.
    const id = this.store.addClaim({ userId, chain, amount: q.amount, to: q.to.address });
    let hash;
    try { hash = await mover.send(this.signerFor(VAULT_USER, chain, vault.id), q.to.address, q.value); }
    catch (e) { this.store.finishClaim(id, { state: 'failed' }); this.log({ event: 'bot_claim_failed', chain, code: String(e.code ?? e.name ?? 'Error').slice(0, 40) }); throw new Error('The claim did not go through. Your balance is unchanged; try again shortly.'); }
    this.store.finishClaim(id, { state: 'sent', tx: hash });
    this.store.audit(userId, 'reward_claim', { chain, amount: q.amount.toString(), to: q.to.address, tx: hash });
    return io.send({ text: `{e:check} Claimed ${fmt(q.value, nat.decimals, 6)} ${nat.symbol} to ${esc(q.to.label)} on ${this.chainName(chain)}.\n${this.txUrl(chain, hash)}`,
      buttons: [[{ label: 'Rewards', data: 'rw', icon: 'gem' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
  };

  /* ---------- admin ---------- */
  P.adminRewards = async function (userId, io) {
    const owed = this.store.rewardsOwed(), evm = this.store.wallets(VAULT_USER, 'evm')[0], sol = this.store.wallets(VAULT_USER, 'solana')[0];
    const owedLines = [...owed.entries()].filter(([, v]) => v > 0n).map(([chain, v]) => `${this.chainName(chain)}: ${fmt(v, this.nativeOf(chain).decimals, 6)} ${this.nativeOf(chain).symbol}`);
    const partners = this.store.partners().map(p => `${p.userId}: ${pct(p.refBps)} referral, ${pct(p.cashBps)} cashback`);
    return io.send({ text: ['{e:gem} **Referral and cashback**', '',
      `Regular users: ${pct(DEFAULT_TIER.refBps)} referral, ${pct(DEFAULT_TIER.cashBps)} cashback. Cap per trade: **${pct(this.rewardCap())}** of the bot fee.`, '',
      '**Rewards wallet** (keep it for claims only)', `EVM: ${evm ? `\`${evm.address}\`` : 'made at the first reward'}`, `Solana: ${sol ? `\`${sol.address}\`` : 'made at the first reward'}`, '',
      '**Owed to users**', ...(owedLines.length ? owedLines : ['Nothing yet.']), '',
      `**Partners** (${partners.length})`, ...(partners.length ? partners : ['None yet.'])].join('\n'), buttons: [
      [{ label: 'Set partner', data: 'ad:partner', icon: 'gem' }, { label: 'Change cap', data: 'ad:cap', icon: 'settings' }],
      [{ label: 'Admin', data: 'ad:menu', icon: 'shield' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
  };
  /** "50 35" (referral and cashback percents) makes a partner; "off" goes back to the regular rates. */
  P.parsePartnerTier = function (text) {
    const t = String(text ?? '').trim().toLowerCase();
    if (t === 'off' || t === 'regular') return null;
    const m = t.replace(/%/g, '').match(/^(\d{2})[\s,/]+(\d{2})$/);
    const refBps = m ? Number(m[1]) * 100 : NaN, cashBps = m ? Number(m[2]) * 100 : NaN;
    if (!PARTNER_REF_BPS.includes(refBps) || !PARTNER_CASH_BPS.includes(cashBps)) throw new Error('Send the referral and cashback percents, for example 50 35. Referral is 30 or 50; cashback is 20, 35 or 50. Send off for regular rates.');
    return { refBps, cashBps };
  };
  P.parseRewardCap = function (text) {
    const n = Number(String(text ?? '').trim().replace(/%$/, ''));
    if (!Number.isInteger(n) || n < 0 || n > 100) throw new Error('Send a whole percent from 0 to 100, for example 70.');
    return n * 100;
  };
}
