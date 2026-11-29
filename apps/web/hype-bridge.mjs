import { FetchRequest, Interface, JsonRpcProvider, concat, encodeRlp, formatEther, keccak256, parseEther, stripZerosLeft, toBeHex } from '/vendor/ethers.js';
import { h, icon, errorText, short, storage } from './ui.mjs';
import { chainLabel } from './chain-ui.mjs';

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

export function renderHypeBridge(ctx, source, destination) {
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
    finally { sending = false; amountInput.disabled = !connected; submit.textContent = 'Bridge HYPE'; updateButton(); }
  });

  const root = h('div.swap-card.tk-card',
    h('div.pay-box', h('div.swap-card-top', h('label', { for: amountInput.id }, 'Send HYPE'), chainLabel(source.key, source.name)), amountInput),
    h('div.swap-direction', icon('arrow-down', 'icon-sm')),
    h('div.receive', h('div.swap-card-top', h('span', 'Receive HYPE'), chainLabel(destination.key, destination.name)), h('div.swap-receive-row', received)),
    h('div.trade-meta', h('span', 'HyperEVM gas estimate'), gas),
    h('p.small.muted', address ? `Receives at ${short(address)} on Elysium. Gas is paid separately on HyperEVM.` : 'Connect a wallet on HyperEVM. The same address receives HYPE on Elysium.'),
    connected ? submit : ctx.walletButtons(source, { onError: e => { error.textContent = errorText(e); } }),
    error, status, links);
  drawDeposit();
  if (waitingForReceipt(latestDeposit)) queueMicrotask(() => trackDeposit(latestDeposit));
  return root;
}
