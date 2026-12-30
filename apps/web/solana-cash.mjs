// Solana USDC as a cash balance for launching and trading on Elpida's EVM chains (Malik, 28 December 2026: "integrate
// launching and trading on any chain with a sol usdc as cash balance to launch and trade"; he chose Relay over Circle
// Gateway, whose deposits wait 13 to 19 minutes on Ethereum, Base and Arbitrum).
//
// In: the visitor's USDC in their Solana wallet pays Relay, and Relay's solver delivers the chain's coin to their EVM
// wallet in seconds. They then launch or buy as usual, so the EVM wallet still signs that step (Elpida's contracts
// take the sender as the creator and buyer). Out: the chain's coin goes back to Solana USDC the same way.
//
// Nothing from Relay is signed without checks: the quote must be for this wallet, this chain, this coin and this
// amount; a Solana transaction may call only the system, token and compute-budget programs and the programs Relay's
// own chain list names for Solana; an EVM transaction must go to an address Relay's chain list names for that chain.
// A chain is offered only while Relay lists it; a route Relay can't quote shows its reason and sends nothing.

export const RELAY_API = 'https://api.relay.link';
export const SOLANA_RELAY_ID = 792703809;
export const SOLANA_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const USDC_DECIMALS = 6;
const NATIVE = '0x0000000000000000000000000000000000000000';
const ADDRESS = /^0x[0-9a-fA-F]{40}$/, HEX = /^0x[0-9a-fA-F]*$/, REQUEST = /^0x[0-9a-fA-F]{64}$/;
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, HEX_DATA = /^(0x)?[0-9a-fA-F]*$/;
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const big = v => { try { return v == null || v === '' ? null : BigInt(v); } catch { return null; } };

// Programs a Relay deposit may use besides Relay's own: the system program (rent for a new account), compute budget
// (priority fee), SPL Token, Token-2022, associated token accounts and memo.
export const SOLANA_BASE_PROGRAMS = Object.freeze([
  '11111111111111111111111111111111', 'ComputeBudget111111111111111111111111111111', 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL',
  'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', 'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo',
]);
const SYSTEM = SOLANA_BASE_PROGRAMS[0], TOKEN_PROGRAMS = new Set(SOLANA_BASE_PROGRAMS.slice(2, 4));
/** SOL a deposit may move with plain system transfers (rent for a token account is about 0.002 SOL). */
export const MAX_LAMPORTS = 10_000_000n;
/** A quote whose output is worth less than this share of its input (by Relay's own dollar figures) is refused. */
export const MIN_VALUE_BPS = 9000n;

/** Relay's chain entry for `id`, or null while Relay doesn't list it or has it switched off. */
export function relayChain(chains, id) {
  const chain = (Array.isArray(chains?.chains) ? chains.chains : []).find(c => Number(c?.id) === Number(id));
  return chain && !chain.disabled ? chain : null;
}

/**
 * Every address Relay's chain entry names in its own contract sections (depositories, routers, solvers): 0x addresses
 * on an EVM chain, base58 ones on Solana. Token lists hold token addresses, never deposit targets, so they're skipped.
 */
