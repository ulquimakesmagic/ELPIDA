// Creator fees for Raydium LaunchLab tokens on the token page (Malik, 15 December 2026: creators claim per token).
// Shown like an EVM V2 token whose creator share goes to one wallet (Malik, 16 December: "exactly as it is on EVM"):
// an Allocations card with the creator wallet at 100%, what it can collect, what it has claimed and a Claim share
// button, plus a "Creator fees" tag beside Share with the lifetime total. The creator's 30% of Elpida's 1% fee counts
// once the keeper's fee sweep has collected it; the creator wallet signs one message to claim this token's fees, and
// the keeper pays them to the creator recorded in the token's pool, each token on its own.
import { h, short, number, errorText, icon } from './ui.mjs';
import { keepFresh } from './creator-split.mjs';

/** The text the creator signs; apps/api/launchlab-claims.mjs checks the same text. */
export const creatorClaimMessage = ({ network, mint, signedAt }) =>
  `Elpida: claim my creator fees for token ${mint} on ${network}.\nSigned at ${new Date(signedAt).toISOString()}.\nThe fees are paid to the token's creator wallet.`;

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
  const body = h('div.stack'), error = h('p.error-text', { role: 'alert' });
  const card = h('section.tk-card.tk-split.tk-alloc', { id: 'allocations', 'aria-label': 'Allocations' },
    h('div.tk-alloc-head', h('h2.tk-h', icon('coins', 'icon-sm'), 'Allocations')), body, error);
  const mine = s => !!ctx.wallet?.address && ctx.wallet.address === s.creator && String(ctx.wallet?.net?.key ?? '') === network;
  let busy = false, last = null, state = null;

  async function claim(s) {
    if (busy) return;
    busy = true; error.textContent = '';
    draw(s, 'Sign the claim message in your wallet…');
    try {
      const signedAt = Date.now();
      const signature = await ctx.wallet.signText(creatorClaimMessage({ network, mint: token.address, signedAt }));
      draw(s, 'Sending your fees…');
      last = await ctx.api('launchlab/creator-claim', { network, mint: token.address, wallet: ctx.wallet.address, signedAt, signature });
    } catch (e) { error.textContent = errorText(e); }
    // Not busy any more before redrawing, so the card shows the result (load skips the button while a claim runs).
    busy = false;
    await load();
  }

  function button(s) {
    const a = assetOf(token, s);
    const enough = big(s.claimable) >= big(s.minimum), own = mine(s);
    const title = !s.enabled ? 'Claims open when Elpida\'s fee keeper runs on this network.'
      : !own ? 'Connect the allocated wallet on this network to claim.'
        : s.unfinished ? 'Your last claim did not finish. Press to complete it.'
          : big(s.claimable) === 0n ? 'Nothing to collect yet.'
            : !enough ? `Claims start at ${number(units(s.minimum, a.decimals), 3)} ${a.symbol}.` : undefined;
    return h('button.btn.btn-secondary.btn-sm', { type: 'button', disabled: busy || !s.enabled || !own || (!s.unfinished && !enough), title,
      on: { click: () => claim(s) } }, s.unfinished && own ? 'Finish claim' : 'Claim share');
  }

  function draw(s, note = null) {
    const a = assetOf(token, s), v = (amount, tag) => solValue(token, amount, tag, a);
    // replaceChildren turns null into the text "null": only real nodes go in.
    const nodes = [
      h('p.small.muted', "The creator's 30% share of every fee goes to this wallet. Connect this wallet to claim."),
      h('ul.split-list', h('li',
        h('span', { title: s.creator }, h('span.mono', short(s.creator)), h('span.verified-tick', { title: 'The pool\'s creator, fixed at launch', 'aria-label': 'Verified' }, icon('badge-check', 'icon-xs'))),
        h('span.split-share', '100%'),
        h('span.split-amounts', v(s.claimable),
          big(s.paid) > 0n ? h('small.split-claimed', 'Claimed ', v(s.paid, 'span')) : null,
          big(s.pending) > 0n ? h('small.split-claimed', { title: 'Fees from the latest trades count once the keeper\'s fee sweep collects them (about hourly).' }, 'Next sweep +', v(s.pending, 'span')) : null),
        button(s))),
      note ? h('p.small.muted', note) : null,
      last && !note ? h('p.small', 'Sent ', h('strong', `${number(units(last.amount ?? last.lamports, Number(last.decimals ?? a.decimals)), 6)} ${last.asset ?? a.symbol}`), ` to ${short(last.wallet)}. `,
        ctx.wallet?.txUrl ? h('a', { href: ctx.wallet.txUrl(last.signature), target: '_blank', rel: 'noopener' }, 'View transaction') : null) : null,
    ];
    body.replaceChildren(...nodes.filter(Boolean));
  }

  async function load({ quiet = false } = {}) {
    if (quiet && busy) return;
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
