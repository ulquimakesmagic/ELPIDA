// Trader airdrop payouts, every chain together (Ulquiorra, 1 Jan 2027: "after every payout, the payout transactions
// should show on a page, with the transaction links and a visual", and a spreadsheet of them on the analytics page).
// Nothing here is estimated or typed in: EVM payments are the distributors' Claimed events (V2RewardsService), Solana's
// are the sends the LaunchLab keeper's ledger has a signature for. So the page fills in by itself after a payout, and a
// chain that paid nothing is listed as such, never as paid.
import { formatUnits } from 'ethers';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
export const validMonth = m => MONTH.test(String(m ?? ''));
/** 'YYYY-MM' (UTC) of a time in seconds. */
export const monthOf = seconds => new Date(seconds * 1000).toISOString().slice(0, 7);
export const monthLabel = m => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** The explorer page of a transaction. Solana's networks carry no explorer of their own in the registry. */
export function payoutTxUrl(chain, tx) {
  if (chain.explorer) return `${chain.explorer}/tx/${tx}`;
  return /^solana/.test(chain.network) ? `https://solscan.io/tx/${tx}${chain.mainnet ? '' : '?cluster=devnet'}` : null;
}

/**
 * Every payment and each month's standing per chain.
 * `chains`: [{ network, name, explorer, mainnet, error, payouts: [{ month, wallet, asset, symbol, decimals, amount,
 *   time, tx, dollar }], unsent: [{ month, count }] }]; entries of one network (two launchpads) are added together.
 *   `asset` is 'native' or an address; `unsent` are payments of a posted round that have not gone out.
 * `usdAt(network, asset, time)`: the price at the time of the payout; `usdNow(network, asset)`: today's, used only when
 *   there is no earlier price, and then said so (`usdBasis: 'today'`). Without either the payment has no dollar value.
 */
export function payoutReport({ chains, usdAt = () => null, usdNow = () => null }) {
  const networks = new Map(), payouts = [];
  for (const c of chains) {
    const n = networks.get(c.network) ?? { network: c.network, name: c.name, mainnet: !!c.mainnet, error: false, unsent: new Map() };
    networks.set(c.network, n);
    n.error ||= !!c.error;
    for (const u of c.unsent ?? []) if (u.count > 0) n.unsent.set(u.month, (n.unsent.get(u.month) ?? 0) + u.count);
    for (const p of c.payouts ?? []) {
      const amount = formatUnits(BigInt(p.amount), p.decimals), then = p.dollar ? 1 : usdAt(c.network, p.asset, p.time), price = then ?? usdNow(c.network, p.asset);
      payouts.push({ month: p.month, network: c.network, chain: c.name, mainnet: !!c.mainnet, wallet: p.wallet, amount: amount.replace(/\.0$/, ''), symbol: p.symbol,
        usd: price > 0 ? Number(amount) * price : null, usdBasis: price > 0 ? (then ? 'payout' : 'today') : null, time: p.time, tx: p.tx, url: payoutTxUrl(c, p.tx) });
    }
  }
  payouts.sort((a, b) => b.time - a.time || a.chain.localeCompare(b.chain) || (b.usd ?? 0) - (a.usd ?? 0) || (a.wallet < b.wallet ? -1 : 1));
  const months = [...new Set(payouts.map(p => p.month))].sort().reverse().map(month => {
    const rows = payouts.filter(p => p.month === month);
    return { month, label: monthLabel(month), ...totals(rows), paidAt: rows[0].time,
      chains: [...networks.values()].map(n => {
        const mine = rows.filter(p => p.network === n.network), unsent = n.unsent.get(month) ?? 0;
        return { network: n.network, name: n.name, mainnet: n.mainnet, unsent, ...totals(mine),
          status: mine.length ? (unsent ? 'partial' : 'paid') : unsent ? 'pending' : n.error ? 'unknown' : 'none' };
      }).sort((a, b) => (b.payments > 0) - (a.payments > 0) || (b.usd ?? 0) - (a.usd ?? 0) || a.name.localeCompare(b.name)) };
  });
  return { months, payouts };
}

