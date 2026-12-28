import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import sharp from 'sharp';
import { VENUE_ICON_NAMES } from '../apps/bots/core/icons.mjs';

const dir = new URL('../apps/web/assets/venues/', import.meta.url), readme = readFileSync(new URL('README.md', dir), 'utf8');

test('every chain and protocol emoji has a readable logo with its source written down, or is listed as having none', async () => {
  for (const name of VENUE_ICON_NAMES.filter(n => n !== 'elpida')) {
    const file = ['png', 'svg'].map(x => new URL(`${name}.${x}`, dir)).find(u => existsSync(u));
    if (!file) { assert.ok(readme.includes(`- **${name}:**`), `${name} has no logo and is not listed`); continue; }
    assert.match(readme, new RegExp(`^\\| ${name} \\| \\S+/\\S+ \\| \`.+\` \\|$`, 'm'), `${name}: no source`);
    const m = await sharp(readFileSync(file)).metadata();
    assert.ok(m.width >= 100 && m.width === m.height, `${name}: ${m.width}x${m.height}`);
  }
});
