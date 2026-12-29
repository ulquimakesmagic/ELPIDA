// Profiles and the wallets a card trades with (Malik, 26 Dec 2026: "token/trade card should have profile/wallet button
// for user to be able to choose one wallet or multi wallet to trade ... lets work on profiles aswell as shown in cove";
// on several wallets: "we do both but make it an option in multi wallet for user to choose either split amidst or same
// amount on each").
// - A profile is a named set of the user's wallets. Main holds every wallet and cannot be removed. The active profile
//   decides which wallets the card counts and trades with. Positions are the profile's own: the trades of its wallets and
//   what they hold (Malik, 26 Dec 2026: "Separate per profile"); Main, which holds every wallet, shows them all. Stats,
//   rewards and referrals cover the whole account.
// - In each profile, the user picks the wallets a card trades with, per network kind (Solana, EVM). With nothing picked in
//   Main, a trade runs as before: the default wallet, or the first wallet with enough. One picked wallet trades alone.
// - Several picked wallets: a buy runs once per wallet, either splitting the amount between them (Split the total) or
//   spending the amount from each (Same amount each). A sale sells the same share from each picked wallet that holds the
//   token. Each wallet's trade is its own transaction; one that fails does not stop the others.
// Kept in bot_settings under `profiles`: { active, list: [{ id, name, wallets: null | [ids], pick: { solana, evm }, spend }] }.
import { fmt } from './evm-launch.mjs';
import { chainIcon } from './icons.mjs';
import { shareOf } from './tokens.mjs';

