import { h, icon, short, toast } from './ui.mjs';
import { chainLabel } from './chain-ui.mjs';

// Airdrop payouts (#/payouts, shared as /payouts/<month>): every payment of the monthly trader airdrop with its explorer
// link, the picture to post on X and the spreadsheet. Everything comes from /api/public/airdrop-payouts, which reads the
// payments themselves, so a month appears here once it has been paid. A chain that paid nothing says so.

const PAGE = 100;
const dollars = n => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: n > 0 && n < 0.01 ? 6 : 2 })}`;
const plural = (n, one) => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;
/** An amount to at most six decimals (more for tiny ones); the spreadsheet has every digit. */
export function amountText(text) {
  const [whole, part = ''] = String(text).split('.'), lead = whole === '0' ? part.match(/^0*/)[0].length : 0;
  const cut = part.slice(0, Math.max(6, lead + 2)).replace(/0+$/, '');
  return BigInt(whole).toLocaleString('en-US') + (cut ? `.${cut}` : '');
}
const assetsText = assets => assets.map(a => `${amountText(a.amount)} ${a.symbol}`).join(' + ');
const headline = m => (m.usd !== null && !m.unpriced ? dollars(m.usd) : assetsText(m.assets));
const when = t => `${new Date(t * 1000).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })} UTC`;

/** What a chain did for the month, in words. */
export function chainStatus(c, label) {
  const rest = `${plural(c.unsent, 'payment')} not sent yet`;
  return { paid: `Paid ${plural(c.wallets, 'trader')}`, partial: `Paid ${plural(c.wallets, 'trader')}, ${rest}`, pending: `Nothing paid yet, ${rest}`,
    unknown: 'Payout records can’t be read right now' }[c.status] ?? `No payout for ${label}`;
}
/** The words the Post on X button starts with. Nothing is posted until the person posts it on X. */
export const postText = m => `Elpida's ${m.label} trader airdrop: ${headline(m)} paid to ${plural(m.wallets, 'trader')} on ${m.chains.filter(c => c.payments).map(c => c.name).join(', ')}.\n\nEvery payment, on chain:`;

