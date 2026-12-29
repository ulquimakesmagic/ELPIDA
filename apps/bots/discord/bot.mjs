// The Discord front-end of the Elpida bot (apps/bots/core/engine.mjs), PR 2 of the chat bots (Malik, 21 December 2026).
// Discord sends slash commands, button presses and form submissions to POST /api/discord/interactions (the
// "Interactions Endpoint URL" in the Discord developer portal), signed with Ed25519; no gateway connection is needed.
// Every reply is ephemeral (only the user sees it), so keys and codes never show in a channel. Typed steps open a
// Discord form (modal); the logo comes with /logo and an attached picture. Only the server holding the failover lock
// answers; Cloudflare already sends requests there.
import { createPublicKey, verify } from 'node:crypto';
import { imageType, MAX_PHOTO_BYTES } from '../telegram/bot.mjs';
import { ICONS, drawIcons } from '../core/icons.mjs';
import { ONE_TAP } from '../core/engine.mjs';

const API = 'https://discord.com/api/v10';
const EPHEMERAL = 64;
const MAX_BODY = 64 * 1024;
export const INTERACTION = Object.freeze({ PING: 1, COMMAND: 2, COMPONENT: 3, MODAL_SUBMIT: 5 });
export const RESPONSE = Object.freeze({ PONG: 1, MESSAGE: 4, DEFERRED_MESSAGE: 5, DEFERRED_UPDATE: 6, UPDATE_MESSAGE: 7, MODAL: 9 });

/** Checks Discord's Ed25519 signature over timestamp + body. `publicKey` is the hex key from the developer portal. */
export function verifySignature(publicKey, signature, timestamp, rawBody, { now = Date.now() } = {}) {
  if (!/^[0-9a-f]{64}$/i.test(String(publicKey)) || !/^[0-9a-f]{128}$/i.test(String(signature ?? '')) || !/^\d{1,12}$/.test(String(timestamp ?? ''))) return false;
  if (Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
  try {
    const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(publicKey, 'hex')]), format: 'der', type: 'spki' });
    return verify(null, Buffer.concat([Buffer.from(String(timestamp)), Buffer.from(rawBody)]), key, Buffer.from(signature, 'hex'));
  } catch { return false; }
}

const STYLE = { primary: 1, secondary: 2, success: 3, danger: 4 };
/** One engine button as a Discord button: a link for `url`, otherwise a custom_id; plain emoji icons and colours. */
function discordButton(b, { emoji = true } = {}) {
  const out = { type: 2, label: String(b.label).slice(0, 80) };
  if (emoji && b.icon && ICONS[b.icon]) out.emoji = { name: ICONS[b.icon] };
  if (b.url) return { ...out, style: 5, url: b.url };
  return { ...out, style: STYLE[b.style] ?? (b.primary ? 1 : b.data === 'cancel' ? 4 : 2), custom_id: String(b.data).slice(0, 100) };
}
/** Engine buttons (any shape) packed into Discord's 5 rows of 5, plus a form button when typed input is wanted. Copy buttons are Telegram's only; the address is in the text. */
export function components(buttons = [], input, { emoji = true } = {}) {
  const flat = buttons.flat().filter(b => !b.copy).slice(0, 25);
  if (input && input.kind !== 'image') { if (flat.length >= 25) flat.pop(); flat.unshift({ label: `Enter ${input.label ?? 'text'}`.slice(0, 80), data: 'in', primary: true }); }
  const rows = [];
  // Keep the engine's own rows where they fit, so related buttons stay together.
  for (const b of flat) {
    const last = rows.at(-1);
    if (last && last.length < 5 && !(b.data === 'cancel' && last.length >= 3)) last.push(b); else rows.push([b]);
  }
  while (rows.length > 5) { const extra = rows.pop(); rows[rows.length - 1].push(...extra.slice(0, 5 - rows[rows.length - 1].length)); }
  return rows.map(row => ({ type: 1, components: row.map(b => discordButton(b, { emoji })) }));
}

/** An engine message as a Discord message body: ephemeral, no mentions, 2,000 characters at most. */
export function toDiscord({ text, buttons, input }, { emoji = true } = {}) {
  let content = drawIcons(text);
  if (input?.kind === 'image') content += '\n\nUse `/logo` and attach the picture.';
  if (content.length > 1990) content = content.slice(0, 1987) + '…';
  return { content, flags: EPHEMERAL, allowed_mentions: { parse: [] }, components: components(buttons, input, { emoji }) };
}

