// Elysium treasury Safe: balances and two-owner withdrawals from the operator panel (Malik, 30 Nov 2026).
// Safe{Wallet} does not list Elysium, so the panel builds one plain Safe transaction (operation CALL, no refunds),
// collects both selected owners' EIP-712 signatures, simulates execTransaction and hands the calldata to one owner's
// wallet to send. The Safe contract itself enforces the 2-of-3 threshold and the nonce; this module only prepares.
// Signatures live in memory: a restart drops an unexecuted proposal and the owners propose again.
import { Contract, Interface, Signature, TypedDataEncoder, ZeroAddress, concat, getAddress, isAddress, recoverAddress } from 'ethers';

const chainId = 99901;
export const treasurySafe = '0x99654F654450F0e070Bf62ee2566005b69d54428';
// Bridged USDC on Elysium (deployments/elysium-mainnet-v23.json, the factory's fee token).
export const elysiumUsdc = '0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65';
// The two owners who sign from the panel (Zerion, separate devices). The third owner is never used here.
const SIGNERS = ['0x1e994ec9ae8fa989598fff02a601845118b016c5', '0x97f1b036d26dddfd60906bf54e70e39f6be6c16b'];
const safeAbi = [
  'function getOwners() view returns (address[])', 'function getThreshold() view returns (uint256)', 'function nonce() view returns (uint256)',
  'function getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256) view returns (bytes32)',
  'function execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes) payable returns (bool)',
];
const erc20 = new Interface(['function transfer(address,uint256) returns (bool)', 'function balanceOf(address) view returns (uint256)', 'function decimals() view returns (uint8)']);
const types = { SafeTx: [
  { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' },
  { name: 'operation', type: 'uint8' }, { name: 'safeTxGas', type: 'uint256' }, { name: 'baseGas', type: 'uint256' },
  { name: 'gasPrice', type: 'uint256' }, { name: 'gasToken', type: 'address' },
  { name: 'refundReceiver', type: 'address' }, { name: 'nonce', type: 'uint256' },
] };
const domain = { chainId, verifyingContract: treasurySafe };
const ASSETS = ['HYPE', 'USDC'];

function failure(status, message) { return Object.assign(new Error(message), { status }); }

/** The SafeTx for sending `amount` (base units) of `asset` to `recipient`. Plain CALL, no refund, at `nonce`. */
export function withdrawalTx({ asset, recipient, amount, nonce }) {
  const to = asset === 'HYPE' ? recipient : elysiumUsdc;
  const value = asset === 'HYPE' ? amount : 0n;
  const data = asset === 'HYPE' ? '0x' : erc20.encodeFunctionData('transfer', [recipient, amount]);
  const message = { to, value: value.toString(), data, operation: '0', safeTxGas: '0', baseGas: '0', gasPrice: '0', gasToken: ZeroAddress, refundReceiver: ZeroAddress, nonce: nonce.toString() };
  return { message, hash: TypedDataEncoder.hash(domain, types, message), typedData: TypedDataEncoder.getPayload(domain, types, message),
    args: [to, value, data, 0, 0, 0, 0, ZeroAddress, ZeroAddress] };
}

/** Parses "1.5" style amounts into base units; null unless a positive number with at most `decimals` places. */
export function parseAmount(text, decimals) {
  const s = String(text ?? '').trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [whole, frac = ''] = s.split('.');
  if (frac.length > decimals) return null;
  const units = BigInt(whole) * 10n ** BigInt(decimals) + BigInt((frac + '0'.repeat(decimals)).slice(0, decimals) || '0');
  return units > 0n ? units : null;
}

export function createAdminSafeTreasury({ provider, adminAddresses, owners: signers = SIGNERS }) {
  const safe = new Contract(treasurySafe, safeAbi, provider);
  const usdc = new Contract(elysiumUsdc, erc20, provider);
  const allows = address => signers.includes(address) && adminAddresses.includes(address);
  let proposal = null; // { asset, recipient, amount, decimals, nonce, hash, typedData, args, proposedBy, signatures: Map }
  let usdcDecimals = null;

  function requireSigner(address) { if (!allows(address)) throw failure(403, 'This wallet cannot use the Elysium treasury Safe.'); }

  async function read() {
    try {
      const [network, owners, threshold, nonce, hype, usdcBalance, decimals] = await Promise.all([
        provider.getNetwork(), safe.getOwners(), safe.getThreshold(), safe.nonce(),
        provider.getBalance(treasurySafe), usdc.balanceOf(treasurySafe), usdcDecimals ?? usdc.decimals(),
      ]);
      if (network.chainId !== BigInt(chainId) || owners.length !== 3 || threshold !== 2n ||
          !signers.every(address => owners.some(owner => owner.toLowerCase() === address))) {
        throw failure(409, 'The Elysium Safe owners or threshold changed. Verify the Safe on Elysium before using this page.');
      }
      usdcDecimals = Number(decimals);
      // An executed (or replaced) Safe transaction moves the nonce: the proposal is finished.
      if (proposal && nonce !== proposal.nonce) proposal = null;
      return { nonce, balances: { HYPE: { raw: hype, decimals: 18 }, USDC: { raw: usdcBalance, decimals: usdcDecimals } } };
    } catch (error) {
      if (error.status) throw error;
      throw failure(503, 'Elysium is temporarily unreachable. Refresh to try again.');
    }
  }

  const view = (address, state) => ({
    safe: treasurySafe, network: 'elysium-mainnet', threshold: 2, nonce: state.nonce.toString(),
    balances: Object.fromEntries(ASSETS.map(a => [a, { raw: state.balances[a].raw.toString(), decimals: state.balances[a].decimals }])),
    owners: signers.map(owner => ({ address: owner, signed: !!proposal?.signatures.has(owner) })),
    proposal: proposal && {
      asset: proposal.asset, recipient: proposal.recipient, amount: proposal.amount.toString(), decimals: proposal.decimals,
      nonce: proposal.nonce.toString(), hash: proposal.hash, proposedBy: proposal.proposedBy,
      signatures: proposal.signatures.size,
      typedData: proposal.signatures.has(address) ? undefined : proposal.typedData,
    },
  });

  return {
    allows,
    async status(address) { requireSigner(address); return view(address, await read()); },

    async propose(address, { asset, recipient, amount } = {}) {
      requireSigner(address);
      if (!ASSETS.includes(asset)) throw failure(400, 'Choose HYPE or USDC.');
      if (typeof recipient !== 'string' || !isAddress(recipient)) throw failure(400, 'Enter a valid recipient address.');
      const to = getAddress(recipient);
      if (to === ZeroAddress || to.toLowerCase() === treasurySafe.toLowerCase() || to.toLowerCase() === elysiumUsdc.toLowerCase()) throw failure(400, 'Choose a recipient other than the Safe or the token contract.');
      const state = await read();
      if (proposal?.signatures.size) throw failure(409, 'A signed withdrawal is waiting. Execute it or cancel it first.');
      const decimals = state.balances[asset].decimals;
      const units = parseAmount(amount, decimals);
      if (!units) throw failure(400, `Enter a positive ${asset} amount with at most ${decimals} decimal places.`);
      if (units > state.balances[asset].raw) throw failure(400, `The Safe holds less ${asset} than that.`);
      const tx = withdrawalTx({ asset, recipient: to, amount: units, nonce: state.nonce });
      try {
        if (await safe.getTransactionHash(...tx.args, state.nonce) !== tx.hash) throw new Error();
      } catch { throw failure(409, 'The Safe returned a different transaction hash. Nothing was proposed.'); }
      proposal = { asset, recipient: to, amount: units, decimals, nonce: state.nonce, hash: tx.hash, typedData: tx.typedData, args: tx.args, proposedBy: address, signatures: new Map() };
      return view(address, state);
    },

    async cancel(address) {
      requireSigner(address);
      proposal = null;
      return { cancelled: true };
    },

    async sign(address, submitted) {
      requireSigner(address);
      if (!proposal) throw failure(409, 'There is no withdrawal to sign. Refresh the page.');
      let signature;
      try {
        if (typeof submitted !== 'string' || !/^0x[a-fA-F0-9]{130}$/.test(submitted)) throw new Error();
        signature = Signature.from(submitted).serialized;
        if (recoverAddress(proposal.hash, signature).toLowerCase() !== address) throw new Error();
      } catch { throw failure(400, 'The signature must come from this owner for the exact withdrawal shown.'); }
      await read();
      if (!proposal) throw failure(409, 'The Safe nonce moved, so this withdrawal is no longer valid. Propose it again.');
      proposal.signatures.set(address, signature);
      return { signed: true };
    },

    async prepare(address) {
      requireSigner(address);
      await read();
      if (!proposal) throw failure(409, 'There is no withdrawal to execute. Refresh the page.');
      if (!signers.every(owner => proposal.signatures.has(owner))) throw failure(409, 'Both Safe owners must sign first.');
      // Safe expects signatures in ascending owner-address order.
      const call = [...proposal.args, concat(signers.slice().sort().map(owner => proposal.signatures.get(owner)))];
      try {
        if (!await safe.execTransaction.staticCall(...call, { from: address })) throw new Error();
      } catch { throw failure(409, 'The withdrawal would fail on Elysium. Refresh the balances and try again.'); }
      return { from: address, to: treasurySafe, value: '0x0', data: safe.interface.encodeFunctionData('execTransaction', call) };
    },
  };
}
