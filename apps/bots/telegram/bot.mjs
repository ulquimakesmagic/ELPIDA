// The Telegram front-end of the Elpida bot (apps/bots/core/engine.mjs). Plain Bot API over fetch, long polling, private
// chats only. Only the server holding the failover lock polls (apps/api/active-lease.mjs), so Oracle and Altare never
// answer the same update. The bot token never appears in logs or errors.

import { MAX_BACKGROUND_BYTES } from '../core/pnl-card.mjs';
import { ICONS, drawIcons, loadCustomEmoji } from '../core/icons.mjs';
import { ONE_TAP } from '../core/engine.mjs';
import { BUTTON_CHARS, buttonWidth, fitsRow } from '../core/nav.mjs';

const API = 'https://api.telegram.org';
/** How long custom emoji stay off after Telegram refuses them (for example when the owner's Premium lapses). */
export const CUSTOM_EMOJI_OFF_MS = 60 * 60_000;
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const MAX_CLIP_BYTES = MAX_BACKGROUND_BYTES;
/** How long an error note under a pressed button stays before it clears itself. */
export const NOTICE_MS = 60_000;   // the most a bot can download from Telegram

/**
 * **bold**, `code`, [text](https://…) and {e:icon} to Telegram HTML, everything else escaped. `emoji` maps icon names to Elpida's custom
 * emoji ids; an icon without one is drawn as its plain emoji.
 */
