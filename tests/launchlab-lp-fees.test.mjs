// Elpida's LP fees on graduated LaunchLab pools, collected through Squads proposals (17 December 2026): the Raydium
// lock client (layouts from raydium-io/raydium-cpi locking-cpi), finding the vault's Fee Keys for Elpida's pools,
// packing the collection into base58 transactions for Squads' Transaction Builder, and reading what arrived.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as web3 from '@solana/web3.js';
import { createRaydiumLock, decodeLockedCp, LOCKED_CP_LEN, LOCK_PROGRAM_ID, ALL_FEES } from '../packages/solana/raydium-lock.mjs';
import { findFeeKeys, collectTransactions, lpFeesIn, base58 } from '../packages/solana/launchlab-lp-fees.mjs';
import { createCpmm, POOL_LEN } from '../packages/solana/cpmm.mjs';
import { createLaunchLab, WSOL_MINT, LAUNCHLAB_PROGRAM } from '../packages/solana/launchlab.mjs';

const k = () => web3.Keypair.generate().publicKey;
const TOKEN = new web3.PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
function lockedBytes({ poolId, feeNftMint, lpMint }) {
  const b = Buffer.alloc(LOCKED_CP_LEN);
  Buffer.from([25, 10, 238, 197, 207, 234, 73, 22]).copy(b);
  b.writeBigUInt64LE(1000n, 8); poolId.toBuffer().copy(b, 64); feeNftMint.toBuffer().copy(b, 96); k().toBuffer().copy(b, 128); lpMint.toBuffer().copy(b, 160);
  return b;
}
function cpPoolBytes({ ammConfig, mint0, mint1, vault0, vault1, lpMint, observation }) {
  const b = Buffer.alloc(POOL_LEN);
  Buffer.from([247, 237, 227, 245, 215, 195, 222, 70]).copy(b);
  [[ammConfig, 8], [vault0, 72], [vault1, 104], [lpMint, 136], [mint0, 168], [mint1, 200], [TOKEN, 232], [TOKEN, 264], [observation, 296]].forEach(([key, o]) => key.toBuffer().copy(b, o));
  return b;
}

