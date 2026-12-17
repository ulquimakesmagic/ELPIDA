// Elpida's LP fees on graduated LaunchLab pools (Malik, 17 December 2026: "Squads proposals"). At graduation LaunchLab
// locks 10% of the pool's LP for the platform and mints a Fee Key NFT to the platform's NFT wallet, Elpida's Squads
// vault. That NFT can collect its locked LP's share of the pool's trading fees, but only the vault can sign, so this
// module plans the collection for a Squads proposal instead of sending it:
//   - finds the Fee Key NFTs the vault holds and keeps those of Elpida's graduated pools (the CPMM pool uses Elpida's
//     CPMM config and one mint is a LaunchLab token of Elpida's platform);
//   - builds `collect_cp_fees` for each, paying the quote side (SOL or USDC) to the keeper's token account, which
//     credits it per token and splits it 50% traders' airdrop / 30% the token's creators / 20% treasury like trading
//     fees, and the token side to the vault (treasury);
//   - packs them into transactions with the vault as fee payer, encoded in base58 for Squads' Transaction Builder
//     ("Import base58 encoded tx"); Squads simulates each one before anyone approves it.
import { createCpmm, decodeCpmmPool } from './cpmm.mjs';
import { createRaydiumLock, decodeLockedCp } from './raydium-lock.mjs';

const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(bytes) {
  let n = 0n; for (const x of bytes) n = n * 256n + BigInt(x);
  let out = ''; while (n > 0n) { out = ALPHABET[Number(n % 58n)] + out; n /= 58n; }
  for (const x of bytes) { if (x !== 0) break; out = `1${out}`; }
  return out;
}
const PACKET = 1232;

/**
 * The vault's Fee Keys for Elpida's graduated pools: `[{ feeNftMint, feeNftAccount, locked, lockedState, poolId, pool,
 * token, quote }]`. `ll` is the LaunchLab client, `record` the platform record, `quoteMints` the platform's quote mints.
 */
export async function findFeeKeys({ web3, connection, ll, record, vault, quoteMints, cluster = 'mainnet' }) {
  const { PublicKey } = web3, owner = new PublicKey(vault);
  const lock = createRaydiumLock(web3, { cluster }), cpmm = createCpmm(web3, { cluster });
  const nfts = [];
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    const { value } = await connection.getParsedTokenAccountsByOwner(owner, { programId: new PublicKey(programId) });
    for (const { pubkey, account } of value) {
      const info = account.data?.parsed?.info;
      if (info?.tokenAmount?.amount === '1' && info.tokenAmount.decimals === 0) nfts.push({ feeNftMint: new PublicKey(info.mint), feeNftAccount: pubkey });
    }
  }
  const lockedIds = nfts.map(n => lock.lockedLiquidity(n.feeNftMint));
  const lockedInfos = await many(connection, lockedIds);
  const keys = [];
  nfts.forEach((n, i) => {
    const state = lockedInfos[i]?.owner.equals(lock.programId) ? decodeLockedCp(lockedInfos[i].data, b => new PublicKey(b)) : null;
    if (state && state.feeNftMint.equals(n.feeNftMint)) keys.push({ ...n, locked: lockedIds[i], lockedState: state, poolId: state.poolId });
  });
  const poolInfos = await many(connection, keys.map(k => k.poolId));
  const quotes = new Set(quoteMints.map(String)), cpConfig = new PublicKey(record.cpConfigId), platformId = new PublicKey(record.platformId);
  const candidates = [];
  keys.forEach((k, i) => {
    const pool = poolInfos[i]?.owner.equals(cpmm.programId) ? decodeCpmmPool(poolInfos[i].data, b => new PublicKey(b)) : null;
    if (!pool || !pool.ammConfig.equals(cpConfig)) return;
    const quote0 = quotes.has(pool.mint0.toBase58()), quote1 = quotes.has(pool.mint1.toBase58());
    if (quote0 === quote1) return;
    candidates.push({ ...k, pool, quote: quote0 ? pool.mint0 : pool.mint1, token: quote0 ? pool.mint1 : pool.mint0, quoteIs0: quote0 });
  });
  // One of the mints must be a LaunchLab token of Elpida's platform (its curve pool says so).
  const curves = await many(connection, candidates.map(c => ll.pool(c.token, c.quote)));
  return candidates.filter((c, i) => curves[i]?.owner.equals(ll.programId) && ll.decodePool(curves[i].data).platformId.equals(platformId));
}

