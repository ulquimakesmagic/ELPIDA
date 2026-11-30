// V2 creator splits on the token page: when a V2 token's creator share goes to a split contract (chosen at launch, up
// to 8 wallets, no owner), this card lists each wallet, its fixed share and what it can claim, with a button that
// collects the token's fees from the pool and pays that wallet. Anyone may press it; the money only goes to the wallet.
import { JsonRpcProvider, formatUnits } from '/vendor/ethers.js';
import { h, short, number, errorText, copyButton, icon, usdRate } from './ui.mjs';
import { creatorSplitState, creatorStrategyState, identityAllocationState, allocationKind, creatorWalletState, creatorEarnings } from './v2-launchpad.mjs';

/** How often an allocation card re-reads the chain while it is on screen and the tab is visible. */
export const ALLOCATION_REFRESH_MS = 12_000;
/**
 * Re-runs `load` every few seconds while `card` is in the page and the tab is visible, and right away when the tab comes
 * back, so a recipient's amount follows each trade (Malik, 14 Nov). Stops by itself once the card leaves the page.
 */
export const ALLOCATION_RETRIES = 4, ALLOCATION_RETRY_MS = 2500;
export function keepFresh(card, load, every = ALLOCATION_REFRESH_MS) {
  let timer = null, running = false;
  const tick = async () => {
    timer = null;
    if (!card.isConnected) { document.removeEventListener('visibilitychange', wake); return; }
    if (document.visibilityState === 'visible' && !running) { running = true; try { await load({ quiet: true }); } finally { running = false; } }
    timer = setTimeout(tick, every);
  };
  const wake = () => { if (document.visibilityState === 'visible' && card.isConnected) { clearTimeout(timer); tick(); } };
  document.addEventListener('visibilitychange', wake);
  // The token page announces each new trade it sees: refresh at once instead of waiting for the next tick.
  const onTrade = () => { if (!card.isConnected) { document.removeEventListener('elpida:trade', onTrade); return; } wake(); };
  document.addEventListener('elpida:trade', onTrade);
  timer = setTimeout(tick, every);
}

export function creatorSplitCard(ctx, token) {
  if (token?.deploymentModel !== 'v2-hook' || String(token.network ?? '').startsWith('solana')) return null;
  const net = (ctx.config?.testnets ?? []).find(n => n.key === token.network);
  if (!net) return null;
  const native = token.pair === 'native', decimals = native ? 18 : Number(token.quoteDecimals ?? 18), symbol = native ? net.nativeCurrency?.symbol ?? 'ETH' : token.quoteSymbol;
  const body = h('div.stack'), error = h('p.error-text', { role: 'alert' });
  const card = h('section.tk-card.tk-split.tk-alloc', { hidden: true, 'aria-label': 'Allocations' }, h('div.tk-alloc-head', h('h2.tk-h', icon('coins', 'icon-sm'), 'Allocations')), body, error);
  const provider = () => (ctx.wallet?.net?.key === net.key && ctx.wallet?.provider ? ctx.wallet.provider : new JsonRpcProvider(net.rpcUrl, net.chainId, { staticNetwork: true }));
  let busy = false;
  async function load({ quiet = false } = {}) {
    if (quiet && busy) return;
    let state = null;
    try { state = await creatorSplitState({ provider: provider(), net, token: token.address }); } catch { state = quiet ? undefined : null; }
    if (state === undefined) return;
    if (!state) { card.hidden = true; return; }
    card.hidden = false;
    body.replaceChildren(
      h('p.small.muted', `The creator's 30% share is split between these wallets, fixed for good by contract `, h('span.mono', short(state.vault)), '. Fees still in the pool are collected when a share is paid out.'),
      h('ul.split-list', state.rows.map(r => h('li',
        h('span.mono', { title: r.wallet }, short(r.wallet)), h('span.split-share', `${number(r.bps / 100, 2)}%`),
        amountCell(token, r, decimals, symbol),
        h('button.btn.btn-secondary.btn-sm', { type: 'button', disabled: ctx.mode !== 'testnet', title: ctx.mode !== 'testnet' ? 'Connect a wallet on this network to pay out.' : undefined, on: { click: async () => {
          if (busy) return; busy = true; error.textContent = '';
          try { await ctx.run('claim-creator-split', { token: token.address, wallet: r.wallet }); await load(); } catch (e) { error.textContent = errorText(e); } finally { busy = false; }
        } } }, 'Collect and pay out')))));
  }
  load().then(() => { if (!card.hidden) keepFresh(card, load); });
  return card;
}

