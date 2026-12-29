// Solana launches inside the shared launch flow (chat bots PR 4): network "Solana" → starting market cap → name →
// ticker → logo → description → links → wallet → first buy (optional) → review → Confirm. The trading fee on LaunchLab
// is fixed (1.25%: 1% for Elpida's 50/30/20 split, 0.25% for Raydium), so there is no fee step. The launch itself runs
// the launch page's LaunchLab code (apps/bots/solana/launch.mjs).
import { shortAddress } from './wallets.mjs';
import { fmt, parseNative } from './evm-launch.mjs';
import { carryUnit } from './numbers.mjs';
const usdShort = n => { const v = Number(n); return carryUnit(v >= 1e6 ? `$${+(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `$${+(v / 1e3).toFixed(1)}K` : `$${v}`); };

export const SOLANA_CHAIN = 'solana';
const esc = s => String(s ?? '').replace(/[*`{}]/g, '');
export const GAS_RESERVE = 50_000_000n; // about 0.05 SOL for the new accounts and fees, as the launch page asks

export function installSolanaLaunch(Engine) {
  const P = Engine.prototype;
  /** Whether Solana launches are offered: a launcher and the network's LaunchLab record. */
  P.solanaLaunchOn = function () { const l = this.solanaLauncher; return !!(l?.net?.launchlab?.platformId && l.connection()); };

  P.solanaLaunchStep = async function (userId, io) {
    const s = this.session(userId), d = s.draft, l = this.solanaLauncher;
    switch (s.step) {
      case 'tier': {
        const tiers = await l.tiers({ net: l.net, connection: l.connection() });
        if (!tiers.length) throw new Error('Solana launches do not fit Raydium\'s limits at today\'s SOL price. Try again later.');
        d.solTiers = tiers.map(t => ({ ...t, feeLamports: String(t.feeLamports) }));
        return io.send({ text: ['Which **starting market cap**?', ...tiers.map(t => `{e:${t.id === 'lowcap' ? 'lowcap' : 'standard'}} ${t.label} start, graduates into a Raydium pool at $${t.graduationUsd.toLocaleString('en-US')}`)].join('\n'), buttons: [tiers.map(t => ({ label: `${usdShort(t.startUsd)} → ${usdShort(t.graduationUsd)}`, data: `lt:${t.id}`, icon: t.id === 'lowcap' ? 'lowcap' : 'standard' })), [{ label: 'Cancel', data: 'cancel', icon: 'cancel' }]] });
      }
      case 'name': return io.send({ text: 'What is the token\'s **name**? (up to 32 characters)', input: { label: 'Token name', max: 32 } });
      case 'fee': s.step = 'wallet'; return this.solanaLaunchStep(userId, io);
      case 'wallet': {
        const list = this.store.wallets(userId, 'solana');
        if (list.length === 1) { d.wallet = list[0].id; s.step = 'buy'; return this.solanaLaunchStep(userId, io); }
        return io.send({ text: 'Launch from which Solana wallet? It pays, makes the first buy and receives your 30% creator share.', buttons: this.walletButtons(userId, 'solana', 'lw') });
      }
      case 'buy': {
        const w = this.store.wallet(userId, d.wallet), bal = await l.connection().getBalance(new (await import('@solana/web3.js')).PublicKey(w.address));
        return io.send({ text: [`How much SOL for your **first buy**? Optional: tap No first buy to skip it. Tap an amount, or send one, or a percent of the wallet like 25%.`, `${esc(w.label)} holds ${fmt(BigInt(bal), 9)} SOL. The launch also needs the $${tierOf(d).feeUsd} launch fee in SOL and about 0.05 SOL for the new accounts.`].join('\n'),
          buttons: [['0', '0.1'].map(v => ({ label: v === '0' ? 'No first buy' : `${v} SOL`, data: `lb:${parseNative(v, 9).toString()}` })), ['0.5', '1'].map(v => ({ label: `${v} SOL`, data: `lb:${parseNative(v, 9).toString()}` })), [{ label: 'Custom', data: 'lb:x', icon: 'edit' }, { label: 'Cancel', data: 'cancel', icon: 'cancel' }]], input: { label: 'First buy in SOL, or a percent', max: 30 } });
      }
      case 'review': return this.solanaLaunchReview(userId, io);
      default: return undefined;
    }
  };

  P.solanaLaunchReview = async function (userId, io) {
    const d = this.session(userId).draft, l = this.solanaLauncher, w = this.store.wallet(userId, d.wallet), t = tierOf(d);
    const { PublicKey } = await import('@solana/web3.js');
    const fee = BigInt(t.feeLamports), buy = BigInt(d.firstBuy), bal = BigInt(await l.connection().getBalance(new PublicKey(w.address)));
    const need = fee + buy + GAS_RESERVE;
    const text = ['{e:launch} **Review your launch**', '', `**${esc(d.name)}** (${esc(d.symbol)}) on {e:solana} Solana, through Raydium LaunchLab`,
      `Starting market cap: ${t.label}, graduates into a Raydium pool at $${t.graduationUsd.toLocaleString('en-US')}`,
      t.tradeFeeBps != null ? `Trading fee: ${t.tradeFeeBps / 100}% (${(t.tradeFeeBps - t.raydiumBps) / 100}% shared 50% traders, 30% you, 20% Elpida; ${t.raydiumBps / 100}% Raydium)` : 'Trading fee: 1.25% (1% shared 50% traders, 30% you, 20% Elpida; 0.25% Raydium)',
      `First buy: ${buy > 0n ? `${fmt(buy, 9)} SOL` : 'none'}`, `Launch fee: ${fmt(fee, 9)} SOL ($${t.feeUsd})`,
      `Total: about ${fmt(fee + buy, 9)} SOL plus about 0.05 SOL for new accounts and fees`, `From: ${esc(w.label)} \`${w.address}\``,
      d.description ? `Description: ${esc(d.description).slice(0, 140)}${d.description.length > 140 ? '…' : ''}` : null,
      ...['twitter', 'telegram', 'discord', 'website'].filter(k => d[k]).map(k => `${k[0].toUpperCase()}${k.slice(1)}: ${d[k]}`),
      '', 'Token details are fixed at launch and cannot be changed afterwards.'].filter(v => v !== null).join('\n');
    const fromCash = this.cashOn?.() && w.address === this.wallets.defaultWallet(userId, 'solana')?.address;
    if (bal < need) return io.send({ text: `${text}\n\nThis wallet holds ${fmt(bal, 9)} SOL, which is not enough. Send more SOL to \`${w.address}\`${fromCash ? ', or pay the rest from your cash' : ''}, then tap Check again.`, buttons: [[{ label: 'Check again', data: 'lreview', icon: 'refresh', style: 'primary' }, { label: 'Cancel', data: 'cancel', icon: 'cancel' }], ...(fromCash ? [[{ label: 'Pay from cash', data: 'cf', icon: 'usdc', style: 'primary' }]] : [])] });
    await this.ask(io, userId, { action: 'launch', payload: { ...d, solTiers: undefined }, text });
  };

  P.runSolanaLaunch = async function (userId, io, d) {
    const l = this.solanaLauncher, w = this.store.wallet(userId, d.wallet);
    if (!w || w.kind !== 'solana') throw new Error('That wallet is no longer available.');
    const keypair = this.wallets.solanaKeypair(userId, w.id), net = l.net;
    const art = { description: d.description ?? '', image: d.image, website: d.website ?? '', twitter: d.twitter ?? '', telegram: d.telegram ?? '', discord: d.discord ?? '', brandingCrop: { image: { x: 0.5, y: 0.5, zoom: 1, rotation: 0 } } };
    const publishMetadata = async details => {
      io.send({ text: 'Pinning your token details to IPFS…' }).catch(() => {});
      const r = await this.publishMetadata(net, { network: net.key, ...art, ...details });
      return typeof r === 'string' ? { uri: r, storage: 'public-ipfs' } : r;
    };
    const result = await l.execute({ net, connection: l.connection(), keypair, body: { name: d.name, symbol: d.symbol, tier: d.tier, firstBuy: fmt(BigInt(d.firstBuy), 9, 9) }, publishMetadata, progress: text => { io.send({ text: `{e:pending} ${text}` }).catch(() => {}); } });
    this.store.recordLaunch({ userId, network: net.key, tier: d.tier, token: result.token, tx: result.hash, name: d.name, symbol: d.symbol });
    // The first buy goes into Positions and PnL like any buy: what the wallet now holds of the new mint.
    if (BigInt(d.firstBuy) > 0n && result.token) {
      try {
        const { PublicKey } = await import('@solana/web3.js');
        const r = await l.connection().getParsedTokenAccountsByOwner(new PublicKey(w.address), { mint: new PublicKey(result.token) });
        const tokens = r.value.reduce((n, a) => n + BigInt(a.account?.data?.parsed?.info?.tokenAmount?.amount ?? 0), 0n);
        if (tokens > 0n) this.store.recordTrade({ userId, network: net.key, token: result.token, wallet: w.address, side: 'buy', native: BigInt(d.firstBuy), tokens, tx: result.hash, usd: await this.tradeUsd(net.key, BigInt(d.firstBuy)).catch(() => null) });
      } catch (e) { this.log({ event: 'bot_launch_buy_unrecorded', chain: net.key, code: String(e.code ?? e.name ?? 'Error').slice(0, 40) }); }
    }
    this.store.audit(userId, 'launch', { network: net.key, tier: d.tier, token: result.token, tx: result.hash, wallet: w.address });
    await io.send({ text: [`{e:launch} **${esc(d.symbol)} is live on Solana.**`, '', `Token: \`${result.token}\``, `[Open the token page](${this.tokenUrl(net, result.token)})`, `{e:receipt} [View on Solscan](https://solscan.io/tx/${result.hash}${net.mainnet ? '' : '?cluster=devnet'})`, '', 'Share it with your community. Your 30% creator share can be claimed on the token page.'].join('\n') });
  };
}

const tierOf = d => d.solTiers?.find(t => t.id === d.tier) ?? (() => { throw new Error('Choose a starting market cap again.'); })();
export { shortAddress };
