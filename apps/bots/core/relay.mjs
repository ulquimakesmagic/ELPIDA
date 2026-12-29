// Relay for the bot's cash balance (Malik, 21 Dec 2026: "a unified usdc balance that can trade and launch on any
// chain"; then "I thought sol was the base chain?" and "Users keep SOL"). Cash is USDC in the user's own default Solana
// wallet (apps/bots/core/cash.mjs). Relay moves it to other chains, and other chains' tokens back into it, in one
// transaction the user signs on the origin chain; Relay's solvers pay out on the other side. Nothing here holds user
// money: every quote pays the user's own wallet.
//
// For an EVM origin (selling a token on Base, BNB… into cash, or moving USDC there into cash) the checks are the site's
// Relay bridge's (apps/web/relay-bridge.mjs), widened to any EVM chain and to an ERC-20 origin:
// - every transaction is on the origin chain, from the user's wallet, with no native value;
// - it goes to an address Relay's own chain config lists for that chain (contracts, protocol, solverAddresses), or it is
//   an approve() on the origin token to such an address, which is rewritten to approve exactly the amount;
// - the deposit step carries a request id, which the status API is then polled with.
// Solana-origin quotes are checked in cash.mjs. The 1% Elpida fee on tokens Elpida did not launch is a Relay app fee,
// paid to ELPIDA_RELAY_FEE_ADDRESS (Relay only pays app fees to an EVM address, as USDC claimed later); with no fee
// address set the bot refuses those trades rather than trade without the fee.
import { Interface, getAddress, isAddress } from 'ethers';

export const RELAY_API = 'https://api.relay.link';
/** Relay's id for Solana (checked against Relay's /chains before any Solana quote). */
export const RELAY_SOLANA_ID = 792703809;
export const RELAY_NATIVE = '0x0000000000000000000000000000000000000000';
export const RELAY_SOL_NATIVE = '11111111111111111111111111111111';
/** Quotes that give back less than this share of the dollars put in are refused; under WARN_BPS the review warns. */
export const RELAY_REFUSE_BPS = 7000, RELAY_WARN_BPS = 9500;
export const STATUS_EVERY_MS = 5_000, STATUS_TIMEOUT_MS = 10 * 60_000;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/, BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, HEX = /^0x[0-9a-fA-F]*$/, REQUEST = /^0x[0-9a-fA-F]{64}$/;
const APPROVE = new Interface(['function approve(address,uint256) returns (bool)']);
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const big = v => { try { return v == null ? null : BigInt(v); } catch { return null; } };

export class RelayError extends Error {}

/**
 * Every address Relay's chain config lists for one chain (its own contract sections only, never token lists): EVM
 * addresses lower-cased, Solana (base58) addresses as they are, since those are case sensitive.
 */