/** The Discord form for a typed step. */
export function modalFor(input) {
  return { custom_id: 'form', title: String(input.label ?? 'Enter').slice(0, 45), components: [{ type: 1, components: [{ type: 4, custom_id: 'value', label: String(input.label ?? 'Value').slice(0, 45), style: input.long ? 2 : 1, required: true, max_length: Math.min(4000, Math.max(1, Number(input.max) || 100)) }] }] };
}

export const COMMANDS = [
  ['home', 'Addresses, balances and positions'], ['guide', 'How to use every part of the bot'], ['launch', 'Launch a token'], ['buy', 'Buy a token'], ['sell', 'Sell a token'], ['positions', 'Your tokens and profit'],
  ['cash', 'Your USDC cash: buy and launch on any chain'], ['orders', 'Take profit, stop loss and trailing stops'], ['alerts', 'Which messages reach you, and token alerts'], ['rewards', 'Your tier, cashback and referral rewards'], ['referrals', 'People you referred'], ['stats', 'Your volume, PnL and stats card'], ['deposit', 'Where to send coins'], ['withdraw', 'Send coins out'], ['wallets', 'Your wallets'], ['balance', 'Balances on every network'], ['split', 'Split funds across your wallets'],
  ['consolidate', 'Gather funds into one wallet'], ['export', 'Show a private key'], ['send', 'Send to a Telegram @username'], ['burn', 'Burn a token'], ['lock', 'Lock a token'], ['2fa', 'Set up your authenticator code'],
  ['launches', 'Tokens you launched'], ['chains', 'Networks and what each supports'], ['settings', 'Slippage and authenticator code'], ['docs', 'How Elpida works'], ['support', 'Get help'],
  ['menu', 'Main menu'], ['help', 'What I can do'], ['cancel', 'Stop what you are doing']];
const WINDOW = { name: 'window', description: 'Time window', type: 3, required: false, choices: ['5m', '1h', '6h', '24h'].map(v => ({ name: v, value: v })) };
const KIND = { name: 'kind', description: 'EVM or Solana', type: 3, required: false, choices: [{ name: 'EVM', value: 'evm' }, { name: 'Solana', value: 'solana' }] };
/** Global slash commands, usable in servers, in DMs with the bot and as a user-installed app. */
export function commandDefinitions() {
  const base = { integration_types: [0, 1], contexts: [0, 1, 2] };
  return [...COMMANDS.map(([name, description]) => ({ ...base, name, description, type: 1 })),
    { ...base, name: 'generate', description: 'Make new wallets', type: 1, options: [KIND, { name: 'count', description: 'How many, 1 to 10', type: 4, required: false, min_value: 1, max_value: 10 }] },
    { ...base, name: 'import', description: 'Import a wallet (the key goes in a private form)', type: 1, options: [KIND] },
    { ...base, name: 'trending', description: 'Most traded Elpida tokens', type: 1, options: [WINDOW] },
    { ...base, name: 'runners', description: 'Fastest-rising Elpida tokens', type: 1, options: [WINDOW] },
    { ...base, name: 'search', description: 'Find an Elpida token', type: 1, options: [{ name: 'query', description: 'Ticker, name or contract address', type: 3, required: true, max_length: 64 }] },
    { ...base, name: 'logo', description: 'Attach your token logo during /launch', type: 1, options: [{ name: 'image', description: 'PNG, JPG, WebP or GIF up to 5 MB', type: 11, required: true }] }];
}

