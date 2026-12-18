// xStocks' icons (18 December 2026): Jupiter's icon for an xStock, fetched by the server and checked to be an image.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createXStockIcons } from '../apps/api/xstock-icons.mjs';

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(120)]);

test('an xStock icon is the image Jupiter lists, fetched once; other symbols, non-https URLs and non-images get none', async () => {
  const fetched = [];
  const urls = { AAPLx: 'https://example.com/aapl.png', TSLAx: 'http://example.com/tsla.png', SVGx: 'https://example.com/x.svg' };
  const icons = createXStockIcons({ iconUrl: async s => urls[s] ?? null,
    fetchImpl: async url => { fetched.push(url); return { ok: true, status: 200, arrayBuffer: async () => (url.endsWith('.svg') ? Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>') : png) }; } });
  const a = await icons.icon('AAPLx');
  assert.equal(a.type, 'image/png'); assert.equal(a.bytes.length, png.length);
  await icons.icon('AAPLx');
  assert.deepEqual(fetched, ['https://example.com/aapl.png'], 'cached after the first fetch');
  assert.equal(await icons.icon('TSLAx'), null, 'an http URL is not fetched');
  assert.equal(await icons.icon('SVGx'), null, 'an SVG is not served');
  assert.equal(await icons.icon('MSFTx'), null, 'no listed icon');
  assert.equal(await icons.icon('../x'), null);
  assert.equal(fetched.length, 2);
});
