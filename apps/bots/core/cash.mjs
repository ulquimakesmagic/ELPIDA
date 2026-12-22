// Cash: one dollar balance that trades on every chain (Malik, 21 Dec 2026: "a unified usdc balance that can trade and
// launch on any chain"; "I thought sol was the base chain?"; "Users keep SOL"). Cash is USDC in the user's own default
// Solana wallet. The user keeps a little SOL there for network fees; the bot shows it and warns when it is low.
// - Solana tokens: bought and sold against cash through Jupiter (the same checked route as the token card).
// - Tokens on EVM networks: bought from cash through Relay (Solana USDC in, the token out to the user's own EVM wallet),
//   and sold back into cash through Relay (the token in on its chain, Solana USDC out to the user's Solana wallet).
// - USDC sitting on EVM networks can be moved into cash through Relay.
// Elpida's 1% on tokens it did not launch: a Relay app fee on Relay trades, a USDC transfer to the Solana treasury on
// Jupiter trades. Elpida's own EVM tokens need a second step on their own curve, so cash does not trade them yet.
//
// A Solana-origin Relay quote comes as instructions (programId, keys, hex data) plus address lookup tables, which the
// bot compiles into a transaction paid by the user (as Relay's own Solana adapter does). Relay does not document that
// shape, so the bot checks it twice before signing:
// 1. statically: only the user signs; only known programs (System, Token, Token-2022, Associated Token, Compute Budget,
//    Memo) or programs Relay's own chain config lists for Solana; token transfers signed by the user only out of their
//    USDC account and adding up to no more than the amount; SOL moved by the user capped at MAX_SOL_SPEND;
// 2. by simulation: the user's USDC may drop by at most the amount and their SOL by at most MAX_SOL_SPEND.
import * as web3 from '@solana/web3.js';
import { TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ATA_PROGRAM, SolanaTokenMover } from './token-movers.mjs';
import { RelayError } from './relay.mjs';

export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', USDC_DECIMALS = 6;
export const CASH_TOKEN = Object.freeze({ address: USDC_MINT, program: TOKEN_PROGRAM, decimals: USDC_DECIMALS, symbol: 'USDC' });
/** SOL the bot asks users to keep for fees, and the level under which it warns. */
export const SOL_SUGGESTED = 10_000_000n, SOL_LOW = 5_000_000n;
/** The most SOL a cash transaction may take from the user (fees, plus rent for a new token account or two). */
export const MAX_SOL_SPEND = 20_000_000n;
/** Networks whose USDC can be moved into cash. Elysium is left out: Relay carries only HYPE there. */
export const MOVE_EXCLUDED = new Set(['elysium-mainnet']);
export const CASH_BUYS = ['10', '25', '50', '100'];
/** EVM destinations get a gas top-up from Relay when the wallet there has none and the buy is at least this many dollars. */
export const TOPUP_MIN_USD = 10;

const SYSTEM = '11111111111111111111111111111111', COMPUTE = 'ComputeBudget111111111111111111111111111111';
const MEMOS = ['MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', 'Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo'];
const KNOWN = new Set([SYSTEM, COMPUTE, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ATA_PROGRAM, ...MEMOS]);
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, HEXDATA = /^[0-9a-fA-F]*$/, REQUEST = /^0x[0-9a-fA-F]{64}$/;
const big = v => { try { return v == null ? null : BigInt(v); } catch { return null; } };

export const usdcMover = connection => new SolanaTokenMover(connection, CASH_TOKEN);
export const usdcAccount = owner => usdcMover(null).ata(owner).toBase58();
/** $12.34 from USDC base units. */
export function dollars(units, { exact = false } = {}) {
  const v = BigInt(units), cents = v / 10_000n, whole = cents / 100n, part = String(cents % 100n).padStart(2, '0');
  const tail = exact && v % 10_000n ? `.${String(v % 1_000_000n).padStart(6, '0').replace(/0+$/, '')}` : `.${part}`;
  return `$${whole.toLocaleString('en-US')}${tail}`;
}
/** USDC base units from "25", "$25" or "12.5". */
export function parseDollars(text) {
  const t = String(text ?? '').trim().replace(/^\$/, '').replace(/,/g, '');
  if (!/^\d{1,9}(\.\d{1,6})?$/.test(t)) throw new Error('Enter a dollar amount, like 25 or 12.50.');
  const [w, f = ''] = t.split('.'), v = BigInt(w) * 1_000_000n + BigInt(f.padEnd(6, '0'));
  if (v <= 0n) throw new Error('Enter an amount above zero.');
  return v;
}

/**
 * Checks a Solana-origin Relay quote (see the top of this file). Returns { items, requestId, out, minOut, inUsd,
 * outUsd, seconds }, items = [{ instructions, lookupTables }] in order.
 */
