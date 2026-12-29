// Referral and cashback (Malik, 22 Dec 2026). Tiers by trading volume ("make each standard user cash back 30% and
// referral as 40% … when $500k volume is achieved by a user they advance to gold … platinum tier of $1m volume … for
// partners admin should be able to help them jumpstart to gold or platinum"), then the rates he chose, cashback/referral:
// "Let's make it 30/30, 40/40 and 55/45". The rates are also settings (admin: Rewards → Change rates).
// "Paid inside each trade but claimed later, balance should be visible and available to claim".
// - Shares are of Elpida's own bot fee on a trade (1% on every token), never of a token's
//   own trading fee, so the creators' and the monthly airdrop's shares are untouched.
// - A user's tier comes from their own lifetime trading volume in dollars, or the tier an admin started them at if that
//   is higher. A promoted user's volume counts on from that tier's threshold ("the remainder volume to be traded to get
//   to next level ... not volume from beginning", 29 Dec 2026). A user who moves up is told, by volume or by an admin.
//   The trader's tier sets their cashback; the referrer's tier sets the referral share (one level).
// - Together the two stop at the admin's cap (100% unless changed);
//   above it both shrink in proportion. A Platinum trader referred by a Platinum user takes the whole fee (55 + 45).
// - Inside each trade the reward share of the fee goes to Elpida's rewards wallet instead of the treasury, so every
//   balance is already funded. A balance is per network, in that network's coin, and the user claims it from the menu:
//   the rewards wallet sends it to their default wallet, less that transfer's network fee.
// - Cash trades (USDC) earn rewards in USDC too (Malik: "Yes, add it"). On Solana the reward part goes to the rewards
//   wallet's USDC account in the fee transaction ("Cash on Solana", claimed to the user's cash). Across chains it is a
//   second Relay app fee to the rewards wallet's EVM address; Relay holds app fees as USDC and pays them out on a claim
//   the owner signs, so a "Cash via Relay" claim is Relay paying the user's EVM wallet straight from that balance.
import { randomBytes, createHash } from 'node:crypto';
import { fmt, parseNative } from './evm-launch.mjs';
import { chainIcon, barIcons } from './icons.mjs';
import { SOL_RENT_FLOOR } from './transfers.mjs';
import { usdcMover } from './cash.mjs';
import { MOVE_ALL_BUTTON } from './payouts.mjs';
import { carryUnit } from './numbers.mjs';

/** The tiers, lowest first: from how many dollars of the user's own trading, and the two shares of the bot fee. */
export const TIER_LEVELS = Object.freeze([
  Object.freeze({ key: 'standard', name: 'Standard', minUsd: 0, cashBps: 3000, refBps: 3000 }),
  Object.freeze({ key: 'gold', name: 'Gold', minUsd: 500_000, cashBps: 4000, refBps: 4000 }),
  Object.freeze({ key: 'platinum', name: 'Platinum', minUsd: 1_000_000, cashBps: 5500, refBps: 4500 }),
]);
export const DEFAULT_REWARD_CAP_BPS = 10000;
/** Elpida's rewards wallet: one EVM address for every EVM network and one Solana address, held like users' wallets. */
export const VAULT_USER = 'sys:rewards';
const GLOBAL = 'sys:global', SHARES = 'sys:shares';
/** The smallest claim, in each coin, so a transfer's network fee stays a small part of it. */
export const MIN_CLAIM = Object.freeze({ SOL: '0.01', BNB: '0.005', ETH: '0.002', HYPE: '0.1', USDC: '1' });
/** Rewards from cash trades: USDC on Solana, and USDC that Relay holds for the rewards wallet. */
export const CASH_SOL = 'cash-sol', CASH_RELAY = 'cash-relay';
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

/** $620K, $1M, $3,200. */
export const usdText = n => { const v = Math.max(0, Number(n) || 0); return carryUnit(v >= 1e9 ? `$${+(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${+(v / 1e6).toFixed(2)}M` : v >= 1e4 ? `$${+(v / 1e3).toFixed(1)}K` : `$${Math.round(v).toLocaleString('en-US')}`); };
/** ▰▰▰▱▱▱▱▱▱▱ for a share from 0 to 1. */
export const progressBar = (frac, cells = 10) => { const n = Math.max(0, Math.min(cells, Math.floor((Number(frac) || 0) * cells))); return '▰'.repeat(n) + '▱'.repeat(cells - n); };
/**
 * A user's tier: the highest level their volume reaches. A user an admin started at a level (`startAt`) counts from that
 * level's threshold plus what they traded since (`sinceUsd`), when that is more than their own volume. Adds { index,
 * volumeUsd, partner (the head start is what gives them this tier), next, toNextUsd, progress } (progress from this
 * level to the next one, 0 to 1; 1 at the top).
 */
