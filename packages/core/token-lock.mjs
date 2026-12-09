// Creator token locks (contracts/evm/v2/ElpidaTokenLock.sol, 9 December 2026): one lock contract per chain, recorded in
// deployments/<planKey>-token-lock.json by scripts/token-lock-deploy.mjs. Pure: no I/O.
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/**
 * The `tokenLock` entry for a mainnet (`{ address, block }`) from its record, or null while there is no usable record:
 * none yet, another chain, no address or block, or a read-back that did not pass.
 */
export function tokenLockOf(template, record) {
  if (!record || Number(record.chainId) !== Number(template?.chainId)) return null;
  const address = record.contracts?.tokenLock, block = record.block;
  if (!ADDRESS.test(String(address ?? '')) || !Number.isInteger(block) || block <= 0 || record.readBack !== 'ok') return null;
  return { address, block };
}