const STRATEGY_NAMES = { holders: 'Share fees with holders', paired: 'Buy a reward token for holders', buyback: 'Buy back and vest to holders' };
/** The token's holder strategy (chosen at launch), what has gathered toward its threshold and its latest rounds. */
export function creatorStrategyCard(ctx, token) {
  if (token?.deploymentModel !== 'v2-hook' || String(token.network ?? '').startsWith('solana')) return null;
  const net = (ctx.config?.testnets ?? []).find(n => n.key === token.network);
  if (!net) return null;
  const native = token.pair === 'native', decimals = native ? 18 : Number(token.quoteDecimals ?? 18), symbol = native ? net.nativeCurrency?.symbol ?? 'ETH' : token.quoteSymbol;
  const body = h('div.stack'), card = h('section.tk-card.tk-split', { hidden: true, 'aria-label': 'Creator rewards' }, h('h2.tk-h', 'Creator rewards'), body);
  const provider = () => (ctx.wallet?.net?.key === net.key && ctx.wallet?.provider ? ctx.wallet.provider : new JsonRpcProvider(net.rpcUrl, net.chainId, { staticNetwork: true }));
  (async () => {
    let s = null; try { s = await creatorStrategyState({ provider: provider(), net, token: token.address }); } catch { s = null; }
    if (!s) return;
    card.hidden = false;
    const fmt = (v, d = decimals) => number(Number(formatUnits(v, d)), 6);
    const assetLabel = a => (a === '0x0000000000000000000000000000000000000000' ? net.nativeCurrency?.symbol ?? 'ETH' : a.toLowerCase() === token.address.toLowerCase() ? token.symbol : short(a));
    body.replaceChildren(
      h('dl.kv', h('dt', 'Strategy'), h('dd', STRATEGY_NAMES[s.mode] ?? s.mode),
        h('dt', 'Threshold'), h('dd', s.thresholdUsd ? `$${number(s.thresholdUsd, 2)} at launch (${fmt(s.threshold)} ${symbol})` : `${fmt(s.threshold)} ${symbol}`),
        h('dt', 'Gathered'), h('dd', `${fmt(s.gathered)} ${symbol}`),
        h('dt', 'Minimum holding'), h('dd', s.minimumHoldingUsd ? `$${number(s.minimumHoldingUsd, 2)} of ${token.symbol} at the current price${s.minimumHolding > 0n ? ` and at least ${number(Number(formatUnits(s.minimumHolding, 18)), 2)}` : ''}` : `${number(Number(formatUnits(s.minimumHolding, 18)), 2)} ${token.symbol}`),
        ...(s.mode === 'paired' ? [h('dt', 'Paid in'), h('dd', assetLabel(s.rewardAsset))] : []),
        ...(s.mode === 'buyback' ? [h('dt', 'Vesting'), h('dd', `${number(s.vesting / 86400, 2)} days`)] : []),
        h('dt', 'Rounds paid'), h('dd', String(s.roundCount))),
      s.rounds.length ? h('ul.split-list', s.rounds.map(r => h('li', h('span', `Round ${r.round + 1} · ${r.recipients} holders`), h('span.split-share', `${fmt(r.total, r.asset.toLowerCase() === token.address.toLowerCase() ? 18 : decimals)} ${assetLabel(r.asset)}`),
        h('span.split-amount', r.vesting ? `${number(Number(r.claimed * 10000n / (r.total || 1n)) / 100, 2)}% vested and paid` : 'Paid'), h('span')))) : null,
      h('p.small.muted', 'Fixed at launch in vault ', h('span.mono', short(s.vault)), '. When the threshold is reached, the Elpida keeper pays holders by their balance at that moment (pools and Elpida contracts excluded). Test networks only; not audited.'));
  })();
  return card;
}

/**
 * Wallet, X and website allocations: each row's share and what it can claim. A wallet row (or a verified X account or
 * website) is paid with "Collect and pay out". An unverified X or website row shows "Verify ownership": the owner signs
 * for a payout wallet, then proves control (a DNS TXT record, or X sign-in), and the Elpida keeper binds that wallet.
 */
