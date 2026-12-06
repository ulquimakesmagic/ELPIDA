import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { BRANDING, DEFAULT_CROP, artworkCrop } from '../apps/web/branding-spec.mjs';
import { normalizeMetadata } from '../apps/web/metadata.mjs';
import { processTokenArtwork } from '../apps/api/token-artwork.mjs';
import { MetadataStore, rawCid } from '../apps/api/metadata-store.mjs';
import { Thumbnails } from '../apps/api/thumbnails.mjs';
import { startServer } from '../apps/api/server.mjs';
import { renderTokenPage } from '../packages/core/token-seo.mjs';

const dataUrl = (type, bytes) => `data:${type};base64,${bytes.toString('base64')}`;
const raster = (width, height, background = '#22bb8880') => sharp({ create: { width, height, channels: 4, background } });
const metadata = (image, banner) => ({ name: 'Artwork', symbol: 'ART', description: 'Artwork fixtures', image, ...(banner ? { banner } : {}), brandingCrop: { image: DEFAULT_CROP, ...(banner ? { banner: DEFAULT_CROP } : {}) } });

test('shared crop geometry locks ratios and clamps pan after 90-degree rotation', () => {
  assert.deepEqual(artworkCrop(300, 900, 'banner', { ...DEFAULT_CROP, x: 1, rotation: 90 }), {
    left: 0, top: 0, width: 900, height: 300, sourceWidth: 900, sourceHeight: 300,
  });
  assert.equal(artworkCrop(1024, 1024, 'image', { ...DEFAULT_CROP, x: 1, zoom: 2 }).left, 512);
  assert.throws(() => artworkCrop(799, 299, 'banner', { ...DEFAULT_CROP, zoom: 2 }), /600 × 200/);
});

test('PNG, JPEG and WebP decode into exact masters, without stripping alpha or leaking EXIF', async () => {
  for (const format of ['png', 'webp', 'jpeg']) {
    const original = await raster(760, 340).toFormat(format).toBuffer();
    const image = dataUrl(`image/${format}`, original);
    const output = await processTokenArtwork(image, 'image', { ...DEFAULT_CROP, rotation: 90 });
    const info = await sharp(output.bytes).metadata();
    assert.equal(info.width, 1024);
    assert.equal(info.height, 1024);
    assert.equal(output.type, 'image/png');
    assert.deepEqual(output.original, original);
    if (format !== 'jpeg') {
      const { data } = await sharp(output.bytes).raw().toBuffer({ resolveWithObject: true });
      assert.equal(data[3], 128);
    }
  }
  const turned = await raster(300, 900).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const banner = await processTokenArtwork(dataUrl('image/jpeg', turned), 'banner', DEFAULT_CROP);
  const info = await sharp(banner.bytes).metadata();
  assert.deepEqual([info.width, info.height, info.exif, info.orientation], [1500, 500, undefined, undefined]);
});

test('animated GIF and WebP keep different frames, timing, loop and crop', async () => {
  const frames = await Promise.all(['#ee0000', '#0022ee'].map(color => raster(450, 300, color).png().toBuffer()));
  for (const format of ['gif', 'webp']) {
    const input = await sharp(frames, { join: { across: 1, animated: true } })[format]({ delay: [80, 150], loop: 2 }).toBuffer();
    const processed = await processTokenArtwork(dataUrl(`image/${format}`, input), 'image', { ...DEFAULT_CROP, rotation: 90 });
    const meta = await sharp(processed.bytes, { animated: true }).metadata();
    assert.deepEqual([meta.width, meta.pageHeight, meta.pages, meta.delay, meta.loop], [1024, 1024, 2, [80, 150], 2]);
    const first = await sharp(processed.bytes, { page: 0 }).raw().toBuffer();
    const second = await sharp(processed.bytes, { page: 1 }).raw().toBuffer();
    assert.ok(first[0] > 200 && second[2] > 200);
    const store = new MetadataStore({ jwt: null });
    const { metadata: resolved } = await store.publish(metadata(dataUrl(`image/${format}`, input)));
    assert.equal(resolved.animatedImage, true);
    assert.equal(resolved.animatedBanner, undefined);
  }
});

test('rejects malformed, oversized, mislabeled, undersized and overlong assets', async () => {
  const bad = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  await assert.rejects(processTokenArtwork(dataUrl('image/png', bad), 'image', DEFAULT_CROP), /decoded/);
  const jpeg = await raster(256, 256).jpeg().toBuffer();
  await assert.rejects(processTokenArtwork(dataUrl('image/png', jpeg), 'image', DEFAULT_CROP), /does not match/);
  const small = await raster(255, 255).png().toBuffer();
  await assert.rejects(processTokenArtwork(dataUrl('image/png', small), 'image', DEFAULT_CROP), /256 × 256/);
  const cap = await raster(5000, 4900, 'white').png().toBuffer();
  await assert.rejects(processTokenArtwork(dataUrl('image/png', cap), 'image', DEFAULT_CROP), /limit|safely/);
  const bytes = Buffer.alloc(5 * 1024 * 1024 + 1); bad.copy(bytes);
  assert.throws(() => normalizeMetadata({ image: dataUrl('image/png', bytes) }), /5 MB/);
  const long = await sharp([await raster(300, 300, 'white').png().toBuffer(), await raster(300, 300, 'black').png().toBuffer()], { join: { animated: true } }).gif({ delay: [9000, 9000] }).toBuffer();
  await assert.rejects(processTokenArtwork(dataUrl('image/gif', long), 'image', DEFAULT_CROP), /15 seconds/);
});