export function relayAddresses(chain, { svm = false } = {}) {
  const out = new Set();
  if (!chain) return out;
  const pattern = svm ? BASE58 : ADDRESS;
  const walk = (v, depth) => {
    if (depth > 6 || v == null) return;
    if (typeof v === 'string') { if (pattern.test(v) && v !== NATIVE) out.add(svm ? v : v.toLowerCase()); return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    if (typeof v === 'object') for (const x of Object.values(v)) walk(x, depth + 1);
  };
  for (const section of ['contracts', 'protocol', 'solverAddresses']) walk(chain[section], 0);
  return out;
}

/** The EVM networks (from `networks`) Relay can reach from Solana right now: mainnets only, Solana listed too. */
export function cashNetworks(chains, networks) {
  if (!relayChain(chains, SOLANA_RELAY_ID)) return [];
  return (networks ?? []).filter(n => n?.kind === 'evm' && n.mainnet && Number.isInteger(Number(n.chainId)) && relayChain(chains, n.chainId));
}

/**
 * Elpida's fee on a cash trade (Malik, 28 December 2026: "make fees of elpida's token as 1% aswell", as the bot takes
 * on cash trades): a Relay app fee of `bps` to `address`, the EVM address in ELPIDA_RELAY_FEE_ADDRESS (Relay pays app
 * fees only to an EVM address, as USDC claimed later). Null when the server has no fee address; the panel is then hidden.
 */
export const CASH_FEE_BPS = 100;
export function cashFee(config) {
  const f = config?.cashFee;
  return f && ADDRESS.test(f.address ?? '') && Number(f.bps) === CASH_FEE_BPS ? { address: f.address, bps: CASH_FEE_BPS } : null;
}
const appFees = fee => (fee ? { appFees: [{ recipient: fee.address, fee: String(fee.bps) }] } : {});

/** The body of a Relay quote: Solana USDC in, exactly `amount` (smallest units) of the chain's coin out. */
export function cashInRequest({ solana, evm, chainId, amount, fee = null }) {
  return { user: solana, recipient: evm, originChainId: SOLANA_RELAY_ID, destinationChainId: Number(chainId),
    originCurrency: SOLANA_USDC, destinationCurrency: NATIVE, amount: amount.toString(), tradeType: 'EXACT_OUTPUT', ...appFees(fee) };
}
/** The body of a Relay quote: exactly `amount` of the chain's coin in, Solana USDC out. */
export function cashOutRequest({ solana, evm, chainId, amount, fee = null }) {
  return { user: evm, recipient: solana, originChainId: Number(chainId), destinationChainId: SOLANA_RELAY_ID,
    originCurrency: NATIVE, destinationCurrency: SOLANA_USDC, amount: amount.toString(), tradeType: 'EXACT_INPUT', ...appFees(fee) };
}

function oneStep(quote) {
  const steps = (Array.isArray(quote?.steps) ? quote.steps : []).filter(s => Array.isArray(s?.items) && s.items.length);
  if (steps.length !== 1 || steps[0].kind !== 'transaction' || steps[0].items.length !== 1) throw new Error('Relay offered a route this page does not support.');
  if (!REQUEST.test(steps[0].requestId ?? '')) throw new Error('Relay\'s quote had no request id.');
  return steps[0];
}
function currency(side) { return { chainId: Number(side?.currency?.chainId), address: side?.currency?.address, amount: big(side?.amount), usd: Number(side?.amountUsd) }; }
function fairValue(inSide, outSide) {
  // Relay's own dollar values; a missing figure is not a reason to refuse, a lopsided one is.
  if (Number.isFinite(inSide.usd) && Number.isFinite(outSide.usd) && inSide.usd > 0 && outSide.usd * 10_000 < inSide.usd * Number(MIN_VALUE_BPS))
    throw new Error('Relay\'s fee is unusually high for this amount. Try a larger amount or try later.');
}
const eta = quote => { const s = Number(quote?.details?.timeEstimate); return Number.isFinite(s) && s > 0 ? s : null; };

/**
 * Checks a Solana USDC to EVM quote. `maxUsdc` caps what the visitor agreed to spend (their balance, in smallest units).
 * Returns { instructions, lookupTables, usdcIn, out, requestId, seconds } or throws.
 */
export function checkCashIn(quote, { solana, evm, chainId, amount, maxUsdc }) {
  const step = oneStep(quote), d = step.items[0]?.data ?? {};
  const inSide = currency(quote?.details?.currencyIn), outSide = currency(quote?.details?.currencyOut);
  if (inSide.chainId !== SOLANA_RELAY_ID || inSide.address !== SOLANA_USDC || !(inSide.amount > 0n)) throw new Error('Relay\'s quote was not for your Solana USDC.');
  if (maxUsdc != null && inSide.amount > maxUsdc) throw new Error('This needs more USDC than your Solana wallet holds.');
  if (outSide.chainId !== Number(chainId) || !same(outSide.address, NATIVE) || outSide.amount == null || outSide.amount < amount) throw new Error('Relay\'s quote did not deliver the amount you asked for.');
  const recipient = quote?.details?.recipient;
  if (recipient != null && !same(recipient, evm)) throw new Error('Relay\'s quote was for another wallet, so nothing was sent.');
  fairValue(inSide, outSide);
  const instructions = Array.isArray(d.instructions) ? d.instructions : null;
  if (!instructions?.length) throw new Error('Relay offered a route this page does not support.');
  const lookupTables = Array.isArray(d.addressLookupTableAddresses) ? d.addressLookupTableAddresses : [];
  if (!lookupTables.every(a => BASE58.test(a ?? ''))) throw new Error('Relay\'s transaction did not match this transfer, so it was not sent to your wallet.');
  for (const ix of instructions) {
    if (!BASE58.test(ix?.programId ?? '') || !Array.isArray(ix?.keys) || typeof ix?.data !== 'string' || !HEX_DATA.test(ix.data)
      || !ix.keys.every(k => BASE58.test(k?.pubkey ?? ''))) throw new Error('Relay\'s transaction did not match this transfer, so it was not sent to your wallet.');
    if (ix.keys.some(k => k.isSigner && k.pubkey !== solana)) throw new Error('Relay\'s transaction asked for another signer, so it was not sent to your wallet.');
  }
  return { instructions, lookupTables, usdcIn: inSide.amount, out: outSide.amount, requestId: step.requestId, seconds: eta(quote) };
}

const hexBytes = s => { const t = s.replace(/^0x/, ''); const out = new Uint8Array(t.length / 2); for (let i = 0; i < out.length; i++) out[i] = parseInt(t.slice(i * 2, i * 2 + 2), 16); return out; };
const u64 = (bytes, at) => { let v = 0n; for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(bytes[at + i] ?? 0); return v; };

/**
 * What a Solana deposit does, from its instructions ({ programId, keys: [{ pubkey, isSigner }], data: Uint8Array }):
 * a list of problems, empty when it only calls allowed programs, signs as `solana` alone, moves at most `maxUsdc` of
 * USDC out by plain token transfers, never hands token authority to anyone, and spends at most MAX_LAMPORTS of SOL
 * by plain transfers. The same check runs on Relay's instructions and on the transaction the wallet signed.
 */
export function solanaProblems(instructions, { solana, programs, maxUsdc }) {
  const problems = [];
  const allowed = new Set([...SOLANA_BASE_PROGRAMS, ...programs]);
  let lamports = 0n, tokens = 0n;
  for (const ix of instructions) {
    const program = String(ix.programId), data = ix.data ?? new Uint8Array();
    if (!allowed.has(program)) { problems.push(`it calls a program Relay does not list (${program.slice(0, 6)}…)`); continue; }
    if (program === SYSTEM && data[0] === 2 && data.length >= 12) {
      // SystemProgram transfer: [2,0,0,0, lamports u64]
      if (String(ix.keys?.[0]?.pubkey) === solana) lamports += u64(data, 4);
    }
    if (TOKEN_PROGRAMS.has(program)) {
      const op = data[0];
      if ([4, 6, 13].includes(op)) problems.push('it would give another account control of your tokens');
      if (op === 3) tokens += u64(data, 1);       // Transfer
      if (op === 12) tokens += u64(data, 1);      // TransferChecked
    }
  }
  if (lamports > MAX_LAMPORTS) problems.push('it sends more SOL than a token account needs');
  if (maxUsdc != null && tokens > maxUsdc) problems.push('it moves more USDC than the quote');
  return problems;
}
/** Relay's quoted instructions in the shape solanaProblems reads. */
export const quotedInstructions = list => list.map(ix => ({ programId: ix.programId, keys: ix.keys, data: hexBytes(ix.data) }));

/** Problems with a signed or unsigned Solana transaction (bytes), read back from the bytes themselves. */
export function transactionProblems(web3, bytes, { solana, programs, maxUsdc }) {
  let tx;
  try { tx = web3.VersionedTransaction.deserialize(bytes); } catch { return ['it could not be read']; }
  const m = tx.message, keys = m.staticAccountKeys.map(k => k.toBase58());
  if (m.header.numRequiredSignatures !== 1 || keys[0] !== solana) return ['it needs another signer'];
  const out = [];
  const instructions = m.compiledInstructions.map(ix => {
    if (ix.programIdIndex >= keys.length) { out.push('it calls a program from a lookup table'); return null; }
    return { programId: keys[ix.programIdIndex], keys: ix.accountKeyIndexes.map(i => ({ pubkey: keys[i] ?? '' })), data: ix.data };
  }).filter(Boolean);
  return [...out, ...solanaProblems(instructions, { solana, programs, maxUsdc })];
}

/** Checks a chain's coin to Solana USDC quote; returns { transaction, usdcOut, requestId, seconds } or throws. */
export function checkCashOut(quote, { solana, evm, chainId, amount, targets }) {
  const step = oneStep(quote), d = step.items[0]?.data ?? {};
  const inSide = currency(quote?.details?.currencyIn), outSide = currency(quote?.details?.currencyOut);
  if (inSide.chainId !== Number(chainId) || !same(inSide.address, NATIVE) || inSide.amount !== amount) throw new Error('Relay\'s quote was not for this amount.');
  if (outSide.chainId !== SOLANA_RELAY_ID || outSide.address !== SOLANA_USDC || !(outSide.amount > 0n)) throw new Error('Relay\'s quote did not pay out in Solana USDC.');
  const recipient = quote?.details?.recipient;
  if (recipient != null && recipient !== solana) throw new Error('Relay\'s quote paid another wallet, so nothing was sent.');
  fairValue(inSide, outSide);
  const value = big(d.value ?? 0);
  if (Number(d.chainId) !== Number(chainId) || !same(d.from, evm) || !ADDRESS.test(d.to ?? '') || !targets.has(d.to.toLowerCase())
    || value !== amount || typeof d.data !== 'string' || !HEX.test(d.data)) throw new Error('Relay\'s transaction did not match this transfer, so it was not sent to your wallet.');
  const gas = big(d.gas);
  return { transaction: { from: evm, to: d.to, data: d.data, value, chainId: Number(chainId), ...(gas ? { gasLimit: gas } : {}) },
    usdcOut: outSide.amount, requestId: step.requestId, seconds: eta(quote) };
}

/**
 * Moving rewards into cash (Malik, 28 December 2026: "add a button"): the trader airdrop and holder rewards are paid in
 * each network's dollar (USDC, or USDG on Robinhood Chain) to the EVM wallet that traded; this turns that dollar into
 * USDC in the visitor's Solana wallet through Relay, with Elpida's 1% cash fee as a Relay app fee (Malik: "Keep it
 * free", then "or actually take the 1%"); Relay charges its own. `stableOf(net, oracles)`: the network's payout dollar { address, symbol, decimals } or null, from its
 * pinned `payoutStable` or else its USDC in the site config's `oracles` (as payout-stable.mjs picks it on the server).
 */
export function stableOf(net, oracles = {}) {
  const pinned = net?.payoutStable;
  if (pinned?.address && ADDRESS.test(pinned.address) && !pinned.test) return { address: pinned.address, symbol: pinned.symbol ?? 'USD', decimals: Number(pinned.decimals ?? 6) };
  const usdc = oracles?.[net?.key]?.usdc ?? net?.usd?.usdc;
  return usdc && ADDRESS.test(usdc) && usdc !== NATIVE ? { address: usdc, symbol: 'USDC', decimals: 6 } : null;
}

/** The body of a Relay quote: exactly `amount` of the network's dollar `token` in, Solana USDC out, with Elpida's fee. */
export function moveRequest({ solana, evm, chainId, token, amount, fee = null }) {
  return { user: evm, recipient: solana, originChainId: Number(chainId), destinationChainId: SOLANA_RELAY_ID,
    originCurrency: token, destinationCurrency: SOLANA_USDC, amount: amount.toString(), tradeType: 'EXACT_INPUT', ...appFees(fee) };
}

const APPROVE = '0x095ea7b3';
const word = v => BigInt(v).toString(16).padStart(64, '0');

/**
 * Checks a quote from moveRequest, as the bot checks its own (apps/bots/core/relay.mjs): every transaction is on this
 * chain, from this wallet, with no coin attached, and goes to an address Relay's chain list names; the one exception is
 * an approve() on `token` for a Relay address, which is rewritten to approve exactly `amount`. Returns
 * { transactions: [{ kind: 'approve' | 'deposit', to, data, value: 0n, gasLimit? }], usdcOut, requestId, seconds }.
 */
export function checkMove(quote, { solana, evm, chainId, token, amount, targets }) {
  const steps = (Array.isArray(quote?.steps) ? quote.steps : []).filter(s => Array.isArray(s?.items) && s.items.length);
  if (!steps.length || steps.length > 2) throw new Error('Relay offered a route this page does not support.');
  const inSide = currency(quote?.details?.currencyIn), outSide = currency(quote?.details?.currencyOut);
  if (inSide.chainId !== Number(chainId) || !same(inSide.address, token) || inSide.amount !== amount) throw new Error('Relay\'s quote was not for this amount.');
  if (outSide.chainId !== SOLANA_RELAY_ID || outSide.address !== SOLANA_USDC || !(outSide.amount > 0n)) throw new Error('Relay\'s quote did not pay out in Solana USDC.');
  const recipient = quote?.details?.recipient;
  if (recipient != null && recipient !== solana) throw new Error('Relay\'s quote paid another wallet, so nothing was sent.');
  fairValue(inSide, outSide);
  const transactions = [];
  let requestId = null;
  for (const step of steps) {
    if (step.kind !== 'transaction') throw new Error('Relay asked for a signature this page does not give.');
    for (const item of step.items) {
      const d = item?.data ?? {}, value = big(d.value ?? 0);
      if (Number(d.chainId) !== Number(chainId) || !same(d.from, evm) || !ADDRESS.test(d.to ?? '') || value !== 0n || typeof d.data !== 'string' || !HEX.test(d.data))
        throw new Error('Relay\'s transaction did not match this transfer, so it was not sent to your wallet.');
      const gas = big(d.gas), extra = gas ? { gasLimit: gas } : {};
      if (targets.has(d.to.toLowerCase())) { transactions.push({ kind: 'deposit', to: d.to, data: d.data, value: 0n, ...extra }); continue; }
      const data = d.data.toLowerCase();
      if (!same(d.to, token) || !data.startsWith(APPROVE) || data.length !== 138) throw new Error('Relay\'s transaction went somewhere this page does not trust, so it was not sent.');
      const spender = `0x${data.slice(34, 74)}`;
      if (!/^0{24}$/.test(data.slice(10, 34)) || !targets.has(spender)) throw new Error('Relay asked to approve an address this page does not trust, so it was not sent.');
      transactions.push({ kind: 'approve', to: d.to, data: `${APPROVE}${word(BigInt(spender))}${word(amount)}`, value: 0n, ...extra });
    }
    if (step.requestId != null) {
      if (!REQUEST.test(String(step.requestId))) throw new Error('Relay\'s quote had no request id.');
      requestId = step.requestId;
    }
  }
  if (!transactions.some(t => t.kind === 'deposit')) throw new Error('Relay\'s quote had no transfer in it.');
  if (!requestId) throw new Error('Relay\'s quote had no request id.');
  return { transactions, usdcOut: outSide.amount, requestId, seconds: eta(quote) };
}

/**
 * Rewards paid to a wallet (from /api/public/v2-rewards/payouts), newest first, each with its network's name and an
 * amount in words where the asset is the network's dollar or coin. `chains`: that answer's `chains`.
 */
export function payoutRows(chains) {
  const rows = [];
  for (const c of Array.isArray(chains) ? chains : []) {
    const stable = c?.stable && ADDRESS.test(c.stable.address ?? '') ? c.stable : null;
    for (const p of Array.isArray(c?.payouts) ? c.payouts : []) {
      const asset = String(p?.asset ?? '').toLowerCase(), raw = big(p?.amount);
      if (raw == null || raw <= 0n || !REQUEST.test(String(p?.tx ?? ''))) continue;
      const unit = stable && same(asset, stable.address) ? { symbol: stable.symbol, decimals: Number(stable.decimals ?? 6), dollar: true }
        : asset === NATIVE ? { symbol: c.nativeSymbol ?? 'coin', decimals: 18, dollar: false } : null;
      rows.push({ network: c.network, name: c.name ?? c.network, kind: p.kind === 'holder' ? 'holder' : 'airdrop', round: Number(p.round), tx: p.tx,
        time: Number(p.time) || 0, raw, unit, text: unit ? `${decimalText(raw, unit.decimals, unit.dollar ? 2 : 6)} ${unit.symbol}` : null,
        key: `${c.network}:${p.tx}:${p.kind}:${p.round}`, explorer: c.explorer ?? null });
    }
  }
  return rows.sort((a, b) => b.time - a.time);
}

/** Base units as decimal text with at most `places` decimals, trailing zeros dropped ("12.5"). */
export function decimalText(raw, decimals, places = 2) {
  const v = BigInt(raw), d = BigInt(decimals), scale = 10n ** d;
  const cut = d > BigInt(places) ? 10n ** (d - BigInt(places)) : 1n;
  const rounded = (v + cut / 2n) / cut * cut, whole = rounded / scale;
  const frac = (rounded % scale).toString().padStart(Number(d), '0').slice(0, Math.min(places, Number(d))).replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/**
 * Buying a token with cash in one signature (Ulquiorra, 29 December 2026). Relay takes the visitor's Solana USDC and, on
 * the token's network, calls the launchpad's own router: `buy(token, coin, minimum, recipient, deadline)`, with the
 * visitor's EVM wallet as `recipient`, so the tokens arrive there and the indexer credits that wallet. No contract
 * changes. Base first; native-coin pairs only.
 */
export const CASH_BUY_CHAINS = Object.freeze([8453]);
/** Coin sent along for the wallet's later sales when it has next to none there (about $0.30 on Base), from this size up. */
export const CASH_GAS_WEI = 100_000_000_000_000n, CASH_GAS_LOW_WEI = 50_000_000_000_000n, CASH_GAS_MIN_USDC = 5_000_000n;
const ROUTER_BUY = '0xc2019d42'; // buy(address,uint256,uint256,address,uint256) on ElpidaV4Router
const pad = hex => hex.padEnd(Math.ceil(hex.length / 64) * 64, '0');

/** The calls Relay runs on the token's network: the buy, then (when `gas` > 0) a little coin for the wallet. */
export function cashBuyCalls({ router, token, evm, coin, minOut, deadline, gas = 0n }) {
  const data = `${ROUTER_BUY}${word(BigInt(token))}${word(coin)}${word(minOut)}${word(BigInt(evm))}${word(deadline)}`;
  return [{ to: router, value: String(coin), data }, ...(BigInt(gas) > 0n ? [{ to: evm, value: String(gas), data: '0x' }] : [])];
}
/** The body of a Relay quote for a cash buy: Solana USDC in, the buy run on the token's network, refunds to Solana. */
export function cashBuyRequest({ solana, evm, chainId, fee = null, ...call }) {
  const amount = BigInt(call.coin) + BigInt(call.gas ?? 0);
  return { ...cashInRequest({ solana, evm, chainId, amount, fee }), refundTo: solana, txs: cashBuyCalls({ evm, ...call }) };
}
/** A call as Relay's order records it: the tuples (address to), (bytes data), (uint256 value), ABI encoded (encodeOrderCall in its settlement SDK). */
const orderCall = c => { const d = c.data.slice(2); return `0x${word(BigInt(c.to))}${word(96)}${word(c.value)}${word(32)}${word(d.length / 2)}${pad(d)}`; };

/**
 * Checks a quote from cashBuyRequest: everything checkCashIn checks, and that Relay's order runs exactly our calls,
 * refunds only this visitor, and is the order the Solana deposit pays (its id is in the deposit's data).
 */
export function checkCashBuy(quote, { solana, evm, chainId, maxUsdc, ...call }) {
  const amount = BigInt(call.coin) + BigInt(call.gas ?? 0);
  const q = checkCashIn(quote, { solana, evm, chainId, amount, maxUsdc });
  const order = quote?.protocol?.v2?.orderData, id = String(quote?.protocol?.v2?.orderId ?? '').toLowerCase();
  const wrong = () => { throw new Error('Relay\'s order did not match this purchase, so nothing was sent to your wallet.'); };
  const calls = order?.output?.calls, expected = cashBuyCalls({ evm, ...call }).map(orderCall);
  if (!Array.isArray(calls) || calls.length !== expected.length || !calls.every((c, i) => same(c, expected[i]))) wrong();
  const refunds = (Array.isArray(order.inputs) ? order.inputs : []).flatMap(i => i?.refunds ?? []);
  if (!refunds.length || !refunds.every(r => r?.recipient === solana || same(r?.recipient, evm))) wrong();
  if (!REQUEST.test(id) || !q.instructions.some(ix => !SOLANA_BASE_PROGRAMS.includes(ix.programId) && ix.data.toLowerCase().includes(id.slice(2)))) wrong();
  return q;
}

/** Elysium HYPE to HyperEVM HYPE for the same wallet (relay-bridge.mjs). No Elpida fee. */
const hypeRequest = ({ evm, amount }) => ({ user: evm, recipient: evm, originChainId: 99901, destinationChainId: 999, originCurrency: NATIVE, destinationCurrency: NATIVE, amount: String(amount), tradeType: 'EXACT_INPUT' });

/** The Relay quote body for one of the site's cash requests. The server builds it from the same values (cash-quotes.mjs). */
export function cashQuoteBody({ kind, ...p }, fee) {
  const build = { in: cashInRequest, out: cashOutRequest, move: moveRequest, buy: cashBuyRequest, hype: hypeRequest }[kind];
  if (!build) throw new Error('Unknown cash request.');
  return build({ ...p, fee });
}
/**
 * A Relay quote through Elpida's server, which holds the Relay key: Relay throttles quotes without one since 11 December
 * 2026. A server without a key says so, and the browser then asks Relay's old endpoint itself, which works until Relay
 * retires it on 23 February 2027. A busy answer is shown.
 */
export async function cashQuote({ api, fetchFn, fee }, params) {
  const plain = Object.fromEntries(Object.entries(params).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v]));
  const answer = await api('cash/quote', plain);
  if (answer?.quote) return answer.quote;
  if (!answer?.direct) throw new Error('Relay sent an unreadable answer.');
  return relayJson(fetchFn, '/quote/v2', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cashQuoteBody(plain, fee)) });
}