/** Sums of some payments: dollars of the priced ones, amounts per asset, payments, different wallets, transactions. */
function totals(rows) {
  const priced = rows.filter(p => p.usd !== null), assets = new Map();
  // Amounts are added as integers of 18 decimals, so many small payments do not drift.
  for (const p of rows) assets.set(p.symbol, (assets.get(p.symbol) ?? 0n) + toWei(p.amount));
  return { usd: priced.length ? priced.reduce((t, p) => t + p.usd, 0) : null, unpriced: rows.length - priced.length, payments: rows.length,
    wallets: new Set(rows.map(p => (/^0x/.test(p.wallet) ? p.wallet.toLowerCase() : p.wallet))).size, transactions: new Set(rows.map(p => `${p.network}:${p.tx}`)).size,
    assets: [...assets].map(([symbol, v]) => ({ symbol, amount: formatUnits(v, 18).replace(/\.0$/, '') })) };
}
const toWei = text => { const [whole, part = ''] = String(text).split('.'); return BigInt(whole) * 10n ** 18n + BigInt(part.slice(0, 18).padEnd(18, '0')); };

const COLUMNS = [
  ['Airdrop month', p => p.month], ['Paid at (UTC)', p => new Date(p.time * 1000).toISOString().slice(0, 19).replace('T', ' ')], ['Chain', p => p.chain],
  ['Wallet', p => p.wallet], ['Amount', p => p.amount], ['Asset', p => p.symbol], ['USD value', p => (p.usd === null ? '' : p.usd.toFixed(p.usd < 0.01 ? 6 : 2))],
  ['USD price used', p => ({ payout: 'At payout', today: 'Today' })[p.usdBasis] ?? 'No price'], ['Transaction', p => p.tx], ['Transaction link', p => p.url ?? ''],
];
/** One cell: quoted when needed, and a leading = + - @ is made text so a spreadsheet never runs it as a formula. */
const cell = value => { let s = String(value ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
/** The payments as a spreadsheet file (CSV; the leading mark makes Excel read it as UTF-8). Test payments say so. */
export function payoutsCsv(payouts) {
  const columns = payouts.some(p => !p.mainnet) ? [...COLUMNS, ['Network type', p => (p.mainnet ? 'Mainnet' : 'Test, no value')]] : COLUMNS;
  return `\ufeff${[columns.map(([name]) => name), ...payouts.map(p => columns.map(([, get]) => get(p)))].map(row => row.map(cell).join(',')).join('\r\n')}\r\n`;
}

const usdText = n => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** An amount to at most four decimals (more for tiny ones), never rounded up. */
export function shortAmount(text) {
  const [whole, part = ''] = String(text).split('.'), lead = whole === '0' ? part.match(/^0*/)[0].length : 0;
  const cut = part.slice(0, Math.max(4, lead + 2)).replace(/0+$/, '');
  return BigInt(whole).toLocaleString('en-US') + (cut ? `.${cut}` : '');
}
export const assetsText = assets => assets.map(a => `${shortAmount(a.amount)} ${a.symbol}`).join(' + ');
/** A month's headline: dollars when every payment has a price, else the amounts paid. */
export const payoutHeadline = m => (m.usd !== null && !m.unpriced ? usdText(m.usd) : assetsText(m.assets));
export const plural = (n, one) => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/** index.html with a month's own link preview, so a shared /payouts/<month> link shows that payout's picture. */
export function payoutPageHtml(html, month, origin) {
  if (!month) return html;
  const test = month.chains.some(c => c.payments && !c.mainnet), paid = month.chains.filter(c => c.payments).map(c => c.name).join(', ');
  const title = `Elpida trader airdrop, ${month.label}: ${payoutHeadline(month)} paid${test ? ' (test, no value)' : ''}`;
  const description = `${plural(month.wallets, 'trader')} paid on ${paid}, in ${plural(month.transactions, 'transaction')}. See every payment with its explorer link.`;
  const url = `${origin}/payouts/${month.month}`, image = `${url}/card.png`;
  const meta = { 'og:title': title, 'twitter:title': title, 'og:description': description, 'twitter:description': description, description, 'og:url': url, 'og:image': image, 'twitter:image': image,
    'og:image:alt': title, 'twitter:image:alt': title };
  return html.replace(/<meta (name|property)="([^"]+)" content="[^"]*">/g, (tag, kind, key) => (Object.hasOwn(meta, key) ? `<meta ${kind}="${key}" content="${esc(meta[key])}">` : tag))
    .replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title>`).replace(/<link rel="canonical" href="[^"]*">/, () => `<link rel="canonical" href="${esc(url)}">`);
}
