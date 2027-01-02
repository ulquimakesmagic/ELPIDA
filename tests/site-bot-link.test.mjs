// The site points to the Elpida Telegram bot (Malik, 21 Dec 2026: "make it known that launches and trades can also be
// carried out on the telegram bot"): the link comes from the running bot, and nothing shows when it is unknown.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import './helpers/browser-modules.mjs';

class FakeNode {
  constructor(tag, text = null) { Object.assign(this, { tag, text, children: [], attrs: {}, listeners: {}, hidden: false }); this.classList = { add: () => {} }; this.style = {}; }
  append(...nodes) { for (const n of nodes) this.children.push(n instanceof FakeNode ? n : new FakeNode('#text', String(n))); }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(e, f) { this.listeners[e] = f; }
  get textContent() { return this.text ?? this.children.map(c => c.textContent).join(''); }
  find(pred) { if (pred(this)) return this; for (const c of this.children) { const hit = c.find?.(pred); if (hit) return hit; } return null; }
}
globalThis.Node = FakeNode;
globalThis.document = { createElement: t => new FakeNode(t), createElementNS: (_, t) => new FakeNode(t), createTextNode: t => new FakeNode('#text', t), addEventListener: () => {}, removeEventListener: () => {} };
const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const { telegramBot, resetBotLink, wireFooterBot, botPitch } = await import('../apps/web/bot-link.mjs');
const answer = body => async () => ({ ok: true, json: async () => body });
const tick = () => new Promise(r => setTimeout(r, 0));

test('the bot link is taken only from the server and only as a t.me bot address', async () => {
  resetBotLink();
  assert.deepEqual(await telegramBot(answer({ telegram: { username: 'ElpidaFunBot', url: 'https://t.me/ElpidaFunBot' } })), { username: 'ElpidaFunBot', url: 'https://t.me/ElpidaFunBot' });
  for (const bad of [{ telegram: null }, { telegram: { username: 'x', url: 'https://evil.example/ElpidaBot' } }, { telegram: { username: 'x', url: 'https://t.me/notabotaccount' } }, null]) {
    resetBotLink(); assert.equal(await telegramBot(answer(bad)), null);
  }
  resetBotLink(); assert.equal(await telegramBot(async () => { throw new Error('offline'); }), null);
});

test('the Telegram icon by Connect wallet and the footer link stay hidden until the bot is known, then open it', async () => {
  const top = new FakeNode('a'), footer = new FakeNode('a'); top.hidden = true; footer.hidden = true;
  const doc = { getElementById: id => ({ 'top-bot': top, 'footer-bot': footer })[id] ?? null };
  resetBotLink(); globalThis.fetch = answer({ telegram: null });
  wireFooterBot(doc); await tick();
  assert.equal(top.hidden, true, 'no bot, no icon');
  resetBotLink(); globalThis.fetch = answer({ telegram: { username: 'ElpidaFunBot', url: 'https://t.me/ElpidaFunBot' } });
  wireFooterBot(doc); await tick();
  for (const a of [top, footer]) { assert.equal(a.href, 'https://t.me/ElpidaFunBot'); assert.equal(a.hidden, false); }
  assert.ok(top.title.includes(botPitch()));
  resetBotLink(); globalThis.fetch = answer({ telegram: { username: 'ElpidaFunBot', url: 'https://t.me/ElpidaFunBot' }, chains: 8 });
  wireFooterBot(doc); await tick();
  assert.match(top.title, /on 8 chains from one USDC balance/, 'the count comes from the server, so a new chain needs no edit');
});

test('the site wires the bot in: footer placeholder, Explore, Launch, the module served, and the server endpoint', () => {
  const html = read('apps/web/index.html');
  assert.match(html, /<a id="footer-bot" hidden target="_blank" rel="noopener noreferrer">[^]*?Telegram bot<\/a>/);
  // Subtle (Malik, 22 Dec 2026): an icon beside Connect wallet, no notes on Explore or Launch.
  assert.match(html, /<a class="top-icon top-bot" id="top-bot" hidden target="_blank" rel="noopener noreferrer"[^>]*>[^]*?i-send[^]*?<\/a>\s*<button type="button" class="btn-accent btn-wallet account-button"/);
  assert.doesNotMatch(read('apps/web/explore-view.mjs'), /botCallout/);
  assert.doesNotMatch(read('apps/web/launch-flow.mjs'), /botCallout/);
  assert.match(read('apps/web/app.mjs'), /wireFooterBot\(\)/);
  const server = read('apps/api/server.mjs');
  assert.match(server, /resources\.set\('\/bot-link\.mjs'/);
  assert.match(server, /url\.pathname==='\/api\/public\/bots'/);
  assert.match(server, /chatBots\?\.telegram\?\.username\|\|process\.env\.ELPIDA_TELEGRAM_BOT_USERNAME/);
  assert.doesNotMatch(read('apps/web/bot-link.mjs'), /style=|\.style\./, 'no inline styles (CSP)');
});

test('the bot sets its own command menu at start: everyone gets /cash, only the admins\' chats get /admin', async () => {
  const { TelegramBot, COMMANDS } = await import('../apps/bots/telegram/bot.mjs');
  const calls = [];
  const bot = new TelegramBot({ api: { call: async (method, body) => { calls.push([method, body]); return method === 'getMe' ? { username: 'ElpidaFunBot' } : true; } },
    engine: { admins: new Set(['tg:6744346194', 'tg:7487712982', 'dc:123']) }, canRun: () => false, sleep: async () => {} });
  await bot.registerCommands();
  const [all, ...admin] = calls.filter(c => c[0] === 'setMyCommands').map(c => c[1]);
  const names = all.commands.map(c => c.command);
  for (const c of ['cash', 'generate', 'export', 'import', 'positions', 'myid']) assert.ok(names.includes(c), `/${c}`);
  assert.ok(!names.includes('admin'));
  assert.equal(all.scope, undefined);
  assert.deepEqual(admin.map(a => a.scope), [{ type: 'chat', chat_id: 6744346194 }, { type: 'chat', chat_id: 7487712982 }]);
  assert.ok(admin.every(a => a.commands.some(c => c.command === 'admin') && a.commands.length === COMMANDS.length + 1));
});

test('Refresh on a token card edits that message instead of sending the card again; unchanged text is fine', async () => {
  const { TelegramBot } = await import('../apps/bots/telegram/bot.mjs');
  const calls = [];
  let edits = 0;
  const api = { call: async (method, body) => { calls.push([method, body]); if (method === 'editMessageText' && ++edits === 2) throw Object.assign(new Error('Bad Request: message is not modified'), { code: 400 }); return { message_id: 99 }; } };
  const engine = { handle: async (event, io) => io.replace({ text: 'card', buttons: [[{ label: 'Refresh', data: 'xr:1:r' }]] }) };
  const bot = new TelegramBot({ api, engine, canRun: () => true, sleep: async () => {} });
  const press = { update_id: 1, callback_query: { id: 'q', data: 'xr:1:r', from: { id: 5 }, message: { message_id: 42, chat: { id: 5, type: 'private' } } } };
  await bot.process(press);
  await bot.process({ ...press, update_id: 2 });
  const edited = calls.filter(c => c[0] === 'editMessageText');
  assert.equal(edited.length, 2); assert.equal(edited[0][1].message_id, 42);
  assert.ok(!calls.some(c => c[0] === 'sendMessage'), 'nothing sent again, even when the card did not change');
});