const PHASES = { waiting: 'pending', pending: 'pending', submitted: 'pending', delayed: 'pending', success: 'delivered', refund: 'refunded', failure: 'failed' };
export const relayPhase = status => PHASES[status] ?? 'pending';

/** USDC smallest units as text with up to 2 decimals ("12.5"). */
export function usdcText(units) {
  const v = BigInt(units), whole = v / 1_000_000n, cents = (v % 1_000_000n + 5_000n) / 10_000n;
  const [w, c] = cents >= 100n ? [whole + 1n, 0n] : [whole, cents];
  return c ? `${w.toLocaleString('en-US')}.${String(c).padStart(2, '0').replace(/0$/, '')}` : w.toLocaleString('en-US');
}

/** One JSON call to Relay with readable errors. */
export async function relayJson(fetchFn, path, init) {
  let res;
  try { res = await fetchFn(`${RELAY_API}${path}`, init); } catch { throw new Error('Relay is unreachable right now. Try again shortly.'); }
  let body = null;
  try { body = await res.json(); } catch { /* handled below */ }
  if (!res.ok) throw new Error(typeof body?.message === 'string' && body.message.length < 200 ? `Relay: ${body.message}` : 'Relay could not quote this transfer.');
  if (!body || typeof body !== 'object') throw new Error('Relay sent an unreadable answer.');
  return body;
}
