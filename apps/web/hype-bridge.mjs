import { FetchRequest, Interface, JsonRpcProvider, concat, encodeRlp, formatEther, keccak256, parseEther, stripZerosLeft, toBeHex } from '/vendor/ethers.js';
import { h, icon, errorText, short, storage } from './ui.mjs';
import { chainLabel } from './chain-ui.mjs';
import { quoteRelayWithdraw, relayStatus, relayEta, hypeText, RELAY_GAS_RESERVE } from './relay-bridge.mjs';

// Elysium's canonical native-token deposit contracts on HyperEVM.
export const ELYSIUM_INBOX = '0xce59f8b65ad41c9dae4c07a0571a39824bd92cff';
const ELYSIUM_BRIDGE = '0x503d572157113faaad4dbed2647bb10b949216b6';
const SOURCE_CHAIN_ID = 999, DESTINATION_CHAIN_ID = 99901;
const abi = new Interface([
  'function depositEth() payable returns (uint256)',
  'event InboxMessageDelivered(uint256 indexed messageNum, bytes data)',
  'event MessageDelivered(uint256 indexed messageIndex, bytes32 indexed beforeInboxAcc, address inbox, uint8 kind, address sender, bytes32 messageDataHash, uint256 baseFeeL1, uint64 timestamp)',
]);
const same = (a, b) => a?.toLowerCase() === b?.toLowerCase();

export async function quoteHypeDeposit(provider, from, value) {
  if (value <= 0n) throw new Error('Enter an amount of HYPE to bridge.');
  const [code, balance, fees] = await Promise.all([provider.getCode(from), provider.getBalance(from), provider.getFeeData()]);
  // Nitro aliases the receiver when depositEth is called by an account with code, including delegated accounts.
  if (code !== '0x') throw new Error('Use a wallet address without smart-account delegation to receive HYPE at the same address.');
  if (value >= balance) throw new Error('Leave HYPE in your HyperEVM wallet for network gas.');
  const transaction = { from, to: ELYSIUM_INBOX, data: abi.encodeFunctionData('depositEth'), value, chainId: SOURCE_CHAIN_ID };
  const feePerGas = fees.maxFeePerGas ?? fees.gasPrice;
  if (!feePerGas) throw new Error('HyperEVM gas estimates are unavailable. Try again shortly.');
  const gas = await provider.estimateGas(transaction);
  const gasFee = gas * feePerGas;
  if (value + gasFee > balance) throw new Error('This wallet needs more HYPE on HyperEVM to cover the transfer and gas.');
  return { transaction, gasFee };
}

// Malik, 30 Nov 2026: show the HyperEVM HYPE balance with 25% / 50% / Max, like Swap.
// Max keeps a gas reserve: twice the current deposit gas estimate, and never less than 0.0002 HYPE.
export const BRIDGE_MIN_RESERVE = 200_000_000_000_000n;
export const BRIDGE_PORTIONS = [25, 50, 100];
/** HYPE to send for a share of the balance; the amount always leaves `reserve` (and more than zero) for gas. */
export function bridgePortion(balance, pct, reserve = BRIDGE_MIN_RESERVE) {
  const b = BigInt(balance ?? 0), keep = reserve > BRIDGE_MIN_RESERVE ? reserve : BRIDGE_MIN_RESERVE;
  if (b <= keep) return 0n;
  const part = b * BigInt(pct) / 100n, cap = b - keep;
  return part > cap ? cap : part;
}
async function gasReserve(provider, from) {
  try {
    const [fees, gas] = await Promise.all([provider.getFeeData(), provider.estimateGas({ from, to: ELYSIUM_INBOX, data: abi.encodeFunctionData('depositEth'), value: 1n, chainId: SOURCE_CHAIN_ID })]);
    const perGas = fees.maxFeePerGas ?? fees.gasPrice;
    return perGas ? gas * perGas * 2n : BRIDGE_MIN_RESERVE;
  } catch { return BRIDGE_MIN_RESERVE; }
}
const shortHype = wei => { const [i, f = ''] = formatEther(wei).split('.'); const d = f.slice(0, 6).replace(/0+$/, ''); return d ? `${i}.${d}` : i; };

