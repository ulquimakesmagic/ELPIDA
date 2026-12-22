// Token data on the bot's cards (Malik, 21 Dec 2026: "some tokens show as $0 liquidity even when they have liquidity",
// "perhaps we need to use codex"): unknown liquidity is unknown, not $0, and Codex fills numbers when a key is set.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dexLookup, codexLookup, tokenLookup, CODEX_NETWORKS } from '../apps/bots/core/any-token.mjs';

const TOKEN = '0x04f23F6510664a154a54dB920C910f9116C37777';
const dexAnswer = pairs => async () => ({ ok: true, json: async () => ({ pairs }) });
const pair = (chainId, liquidity, extra = {}) => ({ chainId, baseToken: { address: TOKEN, symbol: 'FOMO', name: 'Fomo' }, priceUsd: '0.001', marketCap: 50000, ...(liquidity === undefined ? {} : { liquidity: { usd: liquidity } }), url: 'https://dexscreener.com/bsc/0xabc', ...extra });

test('a DexScreener pair with no liquidity figure reads as unknown, not $0; known figures still add up', async () => {
  assert.equal((await dexLookup(TOKEN, { fetchImpl: dexAnswer([pair('bsc', undefined)]) }))[0].liquidityUsd, null);
  const two = await dexLookup(TOKEN, { fetchImpl: dexAnswer([pair('bsc', undefined), pair('bsc', 1200)]) });
  assert.equal(two[0].liquidityUsd, 1200);
  assert.equal((await dexLookup(TOKEN, { fetchImpl: dexAnswer([pair('bsc', 0)]) }))[0].liquidityUsd, 0, 'a real zero stays zero');
});

test('Codex: one query for every network, its numbers win where it has them, DexScreener keeps the chart link', async () => {
  let sent = null;
  const fetchImpl = async (url, init) => {
    if (String(url).startsWith('https://graph.codex.io/')) {
      sent = { url, init, body: JSON.parse(init.body) };
      return { ok: true, json: async () => ({ data: { filterTokens: { results: [{ liquidity: '8800.5', marketCap: '61000', priceUSD: '0.0011', token: { address: TOKEN, name: 'Fomo', symbol: 'FOMO', networkId: 56 } },
        { liquidity: null, marketCap: '9223372036854775806', priceUSD: '0.002', token: { address: TOKEN, name: 'Fomo', symbol: 'FOMO', networkId: 8453 } }] } } }) };
    }
    return { ok: true, json: async () => ({ pairs: [pair('bsc', undefined)] }) };
  };
  const rows = await tokenLookup(TOKEN, { fetchImpl, codexKey: 'ck' });
  assert.equal(sent.init.headers.Authorization, 'ck');
  assert.ok(sent.body.variables.tokens.includes(`${TOKEN}:56`) && !sent.body.variables.tokens.some(t => t.endsWith(`:${CODEX_NETWORKS.solana}`)), 'EVM networks only for a 0x address');
  const bnb = rows.find(r => r.chain === 'bnb-mainnet'), base = rows.find(r => r.chain === 'base-mainnet');
  assert.equal(bnb.liquidityUsd, 8800.5); assert.equal(bnb.mcap, 61000); assert.equal(bnb.url, 'https://dexscreener.com/bsc/0xabc');
  assert.equal(base.liquidityUsd, null); assert.equal(base.mcap, null, 'a market cap Codex could not compute is unknown');
  assert.deepEqual(await codexLookup(TOKEN, { apiKey: null, fetchImpl }), [], 'no key, no call');
});