async function many(connection, keys) {
  const out = [];
  for (let i = 0; i < keys.length; i += 100) out.push(...await connection.getMultipleAccountsInfo(keys.slice(i, i + 100)));
  return out;
}

/**
 * The collection, as transactions for Squads: each `{ base58, pools: [token mints] }`. The keeper's quote token account
 * and the vault's token account are created if missing (paid by the vault). Transactions are filled up to Solana's
 * 1,232-byte packet.
 */
export function collectTransactions({ web3, ll, feeKeys, vault, keeper, blockhash, cluster = 'mainnet' }) {
  const { PublicKey, Transaction } = web3, payer = new PublicKey(vault), lock = createRaydiumLock(web3, { cluster }), cpmm = createCpmm(web3, { cluster });
  const groups = [];
  let tx = null, pools = [];
  const fresh = () => new Transaction({ feePayer: payer, blockhash, lastValidBlockHeight: 0 });
  const size = t => { try { return t.serialize({ requireAllSignatures: false, verifySignatures: false }).length; } catch { return Infinity; } };
  for (const k of feeKeys) {
    const quoteProgram = (k.quoteIs0 ? k.pool.program0 : k.pool.program1).toBase58(), tokenProgram = (k.quoteIs0 ? k.pool.program1 : k.pool.program0).toBase58();
    const keeperQuote = ll.ata(keeper, k.quote, quoteProgram), vaultToken = ll.ata(payer, k.token, tokenProgram);
    const ixs = [ll.createAtaIdempotent(payer, keeper, k.quote, quoteProgram), ll.createAtaIdempotent(payer, payer, k.token, tokenProgram),
      lock.collectCpFees({ cpmm, poolId: k.poolId, pool: k.pool, locked: k.locked, feeNftOwner: payer, feeNftAccount: k.feeNftAccount,
        recipient0: k.quoteIs0 ? keeperQuote : vaultToken, recipient1: k.quoteIs0 ? vaultToken : keeperQuote })];
    const next = (tx ?? fresh()).add(...ixs);
    if (tx && size(next) > PACKET) {
      tx.instructions.splice(tx.instructions.length - ixs.length, ixs.length);
      groups.push({ tx, pools }); tx = fresh().add(...ixs); pools = [k.token.toBase58()];
    } else { tx = next; pools.push(k.token.toBase58()); }
  }
  if (tx) groups.push({ tx, pools });
  return groups.map(({ tx: t, pools: p }) => ({ base58: base58(t.serialize({ requireAllSignatures: false, verifySignatures: false })), pools: p }));
}

/**
 * LP fees the keeper received, from one transaction (jsonParsed): every token transfer into the keeper's quote account
 * whose source is a vault of one of Elpida's graduated pools, by that pool's token. `vaults` maps a pool vault address
 * to { mint (the token), asset (quote symbol) }.
 */
export function lpFeesIn(tx, { keeperAccounts, vaults }) {
  const out = [];
  const into = new Set(keeperAccounts.map(String));
  for (const group of tx?.meta?.innerInstructions ?? []) for (const ix of group.instructions ?? []) {
    const p = ix.parsed, info = p?.info;
    if (!info || !['transfer', 'transferChecked'].includes(p.type) || !into.has(String(info.destination))) continue;
    const from = vaults.get(String(info.source));
    if (!from) continue;
    out.push({ mint: from.mint, asset: from.asset, amount: BigInt(info.amount ?? info.tokenAmount?.amount ?? 0) });
  }
  return out;
}
