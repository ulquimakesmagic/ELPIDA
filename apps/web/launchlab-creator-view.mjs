// Creator fees for Raydium LaunchLab tokens on the token page (Malik, 15 December 2026: creators claim per token).
// Shown like an EVM V2 token whose creator share goes to one wallet (Malik, 16 December: "exactly as it is on EVM"):
// an Allocations card with the creator wallet at 100%, what it can collect, what it has claimed and a Claim share
// button, plus a "Creator fees" tag beside Share with the lifetime total. The creator's 30% of Elpida's 1% fee counts
// once the keeper's fee sweep has collected it; the creator wallet signs one message to claim this token's fees, and
// the keeper pays them to the creator recorded in the token's pool, each token on its own.
import { h, short, number, errorText, icon, copyButton } from './ui.mjs';
import { keepFresh } from './creator-split.mjs';

/** The text the creator signs; apps/api/launchlab-claims.mjs checks the same text. */
export const creatorClaimMessage = ({ network, mint, signedAt, row = 0 }) => Number(row) === 0
  ? `Elpida: claim my creator fees for token ${mint} on ${network}.\nSigned at ${new Date(signedAt).toISOString()}.\nThe fees are paid to the token's creator wallet.`
  : `Elpida: claim allocation ${Number(row) + 1} of the creator fees for token ${mint} on ${network}.\nSigned at ${new Date(signedAt).toISOString()}.\nThe fees are paid to this allocation's wallet.`;

// Amounts are in the token's quote asset (SOL, or USDC for USDC pairs; the API says which and its decimals).
const assetOf = (token, s) => ({ symbol: s?.asset ?? token?.quoteSymbol ?? 'SOL', decimals: Number(s?.decimals ?? token?.quoteDecimals ?? 9) });
const units = (amount, decimals = 9) => Number(BigInt(amount ?? 0)) / 10 ** decimals;
const big = v => BigInt(v ?? 0);
const usdOf = (token, symbol) => (symbol === 'USDC' ? 1 : Number(token?.usdReference?.usd ?? 0));
/** An amount of the quote asset as dollars (the amount itself in the title), like the EVM allocation rows. */
export function solValue(token, lamports, tag = 'span.split-amount', asset = { symbol: 'SOL', decimals: 9 }) {
  const amount = units(lamports, asset.decimals), usd = usdOf(token, asset.symbol), detail = `${number(amount, 6)} ${asset.symbol}`;
  if (!(usd > 0)) return h(tag, { title: detail }, detail);
  const v = amount * usd;
  return h(tag, { title: detail }, v > 0 && v < 0.01 ? '<$0.01' : `$${number(v, 2)}`);
}

const feesUrl = token => `public/launchlab/creator-fees/${encodeURIComponent(token.address)}`;

