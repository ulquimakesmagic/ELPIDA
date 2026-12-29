// The Solana USDC cash panel (solana-cash.mjs): "Pay from Solana USDC" beside a launch's first purchase and a buy on
// an EVM chain, and "Send to Solana USDC" beside a sell. Shown on EVM mainnets that Relay reaches from Solana.
import { parseEther, formatEther } from '/vendor/ethers.js';
import { h, errorText, short } from './ui.mjs';
import { tr } from './i18n.mjs';
import { ensureSolanaWeb3, solanaWallets } from './solana-wallet.mjs';
import {
  relayJson, relayChain, relayAddresses, cashNetworks, cashQuote, checkCashIn, checkCashOut, solanaProblems,
  quotedInstructions, transactionProblems, relayPhase, usdcText, cashFee, SOLANA_RELAY_ID, SOLANA_USDC,
} from './solana-cash.mjs';

const doFetch = (...a) => fetch(...a);
let chainCache = null;
export async function relayChains(fetchFn) {
  if (chainCache && Date.now() - chainCache.at < 10 * 60_000) return chainCache.body;
  const body = await relayJson(fetchFn, '/chains');
  chainCache = { at: Date.now(), body };
  return body;
}
export function resetCashCache() { chainCache = null; }

const coinText = wei => { const [i, f = ''] = formatEther(wei).split('.'); const d = f.slice(0, 6).replace(/0+$/, ''); return d ? `${i}.${d}` : i; };
const etaText = s => !s ? 'in a few minutes' : s < 90 ? `in about ${Math.max(5, Math.round(s / 5) * 5)} seconds` : `in about ${Math.round(s / 60)} minutes`;
const parseCoin = text => { const t = String(text ?? '').trim(); if (!/^\d+(\.\d{1,18})?$/.test(t)) return null; const v = parseEther(t); return v > 0n ? v : null; };

/** Whether the panel can appear for the active network: an EVM mainnet, with Solana and Elpida's fee address configured. */
export function cashPanelApplies(ctx) {
  const net = ctx.wallet?.net;
  return ctx.mode === 'testnet' && net?.kind === 'evm' && !!net.mainnet && !!ctx.config?.solana?.mainnet && !ctx.config.solana.disabled && !!cashFee(ctx.config);
}

export async function solanaUsdcBalance(sol) {
  const web3 = await ensureSolanaWeb3();
  const res = await sol.connection.getParsedTokenAccountsByOwner(sol.publicKey, { mint: new web3.PublicKey(SOLANA_USDC) });
  return res.value.reduce((sum, a) => sum + BigInt(a.account?.data?.parsed?.info?.tokenAmount?.amount ?? 0), 0n);
}

/** Signs and sends a checked Relay deposit from the Solana wallet `sol`; resolves once Solana confirms it. */
export async function sendCashDeposit(sol, q) {
  const web3 = await ensureSolanaWeb3();
  const connection = sol.connection, payer = sol.publicKey;
  const instructions = q.instructions.map(ix => new web3.TransactionInstruction({
    programId: new web3.PublicKey(ix.programId), data: Uint8Array.from(quotedInstructions([ix])[0].data),
    keys: ix.keys.map(k => ({ pubkey: new web3.PublicKey(k.pubkey), isSigner: !!k.isSigner, isWritable: !!k.isWritable })),
  }));
  const tables = (await Promise.all(q.lookupTables.map(a => connection.getAddressLookupTable(new web3.PublicKey(a))))).map(r => r.value).filter(Boolean);
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
  const message = new web3.TransactionMessage({ payerKey: payer, recentBlockhash: blockhash, instructions }).compileToV0Message(tables);
  const bytes = new web3.VersionedTransaction(message).serialize();
  if (bytes.length > 1232) throw new Error(tr('Relay\'s transaction is too large for Solana. Try again shortly.'));
  let text = ''; for (const b of bytes) text += String.fromCharCode(b);
  const check = b => transactionProblems(web3, b, { solana: sol.address, programs: q.programs, maxUsdc: q.usdcIn });
  const signed = Uint8Array.from(atob(await sol.signVersioned(btoa(text), check)), c => c.charCodeAt(0));
  const signature = await connection.sendRawTransaction(signed, { preflightCommitment: 'confirmed' });
  // From here the USDC may already be on its way: a failed read is tried again, never reported as a failed payment.
  for (let i = 0; i < 150; i++) {
    let s = null, height = 0;
    try { ({ value: [s] } = await connection.getSignatureStatuses([signature])); height = await connection.getBlockHeight('confirmed'); } catch { /* read again */ }
    if (s?.err) throw new Error(tr('The Solana transaction failed. Your USDC was not sent.'));
    if (s?.confirmationStatus === 'confirmed' || s?.confirmationStatus === 'finalized') return signature;
    if (!s && height > lastValidBlockHeight) throw new Error(tr('The transaction expired before confirmation. Try again.'));
    await new Promise(r => setTimeout(r, 800));
  }
  throw new Error(tr('Solana has not confirmed this yet. Check your Solana wallet before trying again.'));
}