export function identityAllocationCard(ctx, token) {
  if (token?.deploymentModel !== 'v2-hook' || String(token.network ?? '').startsWith('solana')) return null;
  const net = (ctx.config?.testnets ?? []).find(n => n.key === token.network);
  if (!net) return null;
  const native = token.pair === 'native', decimals = native ? 18 : Number(token.quoteDecimals ?? 18), symbol = native ? net.nativeCurrency?.symbol ?? 'ETH' : token.quoteSymbol;
  const body = h('div.stack'), flow = h('div.stack'), error = h('p.error-text', { role: 'alert' });
  const card = h('section.tk-card.tk-split.tk-alloc', { hidden: true, id: 'allocations', 'aria-label': 'Allocations' }, h('div.tk-alloc-head', h('h2.tk-h', icon('coins', 'icon-sm'), 'Allocations'), h('a.text-link.small', { href: claimHref(token) }, 'How to claim')), body, flow, error);
  const provider = () => (ctx.wallet?.net?.key === net.key && ctx.wallet?.provider ? ctx.wallet.provider : new JsonRpcProvider(net.rpcUrl, net.chainId, { staticNetwork: true }));
  const connected = () => ctx.mode === 'testnet' && ctx.wallet?.net?.key === net.key && !!ctx.wallet?.address;
  let busy = false, vault = null;
  const act = async fn => { if (busy) return; busy = true; error.textContent = ''; try { await fn(); } catch (e) { error.textContent = errorText(e); } finally { busy = false; } };
  const name = r => (r.kind === 'x' ? `@${r.target}` : r.kind === 'domain' ? r.target : r.kind === 'github' ? `GitHub ${r.target}` : short(r.wallet));
  function verify(r) {
    flow.replaceChildren(h('p.small.muted', 'Getting a verification request…'));
    act(async () => {
      if (!connected()) throw new Error(`Connect the wallet that should receive this share, on ${net.name}.`);
      const c = await ctx.api('v2-identity/challenge', { network: net.key, vault, index: r.index, wallet: ctx.wallet.address, token: token.address });
      const sign = async () => ctx.wallet.signer.signMessage(c.message);
      if (c.kind === 'domain') {
        flow.replaceChildren(h('p.small', `Add this TXT record to ${c.target}'s DNS, then check it. It proves you control the website; the share will pay ${short(ctx.wallet.address)}.`),
          h('dl.kv', h('dt', 'Name'), h('dd', h('span.mono', c.name), ' ', copyButton(c.name, 'Copy')), h('dt', 'Value'), h('dd', h('span.mono', c.txt), ' ', copyButton(c.txt, 'Copy'))),
          h('button.btn.btn-primary.btn-sm', { type: 'button', on: { click: () => act(async () => { const r2 = await ctx.api('v2-identity/verify-domain', { nonce: c.nonce, signature: await sign() }); flow.replaceChildren(h('p.small', r2.message)); await load(); }) } }, 'Sign and check DNS'));
      } else if (c.kind === 'github') {
        // A repository: a file on its default branch. An account: a public gist. Either proves control of the GitHub target.
        flow.replaceChildren(h('p.small', c.file
            ? [`Add a file named `, h('span.mono', c.file), ` to the default branch of `, h('a.text-link', { href: c.url, target: '_blank', rel: 'noopener noreferrer' }, c.target), ` with this line, then check it. It proves you can push to the repository; the share will pay ${short(ctx.wallet.address)}.`]
            : [`Signed in to GitHub as ${c.target}, create a public gist at `, h('a.text-link', { href: c.url, target: '_blank', rel: 'noopener noreferrer' }, 'gist.github.com'), ` containing this line, then check it. It proves you own the account; the share will pay ${short(ctx.wallet.address)}.`]),
          h('dl.kv', h('dt', 'Line'), h('dd', h('span.mono', c.txt), ' ', copyButton(c.txt, 'Copy'))),
          h('button.btn.btn-primary.btn-sm', { type: 'button', on: { click: () => act(async () => { const r2 = await ctx.api('v2-identity/verify-github', { nonce: c.nonce, signature: await sign() }); flow.replaceChildren(h('p.small', r2.message)); await load(); }) } }, 'Sign and check GitHub'));
      } else {
        flow.replaceChildren(h('p.small', `Sign for ${short(ctx.wallet.address)} as the payout wallet, then sign in to X as @${c.target}.`),
          h('button.btn.btn-primary.btn-sm', { type: 'button', on: { click: () => act(async () => { const r2 = await ctx.api('v2-identity/x-start', { nonce: c.nonce, signature: await sign() }); location.assign(r2.url); }) } }, 'Sign and continue to X'));
      }
    }).then(() => { if (error.textContent) flow.replaceChildren(); });
  }
  async function load({ quiet = false } = {}) {
    if (quiet && (busy || flow.childElementCount)) return;
    let state = null;
    try { state = await identityAllocationState({ provider: provider(), net, token: token.address }); } catch { state = quiet ? undefined : null; }
    if (state === undefined) return;
    if (!state) { card.hidden = true; return; }
    card.hidden = false; vault = state.vault;
    body.replaceChildren(
      h('p.small.muted', 'The creator\'s 30% share is split between these recipients, fixed for good by contract ', h('span.mono', short(state.vault)), '. X, website and GitHub shares are held until their owners verify.'),
      h('ul.split-list', state.rows.map(r => h('li',
        // A blue tick once the recipient is settled: a wallet row (fixed at launch), or an X account or website whose owner
        // proved control and bound a payout wallet.
        h('span', { title: r.wallet ?? '' }, name(r), r.wallet ? h('span.verified-tick', { title: r.kind === 'wallet' ? 'Wallet fixed at launch' : `Verified: pays ${r.wallet}`, 'aria-label': 'Verified' }, icon('badge-check', 'icon-xs')) : null,
          r.kind !== 'wallet' ? h('small.muted', r.wallet ? ` · pays ${short(r.wallet)}` : ' · not verified') : null),
        h('span.split-share', `${number(r.bps / 100, 2)}%`),
        amountCell(token, r, decimals, symbol),
        r.wallet ? h('button.btn.btn-secondary.btn-sm', { type: 'button', disabled: ctx.mode !== 'testnet', on: { click: () => act(async () => { await ctx.run('claim-identity-row', { token: token.address, index: r.index }); await load(); }) } }, 'Collect and pay out')
          : h('button.btn.btn-secondary.btn-sm', { type: 'button', disabled: r.kind === 'x' && !ctx.config?.v2Identities?.x, title: r.kind === 'x' && !ctx.config?.v2Identities?.x ? 'X sign-in is not set up on this server yet.' : undefined, on: { click: () => verify(r) } }, 'Verify ownership')))));
  }
  load().then(() => { if (!card.hidden) keepFresh(card, load); });
  return card;
}

