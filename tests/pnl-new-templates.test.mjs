// More 4K PnL card templates (Malik, 26 Dec 2026: "add more 4k pnl card templates"): six new artworks, drawn from code
// like the first eight, for the bot and the site.
import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { SCENE_THEMES, backgroundSvg, nextTheme, themeOf, sceneOps, opsToSvg, sceneSize } from '../apps/web/pnl-scene.mjs';

const NEW = ['candles', 'comet', 'summit', 'fireflies', 'dunes', 'gold'];

test('the six new artworks follow the first eight, and the artwork arrows reach them', () => {
  assert.deepEqual(SCENE_THEMES.map(t => t.key).slice(8), NEW);
  for (const k of NEW) { assert.equal(themeOf(k).key, k); assert.match(themeOf(k).accent, /^#[0-9a-f]{6}$/); }
  assert.equal(nextTheme('crystal'), 'candles');
  assert.equal(nextTheme('gold'), 'lantern', 'the arrows wrap round');
  assert.equal(new Set(SCENE_THEMES.map(t => t.key)).size, SCENE_THEMES.length);
});

test('each new artwork draws the same every time and renders as a full 4K picture in both shapes', async () => {
  for (const k of NEW) for (const portrait of [false, true]) {
    const svg = backgroundSvg(k, { portrait, ...sceneSize(portrait, 3840) });
    assert.equal(svg, backgroundSvg(k, { portrait, ...sceneSize(portrait, 3840) }), `${k} is the same each time`);
    assert.ok(!/NaN|undefined/.test(svg), `${k} has no broken numbers`);
    const { width, height } = await sharp(Buffer.from(svg)).metadata();
    assert.deepEqual({ width, height }, sceneSize(portrait, 3840));
    const small = await sharp(Buffer.from(backgroundSvg(k, { portrait, width: portrait ? 90 : 160, height: portrait ? 160 : 90 }))).stats();
    assert.ok(small.channels.some(c => c.stdev > 6), `${k} is a picture, not a flat colour`);
    const card = sceneOps({ symbol: 'HOPE', name: 'Hope', chain: 'Base', pnlUsd: 1234, pnlPct: 56, boughtUsd: 1, soldUsd: 2, holdUsd: 3, user: '@a', date: 'today' }, { theme: k, portrait });
    assert.equal(card.accent, themeOf(k).accent);
    assert.match(opsToSvg(card), /^<svg /);
  }
});
