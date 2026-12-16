// Reading confirmed transactions of any version (16 December 2026). Solana mainnet now carries version 1 transactions:
// most trading bots send them, and an RPC refuses to return one to a client that asks for version 0 at most (JSON-RPC
// error -32015). @solana/web3.js 1.x also rejects version 1 in its response check, so the request goes to the RPC
// directly and the raw JSON comes back: the same message layout (accountKeys, header, instructions with base58 data,
// innerInstructions, loadedAddresses) as legacy and v0, plus a `transactionConfig` the indexers don't need.

/** Highest transaction version the indexers read. */
export const MAX_TRANSACTION_VERSION = 1;

/**
 * A confirmed transaction as the RPC returns it (encoding "json"), or null when the RPC doesn't have it yet.
 * Connections without the raw request method (test doubles) use their getTransaction.
 */
export async function getTransactionAnyVersion(connection, signature, { commitment = 'confirmed' } = {}) {
  const options = { commitment, encoding: 'json', maxSupportedTransactionVersion: MAX_TRANSACTION_VERSION };
  if (typeof connection?._rpcRequest !== 'function') return connection.getTransaction(signature, options);
  const res = await connection._rpcRequest('getTransaction', [signature, options]);
  if (res?.error) throw Object.assign(new Error(`failed to get transaction: ${res.error.message ?? 'RPC error'}`), { code: res.error.code });
  return res?.result ?? null;
}
