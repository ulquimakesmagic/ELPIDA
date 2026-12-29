// A pool with a wrong price must not set a token's price (29 Dec 2026: STONK's card showed $1.3K and a $939B market cap).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dexLookup, dexMany, tokenLookup, pricesApart, SOL_MINT } from '../apps/bots/core/any-token.mjs';
import { unitsWorth } from '../apps/bots/core/amounts.mjs';
import { installPosition } from '../apps/bots/core/position.mjs';
import { installTokenWatch } from '../apps/bots/core/token-watch.mjs';

const MINT = '6GmAFSYs4gk3FDao5FzzySQpPZaWsa4rUJHacpMpUNgx', MM = 'Ax8PSfCXxmxb8C8kYTzN5CPpTe6PyeZfFf8rrXNCjupx', SPYX = 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W';
const pool = (quote, address, priceUsd, priceNative, coins, usd, volume = 10) => ({ chainId: 'solana', dexId: 'x', pairAddress: MINT, baseToken: { address: MINT, symbol: 'STONK', name: 'STONK' }, quoteToken: { address, symbol: quote },
  priceUsd: String(priceUsd), priceNative: String(priceNative), marketCap: priceUsd * 1e9, liquidity: { base: 1, quote: coins, usd }, volume: { h24: volume } });
// The pools as DexScreener listed them that evening.
const BAD = pool('MM', MM, 1264.11, 82.2959, 242523, 21_967_167, 1_175_287);
const STONK = [pool('SOL', SOL_MINT, 0.06332, 0.001066, 3454, 435_147), pool('SOL', SOL_MINT, 0.06361, 0.001073, 6848, 962_131), BAD, pool('SPYx', SPYX, 0.06296, 0.00008474, 760, 995_748)];
const answer = pairs => async () => ({ ok: true, json: async () => ({ pairs }) });

test('a pool far from what the others agree on is left out: price, market cap, liquidity and volume', async () => {
  for (const pairs of [STONK, [...STONK].reverse()]) {
    const [row] = await dexLookup(MINT, { fetchImpl: answer(pairs) });
    assert.equal(row.priceUsd, 0.06296); assert.equal(row.liquidityUsd, 995_748); assert.ok(row.mcap < 1e8); assert.equal(row.volume24Usd, 30); assert.equal(row.quoteSymbol, 'SPYx');
  }
});
test('a token with one pool, and one without a known coin, keep their price', async () => {
  assert.equal((await dexLookup(MINT, { fetchImpl: answer([BAD]) }))[0].priceUsd, 1264.11);
  const own = pool('SPYx', SPYX, 0.063, 0.00008474, 760, 995_748), dust = pool('SOL', SOL_MINT, 0.9, 0.015, 0.5, 60);
  assert.equal((await dexLookup(MINT, { fetchImpl: answer([own, dust]) }))[0].priceUsd, 0.063, 'a dust pool does not outvote the real one');
});
test('a symbol alone makes no known coin', async () => {
  const fake = pool('USDC', MM, 1264, 1264, 20_000, 40_000_000);
  assert.equal((await dexLookup(MINT, { fetchImpl: answer([fake, ...STONK]) }))[0].priceUsd, 0.06296);
});
test('Codex and DexScreener disagreeing: agreed pools win, otherwise Codex; no answer from DexScreener is marked', async () => {
  const both = (pairs, price) => async url => ({ ok: true, json: async () => (String(url).includes('codex') ? { data: { filterTokens: { results: [{ liquidity: '5', marketCap: String(price * 1e9), priceUSD: String(price), token: { address: MINT, symbol: 'STONK', name: 'STONK', networkId: 1399811149 } }] } } } : { pairs }) });
  assert.equal((await tokenLookup(MINT, { codexKey: 'k', fetchImpl: both(STONK, 1300) }))[0].priceUsd, 0.06296);
  assert.equal((await tokenLookup(MINT, { codexKey: 'k', fetchImpl: both(STONK, 0.064) }))[0].priceUsd, 0.064);
  assert.equal((await tokenLookup(MINT, { codexKey: 'k', fetchImpl: both([BAD], 0.064) }))[0].priceUsd, 0.064);
  const down = async (url, o) => (String(url).includes('codex') ? both([], 0.064)(url, o) : { ok: false });
  assert.equal((await tokenLookup(MINT, { codexKey: 'k', fetchImpl: down }))[0].partial, true);
});

function engine(methods) { class E {} ; installPosition?.(E); installTokenWatch(E); return Object.assign(new E(), { now: () => 1e12, fetchImpl: null, log() {} }, methods); }
test('a live update that jumps is checked against every source first', async () => {
  const card = { chain: 'solana', address: MINT, dex: { priceUsd: 0.063, mcap: 63e6 } };
  const e = engine({ anyTools: () => ({ price: async () => [{ chain: 'solana', priceUsd: 1264, mcap: 1.2e12 }] }), marketOf: async () => ({ chain: 'solana', priceUsd: 0.0631, mcap: 63.1e6 }) });
  assert.deepEqual(await e.livePrice(card), { priceUsd: 0.0631, mcap: 63.1e6 });
  const real = engine({ anyTools: () => ({ price: async () => [{ chain: 'solana', priceUsd: 0.2, mcap: 2e8 }] }), marketOf: async () => ({ chain: 'solana', priceUsd: 0.2, mcap: 2e8 }) });
  assert.equal((await real.livePrice(card)).priceUsd, 0.2, 'a real jump shows');
});
test('a market cap alert does not fire on a price the other sources do not have', async () => {
  const sent = [], done = [];
  const make = all => engine({ marketOf: async () => all, sendAlert: async (u, k, m) => sent.push(m), chainName: () => 'Solana', tickerLink: () => '$STONK', alertButtons: () => [], store: { setAlertState: id => (done.push(id), true), audit() {} } });
  const a = { id: 1, user_id: 'tg:1', chain: 'solana', token: MINT, kind: 'mc', target: 1e8, ref_value: 63e6, ref_price: 0.063, card: { symbol: 'STONK' } }, bad = { chain: 'solana', priceUsd: 1264, mcap: 1.2e12 };
  await make({ priceUsd: 0.063, mcap: 63e6 }).priceAlert(a, bad); assert.equal(sent.length + done.length, 0);
  await make({ priceUsd: 0.12, mcap: 1.2e8 }).priceAlert(a, { chain: 'solana', priceUsd: 0.12, mcap: 1.2e8 }); assert.equal(sent.length, 1);
});
test('a fixed sale started from a wrong price still ends on the amount asked for', async () => {
  const quote = async u => { if (u < 1000n) throw new Error('No route'); return { out: u * 2n }; };
  const r = await unitsWorth({ target: 100_000n, held: 10_000_000n, guess: 3n, quote });
  assert.equal(r.units, 50_000n); assert.equal(r.quote.out, 100_000n);
});
test('pricesApart', () => { assert.ok(pricesApart(1264, 0.063)); assert.ok(!pricesApart(1, 1.4)); assert.ok(!pricesApart(null, 1)); });
