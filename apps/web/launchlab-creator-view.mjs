// Creator fees for Raydium LaunchLab tokens on the token page (Malik, 15 December 2026: creators claim per token).
// The creator's 30% of Elpida's 1% fee on this token's curve trades: what counts after the hourly fee sweep, what is
// still waiting for it and what was paid. The creator wallet signs one message to claim this token's fees; the keeper
// pays them to the creator recorded in the token's pool, and each token is claimed on its own.
import { h, short, number, errorText, icon } from './ui.mjs';
import { keepFresh } from './creator-split.mjs';

/** The text the creator signs; apps/api/launchlab-claims.mjs checks the same text. */
export const creatorClaimMessage = ({ network, mint, signedAt }) =>
  `Elpida: claim my creator fees for token ${mint} on ${network}.\nSigned at ${new Date(signedAt).toISOString()}.\nThe fees are paid to the token's creator wallet.`;

const sol = lamports => Number(BigInt(lamports ?? 0)) / 1e9;

export function launchlabCreatorCard(ctx, token) {
  if (!token?.launchlab) return null;
  const network = token.network ?? ctx.wallet?.net?.key;
  const body = h('div.stack'), action = h('div.stack'), error = h('p.error-text', { role: 'alert' });
  const card = h('section.tk-card.tk-fees', { 'aria-label': 'Creator fees' }, h('h2.tk-h', icon('coins', 'icon-sm'), 'Creator fees'),
    h('p.small.muted', 'This token\'s creator gets 30% of Elpida\'s 1% fee on every curve trade, claimed here for this token only.'), body, action, error);
  const usd = () => Number(token.usdReference?.usd ?? 0);
  const value = lamports => {
    const amount = sol(lamports);
    return usd() > 0 ? [h('strong', `$${number(amount * usd(), 2)}`), h('small.muted', ` · ${number(amount, 6)} SOL`)] : [h('strong', `${number(amount, 6)} SOL`)];
  };
  const mine = s => !!ctx.wallet?.address && ctx.wallet.address === s.creator && String(ctx.wallet?.net?.key ?? '') === network;
  let busy = false, last = null;

  async function claim(s) {
    if (busy) return;
    busy = true; error.textContent = '';
    action.replaceChildren(h('p.small.muted', 'Sign the claim message in your wallet…'));
    try {
      const signedAt = Date.now();
      const signature = await ctx.wallet.signText(creatorClaimMessage({ network, mint: token.address, signedAt }));
      action.replaceChildren(h('p.small.muted', 'Sending your fees…'));
      last = await ctx.api('launchlab/creator-claim', { network, mint: token.address, wallet: ctx.wallet.address, signedAt, signature });
    } catch (e) { error.textContent = errorText(e); }
    // Not busy any more before redrawing, so the card shows the result (load skips the button while a claim runs).
    busy = false;
    await load();
  }

  async function load({ quiet = false } = {}) {
    if (quiet && busy) return;
    let s;
    try { s = await ctx.api(`public/launchlab/creator-fees/${encodeURIComponent(token.address)}`); }
    catch { if (!quiet) body.replaceChildren(h('p.small.muted', 'Creator fees are unavailable right now.')); return; }
    const rows = [h('dt', 'Creator'), h('dd', { title: s.creator }, short(s.creator))];
    if (s.enabled) rows.push(
      h('dt', 'Claimable now'), h('dd', ...value(s.claimable)),
      h('dt', 'Waiting for the next fee sweep'), h('dd', ...value(s.pending)),
      h('dt', 'Already paid'), h('dd', ...value(s.paid)));
    body.replaceChildren(h('dl.kv', ...rows));
    if (busy) return;
    const done = last ? h('p.small', 'Sent ', h('strong', `${number(sol(last.lamports), 6)} SOL`), ` to ${short(last.wallet)}. `,
      ctx.wallet?.txUrl ? h('a', { href: ctx.wallet.txUrl(last.signature), target: '_blank', rel: 'noopener' }, 'View transaction') : null) : null;
    if (!s.enabled) { action.replaceChildren(h('p.small.muted', 'Claims open when Elpida\'s fee keeper runs on this network.')); return; }
    // replaceChildren turns null into the text "null": only real nodes go in.
    const show = (...nodes) => action.replaceChildren(...nodes.filter(Boolean));
    if (s.unfinished && mine(s)) { show(done, h('button.btn.btn-primary.btn-sm', { type: 'button', on: { click: () => claim(s) } }, 'Finish your last claim')); return; }
    if (mine(s)) {
      const enough = BigInt(s.claimable) >= BigInt(s.minimum);
      show(done, enough
        ? h('button.btn.btn-primary.btn-sm', { type: 'button', on: { click: () => claim(s) } }, `Claim ${number(sol(s.claimable), 6)} SOL`)
        : h('p.small.muted', BigInt(s.claimable) > 0n || BigInt(s.pending) > 0n ? `Claims start at ${number(sol(s.minimum), 3)} SOL. New fees count after the hourly sweep.` : 'Nothing to claim yet. New fees count after the hourly sweep.'));
      return;
    }
    show(done, h('p.small.muted', ctx.wallet?.address ? `Only the creator wallet ${short(s.creator)} can claim this token's fees.` : 'Connect the creator wallet to claim.'));
  }

  load();
  keepFresh(card, load, 30_000);
  return card;
}