/** Nitro gives each native deposit a deterministic transaction hash on the destination. */
export function elysiumDepositHash(receipt, recipient, amount) {
  const fromEvent = (address, event) => {
    const log = receipt.logs.find(log => same(log.address, address) && log.topics[0] === abi.getEvent(event).topicHash);
    return log ? abi.parseLog(log)?.args : null;
  };
  const inbox = fromEvent(ELYSIUM_INBOX, 'InboxMessageDelivered');
  const bridge = fromEvent(ELYSIUM_BRIDGE, 'MessageDelivered');
  if (!inbox || !bridge || bridge.kind !== 12n || bridge.messageIndex !== inbox.messageNum || !same(bridge.inbox, ELYSIUM_INBOX)
    || bridge.messageDataHash !== keccak256(inbox.data) || inbox.data.length !== 106
    || !same(inbox.data.slice(0, 42), recipient) || BigInt(`0x${inbox.data.slice(42)}`) !== amount) {
    throw new Error('The HyperEVM receipt could not be matched to this Elysium deposit.');
  }
  const minimal = n => stripZerosLeft(toBeHex(n));
  return keccak256(concat(['0x64', encodeRlp([
    minimal(DESTINATION_CHAIN_ID), toBeHex(inbox.messageNum, 32), bridge.sender, recipient, minimal(amount),
  ])]));
}

function receiptProvider(net) {
  const connection = new FetchRequest(net.rpcUrl);
  connection.timeout = 10_000;
  return new JsonRpcProvider(connection, net.chainId, { staticNetwork: true, batchMaxCount: 1 });
}

const bridgeDeposits = new Map();
const addressPattern = /^0x[0-9a-f]{40}$/i;
const hashPattern = /^0x[0-9a-f]{64}$/i;
const depositPhases = new Set(['submitted', 'pending', 'delivered', 'failed', 'unknown']);
const depositKey = address => `elpida:elysium-bridge:${address.toLowerCase()}`;
const waitingForReceipt = deposit => deposit && (deposit.phase === 'submitted' || deposit.phase === 'pending');
const SOURCE_WAIT_MS = 65_000;

export function readHypeDeposit(address, session = storage) {
  if (!addressPattern.test(address ?? '')) return null;
  const key = depositKey(address);
  const record = session.get(key) ?? bridgeDeposits.get(key);
  if (!record || !addressPattern.test(record.address) || !same(record.address, address) || !hashPattern.test(record.hash)
    || !depositPhases.has(record.phase) || typeof record.amount !== 'string' || !/^[1-9][0-9]{0,77}$/.test(record.amount)
    || !Number.isSafeInteger(record.submittedAt) || record.submittedAt <= 0 || (record.childHash && !hashPattern.test(record.childHash))) return null;
  if ((record.phase === 'pending' || record.phase === 'delivered') && !hashPattern.test(record.childHash)) return null;
  return { ...record, amount: BigInt(record.amount) };
}

export function saveHypeDeposit(deposit, session = storage) {
  const key = depositKey(deposit.address);
  const record = { ...deposit, amount: deposit.amount.toString() };
  bridgeDeposits.set(key, record);
  session.set(key, record);
}