const SOLANA = 'solana';
export const MAX_PROFILES = 10, PROFILE_NAME_MAX = 20;
export const SPEND = Object.freeze({ split: 'Split the total', each: 'Same amount each' });
const SOL_FEE_RESERVE = 5_000_000n, EVM_FEE_RESERVE = 3n * 10n ** 14n;
const esc = s => String(s ?? '').replace(/[*`{}[\]_]/g, '');
const MAIN = Object.freeze({ id: 'main', name: 'Main', wallets: null, pick: {}, spend: 'split' });
const kindOf = chain => (chain === SOLANA ? 'solana' : 'evm');
const within = (p, ms) => Promise.race([Promise.resolve(p).catch(() => null), new Promise(r => { const t = setTimeout(() => r(null), ms); t.unref?.(); })]);

export function installProfiles(Engine) {
  const P = Engine.prototype;

  /* ---------- the stored profiles ---------- */
  P.profilesOf = function (userId) {
    const raw = this.store.settings(userId).profiles ?? {}, list = Array.isArray(raw.list) ? raw.list.filter(p => p?.id && p.id !== 'main') : [];
    const main = { ...MAIN, ...(Array.isArray(raw.list) ? raw.list.find(p => p?.id === 'main') : null), wallets: null, name: 'Main' };
    const all = [main, ...list];
    return { list: all, active: all.find(p => p.id === raw.active) ?? main };
  };
  P.saveProfiles = function (userId, { list, active }) { this.store.setSetting(userId, 'profiles', { active: active.id ?? active, list }); };
  P.changeProfile = function (userId, id, change) {
    const ps = this.profilesOf(userId), list = ps.list.map(p => (p.id === id ? { ...p, ...change(p) } : p));
    this.saveProfiles(userId, { list, active: ps.active.id });
    return list.find(p => p.id === id);
  };
  P.activeProfile = function (userId) { return this.profilesOf(userId).active; };
  /** The active profile's wallets of one kind, the account's default first; the default alone when the profile has none. */
  P.profileWallets = function (userId, kind, profile = this.activeProfile(userId)) {
    const def = this.wallets.defaultWallet(userId, kind), all = [def, ...this.store.wallets(userId, kind).filter(w => w.id !== def.id)];
    if (!profile.wallets) return all;
    const mine = all.filter(w => profile.wallets.includes(w.id));
    return mine.length ? mine : [def];
  };
  /** A token's trades made from the active profile's wallets (all of them in Main): its positions are the profile's own. */
  P.profileTrades = function (userId, network, token, profile = this.activeProfile(userId)) {
    const all = this.store.trades(userId, network, token);
    if (!profile.wallets) return all;
    const mine = new Set(['solana', 'evm'].flatMap(k => this.profileWallets(userId, k, profile)).map(w => String(w.address).toLowerCase()));
    return all.filter(t => mine.has(String(t.wallet).toLowerCase()));
  };
  /**
   * The wallets a card trades with, first one first. `.chosen` is true when the user picked them (or uses a profile other
   * than Main); false means nothing was picked, and a trade finds its wallet as before.
   */
  P.pickedWallets = function (userId, kind, profile = this.activeProfile(userId)) {
    const mine = this.profileWallets(userId, kind, profile), ids = profile.pick?.[kind];
    const picked = Array.isArray(ids) ? mine.filter(w => ids.includes(w.id)) : [];
    const out = picked.length ? picked : [mine[0]];
    out.chosen = picked.length > 0 || profile.id !== 'main';
    return out;
  };

  /* ---------- the card's wallet screen ---------- */
  /** The card's row: the active profile and the wallets it trades with. */
  P.walletRow = function (userId, card, id) {
    const profile = this.activeProfile(userId), n = this.pickedWallets(userId, kindOf(card.chain), profile).length;
    return [{ label: `Active: ${profile.name}`.slice(0, 24), data: 'prf', icon: 'user' }, { label: n > 1 ? `Wallets (${n})` : 'Wallet (1)', data: `wc:${id}`, icon: 'wallets' }];
  };
  /** wc:<card>[:t:<wallet> | :p | :a | :s]: pick wallets, Primary wallet only, all wallets, spend type. */
  P.walletChooser = async function (userId, io, arg) {
    const [id, op, value] = String(arg ?? '').split(':'), card = this.cardOf(userId, id), kind = kindOf(card.chain), profile = this.activeProfile(userId);
    const mine = this.profileWallets(userId, kind, profile), current = this.pickedWallets(userId, kind, profile).map(w => w.id);
    if (op === 't') {
      const w = mine.find(x => x.id === Number(value)); if (!w) throw new Error('That wallet is not in this profile.');
      const next = current.includes(w.id) ? current.filter(x => x !== w.id) : [...current, w.id];
      this.changeProfile(userId, profile.id, p => ({ pick: { ...p.pick, [kind]: next.length ? next : [mine[0].id] } }));
    } else if (op === 'p') this.changeProfile(userId, profile.id, p => ({ pick: { ...p.pick, [kind]: [mine[0].id] } }));
    else if (op === 'a') this.changeProfile(userId, profile.id, p => ({ pick: { ...p.pick, [kind]: mine.map(w => w.id) } }));
    else if (op === 's') this.changeProfile(userId, profile.id, p => ({ spend: p.spend === 'each' ? 'split' : 'each' }));
    const now = this.activeProfile(userId), picked = this.pickedWallets(userId, kind, now).map(w => w.id), nat = this.nativeOf(card.chain);
    const read = this.balanceReader(card, 'buy'), coins = await Promise.all(mine.map(w => within(read(w), 4_000)));
    const total = mine.reduce((a, w, i) => (picked.includes(w.id) && coins[i] != null ? a + coins[i] : a), 0n);
    const n = picked.length, example = n > 1 ? (now.spend === 'each' ? `A 1 ${nat.symbol} buy spends 1 ${nat.symbol} from each, ${n} ${nat.symbol} in all.` : `A 1 ${nat.symbol} buy spends ${+(1 / n).toFixed(4)} ${nat.symbol} from each.`) : null;
    const text = [`{e:wallets} **Choose which wallets you'd like to trade with**`, '',
      `{e:user} Profile: **${esc(now.name)}**`,
      `{e:swap} Spend type: **${SPEND[now.spend === 'each' ? 'each' : 'split']}**`,
      ...(example ? [example] : []),
      `{e:check} **${n}/${mine.length}** wallets selected`,
      `{e:${chainIcon(card.chain)}} Deployable (selected): **${fmt(total, nat.decimals, 4)} ${nat.symbol}**`, '',
      'A sale sells the same share from each selected wallet that holds the token.'].join('\n');
    return io.send({ text, buttons: [
      [{ label: `Spend: ${SPEND[now.spend === 'each' ? 'each' : 'split']}`, data: `wc:${id}:s`, icon: 'swap' }],
      ...mine.map((w, i) => [{ label: `${picked.includes(w.id) ? '✓ ' : ''}${w.label}: ${coins[i] == null ? '?' : fmt(coins[i], nat.decimals, 4)} ${nat.symbol}`.slice(0, 60), data: `wc:${id}:t:${w.id}`, ...(picked.includes(w.id) ? { style: 'primary' } : {}) }]),
      [{ label: 'Primary wallet only', data: `wc:${id}:p` }, { label: 'All wallets', data: `wc:${id}:a` }],
      [{ label: `$${esc(card.symbol)} card`.slice(0, 24), data: `xr:${id}`, icon: 'refresh' }, { label: 'Profiles', data: 'prf', icon: 'user' }]] });
  };

  /* ---------- trading from several wallets ---------- */
  /**
   * The review of one trade per picked wallet. Buy: { amount } (split or spent from each) or { pct } of each one's coin;
   * sell: { pct } of each holding, or { units } in all, taken from each in proportion to what it holds.
   */
  P.multiReview = async function (userId, io, id, side, { amount = null, pct = null, units: want = null }) {
    const card = this.cardOf(userId, id), kind = kindOf(card.chain), nat = this.nativeOf(card.chain), profile = this.activeProfile(userId);
    const wallets = this.pickedWallets(userId, kind, profile), slippageBps = this.slippageOf(userId), n = BigInt(wallets.length);
    const read = this.balanceReader(card, side), have = await Promise.all(wallets.map(w => within(read(w), 6_000)));
    const share = side === 'buy' && pct != null, held = have.reduce((a, b) => a + (b ?? 0n), 0n);
    const each = side === 'buy' && !share ? (profile.spend === 'each' ? amount : amount / n) : null;
    if (each !== null && each <= 0n) throw new Error('That amount is too small to split.');
    const reserve = card.chain === SOLANA ? SOL_FEE_RESERVE : EVM_FEE_RESERVE, legs = [], skipped = [];
    wallets.forEach((w, i) => {
      const b = have[i];
      if (share) { const v = b ? this.spendable(card.chain, b, pct) : 0n; if (v > 0n) legs.push({ wallet: w.id, amount: v.toString() }); else skipped.push(`${esc(w.label)}: ${b == null ? 'could not be read' : `has ${fmt(b, nat.decimals, 4)} ${nat.symbol}`}`); }
      else if (side === 'buy') { if (b != null && b >= each + reserve) legs.push({ wallet: w.id, amount: each.toString() }); else skipped.push(`${esc(w.label)}: ${b == null ? 'could not be read' : `has ${fmt(b, nat.decimals, 4)} ${nat.symbol}`}`); }
      else { const units = !b ? 0n : want != null ? b * want / held : shareOf(b, pct); if (units > 0n) legs.push({ wallet: w.id, amount: units.toString() }); else skipped.push(`${esc(w.label)}: ${b == null ? 'could not be read' : `holds no $${esc(card.symbol)}`}`); }
    });
    if (!legs.length) throw new Error(side === 'buy' ? `None of the selected wallets has ${share ? nat.symbol : `${fmt(each, nat.decimals)} ${nat.symbol}`} ${share ? 'beyond' : 'plus'} the network fee.` : `None of the selected wallets holds $${esc(card.symbol)}.`);
    const total = legs.reduce((a, l) => a + BigInt(l.amount), 0n), { out, fee } = await this.cardQuote(card, side, side === 'buy' && !share ? BigInt(legs[0].amount) : total, slippageBps);
    const label = w => esc(this.store.wallet(userId, w)?.label ?? 'wallet');
    const lines = [`{e:${side}} **Review your ${side} from ${legs.length} wallet${legs.length === 1 ? '' : 's'}**`, '',
      share ? `Spend ${pct}% of the ${nat.symbol} in each, ${fmt(total, nat.decimals)} ${nat.symbol} in all, on $${esc(card.symbol)} on ${this.chainName(card.chain)}`
        : side === 'buy' ? `Spend ${fmt(BigInt(legs[0].amount), nat.decimals)} ${nat.symbol} from each, ${fmt(total, nat.decimals)} ${nat.symbol} in all, on $${esc(card.symbol)} on ${this.chainName(card.chain)}`
        : want != null ? `Sell ${fmt(total, card.decimals, 2)} $${esc(card.symbol)} in all, from each wallet in proportion to what it holds, on ${this.chainName(card.chain)}`
          : `Sell ${pct}% of $${esc(card.symbol)} from each wallet, ${fmt(total, card.decimals, 2)} in all, on ${this.chainName(card.chain)}`,
      side === 'buy' ? `You get about ${fmt(out, card.decimals, 2)} $${esc(card.symbol)} in ${share ? 'all' : 'each wallet'}` : `You get about ${fmt(out, nat.decimals, 6)} ${nat.symbol} in all`,
      ...legs.map(l => `{e:wallets} ${label(l.wallet)}: ${side === 'buy' ? `${fmt(BigInt(l.amount), nat.decimals)} ${nat.symbol}` : `${fmt(BigInt(l.amount), card.decimals, 2)} $${esc(card.symbol)}`}`),
      ...(skipped.length ? ['', `Left out: ${skipped.join('; ')}.`] : []),
      '', 'Each wallet trades in its own transaction.'];
    return this.ask(io, userId, { action: 'xmulti', payload: { card: { ...card, dex: null }, side, legs, slippageBps, fee }, text: lines.join('\n') });
  };
  /** Runs the reviewed trades one wallet after another; one that fails is reported and the others still run. */
  P.runMultiTrade = async function (userId, io, p) {
    const done = [], failed = [];
    for (const leg of p.legs) {
      const w = this.store.wallet(userId, leg.wallet);
      try { await this.runCardTrade(userId, io, { card: p.card, side: p.side, amount: leg.amount, wallet: leg.wallet, slippageBps: p.slippageBps, fee: p.fee }); done.push(w?.label ?? 'wallet'); }
      catch (e) { failed.push(`${esc(w?.label ?? 'wallet')}: ${String(e.message ?? e).slice(0, 120)}`); this.log({ event: 'bot_multi_trade_leg_failed', code: String(e.code ?? e.name ?? 'Error').slice(0, 40) }); }
    }
    const id = this.keepCard(userId, p.card);
    return io.send({ text: [`{e:${failed.length ? 'warning' : 'check'}} ${p.side === 'buy' ? 'Bought' : 'Sold'} from ${done.length} of ${p.legs.length} wallets.`, ...(failed.length ? ['', ...failed.map(f => `{e:failed} ${f}`)] : [])].join('\n'),
      buttons: [[{ label: 'Token', data: `xr:${id}`, icon: 'refresh' }, { label: 'Positions', data: 'go:positions', icon: 'positions' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
  };

  /* ---------- /profiles ---------- */
  /** prf, prf:use:<id>, prf:edit:<id>, prf:w:<id>:<wallet>, prf:new, prf:del:<id>. */
  P.profilesButton = async function (arg, event, io) {
    const { userId } = event, [op, id, value] = String(arg ?? '').split(':'), ps = this.profilesOf(userId), p = ps.list.find(x => x.id === id);
    if (op === 'use' && p) { this.saveProfiles(userId, { list: ps.list, active: p.id }); return this.showProfiles(userId, io, `{e:check} Trading with **${esc(p.name)}** now.`); }
    if (op === 'edit' && p) return this.showProfile(userId, io, p.id);
    if (op === 'w' && p && p.id !== 'main') {
      const w = this.store.wallet(userId, value); if (!w) throw new Error('Wallet not found.');
      this.changeProfile(userId, p.id, x => { const ids = x.wallets ?? []; return { wallets: ids.includes(w.id) ? ids.filter(i => i !== w.id) : [...ids, w.id] }; });
      return this.showProfile(userId, io, p.id);
    }
    if (op === 'del' && p && p.id !== 'main') {
      this.saveProfiles(userId, { list: ps.list.filter(x => x.id !== p.id), active: ps.active.id === p.id ? 'main' : ps.active.id });
      return this.showProfiles(userId, io, `{e:check} Removed the ${esc(p.name)} profile. Its wallets are still in Main.`);
    }
    if (op === 'new') {
      if (ps.list.length >= MAX_PROFILES) throw new Error(`You can have up to ${MAX_PROFILES} profiles.`);
      const s = this.session(userId); s.flow = 'profile'; s.step = 'name'; s.draft = {};
      return io.send({ text: `{e:user} What should the new profile be called? Up to ${PROFILE_NAME_MAX} characters.`, input: { label: 'Profile name', max: PROFILE_NAME_MAX } });
    }
    return this.showProfiles(userId, io);
  };
  P.profileInput = async function (userId, io, text) {
    const name = String(text ?? '').replace(/[*`{}[\]_<>\n\r]/g, '').trim().slice(0, PROFILE_NAME_MAX), s = this.session(userId);
    if (!name) throw new Error('Send a name for the profile.');
    const ps = this.profilesOf(userId);
    if (ps.list.length >= MAX_PROFILES) throw new Error(`You can have up to ${MAX_PROFILES} profiles.`);
    if (ps.list.some(p => p.name.toLowerCase() === name.toLowerCase())) throw new Error('You already have a profile with that name.');
    const id = `p${this.now().toString(36)}`;
    this.saveProfiles(userId, { list: [...ps.list, { id, name, wallets: [], pick: {}, spend: 'split' }], active: ps.active.id });
    s.flow = null; s.step = null;
    return this.showProfile(userId, io, id, `{e:check} Made **${esc(name)}**. Tap the wallets it should hold.`);
  };
  P.showProfiles = async function (userId, io, note = null) {
    const { list, active } = this.profilesOf(userId);
    const count = p => ['solana', 'evm'].reduce((a, k) => a + (p.wallets ? this.store.wallets(userId, k).filter(w => p.wallets.includes(w.id)).length : this.store.wallets(userId, k).length), 0);
    const text = [...(note ? [note, ''] : []), '{e:user} **Profiles**', '',
      ...list.map((p, i) => `${i + 1}. **${esc(p.name)}**${p.id === active.id ? ' {e:check}' : ''} · ${count(p)} wallet${count(p) === 1 ? '' : 's'} · ${SPEND[p.spend === 'each' ? 'each' : 'split']}`), '',
      'A profile is its own set of wallets to trade with, with its own positions, picked wallets and spend type. Main holds every wallet and shows every position. Stats, rewards and referrals cover your whole account.'].join('\n');
    return io.send({ text, buttons: [
      ...list.map(p => [{ label: `${p.name}${p.id === active.id ? ' ✓' : ''}`.slice(0, 24), data: `prf:use:${p.id}`, ...(p.id === active.id ? { style: 'primary' } : {}) }, { label: 'Edit', data: `prf:edit:${p.id}`, icon: 'settings' }]),
      [{ label: 'New profile', data: 'prf:new', icon: 'plus' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
  };
  P.showProfile = async function (userId, io, id, note = null) {
    const p = this.profilesOf(userId).list.find(x => x.id === id); if (!p) return this.showProfiles(userId, io);
    const all = ['solana', 'evm'].flatMap(k => this.store.wallets(userId, k).map(w => ({ ...w, k })));
    const inIt = w => !p.wallets || p.wallets.includes(w.id);
    const text = [...(note ? [note, ''] : []), `{e:user} **${esc(p.name)}**`, '',
      p.id === 'main' ? 'Main holds every wallet you have. New wallets join it by themselves.' : 'Tap a wallet to add it to this profile or take it out. A network with no wallet here trades from your default wallet.',
      `${all.filter(inIt).length} of ${all.length} wallets in this profile.`].join('\n');
    return io.send({ text, buttons: [
      ...(p.id === 'main' ? [] : all.map(w => [{ label: `${inIt(w) ? '✓ ' : ''}${w.label} · ${w.k === 'solana' ? 'Solana' : 'EVM'}`.slice(0, 60), data: `prf:w:${p.id}:${w.id}`, ...(inIt(w) ? { style: 'primary' } : {}) }])),
      [{ label: 'Use this profile', data: `prf:use:${p.id}`, icon: 'check', style: 'success' }, ...(p.id === 'main' ? [] : [{ label: 'Remove', data: `prf:del:${p.id}`, icon: 'cancel', style: 'danger' }])],
      [{ label: 'Profiles', data: 'prf', icon: 'user' }, { label: 'Home', data: 'menu', icon: 'home' }]] });
  };
}
