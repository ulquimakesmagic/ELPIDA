// Pre-launch mode (1 December 2026): a countdown until ELPIDA_LAUNCH_AT, with the launch form open only to the team's
// wallets. These pin the time parsing, who may launch early, the API, and the countdown arithmetic.
import test from 'node:test';
import './helpers/browser-modules.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseLaunchAt, prelaunchPolicy } from '../apps/api/prelaunch.mjs';
import './helpers/browser-modules.mjs';
const { countdownParts, launchDateText } = await import('../apps/web/launch-countdown.mjs');

const TEAM = '0x' + 'ab'.repeat(20), OTHER = '0x' + 'cd'.repeat(20);
const AT = Date.parse('2026-12-05T15:00:00Z') / 1000;

test('the launch time needs an explicit zone; anything else leaves the site open', () => {
  assert.equal(parseLaunchAt('2026-12-05T15:00:00Z'), AT);
  assert.equal(parseLaunchAt('2026-12-05T16:00:00+01:00'), AT);
  for (const bad of [undefined, '', '2026-12-05T15:00:00', 'tomorrow', '2026-13-45T00:00:00Z']) assert.equal(parseLaunchAt(bad), null, String(bad));
});

test('before the launch only admin and early-access wallets may launch; after it everyone may', () => {
  let now = AT - 3600;
  const p = prelaunchPolicy({ ELPIDA_LAUNCH_AT: '2026-12-05T15:00:00Z', ELPIDA_ADMIN_ADDRESSES: TEAM.toUpperCase().replace('0X', '0x'), ELPIDA_PRELAUNCH_WALLETS: `${OTHER.slice(0, -2)}ef` }, () => now);
  assert.equal(p.launchAt(), AT);
  assert.equal(p.allowed(TEAM), true, 'admin wallet, any case');
  assert.equal(p.allowed(`${OTHER.slice(0, -2)}ef`), true, 'early-access wallet');
  assert.equal(p.allowed(OTHER), false);
  assert.equal(p.allowed(null), false);
  assert.equal(p.allowed('not an address'), false);
  now = AT;
  assert.equal(p.launchAt(), null, 'no countdown once the time is reached');
  assert.equal(p.allowed(OTHER), true);
  const open = prelaunchPolicy({}, () => now);
  assert.equal(open.launchAt(), null);
  assert.equal(open.allowed(OTHER), true);
});

test('the countdown splits the time left and stops at zero', () => {
  assert.deepEqual(countdownParts(AT, AT - (2 * 86_400 + 3 * 3600 + 4 * 60 + 5)), { days: 2, hours: 3, minutes: 4, seconds: 5 });
  assert.deepEqual(countdownParts(AT, AT - 0.4), null, 'under a second left counts as open');
  assert.equal(countdownParts(AT, AT), null);
  assert.equal(countdownParts(AT, AT + 10), null);
  assert.equal(launchDateText(AT), 'Saturday 5 December, 15:00 UTC');
});

test('the API reports the launch time and checks a wallet without revealing the list', async t => {
  const keep = { at: process.env.ELPIDA_LAUNCH_AT, admin: process.env.ELPIDA_ADMIN_ADDRESSES };
  process.env.ELPIDA_LAUNCH_AT = new Date(Date.now() + 86_400_000).toISOString();
  process.env.ELPIDA_ADMIN_ADDRESSES = TEAM;
  const { startServer } = await import('../apps/api/server.mjs');
  const app = await startServer({ port: 0, seed: false });
  t.after(() => { app.close(); for (const [k, v] of [['ELPIDA_LAUNCH_AT', keep.at], ['ELPIDA_ADMIN_ADDRESSES', keep.admin]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
  const config = await (await fetch(app.url + '/api/config')).json();
  assert.equal(config.launchAt, parseLaunchAt(process.env.ELPIDA_LAUNCH_AT));
  const ask = async a => (await fetch(app.url + '/api/prelaunch?address=' + a)).json();
  assert.deepEqual(await ask(TEAM), { launchAt: config.launchAt, allowed: true });
  assert.deepEqual(await ask(OTHER), { launchAt: config.launchAt, allowed: false });
  assert.equal(JSON.stringify(config).includes(TEAM.slice(2)), false, 'the early list never reaches the browser');
  assert.equal((await fetch(app.url + '/launch-countdown.mjs')).status, 200);
});

test('the countdown keeps to the CSP: no inline styles or scripts', () => {
  const src = readFileSync(new URL('../apps/web/launch-countdown.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /style\s*[:=]|\.style\.|innerHTML|<script/);
});

test('before the launch the public sees no tokens, trades or analytics', async () => {
  const { PRELAUNCH_HIDDEN } = await import('../apps/web/launch-countdown.mjs');
  assert.deepEqual([...PRELAUNCH_HIDDEN].sort(), ['analytics', 'explore', 'portfolio', 'token']);
  const app = readFileSync(new URL('../apps/web/app.mjs', import.meta.url), 'utf8');
  assert.match(app, /PRELAUNCH_HIDDEN\.has\(r\.name\) && launchLocked\(\)/, 'hidden pages are checked before any page renders');
  assert.equal((app.match(/renderLastSale\(launchLocked\(\) \? \[\] : recentBuys, saleLinks\)/g) ?? []).length, 2, 'the live trade strip stays empty');
});