export function checkSolanaRelayQuote(quote, { user, amount, targets }) {
  const steps = (Array.isArray(quote?.steps) ? quote.steps : []).filter(s => Array.isArray(s?.items) && s.items.length);
  if (!steps.length || steps.length > 2) throw new RelayError('Relay offered a route this bot does not support.');
  const usdcAta = usdcAccount(user), items = [];
  let requestId = null, usdcOut = 0n, solOut = 0n;
  for (const step of steps) {
    if (step.kind !== 'transaction') throw new RelayError('Relay asked for a signature this bot does not give.');
    for (const item of step.items) {
      const d = item?.data ?? {};
      if (!Array.isArray(d.instructions) || !d.instructions.length || d.instructions.length > 24) throw new RelayError('Relay\'s Solana transaction could not be read, so it was not sent.');
      const lookupTables = Array.isArray(d.addressLookupTableAddresses) ? d.addressLookupTableAddresses : [];
      if (lookupTables.length > 8 || !lookupTables.every(a => BASE58.test(String(a)))) throw new RelayError('Relay\'s Solana transaction could not be read, so it was not sent.');
      const instructions = [];
      for (const ix of d.instructions) {
        const programId = String(ix?.programId ?? ''), keys = Array.isArray(ix?.keys) ? ix.keys : [], hex = String(ix?.data ?? '');
        if (!BASE58.test(programId) || !HEXDATA.test(hex) || hex.length % 2 || keys.length > 64 || !keys.every(k => BASE58.test(String(k?.pubkey ?? '')))) throw new RelayError('Relay\'s Solana transaction could not be read, so it was not sent.');
        if (!KNOWN.has(programId) && !targets.has(programId)) throw new RelayError('Relay\'s transaction calls a program this bot does not trust, so it was not sent.');
        for (const k of keys) if (k.isSigner && k.pubkey !== user) throw new RelayError('Relay\'s transaction needs another signer, so it was not sent.');
        const data = Buffer.from(hex, 'hex'), signed = i => keys[i]?.pubkey === user && keys[i]?.isSigner;
        if (programId === SYSTEM) {
          const kind = data.length >= 4 ? data.readUInt32LE(0) : -1;
          if (kind === 2 && data.length >= 12) { if (signed(0)) solOut += data.readBigUInt64LE(4); }            // Transfer
          else if (kind === 0 && data.length >= 12) { if (signed(0)) solOut += data.readBigUInt64LE(4); }       // CreateAccount
          else throw new RelayError('Relay\'s transaction does something with your SOL this bot does not allow, so it was not sent.');
        } else if (programId === TOKEN_PROGRAM || programId === TOKEN_2022_PROGRAM) {
          const kind = data[0];
          if (kind === 3 || kind === 12) {                                                                    // Transfer, TransferChecked
            const authority = kind === 3 ? 2 : 3, source = keys[0]?.pubkey;
            if (signed(authority)) {
              if (source !== usdcAta || (kind === 12 && keys[1]?.pubkey !== USDC_MINT)) throw new RelayError('Relay\'s transaction moves a token other than your cash, so it was not sent.');
              usdcOut += data.length >= 9 ? data.readBigUInt64LE(1) : 0n;
            }
          } else if (kind === 17) { /* SyncNative */ }
          else if (kind === 9) { if (keys[2]?.pubkey === user && keys[1]?.pubkey !== user) throw new RelayError('Relay\'s transaction closes an account to someone else, so it was not sent.'); }
          else if (keys.some(k => k.pubkey === user)) throw new RelayError('Relay\'s transaction asks for a token permission this bot does not give, so it was not sent.');
        } else if (programId === ATA_PROGRAM) {
          if (data.length > 1 || (data.length === 1 && data[0] > 1)) throw new RelayError('Relay\'s transaction does something this bot does not allow, so it was not sent.');
        }
        instructions.push(new web3.TransactionInstruction({ programId: new web3.PublicKey(programId), data,
          keys: keys.map(k => ({ pubkey: new web3.PublicKey(k.pubkey), isSigner: !!k.isSigner, isWritable: !!k.isWritable })) }));
      }
      items.push({ instructions, lookupTables });
    }
    if (step.requestId != null) {
      if (!REQUEST.test(String(step.requestId))) throw new RelayError('Relay\'s quote had a bad request id.');
      requestId = step.requestId;
    }
  }
  if (usdcOut > amount) throw new RelayError('Relay\'s transaction takes more cash than you chose, so it was not sent.');
  if (solOut > MAX_SOL_SPEND) throw new RelayError('Relay\'s transaction takes more SOL than a trade should, so it was not sent.');
  if (!requestId) throw new RelayError('Relay\'s quote had no request id.');
  const det = quote?.details ?? {}, out = big(det.currencyOut?.amount), minOut = big(det.currencyOut?.minimumAmount) ?? out;
  if (out == null || out <= 0n) throw new RelayError('Relay\'s quote had no usable amount.');
  const inUsd = Number(det.currencyIn?.amountUsd), outUsd = Number(det.currencyOut?.amountUsd), seconds = Number(det.timeEstimate);
  return { items, requestId, out, minOut, inUsd: Number.isFinite(inUsd) ? inUsd : null, outUsd: Number.isFinite(outUsd) ? outUsd : null, seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : null };
}

