// Small WebP copies of uploaded token logos (PageSpeed, 14 Nov 2026: one launched token's 2248Ã—2225 PNG of 1.4 MB was
// served whole to an 89Ã—50 avatar on the home page; 2.27 MB of the page was avoidable image bytes). The Explore grid,
// lists and token page ask for `/api/content/<cid>?w=<size>` and get a resized WebP instead of the original.
//
// Sizes are a fixed set so the cache stays small and nobody can make the server render arbitrary sizes. Each thumbnail
// is made once and kept on disk (and in a small memory cache); the original is never changed and stays available
// without `w`. If an image cannot be decoded, the original is served, so a logo never disappears because of this.
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

export const THUMB_WIDTHS = [64, 128, 256, 512];
const RESIZABLE = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/bmp']);
const THUMB_FILE = /^(?:b[a-z2-7]{30,100}|Qm[1-9A-HJ-NP-Za-km-z]{44})-\d+(?:-inside|-(?:image|banner)-(?:png|webp))?\.(?:png|webp)$/;
const MAX_DISK_BYTES = 256 * 1024 * 1024;
const CID = /^(b[a-z2-7]{30,100}|Qm[1-9A-HJ-NP-Za-km-z]{44})$/;

/** The thumbnail width to serve for a `w` query value: the smallest listed size at least that wide, or null for the original. */
export function thumbWidth(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return THUMB_WIDTHS.find(w => w >= n) ?? THUMB_WIDTHS.at(-1);
}

export class Thumbnails {
  /**
   * @param {object} o
   * @param {string|null} o.dir  where thumbnails are kept (null: memory only, as in tests)
   * @param {() => Promise<any>} [o.loadSharp]  the image library, loaded on first use so startup does not pay for it
   * @param {number} [o.memoryEntries]  thumbnails kept in memory
   */
  constructor({ dir = null, loadSharp = async () => (await import('sharp')).default, memoryEntries = 400 } = {}) {
    this.dir = dir; this.loadSharp = loadSharp; this.memoryEntries = memoryEntries;
    this.memory = new Map(); this.pending = new Map(); this.sharp = null; this.failed = new Map();
    this.memoryBytes = 0;
    this.diskBytes = 0;
    this.files = new Map();
    if (dir) {
      mkdirSync(dir, { recursive: true });
      const entries = readdirSync(dir, { withFileTypes: true })
        .filter(file => file.isFile() && THUMB_FILE.test(file.name))
        .map(file => [join(dir, file.name), statSync(join(dir, file.name))])
        .sort((a, b) => a[1].mtimeMs - b[1].mtimeMs);
      for (const [file, stat] of entries) { this.files.set(file, stat.size); this.diskBytes += stat.size; }
      this.pruneDisk();
    }
  }

  async library() {
    if (!this.sharp) {
      const sharp = await this.loadSharp();
      // One image at a time and no libvips cache: thumbnails are rare (once per logo and size) and memory is billed.
      try { sharp.cache(false); sharp.concurrency(1); } catch { /* a stub in tests */ }
      this.sharp = sharp;
    }
    return this.sharp;
  }

  remember(key, bytes) {
    this.memoryBytes -= this.memory.get(key)?.length ?? 0;
    this.memory.delete(key);
    this.memory.set(key, bytes);
    this.memoryBytes += bytes.length;
    while (this.memory.size > this.memoryEntries || this.memoryBytes > 16 * 1024 * 1024) {
      const oldest = this.memory.keys().next().value;
      this.memoryBytes -= this.memory.get(oldest).length;
      this.memory.delete(oldest);
    }
  }

  pruneDisk() {
    while (this.diskBytes > MAX_DISK_BYTES) {
      const [file, size] = this.files.entries().next().value;
      try { unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') return; }
      this.files.delete(file);
      this.diskBytes -= size;
    }
  }

  /**
   * A WebP thumbnail of `record` (the stored content: { type, data base64 }) at `width`, or null when it cannot or need
   * not be made (not an image, an SVG, already small enough, or undecodable): then the caller serves the original.
   */
  async get(cid, record, width, fit = 'cover', variant) {
    if (!CID.test(String(cid)) || !RESIZABLE.has(record?.type) || (!variant && !THUMB_WIDTHS.includes(width))) return null;
    // Trending uses a separate cached variant that keeps the full source framing.
    const preserveAspect = fit === 'inside';
    const key = `${cid}-${width}${variant ? '-' + variant.kind + '-' + variant.format : preserveAspect ? '-inside' : ''}`;
    if ((this.failed.get(key) ?? 0) > Date.now()) return null;
    const hit = this.memory.get(key);
    if (hit) { this.remember(key, hit); return hit; }
    const file = this.dir ? join(this.dir, `${key}.${variant?.format ?? 'webp'}`) : null;
    if (file && existsSync(file)) { const bytes = readFileSync(file); this.remember(key, bytes); return bytes; }
    if (this.pending.has(key)) return this.pending.get(key);
    if (this.pending.size >= 4) return null;
    const job = (async () => {
      try {
        const sharp = await this.library();
        const input = Buffer.from(record.data, 'base64');
        const pipeline = sharp(input, { animated: false, limitInputPixels: 40_000_000, failOn: 'warning' })
          .rotate()
          .resize({ width, height: variant?.height ?? width, fit: variant || preserveAspect ? 'inside' : 'cover', withoutEnlargement: true })
          .timeout({ seconds: 6 });
        const bytes = await (variant?.format === 'png' ? pipeline.png() : pipeline.webp({ quality: 82, effort: 4 })).toBuffer();
        // A thumbnail that is not smaller than the original is no help: serve the original.
        if (!variant && bytes.length >= input.length) return null;
        if (file && this.diskBytes <= MAX_DISK_BYTES) {
          const tmp = `${file}.${process.pid}.tmp`;
          writeFileSync(tmp, bytes); renameSync(tmp, file);
          this.diskBytes += bytes.length - (this.files.get(file) ?? 0);
          this.files.set(file, bytes.length);
          this.pruneDisk();
        }
        this.remember(key, bytes);
        return bytes;
      } catch {
        if (this.failed.size >= this.memoryEntries) this.failed.delete(this.failed.values().next().value);
        this.failed.set(key, Date.now() + 60_000);
        return null;
      } finally { this.pending.delete(key); }
    })();
    this.pending.set(key, job);
    return job;
  }
}