/**
 * A V2 token whose creator share goes to one wallet: the same Allocations card, one row at 100%, with what the hook has
 * earned for it so far (Malik, 14 Nov: replace the "Creator fees" panel with just the allocation).
 */
export function creatorWalletCard(ctx, token) {
  const net = v2Evm(ctx, token); if (!net) return null;
  const native = token.pair === 'native', decimals = native ? 18 : Number(token.quoteDecimals ?? 18), symbol = native ? net.nativeCurrency?.symbol ?? 'ETH' : token.quoteSymbol;
  const body = h('div.stack'), error = h('p.error-text', { role: 'alert' });
  const card = h('section.tk-card.tk-split.tk-alloc', { hidden: true, 'aria-label': 'Allocations' }, h('div.tk-alloc-head', h('h2.tk-h', icon('coins', 'icon-sm'), 'Allocations')), body, error);
  const provider = () => (ctx.wallet?.net?.key === net.key && ctx.wallet?.provider ? ctx.wallet.provider : new JsonRpcProvider(net.rpcUrl, net.chainId, { staticNetwork: true }));
  let busy = false, fresh = false, retries = 0;
  // A failed read is not "no allocation": right after a trade the wallet's RPC is often busy, and hiding the card then
  // made it vanish after a sell (Malik, 30 Nov). Retry a few times; only a definite "no creator wallet" hides it.
  async function load({ quiet = false } = {}) {
    if (quiet && busy) return;
    let state;
    try { state = await creatorWalletState({ provider: provider(), net, token: token.address }); }
    catch {
      if (!quiet && !fresh && retries < ALLOCATION_RETRIES && card.isConnected !== false) { retries++; setTimeout(() => { if (card.isConnected) load(); }, ALLOCATION_RETRY_MS * retries); }
      return;
    }
    if (!state) { card.hidden = true; return; }
    card.hidden = false;
    if (!fresh) { fresh = true; keepFresh(card, load); }
    const r = state.rows[0];
    body.replaceChildren(
      h('p.small.muted', "The creator's 30% share of every fee goes to this wallet. Anyone can collect it; it is only ever paid to this wallet."),
      h('ul.split-list', h('li',
        h('span', { title: r.wallet }, h('span.mono', short(r.wallet)), h('span.verified-tick', { title: 'Wallet fixed at launch', 'aria-label': 'Verified' }, icon('badge-check', 'icon-xs'))),
        h('span.split-share', '100%'),
        amountCell(token, r, decimals, symbol),
        h('button.btn.btn-secondary.btn-sm', { type: 'button', disabled: ctx.mode !== 'testnet' || r.claimable === 0n, title: ctx.mode !== 'testnet' ? 'Connect a wallet on this network to pay out.' : r.claimable === 0n ? 'Nothing to collect yet.' : undefined, on: { click: async () => {
          if (busy) return; busy = true; error.textContent = '';
          try { await ctx.run('claim-v2-creator', { token: token.address }); await load(); } catch (e) { error.textContent = errorText(e); } finally { busy = false; }
        } } }, 'Collect and pay out'))));
  }
  load();
  return card;
}

