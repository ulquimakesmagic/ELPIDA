// Elysium HYPE -> HyperEVM HYPE through Relay (Malik, 30 Nov 2026: "let the swap also be reversable").
// Elysium's own bridge holds withdrawals for its ~5.5-day challenge period; Relay pays out on HyperEVM in minutes
// for a fee and takes the Elysium HYPE itself. Relay's chain list has Elysium (99901) with HYPE as a solver currency.
// The quote's transaction is checked before the wallet sees it: right chain, our wallet, exactly the amount typed,
// and a destination that Relay's own chain config names for Elysium.
import { formatEther } from '/vendor/ethers.js';

export const RELAY_API = 'https://api.relay.link';
export const RELAY_ORIGIN = 99901, RELAY_DESTINATION = 999;
const NATIVE = '0x0000000000000000000000000000000000000000';
const ADDRESS = /^0x[0-9a-fA-F]{40}$/, HEX = /^0x[0-9a-fA-F]*$/, REQUEST = /^0x[0-9a-fA-F]{64}$/;
// A quote that returns less than this share of the input is refused rather than shown.
export const RELAY_MIN_OUT_BPS = 9000n;
// HYPE kept back on Elysium for the Relay transaction's gas (it uses ~400k gas; Malik's first try left 0.0002 HYPE,
// too little, 30 Nov). Raised to twice the quoted gas fee once a quote is in.
export const RELAY_GAS_RESERVE = 3_000_000_000_000_000n;
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

async function relayJson(fetchFn, path, init) {
  let res;
  try { res = await fetchFn(`${RELAY_API}${path}`, init); } catch { throw new Error('Relay is unreachable right now. Try again shortly.'); }
  let body = null;
  try { body = await res.json(); } catch { /* handled below */ }
  if (!res.ok) throw new Error(typeof body?.message === 'string' && body.message.length < 200 ? `Relay: ${body.message}` : 'Relay could not quote this transfer.');
  if (!body || typeof body !== 'object') throw new Error('Relay sent an unreadable answer.');
  return body;
}

/** Every address Relay's chain config lists for Elysium (its depository and solver contracts). */
export function relayChainAddresses(chains) {
  const chain = (Array.isArray(chains?.chains) ? chains.chains : []).find(c => Number(c?.id) === RELAY_ORIGIN);
  if (!chain || chain.disabled) return new Set();
  const out = new Set();
  const walk = (v, depth) => {
    if (depth > 6 || v == null) return;
    if (typeof v === 'string') { if (ADDRESS.test(v) && v !== NATIVE) out.add(v.toLowerCase()); return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    if (typeof v === 'object') for (const x of Object.values(v)) walk(x, depth + 1);
  };
  // Only Relay's own contract sections; currency and token lists hold token addresses, never deposit targets.
  // (The router is listed as contracts.erc20Router, so filtering by key name would drop it; seen live 30 Nov.)
  for (const section of ['contracts', 'protocol', 'solverAddresses']) walk(chain[section], 0);
  return out;
}

let chainCache = null;
async function knownTargets(fetchFn) {
  if (chainCache && Date.now() - chainCache.at < 10 * 60_000) return chainCache.set;
  const set = relayChainAddresses(await relayJson(fetchFn, '/chains'));
  if (!set.size) throw new Error('Relay does not list Elysium right now.');
  chainCache = { at: Date.now(), set };
  return set;
}
export function resetRelayCache() { chainCache = null; }

/** Checks a Relay quote and returns { transaction, out, fee, requestId, seconds }. Throws on anything unexpected. */
export function checkRelayQuote(quote, { address, amount, targets }) {
  const steps = (Array.isArray(quote?.steps) ? quote.steps : []).filter(s => Array.isArray(s?.items) && s.items.length);
  if (steps.length !== 1 || steps[0].kind !== 'transaction' || steps[0].items.length !== 1) throw new Error('Relay offered a route this page does not support.');
  const step = steps[0], d = step.items[0]?.data ?? {};
  let value;
  try { value = BigInt(d.value ?? 0); } catch { value = -1n; }
  if (Number(d.chainId) !== RELAY_ORIGIN || !same(d.from, address) || !ADDRESS.test(d.to ?? '') || !targets.has(d.to.toLowerCase())
    || value !== amount || typeof d.data !== 'string' || !HEX.test(d.data)) throw new Error('Relay\'s transaction did not match this transfer, so it was not sent to your wallet.');
  const requestId = step.requestId;
  if (!REQUEST.test(requestId ?? '')) throw new Error('Relay\'s quote had no request id.');
  let out;
  try { out = BigInt(quote?.details?.currencyOut?.amount ?? -1); } catch { out = -1n; }
  if (out <= 0n || out > amount) throw new Error('Relay\'s quote had no usable amount.');
  if (out * 10_000n < amount * RELAY_MIN_OUT_BPS) throw new Error('Relay\'s fee is unusually high for this amount. Try a larger amount or later.');
  const seconds = Number(quote?.details?.timeEstimate);
  const big = v => { try { return v != null ? BigInt(v) : null; } catch { return null; } };
  const gas = big(d.gas), perGas = big(d.maxFeePerGas);
  const transaction = { from: address, to: d.to, data: d.data, value, chainId: RELAY_ORIGIN, ...(gas ? { gasLimit: gas } : {}) };
  return { transaction, out, fee: amount - out, requestId, seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : null,
    gasFee: gas && perGas ? gas * perGas : null };
}

export async function quoteRelayWithdraw(fetchFn, { address, amount }) {
  if (!ADDRESS.test(address ?? '')) throw new Error('Connect a wallet on Elysium.');
  if (amount <= 0n) throw new Error('Enter an amount of HYPE to bridge.');
  const targets = await knownTargets(fetchFn);
  const quote = await relayJson(fetchFn, '/quote/v2', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user: address, recipient: address, originChainId: RELAY_ORIGIN, destinationChainId: RELAY_DESTINATION,
      originCurrency: NATIVE, destinationCurrency: NATIVE, amount: amount.toString(), tradeType: 'EXACT_INPUT' }),
  });
  return checkRelayQuote(quote, { address, amount, targets });
}

const PHASES = { waiting: 'pending', pending: 'pending', submitted: 'pending', delayed: 'pending', success: 'delivered', refund: 'refunded', failure: 'failed' };
/** { phase, destinationHash } from Relay's status API; phase 'pending' while Relay is still working. */
export async function relayStatus(fetchFn, requestId) {
  if (!REQUEST.test(requestId ?? '')) throw new Error('Unknown Relay request.');
  const s = await relayJson(fetchFn, `/intents/status/v3?requestId=${requestId}`);
  const hash = (Array.isArray(s.txHashes) ? s.txHashes : []).find(x => /^0x[0-9a-fA-F]{64}$/.test(x ?? ''));
  return { phase: PHASES[s.status] ?? 'pending', destinationHash: hash ?? null };
}

export const relayEta = seconds => !seconds ? 'a few minutes' : seconds < 90 ? `about ${Math.max(5, Math.round(seconds / 5) * 5)} seconds` : `about ${Math.round(seconds / 60)} minutes`;
export const hypeText = wei => { const [i, f = ''] = formatEther(wei).split('.'); const d = f.slice(0, 6).replace(/0+$/, ''); return d ? `${i}.${d}` : i; };
