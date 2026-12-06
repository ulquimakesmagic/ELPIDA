export const BRANDING_FORMATS = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
export const BRANDING = {
  image: { width: 1024, height: 1024, minWidth: 256, minHeight: 256, widths: [32, 64, 128, 256, 512, 1024] },
  banner: { width: 1500, height: 500, minWidth: 600, minHeight: 200, widths: [600, 900, 1500] },
};
export const DEFAULT_CROP = { x: .5, y: .5, zoom: 1, rotation: 0 };

export function normalizeCrop(crop) {
  if (!crop || typeof crop !== 'object' || ![0, 90, 180, 270].includes(crop.rotation)
    || !Number.isFinite(crop.zoom) || crop.zoom < 1 || crop.zoom > 4
    || ![crop.x, crop.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) {
    throw new Error('Check the framing of your token artwork.');
  }
  const { x, y, zoom, rotation } = crop;
  return { x, y, zoom, rotation };
}

export function artworkCrop(width, height, kind, crop) {
  const { rotation, zoom, x, y } = crop;
  if (rotation % 180) [width, height] = [height, width];
  const spec = BRANDING[kind], ratio = spec.width / spec.height;
  const units = Math.floor(Math.min(width / ratio, height) / zoom);
  const w = units * ratio, h = units;
  if (w < spec.minWidth || h < spec.minHeight) throw new Error(`Keep at least ${spec.minWidth} × ${spec.minHeight} pixels in the crop.`);
  const start = (offset, length, total) => Math.round(Math.max(0, Math.min(total - length, offset * total - length / 2)));
  return { left: start(x, w, width), top: start(y, h, height), width: w, height: h, sourceWidth: width, sourceHeight: height };
}
