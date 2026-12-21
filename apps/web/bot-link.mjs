// The Elpida Telegram bot, shown across the site (Malik, 21 Dec 2026: "make it known that launches and trades can also
// be carried out on the telegram bot"). The link comes from /api/public/bots, which reports the username Telegram gave
// the running bot; when there is none, every place that would show the bot stays hidden rather than guess an account.
import { h, icon } from './ui.mjs';

export const BOT_PITCH = 'Launch and trade tokens on 7 chains from one USDC balance.';
const T_ME = /^https:\/\/t\.me\/[A-Za-z][A-Za-z0-9_]{3,30}[Bb][Oo][Tt]$/;

let pending = null;
/** { username, url } of the Telegram bot, or null. Asked once per page load. */
export function telegramBot(fetchImpl = globalThis.fetch) {
  pending ??= fetchImpl('/api/public/bots', { headers: { accept: 'application/json' } })
    .then(r => (r.ok ? r.json() : null))
    .then(d => (d?.telegram && T_ME.test(String(d.telegram.url)) ? { username: String(d.telegram.username), url: d.telegram.url } : null))
    .catch(() => null);
  return pending;
}
export function resetBotLink() { pending = null; }

/** The note on Explore and Launch: what the bot does and a button to open it. Hidden until the bot is known. */
export function botCallout() {
  const open = h('a.btn.btn-secondary.bot-callout-btn', { target: '_blank', rel: 'noopener noreferrer' }, icon('send', 'icon-sm'), 'Open the bot');
  const box = h('aside.bot-callout', { hidden: true, 'aria-label': 'Elpida on Telegram' },
    h('div.bot-callout-text', h('strong', 'Elpida is on Telegram too.'), h('span', ` ${BOT_PITCH} Paste any token address to trade it, or launch from chat.`)), open);
  telegramBot().then(bot => { if (bot) { open.href = bot.url; open.setAttribute('aria-label', `Open @${bot.username} on Telegram`); box.hidden = false; } });
  return box;
}

/** Fills the footer's static bot link (index.html) when the bot is known. */
export function wireFooterBot(doc = globalThis.document) {
  const a = doc?.getElementById?.('footer-bot');
  if (!a) return;
  telegramBot().then(bot => { if (bot) { a.href = bot.url; a.setAttribute('aria-label', `Elpida Telegram bot, @${bot.username}`); a.hidden = false; } });
}