export function launchlabCreatorCard(ctx, token) {
  if (!token?.launchlab) return null;
  const network = token.network ?? ctx.wallet?.net?.key;
  const body = h('div.stack'), flow = h('div.stack'), error = h('p.error-text', { role: 'alert' });
  const card = h('section.tk-card.tk-split.tk-alloc', { id: 'allocations', 'aria-label': 'Allocations' },
    h('div.tk-alloc-head', h('h2.tk-h', icon('coins', 'icon-sm'), 'Allocations')), body, flow, error);
  const connected = () => !!ctx.wallet?.address && String(ctx.wallet?.net?.key ?? '') === network;
  let busy = false, last = null, state = null;
  // The rows the keeper pays by: the token's split, or its creator alone (older answers had no rows).
  const rowsOf = s => (Array.isArray(s?.rows) && s.rows.length ? s.rows
    : [{ index: 0, kind: 'wallet', target: s?.creator, wallet: s?.creator, bps: 10_000, claimable: s?.claimable, paid: s?.paid, pending: s?.pending }]);
  const label = r => (r.kind === 'x' ? `@${r.target}` : r.kind === 'domain' ? r.target : r.kind === 'github' ? `github.com/${r.target}` : short(r.target));

  async function claim(s, r) {
    if (busy) return;
    busy = true; error.textContent = '';
    draw(s, 'Sign the claim message in your wallet…');
    try {
      const signedAt = Date.now();
      const signature = await ctx.wallet.signText(creatorClaimMessage({ network, mint: token.address, signedAt, row: r.index }));
      draw(s, 'Sending your fees…');
      last = await ctx.api('launchlab/creator-claim', { network, mint: token.address, wallet: ctx.wallet.address, signedAt, signature, row: r.index });
    } catch (e) { error.textContent = errorText(e); }
    // Not busy any more before redrawing, so the card shows the result (load skips the button while a claim runs).
    busy = false;
    await load();
  }

  /** X, website or GitHub: the owner signs for a payout wallet and proves control; the keeper binds it, once. */
  function verify(r) {
    error.textContent = '';
    flow.replaceChildren(h('p.small.muted', 'Getting a verification request…'));
    (async () => {
      if (!connected()) throw new Error('Connect the Solana wallet that should receive this share.');
      const c = await ctx.api('v2-identity/challenge', { network, vault: token.address, index: r.index, wallet: ctx.wallet.address, token: token.address });
      const sign = () => ctx.wallet.signText(c.message);
      const done = async path => { const r2 = await ctx.api(path, { nonce: c.nonce, signature: await sign() }); flow.replaceChildren(h('p.small', r2.message)); await load(); };
      const step = (text, path, cta) => h('button.btn.btn-primary.btn-sm', { type: 'button', on: { click: () => done(path).catch(e => { error.textContent = errorText(e); }) } }, cta ?? text);
      if (c.kind === 'domain') {
        flow.replaceChildren(h('p.small', `Add this TXT record to ${c.target}'s DNS, then check it. It proves you control the website; the share will pay ${short(ctx.wallet.address)}.`),
          h('dl.kv', h('dt', 'Name'), h('dd', h('span.mono', c.name), ' ', copyButton(c.name, 'Copy')), h('dt', 'Value'), h('dd', h('span.mono', c.txt), ' ', copyButton(c.txt, 'Copy'))),
          step('', 'v2-identity/verify-domain', 'Sign and check DNS'));
      } else if (c.kind === 'github') {
        flow.replaceChildren(h('p.small', c.file ? `Add a file named ${c.file} with this line to ${c.target}'s default branch, then check it.` : `Create a public gist as ${c.target} with this line, then check it.`),
          h('dl.kv', h('dt', 'Line'), h('dd', h('span.mono', c.txt), ' ', copyButton(c.txt, 'Copy'))),
          step('', 'v2-identity/verify-github', 'Sign and check GitHub'));
      } else {
        flow.replaceChildren(h('p.small', `Sign for ${short(ctx.wallet.address)} as the payout wallet, then sign in to X as @${c.target}.`),
          h('button.btn.btn-primary.btn-sm', { type: 'button', on: { click: async () => { try { const r2 = await ctx.api('v2-identity/x-start', { nonce: c.nonce, signature: await sign() }); location.assign(r2.url); } catch (e) { error.textContent = errorText(e); } } } }, 'Sign and continue to X'));
      }
    })().catch(e => { error.textContent = errorText(e); flow.replaceChildren(); });
  }

  function button(s, r) {
    const a = assetOf(token, s);
    if (!r.wallet) {
      const xOff = r.kind === 'x' && ctx.config?.v2Identities?.x === false;
      return h('button.btn.btn-secondary.btn-sm', { type: 'button', disabled: busy || !s.enabled || xOff,
        title: !s.enabled ? 'Verification opens when Elpida\'s fee keeper runs on this network.' : xOff ? 'X sign-in is not set up on this server yet.' : 'Prove you own it and choose the wallet it pays.', on: { click: () => verify(r) } }, 'Verify ownership');
    }
    const own = connected() && ctx.wallet.address === r.wallet;
    const enough = big(r.claimable) >= big(s.minimum);
    const title = !s.enabled ? 'Claims open when Elpida\'s fee keeper runs on this network.'
      : !own ? 'Connect the allocated wallet on this network to claim.'
        : s.unfinished ? 'Your last claim did not finish. Press to complete it.'
          : big(r.claimable) === 0n ? 'Nothing to collect yet.'
            : !enough ? `Claims start at ${number(units(s.minimum, a.decimals), 3)} ${a.symbol}.` : undefined;
    return h('button.btn.btn-secondary.btn-sm', { type: 'button', disabled: busy || !s.enabled || !own || (!s.unfinished && !enough), title,
      on: { click: () => claim(s, r) } }, s.unfinished && own ? 'Finish claim' : 'Claim share');
  }

  /**
   * Share fees with holders (21 Dec 2026): the creator's 30% is paid to holders in rounds, in USDC or SOL, fixed at
   * launch. What has gathered toward the next round, the rules, and the latest rounds.
   */
  function drawHolders(s) {
    const x = s.holders, quote = { symbol: x.quote, decimals: x.quoteDecimals }, gathered = solValue(token, x.gathered, 'strong', quote);
    const date = t => new Date(t * 1000).toISOString().slice(0, 10);
    const rounds = (x.rounds ?? []).map(r => h('li', h('span', `Round ${r.round + 1} · ${date(r.at)}`),
      h('span.split-amounts', r.status === 'paid' ? solValue(token, r.paid, 'span.split-amount', { symbol: r.asset, decimals: r.decimals }) : h('span.muted', r.status === 'sending' ? 'Sending…' : 'Preparing…'),
        h('small.split-claimed', `${r.recipients} holder${r.recipients === 1 ? '' : 's'}`)),
      r.signatures?.[0] && ctx.wallet?.txUrl ? h('a.small', { href: ctx.wallet.txUrl(r.signatures[0]), target: '_blank', rel: 'noopener' }, 'View') : h('span')));
    body.replaceChildren(...[
      h('p.small.muted', `The creator's 30% share goes to this token's holders, paid in ${x.asset}, fixed for good at launch in the token's metadata. Elpida's keeper takes a daily snapshot; a wallet counts once it appears in two, by the smaller balance. Pools, the curve and the creator never qualify.`),
      h('ul.split-list',
        h('li', h('span', 'Gathered for the next round'), h('span.split-amounts', gathered, h('small.split-claimed', `Round at $${number(x.thresholdUsd, 2)}`))),
        h('li', h('span', 'Minimum holding'), h('span.split-amounts', h('span', x.minimumHoldingUsd > 0 ? `$${number(x.minimumHoldingUsd, 2)}` : 'None'),
          x.minimumHolding > 0 ? h('small.split-claimed', `and ${number(x.minimumHolding, 0)} ${token.symbol ?? 'tokens'}`) : null)),
        ...rounds),
      !s.enabled ? h('p.small.muted', 'Rounds run while Elpida\'s fee keeper runs on this network.') : x.snapshots < 2 ? h('p.small.muted', 'Snapshots are starting: the first round can run after the second daily snapshot.') : null,
    ].filter(Boolean));
  }

  function draw(s, note = null) {
    if (s?.holders) return drawHolders(s);
    const a = assetOf(token, s), v = (amount, tag) => solValue(token, amount, tag, a);
    const rows = rowsOf(s), one = rows.length === 1 && rows[0].kind === 'wallet';
    // replaceChildren turns null into the text "null": only real nodes go in.
    const nodes = [
      h('p.small.muted', one ? "The creator's 30% share of every fee goes to this wallet. Connect this wallet to claim."
        : "The creator's 30% share is split between these recipients, fixed for good at launch in the token's metadata. Each wallet claims its own share; X, website and GitHub shares are held until their owners verify."),
      h('ul.split-list', rows.map(r => h('li',
        h('span', { title: r.wallet ?? r.target }, r.kind === 'wallet' ? h('span.mono', label(r)) : label(r),
          r.wallet ? h('span.verified-tick', { title: r.kind === 'wallet' ? (one ? 'The pool\'s creator, fixed at launch' : 'Wallet fixed at launch') : `Verified: pays ${r.wallet}`, 'aria-label': 'Verified' }, icon('badge-check', 'icon-xs')) : null,
          r.kind !== 'wallet' ? h('small.muted', r.wallet ? ` · pays ${short(r.wallet)}` : ' · not verified') : null),
        h('span.split-share', `${number(Number(r.bps ?? 10_000) / 100, 2)}%`),
        h('span.split-amounts', v(r.claimable),
          big(r.paid) > 0n ? h('small.split-claimed', 'Claimed ', v(r.paid, 'span')) : null,
          big(r.pending) > 0n ? h('small.split-claimed', { title: 'Fees from the latest trades count once the keeper\'s fee sweep collects them (about hourly).' }, 'Next sweep +', v(r.pending, 'span')) : null),
        button(s, r)))),
      note ? h('p.small.muted', note) : null,
      last && !note ? h('p.small', 'Sent ', h('strong', `${number(units(last.amount ?? last.lamports, Number(last.decimals ?? a.decimals)), 6)} ${last.asset ?? a.symbol}`), ` to ${short(last.wallet)}. `,
        ctx.wallet?.txUrl ? h('a', { href: ctx.wallet.txUrl(last.signature), target: '_blank', rel: 'noopener' }, 'View transaction') : null) : null,
    ];
    body.replaceChildren(...nodes.filter(Boolean));
  }

  async function load({ quiet = false } = {}) {
    if (quiet && (busy || flow.childElementCount)) return;
    try { state = await ctx.api(feesUrl(token)); }
    catch { if (!quiet && !state) body.replaceChildren(h('p.small.muted', 'Creator fees are unavailable right now.')); return; }
    if (!busy) draw(state);
  }

  load();
  keepFresh(card, load, 30_000);
  return card;
}