export class DiscordApi {
  constructor({ applicationId, botToken = null, fetchImpl = globalThis.fetch }) { Object.assign(this, { applicationId, botToken, fetch: fetchImpl }); }
  async request(method, path, body, { auth = false } = {}) {
    let response;
    try { response = await this.fetch(`${API}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bot ${this.botToken}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15_000) }); }
    catch { throw Object.assign(new Error(`Discord ${method} unreachable`), { code: 'network' }); }
    if (response.status === 204) return null;
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(`Discord ${method} failed (${response.status})`), { code: response.status });
    return json;
  }
  /** A follow-up message with one file (PnL cards). */
  async followupFile(token, body, file) {
    const form = new FormData();
    form.append('payload_json', JSON.stringify({ ...body, attachments: [{ id: 0, filename: file.filename }] }));
    form.append('files[0]', new Blob([file.bytes], { type: file.type }), file.filename);
    let response;
    try { response = await this.fetch(`${API}/webhooks/${this.applicationId}/${token}`, { method: 'POST', body: form, signal: AbortSignal.timeout(120_000) }); }
    catch { throw Object.assign(new Error('Discord POST unreachable'), { code: 'network' }); }
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(`Discord POST failed (${response.status})`), { code: response.status });
    return json;
  }
  editOriginal(token, body) { return this.request('PATCH', `/webhooks/${this.applicationId}/${token}/messages/@original`, body); }
  followup(token, body) { return this.request('POST', `/webhooks/${this.applicationId}/${token}`, body); }
  deleteMessage(token, id) { return this.request('DELETE', `/webhooks/${this.applicationId}/${token}/messages/${id}`); }
  registerCommands(commands) { return this.request('PUT', `/applications/${this.applicationId}/commands`, commands, { auth: true }); }
  /** A picture attached to /logo, from Discord's own CDN only, as a data URL. */
  async downloadImage(attachment) {
    let url; try { url = new URL(attachment?.url); } catch { throw new Error('Attach the logo as a picture.'); }
    if (url.protocol !== 'https:' || !['cdn.discordapp.com', 'media.discordapp.net'].includes(url.hostname)) throw new Error('Attach the logo as a picture.');
    if ((attachment.size ?? 0) > MAX_PHOTO_BYTES) throw new Error('Use a logo up to 5 MB.');
    const response = await this.fetch(url.href, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (!response?.ok) throw new Error('I could not download that picture. Attach it again.');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_PHOTO_BYTES) throw new Error('Use a logo up to 5 MB.');
    const type = imageType(bytes);
    if (!type) throw new Error('Attach the logo as a PNG, JPG, WebP or GIF picture.');
    return `data:${type};base64,${bytes.toString('base64')}`;
  }
}

export class DiscordBot {
  /** publicKey: the application's hex public key. canRun(): true while this server holds the failover lock. */
  constructor({ api, engine, publicKey, canRun = () => true, log = () => {}, now = () => Date.now() }) {
    Object.assign(this, { api, engine, publicKey, canRun, log, now });
    this.queues = new Map();
  }
  async start() {
    if (this.api.botToken) {
      try { await this.api.registerCommands(commandDefinitions()); }
      catch (error) { this.log({ event: 'discord_commands_failed', code: String(error.code ?? 'Error').slice(0, 40) }); }
    }
    this.log({ event: 'discord_bot_started' });
    return this;
  }
  /** The io for one interaction: the first message replaces Discord's "thinking…" placeholder, later ones follow. */
  io(token, { original }) {
    let usedOriginal = !original;
    return {
      send: async message => {
        let sent, viaOriginal = false;
        // Discord refuses a whole message over one emoji it does not know; send it again without button emoji then.
        const post = async body => (viaOriginal ? this.api.editOriginal(token, body) : this.api.followup(token, body));
        if (!usedOriginal) { usedOriginal = true; viaOriginal = true; }
        try { sent = await post(toDiscord(message)); }
        catch (error) { if (error.code !== 400) throw error; sent = await post(toDiscord(message, { emoji: false })); }
        if (message.deleteAfterMs > 0) setTimeout(() => this.api.deleteMessage(token, viaOriginal ? '@original' : sent?.id).catch(() => {}), message.deleteAfterMs).unref?.();
        return sent;
      },
      // A picture or video: always a new follow-up (Discord's placeholder is answered first with a line of text).
      sendMedia: async ({ bytes, filename, type, caption, buttons }) => {
        if (!usedOriginal) { usedOriginal = true; await this.api.editOriginal(token, toDiscord({ text: 'Here it is.' })).catch(() => {}); }
        try { return await this.api.followupFile(token, toDiscord({ text: caption, buttons }), { bytes, filename, type }); }
        catch (error) { if (error.code !== 400) throw error; return this.api.followupFile(token, toDiscord({ text: caption, buttons }, { emoji: false }), { bytes, filename, type }); }
      },
      // Forms and slash commands leave nothing in the channel to delete.
      deleteIncoming: async () => {},
    };
  }
  /** One user's interactions run in order. */
  enqueue(userId, job) {
    const prev = this.queues.get(userId) ?? Promise.resolve();
    const next = prev.then(job).catch(error => this.log({ event: 'discord_interaction_failed', code: String(error.code ?? 'Error').slice(0, 40) })).finally(() => { if (this.queues.get(userId) === next) this.queues.delete(userId); });
    this.queues.set(userId, next);
    return next;
  }
  /**
   * Decides the immediate HTTP answer for an interaction and the work to do after it. Returns { response, after } where
   * `after` (or null) runs once the answer is sent.
   */
  route(interaction) {
    if (interaction.type === INTERACTION.PING) return { response: { type: RESPONSE.PONG }, after: null };
    const user = interaction.member?.user ?? interaction.user;
    if (!user?.id || user.bot) return { response: { type: RESPONSE.MESSAGE, data: { content: 'Not available.', flags: EPHEMERAL } }, after: null };
    if (!this.canRun()) return { response: { type: RESPONSE.MESSAGE, data: { content: 'Elpida is switching servers. Try again in a minute.', flags: EPHEMERAL } }, after: null };
    const base = { userId: `dc:${user.id}`, platform: 'discord', account: user.username ? `@${user.username}` : `dc:${user.id}` };
    const token = interaction.token, data = interaction.data ?? {};
    const run = (event, original) => () => this.enqueue(base.userId, () => this.engine.handle({ ...base, ...event }, this.io(token, { original })));
    if (interaction.type === INTERACTION.COMMAND) {
      if (data.name === 'logo') {
        const id = data.options?.find(o => o.name === 'image')?.value, attachment = data.resolved?.attachments?.[id];
        return { response: { type: RESPONSE.DEFERRED_MESSAGE, data: { flags: EPHEMERAL } }, after: () => this.enqueue(base.userId, async () => {
          const io = this.io(token, { original: true });
          if (this.engine.wantsPhoto && !this.engine.wantsPhoto(base.userId)) return io.send({ text: 'Start with /launch: I ask for the logo once the name and ticker are in.' });
          let dataUrl; try { dataUrl = await this.api.downloadImage(attachment); } catch (error) { return io.send({ text: error.message, input: { kind: 'image' } }); }
          return this.engine.handle({ ...base, type: 'photo', photo: { dataUrl } }, io);
        }) };
      }
      const args = (data.options ?? []).map(o => String(o.value));
      return { response: { type: RESPONSE.DEFERRED_MESSAGE, data: { flags: EPHEMERAL } }, after: run({ type: 'command', command: data.name === 'menu' ? 'menu' : data.name, args }, true) };
    }
    if (interaction.type === INTERACTION.COMPONENT) {
      const id = String(data.custom_id ?? '');
      if (id === 'in') {
        const input = this.engine.sessions?.get(base.userId)?.lastInput;
        const s = this.engine.sessions?.get(base.userId);
        if (!input || input.kind === 'image' || !s?.flow) return { response: { type: RESPONSE.MESSAGE, data: { content: 'Nothing to enter right now. Use /menu.', flags: EPHEMERAL } }, after: null };
        return { response: { type: RESPONSE.MODAL, data: modalFor(input) }, after: null };
      }
      // A question's buttons go once one is pressed, so Confirm cannot be pressed twice and an old step cannot run again.
      if (ONE_TAP.test(id)) return { response: { type: RESPONSE.UPDATE_MESSAGE, data: { components: [] } }, after: run({ type: 'button', data: id }, false) };
      return { response: { type: RESPONSE.DEFERRED_UPDATE }, after: run({ type: 'button', data: id }, false) };
    }
    if (interaction.type === INTERACTION.MODAL_SUBMIT) {
      const value = data.components?.[0]?.components?.[0]?.value ?? '';
      return { response: { type: RESPONSE.DEFERRED_MESSAGE, data: { flags: EPHEMERAL } }, after: run({ type: 'text', text: String(value) }, true) };
    }
    return { response: { type: RESPONSE.MESSAGE, data: { content: 'Not supported.', flags: EPHEMERAL } }, after: null };
  }
  /** The HTTP handler for POST /api/discord/interactions. */
  async handle(req, res) {
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > MAX_BODY) { res.writeHead(413).end(); return; } chunks.push(chunk); }
    const raw = Buffer.concat(chunks);
    if (!verifySignature(this.publicKey, req.headers['x-signature-ed25519'], req.headers['x-signature-timestamp'], raw, { now: this.now() })) { res.writeHead(401, { 'Content-Type': 'text/plain' }).end('invalid request signature'); return; }
    let interaction; try { interaction = JSON.parse(raw.toString()); } catch { res.writeHead(400).end(); return; }
    const { response, after } = this.route(interaction);
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(response));
    if (after) setImmediate(after);
  }
}