function renderHypeDeposit(ctx, source, destination, flip) {
  const w = ctx.wallet;
  const address = addressPattern.test(w?.address ?? '') ? w.address : null;
  const connected = !!w?.signer && !!address && w.net.key === source.key;
  const status = h('p.small.muted', { role: 'status' });
  const links = h('div.bridge-links');
  const error = h('p.error-text', { role: 'alert' });
  const amountInput = h('input.input.swap-amount#hype-bridge-amount', {
    inputmode: 'decimal', placeholder: '0.00', autocomplete: 'off', disabled: !connected,
  });
  const received = h('strong', '—');
  const gas = h('strong', '—');
  const submit = h('button.btn.btn-block.btn-lg.btn-buy', { type: 'button', disabled: true }, 'Bridge HYPE');
  let balance = null, reserve = BRIDGE_MIN_RESERVE;
  const balanceHint = h('span.hint');
  const portions = h('div.swap-portions', BRIDGE_PORTIONS.map(p => h('button.btn.btn-ghost.btn-sm', {
    type: 'button', disabled: true, 'aria-label': p === 100 ? 'Bridge the maximum, keeping HYPE for gas' : `Bridge ${p}% of your HYPE`,
    on: { click: () => setPortion(p) },
  }, p === 100 ? 'Max' : `${p}%`)));
  function drawBalance() {
    balanceHint.textContent = balance == null ? '' : `Balance: ${shortHype(balance)} HYPE`;
    for (const b of portions.children) b.disabled = !connected || sending || balance == null || bridgePortion(balance, 25, reserve) <= 0n;
  }
  function setPortion(pct) {
    if (balance == null || sending) return;
    const value = bridgePortion(balance, pct, reserve);
    amountInput.value = value > 0n ? shortHype(value) : '';
    amountInput.dispatchEvent(new Event('input'));
    if (value <= 0n) error.textContent = 'Not enough HYPE on HyperEVM after keeping some for gas.';
  }
  async function loadBalance() {
    if (!connected) return;
    try {
      const [b, r] = await Promise.all([w.provider.getBalance(address), gasReserve(w.provider, address)]);
      if (!activeWallet()) return;
      balance = b; reserve = r;
    } catch { /* The balance line stays empty; typing an amount still works. */ }
    drawBalance();
  }
  let latestDeposit = readHypeDeposit(address);
  let revision = 0, amount = null, quoteReady = false, sending = false, timer, trackingTimer, sourceRpc, destinationRpc;
  const activeWallet = () => root.isConnected && ctx.wallet === w && w.net.key === source.key && same(w.address, address);
  const waitedForSource = d => Date.now() - d.submittedAt >= SOURCE_WAIT_MS;
  const blocked = () => !connected || sending || !quoteReady || (latestDeposit?.phase === 'submitted' && !waitedForSource(latestDeposit));
  const updateButton = () => { submit.disabled = blocked(); };
  const explorerLink = (net, hash, label) => h('a', { href: `${net.explorer}/tx/${hash}`, target: '_blank', rel: 'noopener noreferrer' }, label);

  function drawDeposit() {
    const d = latestDeposit;
    if (!d) return;
    const text = {
      submitted: waitedForSource(d) ? 'Still waiting for HyperEVM confirmation. Check the source transaction below.' : 'Submitted on HyperEVM. Waiting for confirmation.',
      pending: 'Confirmed on HyperEVM. Waiting for delivery on Elysium.',
      delivered: `${formatEther(d.amount)} HYPE arrived on Elysium.`,
      failed: 'The HyperEVM transaction failed.',
      unknown: 'The source transaction is available below. Check the explorer for its status.',
    };
    if (status.textContent === text[d.phase]) { updateButton(); return; }
    status.textContent = text[d.phase];
    links.replaceChildren(explorerLink(source, d.hash, 'View on HyperEVM'),
      ...(d.childHash ? [explorerLink(destination, d.childHash, 'View on Elysium')] : []));
    updateButton();
  }

  async function trackDeposit(d) {
    if (!root.isConnected || d !== latestDeposit || !waitingForReceipt(d)) return;
    const next = { ...d };
    try {
      if (d.phase === 'submitted') {
        sourceRpc ??= receiptProvider(source);
        const receipt = await sourceRpc.send('eth_getTransactionReceipt', [d.hash]);
        if (receipt?.status === '0x0') next.phase = 'failed';
        if (receipt?.status === '0x1') {
          try { next.childHash = elysiumDepositHash(receipt, d.address, d.amount); next.phase = 'pending'; }
          catch { next.phase = 'unknown'; }
        }
      }
      if (next.phase === 'pending') {
        destinationRpc ??= receiptProvider(destination);
        const receipt = await destinationRpc.send('eth_getTransactionReceipt', [next.childHash]);
        if (receipt?.status === '0x1') next.phase = 'delivered';
      }
    } catch { /* A temporary RPC failure cannot establish a transfer outcome. */ }
    if (!root.isConnected || d !== latestDeposit) return;
    if (next.phase !== d.phase) {
      latestDeposit = next;
      saveHypeDeposit(next);
    }
    drawDeposit();
    if (waitingForReceipt(next)) {
      const tracked = latestDeposit;
      trackingTimer = setTimeout(() => trackDeposit(tracked), waitedForSource(tracked) ? 15_000 : 5000);
    }
  }

  amountInput.addEventListener('input', () => {
    const id = ++revision;
    clearTimeout(timer);
    quoteReady = false;
    gas.textContent = '—';
    received.textContent = '—';
    error.textContent = '';
    try { amount = parseEther(amountInput.value.trim().replace(',', '.')); } catch { amount = null; }
    updateButton();
    if (!amount || amount <= 0n) return;
    received.textContent = `${formatEther(amount)} HYPE`;
    const value = amount;
    timer = setTimeout(async () => {
      if (!activeWallet()) return;
      try {
        const quote = await quoteHypeDeposit(w.provider, address, value);
        if (id !== revision || !activeWallet()) return;
        gas.textContent = `${formatEther(quote.gasFee)} HYPE`;
        quoteReady = true;
      } catch (e) { if (id === revision && activeWallet()) error.textContent = errorText(e); }
      updateButton();
    }, 350);
  });

  submit.addEventListener('click', async () => {
    if (blocked() || !activeWallet()) return;
    sending = true;
    amountInput.disabled = true;
    drawBalance();
    updateButton();
    error.textContent = '';
    submit.textContent = 'Review in your wallet…';
    try {
      await w.checkNetwork();
      const value = amount;
      const { transaction } = await quoteHypeDeposit(w.provider, address, value);
      await w.checkNetwork();
      if (!activeWallet()) throw new Error('Reconnect the original wallet on HyperEVM and try again.');
      const sent = await w.signer.sendTransaction(transaction);
      latestDeposit = { hash: sent.hash, amount: value, address, phase: 'submitted', submittedAt: Date.now() };
      saveHypeDeposit(latestDeposit);
      clearTimeout(trackingTimer);
      amountInput.value = '';
      received.textContent = '—';
      gas.textContent = '—';
      quoteReady = false;
      drawDeposit();
      trackDeposit(latestDeposit);
    } catch (e) { error.textContent = errorText(e); }
    finally { sending = false; amountInput.disabled = !connected; submit.textContent = 'Bridge HYPE'; updateButton(); loadBalance(); }
  });

  const root = h('div.swap-card.tk-card',
    h('div.pay-box', h('div.swap-card-top', h('label', { for: amountInput.id }, 'Send HYPE'), chainLabel(source.key, source.name)), amountInput,
      h('div.swap-card-top', balanceHint), connected ? portions : null),
    flip,
    h('div.receive', h('div.swap-card-top', h('span', 'Receive HYPE'), chainLabel(destination.key, destination.name)), h('div.swap-receive-row', received)),
    h('div.trade-meta', h('span', 'HyperEVM gas estimate'), gas),
    h('p.small.muted', address ? `Receives at ${short(address)} on Elysium. Gas is paid separately on HyperEVM.` : 'Connect a wallet on HyperEVM. The same address receives HYPE on Elysium.'),
    connected ? submit : ctx.walletButtons(source, { onError: e => { error.textContent = errorText(e); } }),
    error, status, links);
  drawDeposit();
  drawBalance();
  if (connected) queueMicrotask(loadBalance);
  if (waitingForReceipt(latestDeposit)) queueMicrotask(() => trackDeposit(latestDeposit));
  return root;
}