/**
 * "Creator fees" beside Share for LaunchLab tokens, like EVM V2 tokens: the lifetime total (claimed, claimable and
 * waiting for the sweep). Pressing it scrolls to the Allocations card.
 */
export function launchlabFeesTag(ctx, token) {
  if (!token?.launchlab) return null;
  const amount = h('span.tk-tag-amount', '…');
  const tag = h('a.tk-tag.tk-tag-claim', { href: `#/token/${token.address}`, hidden: true,
    on: { click: e => { e.preventDefault(); document.getElementById('allocations')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); } } },
  icon('coins', 'icon-xs'), h('span', 'Creator fees'), amount);
  async function load() {
    try {
      const s = await ctx.api(feesUrl(token));
      if (!s?.enabled) { tag.hidden = true; return; }
      const lifetime = big(s.earned) + big(s.pending), a = assetOf(token, s), f = x => `${number(units(x, a.decimals), 6)} ${a.symbol}`;
      amount.textContent = solValue(token, lifetime, 'span', a).textContent;
      tag.title = `Lifetime creator fees: ${f(lifetime)}. Claimed: ${f(s.paid)}; claimable now: ${f(s.claimable)}; waiting for the next fee sweep: ${f(s.pending)}.`;
      tag.hidden = false;
    } catch { /* keep the last value */ }
  }
  load().then(() => keepFresh(tag, load, 30_000));
  return tag;
}

/**
 * A LaunchLab token's creator fees on the Rewards page (16 December 2026: the page showed "0 SOL", the curve's own
 * creator fee, which Elpida sets to zero; the creator's share is the keeper's 30%). What can be claimed now, with the
 * lifetime total in the title; claiming is on the token page, where the creator signs.
 */
export function launchlabRewardFigure(ctx, token) {
  const value = h('strong', '…'), figure = h('div.figure', h('span', 'Claimable now'), value);
  ctx.api(feesUrl(token)).then(s => {
    if (!s?.enabled) { value.textContent = 'Fee keeper not running'; return; }
    const a = assetOf(token, s), f = x => `${number(units(x, a.decimals), 6)} ${a.symbol}`;
    value.replaceChildren(solValue(token, s.claimable, 'span', a));
    figure.title = `Lifetime creator fees: ${f(big(s.earned) + big(s.pending))}. Claimed: ${f(s.paid)}; claimable now: ${f(s.claimable)}; waiting for the next fee sweep: ${f(s.pending)}.`;
  }).catch(() => { value.textContent = 'Unavailable'; });
  return figure;
}
