// The Discord front-end of the chat bots (apps/bots/discord/bot.mjs): signed interactions, private replies, forms for
// typed steps and /logo for the picture, all on the same engine as Telegram.
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { Readable } from 'node:stream';
import { verifySignature, components, toDiscord, modalFor, commandDefinitions, DiscordBot, DiscordApi, INTERACTION, RESPONSE } from '../apps/bots/discord/bot.mjs';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';
import { botConfig } from '../apps/bots/index.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const PUB = publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('hex');
const signed = (body, ts = Math.floor(Date.now() / 1000)) => ({ ts: String(ts), sig: sign(null, Buffer.from(String(ts) + body), privateKey).toString('hex') });

test('Discord signatures: only Discord\'s key over timestamp and body, and not a stale one', () => {
  const body = '{"type":1}', { ts, sig } = signed(body);
  assert.equal(verifySignature(PUB, sig, ts, Buffer.from(body)), true);
  assert.equal(verifySignature(PUB, sig, ts, Buffer.from('{"type":2}')), false, 'another body');
  assert.equal(verifySignature(PUB, sig.replace(/^./, c => (c === 'a' ? 'b' : 'a')), ts, Buffer.from(body)), false);
  const old = signed(body, Math.floor(Date.now() / 1000) - 3600);
  assert.equal(verifySignature(PUB, old.sig, old.ts, Buffer.from(body)), false, 'replayed an hour later');
  assert.equal(verifySignature('zz', sig, ts, Buffer.from(body)), false);
});

test('Discord messages: private, no mentions, buttons packed into 5 rows of 5, a form button when typing is needed', () => {
  const many = Array.from({ length: 30 }, (_, i) => [{ label: `W${i}`, data: `tw:${i}` }]);
  const rows = components(many, { label: 'Amount in ETH' });
  assert.ok(rows.length <= 5 && rows.every(r => r.components.length <= 5));
  assert.equal(rows.flatMap(r => r.components).length, 25);
  assert.equal(rows[0].components[0].custom_id, 'in');
  assert.equal(rows[0].components[0].style, 1);
  const m = toDiscord({ text: 'Hi @everyone', input: { kind: 'image' } });
  assert.equal(m.flags, 64); assert.deepEqual(m.allowed_mentions, { parse: [] });
  assert.match(m.content, /\/logo/);
  assert.equal(toDiscord({ text: 'x'.repeat(5000) }).content.length, 1988);
  const modal = modalFor({ label: 'Private key', max: 400, long: true });
  assert.equal(modal.components[0].components[0].style, 2);
  assert.ok(commandDefinitions().some(c => c.name === 'logo' && c.options[0].type === 11));
  assert.ok(commandDefinitions().every(c => /^[a-z0-9_-]{1,32}$/.test(c.name)));
});