// ---- Elysium -> HyperEVM through Relay (minutes, for a fee) -------------------------------------------------------
const withdrawKey = address => `elpida:elysium-relay:${address.toLowerCase()}`;
const withdrawPhases = new Set(['submitted', 'pending', 'delivered', 'refunded', 'failed']);
export function readRelayWithdraw(address, session = storage) {
  if (!addressPattern.test(address ?? '')) return null;
  const r = session.get(withdrawKey(address));
  if (!r || !same(r.address, address) || !hashPattern.test(r.hash) || !hashPattern.test(r.requestId) || !withdrawPhases.has(r.phase)
    || !/^[1-9][0-9]{0,77}$/.test(r.amount ?? '') || !Number.isSafeInteger(r.submittedAt) || (r.destinationHash && !hashPattern.test(r.destinationHash))) return null;
  return { ...r, amount: BigInt(r.amount) };
}
export function saveRelayWithdraw(w, session = storage) { session.set(withdrawKey(w.address), { ...w, amount: w.amount.toString() }); }
const withdrawWaiting = w => !!w && (w.phase === 'submitted' || w.phase === 'pending');

function renderRelayWithdraw(ctx, source, destination, flip, fetchFn = (...a) => fetch(...a)) {
  const w = ctx.wallet;
  const address = addressPattern.test(w?.address ?? '') ? w.address : null;
  const connected = !!w?.signer && !!address && w.net.key === source.key;
  const status = h('p.small.muted', { role: 'status' });
  const links = h('div.bridge-links');
  const error = h('p.error-text', { role: 'alert' });
  const amountInput = h('input.input.swap-amount#hype-relay-amount', { inputmode: 'decimal', placeholder: '0.00', autocomplete: 'off', disabled: !connected });
  const received = h('strong', '—'), fee = h('strong', '—'), eta = h('strong', '—');
  const submit = h('button.btn.btn-block.btn-lg.btn-buy', { type: 'button', disabled: true }, 'Bridge HYPE');
  const balanceHint = h('span.hint');
  let balance = null, quote = null, amount = null, revision = 0, sending = false, timer, pollTimer, reserve = RELAY_GAS_RESERVE;
  // The quote's own gas need (gas limit x max fee) must fit beside the amount, or the wallet would show a failing send.
  const gasShort = q => {
    if (q.gasFee && q.gasFee * 2n > reserve) reserve = q.gasFee * 2n;
    return balance != null && q.gasFee != null && amount != null && amount + q.gasFee > balance;
  };
  const gasMessage = q => `Leave about ${hypeText(q.gasFee * 2n)} HYPE on Elysium for gas. Use Max or a smaller amount.`;
  let latest = readRelayWithdraw(address);
  const activeWallet = () => root.isConnected && ctx.wallet === w && w.net.key === source.key && same(w.address, address);
  const updateButton = () => { submit.disabled = !connected || sending || !quote || withdrawWaiting(latest); };
  const portions = h('div.swap-portions', BRIDGE_PORTIONS.map(p => h('button.btn.btn-ghost.btn-sm', {
    type: 'button', disabled: true, 'aria-label': p === 100 ? 'Bridge the maximum, keeping HYPE for gas' : `Bridge ${p}% of your HYPE`,
    on: { click: () => {
      if (balance == null || sending) return;
      const v = bridgePortion(balance, p, reserve);
      amountInput.value = v > 0n ? shortHype(v) : '';
      amountInput.dispatchEvent(new Event('input'));
      if (v <= 0n) error.textContent = 'Not enough HYPE on Elysium after keeping some for gas.';
    } },
  }, p === 100 ? 'Max' : `${p}%`)));
  const drawBalance = () => {
    balanceHint.textContent = balance == null ? '' : `Balance: ${shortHype(balance)} HYPE`;
    for (const b of portions.children) b.disabled = !connected || sending || balance == null || bridgePortion(balance, 25, reserve) <= 0n;
  };
  async function loadBalance() {
    if (!connected) return;
    try { const b = await w.provider.getBalance(address); if (activeWallet()) balance = b; } catch { /* typing still works */ }
    drawBalance();
  }
  const explorerLink = (net, hash, label) => h('a', { href: `${net.explorer}/tx/${hash}`, target: '_blank', rel: 'noopener noreferrer' }, label);
  function drawWithdraw() {
    if (!latest) return;
    status.textContent = {
      submitted: 'Sent on Elysium. Waiting for Relay.',
      pending: 'Relay is sending your HYPE on HyperEVM.',
      delivered: `${hypeText(latest.received ? BigInt(latest.received) : latest.amount)} HYPE arrived on HyperEVM.`,
      refunded: 'Relay could not fill this transfer and refunded your HYPE on Elysium.',
      failed: 'The transfer failed. Check the Elysium transaction below.',
    }[latest.phase];
    links.replaceChildren(explorerLink(source, latest.hash, 'View on Elysium'),
      ...(latest.destinationHash ? [explorerLink(destination, latest.destinationHash, 'View on HyperEVM')] : []));
    updateButton();
  }
  async function track(t) {
    if (!root.isConnected || t !== latest || !withdrawWaiting(t)) return;
    const next = { ...t };
    try {
      const s = await relayStatus(fetchFn, t.requestId);
      next.phase = s.phase === 'pending' ? 'pending' : s.phase;
      if (s.destinationHash) next.destinationHash = s.destinationHash;
    } catch { /* Relay unreachable; keep waiting */ }
    // Give up on live polling after an hour; the links stay so the user can check.
    if (withdrawWaiting(next) && Date.now() - t.submittedAt > 3_600_000) next.phase = 'failed';
    if (!root.isConnected || t !== latest) return;
    if (next.phase !== t.phase || next.destinationHash !== t.destinationHash) { latest = next; saveRelayWithdraw(next); }
    drawWithdraw();
    if (withdrawWaiting(latest)) { const tracked = latest; pollTimer = setTimeout(() => track(tracked), 4000); }
    else if (latest.phase === 'delivered') loadBalance();
  }

  amountInput.addEventListener('input', () => {
    const id = ++revision;
    clearTimeout(timer);
    quote = null; received.textContent = '—'; fee.textContent = '—'; eta.textContent = '—'; error.textContent = '';
    try { amount = parseEther(amountInput.value.trim().replace(',', '.')); } catch { amount = null; }
    updateButton();
    if (!amount || amount <= 0n) return;
    if (balance != null && amount >= balance) { error.textContent = 'Leave some HYPE on Elysium for network gas.'; return; }
    const value = amount;
    received.textContent = 'Getting a quote…';
    timer = setTimeout(async () => {
      if (!activeWallet()) return;
      try {
        const q = await quoteRelayWithdraw(fetchFn, ctx.api, { address, amount: value });
        if (id !== revision || !activeWallet()) return;
        if (gasShort(q)) { received.textContent = '—'; error.textContent = gasMessage(q); updateButton(); return; }
        quote = q;
        received.textContent = `${hypeText(q.out)} HYPE`;
        fee.textContent = `${hypeText(q.fee)} HYPE`;
        eta.textContent = relayEta(q.seconds);
      } catch (e) { if (id === revision && activeWallet()) { received.textContent = '—'; error.textContent = errorText(e); } }
      updateButton();
    }, 450);
  });

  submit.addEventListener('click', async () => {
    if (submit.disabled || !activeWallet()) return;
    sending = true; amountInput.disabled = true; drawBalance(); updateButton(); error.textContent = '';
    submit.textContent = 'Review in your wallet…';
    try {
      await w.checkNetwork();
      const value = amount;
      // A fresh quote right before signing; the one on screen may be stale.
      const q = await quoteRelayWithdraw(fetchFn, ctx.api, { address, amount: value });
      if (gasShort(q)) throw new Error(gasMessage(q));
      await w.checkNetwork();
      if (!activeWallet()) throw new Error('Reconnect the original wallet on Elysium and try again.');
      const sent = await w.signer.sendTransaction(q.transaction);
      latest = { hash: sent.hash, requestId: q.requestId, amount: value, received: q.out.toString(), address, phase: 'submitted', submittedAt: Date.now() };
      saveRelayWithdraw(latest);
      clearTimeout(pollTimer);
      amountInput.value = ''; received.textContent = '—'; fee.textContent = '—'; eta.textContent = '—'; quote = null;
      drawWithdraw();
      track(latest);
    } catch (e) { error.textContent = errorText(e); }
    finally { sending = false; amountInput.disabled = !connected; submit.textContent = 'Bridge HYPE'; updateButton(); loadBalance(); }
  });

  const root = h('div.swap-card.tk-card',
    h('div.pay-box', h('div.swap-card-top', h('label', { for: amountInput.id }, 'Send HYPE'), chainLabel(source.key, source.name)), amountInput,
      h('div.swap-card-top', balanceHint), connected ? portions : null),
    flip,
    h('div.receive', h('div.swap-card-top', h('span', 'Receive HYPE'), chainLabel(destination.key, destination.name)), h('div.swap-receive-row', received)),
    h('div.trade-meta', h('span', 'Relay fee'), fee),
    h('div.trade-meta', h('span', 'Arrives in'), eta),
    h('p.small.muted', address
      ? `Receives at ${short(address)} on HyperEVM. Filled by Relay in minutes for a fee, instead of Elysium's ~5.5-day official withdrawal.`
      : 'Connect a wallet on Elysium. The same address receives HYPE on HyperEVM.'),
    connected ? submit : ctx.walletButtons(source, { onError: e => { error.textContent = errorText(e); } }),
    error, status, links);
  drawWithdraw();
  drawBalance();
  if (connected) queueMicrotask(loadBalance);
  if (withdrawWaiting(latest)) queueMicrotask(() => track(latest));
  return root;
}

// Malik, 30 Nov: both directions in one panel; the arrow between the boxes flips it.
const directionKey = 'elpida:hype-bridge-direction';
export function renderHypeBridge(ctx, hyper, elysium, options = {}) {
  const saved = storage.get(directionKey);
  let reverse = saved === 'reverse' || (saved !== 'forward' && ctx.wallet?.net?.key === elysium.key);
  const holder = h('div.hype-bridge');
  const draw = () => {
    const flip = h('button.swap-direction.swap-flip', {
      type: 'button', title: 'Switch direction', 'aria-label': reverse ? 'Switch to HyperEVM to Elysium' : 'Switch to Elysium to HyperEVM',
      on: { click: () => { reverse = !reverse; storage.set(directionKey, reverse ? 'reverse' : 'forward'); draw(); } },
    }, icon('arrow-down-up', 'icon-sm'));
    holder.replaceChildren(reverse ? renderRelayWithdraw(ctx, elysium, hyper, flip, options.fetch) : renderHypeDeposit(ctx, hyper, elysium, flip));
  };
  draw();
  return holder;
}