/** Compiles one checked item into a v0 transaction paid by `keypair` (unresolvable lookup tables are skipped). */
export async function compileSolanaItem(connection, keypair, item) {
  const tables = (await Promise.all(item.lookupTables.map(a => connection.getAddressLookupTable(new web3.PublicKey(a)).then(r => r.value).catch(() => null)))).filter(Boolean);
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
  const message = new web3.TransactionMessage({ payerKey: keypair.publicKey, recentBlockhash: blockhash, instructions: item.instructions }).compileToV0Message(tables);
  const tx = new web3.VersionedTransaction(message);
  tx.sign([keypair]);
  return { tx, blockhash, lastValidBlockHeight };
}

const tokenAmount = b64 => { try { const raw = Buffer.from(b64, 'base64'); return raw.length >= 72 ? raw.readBigUInt64LE(64) : 0n; } catch { return null; } };
/**
 * Simulates a signed transaction and checks what it would take: the user's USDC by at most `amount`, their SOL by at
 * most MAX_SOL_SPEND. Throws when the simulation fails or takes more.
 */
export async function guardBySimulation(connection, tx, { user, amount }) {
  const ata = usdcAccount(user);
  const [usdcBefore, solBefore] = await Promise.all([usdcMover(connection).balance(user), connection.getBalance(new web3.PublicKey(user), 'confirmed').then(BigInt)]);
  let sim;
  try { sim = await connection.simulateTransaction(tx, { sigVerify: false, commitment: 'confirmed', accounts: { encoding: 'base64', addresses: [ata, user] } }); }
  catch { throw new RelayError('The transfer could not be checked right now, so it was not sent. Try again shortly.'); }
  const v = sim?.value;
  if (!v || v.err) throw new RelayError(/insufficient|0x1\b/i.test(JSON.stringify(v?.err ?? '') + (v?.logs ?? []).join(' ')) ? 'Not enough cash or SOL for this. Nothing was sent.' : 'The transfer would fail on Solana right now, so it was not sent.');
  const [acct, me] = Array.isArray(v.accounts) ? v.accounts : [];
  const usdcAfter = acct ? tokenAmount(acct.data?.[0]) : 0n, solAfter = me ? big(me.lamports) : null;
  if (usdcAfter == null || solAfter == null) throw new RelayError('The transfer could not be checked, so it was not sent.');
  if (usdcBefore - usdcAfter > amount) throw new RelayError('The transfer would take more cash than you chose, so it was not sent.');
  if (solBefore - solAfter > MAX_SOL_SPEND) throw new RelayError('The transfer would take more SOL than a trade should, so it was not sent.');
}

/** Sends checked Solana items in order: compile, simulate-check, send, confirm. Returns the last signature. */
export async function sendSolanaItems(connection, keypair, items, { amount }) {
  const user = keypair.publicKey.toBase58();
  let signature = null;
  for (const item of items) {
    const { tx, blockhash, lastValidBlockHeight } = await compileSolanaItem(connection, keypair, item);
    await guardBySimulation(connection, tx, { user, amount });
    signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 3 });
    const r = await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, 'confirmed');
    if (r?.value?.err) throw Object.assign(new RelayError('The transfer failed on Solana. Your cash stays in your wallet.'), { hash: signature });
  }
  return signature;
}

/** Elpida's 1% on a Jupiter trade against cash, sent in USDC to the Solana treasury (creating its USDC account once). */
export const sendCashFee = ({ connection, keypair, to, units }) => usdcMover(connection).send(keypair, to, units);
/** Elpida's USDC fee split in one transaction: rows of { to, units } (the treasury's part and the rewards wallet's). */
export async function sendCashFees({ connection, keypair, parts }) {
  const m = usdcMover(connection), tx = new web3.Transaction();
  for (const x of parts) if (x.units > 0n) tx.add(...m.instructions(keypair.publicKey, x.to, x.units));
  return web3.sendAndConfirmTransaction(connection, tx, [keypair], { commitment: 'confirmed' });
}