export function relayTargets(chain) {
  const out = new Set();
  if (!chain || chain.disabled) return out;
  const walk = (v, depth) => {
    if (depth > 6 || v == null) return;
    if (typeof v === 'string') { if (ADDRESS.test(v) && v !== RELAY_NATIVE) out.add(v.toLowerCase()); else if (svm && BASE58.test(v) && v !== RELAY_SOL_NATIVE) out.add(v); return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    if (typeof v === 'object') for (const x of Object.values(v)) walk(x, depth + 1);
  };
  const svm = chain.vmType === 'svm' || Number(chain.id) === RELAY_SOLANA_ID;
  for (const section of ['contracts', 'protocol', 'solverAddresses']) walk(chain[section], 0);
  return out;
}

/**
 * A /quote/v3 answer in the shape the checks here, in cash.mjs and in the site's solana-cash.mjs read (that of v2). In v3
 * each step holds its transaction itself instead of an `items` list, only the quote names the request id, the approval
 * step may be called `approve`, and a dollar value Relay does not know is null (which must not be read as zero).
 */
export function fromQuoteV3(quote) {
  if (!Array.isArray(quote?.steps) || quote.steps.some(s => !s || typeof s !== 'object' || Array.isArray(s.items))) throw new RelayError('Relay sent an unreadable quote.');
  const steps = quote.steps.map(({ data, status, check, ...step }) => ({ ...step, requestId: quote.requestId, items: [{ status, data, ...(check ? { check } : {}) }] }));
  const details = { ...quote.details };
  for (const key of ['currencyIn', 'currencyOut']) if (details[key] && details[key].amountUsd === null) { details[key] = { ...details[key] }; delete details[key].amountUsd; }
  return { ...quote, steps, details };
}

/** How long to wait after a 429 before asking again on the same key, and how many times. */
export const RATE_LIMIT_RETRIES = 2, RATE_LIMIT_WAIT_MS = 1_500;

/**
 * Relay's API. `backupKey` (Malik, 21 Dec 2026: "Add backup key") is used only when Relay refuses the main key (HTTP
 * 401 or 403): the client switches once, calls `onFailover(status)`, and stays on the backup until the bot restarts.
 * It is never used to spread load or get past Relay's rate limits: a 429 waits and asks again on the same key.
 */
export class RelayClient {
  constructor({ fetchImpl = fetch, apiKey = null, backupKey = null, quoteVersion = process.env.RELAY_QUOTE_VERSION, now = () => Date.now(), onFailover = () => {}, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
    Object.assign(this, { fetchImpl, quoteVersion, now, onFailover, sleep });
    this.keys = [apiKey, backupKey].filter(Boolean); this.active = 0; this.cache = null;
  }
  get apiKey() { return this.keys[this.active] ?? null; }
  async json(path, init = {}, attempt = 0) {
    let res;
    const headers = { accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}), ...(this.apiKey ? { 'x-api-key': this.apiKey } : {}) };
    try { res = await this.fetchImpl(`${RELAY_API}${path}`, { ...init, headers, redirect: 'error', signal: AbortSignal.timeout(20_000) }); }
    catch { throw new RelayError('Relay is unreachable right now. Try again shortly.'); }
    if (res.status === 429 && attempt < RATE_LIMIT_RETRIES) {
      const after = Number(res.headers?.get?.('retry-after'));
      await this.sleep(Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 5_000) : RATE_LIMIT_WAIT_MS * (attempt + 1));
      return this.json(path, init, attempt + 1);
    }
    if ((res.status === 401 || res.status === 403) && this.active === 0 && this.keys.length > 1) {
      this.active = 1;
      try { this.onFailover(res.status); } catch { /* alerting never blocks a trade */ }
      return this.json(path, init, attempt);
    }
    let body = null;
    try { body = await res.json(); } catch { /* below */ }
    if (res.status === 429) throw new RelayError('Relay is busy right now. Try again in a minute.');
    if (!res.ok) {
      const m = typeof body?.message === 'string' && body.message.length < 160 ? body.message.replace(/[*`{}]/g, '') : null;
      throw new RelayError(m ? `Relay: ${m}` : 'Relay could not quote this right now.');
    }
    if (!body || typeof body !== 'object') throw new RelayError('Relay sent an unreadable answer.');
    return body;
  }
  /** Map of chain id → { name, targets, disabled }, cached ten minutes. */
  async chains() {
    if (this.cache && this.now() - this.cache.at < 10 * 60_000) return this.cache.map;
    const body = await this.json('/chains'), map = new Map();
    for (const c of Array.isArray(body.chains) ? body.chains : []) if (Number.isSafeInteger(Number(c?.id))) map.set(Number(c.id), { name: String(c.displayName ?? c.name ?? ''), disabled: !!c.disabled, targets: relayTargets(c) });
    if (!map.size) throw new RelayError('Relay listed no networks.');
    this.cache = { at: this.now(), map };
    return map;
  }
  /** The app fees Relay holds for `wallet` (an EVM address): [{ chainId, currency, symbol, decimals, amount, minimum }]. */
  async appFeeBalances(wallet) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(String(wallet ?? ''))) throw new RelayError('Unknown wallet.');
    const body = await this.json(`/app-fees/${wallet}/balances`), list = Array.isArray(body) ? body : Array.isArray(body.balances) ? body.balances : [];
    return list.map(b => ({ chainId: Number(b?.currency?.chainId), currency: String(b?.currency?.address ?? ''), symbol: String(b?.currency?.symbol ?? ''), decimals: Number(b?.currency?.decimals),
      amount: /^\d+$/.test(String(b?.amount ?? '')) ? BigInt(b.amount) : 0n, minimum: /^\d+$/.test(String(b?.minimumAmount ?? '')) ? BigInt(b.minimumAmount) : 0n }))
      .filter(b => Number.isSafeInteger(b.chainId) && /^0x[0-9a-fA-F]{40}$/.test(b.currency));
  }
  /**
   * Claims `amount` of `wallet`'s app fees to `recipient` (claim v2): Relay stages it, `signer` (the wallet) signs the
   * EIP-712 AppFeeClaim, and the signature goes back to Relay. The typed data is checked first: it must pay exactly this
   * recipient no more than this amount of this currency, from this wallet. Returns the claim's request id.
   */
  async claimAppFee({ wallet, signer, chainId, currency, amount, recipient }) {
    const staged = await this.json(`/app-fees/${wallet}/claim/v2`, { method: 'POST', body: JSON.stringify({ chainId, currency, amount: String(amount), recipient }) });
    const step = (staged.steps ?? []).find(x => x?.kind === 'signature'), item = step?.items?.[0]?.data, sign = item?.sign, post = item?.post;
    const v = sign?.value ?? sign?.message ?? {}, same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
    const ok = sign?.primaryType === 'AppFeeClaim' && same(v.wallet, wallet) && same(v.recipient, recipient) && same(v.currency, currency) && Number(v.chainId) === Number(chainId)
      && /^\d+$/.test(String(v.amount ?? '')) && BigInt(v.amount) <= BigInt(amount) && post?.endpoint === '/execute/permits/v2' && post?.body?.kind === 'claim'
      && /^[0-9a-zA-Z_-]{6,100}$/.test(String(post?.body?.requestId ?? ''));
    if (!ok) throw new RelayError('Relay\'s claim did not match what was asked. Nothing was signed.');
    const types = { ...sign.types }; delete types.EIP712Domain;
    const signature = await signer.signTypedData(sign.domain, types, v);
    await this.json(`/execute/permits/v2?signature=${signature}`, { method: 'POST', body: JSON.stringify(post.body) });
    return { requestId: String(post.body.requestId), amount: BigInt(v.amount) };
  }
  async supports(chainId) { const c = (await this.chains()).get(Number(chainId)); return !!c && !c.disabled; }
  /**
   * A quote from /quote/v3, which needs a key. Without a key, or with RELAY_QUOTE_VERSION=v2 (the way back if v3 misbehaves
   * live), the old endpoint answers until Relay retires it on 23 February 2027; both exceptions go then.
   */
  async quote(body) {
    const init = { method: 'POST', body: JSON.stringify(body) };
    return this.apiKey && this.quoteVersion !== 'v2' ? fromQuoteV3(await this.json('/quote/v3', init)) : this.json('/quote/v2', init);
  }
  async status(requestId) {
    if (!REQUEST.test(requestId ?? '')) throw new RelayError('Unknown Relay request.');
    return this.json(`/intents/status/v3?requestId=${requestId}`);
  }
}

/**
 * Checks a Relay quote for a trade from the user's wallet on `originChainId`. Returns { transactions, requestId,
 * out, minOut, inUsd, outUsd, seconds }, transactions in order. Throws on anything this bot did not ask for.
 * An ERC-20 in: only an exact approval of a Relay contract and transactions to Relay's own contracts, with no coin
 * sent. The network's coin in (`currency` RELAY_NATIVE): no approval, and the coin sent to Relay's contracts adds up
 * to no more than `amount`.
 */
export function checkRelayQuote(quote, { originChainId, user, currency, amount, targets }) {
  const native = String(currency).toLowerCase() === RELAY_NATIVE;
  let sent = 0n;
  const steps = (Array.isArray(quote?.steps) ? quote.steps : []).filter(s => Array.isArray(s?.items) && s.items.length);
  if (!steps.length || steps.length > 2) throw new RelayError('Relay offered a route this bot does not support.');
  const transactions = [];
  let requestId = null;
  for (const step of steps) {
    if (step.kind !== 'transaction') throw new RelayError('Relay asked for a signature this bot does not give.');
    for (const item of step.items) {
      const d = item?.data ?? {}, value = big(d.value ?? 0);
      if (Number(d.chainId) !== Number(originChainId) || !same(d.from, user) || !ADDRESS.test(d.to ?? '') || value == null || value < 0n || (!native && value !== 0n) || typeof d.data !== 'string' || !HEX.test(d.data)) throw new RelayError('Relay\'s transaction did not match this trade, so it was not sent.');
      let to = getAddress(d.to), data = d.data;
      if (native) {
        if (!targets.has(to.toLowerCase())) throw new RelayError('Relay\'s transaction went somewhere this bot does not trust, so it was not sent.');
        sent += value;
        if (sent > amount) throw new RelayError('Relay\'s transaction sends more than you chose, so it was not sent.');
        transactions.push({ kind: 'deposit', to, data, value, gasLimit: big(d.gas) });
        continue;
      }
      if (!targets.has(to.toLowerCase())) {
        // The one other thing allowed: approving a Relay contract to take the origin token, for exactly this amount.
        if (!same(to, currency) || !data.toLowerCase().startsWith(APPROVE.getFunction('approve').selector)) throw new RelayError('Relay\'s transaction went somewhere this bot does not trust, so it was not sent.');
        let spender;
        try { [spender] = APPROVE.decodeFunctionData('approve', data); } catch { throw new RelayError('Relay\'s approval could not be read, so it was not sent.'); }
        if (!targets.has(String(spender).toLowerCase())) throw new RelayError('Relay asked to approve an address this bot does not trust, so it was not sent.');
        data = APPROVE.encodeFunctionData('approve', [spender, amount]);
        transactions.push({ kind: 'approve', to, data, value: 0n, spender: getAddress(spender), gasLimit: big(d.gas) });
        continue;
      }
      transactions.push({ kind: 'deposit', to, data, value: 0n, gasLimit: big(d.gas) });
    }
    if (step.requestId != null) {
      if (!REQUEST.test(String(step.requestId))) throw new RelayError('Relay\'s quote had a bad request id.');
      requestId = step.requestId;
    }
  }
  if (!transactions.some(t => t.kind === 'deposit')) throw new RelayError('Relay\'s quote had no transfer in it.');
  if (!requestId) throw new RelayError('Relay\'s quote had no request id.');
  const det = quote?.details ?? {};
  const out = big(det.currencyOut?.amount), minOut = big(det.currencyOut?.minimumAmount) ?? out;
  if (out == null || out <= 0n) throw new RelayError('Relay\'s quote had no usable amount.');
  const inUsd = Number(det.currencyIn?.amountUsd), outUsd = Number(det.currencyOut?.amountUsd);
  const seconds = Number(det.timeEstimate);
  return { transactions, requestId, out, minOut, inUsd: Number.isFinite(inUsd) ? inUsd : null, outUsd: Number.isFinite(outUsd) ? outUsd : null,
    seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : null };
}

/** How much of the dollars in comes back, in basis points (null when Relay gave no dollar values). */
export function keptBps({ inUsd, outUsd }) { return inUsd > 0 && outUsd >= 0 ? Math.floor(outUsd / inUsd * 10_000) : null; }

const PHASE = { waiting: 'pending', depositing: 'pending', pending: 'pending', submitted: 'pending', delayed: 'pending', success: 'done', refund: 'refunded', failure: 'failed' };
export const relayPhase = status => PHASE[status] ?? 'pending';

/**
 * Polls Relay until the request lands, is refunded, or STATUS_TIMEOUT_MS passes. "failure" is not taken as final
 * (Relay can still refund), so it keeps polling until the timeout and reports it then.
 */
export async function waitForRelay(client, requestId, { sleep = ms => new Promise(r => setTimeout(r, ms)), now = () => Date.now(), timeoutMs = STATUS_TIMEOUT_MS, everyMs = STATUS_EVERY_MS } = {}) {
  const end = now() + timeoutMs;
  let last = 'pending', hash = null;
  while (now() < end) {
    try {
      const s = await client.status(requestId);
      last = relayPhase(s.status);
      hash = (Array.isArray(s.txHashes) ? s.txHashes : []).find(x => /^(0x[0-9a-fA-F]{64}|[1-9A-HJ-NP-Za-km-z]{64,90})$/.test(String(x ?? ''))) ?? hash;
      if (last === 'done' || last === 'refunded') return { phase: last, hash };
    } catch { /* keep polling */ }
    await sleep(everyMs);
  }
  return { phase: last === 'failed' ? 'failed' : 'slow', hash };
}

/** Sends the checked transactions in order from `signer`, each waited for. Returns the last hash. */
export async function sendRelayTransactions(signer, transactions, { progress = () => {} } = {}) {
  let hash = null;
  for (const t of transactions) {
    if (t.kind === 'approve') progress('Approving exactly this amount for Relay…');
    // Coin goes only with a deposit that checkRelayQuote allowed (a quote that starts from the network's coin).
    const tx = await signer.sendTransaction({ to: t.to, data: t.data, value: t.kind === 'deposit' ? BigInt(t.value ?? 0n) : 0n, ...(t.gasLimit ? { gasLimit: t.gasLimit } : {}) });
    const r = await tx.wait();
    if (!r || r.status !== 1) throw Object.assign(new RelayError(t.kind === 'approve' ? 'The approval failed on chain. Nothing was moved.' : 'The transfer failed on chain. Your cash stays in your wallet.'), { hash: tx.hash });
    hash = tx.hash;
  }
  return hash;
}

export const relayEta = seconds => !seconds ? 'a few minutes' : seconds < 90 ? `about ${Math.max(5, Math.round(seconds / 5) * 5)} seconds` : `about ${Math.round(seconds / 60)} minutes`;
/** A fee recipient from the environment, or null. */
export const feeAddress = v => (isAddress(String(v ?? '')) && /^0x[0-9a-fA-F]{40}$/.test(String(v)) ? getAddress(v) : null);