export function payoutsPage(ctx, source, route) {
  const root = h('div.payouts'), status = h('p.hint', { role: 'status' }, 'Loading payouts…');
  let wanted = route?.month ?? null, data = null, rows = [], revision = 0, disposed = false;
  root.append(status);

  function monthBar() {
    return h('div.pa-pills', { role: 'group', 'aria-label': 'Airdrop month' }, data.months.map(m => h('button', { type: 'button', 'aria-pressed': String(m.month === data.selected?.month),
      on: { click: () => { wanted = m.month; history.replaceState(history.state, '', `#/payouts?month=${m.month}`); load(); } } }, m.label)));
  }

  function shareCard(m) {
    const link = `${location.origin}/payouts/${m.month}`, image = `/payouts/${m.month}/card.png`, test = m.chains.some(c => c.payments && !c.mainnet);
    const alt = `${m.label} trader airdrop: ${headline(m)} paid to ${plural(m.wallets, 'trader')}`;
    return h('section.hub-box.payouts-share',
      h('img', { src: image, alt, width: 1200, height: 630, decoding: 'async' }),
      h('div.payouts-actions',
        test ? h('p.hint', 'Test payments, no value.') : h('a.btn.btn-primary', { href: `https://x.com/intent/post?text=${encodeURIComponent(postText(m))}&url=${encodeURIComponent(link)}`, target: '_blank', rel: 'noopener noreferrer' }, icon('x-logo', 'icon-sm'), 'Post on X'),
        h('a.btn.btn-secondary', { href: image, download: `elpida-airdrop-${m.month}.png` }, icon('image', 'icon-sm'), 'Download image'),
        h('button.btn.btn-secondary', { type: 'button', on: { click: async () => { try { await navigator.clipboard.writeText(link); toast('Link copied.', { kind: 'success' }); } catch { toast(link); } } } }, icon('link', 'icon-sm'), 'Copy link'),
        h('a.btn.btn-secondary', { href: `/api/public/airdrop-payouts.csv?month=${m.month}`, download: `elpida-airdrop-payouts-${m.month}.csv` }, icon('file-text', 'icon-sm'), 'Download spreadsheet')));
  }

  function chainList(m) {
    return h('section.hub-box', h('h2', 'By chain'), h('ul.payouts-chains', m.chains.map(c => h('li', { 'data-status': c.status },
      h('span.payouts-chain', chainLabel(c.network, c.name), c.mainnet ? null : h('span.badge', 'Test')),
      h('span', chainStatus(c, m.label)),
      h('span.payouts-amount', c.payments ? [h('b', c.usd !== null && !c.unpriced ? dollars(c.usd) : assetsText(c.assets)), c.usd !== null && !c.unpriced ? h('small', assetsText(c.assets)) : null] : null)))));
  }

  function payments(m) {
    const row = p => h('tr', h('td', h('span.mono', { title: p.wallet }, short(p.wallet))), h('td', chainLabel(p.network, p.chain)),
      h('td.pa-num', `${amountText(p.amount)} ${p.symbol}`), h('td.pa-num', { title: p.usdBasis === 'today' ? 'At today’s price' : null }, p.usd === null ? 'No price' : dollars(p.usd)),
      h('td', when(p.time)), h('td', p.url ? h('a.payouts-tx', { href: p.url, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `View transaction ${p.tx}` }, h('span.mono', short(p.tx)), icon('arrow-up-right', 'icon-xs')) : h('span.mono', short(p.tx))));
    const body = h('tbody', rows.map(row)), note = h('p.hint'), more = h('button.btn.btn-secondary', { type: 'button' }, 'Show more');
    const count = () => { note.textContent = `Showing ${rows.length.toLocaleString('en-US')} of ${plural(data.total, 'payment')}`; more.hidden = rows.length >= data.total; note.hidden = more.hidden; };
    more.addEventListener('click', async () => {
      const id = revision; more.disabled = true;
      try { const next = await ctx.api(`public/airdrop-payouts?month=${m.month}&offset=${rows.length}`); if (id !== revision || disposed) return; rows.push(...next.payouts); body.append(...next.payouts.map(row)); count(); }
      catch (e) { toast(e.message, { kind: 'error' }); }
      finally { more.disabled = false; }
    });
    count();
    return h('section.hub-box', h('h2', 'Payments'), h('p.hint', `${plural(m.payments, 'payment')} in ${plural(m.transactions, 'transaction')}. One transaction can pay several traders. Dollar values use the price at the time of the payout.`),
      h('div.pa-table-scroll', h('table.pa-table', h('thead', h('tr', h('th', 'Trader'), h('th', 'Chain'), h('th.pa-num', 'Amount'), h('th.pa-num', 'Value'), h('th', 'Paid'), h('th', 'Transaction'))), body)), note, more);
  }

  function draw() {
    const m = data.selected;
    if (!data.months.length) return root.replaceChildren(h('section.hub-box', h('h2', 'No airdrop has been paid yet'), h('p', 'Payments appear here, with their transaction links, as soon as a month’s airdrop is sent.')));
    if (!m) return root.replaceChildren(monthBar(), h('section.hub-box', h('h2', 'No payouts for that month'), h('p', 'Choose a month above to see its payments.')));
    root.replaceChildren(monthBar(), shareCard(m), chainList(m), payments(m));
  }

  async function load() {
    const id = ++revision;
    try {
      const next = await ctx.api(`public/airdrop-payouts${wanted ? `?month=${encodeURIComponent(wanted)}` : ''}`);
      if (id !== revision || disposed) return;
      data = next; rows = [...next.payouts]; draw();
    } catch (e) {
      if (id !== revision || disposed) return;
      status.textContent = `Payouts could not be loaded. ${e.message}`;
      root.replaceChildren(status, h('button.btn.btn-secondary', { type: 'button', on: { click: load } }, 'Try again'));
    }
  }
  load();
  return { root, dispose: () => { disposed = true; } };
}