export function tierFor(levels, volumeUsd, startAt = null, sinceUsd = 0) {
  const reached = v => levels.reduce((at, l, j) => (v >= l.minUsd ? j : at), 0);
  const start = startAt ? levels.find(l => l.key === startAt) : null;
  const counted = start ? Math.max(volumeUsd, start.minUsd + sinceUsd) : volumeUsd;
  const i = reached(counted), next = levels[i + 1] ?? null;
  return { ...levels[i], index: i, volumeUsd, partner: i > reached(volumeUsd), next, toNextUsd: next ? next.minUsd - counted : 0,
    progress: next ? (counted - levels[i].minUsd) / (next.minUsd - levels[i].minUsd) : 1 };
}

export function installRewards(Engine) {
  const P = Engine.prototype;

  P.rewardCap = function () { const v = Number(this.store.settings(GLOBAL).rewardCapBps); return Number.isInteger(v) && v >= 0 && v <= 10000 ? v : DEFAULT_REWARD_CAP_BPS; };
  /** The tiers with the admin's rates in place of the defaults. */
  P.tierLevels = function () {
    const over = this.store.settings(GLOBAL).tierRates ?? {}, ok = v => Number.isInteger(v) && v >= 0 && v <= 10000;
    return TIER_LEVELS.map(l => { const o = over[l.key] ?? {}; return { ...l, cashBps: ok(o.cashBps) ? o.cashBps : l.cashBps, refBps: ok(o.refBps) ? o.refBps : l.refBps }; });
  };
  P.tierOf = function (userId) {
    const start = this.store.levelStart(userId);
    return tierFor(this.tierLevels(), this.store.volumeUsd(userId), start?.level, start ? this.store.volumeUsd(userId, start.at) : 0);
  };
  /** Compares a user's tier before and after each trade that adds volume. Never holds up or fails the trade. */
  P.watchVolume = function () {
    this.store.onVolume = userId => {
      try { const before = this.tierOf(userId); return () => { this.tellTier(userId, before).catch(() => {}); }; } catch { return null; }
    };
  };
  /** Messages a user whose tier is now above `before`. Returns whether it was sent. */
  P.tellTier = async function (userId, before, { byAdmin = false } = {}) {
    const t = this.tierOf(userId);
    if (t.index <= before.index || !this.deliver || this.store.banned(userId)) return false;
    this.store.audit(userId, 'tier_up', { from: before.key, to: t.key, byAdmin });
    const text = [byAdmin ? `{e:tier${t.key}} **Elpida promoted you to ${t.name}**` : `{e:tier${t.key}} **You reached ${t.name}**`, '',
      `From your next trade: **${pct(t.cashBps)}** cashback and **${pct(t.refBps)}** referral.`,
      t.next ? `{e:tier${t.next.key}} ${usdText(t.toNextUsd)} more reaches **${t.next.name}**.` : 'This is the top tier.'].join('\n');
    try { await this.deliverAs(userId, 'tier', { text, buttons: [[{ label: 'Rewards', data: 'rw', icon: 'gem' }, { label: 'Home', data: 'menu', icon: 'home' }]] }); return true; }
    catch (e) { this.log({ event: 'bot_tier_notify_failed', code: String(e.code ?? e.name ?? 'Error').slice(0, 40) }); return false; }
  };
  /** What a reward balance is held in, and how it is named. */
  P.rewardAsset = function (chain) { return String(chain).startsWith('cash-') ? { symbol: 'USDC', decimals: 6 } : this.nativeOf(chain); };
  P.rewardPlace = function (chain) { return chain === CASH_SOL ? 'Cash on Solana' : chain === CASH_RELAY ? 'Cash via Relay' : this.chainName(chain); };
  P.rewardIcon = function (chain) { return String(chain).startsWith('cash-') ? 'usdc' : chainIcon(chain); };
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
  /** Relay app fees for a cash trade: the treasury's part and the rewards wallet's part, in whole basis points. */
  P.relayRewardFees = function (userId, fee) {
    const plan = this.rewardPlan(userId), rewardBps = Math.floor(fee.bps * plan.totalBps / 10000);
    if (rewardBps <= 0) return null;
    return { appFees: [{ recipient: fee.recipient, fee: String(fee.bps - rewardBps) }, { recipient: this.rewardVault('evm').address, fee: String(rewardBps) }], rewardBps, plan };
  };
  /** The USDC (base units) a Relay cash trade sets aside: of the cash spent, or of the token's dollar value when sold. */
  P.relayReward = function (split, units, inUsd = null) {
    if (!split) return null;
    const base = units != null ? BigInt(units) : Number.isFinite(Number(inUsd)) && Number(inUsd) > 0 ? BigInt(Math.floor(Number(inUsd) * 1e6)) : 0n;
    const amount = base * BigInt(split.rewardBps) / 10000n;
    return amount > 0n ? { units: amount.toString(), plan: split.plan } : null;
  };
  /**
   * Elpida's USDC fee on a Solana cash trade: the treasury's part and the rewards wallet's part in one transaction. The
   * rewards wallet's USDC account must exist (a first USDC deposit opens it); until then the whole fee goes to the
   * treasury, so no user pays to open it.
   */
  P.payCashFee = async function ({ userId, connection, keypair, owed, fee, tx, c }) {
    const { plan, reward } = this.rewardPart(userId, owed);
    const vault = reward > 0n ? this.rewardVault('solana') : null;
    const open = vault && await Promise.resolve().then(() => connection.getAccountInfo(usdcMover(connection).ata(vault.address), 'confirmed')).catch(() => null);
    if (!open) { if (vault) this.log({ event: 'bot_rewards_vault_unfunded', chain: CASH_SOL }); return c.fee({ connection, keypair, to: fee.receiver, units: owed }); }
    const parts = [{ to: fee.receiver, units: owed - reward }, { to: vault.address, units: reward }];
    if (c.feeSplit) await c.feeSplit({ connection, keypair, parts }); else for (const x of parts) await c.fee({ connection, keypair, to: x.to, units: x.units });
    this.creditRewards(userId, { chain: CASH_SOL, amount: reward, plan, tx });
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
  /** The code in the user's link: their @username when they have one nobody else claimed first, else their random code. */
  P.linkCode = function (userId) {
    const u = this.store.username(userId);
    if (u && this.store.userByRefCode(u) === userId) return u.toLowerCase();
    if (u && !this.store.userByRefCode(u) && this.store.addRefAlias(userId, u)) return u.toLowerCase();
    return this.refCodeOf(userId);
  };
  P.refLink = function (userId) { return `https://t.me/${this.botUsername || 'ElpidaLaunchBot'}?start=ref_${this.linkCode(userId)}`; };
  /**
   * A token's share link (Malik, 26 Dec 2026: "Token card should also have share button for buy embedded with user
   * referral code"): t.me/<bot>?start=ref_<code>-<token>, which opens that token's card for whoever taps it and links a
   * new user to the sharer. Telegram allows 64 characters there, too few for an address, so the token is a 10-character
   * code kept server side (the same token always gets the same code).
   */
  P.shareCode = function (chain, address) {
    const code = createHash('sha256').update(`${chain}:${address}`).digest('base64url').replace(/[-_]/g, '').slice(0, 10);
    this.sharedCodes ??= new Set();
    if (!this.sharedCodes.has(code)) {
      const seen = this.store.settings(SHARES)[code];
      if (!seen) this.store.setSetting(SHARES, code, { chain, address });
      this.sharedCodes.add(code);
    }
    return code;
  };
  /** The token a share code stands for, or null. */
  P.sharedToken = function (code) { const t = this.store.settings(SHARES)[code]; return t?.chain && t?.address ? t : null; };
  P.shareLink = function (userId, card) { return `https://t.me/${this.botUsername || 'ElpidaLaunchBot'}?start=ref_${this.linkCode(userId)}-${this.shareCode(card.chain, card.address)}`; };
  /** Telegram's share sheet with the link and a line of text, for a URL button. */
  P.shareUrl = function (userId, card) { return `https://t.me/share/url?url=${encodeURIComponent(this.shareLink(userId, card))}&text=${encodeURIComponent(`Buy $${String(card.symbol ?? '').replace(/[^\w.$-]/g, '').slice(0, 12)} on Elpida`)}`; };
  /**
   * Links a new user to whoever's link they opened. Only once, only before their first trade, never to themselves or to
   * someone they referred. Returns the referrer's id, or null.
   */
  P.bindReferral = function (userId, code) {
    // A code is a link code or an @username; a username nobody has claimed for a link yet is claimed by its owner now.
    let ref = this.store.userByRefCode(String(code ?? '').toLowerCase());
    if (!ref) { const owner = this.store.userByUsername(code); if (owner && this.store.addRefAlias(owner, code)) ref = owner; }
    if (!ref || ref === userId || this.store.referrer(userId) || this.store.tradeCount(userId) > 0 || this.store.referrer(ref) === userId) return null;
    if (!this.store.setReferrer(userId, ref)) return null;
    this.store.audit(userId, 'referral_joined', { referrer: ref });
    return ref;
  };

  /* ---------- the menu ---------- */
  P.minClaim = function (chain) {
    const a = this.rewardAsset(chain);
    return parseNative(MIN_CLAIM[a.symbol] ?? MIN_CLAIM.ETH, a.decimals);
  };
  /** The tier block shared by the rewards screens: the tier, its bar and what the next one needs. */
  P.tierLines = function (t, which = null) {
    const rate = which === 'cash' ? `${pct(t.cashBps)} cashback` : which === 'ref' ? `${pct(t.refBps)} referral` : `${pct(t.cashBps)} cashback, ${pct(t.refBps)} referral`;
    const nextRate = !t.next ? '' : which === 'cash' ? `${pct(t.next.cashBps)} cashback` : which === 'ref' ? `${pct(t.next.refBps)} referral` : `${pct(t.next.cashBps)} cashback, ${pct(t.next.refBps)} referral`;
    // The tier's own icon, and the progress to the next tier as a bar in the pack's pieces (Malik, 28 Dec 2026: "the rewards
    // menu can also be made better with emoji's in terms of indicating tier and progress to next tier").
    return [`{e:tier${t.key}} Tier: **${t.name}**${t.partner ? ' (partner)' : ''}, ${rate}`,
      t.next ? `{e:tier${t.key}} ${barIcons(t.progress, 8)} {e:tier${t.next.key}} ${Math.floor(t.progress * 100)}% to **${t.next.name}**` : `{e:tier${t.key}} ${barIcons(1, 8)} top tier`,
      t.next ? `${usdText(t.volumeUsd)} traded. ${usdText(t.toNextUsd)} more reaches **${t.next.name}**: ${nextRate}.` : `${usdText(t.volumeUsd)} traded. You're at the top tier.`];
  };
  /** Every tier for one kind of reward, the user's own marked. */
  P.tierLadder = function (t, which) {
    // Each tier with its own icon, the user's in bold (Ulquiorra, 29 Dec 2026: "use proper emoji in all menu").
    return this.tierLevels().map((l, i) => `{e:tier${l.key}} ${i === t.index ? '**' : ''}${l.name}${l.minUsd ? ` (${usdText(l.minUsd)})` : ''}: ${pct(which === 'cash' ? l.cashBps : l.refBps)}${i === t.index ? '**' : ''}`);
  };
  /**
   * The Claim buttons, always shown (Ulquiorra, 29 Dec 2026: "i don't see a claim button"): one per balance, green once
   * it can be claimed, or a single one with no balance yet. Pressed too early, claimShort says what is missing.
   */
  P.claimButtons = function (balances) {
    if (!balances.length) return [[{ label: 'Claim', data: 'rw:c', icon: 'withdraw' }]];
    const symbols = balances.map(b => (b.chain === CASH_RELAY ? 'Relay' : this.rewardAsset(b.chain).symbol));
    const buttons = balances.map((b, i) => ({ label: `Claim ${symbols[i]}${symbols.filter(s => s === symbols[i]).length > 1 ? ` (${this.rewardPlace(b.chain).replace(/ Chain$/, '')})` : ''}`,
      data: `rw:c:${b.chain}`, icon: 'withdraw', ...(b.available >= this.minClaim(b.chain) ? { style: 'success' } : {}) }));
    const rows = []; for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
    return rows;
  };
  /** Why a balance is too small to claim yet, or null when it can be claimed. */
  P.claimShort = function (userId, chain) {
    const b = this.store.rewardBalances(userId).find(r => r.chain === chain);
    if (!b || b.available <= 0n) return 'Nothing to claim yet. Cashback and referral rewards are added after each trade.';
    const a = this.rewardAsset(chain), min = this.minClaim(chain);
    // In full, so a balance just under the minimum never reads as the minimum.
    const exact = v => `${fmt(v, a.decimals, a.decimals)} ${a.symbol}`;
    return b.available >= min ? null : `Claims from ${this.rewardPlace(chain)} start at **${exact(min)}**. You have **${exact(b.available)}**, so ${exact(min - b.available)} to go. Your balance stays yours until then.`;
  };
  P.rewardAmount = function (chain, v) { const a = this.rewardAsset(chain); return `${fmt(v, a.decimals, a.symbol === 'USDC' ? 2 : 6)} ${a.symbol}`; };
  /** Rewards home: tier, progress, balances to claim, and the way to the cashback and referral screens. */
  P.showRewards = async function (userId, io) {
    const t = this.tierOf(userId), plan = this.rewardPlan(userId);
    const balances = this.store.rewardBalances(userId).filter(b => b.cash + b.ref > 0n);
    const lines = ['{e:gem} **Rewards**', '', ...this.tierLines(t), 'Both are shares of Elpida\'s bot fee, paid into your balance on every trade.',
      plan.cashBps < t.cashBps ? `With your referrer's share, your cashback is ${pct(plan.cashBps)} (rewards on a trade stop at ${pct(this.rewardCap())} of the fee).` : null, '',
      `{e:link} **Your link** (${this.store.referralCount(userId)} joined)`, `\`${this.refLink(userId)}\``, ''];
    if (!balances.length) lines.push('{e:balance} **To claim:** nothing yet. Rewards appear here after each trade.');
    else {
      lines.push('{e:balance} **To claim**');
      for (const b of balances) lines.push(`{e:${this.rewardIcon(b.chain)}} ${this.rewardPlace(b.chain)}: **${this.rewardAmount(b.chain, b.available)}** (claimed ${this.rewardAmount(b.chain, b.claimed)})`);
      lines.push('', `Claim sends them to your wallet. Claims start at ${[...new Set(balances.map(b => { const a = this.rewardAsset(b.chain); return `${fmt(this.minClaim(b.chain), a.decimals)} ${a.symbol}`; }))].join(', ')}.`);
    }
    if (this.cashOn?.()) lines.push('', 'Move rewards to cash is for airdrops and holder rewards already in your wallet. It does not claim this balance.');
    return io.send({ text: lines.filter(l => l !== null).join('\n'), buttons: [...this.claimButtons(balances),
      [{ label: 'Cashback', data: 'rw:cb', icon: 'gift' }, { label: 'Referral', data: 'rw:rf', icon: 'link' }],
      [{ label: 'Referred', data: 'rwl:0', icon: 'user' }, { label: 'Stats', data: 'stt:all', icon: 'chart' }],
      // Airdrops and holder rewards paid in USDC land in the EVM wallet: one tap moves them into cash (28 Dec 2026).
      ...(this.cashOn?.() ? [[MOVE_ALL_BUTTON]] : []),
      [{ label: 'Refresh', data: 'rw', icon: 'refresh' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
  };
  /** Cashback or referral: the user's share, every tier, progress, and what they earned of that kind. */
  P.showRewardKind = async function (userId, io, which) {
    const t = this.tierOf(userId), cash = which === 'cash';
    const balances = this.store.rewardBalances(userId).filter(b => b.cash + b.ref > 0n);
    const earned = balances.filter(b => (cash ? b.cash : b.ref) > 0n).map(b => `{e:${this.rewardIcon(b.chain)}} ${this.rewardPlace(b.chain)}: **${this.rewardAmount(b.chain, cash ? b.cash : b.ref)}**`);
    const lines = cash
      ? ['{e:gift} **Cashback**', '', `You get **${pct(t.cashBps)}** of Elpida's bot fee back on every trade you make.`]
      : ['{e:link} **Referral**', '', `You get **${pct(t.refBps)}** of Elpida's bot fee on every trade by people you refer.`, '',
        `{e:link} **Your link** (${this.store.referralCount(userId)} joined)`, `\`${this.refLink(userId)}\``];
    lines.push('', ...this.tierLines(t, which), '', ...this.tierLadder(t, which), '',
      `{e:balance} **${cash ? 'Cashback' : 'Referral'} earned**`, ...(earned.length ? earned : ['Nothing yet.']));
    if (balances.length) lines.push('', 'Claim pays out your cashback and referral together.');
    return io.send({ text: lines.join('\n'), buttons: [...this.claimButtons(balances),
      ...(cash ? [] : [[{ label: 'Referred', data: 'rwl:0', icon: 'user' }]]),
      [{ label: 'Refresh', data: cash ? 'rw:cb' : 'rw:rf', icon: 'refresh' }, { label: 'Back to Rewards', data: 'rw', icon: 'back' }]] });
  };
  P.rewardsButton = async function (arg, event, io) {
    const { userId } = event, [op, chain] = String(arg ?? '').split(':');
    if (!op) return this.showRewards(userId, io);
    if (op === 'cb') return this.showRewardKind(userId, io, 'cash');
    if (op === 'rf') return this.showRewardKind(userId, io, 'ref');
    if (op === 'c') return this.claimReview(userId, io, chain);
    return undefined;
  };

  /* ---------- claims ---------- */
  /**
   * What a claim would send: { amount (from the balance), fee, value (about what arrives), to, how, note }.
   * how: 'coin' (the network's coin from the rewards wallet), 'usdc' (USDC on Solana from it), 'relay' (Relay pays).
   */
  P.claimQuote = async function (userId, chain) {
    const b = this.store.rewardBalances(userId).find(r => r.chain === chain);
    if (!b || !(chain === SOLANA || chain === CASH_SOL || chain === CASH_RELAY || this.netByKey(chain))) throw new Error('Nothing to claim there.');
    const a = this.rewardAsset(chain), min = this.minClaim(chain);
    if (b.available < min) throw new Error(`Claims from ${this.rewardPlace(chain)} start at ${fmt(min, a.decimals)} ${a.symbol}.`);
    if (chain === CASH_SOL) {
      const conn = this.solanaConnection(); if (!conn) throw new Error('Solana is not connected on this server right now.');
      const to = this.wallets.defaultWallet(userId, 'solana');
      // Opening a USDC account would cost the rewards wallet rent, so the claim goes to a cash wallet that has one.
      if (!await Promise.resolve().then(() => conn.getAccountInfo(usdcMover(conn).ata(to.address), 'confirmed')).catch(() => null)) throw new Error('Your cash has no USDC account yet. Add a little USDC to cash first, then claim.');
      return { how: 'usdc', amount: b.available, fee: 0n, value: b.available, to, note: 'Elpida pays the network fee.' };
    }
    if (chain === CASH_RELAY) {
      const to = this.wallets.defaultWallet(userId, 'evm'), vault = this.rewardVault('evm');
      const held = (await this.relay().appFeeBalances(vault.address)).filter(x => x.symbol === 'USDC' && x.decimals === 6).sort((x, y) => (y.amount > x.amount ? 1 : -1))[0];
      if (!held || held.amount < b.available) { this.log({ event: 'bot_rewards_short', chain: CASH_RELAY }); throw new Error('Claims from Cash via Relay are paused for a moment. Your balance is safe; try again later.'); }
      if (b.available < held.minimum) throw new Error(`Relay pays out from ${fmt(held.minimum, 6)} USDC.`);
      const net = this.networks.find(n => Number(n.chainId) === held.chainId);
      return { how: 'relay', amount: b.available, fee: 0n, value: b.available, to, held, note: `Relay sends it as USDC on ${net?.name ?? `chain ${held.chainId}`} and takes its network fee from it. Move it to cash from /cash.` };
    }
    const to = this.wallets.defaultWallet(userId, chain === SOLANA ? 'solana' : 'evm');
    const mover = this.mover(chain), fee = await mover.feePerTransfer() * 12n / 10n;
    if (b.available <= fee * 2n) throw new Error('The network fee is too high for this claim right now. Try again later.');
    const value = b.available - fee;
    if (chain === SOLANA && await mover.belowRent(to.address, value)) throw new Error(`Your Solana wallet needs at least ${fmt(SOL_RENT_FLOOR, 9)} SOL after the claim. Deposit a little SOL first.`);
    return { how: 'coin', amount: b.available, fee, value, to, note: 'The network fee comes out of the claim.' };
  };
  P.claimReview = async function (userId, io, chain) {
    const short = this.claimShort(userId, chain);
    if (short) return io.send({ text: `{e:info} ${short}`, notice: true });
    const q = await this.claimQuote(userId, chain), a = this.rewardAsset(chain), d = a.symbol === 'USDC' ? 2 : 6;
    return this.ask(io, userId, { action: 'rclaim', payload: { chain, amount: q.amount.toString() }, text: [`{e:gem} **Claim your rewards: ${this.rewardPlace(chain)}**`, '',
      `Balance: ${fmt(q.amount, a.decimals, d)} ${a.symbol}`, q.fee > 0n ? `Network fee: about ${fmt(q.fee, a.decimals, 6)} ${a.symbol}` : null,
      `You get: about **${fmt(q.value, a.decimals, d)} ${a.symbol}**`, `To: ${esc(q.to.label)} \`${q.to.address}\``, '', q.note].filter(l => l !== null).join('\n') });
  };
  /** Sends a claim from the rewards wallet. Claims from one rewards wallet go one at a time. */
  P.runClaim = async function (userId, io, p) {
    const chain = p.chain, kind = chain === SOLANA || chain === CASH_SOL ? 'solana' : 'evm';
    this.claimQueues ??= new Map();
    const run = (this.claimQueues.get(kind) ?? Promise.resolve()).catch(() => {}).then(() => this.sendClaim(userId, io, chain, BigInt(p.amount)));
    this.claimQueues.set(kind, run.catch(() => {}));
    return run;
  };
  P.sendClaim = async function (userId, io, chain, reviewed) {
    const q = await this.claimQuote(userId, chain), a = this.rewardAsset(chain), d = a.symbol === 'USDC' ? 2 : 6;
    if (q.amount !== reviewed) throw new Error('Your balance changed since the review. Nothing was sent; open the rewards menu again.');
    const vault = this.rewardVault(q.how === 'coin' ? (chain === SOLANA ? 'solana' : 'evm') : q.how === 'usdc' ? 'solana' : 'evm');
    let send;
    if (q.how === 'relay') send = async () => (await this.relay().claimAppFee({ wallet: vault.address, signer: this.wallets.evmSigner(VAULT_USER, vault.id, null), chainId: q.held.chainId, currency: q.held.currency, amount: q.amount, recipient: q.to.address })).requestId;
    else {
      const mover = q.how === 'usdc' ? usdcMover(this.solanaConnection()) : this.mover(chain);
      if (await mover.balance(vault.address) < q.amount || (q.how === 'usdc' && await this.mover(SOLANA).balance(vault.address) < 10_000n)) {
        this.log({ event: 'bot_rewards_short', chain });
        throw new Error(`Claims from ${this.rewardPlace(chain)} are paused for a moment. Your balance is safe; try again later.`);
      }
      const signer = this.signerFor(VAULT_USER, q.how === 'usdc' ? SOLANA : chain, vault.id);
      // USDC goes with the cash tools' transfer (the same one Elpida's USDC fee uses).
      send = q.how === 'usdc' ? () => this.cash().fee({ connection: this.solanaConnection(), keypair: signer, to: q.to.address, units: q.value }) : () => mover.send(signer, q.to.address, q.value);
    }
    await io.send({ text: '{e:pending} Sending your rewards…' });
    // The whole amount leaves the balance now; a failed transfer gives it back.
    const id = this.store.addClaim({ userId, chain, amount: q.amount, to: q.to.address });
    let hash;
    try { hash = await send(); }
    catch (e) { this.store.finishClaim(id, { state: 'failed' }); this.log({ event: 'bot_claim_failed', chain, code: String(e.code ?? e.name ?? 'Error').slice(0, 40) }); throw new Error('The claim did not go through. Your balance is unchanged; try again shortly.'); }
    this.store.finishClaim(id, { state: 'sent', tx: hash });
    this.store.audit(userId, 'reward_claim', { chain, amount: q.amount.toString(), to: q.to.address, tx: hash });
    const buttons = [[{ label: 'Rewards', data: 'rw', icon: 'gem' }, { label: 'Home', data: 'menu', icon: 'home' }]];
    if (q.how === 'relay') return io.send({ text: `{e:check} Relay is paying ${fmt(q.amount, 6, 2)} USDC, less its network fee, to ${esc(q.to.label)}. It usually lands within a few minutes; then move it into cash with the button below.`, buttons: [[MOVE_ALL_BUTTON], ...buttons] });
    const where = q.how === 'usdc' ? SOLANA : chain;
    return io.send({ text: `{e:check} Claimed ${fmt(q.value, a.decimals, d)} ${a.symbol} to ${esc(q.to.label)} (${this.rewardPlace(chain)}).\n${this.txLink(where, hash)}`, buttons });
  };

  /* ---------- admin ---------- */
  P.adminRewards = async function (userId, io) {
    // Made here if they do not exist yet, so the admin can fund the Solana one before the first reward needs it.
    const owed = this.store.rewardsOwed(), evm = this.rewardVault('evm'), sol = this.rewardVault('solana');
    const owedLines = [...owed.entries()].filter(([, v]) => v > 0n).map(([chain, v]) => `${this.rewardPlace(chain)}: ${fmt(v, this.rewardAsset(chain).decimals, 6)} ${this.rewardAsset(chain).symbol}`);
    const levels = this.tierLevels(), nameOf = k => levels.find(l => l.key === k)?.name ?? k;
    const partners = this.store.partners().map(p => `{e:tier${p.level}} ${p.userId}: starts at ${nameOf(p.level)}`);
    return io.send({ text: ['{e:gem} **Referral and cashback**', '',
      '**Tiers** (by each user\'s own trading volume)', ...levels.map(l => `{e:tier${l.key}} ${l.name}${l.minUsd ? ` from ${usdText(l.minUsd)}` : ''}: ${pct(l.cashBps)} cashback, ${pct(l.refBps)} referral`),
      `Cap per trade: **${pct(this.rewardCap())}** of the bot fee.`, '',
      '**Rewards wallet** (keep it for claims only)', `EVM: \`${evm.address}\``, `Solana: \`${sol.address}\``, 'Send the Solana one about 0.01 SOL and 1 USDC once: the SOL opens it and pays the network fee on cash claims, the USDC opens its cash account. Until then Solana rewards go to the treasury.', '',
      '**Owed to users**', ...(owedLines.length ? owedLines : ['Nothing yet.']), '',
      `**Partners** (${partners.length})`, ...(partners.length ? partners : ['None yet.'])].join('\n'), buttons: [
      [{ label: 'Set partner', data: 'ad:partner', icon: 'gem' }, { label: 'Change rates', data: 'ad:rates', icon: 'fee' }],
      [{ label: 'Change cap', data: 'ad:cap', icon: 'settings' }],
      [{ label: 'Admin', data: 'ad:menu', icon: 'shield' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
  };
  /** "gold" or "platinum" starts a partner at that tier; "off" (or "standard") goes back to tiers by volume alone. */
  P.parsePartnerLevel = function (text) {
    const t = String(text ?? '').trim().toLowerCase();
    if (t === 'off' || t === 'regular' || t === 'standard') return null;
    const l = TIER_LEVELS.find(x => x.key === t && x.minUsd > 0);
    if (!l) throw new Error('Send gold or platinum, or off to go back to tiers by volume.');
    return l.key;
  };
  /** "gold 35 45": that tier's cashback and referral percents. */
  P.parseTierRates = function (text) {
    const m = String(text ?? '').trim().toLowerCase().replace(/%/g, '').match(/^([a-z]+)[\s,]+(\d{1,3})[\s,/]+(\d{1,3})$/);
    const l = m && TIER_LEVELS.find(x => x.key === m[1]);
    const cashBps = m ? Number(m[2]) * 100 : NaN, refBps = m ? Number(m[3]) * 100 : NaN;
    if (!l || !(cashBps <= 10000) || !(refBps <= 10000)) throw new Error('Send the tier, its cashback percent and its referral percent, for example gold 35 45.');
    if (cashBps + refBps > 10000) throw new Error('Cashback and referral together can be at most 100% of the fee.');
    return { key: l.key, cashBps, refBps };
  };
  P.parseRewardCap = function (text) {
    const n = Number(String(text ?? '').trim().replace(/%$/, ''));
    if (!Number.isInteger(n) || n < 0 || n > 100) throw new Error('Send a whole percent from 0 to 100, for example 70.');
    return n * 100;
  };
}