const claimHref = token => `#/rewards?claim=${encodeURIComponent(token.address)}&network=${encodeURIComponent(token.network ?? '')}`;
const v2Evm = (ctx, token) => token?.deploymentModel === 'v2-hook' && !String(token.network ?? '').startsWith('solana') && (ctx.config?.testnets ?? []).find(n => n.key === token.network);

/**
 * "Claim fees" beside Share on the token page, for V2 tokens whose creator share goes to other wallets, X accounts or
 * websites (Malik, 11 Nov). Hidden until the creator vault is read; it leads to the token's claim page in Rewards.
 */
export function claimFeesTag(ctx, token) {
  const net = v2Evm(ctx, token); if (!net) return null;
  const native = token.pair === 'native', decimals = native ? 18 : Number(token.quoteDecimals ?? 18), symbol = native ? net.nativeCurrency?.symbol ?? 'ETH' : token.quoteSymbol;
  // Every V2 token shows its lifetime creator fees beside the coins icon (Malik, 14 Nov), refreshed with each trade.
  // Tokens that share the creator fee also link to their claim page.
  const amount = h('span.tk-tag-amount', '…'), label = h('span', 'Creator fees');
  const tag = h('a.tk-tag.tk-tag-claim', { href: claimHref(token), hidden: true }, icon('coins', 'icon-xs'), label, amount);
  const provider = () => (ctx.wallet?.net?.key === net.key && ctx.wallet?.provider ? ctx.wallet.provider : new JsonRpcProvider(net.rpcUrl, net.chainId, { staticNetwork: true }));
  let kind;
  async function load() {
    try {
      if (kind === undefined) kind = await allocationKind({ provider: provider(), net, token: token.address }).catch(() => null);
      const e = await creatorEarnings({ provider: provider(), net, token: token.address });
      if (!e) { tag.hidden = true; return; }
      const fmt = v => claimableUsd(token, v, decimals, symbol).textContent;
      amount.textContent = fmt(e.earned);
      tag.title = `Lifetime creator fees: ${fmt(e.earned)}. Already sent out of the pool: ${fmt(e.paid)}; waiting to be collected: ${fmt(e.owed)}.${kind ? ' Recipients claim on the linked page.' : ''}`;
      label.textContent = kind ? 'Claim fees ·' : 'Creator fees';
      if (!kind) { tag.removeAttribute('href'); tag.setAttribute('role', 'note'); }
      tag.hidden = false;
    } catch { /* keep the last value */ }
  }
  load().then(() => keepFresh(tag, load));
  return tag;
}

/**
 * The claim page in Rewards (#/rewards?claim=<token>&network=<key>): who shares this token's creator fees and how each
 * recipient claims. A wallet recipient connects that wallet and collects; an X account or website owner connects the
 * wallet to be paid, signs, and proves ownership (X sign-in, or a DNS TXT record); after that anyone can pay it out.
 */
