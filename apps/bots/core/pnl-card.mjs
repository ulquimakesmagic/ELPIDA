// PnL share cards and short videos in the chat bots (Malik, 21 Dec 2026: "new designs for the bot, much much more
// better 4k designs … capable of making pnl unto short videos"). The scene is shared with the site
// (apps/web/pnl-scene.mjs); here sharp draws it to a 4K picture, and ffmpeg, when the server has it, turns frames into
// an MP4. Figures come from the bot's own trades: what each buy cost and each sale returned in dollars, and what the
// user's wallets hold now at the market price.
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir, setPriority } from 'node:os';
import { join } from 'node:path';
import { backgroundSvg, sceneOps, opsToSvg, sceneSize, lookOf, nextTheme, themeOf, formatUsd, formatPct, chainIconFile } from '../../web/pnl-scene.mjs';
import { buildReplay, replayScene, editScene } from './pnl-video-scenes.mjs';
import { priceHistory } from './price-history.mjs';
import { pictureUrls, publicGet } from './pictures.mjs';
import { openTrades } from './position.mjs';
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
/** The data sources' own image hosts; pictures anywhere else go through pictures.mjs, which opens public addresses only. */
export const ICON_HOSTS = Object.freeze(['dexscreener.com', 'codex.io', 'defined.fi']);
const ICON_MAX_BYTES = 5_000_000;
export const VIDEO_EDGE = 1920, FILE_EDGE = 3840;
const VIDEO_COOLDOWN_MS = 30_000, AVATAR_MS = 60 * 60_000;
/** How long the switches must rest before the 4K file under a card is replaced too. */
export const FILE_WAIT_MS = 2_500;
/** The largest photo or clip taken as a background (Ulquiorra, 26 Dec 2026: "12-15mb"). */
export const MAX_BACKGROUND_BYTES = 15 * 1024 * 1024;

const units = (v, d) => Number(BigInt(v)) / 10 ** Number(d);
/**
 * Dollar profit and loss from the bot's trades. A trade has usd when its dollar value was known when it ran (cash
 * trades, and trades recorded after this change); others are valued in the network's coin at today's coin price.
 * Tokens that came in or went out by transfer have no cost here, so they are left out, as on the token card
 * (positionOf): only what is held of the tokens bought here counts, against what those cost, and only sales of as many
 * tokens as were bought. buyPart and sellPart: the shares of the buys and sales that count; moved: whether over 1% was left out.
 */
export function pnlInUsd(trades, { held = 0n, decimals = 18, priceUsd = null, nativeUsd = null, nativeDecimals = 18 }) {
  let bought = 0, sold = 0, buys = 0, unknown = false; const tokens = { buy: 0n, sell: 0n };
  for (const t of trades) {
    tokens[t.side === 'buy' ? 'buy' : 'sell'] += BigInt(t.tokens ?? 0);
    let usd = t.usd == null ? null : Number(t.usd);
    if (usd == null) usd = BigInt(t.native) > 0n && nativeUsd ? units(t.native, nativeDecimals) * nativeUsd : null;
    if (usd == null) { unknown = true; continue; }
    if (t.side === 'buy') { bought += usd; buys++; } else sold += usd;
  }
  const less = (a, b) => (a < b ? a : b), have = BigInt(held ?? 0), sales = less(tokens.sell, tokens.buy), kept = less(have, tokens.buy - sales);
  const part = (a, b) => (b > 0n ? Number(a) / Number(b) : 0), buyPart = part(kept + sales, tokens.buy), sellPart = part(sales, tokens.sell);
  const holdUsd = priceUsd == null ? (kept > 0n ? null : 0) : units(kept, decimals) * priceUsd;
  if (!buys || unknown || holdUsd == null) return { known: false, boughtUsd: buys ? bought : null, soldUsd: sold, holdUsd };
  bought *= buyPart; sold *= sellPart;
  const pnlUsd = sold + holdUsd - bought, off = (tokens.buy - kept - sales) + (tokens.sell - sales) + (have - kept);
  return { known: true, boughtUsd: bought, soldUsd: sold, holdUsd, pnlUsd, pnlPct: bought > 0 ? pnlUsd / bought * 100 : null, held: kept, buyPart, sellPart, moved: off * 100n > tokens.buy };
}
/* ---------- drawing ---------- */

let sharpLib = null;
const loadSharp = async () => { if (!sharpLib) { sharpLib = (await import('sharp')).default; try { sharpLib.cache(false); sharpLib.concurrency(1); } catch {} } return sharpLib; };

