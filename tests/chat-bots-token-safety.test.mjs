// Honeypot and burned/locked liquidity on the info card: measured or "not available", never a guess (28 Dec 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, PublicKey } from '@solana/web3.js';
import { Interface } from 'ethers';
import { simulateSale, lpBurned, honeypotLine, lpLine } from '../apps/bots/core/token-safety.mjs';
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

test('honeypot line: yes, likely, no and not checked read differently', () => {
  assert.match(honeypotLine({ chain, sale: { honeypot: true, reason: 'NO SELL' } }), /\*\*Yes, a test sale failed\*\* \(NO SELL\)/);
  assert.match(honeypotLine({ chain, sale: { honeypot: false, sellTax: 60 } }), /Likely/);
  assert.match(honeypotLine({ chain, sale: { honeypot: false, sellTax: 3 } }), /\*\*No\*\*, a test sale went through · sell tax 3\.00%/);
  assert.equal(honeypotLine({ chain, sale: null, sellTax: 0 }), '{e:shield} Honeypot: not checked · sell tax 0.00%');
  assert.equal(honeypotLine({ chain: 'solana', sale: null }), '{e:shield} Honeypot: not checked on this network');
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

test('LP line: a low burn says lockers were not checked, and nothing measured says so', () => {
  assert.equal(lpLine({ lp: null }), '{e:lock} LP burned or locked: not available');
  assert.match(lpLine({ lp: { burned: 0, locked: null } }), /LP burned: \*\*0\.00%\*\* · lockers not checked \(main pool\)/);
  assert.match(lpLine({ lp: { burned: 90, locked: 10 } }), /LP burned: \*\*90\.0%\*\* · locked: \*\*10\.0%\*\*/);
  assert.match(lpLine({ elpida: true }), /100%/);
});

test('DexScreener: the deepest pool is the main one and trades add up over pools', async () => {
  const pair = (pairAddress, usd, txns) => ({ chainId: 'ethereum', pairAddress, baseToken: { address: TOKEN, symbol: 'P', name: 'P' }, priceUsd: '1', liquidity: { usd }, txns });
  const deep = '0x' + 'a'.repeat(40), pairs = [pair('0x' + 'b'.repeat(64), 5, { m5: { buys: 1, sells: 2 }, h1: { buys: 3, sells: 4 } }), pair(deep, 50, { m5: { buys: 10, sells: 20 } })];
  for (const list of [pairs, [...pairs].reverse()]) {
    const [row] = await dexLookup(TOKEN, { fetchImpl: async () => ({ ok: true, json: async () => ({ pairs: list }) }) });
    assert.equal(row.pool, deep); assert.deepEqual(row.trades, { m5: { buys: 11, sells: 22 }, h1: { buys: 3, sells: 4 } });
  }
});
