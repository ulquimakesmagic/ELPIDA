// PnL share cards and short videos in the chat bots (Malik, 21 Dec 2026: "new designs for the bot, much much more
// better 4k designs … capable of making pnl unto short videos"). The scene is shared with the site
// (apps/web/pnl-scene.mjs); here sharp draws it to a 4K picture, and ffmpeg, when the server has it, turns frames into
// an MP4. Figures come from the bot's own trades: what each buy cost and each sale returned in dollars, and what the
// user's wallets hold now at the market price.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backgroundSvg, sceneOps, opsToSvg, sceneSize, lookOf, nextTheme, themeOf, drift, formatUsd, formatPct, VIDEO, chainIconFile } from '../../web/pnl-scene.mjs';
import { SolanaTokenMover } from './token-movers.mjs';
import { SOL_MINT } from './any-token.mjs';

const SOLANA = 'solana';
const esc = s => String(s ?? '').replace(/[*`{}]/g, '');
/** The coin each network pays in, priced from its wrapped token on a main network. */
export const NATIVE_PRICE_REFS = Object.freeze({
  SOL: ['solana', SOL_MINT],
  ETH: ['ethereum-mainnet', '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2'],
  BNB: ['bnb-mainnet', '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c'],
  HYPE: ['hyperevm-mainnet', '0x5555555555555555555555555555555555555555'],
});
const NATIVE_PRICE_MS = 120_000;
/** Pictures are fetched only from the data sources' own image hosts. */
export const ICON_HOSTS = Object.freeze(['dexscreener.com', 'codex.io']);
const ICON_MAX_BYTES = 2_000_000;
export const VIDEO_EDGE = 1920, PREVIEW_EDGE = 2560, FILE_EDGE = 3840;
const VIDEO_COOLDOWN_MS = 60_000;

const units = (v, d) => Number(BigInt(v)) / 10 ** Number(d);
/**
 * Dollar profit and loss from the bot's trades. A trade has usd when its dollar value was known when it ran (cash
 * trades, and trades recorded after this change); others are valued in the network's coin at today's coin price.
 */
export function pnlInUsd(trades, { held = 0n, decimals = 18, priceUsd = null, nativeUsd = null, nativeDecimals = 18 }) {
  let bought = 0, sold = 0, buys = 0, unknown = false;
  for (const t of trades) {
    let usd = t.usd == null ? null : Number(t.usd);
    if (usd == null) usd = BigInt(t.native) > 0n && nativeUsd ? units(t.native, nativeDecimals) * nativeUsd : null;
    if (usd == null) { unknown = true; continue; }
    if (t.side === 'buy') { bought += usd; buys++; } else sold += usd;
  }
  const holdUsd = priceUsd == null ? (BigInt(held) > 0n ? null : 0) : units(held, decimals) * priceUsd;
  if (!buys || unknown || holdUsd == null) return { known: false, boughtUsd: buys ? bought : null, soldUsd: sold, holdUsd };
  const pnlUsd = sold + holdUsd - bought;
  return { known: true, boughtUsd: bought, soldUsd: sold, holdUsd, pnlUsd, pnlPct: bought > 0 ? pnlUsd / bought * 100 : null };
}
const stamp = ms => { const d = new Date(ms); return `${d.getUTCDate()} ${d.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' })} ${d.getUTCFullYear()}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`; };

/* ---------- drawing ---------- */

let sharpLib = null;
const loadSharp = async () => { if (!sharpLib) { sharpLib = (await import('sharp')).default; try { sharpLib.cache(false); sharpLib.concurrency(1); } catch {} } return sharpLib; };

/** The finished card as a picture: JPEG for a chat preview, PNG for the 4K file. */
export async function renderCard(card, look, { edge = FILE_EDGE, format = 'png', icon = null, images = icon ? { icon } : {}, scene = sceneOps } = {}) {
  const sharp = await loadSharp(), L = lookOf(look), size = sceneSize(L.portrait, edge);
  const bg = await sharp(Buffer.from(backgroundSvg(L.theme, { portrait: L.portrait, ...size })), { limitInputPixels: false }).png().toBuffer();
  const fg = Buffer.from(opsToSvg(scene(card, L), { ...size, images }));
  const out = sharp(bg).composite([{ input: fg }]);
  return format === 'jpeg' ? out.jpeg({ quality: 90, chromaSubsampling: '4:4:4' }).toBuffer() : out.png({ compressionLevel: 8 }).toBuffer();
}

/** Whether ffmpeg can be started on this server. */
export function ffmpegReady(path = 'ffmpeg', spawnImpl = spawn) {
  return new Promise(resolve => {
    let p; try { p = spawnImpl(path, ['-hide_banner', '-version'], { stdio: 'ignore' }); } catch { resolve(false); return; }
    p.on('error', () => resolve(false)); p.on('exit', code => resolve(code === 0));
  });
}

/** The container of a clip a user sent, by its first bytes, for ffmpeg's -f; null when it is not a clip we take. */
export function clipFormat(bytes) {
  const b = Buffer.from(bytes ?? []);
  if (b.length > 12 && b.subarray(4, 8).toString('latin1') === 'ftyp') return 'mov';          // MP4 and MOV
  if (b.length > 4 && b.readUInt32BE(0) === 0x1a45dfa3) return 'matroska';                       // WebM and MKV
  if (/^GIF8[79]a/.test(b.subarray(0, 6).toString('latin1'))) return 'gif';
  return null;
}
export const CLIP_SECONDS = Object.freeze({ min: VIDEO.seconds, max: 10 });

/**
 * A short MP4 of the card: the figure counts up, the rows come in and sparks rise. Behind it, Elpida's artwork drifts,
 * or the user's own clip plays (Malik, 22 Dec 2026: "just make it possible for users to add short videos"), or their
 * photo drifts like the artwork. clip: { bytes, kind: 'video' | 'photo', seconds }.
 */
export async function renderVideo(card, look, { icon = null, images = icon ? { icon } : {}, clip = null, ffmpeg = 'ffmpeg', spawnImpl = spawn, edge = VIDEO_EDGE } = {}) {
  const sharp = await loadSharp(), L = lookOf(look), { width, height } = sceneSize(L.portrait, edge), bleed = .05;
  const video = clip?.kind === 'video';
  const format = video ? clipFormat(clip.bytes) : null;
  if (video && !format) throw Object.assign(new Error('Send the clip as an MP4, MOV, WebM or GIF.'), { code: 'clip_format' });
  const seconds = video ? Math.min(CLIP_SECONDS.max, Math.max(CLIP_SECONDS.min, Math.round(Number(clip.seconds) || CLIP_SECONDS.min))) : VIDEO.seconds;
  // A still background (artwork or the user's photo), larger than the card so it can drift.
  let bg = null;
  if (!video) {
    const BW0 = Math.round(width * (1 + 2 * bleed)), BH0 = Math.round(height * (1 + 2 * bleed));
    const source = clip?.kind === 'photo' ? sharp(clip.bytes, { animated: false, limitInputPixels: 50_000_000 }).rotate().resize(BW0, BH0, { fit: 'cover' })
      : sharp(Buffer.from(backgroundSvg(L.theme, { portrait: L.portrait, width, height, bleed })), { limitInputPixels: false });
    bg = await source.removeAlpha().raw().toBuffer({ resolveWithObject: true });
  }
  const dir = await mkdtemp(join(tmpdir(), 'elpida-pnl-')), file = join(dir, 'pnl.mp4'), input = join(dir, 'clip');
  try {
    let args;
    if (video) {
      await writeFile(input, clip.bytes);
      // The user's clip loops if it is short; the card frames (with see-through gaps) go on top. Only local files and
      // the pipe may be opened, so a crafted file cannot make ffmpeg fetch anything.
      args = ['-hide_banner', '-loglevel', 'error', '-y', '-protocol_whitelist', 'file,pipe', '-stream_loop', '-1', '-f', format, '-i', input,
        '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-r', String(VIDEO.fps), '-i', 'pipe:0',
        '-filter_complex', `[0:v]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=${VIDEO.fps},setsar=1[bg];[bg][1:v]overlay=format=auto,format=yuv420p[v]`,
        '-map', '[v]', '-map', '0:a?', '-c:a', 'aac', '-b:a', '128k', '-t', String(seconds),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-movflags', '+faststart', file];
    } else {
      args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${width}x${height}`, '-r', String(VIDEO.fps), '-i', 'pipe:0',
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', file];
    }
    const proc = spawnImpl(ffmpeg, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = ''; proc.stderr?.on('data', d => { err = (err + d).slice(-400); });
    const done = new Promise((resolve, reject) => { proc.on('error', reject); proc.on('exit', code => (code === 0 ? resolve() : reject(Object.assign(new Error(`ffmpeg stopped (${code}): ${err.trim().slice(0, 160)}`), { code: 'ffmpeg' })))); });
    const write = buf => new Promise((resolve, reject) => { proc.stdin.write(buf, e => (e ? reject(e) : resolve())); });
    // ffmpeg stops reading once the video is long enough; that is not an error.
    proc.stdin.on('error', () => {});
    const kill = setTimeout(() => proc.kill('SIGKILL'), 180_000);
    const frames = seconds * VIDEO.fps;
    // The card itself only changes while it animates in; it is drawn once per change, and the sparks over it each frame.
    let lastKey = null, lastCard = null;
    try {
      for (let i = 0; i < frames; i++) {
        const time = i / VIDEO.fps;
        // The card animates at 15 steps a second (half the frames), which keeps a video to well under a minute.
        const scene = sceneOps(card, L, time), still = sceneOps(card, L, Math.floor(time * 15) / 15);
        const main = opsToSvg({ ...still, ops: still.ops.filter(o => !o.fx) }, { width, height, images });
        if (main !== lastKey) { lastKey = main; lastCard = await sharp(Buffer.from(main)).png({ compressionLevel: 0 }).toBuffer(); }
        const sparks = { input: Buffer.from(opsToSvg({ ...scene, ops: scene.ops.filter(o => o.fx) }, { width, height })) };
        let frame;
        if (video) frame = await sharp(lastCard).composite([sparks]).ensureAlpha().raw().toBuffer();
        else {
          // The crop window: the card's size times the zoom, moved across the bleed.
          const d = drift(time), BW = bg.info.width, BH = bg.info.height;
          const cw = Math.min(BW, Math.round(width * d.scale)), ch = Math.min(BH, Math.round(height * d.scale));
          const left = Math.round((BW - cw) / 2 * (1 + d.dx)), top = Math.round((BH - ch) / 2 * (1 + d.dy));
          const base = await sharp(bg.data, { raw: { width: BW, height: BH, channels: 3 } }).extract({ left: Math.max(0, Math.min(BW - cw, left)), top: Math.max(0, Math.min(BH - ch, top)), width: cw, height: ch }).resize(width, height).png({ compressionLevel: 0 }).toBuffer();
          frame = await sharp(base).composite([{ input: lastCard }, sparks]).removeAlpha().raw().toBuffer();
        }
        if (proc.exitCode != null) break;
        await write(frame).catch(() => {});
      }
      proc.stdin.end();
      await done;
    } finally { clearTimeout(kill); }
    return { bytes: await readFile(file), width, height, seconds };
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

const chainIcons = new Map();
/** A network's icon from the site's own assets, as a PNG data URL (cached), or null. */
export async function chainIconData(key) {
  const file = chainIconFile(key); if (!file) return null;
  if (!chainIcons.has(file)) {
    chainIcons.set(file, (async () => {
      try { const sharp = await loadSharp(); return `data:image/png;base64,${(await sharp(await readFile(new URL(`../../web/assets/chains/${file}`, import.meta.url)), { density: 300 }).resize(256, 256, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer()).toString('base64')}`; }
      catch { return null; }
    })());
  }
  return chainIcons.get(file);
}

/** The bot's default drawing tools. Tests replace them. */
export const pnlTools = { renderCard, renderVideo, ffmpegReady };

/* ---------- the bot ---------- */

export function installPnl(Engine) {
  const P = Engine.prototype;
  P.pnl = function () { return this.pnlKit ?? pnlTools; };
  P.pnlLook = function (userId) { return lookOf(this.store.settings(userId).pnl); };

  /** Today's dollar price of a network's coin, cached for two minutes; null when unknown. */
  P.nativeUsd = async function (chain) {
    const sym = this.nativeOf(chain).symbol, ref = NATIVE_PRICE_REFS[sym]; if (!ref) return null;
    this.nativePrices ??= new Map();
    const hit = this.nativePrices.get(sym); if (hit && this.now() - hit.at < NATIVE_PRICE_MS) return hit.usd;
    const rows = await this.anyTools().lookup(ref[1], { fetchImpl: this.fetchImpl, codexKey: this.codexKey }).catch(() => []);
    const usd = rows.find(r => r.chain === ref[0])?.priceUsd ?? rows[0]?.priceUsd ?? null;
    if (usd) this.nativePrices.set(sym, { usd, at: this.now() });
    return usd;
  };
  /** The dollar value of a trade in a network's coin, when the coin's price is known. */
  P.tradeUsd = async function (chain, nativeAmount) {
    const usd = await this.nativeUsd(chain).catch(() => null);
    return usd ? units(nativeAmount, this.nativeOf(chain).decimals) * usd : null;
  };

  /** What all of the user's wallets hold of a token. */
  P.heldEverywhere = async function (userId, card) {
    let held = 0n;
    if (card.chain === SOLANA) {
      const conn = this.solanaConnection(); if (!conn) return null;
      const m = new SolanaTokenMover(conn, { address: card.address, program: card.program, decimals: card.decimals, symbol: card.symbol });
      for (const w of this.store.wallets(userId, 'solana')) held += await m.balance(w.address).catch(() => 0n);
      return held;
    }
    const provider = this.providerFor(this.netByKey(card.chain));
    for (const w of this.store.wallets(userId, 'evm')) held += BigInt(await this.tools().tokenBalance(provider, card.address, w.address).catch(() => 0n));
    return held;
  };

  /** The figures for a card, or throws a plain reason when they cannot be worked out. */
  P.pnlFigures = async function (userId, card, event = {}) {
    const trades = this.store.trades(userId, card.chain, card.address);
    if (!trades.some(t => t.side === 'buy')) throw new Error(`I have no buys of $${esc(card.symbol)} from this bot on record, so there is no PnL to show yet. PnL cards cover tokens you buy or launch here.`);
    const fresh = (await this.anyTools().lookup(card.address, { fetchImpl: this.fetchImpl, codexKey: this.codexKey }).catch(() => [])).find(d => d.chain === card.chain);
    const dex = fresh ?? card.dex ?? null, nat = this.nativeOf(card.chain);
    const [held, nativeUsd] = await Promise.all([this.heldEverywhere(userId, card), this.nativeUsd(card.chain).catch(() => null)]);
    let priceUsd = dex?.priceUsd ?? null;
    // No market price: value the holding by what selling it would return now.
    if (priceUsd == null && held > 0n && nativeUsd) {
      const w = this.wallets.defaultWallet(userId, card.chain === SOLANA ? 'solana' : 'evm');
      const q = await this.positionQuote(userId, card, w.id).catch(() => null);
      if (q?.price) priceUsd = units(q.price, nat.decimals) * nativeUsd;
    }
    const f = pnlInUsd(trades, { held: held ?? 0n, decimals: card.decimals, priceUsd, nativeUsd, nativeDecimals: nat.decimals });
    if (!f.known) throw new Error(`I could not price $${esc(card.symbol)} or ${nat.symbol} in dollars right now, so the PnL card would be wrong. Try again in a minute.`);
    const net = card.chain === SOLANA ? this.solanaLauncher?.net ?? null : this.netByKey(card.chain);
    return { symbol: card.symbol, name: card.name, chain: this.chainName(card.chain), chainKey: card.chain, test: net ? net.mainnet === false || /sepolia|testnet|devnet/i.test(`${net.key} ${net.name}`) : false,
      pnlUsd: f.pnlUsd, pnlPct: f.pnlPct, boughtUsd: f.boughtUsd, soldUsd: f.soldUsd, holdUsd: f.holdUsd,
      user: /^@[A-Za-z0-9_]{3,32}$/.test(String(event.account ?? '')) ? event.account : null, date: stamp(this.now()), iconUrl: dex?.icon ?? null };
  };

  /** The token's picture as a small PNG data URL, from the data sources' image hosts only; null otherwise. */
  P.pnlIcon = async function (url) {
    if (!url) return null;
    let u; try { u = new URL(url); } catch { return null; }
    if (u.protocol !== 'https:' || !ICON_HOSTS.some(h => u.hostname === h || u.hostname.endsWith(`.${h}`))) return null;
    this.pnlIcons ??= new Map(); if (this.pnlIcons.has(u.href)) return this.pnlIcons.get(u.href);
    let out = null;
    try {
      const r = await this.fetchImpl(u.href, { redirect: 'error', signal: AbortSignal.timeout(6_000) });
      const bytes = r.ok ? Buffer.from(await r.arrayBuffer()) : null;
      if (bytes && bytes.length <= ICON_MAX_BYTES) {
        const sharp = await loadSharp();
        out = `data:image/png;base64,${(await sharp(bytes, { animated: false, limitInputPixels: 25_000_000 }).resize(256, 256, { fit: 'cover' }).png().toBuffer()).toString('base64')}`;
      }
    } catch { out = null; }
    if (this.pnlIcons.size > 200) this.pnlIcons.clear();
    this.pnlIcons.set(u.href, out);
    return out;
  };

  const caption = (fig, look) => [`{e:pnl} **$${esc(fig.symbol)} PnL: ${formatUsd(fig.pnlUsd, true)} (${formatPct(fig.pnlPct)})**`,
    `Bought ${formatUsd(fig.boughtUsd)} · Sold ${formatUsd(fig.soldUsd)} · Holding ${formatUsd(fig.holdUsd)}`,
    `${themeOf(look.theme).name} · glow ${look.glow ? 'on' : 'off'} · shade ${look.overlay ? 'on' : 'off'}${fig.test ? ' · test network, no real value' : ''}. Your choices are saved for next time.`].join('\n');
  const controls = (id, look) => [
    [{ label: '◀ Art', data: `pv:${id}:art:-1` }, { label: 'Art ▶', data: `pv:${id}:art:1` }],
    [{ label: `Glow ${look.glow ? 'on' : 'off'}`, data: `pv:${id}:glow` }, { label: `Shade ${look.overlay ? 'on' : 'off'}`, data: `pv:${id}:overlay` }],
    [{ label: look.portrait ? 'Portrait' : 'Landscape', data: `pv:${id}:portrait` }, { label: `Name ${look.name ? 'on' : 'off'}`, data: `pv:${id}:name` }],
    [{ label: 'Video', data: `pm:${id}`, icon: 'chart', style: 'primary' }, { label: '4K file', data: `pf:${id}`, icon: 'receipt' }],
    [{ label: 'Token', data: `xr:${id}`, icon: 'refresh' }, { label: 'Home', data: 'menu', icon: 'home' }]];

  /** The pictures a card draws: the token's and the network's icon. Sets fig.chainIcon when the network icon loaded. */
  P.pnlImages = async function (fig) {
    const images = {}, icon = await this.pnlIcon(fig.iconUrl); if (icon) images.icon = icon;
    const chain = await chainIconData(fig.chainKey); if (chain) { images.chain = chain; fig.chainIcon = true; }
    return images;
  };

  /** The card as a picture with its switches. replace: swap the picture the user pressed under. */
  P.showPnl = async function (userId, io, id, event = {}, { replace = false } = {}) {
    const card = this.cardOf(userId, id), look = this.pnlLook(userId);
    if (!io.sendMedia) return io.send({ text: 'PnL cards show in Telegram and Discord.' });
    if (!replace) await io.send({ text: `{e:pending} Drawing your $${esc(card.symbol)} PnL card…`, deleteAfterMs: 15_000 });
    const fig = await this.pnlFigures(userId, card, event);
    const bytes = await this.pnl().renderCard(fig, look, { edge: PREVIEW_EDGE, format: 'jpeg', images: await this.pnlImages(fig) });
    this.store.audit(userId, 'pnl_card', { chain: card.chain, token: card.address, theme: look.theme });
    return io.sendMedia({ kind: 'photo', bytes, filename: 'elpida-pnl.jpg', type: 'image/jpeg', caption: caption(fig, look), buttons: controls(id, look), replace });
  };

  /** Waiting for the user's own clip or photo for a PnL video. */
  P.wantsClip = function (userId) { const s = this.sessions.get(userId); return !!s && s.expires > this.now() && s.flow === 'pnlclip'; };

  /** Makes and sends the video. clip: { bytes, kind, seconds } or null for Elpida's artwork. */
  P.sendPnlVideo = async function (userId, io, id, event, clip = null) {
    const card = this.cardOf(userId, id), look = this.pnlLook(userId);
    this.pnlVideoAt ??= new Map();
    const last = this.pnlVideoAt.get(userId) ?? 0;
    if (this.now() - last < VIDEO_COOLDOWN_MS) return io.send({ text: `You can make one video a minute. Try again in ${Math.ceil((VIDEO_COOLDOWN_MS - (this.now() - last)) / 1000)} seconds.` });
    const fig = await this.pnlFigures(userId, card, event);
    this.pnlVideoAt.set(userId, this.now());
    await io.send({ text: `{e:pending} Making your $${esc(card.symbol)} PnL video${clip ? ` over your ${clip.kind === 'photo' ? 'photo' : 'clip'}` : ''}. It takes about half a minute.` });
    // One video at a time on the server, so a queue of them cannot slow trading.
    this.pnlVideoQueue = (this.pnlVideoQueue ?? Promise.resolve()).catch(() => {}).then(async () =>
      this.pnl().renderVideo(fig, look, { images: await this.pnlImages(fig), clip, ffmpeg: this.ffmpegPath ?? 'ffmpeg' }));
    let v;
    try { v = await this.pnlVideoQueue; }
    catch (e) {
      this.log?.({ event: 'pnl_video_failed', code: String(e.code ?? e.name ?? 'Error').slice(0, 40) });
      if (e.code === 'clip_format') return io.send({ text: e.message });
      return io.send({ text: clip ? 'I could not make a video from that clip. Try another clip (MP4 works best), or use Elpida artwork.' : 'I could not make that video just now. The picture still works; try the video again in a minute.',
        buttons: [[{ label: 'Elpida artwork', data: `pm:${id}:art`, icon: 'pnl' }, { label: 'Card', data: `xp:${id}`, icon: 'pnl' }]] });
    }
    this.store.audit(userId, 'pnl_video', { chain: card.chain, token: card.address, theme: look.theme, background: clip ? clip.kind : 'artwork' });
    return io.sendMedia({ kind: 'video', bytes: v.bytes, filename: 'elpida-pnl.mp4', type: 'video/mp4', width: v.width, height: v.height,
      caption: `{e:pnl} $${esc(card.symbol)} PnL: ${formatUsd(fig.pnlUsd, true)} (${formatPct(fig.pnlPct)})`, buttons: [[{ label: 'Card', data: `xp:${id}`, icon: 'pnl' }, { label: 'Token', data: `xr:${id}`, icon: 'refresh' }]] });
  };

  /** A clip or photo the user sent while a PnL video waited for one (Telegram only). */
  P.pnlClip = async function (event, io) {
    const { userId } = event, s = this.session(userId);
    if (s.flow !== 'pnlclip') return undefined;
    const id = s.draft.card; s.flow = null; s.step = null;
    const clip = { bytes: event.clip.bytes, kind: event.clip.kind === 'photo' ? 'photo' : 'video', seconds: event.duration ?? null };
    if (clip.kind === 'video' && !clipFormat(clip.bytes)) return io.send({ text: 'Send the clip as an MP4, MOV, WebM or GIF.', buttons: [[{ label: 'Try again', data: `pm:${id}`, icon: 'refresh' }]] });
    // Remember it, so the next video can use it again without sending it twice.
    if (event.clip.fileId) this.store.setSetting(userId, 'pnlClip', { fileId: event.clip.fileId, kind: clip.kind, seconds: clip.seconds });
    return this.sendPnlVideo(userId, io, id, event, clip);
  };

  /** PnL buttons: xp (open from a token card), pv (a switch), pf (the 4K file), pm (the video), pnlset (from /settings). */
  P.pnlButton = async function (key, arg, event, io) {
    const { userId } = event;
    if (key === 'pnlset') {
      const look = this.pnlLook(userId);
      return io.send({ text: ['{e:pnl} **PnL cards**', '', 'Open any token you bought here, then tap PnL card. The card uses your last choices:', `Artwork: ${themeOf(look.theme).name} · Glow ${look.glow ? 'on' : 'off'} · Shade ${look.overlay ? 'on' : 'off'} · ${look.portrait ? 'Portrait' : 'Landscape'} · Name ${look.name ? 'on' : 'off'}`, '', 'Switch them on the card itself; each change is saved. For a video you can send your own clip or photo to play behind it.'].join('\n'),
        buttons: [[{ label: 'Positions', data: 'go:positions', icon: 'positions' }, { label: 'Settings', data: 'go:settings', icon: 'settings' }]] });
    }
    const [id, what, dir] = arg.split(':');
    if (key === 'xp') return this.showPnl(userId, io, id, event);
    if (key === 'pv') {
      const look = this.pnlLook(userId);
      if (what === 'art') look.theme = nextTheme(look.theme, dir === '-1' ? -1 : 1);
      else if (['glow', 'overlay', 'portrait', 'name'].includes(what)) look[what] = !look[what];
      else return undefined;
      this.store.setSetting(userId, 'pnl', look);
      return this.showPnl(userId, io, id, event, { replace: true });
    }
    if (key === 'pf') {
      const card = this.cardOf(userId, id), look = this.pnlLook(userId), fig = await this.pnlFigures(userId, card, event);
      const bytes = await this.pnl().renderCard(fig, look, { edge: FILE_EDGE, format: 'png', images: await this.pnlImages(fig) });
      const size = sceneSize(look.portrait, FILE_EDGE);
      return io.sendMedia({ kind: 'document', bytes, filename: `elpida-pnl-${String(card.symbol).replace(/[^A-Za-z0-9]/g, '').slice(0, 12) || 'token'}-${size.width}x${size.height}.png`, type: 'image/png', caption: `$${esc(card.symbol)} PnL card, ${size.width} × ${size.height}.` });
    }
    if (key === 'pm') {
      this.cardOf(userId, id);
      if (!(await this.pnl().ffmpegReady(this.ffmpegPath ?? 'ffmpeg'))) {
        this.log?.({ event: 'pnl_video_unavailable' });
        return io.send({ text: 'PnL videos are not switched on on this server yet. The picture and the 4K file work now.' });
      }
      if (what === 'art' || what === 'last') { const s = this.session(userId); if (s.flow === 'pnlclip') { s.flow = null; s.step = null; } }
      if (what === 'art') return this.sendPnlVideo(userId, io, id, event, null);
      const saved = this.store.settings(userId).pnlClip;
      if (what === 'last') {
        if (!saved?.fileId || !this.fetchClip) return io.send({ text: 'I no longer have your last clip. Send it again.' });
        const bytes = await this.fetchClip(saved.fileId);
        return this.sendPnlVideo(userId, io, id, event, { bytes, kind: saved.kind === 'photo' ? 'photo' : 'video', seconds: saved.seconds });
      }
      // Ask for the background: Elpida's artwork as it is, or the user's own clip or photo (Malik, 22 Dec 2026: "keep it
      // as it is and just make it possible for users to add short videos").
      const canUpload = event.platform === 'telegram';
      if (canUpload) { const s = this.session(userId); s.flow = 'pnlclip'; s.step = 'clip'; s.draft = { card: id }; }
      return io.send({ text: canUpload ? `What goes behind your PnL video? Send a short clip or a photo (up to 20 MB; ${CLIP_SECONDS.min} to ${CLIP_SECONDS.max} seconds are used, a shorter clip repeats), or use Elpida's artwork.` : 'Your PnL video uses Elpida\'s artwork here. In Telegram you can also send your own clip to play behind it.',
        buttons: [[{ label: 'Elpida artwork', data: `pm:${id}:art`, icon: 'pnl', style: 'primary' }, ...(canUpload && saved?.fileId && this.fetchClip ? [{ label: 'My last clip', data: `pm:${id}:last`, icon: 'history' }] : [])], [{ label: 'Cancel', data: 'cancel', icon: 'cancel' }]] });
    }
    return undefined;
  };
}
