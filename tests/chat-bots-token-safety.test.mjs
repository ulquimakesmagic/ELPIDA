// Honeypot and burned/locked liquidity on the info card: measured or "not available", never a guess (28 Dec 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, PublicKey } from '@solana/web3.js';
import { Interface } from 'ethers';
import { simulateSale, lpBurned, honeypotLine, isHoneypot, codexTrap, lpLines } from '../apps/bots/core/token-safety.mjs';
import { dexLookup } from '../apps/bots/core/any-token.mjs';

const TOKEN = '0x6982508145454ce325ddbe47a25d4ec3d2311933', chain = 'ethereum-mainnet';
const answer = (body, ok = true) => async () => ({ ok, json: async () => ({ token: { address: TOKEN }, ...body }) });

test('honeypot: only a simulation that went through says no', async () => {
  const run = (body, ok) => simulateSale(TOKEN, { chain, fetchImpl: answer(body, ok) });
  assert.deepEqual(await run({ simulationSuccess: true, honeypotResult: { isHoneypot: false }, simulationResult: { buyTax: 0, sellTax: 3 } }), { honeypot: false, reason: null, buyTax: 0, sellTax: 3 });
  assert.equal((await run({ simulationSuccess: false, honeypotResult: { isHoneypot: true, honeypotReason: 'TRANSFER_FROM **FAILED**' } })).honeypot, true);
  assert.equal(await run({ simulationSuccess: false, honeypotResult: { isHoneypot: false } }), null, 'a failed simulation proves nothing');
  assert.equal(await run({ simulationSuccess: true }), null);
  assert.equal(await run({}, false), null);
  assert.equal(await run({ token: { address: '0x' + '1'.repeat(40) }, simulationSuccess: true, honeypotResult: { isHoneypot: false } }), null, 'an answer about another token');
  let asked = 0; await simulateSale(TOKEN, { chain: 'robinhood-mainnet', fetchImpl: async () => { asked++; } }); assert.equal(asked, 0, 'a network it does not cover');
});

test('honeypot: any proof of a trap wins, no needs a sale that went through, and otherwise there is no line', () => {
  assert.equal(honeypotLine({ sale: { honeypot: true, reason: 'NO SELL' } }), '{e:warning} Honeypot: **Yes**');
  assert.equal(honeypotLine({ sale: { honeypot: false, sellTax: 3 } }), '{e:shield} Honeypot: **No**');
  assert.equal(honeypotLine({ own: { sells: true } }), '{e:shield} Honeypot: **No**'); assert.equal(isHoneypot({ own: { sells: false }, gmgn: { honeypot: false } }), true);
  assert.equal(isHoneypot({ sale: { honeypot: false, sellTax: 60 } }), true, 'it takes more than half');
  assert.equal(honeypotLine({}), null, 'nothing measured it: never a No'); assert.equal(honeypotLine({ sellTax: 0 }), null);
  assert.equal(isHoneypot({ sellers: 60, buyers: 90 }), false); assert.equal(isHoneypot({ sellers: 2, buyers: 900 }), null);
  assert.equal(codexTrap({ coverage: 'ANALYZED', reasons: [], sellTax: 0.01 }), false); assert.equal(codexTrap({ coverage: 'ANALYZED', reasons: ['PROOF_HONEYPOT_SIM'], sellTax: null }), true);
  for (const r of [null, { coverage: 'NOT_ANALYZED', reasons: [], sellTax: null }, { coverage: 'STALE', reasons: [], sellTax: 0 }, { coverage: 'ANALYZED', reasons: ['TAX_HONEYPOT_UNCONFIRMED'], sellTax: 0 }]) assert.equal(codexTrap(r), null);
});

const PUMPSWAP = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA', CPMM = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C';
function solana({ owner, mintAt, issuedAt, issued, supply, locked = null }) {
  const lpMint = Keypair.generate().publicKey, pool = Keypair.generate().publicKey, data = Buffer.alloc(800);
  lpMint.toBuffer().copy(data, mintAt); data.writeBigUInt64LE(issued, issuedAt);
  const held = Buffer.alloc(165); if (locked != null) held.writeBigUInt64LE(locked, 64);
  return { pool: pool.toBase58(), connection: {
    getAccountInfo: async k => (k.equals(pool) ? { owner: new PublicKey(owner), data } : locked == null ? null : { data: held }),
    getTokenSupply: async k => { assert.ok(k.equals(lpMint)); return { value: { amount: String(supply) } }; } } };
}