export function allocationClaimView(ctx, { address, network, xResult = null }) {
  const token = (ctx.state?.tokens ?? []).find(t => t.address.toLowerCase() === String(address).toLowerCase() && (!network || !t.network || t.network === network));
  if (!token) return h('section.panel.claim-view', h('h1', 'Claim creator fees'), h('p.muted', 'That token is not in the list yet. Check the link, or open it from the token page.'), h('a.btn.btn-secondary', { href: '#/' }, 'Explore tokens'));
  const net = v2Evm(ctx, token);
  const connected = ctx.mode === 'testnet' && ctx.wallet?.address && ctx.wallet?.net?.key === token.network;
  const steps = [
    ['wallet', 'A wallet', 'Connect that wallet and press Collect and pay out. Anyone may press it; the money only goes to the wallet named in the allocation.'],
    ['brand-x', 'An X account', 'Connect the wallet you want paid, press Verify ownership, sign, then sign in to X as that account. Once verified, the share pays that wallet for good.'],
    ['globe', 'A website', 'Connect the wallet you want paid, press Verify ownership, and add the TXT record it shows to the website\'s DNS. Once verified, the share pays that wallet for good.'],
  ];
  return h('section.stack.claim-view',
    xResult ? xResultBanner(xResult) : null,
    h('a.back-link', { href: `#/token/${token.address}?network=${encodeURIComponent(token.network ?? '')}` }, icon('arrow-left', 'icon-sm'), `$${token.symbol}`),
    h('div.panel.stack',
      h('h1', `Claim $${token.symbol} creator fees`),
      h('p.muted', 'The creator of this token shares their 30% of every trading fee with the recipients below, fixed for good at launch. Find your row and claim.'),
      !connected ? h('p.small', icon('info', 'icon-xs'), ` Connect your wallet on ${net?.name ?? 'the token\'s network'} to claim or verify.`) : null,
      h('ul.claim-steps', steps.map(([i, t, d]) => h('li', icon(i, 'icon-sm'), h('div', h('strong', t), h('p.small.muted', d)))))),
    net ? creatorSplitCard(ctx, token) : null,
    net ? identityAllocationCard(ctx, token) : h('p.muted', 'Claims for this token are not available here.'));
}

/**
 * What a recipient can claim, in dollars (Malik, 11 Nov: USD, not the pair asset), from the token's price reference.
 * The amount in the pair asset stays in the tooltip; without a fresh price the cell says so rather than guess.
 */
/** What a row can collect now and, under it, what it has already been paid (Malik, 14 Nov). */
export function amountCell(token, r, decimals, symbol) {
  return h('span.split-amounts', claimableUsd(token, r.claimable, decimals, symbol),
    r.claimed !== undefined ? h('small.split-claimed', 'Claimed ', claimableUsd(token, r.claimed, decimals, symbol)) : null);
}
export function claimableUsd(token, amount, decimals, symbol) {
  const units = Number(formatUnits(amount ?? 0n, decimals)), rate = usdRate(token), detail = `${number(units, 6)} ${symbol}`;
  if (rate === null || !Number.isFinite(rate)) return h('span.split-amount.muted', { title: detail }, units > 0 ? 'Awaiting a price' : '$0');
  const usd = units * rate;
  return h('span.split-amount', { title: detail }, usd > 0 && usd < 0.01 ? '<$0.01' : `$${number(usd, 2)}`);
}

/**
 * The X sign-in result, in the app (Malik, 11 Nov: a proper page instead of plain text). Verified: the handle, the
 * wallet its share now pays, and the blue tick. Failed: X's reason and what to try. All text, never markup.
 */
export function xResultBanner(r) {
  return r.ok
    ? h('div.x-result.x-result-ok', { role: 'status' },
      h('span.x-result-icon', icon('brand-x', 'icon-sm')),
      h('div', h('strong', `@${r.handle} verified`, h('span.verified-tick', { 'aria-label': 'Verified' }, icon('badge-check', 'icon-xs'))),
        h('p.small.muted', r.wallet ? `Its share of the creator fees now pays ${short(r.wallet)}, for good. Press Collect and pay out below to send what it has earned so far.` : 'Its share now pays the wallet you signed with.')))
    : h('div.x-result.x-result-failed', { role: 'alert' },
      h('span.x-result-icon', icon('brand-x', 'icon-sm')),
      h('div', h('strong', 'X verification did not finish'), h('p.small.muted', r.reason || 'X did not confirm the account.'),
        h('p.small.muted', 'Sign in to X as the account named in the allocation, then press Verify ownership again.')));
}

/** The result page when the sign-in did not start from a token's claim page. */
export function xResultView(r) {
  return h('section.stack.claim-view', h('div.panel.stack', h('h1', 'X verification'), xResultBanner(r),
    h('div.row', h('a.btn.btn-primary', { href: '#/rewards' }, 'Go to Rewards'), h('a.btn.btn-secondary', { href: '#/' }, 'Explore tokens'))));
}