// The last few artworks at the last sizes, so a switch on a card does not draw a 4K background again (about 1 MB each).
const artworks = new Map();
async function artwork(theme, portrait, width, height) {
  const key = [theme, portrait, width].join('|');
  if (!artworks.has(key)) {
    const sharp = await loadSharp();
    while (artworks.size >= 8) artworks.delete(artworks.keys().next().value);
    const made = sharp(Buffer.from(backgroundSvg(theme, { portrait, width, height })), { limitInputPixels: false }).flatten({ background: '#000' }).jpeg({ quality: 97, chromaSubsampling: '4:4:4' }).toBuffer();
    artworks.set(key, made); made.catch(() => artworks.delete(key));
  }
  return artworks.get(key);
}
/** A user's photo cropped to fill the card. */
const cover = async (bytes, width, height) => (await loadSharp())(bytes, { animated: false, limitInputPixels: 50_000_000 }).rotate().resize(width, height, { fit: 'cover' }).flatten({ background: '#000' }).jpeg({ quality: 95, chromaSubsampling: '4:4:4' }).toBuffer();

/** The finished card as a 4K picture (JPEG at high quality, or PNG). backdrop: the user's own photo, as bytes, or null. */
export async function renderCard(card, look, { edge = FILE_EDGE, format = 'png', icon = null, images = icon ? { icon } : {}, scene = sceneOps, backdrop = null } = {}) {
  const sharp = await loadSharp(), L = lookOf(look), size = sceneSize(L.portrait, edge);
  const bg = backdrop ? await cover(backdrop, size.width, size.height) : await artwork(L.theme, L.portrait, size.width, size.height);
  const fg = Buffer.from(opsToSvg(scene(card, L), { ...size, images }));
  const out = sharp(bg).composite([{ input: fg }]);
  return format === 'jpeg' ? out.jpeg({ quality: 93, chromaSubsampling: '4:4:4' }).toBuffer() : out.png({ compressionLevel: 8 }).toBuffer();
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

/** How long a video over the user's own clip runs: the clip's own length, up to 30 seconds; a very short one repeats to at least 3. */
export function clipSeconds(length) {
  if (!(length > 0)) return 9;
  return length >= 3 ? Math.min(length, 30) : length * Math.ceil(3 / length);
}
/** A clip file's length in seconds, from what ffmpeg prints about it; null when the file does not say. */
function clipLength(ffmpeg, format, input, spawnImpl) {
  return new Promise(resolve => {
    const proc = spawnImpl(ffmpeg, ['-hide_banner', '-protocol_whitelist', 'file,pipe', '-f', format, '-i', input], { stdio: ['ignore', 'ignore', 'pipe'] }); let said = '';
    const kill = setTimeout(() => proc.kill('SIGKILL'), 15_000), end = () => { clearTimeout(kill); const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(said); resolve(m ? m[1] * 3600 + m[2] * 60 + Number(m[3]) : null); };
    proc.stderr.on('data', d => { if (said.length < 20_000) said += d; }); proc.on('error', end); proc.on('close', end);
  });
}

/** The first frame of a clip as a JPEG, for the still card. */
export async function clipPoster(bytes, { ffmpeg = 'ffmpeg', spawnImpl = spawn } = {}) {
  const format = clipFormat(bytes); if (!format) throw Object.assign(new Error('Send the clip as an MP4, MOV, WebM or GIF.'), { code: 'clip_format' });
  const dir = await mkdtemp(join(tmpdir(), 'elpida-pnl-')), input = join(dir, 'clip'), file = join(dir, 'poster.jpg');
  try {
    await writeFile(input, bytes);
    const proc = spawnImpl(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-protocol_whitelist', 'file,pipe', '-threads', '2', '-f', format, '-i', input, '-frames:v', '1', '-vf', 'scale=w=min(iw\\,3840):h=-2', '-q:v', '2', file], { stdio: 'ignore' });
    await finished(proc, 30_000);
    return await readFile(file);
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => {}); }
}
/** Resolves when ffmpeg ends well; rejects with its last words otherwise. Trading comes first, so it runs at low priority. */
function finished(proc, timeoutMs) {
  try { if (proc.pid) setPriority(proc.pid, 10); } catch {}
  let err = ''; proc.stderr?.on('data', d => { err = (err + d).slice(-400); });
  const kill = setTimeout(() => proc.kill('SIGKILL'), timeoutMs);
  return new Promise((resolve, reject) => { proc.on('error', reject); proc.on('exit', code => (code === 0 ? resolve() : reject(Object.assign(new Error(`ffmpeg stopped (${code}): ${err.trim().slice(0, 160)}`), { code: 'ffmpeg' })))); }).finally(() => clearTimeout(kill));
}

/**
 * A PnL video as an MP4: a trade replay when `replay` (buildReplay()) is given; over the user's own clip, the picture
 * card's exact layout while the clip plays (Ulquiorra, 26 Dec 2026: "exactly like photo in layout terms but as a video");
 * else a video edit. Behind a replay plays Elpida's artwork, the user's photo or their clip (which loops). A clip keeps
 * its sound. ffmpeg lays three layers over each
 * other: the background, what stands still (drawn once) and the moving frames, which keeps the server's work small.
 * clip: { bytes, kind: 'video' | 'photo' } or null.
 */
export async function renderVideo(card, look, { icon = null, images = icon ? { icon } : {}, clip = null, replay = null, ffmpeg = 'ffmpeg', spawnImpl = spawn, edge = VIDEO_EDGE } = {}) {
  const sharp = await loadSharp(), L = lookOf(look), { width, height } = sceneSize(L.portrait, edge);
  const format = clip?.kind === 'video' ? clipFormat(clip.bytes) : null;
  if (clip?.kind === 'video' && !format) throw Object.assign(new Error('Send the clip as an MP4, MOV, WebM or GIF.'), { code: 'clip_format' });
  const dir = await mkdtemp(join(tmpdir(), 'elpida-pnl-')), out = join(dir, 'pnl.mp4'), input = join(dir, 'clip');
  try {
    if (format) await writeFile(input, clip.bytes);
    const cardOver = async () => { const fps = 30, frames = Math.max(1, Math.floor(clipSeconds(await clipLength(ffmpeg, format, input, spawnImpl)) * fps)); return { fps, frames, seconds: frames / fps, still: sceneOps(card, L), frame: null }; };
    const scene = replay ? replayScene(card, L, replay) : format ? await cardOver() : editScene(card, L, sceneOps(card, L, 10).ops), { fps, seconds } = scene;
    const args = ['-hide_banner', '-loglevel', 'error', '-y', '-filter_complex_threads', '2'], filters = []; let n = 0;
    if (format) {
      // Only local files and the pipe may be opened, so a crafted file cannot make ffmpeg fetch anything.
      args.push('-protocol_whitelist', 'file,pipe', '-threads', '2', '-stream_loop', '-1', '-f', format, '-i', input); n = 1;
      filters.push(`[0:v]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},fps=${fps},setsar=1,format=yuv420p[bg]`);
    } else {
      // One picture per shot; an edit's pictures land with a quick zoom.
      const shots = replay ? [{ s: seconds, theme: L.theme }] : scene.shots.map((s, i) => ({ s, theme: scene.themes[i] })), files = new Map();
      for (const { s, theme } of shots) {
        const key = clip ? 'photo' : theme;
        if (!files.has(key)) { const f = join(dir, `${key}.jpg`), k = replay ? 1 : 1.12, w = Math.round(width * k), h = Math.round(height * k); await writeFile(f, clip ? await cover(clip.bytes, w, h) : await artwork(theme, L.portrait, w, h)); files.set(key, f); }
        args.push('-framerate', String(fps), '-i', files.get(key));
        const zoom = replay ? `scale=${width}:${height}` : `scale=w='2*trunc(${width / 2}*(1.03+0.16*exp(-7*t)+0.025*t))':h=-2:eval=frame,crop=${width}:${height}`;
        // The picture is decoded once and repeated for the shot.
        const repeat = `loop=loop=-1:size=1,trim=end_frame=${Math.round(s * fps)}`;
        filters.push(`[${n}:v]${replay ? `${zoom},format=yuv420p,${repeat}` : `format=yuv420p,${repeat},${zoom}`},setsar=1[s${n}]`); n++;
      }
      filters.push(`${shots.map((_, i) => `[s${i}]`).join('')}concat=n=${shots.length}:v=1:a=0[bg]`);
    }
    const size = { width, height, images }, still = join(dir, 'still.png');
    await writeFile(still, await sharp(Buffer.from(opsToSvg(scene.still, size))).png({ compressionLevel: 1 }).toBuffer());
    args.push('-framerate', String(fps), '-i', still, ...(scene.frame ? ['-thread_queue_size', '2', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-r', String(fps), '-i', 'pipe:0'] : []));
    filters.push(`[${n}:v]format=yuva420p,loop=loop=-1:size=1[st]`, `[bg][st]overlay=format=auto${scene.stillFrom ? `:enable='gte(t,${(scene.stillFrom - .5 / fps).toFixed(4)})'` : ''}[a]`, scene.frame ? `[a][${n + 1}:v]overlay=format=auto,format=yuv420p[v]` : '[a]format=yuv420p[v]');
    args.push('-filter_complex', filters.join(';'), '-map', '[v]', ...(format ? ['-map', '0:a?', '-c:a', 'aac', '-b:a', '128k'] : []), '-frames:v', String(scene.frames), '-t', seconds.toFixed(3),
      '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast', '-crf', '19', '-maxrate', '10M', '-bufsize', '20M', '-x264-params', 'rc-lookahead=8:sync-lookahead=0', '-movflags', '+faststart', out);
    const proc = spawnImpl(ffmpeg, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    // ffmpeg may stop reading once the video is long enough; that is not an error.
    proc.stdin.on('error', () => {});
    let ended = false; const done = finished(proc, 240_000).finally(() => { ended = true; }); done.catch(() => {});
    const write = buf => new Promise(resolve => { proc.stdin.write(buf, resolve); });
    let last = null, raw = null;
    for (let i = 0; scene.frame && i < scene.frames && !ended; i++) {
      // A frame like the one before it is not drawn again.
      const markup = opsToSvg(scene.frame(i), size);
      if (markup !== last) { last = markup; raw = await sharp(Buffer.from(markup)).ensureAlpha().raw().toBuffer(); }
      await Promise.race([write(raw), done.catch(() => {})]);
    }
    proc.stdin.end();
    await done;
    return { bytes: await readFile(out), width, height, seconds: Math.round(seconds) };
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
export const pnlTools = { renderCard, renderVideo, ffmpegReady, clipPoster, priceHistory };

/* ---------- the bot ---------- */

export function installPnl(Engine) {
  const P = Engine.prototype;
  P.pnl = function () { return this.pnlKit ?? pnlTools; };
  // Glow and shade are always on (Ulquiorra, 26 Dec 2026: "glow on and shade on should be on by default so remove from menu").
  P.pnlLook = function (userId) { return { ...lookOf(this.store.settings(userId).pnl), glow: true, overlay: true }; };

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

  /** What all of the user's wallets hold of a token, or null when one could not be read: a failed read must not look like tokens moved out. */
  P.heldEverywhere = async function (userId, card, trades) {
    if (card.chain === SOLANA && !this.solanaConnection()) return null;
    const held = await this.heldNow(userId, card).catch(() => null);
    return held === 0n && openTrades(trades).some(t => t.side === 'buy') && !(await this.reallyZero(userId, card)) ? null : held;
  };

  /** The figures for a card, or throws a plain reason when they cannot be worked out. */
  P.pnlFigures = async function (userId, card, event = {}) {
    const trades = this.profileTrades(userId, card.chain, card.address);
    if (!trades.some(t => t.side === 'buy')) throw new Error(`There are no buys of $${esc(card.symbol)} from this bot on record, so there is no PnL to show yet. PnL cards cover tokens you buy or launch here.`);
    const fresh = (await this.anyTools().lookup(card.address, { fetchImpl: this.fetchImpl, codexKey: this.codexKey }).catch(() => [])).find(d => d.chain === card.chain);
    const dex = fresh ?? card.dex ?? null, nat = this.nativeOf(card.chain);
    const [held, nativeUsd] = await Promise.all([this.heldEverywhere(userId, card, trades), this.nativeUsd(card.chain).catch(() => null)]);
    if (held == null) throw new Error(`Your $${esc(card.symbol)} balance could not be read right now, so the PnL card would be wrong. Try again in a minute.`);
    let priceUsd = dex?.priceUsd ?? null;
    // No market price: value the holding by what selling it would return now.
    if (priceUsd == null && held > 0n && nativeUsd) {
      const w = this.wallets.defaultWallet(userId, card.chain === SOLANA ? 'solana' : 'evm');
      const q = await this.positionQuote(userId, card, w.id).catch(() => null);
      if (q?.price) priceUsd = units(q.price, nat.decimals) * nativeUsd;
    }
    const f = pnlInUsd(trades, { held, decimals: card.decimals, priceUsd, nativeUsd, nativeDecimals: nat.decimals });
    if (!f.known) throw new Error(`$${esc(card.symbol)} or ${nat.symbol} could not be priced in dollars right now, so the PnL card would be wrong. Try again in a minute.`);
    if (!f.buyPart) throw new Error(`The $${esc(card.symbol)} you bought here has left your wallets without being sold, so there is no PnL to show.`);
    const net = card.chain === SOLANA ? this.solanaLauncher?.net ?? null : this.netByKey(card.chain);
    return { symbol: card.symbol, name: card.name, chain: this.chainName(card.chain), chainKey: card.chain, test: net ? net.mainnet === false || /sepolia|testnet|devnet/i.test(`${net.key} ${net.name}`) : false,
      pnlUsd: f.pnlUsd, pnlPct: f.pnlPct, boughtUsd: f.boughtUsd, soldUsd: f.soldUsd, holdUsd: f.holdUsd,
      user: /^@[A-Za-z0-9_]{3,32}$/.test(String(event.account ?? '')) ? event.account : null, iconUrl: dex?.icon ?? null,
      priceUsd, supply: dex?.mcap && dex?.priceUsd ? dex.mcap / dex.priceUsd : null, nativeUsd, held: f.held, buyPart: f.buyPart, sellPart: f.sellPart, moved: f.moved };
  };

  /** Image bytes as a small PNG data URL for the card's circles, or null. */
  const circle = async (bytes, size = 512) => {
    if (!bytes?.length || bytes.length > ICON_MAX_BYTES) return null;
    try { return `data:image/png;base64,${(await (await loadSharp())(bytes, { animated: false, limitInputPixels: 50_000_000 }).rotate().resize(size, size, { fit: 'cover' }).png().toBuffer()).toString('base64')}`; } catch { return null; }
  };
  /** The token's picture as a PNG data URL from one address; null when it cannot be read. */
  P.pnlIcon = async function (url) {
    const [first] = pictureUrls(url); if (!first) return null;
    this.pnlIcons ??= new Map(); if (this.pnlIcons.has(first)) return this.pnlIcons.get(first);
    let bytes = null; const host = new URL(first).hostname;
    if (ICON_HOSTS.some(h => host === h || host.endsWith(`.${h}`))) {
      try { const r = await this.fetchImpl(first, { redirect: 'error', signal: AbortSignal.timeout(6_000) }); bytes = r.ok ? Buffer.from(await r.arrayBuffer()) : null; } catch { bytes = null; }
    }
    // Any other host, or a data source's address that redirects.
    bytes ??= await (this.publicGet ?? publicGet)(first).catch(() => null);
    const out = await circle(bytes);
    // Only a picture that loaded is remembered, so one failed read does not leave a token with initials for good.
    if (out) { if (this.pnlIcons.size > 100) this.pnlIcons.clear(); this.pnlIcons.set(first, out); }
    return out;
  };
  /** A token's image from wherever it has one: the data sources, Elpida's own listing, then Jupiter for Solana. */
  P.tokenPicture = async function (chain, address, known = null) {
    for (const u of pictureUrls(known)) { const p = await this.pnlIcon(u); if (p) return p; }
    const same = a => (chain === SOLANA ? a === address : String(a).toLowerCase() === String(address).toLowerCase());
    const own = (await Promise.resolve(this.market?.rows?.()).catch(() => null) ?? []).find(r => r.chain === chain && same(r.address))?.image;
    for (const u of pictureUrls(own, this.siteUrl)) { const p = await this.pnlIcon(u); if (p) return p; }
    if (chain !== SOLANA || !this.jupiterKey) return null;
    const list = await this.fetchImpl(`https://api.jup.ag/tokens/v2/search?query=${encodeURIComponent(address)}`, { redirect: 'error', signal: AbortSignal.timeout(6_000), headers: { accept: 'application/json', 'x-api-key': this.jupiterKey } }).then(r => (r.ok ? r.json() : null)).catch(() => null);
    for (const u of pictureUrls(Array.isArray(list) ? list.find(t => t?.id === address)?.icon : null)) { const p = await this.pnlIcon(u); if (p) return p; }
    return null;
  };
  /** The user's Telegram profile photo, kept for an hour; null when they have none or hide it from bots. */
  P.avatarOf = async function (userId) {
    this.avatars ??= new Map(); const hit = this.avatars.get(userId); if (hit && this.now() - hit.at < AVATAR_MS) return hit.src;
    let src; try { src = this.fetchAvatar ? await circle(await this.fetchAvatar(userId), 256) : null; } catch { return null; }
    if (this.avatars.size > 500) this.avatars.clear();
    this.avatars.set(userId, { at: this.now(), src }); return src;
  };

  const isOn = bg => !!bg?.fileId && bg.on !== false;
  const caption = (fig, look, bg) => [`{e:pnl} **$${esc(fig.symbol)} PnL: ${formatUsd(fig.pnlUsd, true)} (${formatPct(fig.pnlPct)})**`,
    `Bought ${formatUsd(fig.boughtUsd)} · Sold ${formatUsd(fig.soldUsd)} · Holding ${formatUsd(fig.holdUsd)}`,
    ...(fig.moved ? ['Counts only what you bought here. Tokens you received or sent are left out.'] : []),
    `{e:image} ${isOn(bg) ? 'Your background' : themeOf(look.theme).name}${fig.test ? ' · test network, no real value' : ''}`].join('\n');
  const controls = (id, look, bg, uploads) => [
    [{ label: 'Prev art', data: `pv:${id}:art:-1`, icon: 'back' }, { label: 'Next art', data: `pv:${id}:art:1`, icon: 'next' }],
    [{ label: 'Trade replay', data: `pm:${id}:replay`, icon: 'chart', style: 'primary' }, { label: 'Video edit', data: `pm:${id}:edit`, icon: 'live', style: 'primary' }],
    ...(uploads ? [[{ label: 'Upload art', data: `pv:${id}:bg`, icon: 'image' }, ...(bg?.fileId ? [isOn(bg) ? { label: 'Elpida art', data: `pv:${id}:own`, icon: 'home' } : { label: 'My art', data: `pv:${id}:own`, icon: 'history' }] : [])]] : []),
    [{ label: look.portrait ? 'Portrait' : 'Landscape', data: `pv:${id}:portrait`, icon: 'swap' }, { label: `Name ${look.name ? 'on' : 'off'}`, data: `pv:${id}:name`, icon: 'user' }],
    [{ label: 'Token', data: `xr:${id}`, icon: 'refresh' }, { label: 'Home', data: 'menu', icon: 'home' }]];

  /** The pictures a card draws: the token's, the network's and the user's. Sets fig.chainIcon when the network icon loaded. */
  P.pnlImages = async function (fig, card = null, look = null, userId = null) {
    const [icon, chain, user] = await Promise.all([card ? this.tokenPicture(card.chain, card.address, fig.iconUrl) : this.pnlIcon(fig.iconUrl), chainIconData(fig.chainKey), userId && fig.user && look?.name !== false ? this.avatarOf(userId) : null]);
    if (chain) fig.chainIcon = true;
    return { ...(icon ? { icon } : {}), ...(chain ? { chain } : {}), ...(user ? { user } : {}) };
  };
  /** The user's own background when it is switched on: { bytes, kind }, or null (also when Telegram no longer has it). */
  P.pnlBackground = async function (userId) {
    const bg = this.store.settings(userId).pnlBg; if (!isOn(bg) || !this.fetchClip) return null;
    const bytes = await this.fetchClip(bg.fileId).catch(() => null);
    return bytes ? { bytes, kind: bg.kind } : null;
  };
  /** The same background as a still picture: the photo, or a clip's first frame. The last few are kept. */
  P.pnlBackdrop = async function (userId, given = null) {
    const bg = this.store.settings(userId).pnlBg; if (!isOn(bg)) return null;
    this.backdrops ??= new Map(); if (this.backdrops.has(bg.fileId)) return this.backdrops.get(bg.fileId);
    const own = given ?? await this.pnlBackground(userId); if (!own) return null;
    const still = own.kind === 'photo' ? own.bytes : await this.pnl().clipPoster(own.bytes, { ffmpeg: this.ffmpegPath ?? 'ffmpeg' }).catch(() => null);
    if (still) { while (this.backdrops.size >= 4) this.backdrops.delete(this.backdrops.keys().next().value); this.backdrops.set(bg.fileId, still); }
    return still;
  };
  /** Draws one 4K card at a time, so a burst of them cannot fill the server's memory. */
  P.drawCard = function (fig, look, options) {
    const run = (this.pnlDrawQueue ?? Promise.resolve()).then(() => this.pnl().renderCard(fig, look, { edge: FILE_EDGE, format: 'jpeg', ...options }));
    this.pnlDrawQueue = run.catch(() => {}); return run;
  };
  const fileOf = (symbol, look, bytes) => {
    const size = sceneSize(look.portrait, FILE_EDGE);
    return { kind: 'document', bytes, filename: `elpida-pnl-${String(symbol).replace(/[^A-Za-z0-9]/g, '').slice(0, 12) || 'token'}-${size.width}x${size.height}.jpg`, type: 'image/jpeg', silent: true, caption: `{e:image} Full 4K, ${size.width} × ${size.height}. Telegram shrinks pictures, so share this file to keep every pixel.` };
  };

  /**
   * The card as a 4K picture with its switches. replace: swap the picture the user pressed under. Telegram makes every
   * photo smaller, whatever a bot sends, so the same 4K card follows as a file, and that file changes with the card.
   */
  P.showPnl = async function (userId, io, id, event = {}, { replace = false, given = null } = {}) {
    const card = this.cardOf(userId, id), look = this.pnlLook(userId);
    if (!io.sendMedia) return io.send({ text: 'PnL cards show in Telegram and Discord.' });
    if (!replace) await io.send({ text: `{e:pending} Drawing your $${esc(card.symbol)} PnL card…`, deleteAfterMs: 15_000 });
    const fig = await this.pnlFigures(userId, card, event), bg = this.store.settings(userId).pnlBg;
    const [images, backdrop] = await Promise.all([this.pnlImages(fig, card, look, userId), this.pnlBackdrop(userId, given)]);
    if (isOn(bg) && !backdrop) { this.store.setSetting(userId, 'pnlBg', { ...bg, on: false }); await io.send({ text: 'Your background could not be loaded, so this card uses Elpida artwork. Tap Upload art to send it again.', deleteAfterMs: 30_000 }); }
    const bytes = await this.drawCard(fig, look, { images, ...(backdrop ? { backdrop } : {}) }), now = this.store.settings(userId).pnlBg;
    this.store.audit(userId, 'pnl_card', { chain: card.chain, token: card.address, theme: backdrop ? 'own' : look.theme });
    const sent = await io.sendMedia({ kind: 'photo', bytes, filename: 'elpida-pnl.jpg', type: 'image/jpeg', caption: caption(fig, look, now), buttons: controls(id, look, now, event.platform === 'telegram'), replace });
    if (event.platform === 'telegram') await this.sendPnlFile(userId, io, sent?.message_id ?? (replace ? event.messageId : null), fileOf(card.symbol, look, bytes));
    return sent;
  };
  /** The 4K file under a card: sent with it, then replaced once the switches have rested for a moment. */
  P.sendPnlFile = async function (userId, io, cardMessage, file) {
    this.pnlFiles ??= new Map(); const key = `${userId}:${cardMessage}`, prior = cardMessage ? this.pnlFiles.get(key) : null;
    const send = async editId => {
      const sent = await io.sendMedia({ ...file, ...(editId ? { editId } : {}) });
      if (cardMessage && sent?.message_id) { if (this.pnlFiles.size > 2000) this.pnlFiles.delete(this.pnlFiles.keys().next().value); this.pnlFiles.set(key, { ...this.pnlFiles.get(key), message: sent.message_id }); }
    };
    const failed = e => { this.log?.({ event: 'pnl_file_failed', code: String(e.code ?? e.name ?? 'Error').slice(0, 40) }); };
    if (!prior?.message) return send(null).catch(failed);
    clearTimeout(prior.timer);
    prior.timer = setTimeout(() => { prior.timer = null; send(prior.message).catch(failed); }, FILE_WAIT_MS); prior.timer.unref?.();
  };

  /** Waiting for the user's own background photo or clip. */
  P.wantsClip = function (userId) { const s = this.sessions.get(userId); return !!s && s.expires > this.now() && s.flow === 'pnlclip'; };

  /** What a trade replay plays: the token's real price history around the user's own trades, or a plain reason there is none. */
  P.replayOf = async function (userId, card, fig) {
    const nat = this.nativeOf(card.chain), now = Math.floor(this.now() / 1000);
    const trades = this.profileTrades(userId, card.chain, card.address).map(t => ({ t: Math.floor(Number(t.at) / 1000), side: t.side, tokens: units(t.tokens, card.decimals), usd: t.usd != null ? Number(t.usd) : units(t.native, nat.decimals) * (fig.nativeUsd ?? 0), part: (t.side === 'buy' ? fig.buyPart : fig.sellPart) ?? 1 })).sort((a, b) => a.t - b.t);
    const first = trades.find(t => t.side === 'buy').t, last = trades.at(-1).t, closed = fig.held === 0n && trades.at(-1).side === 'sell';
    const length = Math.max(60, (closed ? last : now) - first), from = Math.floor(first - length * .05), to = closed ? Math.min(now, Math.ceil(last + length * .04)) : now;
    const history = await this.pnl().priceHistory({ chain: card.chain, address: card.address, from, to, now, codexKey: this.codexKey, fetchImpl: this.fetchImpl });
    if (!history) throw Object.assign(new Error(`The price history of $${esc(card.symbol)} could not be read, so there is nothing real to replay yet. ${now - first < 600 ? 'Your trade is only minutes old; try again a little later.' : 'The picture and the video edit still work.'}`), { code: 'no_history' });
    return { source: history.source, replay: buildReplay({ ...history, trades, from, to, supply: fig.supply, priceUsd: closed ? null : fig.priceUsd }) };
  };

  /** Makes and sends a video: kind 'replay' or 'edit'. */
  P.sendPnlVideo = async function (userId, io, id, event, kind) {
    const card = this.cardOf(userId, id), look = this.pnlLook(userId), what = kind === 'replay' ? 'trade replay' : 'video edit';
    this.pnlVideoAt ??= new Map();
    const last = this.pnlVideoAt.get(userId) ?? -Infinity;
    if (this.now() - last < VIDEO_COOLDOWN_MS) return io.send({ text: `One video at a time. Try again in ${Math.ceil((VIDEO_COOLDOWN_MS - (this.now() - last)) / 1000)} seconds.`, deleteAfterMs: 15_000 });
    this.pnlVideoAt.set(userId, this.now());
    const other = kind === 'replay' ? { label: 'Video edit', data: `pm:${id}:edit`, icon: 'live' } : { label: 'Trade replay', data: `pm:${id}:replay`, icon: 'chart' }, back = [[{ label: 'PnL card', data: `xp:${id}`, icon: 'pnl' }, other], [{ label: 'Token', data: `xr:${id}`, icon: 'refresh' }, { label: 'Home', data: 'menu', icon: 'home' }]];
    let fig, played = null;
    try { fig = await this.pnlFigures(userId, card, event); if (kind === 'replay') played = await this.replayOf(userId, card, fig); }
    catch (e) { this.pnlVideoAt.delete(userId); if (e.code !== 'no_history') throw e; return io.send({ text: `{e:chart} ${e.message}`, buttons: back }); }
    await io.send({ text: `{e:pending} Making your $${esc(card.symbol)} ${what}. It takes up to a minute.`, deleteAfterMs: 90_000 });
    // One video at a time on the server, so a queue of them cannot slow trading.
    this.pnlVideoQueue = (this.pnlVideoQueue ?? Promise.resolve()).catch(() => {}).then(async () => {
      const [images, clip] = await Promise.all([this.pnlImages(fig, card, look, userId), this.pnlBackground(userId)]);
      return this.pnl().renderVideo(fig, look, { images, clip, replay: played?.replay ?? null, ffmpeg: this.ffmpegPath ?? 'ffmpeg' });
    });
    let v;
    try { v = await this.pnlVideoQueue; }
    catch (e) {
      this.log?.({ event: 'pnl_video_failed', kind, code: String(e.code ?? e.name ?? 'Error').slice(0, 40) });
      return io.send({ text: isOn(this.store.settings(userId).pnlBg) ? 'That video could not be made over your background. Switch to Elpida art on the card, or upload another one (MP4 works best).' : 'That video could not be made just now. The picture still works; try the video again in a minute.', buttons: back });
    }
    this.store.audit(userId, 'pnl_video', { kind, chain: card.chain, token: card.address, theme: look.theme });
    return io.sendMedia({ kind: 'video', bytes: v.bytes, filename: `elpida-pnl-${kind}.mp4`, type: 'video/mp4', width: v.width, height: v.height,
      caption: `{e:${kind === 'replay' ? 'chart' : 'live'}} $${esc(card.symbol)} ${what}: **${formatUsd(fig.pnlUsd, true)} (${formatPct(fig.pnlPct)})**${played?.source === 'geckoterminal' ? '\nPrice data: [GeckoTerminal](https://www.geckoterminal.com)' : ''}`, buttons: back });
  };

  /** A photo or clip the user sent as their background (Telegram only): saved, and the card shows it. */
  P.pnlClip = async function (event, io) {
    const { userId } = event, s = this.session(userId);
    if (s.flow !== 'pnlclip') return undefined;
    const id = s.draft.card, kind = event.clip.kind === 'photo' ? 'photo' : 'video', bytes = event.clip.bytes, again = [[{ label: 'Try again', data: `pv:${id}:bg`, icon: 'image' }, { label: 'PnL card', data: `xp:${id}`, icon: 'pnl' }]];
    s.flow = null; s.step = null;
    if (bytes.length > MAX_BACKGROUND_BYTES) return io.send({ text: `That file is over ${MAX_BACKGROUND_BYTES / 1024 / 1024} MB. Send a smaller photo or a shorter clip.`, buttons: again });
    if (kind === 'video' && !clipFormat(bytes)) return io.send({ text: 'Send the clip as an MP4, MOV, WebM or GIF.', buttons: again });
    this.store.setSetting(userId, 'pnlBg', { fileId: event.clip.fileId, kind, on: true });
    return this.showPnl(userId, io, id, event, { given: { bytes, kind } });
  };

  /** PnL buttons: xp (open from a token card), pv (a switch), pm (a video), pf (the 4K file, on cards sent before 26 Dec 2026), pnlset (from /settings). */
  P.pnlButton = async function (key, arg, event, io) {
    const { userId } = event;
    if (key === 'pnlset') {
      const look = this.pnlLook(userId), bg = this.store.settings(userId).pnlBg;
      return io.send({ text: ['{e:pnl} **PnL cards**', '', 'Open any token you bought here, then tap PnL card. Every card is 4K and uses your last choices:', `Background: ${isOn(bg) ? 'your own' : themeOf(look.theme).name} · ${look.portrait ? 'Portrait' : 'Landscape'} · Name ${look.name ? 'on' : 'off'}`, '', '{e:chart} Trade replay plays your trade on the token\'s real price.', '{e:live} Video edit cuts your result to Elpida\'s artwork.', `{e:image} Upload art puts your own photo or clip behind them, up to ${MAX_BACKGROUND_BYTES / 1024 / 1024} MB.`].join('\n'),
        buttons: [[{ label: 'Positions', data: 'go:positions', icon: 'positions' }, { label: 'Settings', data: 'go:settings', icon: 'settings' }]] });
    }
    const [id, what, dir] = arg.split(':'), s = this.session(userId);
    if (s.flow === 'pnlclip') { s.flow = null; s.step = null; }
    if (key === 'xp') return this.showPnl(userId, io, id, event);
    if (key === 'pv') {
      const look = this.pnlLook(userId), bg = this.store.settings(userId).pnlBg;
      if (what === 'bg') {
        this.cardOf(userId, id);
        if (event.platform !== 'telegram') return io.send({ text: 'You can upload your own background in Telegram.' });
        s.flow = 'pnlclip'; s.step = 'clip'; s.draft = { card: id };
        return io.send({ text: `{e:image} Send the photo or short clip to put behind your PnL card and videos, up to ${MAX_BACKGROUND_BYTES / 1024 / 1024} MB. For the sharpest result, send a photo as a file.\n\nA clip plays behind the videos and repeats if it is short. The picture uses its first frame.`, buttons: [[{ label: 'Cancel', data: 'cancel', icon: 'cancel' }]] });
      }
      if (what === 'own') { if (!bg?.fileId) return undefined; this.store.setSetting(userId, 'pnlBg', { ...bg, on: !isOn(bg) }); }
      else {
        if (what === 'art') { if (isOn(bg)) this.store.setSetting(userId, 'pnlBg', { ...bg, on: false }); look.theme = nextTheme(look.theme, dir === '-1' ? -1 : 1); }
        else if (['portrait', 'name'].includes(what)) look[what] = !look[what];
        else if (!['glow', 'overlay'].includes(what)) return undefined;   // switches on cards sent before these were always on
        this.store.setSetting(userId, 'pnl', look);
      }
      return this.showPnl(userId, io, id, event, { replace: true });
    }
    if (key === 'pf') {
      const card = this.cardOf(userId, id), look = this.pnlLook(userId), fig = await this.pnlFigures(userId, card, event), backdrop = await this.pnlBackdrop(userId);
      return io.sendMedia(fileOf(card.symbol, look, await this.drawCard(fig, look, { images: await this.pnlImages(fig, card, look, userId), ...(backdrop ? { backdrop } : {}) })));
    }
    if (key === 'pm') {
      this.cardOf(userId, id);
      if (!(await this.pnl().ffmpegReady(this.ffmpegPath ?? 'ffmpeg'))) {
        this.log?.({ event: 'pnl_video_unavailable' });
        return io.send({ text: 'PnL videos are not switched on on this server yet. The picture works now.' });
      }
      return this.sendPnlVideo(userId, io, id, event, what === 'replay' ? 'replay' : 'edit');
    }
    return undefined;
  };
}
