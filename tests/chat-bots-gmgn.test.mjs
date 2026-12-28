// GMGN's token security data: off without a key, named as GMGN's, and never a pass it did not give (Ulquiorra, 28 Dec 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { GmgnSource, readSecurity } from '../apps/bots/core/gmgn.mjs';
import { botConfig } from '../apps/bots/index.mjs';
import { honeypotLine, lpLine } from '../apps/bots/core/token-safety.mjs';

const TOKEN = '0x6982508145454Ce325dDbE47a25d4ec3d2311933', KEY = 'test-key';
const data = { is_honeypot: 'no', sell_tax: '0.03', burn_status: 'burn', top_10_holder_rate: 0.21, suspected_insider_hold_rate: 0.004, bundler_trader_amount_rate: 0, sniper_count: 7 };
const reply = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers });

test('off unless the server has a key', () => {
  const env = { TELEGRAM_BOT_TOKEN: 't', ELPIDA_BOT_WALLET_KEY: '11'.repeat(32) };
  assert.equal(botConfig(env).gmgnKey, null); assert.equal(botConfig({ ...env, GMGN_API_KEY: ' ' }).gmgnKey, null); assert.equal(botConfig({ ...env, GMGN_API_KEY: ` ${KEY} ` }).gmgnKey, KEY);
});

test('at most four requests a second; a card that would wait too long goes without', async () => {
  let now = 0; const at = [];
  const g = new GmgnSource({ key: KEY, now: () => now, sleep: async ms => { at.push(ms); }, fetchImpl: async () => reply({ code: 0, data }) });
  const got = await Promise.all(Array.from({ length: 20 }, () => g.security(TOKEN, 'base-mainnet')));
  assert.deepEqual(at.slice(0, 3), [250, 500, 750]); assert.equal(got.filter(Boolean).length, 13);
  now = 10_000; assert.ok(await g.security(TOKEN, 'base-mainnet'));
});

test('reads GMGN\'s ratios as percentages, and leaves out zeros and unknowns', () => {
  const s = readSecurity(data, 'ethereum-mainnet');
  assert.equal(s.honeypot, false); assert.equal(s.sellTax, 3); assert.equal(s.lpBurned, true); assert.equal(s.top10, 21); assert.equal(s.insiders, 0.4); assert.equal(s.bundledVolume, null); assert.equal(s.sniperWallets, 7);
  assert.equal(readSecurity({ ...data, is_honeypot: '' }, 'ethereum-mainnet').honeypot, null);
  assert.equal(readSecurity(data, 'solana').honeypot, null, 'GMGN does not check honeypots on Solana');
  assert.equal(readSecurity({ burn_status: '', top_10_holder_rate: 21 }, 'solana').lpBurned, null); assert.equal(readSecurity({ top_10_holder_rate: 21 }, 'solana').top10, null, 'not a ratio');
  assert.equal(readSecurity(null, 'solana'), null);
});

test('one request a token with the key in a header only, and silence during a rate limit', async () => {
  let now = 1_800_000_000_000, answer = () => reply({ code: 0, data }); const seen = [], logs = [];
  const g = new GmgnSource({ key: KEY, now: () => now, sleep: async () => {}, log: e => logs.push(e), fetchImpl: async (url, o) => { seen.push({ url, o }); return answer(); } });
  assert.equal((await g.security(TOKEN, 'ethereum-mainnet')).honeypot, false);
  const u = new URL(seen[0].url);
  assert.equal(`${u.origin}${u.pathname}`, 'https://openapi.gmgn.ai/v1/token/security'); assert.equal(u.searchParams.get('chain'), 'eth'); assert.equal(u.searchParams.get('timestamp'), '1800000000');
  assert.ok(!seen[0].url.includes(KEY)); assert.equal(seen[0].o.headers['X-APIKEY'], KEY); assert.equal(seen[0].o.redirect, 'error');
  assert.equal(await g.security(TOKEN, 'base-sepolia'), null); assert.equal(seen.length, 1, 'a network GMGN does not cover is not asked');
  answer = () => reply({ code: 429, error: 'RATE_LIMIT_BANNED' }, 429, { 'x-ratelimit-reset': String(now / 1000 + 60) });
  assert.equal(await g.security(TOKEN, 'solana'), null); assert.equal(seen.length, 2);
  now += 59_000; await g.security(TOKEN, 'solana'); assert.equal(seen.length, 2, 'still waiting');
  now += 2_000; answer = () => reply({ code: 0, data }); assert.ok(await g.security(TOKEN, 'solana')); assert.equal(g.why, null);
  answer = () => reply({ code: 401 }, 401); assert.equal(await g.security(TOKEN, 'solana'), null); assert.match(g.why, /check the key/);
  answer = () => { throw new Error(`failed ${KEY}`); }; assert.equal(await g.security(TOKEN, 'solana'), null);
  assert.ok(!JSON.stringify([logs, g, g.why]).includes(KEY), 'the key is never logged');
});

test('the card: a test sale comes first, a warning from either source shows, and GMGN is named', () => {
  const chain = 'robinhood-mainnet', sale = { honeypot: false, sellTax: 1 };
  assert.match(honeypotLine({ chain, sale: null, gmgn: { honeypot: false } }), /\*\*No\*\*, says GMGN/);
  assert.match(honeypotLine({ chain, sale: null, gmgn: { honeypot: null } }), /not checked/);
  assert.match(honeypotLine({ chain, sale, gmgn: { honeypot: true } }), /warning.*GMGN flags it/);
  assert.match(honeypotLine({ chain, sale: null, sellTax: 60, gmgn: { honeypot: false } }), /Likely/);
  assert.match(lpLine({ lp: null, gmgn: { lpBurned: true } }), /says GMGN/); assert.match(lpLine({ lp: { burned: 10, locked: null }, gmgn: { lpBurned: true } }), /10\.0%/);
  assert.match(lpLine({ lp: null, gmgn: { lpBurned: null } }), /not available/);
});