test('Solana LP: burned is what the pool issued less what still exists; Raydium CPMM adds its locker', async () => {
  const swap = solana({ owner: PUMPSWAP, mintAt: 107, issuedAt: 203, issued: 1000n, supply: 250n });
  assert.deepEqual(await lpBurned({ chain: 'solana', ...swap }), { burned: 75, locked: null });
  const cp = solana({ owner: CPMM, mintAt: 136, issuedAt: 333, issued: 1000n, supply: 100n, locked: 100n });
  assert.deepEqual(await lpBurned({ chain: 'solana', ...cp }), { burned: 90, locked: 10 });
  assert.equal(await lpBurned({ chain: 'solana', ...solana({ owner: PUMPSWAP, mintAt: 107, issuedAt: 203, issued: 10n, supply: 20n }) }), null, 'numbers that cannot be');
  assert.equal(await lpBurned({ chain: 'solana', ...solana({ owner: Keypair.generate().publicKey.toBase58(), mintAt: 0, issuedAt: 40, issued: 1n, supply: 1n }) }), null, 'a pool type with no LP token');
  assert.equal(await lpBurned({ chain: 'solana', pool: swap.pool, connection: { getAccountInfo: async () => { throw new Error('429'); } } }), null);
});

test('EVM LP: a V2 pair burned to the dead addresses; anything else is not measured', async () => {
  const abi = new Interface(['function totalSupply() view returns (uint256)', 'function balanceOf(address) view returns (uint256)', 'function getReserves() view returns (uint112,uint112,uint32)']);
  const provider = v2 => ({ call: async tx => {
    const f = abi.parseTransaction({ data: tx.data });
    if (f.name === 'getReserves') { if (!v2) throw Object.assign(new Error('revert'), { code: 'CALL_EXCEPTION' }); return abi.encodeFunctionResult(f.name, [1, 1, 1]); }
    return abi.encodeFunctionResult(f.name, [f.name === 'totalSupply' ? 1000n : /dead$/i.test(f.args[0]) ? 980n : 10n]);
  } });
  assert.deepEqual(await lpBurned({ chain, pool: TOKEN, provider: provider(true) }), { burned: 99, locked: null });
  assert.equal(await lpBurned({ chain, pool: TOKEN, provider: provider(false) }), null);
  assert.equal(await lpBurned({ chain, pool: null, provider: provider(true) }), null);
});

test('LP: Yes from 95% of the pool, on a line each, and no line where nothing was read', () => {
  assert.deepEqual(lpLines({ lp: null }), []);
  assert.deepEqual(lpLines({ lp: { burned: 0, locked: null } }), ['{e:burn} LP burned: **No**'], 'lockers were not read');
  assert.deepEqual(lpLines({ lp: { burned: 90, locked: 10 } }), ['{e:burn} LP burned: **Yes**', '{e:lock} LP locked: **No**']);
  assert.deepEqual(lpLines({ lp: { burned: 0, locked: 100 } }), ['{e:burn} LP burned: **No**', '{e:lock} LP locked: **Yes**']);
  assert.deepEqual(lpLines({ elpida: true }), ['{e:lock} LP locked: **Yes**']);
});

test('DexScreener: the deepest pool is the main one and trades add up over pools', async () => {
  const pair = (pairAddress, usd, txns) => ({ chainId: 'ethereum', pairAddress, baseToken: { address: TOKEN, symbol: 'P', name: 'P' }, priceUsd: '1', liquidity: { usd }, txns });
  const deep = '0x' + 'a'.repeat(40), pairs = [pair('0x' + 'b'.repeat(64), 5, { m5: { buys: 1, sells: 2 }, h1: { buys: 3, sells: 4 } }), pair(deep, 50, { m5: { buys: 10, sells: 20 } })];
  for (const list of [pairs, [...pairs].reverse()]) {
    const [row] = await dexLookup(TOKEN, { fetchImpl: async () => ({ ok: true, json: async () => ({ pairs: list }) }) });
    assert.equal(row.pool, deep); assert.equal(row.liquidityUsd, 50, 'the main pool\'s, not a sum'); assert.deepEqual(row.trades, { m5: { buys: 11, sells: 22 }, h1: { buys: 3, sells: 4 } });
  }
});

test('DexScreener: a stock pool beside the main one counts as the pair when it is deep enough', async () => {
  const MINT = Keypair.generate().publicKey.toBase58(), key = () => Keypair.generate().publicKey.toBase58();
  const pair = (quote, usd) => ({ chainId: 'solana', pairAddress: key(), baseToken: { address: MINT, symbol: 'S' }, quoteToken: { address: key(), symbol: quote }, liquidity: { usd } });
  const row = async list => (await dexLookup(MINT, { fetchImpl: async () => ({ ok: true, json: async () => ({ pairs: list }) }) }))[0];
  const stonk = await row([pair('SOL', 948_000), pair('SPYx', 95_000), pair('TSLAx', 60_000)]);
  assert.equal(stonk.quoteSymbol, 'SOL'); assert.equal(stonk.stockPair, 'SPYx'); assert.equal(stonk.liquidityUsd, 948_000);
  assert.equal((await row([pair('SOL', 948_000), pair('SPYx', 900)])).stockPair, undefined, 'a sliver of a pool');
});
