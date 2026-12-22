// The Elpida Telegram bot, shown across the site (Malik, 21 Dec 2026: "make it known that launches and trades can also
// be carried out on the telegram bot"). The link comes from /api/public/bots, which reports the username Telegram gave
// the running bot; when there is none, every place that would show the bot stays hidden rather than guess an account.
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

/**
 * Fills the bot's static links in index.html when the bot is known: a Telegram icon beside Connect wallet in the top
 * bar (Malik, 22 Dec 2026: "make it more subtle prolly just as a telegram icon beside the connect wallet button"), and
 * the footer link.
 */
export function wireFooterBot(doc = globalThis.document) {
  const links = ['top-bot', 'footer-bot'].map(id => doc?.getElementById?.(id)).filter(Boolean);
  if (!links.length) return;
  telegramBot().then(bot => { if (bot) for (const a of links) { a.href = bot.url; a.setAttribute('aria-label', `Elpida Telegram bot, @${bot.username}`); a.title = `${BOT_PITCH} Open @${bot.username}`; a.hidden = false; } });
}