test('derivatives preserve ratios, generate exact presets and deduplicate concurrent work', async () => {
  const thumbs = new Thumbnails();
  for (const [kind, spec] of Object.entries(BRANDING)) {
    const bytes = await raster(spec.width, spec.height).png().toBuffer();
    const cid = rawCid(bytes), record = { type: 'image/png', data: bytes.toString('base64') };
    for (const width of spec.widths) {
      const height = width * spec.height / spec.width;
      const variant = { kind, height, format: 'webp' };
      const [a, b] = await Promise.all([thumbs.get(cid, record, width, 'inside', variant), thumbs.get(cid, record, width, 'inside', variant)]);
      assert.equal(a, b);
      const info = await sharp(a).metadata();
      assert.deepEqual([info.width, info.height, info.hasAlpha], [width, height, true]);
    }
  }
});

test('publishes canonicals with verified MIME references, keeps private originals and reuses pins after restart', async t => {
  const path = mkdtempSync(join(tmpdir(), 'elpida-branding-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const icon = await raster(720, 500).jpeg().toBuffer(), banner = await raster(900, 300).webp().toBuffer();
  const body = metadata(dataUrl('image/jpeg', icon), dataUrl('image/webp', banner));
  let uploads = 0;
  const opts = { path, jwt: 'fixture', chainBound: true, fetcher: async (url, options) => {
    assert.equal(url, 'https://uploads.pinata.cloud/v3/files');
    uploads++;
    return Response.json({ data: { cid: rawCid(Buffer.from(await options.body.get('file').arrayBuffer())) } });
  } };
  const store = new MetadataStore(opts);
  const [result, duplicate] = await Promise.all([store.publish(body, true), store.publish(body, true)]);
  assert.equal(uploads, 3);
  assert.equal(result.uri, duplicate.uri);
  assert.equal(result.metadata.brandingVersion, 'v1');
  const doc = JSON.parse(Buffer.from(store.getPublic(result.uri.slice(7)).data, 'base64'));
  assert.deepEqual(doc.properties.files, [{ uri: doc.image, type: 'image/png' }, { uri: doc.banner, type: 'image/png' }]);
  assert.equal(doc.banner_url, 'https://ipfs.io/ipfs/' + doc.banner.slice(7));
  assert.equal(doc.brandingCrop, undefined);
  assert.equal(store.get(rawCid(icon)).type, 'image/jpeg');
  assert.equal(store.getPublic(rawCid(icon)), null);
  const restarted = new MetadataStore(opts);
  assert.deepEqual(await restarted.resolve(result.uri), result.metadata);
  assert.equal((await restarted.publish(body, true)).uri, result.uri);
  assert.equal(uploads, 3);
  restarted.retainPublished(result.uri);
  assert.equal(restarted.status().storage.pendingBytes, 0);
});

test('failed pinning is retriable and resolves metadata through a fixed fallback gateway', async () => {
  const bytes = await raster(400, 400).png().toBuffer();
  let failed = true;
  const store = new MetadataStore({ jwt: 'fixture', fetcher: async (_, options) => {
    if (failed) return new Response(null, { status: 503 });
    return Response.json({ data: { cid: rawCid(Buffer.from(await options.body.get('file').arrayBuffer())) } });
  } });
  const body = metadata(dataUrl('image/png', bytes));
  await assert.rejects(store.publish(body, true), /provider rejected/);
  failed = false;
  const { uri } = await store.publish(body, true);
  const document = Buffer.from(store.get(uri.slice(7)).data, 'base64');
  const urls = [];
  const reader = new MetadataStore({ gateway: 'https://broken.example/ipfs/', fetcher: async url => {
    urls.push(url);
    return url.startsWith('https://ipfs.io/') ? new Response(document) : new Response(null, { status: 503 });
  } });
  const resolved = await reader.resolve(uri);
  assert.equal(urls.length, 2);
  assert.equal(resolved.banner, undefined);
  assert.equal(resolved.brandingVersion, 'v1');
});

test('local launch exposes stable unauthenticated logo and banner variants, HEAD and ETags', async t => {
  const server = await startServer({ port: 0, seed: false });
  t.after(() => server.close());
  const url = server.url;
  const config = await fetch(url + '/api/config').then(r => r.json());
  const icon = dataUrl('image/png', await raster(450, 350).png().toBuffer());
  const banner = dataUrl('image/png', await raster(900, 300).png().toBuffer());
  const launch = await fetch(url + '/api/launch', { method: 'POST', headers: { Origin: url, 'Content-Type': 'application/json', 'X-Elpida-Token': config.csrf },
    body: JSON.stringify({ ...metadata(icon, banner), account: '0', pair: 'native', firstBuy: '0' }) });
  assert.equal(launch.status, 200, await launch.clone().text());
  const state = await fetch(url + '/api/state?account=0').then(r => r.json());
  const token = state.tokens.find(t => t.symbol === 'ART');
  assert.equal(token.metadata.brandingVersion, 'v1');
  const cdn = url + token.metadata.banner + '?asset=banner&w=900';
  const image = await fetch(cdn);
  assert.equal(image.headers.get('Content-Type'), 'image/webp');
  assert.match(image.headers.get('Cache-Control'), /immutable/);
  const etag = image.headers.get('ETag');
  const info = await sharp(Buffer.from(await image.arrayBuffer())).metadata();
  assert.deepEqual([info.width, info.height], [900, 300]);
  const head = await fetch(cdn, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('ETag'), etag);
  assert.equal((await fetch(cdn, { headers: { 'If-None-Match': etag } })).status, 304);
  assert.equal((await fetch(url + token.metadata.banner + '?asset=banner&w=987')).status, 400);
  assert.equal((await fetch(url + '/branding-editor.mjs')).status, 200);
  assert.equal((await fetch(url + '/branding-spec.mjs')).status, 200);
  assert.match(renderTokenPage({ token, network: 'local', origin: url, networkName: 'Local' }), /summary_large_image/);
});
