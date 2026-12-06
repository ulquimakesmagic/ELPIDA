import { BRANDING, artworkCrop } from '../web/branding-spec.mjs';

const MAX_PIXELS = 24_000_000;
const MAX_FRAMES = 48;
const MAX_DURATION_MS = 15_000;
const options = { limitInputPixels: MAX_PIXELS, failOn: 'warning' };
const formatOf = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/webp': 'webp', 'image/gif': 'gif' };
let active = 0;
let library;

export async function processTokenArtwork(data, kind, crop) {
  if (active >= 2) throw Object.assign(new Error('Artwork processing is busy. Retry in a moment.'), { status: 429 });
  active++;
  try {
    const sharp = (await (library ??= import('sharp'))).default;
    const [header, encoded] = data.split(',');
    const original = Buffer.from(encoded, 'base64');
    const originalType = header.slice(5, header.indexOf(';'));
    let metadata;
    try { metadata = await sharp(original, options).metadata(); }
    catch { throw new Error('This image could not be decoded safely.'); }
    if (metadata.format !== formatOf[originalType]) throw new Error('The image format does not match the upload.');
    const count = metadata.pages ?? 1;
    const frameHeight = metadata.pageHeight ?? metadata.height;
    const delay = Array.from({ length: count > MAX_FRAMES ? 0 : count }, (_, i) => Math.max(20, metadata.delay?.[i] ?? 100));
    if (metadata.width * frameHeight * count > MAX_PIXELS || count > MAX_FRAMES || delay.reduce((total, ms) => total + ms, 0) > MAX_DURATION_MS) {
      throw new Error('Artwork exceeds the decoded image limit or the animation limit of 48 frames and 15 seconds.');
    }
    const size = BRANDING[kind];
    const oriented = metadata.autoOrient ?? metadata;
    const { left, top, width, height } = artworkCrop(oriented.width, count > 1 ? frameHeight : oriented.height, kind, crop);
    const frames = [];
    try {
      const deadline = Date.now() + 20_000;
      for (let page = 0; page < count; page++) {
        if (Date.now() >= deadline) throw new Error('Artwork processing timed out.');
        // Use a separate pipeline for extraction so its coordinates are in the oriented, rotated image.
        const { data: pixels, info } = await sharp(original, { ...options, page, pages: 1 }).autoOrient().rotate(crop.rotation)
          .ensureAlpha().raw().timeout({ seconds: 5 }).toBuffer({ resolveWithObject: true });
        frames.push(await sharp(pixels, { raw: { width: info.width, height: info.height, channels: info.channels } })
          .extract({ left, top, width, height }).resize(size.width, size.height, { fit: 'inside' })
          .png().timeout({ seconds: 5 }).toBuffer());
      }
      if (count === 1) return { original, originalType, bytes: frames[0], type: 'image/png' };
      const animation = sharp(frames, { join: { across: 1, animated: true }, limitInputPixels: 64_000_000 })
        .timeout({ seconds: 8 });
      const timing = { delay, loop: metadata.loop ?? 0 };
      const gif = originalType === 'image/gif';
      const bytes = await (gif ? animation.gif(timing) : animation.webp({ ...timing, quality: 86 })).toBuffer();
      if (bytes.length > 12 * 1024 * 1024) throw new Error('Animation exceeds the processed file limit.');
      return { original, originalType, bytes, type: gif ? 'image/gif' : 'image/webp' };
    } catch {
      throw new Error('This artwork could not be processed within the image limits. Try a smaller image.');
    }
  } finally { active--; }
}