function setup({ active = true } = {}) {
  const store = new BotStore(':memory:'), key = Buffer.alloc(32, 3);
  const wallets = new WalletService({ store, masterKey: key }), codes = new CodeGuard({ store, masterKey: key });
  const engine = new BotEngine({ store, wallets, codes, networks: [], providerFor: () => null });
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (String(url).startsWith('https://cdn.discordapp.com/')) return new Response(Buffer.from('89504e470d0a1a0a00000000', 'hex'));
    return new Response(JSON.stringify({ id: String(calls.length) }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const api = new DiscordApi({ applicationId: '123456789012345678', fetchImpl });
  const bot = new DiscordBot({ api, engine, publicKey: PUB, canRun: () => active });
  const user = { id: '42', username: 'tester' };
  const run = async interaction => { const { response, after } = bot.route({ token: 'tok', user, ...interaction }); if (after) await after(); return response; };
  return { store, engine, bot, calls, run, wallets };
}

test('Discord: a slash command answers privately, then fills in the "thinking" placeholder', async () => {
  const h = setup();
  const r = await h.run({ type: INTERACTION.COMMAND, data: { name: 'menu' } });
  assert.deepEqual(r, { type: RESPONSE.DEFERRED_MESSAGE, data: { flags: 64 } });
  const edit = h.calls.find(c => c.method === 'PATCH');
  assert.match(edit.url, /\/webhooks\/123456789012345678\/tok\/messages\/@original$/);
  assert.match(edit.body.content, /Your EVM wallet/);
  assert.equal(edit.body.flags, 64);
  assert.equal(h.store.wallets('dc:42').length, 2, 'the Discord user got default wallets');
});

test('Discord: typed steps go through a form; the import key never comes back', async () => {
  const h = setup();
  await h.run({ type: INTERACTION.COMMAND, data: { name: 'import', options: [{ name: 'kind', value: 'evm' }] } });
  const prompt = h.calls.at(-1).body;
  assert.equal(prompt.components[0].components[0].custom_id, 'in');
  const modal = await h.run({ type: INTERACTION.COMPONENT, data: { custom_id: 'in' } });
  assert.equal(modal.type, RESPONSE.MODAL);
  assert.equal(modal.data.components[0].components[0].style, 2);
  const key = '0x' + '1'.repeat(64);
  await h.run({ type: INTERACTION.MODAL_SUBMIT, data: { components: [{ components: [{ value: key }] }] } });
  assert.match(h.calls.at(-1).body.content, /Imported/);
  assert.ok(!h.calls.some(c => JSON.stringify(c.body ?? '').includes('1'.repeat(64))), 'the key is never sent back to Discord');
  assert.equal(h.store.wallets('dc:42', 'evm').length, 2);
  const none = await h.run({ type: INTERACTION.COMPONENT, data: { custom_id: 'in' } });
  assert.match(none.data.content, /Nothing to enter/);
});

test('Discord: a review card loses its buttons when pressed; standby servers decline politely', async () => {
  const h = setup();
  await h.run({ type: INTERACTION.COMMAND, data: { name: 'menu' } });
  const w = h.store.wallets('dc:42', 'evm')[0];
  await h.run({ type: INTERACTION.COMPONENT, data: { custom_id: `rm:${w.id}` } });
  const ok = h.calls.at(-1).body.components.flatMap(r => r.components).find(b => b.custom_id.startsWith('ok:'));
  const r = await h.run({ type: INTERACTION.COMPONENT, data: { custom_id: ok.custom_id } });
  assert.deepEqual(r, { type: RESPONSE.UPDATE_MESSAGE, data: { components: [] } });
  assert.match(h.calls.at(-1).body.content, /Keep at least one/, 'the only EVM wallet cannot be removed');
  const standby = setup({ active: false });
  const s = await standby.run({ type: INTERACTION.COMMAND, data: { name: 'menu' } });
  assert.match(s.data.content, /switching servers/);
  assert.equal(standby.calls.length, 0);
});

test('Discord: /logo takes a picture from Discord\'s CDN only, and only during a launch', async () => {
  const h = setup();
  const attach = url => ({ type: INTERACTION.COMMAND, data: { name: 'logo', options: [{ name: 'image', value: '9' }], resolved: { attachments: { 9: { url, size: 12 } } } } });
  await h.run(attach('https://cdn.discordapp.com/a.png'));
  assert.match(h.calls.at(-1).body.content, /Start with \/launch/);
  const s = h.engine.session('dc:42'); s.flow = 'launch'; s.step = 'image'; s.draft = { chain: 'x', name: 'A', symbol: 'A' };
  const fetched = h.calls.length;
  await h.run(attach('https://evil.example/a.png'));
  assert.equal(h.calls.slice(fetched).some(c => c.url.startsWith('https://evil')), false);
  assert.match(h.calls.at(-1).body.content, /Attach the logo as a picture/);
  await h.run(attach('https://cdn.discordapp.com/a.png'));
  assert.match(h.engine.session('dc:42').draft.image, /^data:image\/png;base64,/);
});

test('Discord: the HTTP endpoint answers Discord\'s check and refuses unsigned requests', async () => {
  const h = setup();
  const call = async (body, headers) => {
    const req = Object.assign(Readable.from([Buffer.from(body)]), { headers });
    const res = { status: 0, body: '', writeHead(s) { this.status = s; return this; }, end(b = '') { this.body = String(b); return this; } };
    await h.bot.handle(req, res); return res;
  };
  const body = JSON.stringify({ type: 1 }), { ts, sig } = signed(body);
  const ok = await call(body, { 'x-signature-ed25519': sig, 'x-signature-timestamp': ts });
  assert.equal(ok.status, 200); assert.deepEqual(JSON.parse(ok.body), { type: 1 });
  const bad = await call(body, { 'x-signature-ed25519': '0'.repeat(128), 'x-signature-timestamp': ts });
  assert.equal(bad.status, 401);
});

test('Discord settings are checked before anything starts', () => {
  const key = '07'.repeat(32);
  assert.equal(botConfig({ DISCORD_APPLICATION_ID: '1', ELPIDA_BOT_WALLET_KEY: key }).enabled, false);
  const c = botConfig({ DISCORD_APPLICATION_ID: '123456789012345678', DISCORD_PUBLIC_KEY: PUB, ELPIDA_BOT_WALLET_KEY: key });
  assert.equal(c.enabled, true); assert.equal(c.telegramToken, null); assert.equal(c.discord.publicKey, PUB);
});
