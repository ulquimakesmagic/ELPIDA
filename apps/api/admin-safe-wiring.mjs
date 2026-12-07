import { readFileSync } from 'node:fs';
import { serverRpcUrls, rpcExhausted } from '../../packages/core/mainnets.mjs';
import { Contract, FetchRequest, Interface, JsonRpcProvider, Network, Signature, TypedDataEncoder, ZeroAddress, concat, dataLength, keccak256, recoverAddress, solidityPacked } from 'ethers';

const readBatch = name => JSON.parse(readFileSync(new URL(`../../deployments/${name}`, import.meta.url), 'utf8'));
const chainId = 99901;
const safeAddress = '0x99654F654450F0e070Bf62ee2566005b69d54428';
const multiSendAddress = '0xA83c336B20401Af773B6219BA5027174338D1836';
const multiSendCodeHash = '0xcdbdcec38d2f1c7d961b0029ff8416b7e86e9974d6f0e9c9580c7d17fcfb6663';
export const wiringHash = '0xf8d6ee14ce6c4d28d11f81c07bda008e86837edcb61fbe95925af8a4e9823954';
const signers = ['0x1e994ec9ae8fa989598fff02a601845118b016c5', '0x97f1b036d26dddfd60906bf54e70e39f6be6c16b'];
const safeAbi = [
  'function getOwners() view returns (address[])',
  'function getThreshold() view returns (uint256)',
  'function nonce() view returns (uint256)',
  'function getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256) view returns (bytes32)',
  'function execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes) payable returns (bool)',
];
const factoryAbi = [
  'function treasury() view returns (address)', 'function hook() view returns (address)',
  'function usdFeed() view returns (address)', 'function feeUsdc() view returns (address)',
  'function maxPriceAge() view returns (uint256)', 'function approvedQuotes(address) view returns (uint256)',
  'function guardian() view returns (address)', 'function dailyLaunchCap() view returns (uint256)',
];
const writes = new Interface([
  'function setHook(address)', 'function configureUsdPricing(address,uint256,address)',
  'function approveQuote(address,uint256)', 'function setGuardian(address)', 'function setDailyLaunchCap(uint256)',
]);
const multiSend = new Interface(['function multiSend(bytes)']);
const types = { SafeTx: [
  { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' },
  { name: 'operation', type: 'uint8' }, { name: 'safeTxGas', type: 'uint256' }, { name: 'baseGas', type: 'uint256' },
  { name: 'gasPrice', type: 'uint256' }, { name: 'gasToken', type: 'address' },
  { name: 'refundReceiver', type: 'address' }, { name: 'nonce', type: 'uint256' },
] };
const domain = { chainId, verifyingContract: safeAddress };

/** One Safe transaction that runs every call of `batch` through MultiSend (DELEGATECALL), at `nonce`. */
function safeTx(batch, nonce) {
  const packed = batch.transactions.map(({ to, data }) => solidityPacked(['uint8', 'address', 'uint256', 'uint256', 'bytes'], [0, to, 0, dataLength(data), data]));
  const data = multiSend.encodeFunctionData('multiSend', [concat(packed)]);
  const message = { to: multiSendAddress, value: '0', data, operation: '1', safeTxGas: '0', baseGas: '0', gasPrice: '0', gasToken: ZeroAddress, refundReceiver: ZeroAddress, nonce: String(nonce) };
  return { hash: TypedDataEncoder.hash(domain, types, message), typedData: TypedDataEncoder.getPayload(domain, types, message), args: types.SafeTx.slice(0, -1).map(({ name }) => message[name]) };
}

/**
 * The Elysium factory wirings the panel can sign (Safe{Wallet} does not list Elysium). `v23`: the V2.3 batch, signed at
 * Safe nonce 0 and executed on 30 November 2026. `lowcap`: the $3K launchpad's batch (7 December 2026), signed at the
 * Safe's current nonce, so a withdrawal executed in between only means signing again.
 */
function v23Wiring() {
  const batch = readBatch('elysium-mainnet-v23-safe-batch.json'), factory = '0xB549943443f12006D83E6c2a0B3eD0bd7a3DE5e8';
  if (Number(batch.chainId) !== chainId || batch.meta.createdFromSafeAddress !== safeAddress || batch.transactions.length !== 5 ||
    batch.transactions.some(tx => tx.to !== factory || tx.value !== '0')) throw new Error('Unexpected Elysium wiring batch.');
  if (safeTx(batch, 0).hash !== wiringHash) throw new Error('Elysium wiring hash changed.');
  const calls = batch.transactions.map(({ data }) => writes.parseTransaction({ data }));
  const [hook] = calls[0].args, [feed, maxAge, usdc] = calls[1].args, [, virtualQuote] = calls[2].args, [guardian] = calls[3].args, [cap] = calls[4].args;
  return { id: 'v23', title: 'V2.3 launchpad ($20K start)', batch, factory, fixedNonce: 0n, expect: { hook, feed, maxAge, usdc, virtualQuote, guardian, cap },
    calls: [`Connect V2.3 hook ${hook}`, `Configure HYPE/USD feed ${feed} with a 24-hour maximum price age`,
      `Enable USDC ${usdc} with a $25,000 virtual quote and set it as the fee token`, `Set guardian ${guardian}`, `Set the daily launch cap to ${cap}`] };
}
function lowCapWiring() {
  const batch = readBatch('elysium-mainnet-lowcap-safe-batch.json'), factory = '0x942b76041a3D603c14Dae1799834B42222Bd0b8E';
  const calls = batch.transactions.map(({ data }) => writes.parseTransaction({ data }));
  if (Number(batch.chainId) !== chainId || batch.transactions.length !== 4 || batch.transactions.some(tx => tx.to !== factory || tx.value !== '0') ||
    calls.map(c => c.name).join() !== 'setHook,configureUsdPricing,approveQuote,setGuardian') throw new Error('Unexpected Elysium $3K wiring batch.');
  const [hook] = calls[0].args, [feed, maxAge, usdc] = calls[1].args, [, virtualQuote] = calls[2].args, [guardian] = calls[3].args;
  return { id: 'lowcap', title: '$3K launchpad', batch, factory, fixedNonce: null, expect: { hook, feed, maxAge, usdc, virtualQuote, guardian, cap: 0n },
    calls: [`Connect the $3K hook ${hook}`, `Configure HYPE/USD feed ${feed} with a 24-hour maximum price age`,
      `Enable USDC ${usdc} at the $3K start (virtual quote ${virtualQuote}) and set it as the fee token`, `Set guardian ${guardian}`] };
}
const WIRINGS = Object.freeze([v23Wiring(), lowCapWiring()]);
export const WIRING_IDS = Object.freeze(WIRINGS.map(w => w.id));
const v23Tx = safeTx(WIRINGS[0].batch, 0);

function failure(status, message) { return Object.assign(new Error(message), { status }); }

// Public Elysium RPCs tried after the configured ones (Malik's panel showed "temporarily unreachable" on 30 Nov when
// the first URL, an Alchemy key, hit its monthly cap).
export const ELYSIUM_PUBLIC_RPCS = Object.freeze(['https://elysium-rpc.publicnode.com', 'https://rpc.elysium.kinetiq.xyz']);

/** Tries each URL in turn: a timeout, refused connection, HTTP error or rate limit moves on to the next one. */
export class FailoverRpcProvider extends JsonRpcProvider {
  constructor(urls, { timeout = 10_000 } = {}) {
    super(urls[0], Network.from(chainId), { staticNetwork: true, batchMaxCount: 1 });
    this.urls = urls; this.at = 0; this.timeout = timeout;
  }
  _getConnection() {
    const request = new FetchRequest(this.urls[this.at]);
    request.timeout = this.timeout;
    request.setThrottleParams({ maxAttempts: 1 });
    return request;
  }
  async _send(payload) {
    let last;
    for (let tried = 0; tried < this.urls.length; tried++) {
      try {
        const result = await super._send(payload);
        const used = tried < this.urls.length - 1 && Array.isArray(result) && result.some(r => r?.error && rpcExhausted(r.error));
        if (!used) return result;
      } catch (error) { last = error; }
      this.at = (this.at + 1) % this.urls.length;
    }
    throw last ?? new Error('Every Elysium RPC refused the request.');
  }
}

/** The configured Elysium RPCs (with any extra Alchemy keys), then the public ones. HTTPS only. */
export function elysiumRpcUrls(env = {}) {
  const configured = serverRpcUrls({ chainId, rpcUrl: ELYSIUM_PUBLIC_RPCS[0] }, env).filter(url => url.startsWith('https://'));
  return [...new Set([...configured, ...ELYSIUM_PUBLIC_RPCS])];
}

export function elysiumWiringProvider(env = {}, options) {
  return new FailoverRpcProvider(elysiumRpcUrls(env), options);
}

/** `multiSendCode`: the pinned code hash of Safe's MultiSend; only tests pass another, for their fake chain. */
export function createAdminSafeWiring({ provider, adminAddresses, multiSendCode = multiSendCodeHash }) {
  const safe = new Contract(safeAddress, safeAbi, provider);
  // Collected signatures per wiring, for one Safe transaction hash (a new nonce means a new hash and fresh signatures).
  const signatures = new Map(WIRINGS.map(w => [w.id, { hash: null, by: new Map() }]));
  const allows = address => signers.includes(address) && adminAddresses.includes(address);
  const wiringOf = id => { const w = WIRINGS.find(x => x.id === (id ?? 'v23')); if (!w) throw failure(400, 'Unknown Elysium wiring.'); return w; };

  /** { state: 'pending' | 'executed', tx } for wiring `w`, or a 409/503 error. */
  async function readState(w) {
    try {
      const factory = new Contract(w.factory, factoryAbi, provider);
      const [network, owners, threshold, nonce, treasury, actualHook, code] = await Promise.all([
        provider.getNetwork(), safe.getOwners(), safe.getThreshold(), safe.nonce(), factory.treasury(), factory.hook(), provider.getCode(multiSendAddress),
      ]);
      if (network.chainId !== BigInt(chainId) || owners.length !== 3 || threshold !== 2n ||
          !signers.every(address => allows(address) && owners.some(owner => owner.toLowerCase() === address)) ||
          treasury !== safeAddress || keccak256(code) !== multiSendCode) {
        throw failure(409, 'The Elysium Safe or signer configuration changed.');
      }
      const e = w.expect;
      if (actualHook === e.hook) {
        const [actualFeed, feeToken, age, quote, actualGuardian, actualCap] = await Promise.all([
          factory.usdFeed(), factory.feeUsdc(), factory.maxPriceAge(), factory.approvedQuotes(e.usdc), factory.guardian(), factory.dailyLaunchCap(),
        ]);
        if (actualFeed === e.feed && feeToken === e.usdc && age === e.maxAge && quote === e.virtualQuote && actualGuardian === e.guardian && actualCap === e.cap) {
          signatures.get(w.id).by.clear();
          return { state: 'executed', tx: null };
        }
      }
      if (actualHook === ZeroAddress && (w.fixedNonce === null || nonce === w.fixedNonce)) {
        const tx = w.fixedNonce === null ? safeTx(w.batch, nonce) : v23Tx;
        if (await safe.getTransactionHash(...tx.args, nonce) === tx.hash) {
          const held = signatures.get(w.id);
          if (held.hash !== tx.hash) { held.hash = tx.hash; held.by.clear(); }
          return { state: 'pending', tx };
        }
      }
      throw failure(409, 'The Safe nonce or factory wiring changed. Ask an operator to verify it on Elysium.');
    } catch (error) {
      if (error.status === 409) throw error;
      throw failure(503, 'Elysium verification is temporarily unavailable. Refresh to try again.');
    }
  }

  function requireSigner(address) {
    if (!allows(address)) throw failure(403, 'This wallet cannot access Elysium Safe wiring.');
  }

  async function requirePending(address, w) {
    requireSigner(address);
    const read = await readState(w);
    if (read.state !== 'pending') throw failure(409, 'The Elysium Safe batch is already executed. Refresh to see its status.');
    return read.tx;
  }

  const recovered = (hash, submitted, address) => {
    try {
      if (typeof submitted !== 'string' || !/^0x[a-fA-F0-9]{130}$/.test(submitted)) throw new Error();
      const signature = Signature.from(submitted).serialized;
      if (recoverAddress(hash, signature).toLowerCase() !== address) throw new Error();
      return signature;
    } catch {
      throw failure(400, 'The signature must match this owner and the exact Elysium Safe batch.');
    }
  };

  return {
    allows,
    wirings: () => WIRINGS.map(w => ({ id: w.id, title: w.title })),
    async status(address, id) {
      requireSigner(address);
      const w = wiringOf(id), { state, tx } = await readState(w), held = signatures.get(w.id);
      return { id: w.id, title: w.title, state, safe: safeAddress, factory: w.factory, hash: tx?.hash ?? (w.id === 'v23' ? wiringHash : null), calls: w.calls,
        threshold: 2, owners: signers.map(owner => ({ address: owner, signed: state === 'pending' && held.by.has(owner) })),
        typedData: state === 'pending' && !held.by.has(address) ? tx.typedData : undefined };
    },
    async sign(address, submitted, id) {
      requireSigner(address);
      const w = wiringOf(id);
      // The V2.3 hash is fixed, so a wrong signature is refused before any RPC request.
      if (w.id === 'v23') recovered(wiringHash, submitted, address);
      else if (typeof submitted !== 'string' || !/^0x[a-fA-F0-9]{130}$/.test(submitted)) throw failure(400, 'The signature must match this owner and the exact Elysium Safe batch.');
      const tx = await requirePending(address, w);
      signatures.get(w.id).by.set(address, recovered(tx.hash, submitted, address));
      return { signed: true };
    },
    async prepare(address, id) {
      const w = wiringOf(id), tx = await requirePending(address, w), held = signatures.get(w.id);
      if (held.hash !== tx.hash || !signers.every(owner => held.by.has(owner))) throw failure(409, 'Both selected Safe owners must sign first.');
      // Safe expects signatures in ascending owner-address order.
      const call = [...tx.args, concat(signers.slice().sort().map(owner => held.by.get(owner)))];
      try {
        if (!await safe.execTransaction.staticCall(...call, { from: address })) throw new Error();
      } catch {
        throw failure(409, 'The batch could not run on Elysium. Check the HYPE/USD feed is current and refresh the Safe status before retrying.');
      }
      return { from: address, to: safeAddress, value: '0x0', data: safe.interface.encodeFunctionData('execTransaction', call) };
    },
  };
}