/** Follows a Relay request until it is delivered, refunded or failed; 'pending' after `limitMs`. */
export async function trackRelay(fetchFn, requestId, { limitMs = 15 * 60_000 } = {}) {
  const until = Date.now() + limitMs;
  for (let i = 0; Date.now() < until; i++) {
    await new Promise(r => setTimeout(r, i < 20 ? 2000 : 5000));
    let phase = 'pending';
    try { phase = relayPhase((await relayJson(fetchFn, `/intents/status/v3?requestId=${requestId}`)).status); } catch { /* keep waiting */ }
    if (phase !== 'pending') return phase;
  }
  return 'pending';
}

/**
 * The panel. `mode` 'in' pays the chain's coin from Solana USDC; 'out' sends the chain's coin back to Solana USDC.
 * `amount()` suggests the coin amount (the purchase typed above); the visitor can change it. Null when it doesn't apply.
 */
export function solanaCashPanel(ctx, { mode = 'in', amount = () => '', symbol, onDone = () => {}, fetchFn = doFetch } = {}) {
  if (!cashPanelApplies(ctx)) return null;
  const w = ctx.wallet, net = w.net, coin = symbol ?? net.nativeCurrency?.symbol ?? 'ETH', fee = cashFee(ctx.config);
  const sol = ctx.solWallet;
  const status = h('p.small', { role: 'status', 'aria-live': 'polite' }), error = h('p.error-text', { role: 'alert' });
  const balanceNote = h('p.small.muted');
  const input = h('input.input', { inputmode: 'decimal', autocomplete: 'off', placeholder: '0.00', 'aria-label': mode === 'in' ? tr('Amount to receive') : tr('Amount to send') });
  const quoteButton = h('button.btn.btn-secondary.btn-sm', { type: 'button' }, tr('Get quote'));
  const confirm = h('button.btn.btn-primary.btn-sm', { type: 'button', hidden: true }, mode === 'in' ? tr('Confirm in your Solana wallet') : tr('Confirm in your wallet'));
  const connectRow = h('div.row');
  let quoted = null, pending = false, usdcBalance = null;

  const solAddress = () => sol?.address ?? null;
  const evmAddress = () => (/^0x[0-9a-fA-F]{40}$/.test(w?.address ?? '') ? w.address : null);
  const draw = () => {
    const ready = !!solAddress() && !!evmAddress();
    quoteButton.disabled = pending || !ready; input.disabled = pending || !ready;
    confirm.hidden = !quoted; confirm.disabled = pending;
    connectRow.hidden = !!solAddress();
    balanceNote.textContent = !evmAddress() ? tr('Connect your wallet first.')
      : !solAddress() ? tr('Connect your Solana wallet to use its USDC.')
      : `Solana wallet ${short(solAddress())}${usdcBalance == null ? '' : ` · ${usdcText(usdcBalance)} USDC`}`;
  };
  const refreshBalance = async () => { try { usdcBalance = await solanaUsdcBalance(sol); } catch { usdcBalance = null; } draw(); };

  // Solana wallets found in this browser; one button each.
  const connectTo = async id => {
    error.textContent = '';
    try { await ensureSolanaWeb3(); await sol.connect(id); await refreshBalance(); }
    catch (e) { error.textContent = errorText(e); }
    draw();
  };
  const found = solanaWallets('solana:mainnet');
  connectRow.append(...(found.length ? found.map(x => h('button.btn.btn-secondary.btn-sm', { type: 'button', on: { click: () => connectTo(x.id) } }, `Connect ${x.name}`))
    : [h('p.small.muted', tr('Install Phantom, Solflare or Backpack to pay from Solana USDC.'))]));

  async function getQuote() {
    const value = parseCoin(input.value);
    if (!value) throw new Error(tr('Enter an amount greater than zero.'));
    const chains = await relayChains(fetchFn);
    if (!cashNetworks(chains, [net]).length) throw new Error(tr('Relay does not reach this network from Solana right now.'));
    const s = solAddress(), e = evmAddress();
    if (mode === 'in') {
      const programs = relayAddresses(relayChain(chains, SOLANA_RELAY_ID), { svm: true });
      if (!programs.size) throw new Error(tr('Relay does not list its Solana programs right now. Try again later.'));
      const body = await cashQuote({ api: ctx.api, fetchFn, fee }, { kind: 'in', solana: s, evm: e, chainId: net.chainId, amount: value });
      const q = checkCashIn(body, { solana: s, evm: e, chainId: net.chainId, amount: value, maxUsdc: usdcBalance });
      const problems = solanaProblems(quotedInstructions(q.instructions), { solana: s, programs, maxUsdc: q.usdcIn });
      if (problems.length) throw new Error(`${tr('Relay\'s transaction was refused before signing:')} ${problems.join('; ')}.`);
      return { ...q, value, programs };
    }
    const targets = relayAddresses(relayChain(chains, net.chainId));
    if (!targets.size) throw new Error(tr('Relay does not list its contracts on this network right now. Try again later.'));
    const body = await cashQuote({ api: ctx.api, fetchFn, fee }, { kind: 'out', solana: s, evm: e, chainId: net.chainId, amount: value });
    return { ...checkCashOut(body, { solana: s, evm: e, chainId: net.chainId, amount: value, targets }), value };
  }

  quoteButton.addEventListener('click', async () => {
    if (pending) return;
    pending = true; quoted = null; error.textContent = ''; status.textContent = ''; draw();
    try {
      quoted = await getQuote();
      status.textContent = mode === 'in'
        ? `You pay ${usdcText(quoted.usdcIn)} USDC from Solana and receive ${coinText(quoted.value)} ${coin} at ${short(evmAddress())}, ${etaText(quoted.seconds)}. This includes Elpida's 1% fee and Relay's fee.`
        : `You send ${coinText(quoted.value)} ${coin} and receive about ${usdcText(quoted.usdcOut)} USDC at ${short(solAddress())} on Solana, ${etaText(quoted.seconds)}. Elpida's 1% fee and Relay's fee are taken out.`;
    } catch (e) { error.textContent = errorText(e); }
    finally { pending = false; draw(); }
  });

  confirm.addEventListener('click', async () => {
    if (pending || !quoted) return;
    pending = true; error.textContent = ''; draw();
    try {
      // A fresh quote right before signing: the one on screen may be stale.
      const q = await getQuote();
      if (mode === 'in') {
        status.textContent = tr('Confirm in your Solana wallet…');
        await sendCashDeposit(sol, q);
      } else {
        await w.checkNetwork();
        if (!evmAddress()) throw new Error(tr('Connect your wallet first.'));
        status.textContent = tr('Confirm in your wallet…');
        await w.signer.sendTransaction(q.transaction);
      }
      quoted = null; draw();
      status.textContent = tr('Sent. Relay is delivering it; this usually takes seconds, and it finishes even if you leave this page.');
      const phase = await trackRelay(fetchFn, q.requestId);
      if (phase === 'delivered') {
        status.textContent = mode === 'in'
          ? `${coinText(q.value)} ${coin} is now in your wallet. Continue with your launch or purchase.`
          : `About ${usdcText(q.usdcOut)} USDC is now in your Solana wallet.`;
        onDone(q);
      } else if (phase === 'refunded') status.textContent = tr('Relay could not fill this and refunded it.');
      else if (phase === 'failed') error.textContent = tr('Relay reported this transfer as failed. Check your wallets before trying again.');
      else status.textContent = tr('Relay is still working on it. Check your wallet in a few minutes.');
      refreshBalance();
    } catch (e) { error.textContent = errorText(e); }
    finally { pending = false; draw(); }
  });

  const details = h('details.solana-cash', { on: { toggle: e => {
    if (!e.target.open) return;
    if (!input.value) input.value = String(amount() ?? '').trim();
    if (solAddress()) refreshBalance();
  } } },
    h('summary', mode === 'in' ? tr('Pay from Solana USDC') : tr('Send to Solana USDC')),
    h('div.stack',
      h('p.small.muted', mode === 'in'
        ? `Use the USDC in your Solana wallet: Relay delivers ${coin} to this wallet in seconds, then you continue here. Elpida takes a 1% fee and Relay a small fee. Add a little extra for gas.`
        : `Turn ${coin} from this wallet back into USDC in your Solana wallet through Relay. Elpida takes a 1% fee and Relay a small fee.`),
      balanceNote, connectRow, input, quoteButton, status, confirm, error));
  draw();
  return details;
}