test('the lock client: its PDAs, the LockedCpLiquidityState layout and collect_cp_fees with 18 accounts', () => {
  const lock = createRaydiumLock(web3, { cluster: 'mainnet' }), cpmm = createCpmm(web3, { cluster: 'mainnet' });
  assert.equal(lock.programId.toBase58(), LOCK_PROGRAM_ID.mainnet);
  const poolId = k(), feeNftMint = k(), lpMint = k();
  const state = decodeLockedCp(lockedBytes({ poolId, feeNftMint, lpMint }), b => new web3.PublicKey(b));
  assert.ok(state.poolId.equals(poolId) && state.feeNftMint.equals(feeNftMint) && state.lpMint.equals(lpMint)); assert.equal(state.lockedLp, 1000n);
  assert.equal(decodeLockedCp(Buffer.alloc(LOCKED_CP_LEN)), null);
  const pool = { lpMint, vault0: k(), vault1: k(), mint0: k(), mint1: k() }, owner = k();
  const ix = lock.collectCpFees({ cpmm, poolId, pool, locked: lock.lockedLiquidity(feeNftMint), feeNftOwner: owner, feeNftAccount: k(), recipient0: k(), recipient1: k() });
  assert.equal(ix.keys.length, 18);
  assert.deepEqual([...ix.data.subarray(0, 8)], [8, 30, 51, 199, 209, 184, 247, 133]);
  assert.equal(ix.data.readBigUInt64LE(8), ALL_FEES);
  assert.ok(ix.keys[0].pubkey.equals(lock.authority) && ix.keys[1].pubkey.equals(owner) && ix.keys[1].isSigner);
  assert.ok(ix.keys[4].pubkey.equals(cpmm.programId) && ix.keys[5].pubkey.equals(cpmm.authority) && ix.keys[6].pubkey.equals(poolId));
  assert.ok(ix.keys[14].pubkey.equals(lock.ata(lock.authority, lpMint)), 'the locked LP vault');
  assert.equal(ix.keys[17].pubkey.toBase58(), 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');
});

test('finds the vault\'s Fee Keys for Elpida\'s graduated pools only, and packs their collection for Squads', async () => {
  const ll = createLaunchLab(web3, { cluster: 'mainnet' }), lock = createRaydiumLock(web3, { cluster: 'mainnet' }), cpmm = createCpmm(web3, { cluster: 'mainnet' });
  const record = { cpConfigId: k().toBase58(), platformId: k().toBase58() }, vault = k(), keeper = k(), wsol = new web3.PublicKey(WSOL_MINT);
  const accounts = new Map(), nftAccounts = [];
  const add = (key, data, owner) => accounts.set(key.toBase58(), { data, owner });
  const graduate = ({ config = record.cpConfigId, platform = record.platformId, curve = true } = {}) => {
    const token = k(), feeNftMint = k(), poolId = k(), lpMint = k();
    const [mint0, mint1] = Buffer.compare(token.toBuffer(), wsol.toBuffer()) < 0 ? [token, wsol] : [wsol, token];
    add(lock.lockedLiquidity(feeNftMint), lockedBytes({ poolId, feeNftMint, lpMint }), lock.programId);
    add(poolId, cpPoolBytes({ ammConfig: new web3.PublicKey(config), mint0, mint1, vault0: k(), vault1: k(), lpMint, observation: k() }), cpmm.programId);
    if (curve) { const c = Buffer.alloc(429); new web3.PublicKey(platform).toBuffer().copy(c, 8 + 8 + 5 + 8 * 15 + 32); add(ll.pool(token, wsol), c, ll.programId); }
    nftAccounts.push({ pubkey: k(), account: { data: { parsed: { info: { mint: feeNftMint.toBase58(), tokenAmount: { amount: '1', decimals: 0 } } } } } });
    return token;
  };
  const ours = [graduate(), graduate(), graduate(), graduate()];
  graduate({ config: k().toBase58() }); graduate({ platform: k().toBase58() }); graduate({ curve: false });
  nftAccounts.push({ pubkey: k(), account: { data: { parsed: { info: { mint: k().toBase58(), tokenAmount: { amount: '5', decimals: 6 } } } } } });
  const connection = {
    getParsedTokenAccountsByOwner: async (owner, { programId }) => ({ value: owner.equals(vault) && programId.equals(TOKEN) ? nftAccounts : [] }),
    getMultipleAccountsInfo: async keys => keys.map(x => accounts.get(x.toBase58()) ?? null),
  };
  const feeKeys = await findFeeKeys({ web3, connection, ll, record, vault, quoteMints: [WSOL_MINT] });
  assert.deepEqual(feeKeys.map(f => f.token.toBase58()).sort(), ours.map(t => t.toBase58()).sort(), 'another config, another platform, or no curve: not ours');
  const txs = collectTransactions({ web3, ll, feeKeys, vault, keeper, blockhash: k().toBase58() });
  assert.ok(txs.length >= 2, 'more than fits in one packet');
  assert.deepEqual(txs.flatMap(t => t.pools).sort(), ours.map(t => t.toBase58()).sort());
  for (const t of txs) {
    const raw = Buffer.from(decode58(t.base58));
    assert.ok(raw.length <= 1232);
    const tx = web3.Transaction.from(raw);
    assert.ok(tx.feePayer.equals(vault), 'the vault pays and signs');
    const collect = tx.instructions.filter(ix => ix.programId.equals(lock.programId));
    assert.equal(collect.length, t.pools.length);
    for (const ix of collect) {
      const quoteIs0 = ix.keys[12].pubkey.equals(wsol), keeperQuote = ll.ata(keeper, WSOL_MINT, TOKEN.toBase58());
      assert.ok(ix.keys[quoteIs0 ? 8 : 9].pubkey.equals(keeperQuote), 'SOL side to the keeper');
      assert.ok(ix.keys[quoteIs0 ? 9 : 8].pubkey.equals(ll.ata(vault, ix.keys[quoteIs0 ? 13 : 12].pubkey, TOKEN.toBase58())), 'token side to the vault');
    }
  }
  assert.equal(base58(Uint8Array.of(0, 0, 1)), '112');
});

test('reads LP fees from a transaction: transfers from a graduated pool\'s quote vault into the keeper\'s account', () => {
  const vaults = new Map([['V1', { mint: 'TOKEN1', asset: 'SOL' }]]);
  const tx = { meta: { innerInstructions: [{ instructions: [
    { parsed: { type: 'transferChecked', info: { source: 'V1', destination: 'KEEP', tokenAmount: { amount: '42' } } } },
    { parsed: { type: 'transfer', info: { source: 'V1', destination: 'ELSE', amount: '1' } } },
    { parsed: { type: 'transfer', info: { source: 'V9', destination: 'KEEP', amount: '1' } } },
    { parsed: { type: 'closeAccount', info: { account: 'KEEP' } } }, { program: 'spl-memo' }] }] } };
  assert.deepEqual(lpFeesIn(tx, { keeperAccounts: ['KEEP'], vaults }), [{ mint: 'TOKEN1', asset: 'SOL', amount: 42n }]);
  assert.deepEqual(lpFeesIn(null, { keeperAccounts: ['KEEP'], vaults }), []);
});

const ALPHA = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function decode58(s) {
  let n = 0n; for (const c of s) n = n * 58n + BigInt(ALPHA.indexOf(c));
  const out = []; while (n > 0n) { out.unshift(Number(n % 256n)); n /= 256n; }
  for (const c of s) { if (c !== '1') break; out.unshift(0); }
  return Uint8Array.from(out);
}
