// Relay quotes for the site's cash (apps/web/solana-cash.mjs) and its HYPE bridge (relay-bridge.mjs), asked with Elpida's Relay key. Relay throttles quotes
// without a key since 11 December 2026, so visitors' browsers could no longer ask for them reliably.
// The browser sends plain values, never a Relay body: this builds the body, with Elpida's fee, so the key serves only
// Elpida's own cash requests. The browser still checks the whole answer before a wallet sees it.
import { RelayClient } from '../bots/core/relay.mjs';
import { cashQuoteBody, CASH_BUY_CHAINS, CASH_GAS_WEI } from '../web/solana-cash.mjs';

const ADDRESS = /^0x[0-9a-fA-F]{40}$/, BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, UINT = /^\d{1,60}$/;
/** Relay's default key allows 50 quotes a minute, shared with the bot; the site keeps to part of it. */
export const SITE_QUOTES_PER_MINUTE = 30, VISITOR_QUOTES_PER_MINUTE = 10;
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const deployments = net => [net?.v2?.shared, net?.v2?.lowcap, ...(net?.v2?.previous ?? [])].filter(d => d?.router);

/** The checked values of a cash request, or a thrown 400. */
export function cleanCashRequest(body, networks, now = Math.floor(Date.now() / 1000)) {
  if (body?.kind === 'hype') {
    if (!ADDRESS.test(body.evm ?? '') || !UINT.test(String(body.amount ?? '')) || BigInt(body.amount) <= 0n) fail(400, 'Invalid bridge request.');
    return { kind: 'hype', evm: body.evm, amount: String(body.amount) };
  }
  const kind = String(body?.kind ?? ''), net = networks.find(n => n.kind === 'evm' && n.mainnet && Number(n.chainId) === Number(body?.chainId));
  const address = key => ADDRESS.test(body?.[key] ?? '') ? body[key] : fail(400, 'Invalid cash request.');
  const uint = key => UINT.test(String(body?.[key] ?? '')) && BigInt(body[key]) > 0n ? String(body[key]) : fail(400, 'Invalid cash request.');
  if (!net || !['in', 'out', 'move', 'buy'].includes(kind)) fail(400, 'Cash is not available on this network.');
  if (!BASE58.test(body.solana ?? '')) fail(400, 'Invalid Solana wallet.');
  const base = { kind, solana: body.solana, evm: address('evm'), chainId: Number(net.chainId) };
  if (kind === 'in' || kind === 'out') return { ...base, amount: uint('amount') };
  if (kind === 'move') return { ...base, token: address('token'), amount: uint('amount') };
  if (!CASH_BUY_CHAINS.includes(base.chainId)) fail(400, 'Buying with cash is not available on this network yet.');
  const router = address('router'), gas = String(body.gas ?? '0'), deadline = Number(body.deadline);
  if (!deployments(net).some(d => d.router.toLowerCase() === router.toLowerCase())) fail(400, 'Unknown Elpida router.');
  if (!UINT.test(gas) || BigInt(gas) > CASH_GAS_WEI) fail(400, 'Invalid cash request.');
  if (!Number.isSafeInteger(deadline) || deadline <= now || deadline > now + 1800) fail(400, 'This quote expired. Try again.');
  return { ...base, router, token: address('token'), coin: uint('coin'), minOut: uint('minOut'), deadline, gas };
}

export function createCashQuotes({ apiKey = null, backupKey = null, networks, fee, fetchImpl = fetch, now = () => Date.now() }) {
  const client = apiKey ? new RelayClient({ apiKey, backupKey, fetchImpl }) : null;
  let minute = 0, total = 0, visitors = new Map();
  return {
    get available() { return !!client; },
    async quote(body, visitor) {
      if (!fee && body?.kind !== 'hype') fail(503, 'Cash is not set up on this server.');
      const request = cleanCashRequest(body, networks, Math.floor(now() / 1000));
      if (!client) return { direct: true };
      const m = Math.floor(now() / 60_000);
      if (m !== minute) { minute = m; total = 0; visitors = new Map(); }
      const mine = (visitors.get(visitor) ?? 0) + 1;
      if (mine > VISITOR_QUOTES_PER_MINUTE || total >= SITE_QUOTES_PER_MINUTE) fail(429, 'Cash quotes are busy. Try again in a minute.');
      visitors.set(visitor, mine); total++;
      try { return { quote: await client.quote(cashQuoteBody(request, fee)) }; }
      catch (error) { throw Object.assign(new Error(error.message), { status: 502 }); }
    },
  };
}