export function toHtml(text, emoji = {}) {
  const escaped = String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const marked = escaped.replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
    // [text](https://…) as a named link (25 Dec 2026); the address is already escaped, and quotes cannot appear in it.
    .replace(/\[([^\]\n]{1,64})\]\((https:\/\/[^\s()"<>]+)\)/g, '<a href="$2">$1</a>');
  return drawIcons(marked, (name, plain) => (emoji[name] ? `<tg-emoji emoji-id="${emoji[name]}">${plain}</tg-emoji>` : plain));
}
const STYLES = new Set(['success', 'danger', 'primary']);
export { BUTTON_CHARS, buttonWidth };
/** Rows split until every label fits its share of the width; a label too long even alone is shortened. */
export function reflow(rows) {
  const out = [];
  const place = row => {
    if (fitsRow(row) || row.length === 1) { out.push(row.length === 1 && !fitsRow(row) ? [{ ...row[0], label: `${[...row[0].label].slice(0, BUTTON_CHARS[1] - (row[0].icon ? 3 : 1)).join('')}…` }] : row); return; }
    const half = Math.ceil(row.length / 2); place(row.slice(0, half)); place(row.slice(half));
  };
  for (const row of rows ?? []) if (row?.length) place(row);
  return out;
}
/** Engine buttons as an inline keyboard: callback, link (url) or copy buttons, with an icon and a colour where given. */
export function keyboard(buttons, emoji = {}) {
  if (!buttons?.length) return undefined;
  const one = b => {
    const custom = b.icon && emoji[b.icon], plain = b.icon && ICONS[b.icon];
    const out = { text: String(custom || !plain ? b.label : `${plain} ${b.label}`).slice(0, 64) };
    if (custom) out.icon_custom_emoji_id = custom;
    if (STYLES.has(b.style)) out.style = b.style;
    if (b.url) out.url = b.url;
    else if (b.copy) out.copy_text = { text: String(b.copy).slice(0, 256) };
    else out.callback_data = String(b.data).slice(0, 64);
    return out;
  };
  return { inline_keyboard: reflow(buttons).map(row => row.map(one)) };
}
const usesCustom = (text, buttons, emoji) => Object.keys(emoji).length > 0 && (/\{e:[a-z0-9]+\}/.test(String(text ?? '')) || (buttons ?? []).some(r => r.some(b => b.icon && emoji[b.icon])));

/** The engine event for one Telegram update, or null when the bot should ignore it. */
export function toEvent(update, botUsername = '') {
  const msg = update.message, cb = update.callback_query;
  const from = msg?.from ?? cb?.from, chat = msg?.chat ?? cb?.message?.chat;
  if (!from || from.is_bot || chat?.type !== 'private') return null;
  const base = { userId: `tg:${from.id}`, platform: 'telegram', account: from.username ? `@${from.username}` : `tg:${from.id}`, chatId: chat.id };
  // onCard: the button is on a token card (it has the card's Refresh button), which stays in the chat. Read from the
  // message itself, so it holds for cards sent before a restart.
  if (cb) return { ...base, type: 'button', data: cb.data ?? '', callbackId: cb.id, messageId: cb.message?.message_id, onCard: (cb.message?.reply_markup?.inline_keyboard ?? []).flat().some(b => /^xr:c[0-9a-z]{1,10}:r$/.test(b?.callback_data ?? '')) };
  const text = String(msg.text ?? msg.caption ?? '');
  if (msg.photo?.length || (msg.document && /^image\/(png|jpeg|webp|gif)$/.test(msg.document.mime_type ?? ''))) {
    const file = msg.photo?.length ? msg.photo[msg.photo.length - 1] : msg.document;
    return { ...base, type: 'photo', fileId: file.file_id, fileSize: file.file_size ?? 0, text, messageId: msg.message_id };
  }
  // A short clip for a PnL video: a video, a GIF (Telegram sends it as an MP4 animation) or a video file.
  const clip = msg.video ?? msg.animation ?? (msg.document && /^video\/(mp4|quicktime|webm)$/.test(msg.document.mime_type ?? '') ? msg.document : null);
  if (clip) return { ...base, type: 'video', fileId: clip.file_id, fileSize: clip.file_size ?? 0, duration: clip.duration ?? null, text, messageId: msg.message_id };
  const m = text.match(/^\/([a-zA-Z0-9_]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/);
  if (m && (!m[2] || !botUsername || m[2].toLowerCase() === botUsername.toLowerCase())) return { ...base, type: 'command', command: m[1].toLowerCase(), args: (m[3] ?? '').trim().split(/\s+/).filter(Boolean), messageId: msg.message_id };
  return { ...base, type: 'text', text, messageId: msg.message_id };
}

/** Detects a picture's type from its first bytes. */
export function imageType(bytes) {
  const b = Buffer.from(bytes);
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  if (/^GIF8[79]a/.test(b.subarray(0, 6).toString())) return 'image/gif';
  return null;
}

export class TelegramApi {
  constructor(token, { fetchImpl = globalThis.fetch } = {}) {
    if (!/^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(String(token ?? ''))) throw new Error('TELEGRAM_BOT_TOKEN is not a Telegram bot token.');
    this.token = token; this.fetch = fetchImpl;
  }
  async call(method, params = {}, { timeoutMs = 15_000 } = {}) {
    let response;
    try { response = await this.fetch(`${API}/bot${this.token}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params), signal: AbortSignal.timeout(timeoutMs) }); }
    catch (error) { throw Object.assign(new Error(`Telegram ${method} unreachable`), { code: error.name === 'TimeoutError' ? 'timeout' : 'network' }); }
    const body = await response.json().catch(() => ({}));
    if (!body.ok) throw Object.assign(new Error(`Telegram ${method} failed: ${String(body.description ?? response.status).slice(0, 120)}`), { code: body.error_code ?? response.status, retryAfter: body.parameters?.retry_after });
    return body.result;
  }
  /** A call with files (multipart), for the emoji pack: `files` maps attach names to { bytes, filename, type }. */
  async callForm(method, fields = {}, files = {}, { timeoutMs = 60_000 } = {}) {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, typeof v === 'string' ? v : JSON.stringify(v));
    for (const [k, f] of Object.entries(files)) form.append(k, new Blob([f.bytes], { type: f.type }), f.filename);
    let response;
    try { response = await this.fetch(`${API}/bot${this.token}/${method}`, { method: 'POST', body: form, signal: AbortSignal.timeout(timeoutMs) }); }
    catch (error) { throw Object.assign(new Error(`Telegram ${method} unreachable`), { code: error.name === 'TimeoutError' ? 'timeout' : 'network' }); }
    const body = await response.json().catch(() => ({}));
    if (!body.ok) throw Object.assign(new Error(`Telegram ${method} failed: ${String(body.description ?? response.status).slice(0, 160)}`), { code: body.error_code ?? response.status, retryAfter: body.parameters?.retry_after });
    return body.result;
  }
  /** A file the user sent, as bytes (bots can download up to 20 MB), or throws a plain reason. */
  async downloadFile(fileId, maxBytes, tooBig) {
    const file = await this.call('getFile', { file_id: fileId });
    if (!file.file_path || (file.file_size ?? 0) > maxBytes) throw new Error(tooBig);
    const response = await this.fetch(`${API}/file/bot${this.token}/${file.file_path}`, { signal: AbortSignal.timeout(60_000) }).catch(() => null);
    if (!response?.ok) throw new Error('That file could not be downloaded. Send it again.');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > maxBytes) throw new Error(tooBig);
    return bytes;
  }
  /** The user's current profile photo as bytes, or null when they have none or hide it from bots. */
  async profilePhoto(userId) {
    const id = Number(String(userId).match(/^tg:(\d{1,20})$/)?.[1]); if (!id) return null;
    const sizes = (await this.call('getUserProfilePhotos', { user_id: id, limit: 1 }))?.photos?.[0] ?? [];
    const pick = [...sizes].sort((a, b) => a.width - b.width).find(p => p.width >= 300) ?? sizes.at(-1);
    return pick ? this.downloadFile(pick.file_id, MAX_PHOTO_BYTES, 'That photo is too large.') : null;
  }
  /** A photo the user sent, as a data URL, or throws when it is too large or not an image. */
  async downloadImage(fileId) {
    const file = await this.call('getFile', { file_id: fileId });
    if (!file.file_path || (file.file_size ?? 0) > MAX_PHOTO_BYTES) throw new Error('Use a logo up to 5 MB.');
    const response = await this.fetch(`${API}/file/bot${this.token}/${file.file_path}`, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (!response?.ok) throw new Error('That picture could not be downloaded. Send it again.');
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_PHOTO_BYTES) throw new Error('Use a logo up to 5 MB.');
    const type = imageType(bytes);
    if (!type) throw new Error('Send the logo as a PNG, JPG, WebP or GIF picture.');
    return `data:${type};base64,${bytes.toString('base64')}`;
  }
}

/**
 * No link previews, except a picture the message asks for (a token's banner above its info card, 28 Dec 2026): only an
 * https address, shown large above the text.
 */
export function linkPreview(url) {
  let u = null; try { u = url ? new URL(String(url)) : null; } catch { u = null; }
  if (!u || u.protocol !== 'https:' || u.username || u.password || String(url).length > 500) return { disable_web_page_preview: true };
  return { link_preview_options: { url: u.href, prefer_large_media: true, show_above_text: true } };
}
export const COMMANDS = [
  ['home', 'Addresses, balances and positions'], ['guide', 'How to use every part of the bot'], ['launch', 'Launch a token'], ['buy', 'Buy a token'], ['sell', 'Sell a token'], ['positions', 'Your open positions and profit'], ['trades', 'Past trades and their PnL'],
  ['trending', 'Most traded Elpida tokens'], ['runners', 'Fastest-rising Elpida tokens'], ['s', 'Search a token by ticker, name or address'],
  ['cash', 'Your USDC cash: buy and launch on any chain'], ['swap', 'Swap any coin into any other, on any network'], ['orders', 'Take profit, stop loss and trailing stops'], ['alerts', 'Which messages reach you, and token alerts'], ['rewards', 'Your tier, cashback and referral rewards'], ['referrals', 'People you referred'], ['stats', 'Your volume, PnL and stats card'], ['deposit', 'Where to send coins'], ['withdraw', 'Send coins out'], ['wallets', 'Your wallets'], ['profiles', 'Wallet sets to trade with'], ['generate', 'Make new wallets'], ['balance', 'Balances on every network'],
  ['split', 'Split funds across your wallets'], ['consolidate', 'Gather funds into one wallet'], ['send', 'Send to a Telegram @username'], ['burn', 'Burn a token'], ['lock', 'Lock a token'],
  ['launches', 'Tokens you launched'], ['chains', 'Networks and what each supports'], ['settings', 'Slippage and authenticator code'], ['import', 'Import a wallet'],
  ['export', 'Show a private key'], ['2fa', 'Set up your authenticator code'], ['docs', 'How Elpida works'], ['support', 'Get help'], ['myid', 'Your Telegram user id'], ['help', 'What this bot can do'], ['cancel', 'Stop what you are doing']];
/** Shown only in the admins' own chats (Telegram's per-chat command scope). */
export const ADMIN_COMMANDS = [['admin', 'Admin: stats, broadcast, message, ban']];

export class TelegramBot {
  /** canRun(): true while this server may act (holds the failover lock). */
  constructor({ api, engine, canRun = () => true, log = () => {}, sleep = ms => new Promise(r => setTimeout(r, ms)), emoji = loadCustomEmoji(), now = () => Date.now() }) {
    Object.assign(this, { api, engine, canRun, log, sleep, emoji, now });
    this.offset = 0; this.running = false; this.queues = new Map(); this.username = ''; this.customOffUntil = 0;
    // The chat's current screen (one message id per chat), receipts that stay, and media messages that cannot be edited as text.
    this.screens = new Map(); this.kept = new Set(); this.media = new Set(); this.cards = new Set();
    // A clip a user saved for PnL videos is downloaded again by its Telegram file id.
    if (engine && !engine.fetchClip) engine.fetchClip = fileId => this.api.downloadFile(fileId, MAX_CLIP_BYTES, 'That background is too large now. Send a new one.');
    if (engine && !engine.fetchAvatar) engine.fetchAvatar = userId => this.api.profilePhoto(userId);
  }
  /** Custom emoji ids to use now: none while Telegram is refusing them. */
  customEmoji() { return this.now() < this.customOffUntil ? {} : this.emoji; }
  /** sendMessage, and once more with plain emoji if Telegram refuses the custom ones. */
  async sendMessage(chatId, { text, buttons, secret, silent = false, preview = null }) {
    // Silent: the message arrives without a sound (a kind the user set to Silent in /alerts).
    const body = emoji => ({ chat_id: chatId, text: toHtml(String(text ?? '').slice(0, 3900), emoji), parse_mode: 'HTML', ...linkPreview(preview), ...(secret ? { protect_content: true } : {}), ...(silent ? { disable_notification: true } : {}), ...(keyboard(buttons, emoji) ? { reply_markup: keyboard(buttons, emoji) } : {}) });
    const emoji = this.customEmoji();
    try { return await this.api.call('sendMessage', body(emoji)); }
    catch (error) {
      if (error.code !== 400 || !usesCustom(text, buttons, emoji)) throw error;
      const sent = await this.api.call('sendMessage', body({}));
      this.customOffUntil = this.now() + CUSTOM_EMOJI_OFF_MS;
      this.log({ event: 'telegram_custom_emoji_off', minutes: CUSTOM_EMOJI_OFF_MS / 60_000 });
      return sent;
    }
  }
  /** editMessageText, and once more with plain emoji if Telegram refuses the custom ones. */
  async editMessage(chatId, messageId, { text, buttons, preview = null }) {
    const body = emoji => ({ chat_id: chatId, message_id: messageId, text: toHtml(String(text ?? '').slice(0, 3900), emoji), parse_mode: 'HTML', ...linkPreview(preview), reply_markup: keyboard(buttons, emoji) ?? { inline_keyboard: [] } });
    const emoji = this.customEmoji();
    try { return await this.api.call('editMessageText', body(emoji)); }
    catch (error) { if (error.code !== 400 || /not modified/i.test(String(error.message ?? '')) || !usesCustom(text, buttons, emoji)) throw error; return this.api.call('editMessageText', body({})); }
  }
  /**
   * A picture, video or file with a caption and buttons (PnL cards, 21 Dec 2026). With messageId it replaces the media
   * of that message in place (editMessageMedia), so switching a card's background does not post it again.
   */
  async sendMedia(chatId, { kind = 'photo', bytes, filename, type, caption = '', buttons, width, height, messageId = null, silent = false }) {
    const field = kind === 'video' ? 'video' : kind === 'document' ? 'document' : 'photo';
    const fields = emoji => {
      const markup = keyboard(buttons, emoji), text = toHtml(String(caption ?? '').slice(0, 1000), emoji);
      if (messageId) return { chat_id: chatId, message_id: messageId, media: { type: field, media: 'attach://file', caption: text, parse_mode: 'HTML', ...(kind === 'video' ? { width, height, supports_streaming: true } : {}) }, reply_markup: markup ?? { inline_keyboard: [] } };
      return { chat_id: chatId, caption: text, parse_mode: 'HTML', ...(markup ? { reply_markup: markup } : {}), ...(silent ? { disable_notification: true } : {}), ...(kind === 'video' ? { width, height, supports_streaming: true } : {}) };
    };
    const files = { [messageId ? 'file' : field]: { bytes, filename, type } };
    const method = messageId ? 'editMessageMedia' : kind === 'video' ? 'sendVideo' : kind === 'document' ? 'sendDocument' : 'sendPhoto';
    const emoji = this.customEmoji();
    try { return await this.api.callForm(method, fields(emoji), files, { timeoutMs: 120_000 }); }
    catch (error) { if (error.code !== 400 || !usesCustom(caption, buttons, emoji)) throw error; return this.api.callForm(method, fields({}), files, { timeoutMs: 120_000 }); }
  }
  /** Whether a message is a receipt to keep: it links a transaction on an explorer. */
  static isReceipt(text) { return /https:\/\/\S+\/tx\/[0-9A-Za-z]{20,}/.test(String(text ?? '')); }
  // Message ids count up per chat, so a remembered id carries its chat: id 42 in one chat is not id 42 in another.
  remember(set, chatId, id) { if (id == null) return; set.add(`${chatId}:${id}`); if (set.size > 5000) set.delete(set.values().next().value); }
  marked(set, chatId, id) { return id != null && set.has(`${chatId}:${id}`); }
  async deleteMessage(chatId, messageId) { if (messageId) await this.api.call('deleteMessage', { chat_id: chatId, message_id: messageId }).catch(() => {}); }
  /** Shows one message for an event: the screen logic described in io(). */
  /**
   * One message at a time per turn. A trade's progress lines are sent without waiting; unchained, a late "Waiting for
   * confirmation" edit could land after the result and hide it, or two new messages could each replace the other.
   */
  show(event, turn, m) {
    const run = turn.chain.then(() => this.showNow(event, turn, m));
    turn.chain = run.catch(() => {});
    return run;
  }
  /** Whether a message is a token card, which stays in the chat (Malik, 26 Dec 2026: cards keep their value for months). */
  isCard(event, id) { return id != null && (this.marked(this.cards, event.chatId, id) || (id === event.messageId && !!event.onCard)); }
  async showNow(event, turn, { text, buttons, secret = false, deleteAfterMs = 0, notice = false, card = false, preview = null }) {
    const chatId = event.chatId, receipt = TelegramBot.isReceipt(text);
    // Apart from the screen: secrets, self-deleting messages, and an error under a button (cleared after a while).
    if (secret || deleteAfterMs > 0 || (notice && event.type === 'button')) {
      const sent = await this.sendMessage(chatId, { text, buttons, secret });
      const after = deleteAfterMs > 0 ? deleteAfterMs : notice ? NOTICE_MS : 0;
      if (after > 0) setTimeout(() => this.deleteMessage(chatId, sent?.message_id), after).unref?.();
      return sent;
    }
    // Which message to edit: this turn's screen, else the pressed message unless it is a receipt or a media message.
    let target = turn.screen ?? (event.type === 'button' && event.messageId && !this.marked(this.kept, chatId, event.messageId) && !this.marked(this.media, chatId, event.messageId) ? event.messageId : null);
    if (target && this.marked(this.kept, chatId, target)) target = null;
    // A card is only ever edited into a card (its Refresh); anything else a card's button opens comes below it.
    if (target && !card && this.isCard(event, target)) target = null;
    if (target) {
      try {
        const edited = await this.editMessage(chatId, target, { text, buttons, preview });
        turn.screen = target; this.screens.set(chatId, target);
        if (card) this.remember(this.cards, chatId, target);
        if (receipt) { this.remember(this.kept, chatId, target); turn.screen = null; }
        return edited;
      } catch (error) {
        if (/not modified/i.test(String(error.message ?? error.description ?? ''))) { turn.screen = target; return null; }
        if (/no text in the message|message to edit not found|can't be edited/i.test(String(error.message ?? ''))) this.remember(this.media, chatId, target);
        // Falls through to a new message.
      }
    }
    const sent = await this.sendMessage(chatId, { text, buttons, preview });
    const id = sent?.message_id ?? null, previous = this.screens.get(chatId);
    // A message that comes after the turn has ended (Relay says the cash arrived, minutes later) lands below without
    // removing whatever screen the user has open by then.
    if (turn.closed) { if (receipt) this.remember(this.kept, chatId, id); return sent; }
    // A new screen replaces the old one (unless the old one is a receipt), and a typed command or answer is tidied away.
    if (!turn.cleaned) {
      turn.cleaned = true;
      if (previous && previous !== id && previous !== target && !this.marked(this.kept, chatId, previous) && !this.isCard(event, previous)) await this.deleteMessage(chatId, previous);
      if (event.type !== 'button' && event.messageId && (event.type === 'command' || event.type === 'text')) await this.deleteMessage(chatId, event.messageId);
    }
    if (receipt) { this.remember(this.kept, chatId, id); turn.screen = null; } else turn.screen = id;
    if (id != null) this.screens.set(chatId, id);
    if (card) this.remember(this.cards, chatId, id);
    return sent;
  }
  io(event) {
    const turn = { screen: null, cleaned: false, closed: false, chain: Promise.resolve() };
    return {
      // Pictures and videos. replace: true swaps the media of the message whose button was pressed; editId: of that message.
      sendMedia: async ({ replace = false, editId = null, ...media }) => {
        if (editId) {
          try { return await this.sendMedia(event.chatId, { ...media, messageId: editId }); }
          catch (error) { if (/not modified/i.test(String(error.message ?? ''))) return { message_id: editId }; }
        }
        if (replace && event.type === 'button' && event.messageId) {
          try { return await this.sendMedia(event.chatId, { ...media, messageId: event.messageId }); }
          catch (error) { if (/not modified/i.test(String(error.message ?? ''))) return null; }
        }
        const sent = await this.sendMedia(event.chatId, media);
        this.remember(this.media, event.chatId, sent?.message_id);
        return sent;
      },
      // One screen per chat (Malik, 22 Dec 2026: "the commands send new messages instead of it being relative and
      // navigational with each other"). A button edits the message it was pressed on; every later message of the same
      // turn edits that screen again (progress, then the result). A typed command or answer opens the screen at the
      // bottom of the chat and removes the old screen and what was typed, so nothing stacks. Kept apart: secrets and
      // messages that delete themselves, notices (an error under a button), and receipts with a transaction link,
      // which stay in the chat and are never edited over.
      close: () => { turn.closed = true; },
      send: async m => this.show(event, turn, m),
      replace: async m => this.show(event, turn, m),
      // The message this turn's screen is on, for a card that keeps itself up to date.
      screenId: () => turn.screen,
      // A live card (26 Dec 2026): edits one card message (`at`, else this turn's screen) and nothing else. A card stays
      // in the chat, so it is edited wherever it is; any other screen only while it is the one on screen. False once it
      // cannot be edited or is a receipt.
      live: async (m, at = turn.screen) => {
        if (!at || !this.canRun() || this.marked(this.kept, event.chatId, at)) return false;
        if (!this.marked(this.cards, event.chatId, at) && this.screens.get(event.chatId) !== at) return false;
        try { await this.editMessage(event.chatId, at, m); return true; }
        catch (error) { return /not modified/i.test(String(error.message ?? '')) || (error.retryAfter != null); }
      },
      deleteIncoming: async () => { if (event.messageId && event.type !== 'button') await this.api.call('deleteMessage', { chat_id: event.chatId, message_id: event.messageId }).catch(() => {}); },
    };
  }
  async process(update) {
    const event = toEvent(update, this.username);
    if (!event) return;
    const io = this.io(event);
    try { await this.route(event, io); } finally { io.close(); }
  }
  async route(event, io) {
    if (event.type === 'button') {
      this.api.call('answerCallbackQuery', { callback_query_id: event.callbackId }).catch(() => {});
      // A question's buttons go once one is pressed, so Confirm cannot be tapped twice and an old step cannot run again.
      // Awaited, so it cannot land after the screen is edited and wipe the new buttons.
      if (ONE_TAP.test(event.data) && event.messageId) await this.api.call('editMessageReplyMarkup', { chat_id: event.chatId, message_id: event.messageId, reply_markup: { inline_keyboard: [] } }).catch(() => {});
    }
    // A clip or picture for a PnL video goes to the engine as bytes, only while it is waiting for one.
    if ((event.type === 'video' || event.type === 'photo') && this.engine.wantsClip?.(event.userId)) {
      const tooBig = `That file is over ${MAX_CLIP_BYTES / 1024 / 1024} MB. Send a smaller photo or a shorter clip.`;
      if (event.fileSize > MAX_CLIP_BYTES) { await io.send({ text: tooBig }); return; }
      try { event.clip = { bytes: await this.api.downloadFile(event.fileId, MAX_CLIP_BYTES, tooBig), kind: event.type, fileId: event.fileId }; }
      catch (error) { await io.send({ text: error.message }); return; }
      event.type = 'clip';
      await this.engine.handle(event, io); return;
    }
    if (event.type === 'video') { event.type = 'text'; event.text = ''; return this.engine.handle(event, io); }
    if (event.type === 'photo') {
      if (this.engine.wantsPhoto && !this.engine.wantsPhoto(event.userId)) { event.type = 'text'; event.text = ''; return this.engine.handle(event, io); }
      try { event.photo = { dataUrl: await this.api.downloadImage(event.fileId) }; }
      catch (error) { await io.send({ text: error.message }); return; }
    }
    await this.engine.handle(event, io);
  }
  /** One user's updates run in order; different users run side by side. */
  enqueue(update) {
    const id = String(update.message?.from?.id ?? update.callback_query?.from?.id ?? 'anon');
    const prev = this.queues.get(id) ?? Promise.resolve();
    const next = prev.then(() => this.process(update)).catch(error => this.log({ event: 'telegram_update_failed', code: String(error.code ?? 'Error').slice(0, 40) })).finally(() => { if (this.queues.get(id) === next) this.queues.delete(id); });
    this.queues.set(id, next);
  }
  async start() {
    this.running = true;
    try { const me = await this.api.call('getMe'); this.username = me.username ?? ''; if (this.engine && this.username) this.engine.botUsername = this.username; await this.api.call('deleteWebhook', { drop_pending_updates: false }); await this.registerCommands(); }
    catch (error) { this.log({ event: 'telegram_start_failed', code: String(error.code ?? 'Error').slice(0, 40) }); }
    this.log({ event: 'telegram_bot_started', username: this.username || null });
    this.loop = this.poll();
    return this;
  }
  /**
   * The command menu, set by the bot itself at every start (Malik, 21 Dec 2026: "are the commands updated or do i have
   * to manually update them"): everyone's list, then the same list plus /admin in each admin's own chat.
   */
  async registerCommands() {
    const list = c => c.map(([command, description]) => ({ command, description }));
    await this.api.call('setMyCommands', { commands: list(COMMANDS) });
    for (const id of this.engine.admins ?? []) {
      const chat = String(id).match(/^tg:(\d{1,20})$/)?.[1];
      if (!chat) continue;
      try { await this.api.call('setMyCommands', { commands: list([...COMMANDS, ...ADMIN_COMMANDS]), scope: { type: 'chat', chat_id: Number(chat) } }); }
      catch (error) { this.log({ event: 'telegram_admin_commands_failed', code: String(error.code ?? 'Error').slice(0, 40) }); }
    }
  }
  async poll() {
    let backoff = 1000;
    while (this.running) {
      if (!this.canRun()) { await this.sleep(5000); continue; }
      try {
        const updates = await this.api.call('getUpdates', { offset: this.offset, timeout: 25, allowed_updates: ['message', 'callback_query'] }, { timeoutMs: 35_000 });
        for (const u of updates) { this.offset = Math.max(this.offset, u.update_id + 1); this.enqueue(u); }
        backoff = 1000;
        // Telegram holds an empty poll for 25 seconds; a quick empty answer must not turn into a busy loop.
        if (!updates.length) await this.sleep(250);
      } catch (error) {
        if (!this.running) break;
        // 409: another process is polling this bot (or a webhook is set); wait for it to stop.
        const wait = error.retryAfter ? error.retryAfter * 1000 : error.code === 409 ? 30_000 : backoff;
        this.log({ event: 'telegram_poll_error', code: String(error.code ?? 'Error').slice(0, 40), waitMs: wait });
        await this.sleep(wait); backoff = Math.min(backoff * 2, 60_000);
      }
    }
  }
  async stop() { this.running = false; await Promise.allSettled([...this.queues.values()]); }
}
