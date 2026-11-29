// Public CCIP rehearsal with synthetic prices. The RPC endpoints and chain IDs are testnet-only.
import assert from 'node:assert/strict';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Contract, ContractFactory, formatEther, formatUnits, getAddress, getCreateAddress, JsonRpcProvider, Wallet } from 'ethers';
import { compileV4 } from './compile-v4.mjs';
import { askHidden, deployerKey } from './v2-mainnet-deploy.mjs';

const BNB = { chainId: 97, name: 'BNB Testnet', currency: 'tBNB', selector: 13264668187771770619n,
  rpc: 'https://bsc-testnet-rpc.publicnode.com', router: '0xE1053aE1857476f36A3C62580FF9b016E8EE8F6f' };
const HYPER = { chainId: 998, name: 'HyperEVM Testnet', currency: 'test HYPE', selector: 4286062357653186312n,
  rpc: 'https://rpc.hyperliquid-testnet.xyz/evm', router: '0xC1bfda59F0D6dD9f7D0A24c5a7AAfED3945A8ed6' };
const RECORD = fileURLToPath(new URL('../local-data/nvdaon-ccip-public-testnet.json', import.meta.url));
const PRICE = 15_000_000_000n;
const SHARES = 1_002_000_000_000_000_000n;
const STATUS_AGE = 1800;
const DELIVERY_GAS = 180_000;
const ROUTER_ABI = [
  'function isChainSupported(uint64) view returns (bool)',
  'function getOffRamps() view returns ((uint64 sourceChainSelector,address offRamp)[])',
];
const RECEIVER_ABI = [
  'function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)',
  'event ObservationReceived(bytes32 indexed messageId, uint80 indexed roundId, uint256 checkedAt, bool paused)',
];

function provider(network) {
  return new JsonRpcProvider(network.rpc, network.chainId, { staticNetwork: true, cacheTimeout: -1 });
}

async function preflight(bnb, hyper, accounts) {
  await Promise.all([[bnb, BNB], [hyper, HYPER]].map(async ([client, network]) => {
    assert.equal(BigInt(await client.send('eth_chainId', [])), BigInt(network.chainId), `${network.name} chain ID`);
  }));
  const sourceRouter = new Contract(BNB.router, ROUTER_ABI, bnb);
  const targetRouter = new Contract(HYPER.router, ROUTER_ABI, hyper);
  const [supported, offRamps, sourceBalance, targetBalance] = await Promise.all([
    sourceRouter.isChainSupported(HYPER.selector), targetRouter.getOffRamps(),
    bnb.getBalance(accounts.bnb), hyper.getBalance(accounts.hyper),
  ]);
  assert.ok(supported && offRamps.some(ramp => ramp.sourceChainSelector === BNB.selector), 'Verify the CCIP testnet lane');
  console.log(`${BNB.name}: ${accounts.bnb} holds ${formatEther(sourceBalance)} ${BNB.currency}`);
  console.log(`${HYPER.name}: ${accounts.hyper} holds ${formatEther(targetBalance)} ${HYPER.currency}`);
  return { sourceBalance, targetBalance };
}

async function readRecord() {
  try { return JSON.parse(await readFile(RECORD, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function save(record) {
  await mkdir(dirname(RECORD), { recursive: true });
  await writeFile(`${RECORD}.tmp`, JSON.stringify(record, null, 2) + '\n');
  await rename(`${RECORD}.tmp`, RECORD);
}

async function receiptFor(signer, txHash, label) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const receipt = await signer.provider.getTransactionReceipt(txHash);
    if (receipt) {
      assert.equal(receipt.status, 1, `${label} reverted (${txHash})`);
      return receipt;
    }
    await wait(1000);
  }
  throw new Error(`${label} is pending. Run deploy again with the same wallets to resume.`);
}

async function verifyDelivery(hyper, record) {
  assert.ok(record?.publication && record?.receiver && record?.messageId, 'Run deploy to publish a test round first.');
  assert.equal(BigInt(await hyper.send('eth_chainId', [])), BigInt(HYPER.chainId));
  console.log(`CCIP message: https://ccip.chain.link/msg/${record.messageId}`);
  const response = await fetch(`https://api.ccip.chain.link/v2/messages/${record.messageId}`, { signal: AbortSignal.timeout(10_000) });
  if (response.status === 404) {
    console.log('CCIP is still indexing the publication. Run status again after it appears.');
    return;
  }
  if (!response.ok) throw new Error(`CCIP Explorer returned HTTP ${response.status}.`);
  const message = await response.json();
  assert.equal(String(message.sourceNetworkInfo?.chainId), String(BNB.chainId), 'Message source testnet');
  assert.equal(String(message.destNetworkInfo?.chainId), String(HYPER.chainId), 'Message destination testnet');
  assert.equal(message.sendTransactionHash, record.publication, 'Original publication hash');
  if (message.status !== 'SUCCESS') {
    console.log(`CCIP delivery status: ${message.status}`);
    if (message.status === 'FAILED') process.exitCode = 1;
    return;
  }
  const receipt = await hyper.getTransactionReceipt(message.receiptTransactionHash);
  assert.equal(receipt?.status, 1, 'Successful HyperEVM Testnet delivery receipt');
  const receiver = new Contract(record.receiver, RECEIVER_ABI, hyper);
  const accepted = receipt.logs.filter(log => log.address === receiver.target)
    .map(log => receiver.interface.parseLog(log)).find(event => event?.name === 'ObservationReceived');
  assert.equal(accepted?.args.messageId, record.messageId, 'Receiver accepted the original message');
  assert.equal(accepted.args.checkedAt.toString(), record.checkedAt, 'Expected issuer observation');
  const round = await receiver.latestRoundData({ blockTag: receipt.blockNumber });
  assert.deepEqual(Array.from(round, String), record.round, 'All five observed source round fields must match');
  record.delivery = receipt.hash;
  await save(record);
  console.log(`HyperEVM Testnet delivery: ${receipt.hash}`);
  console.log(`Delivered synthetic price: ${formatUnits(round[1], 8)} USD. All five round fields match.`);
}

async function deploy(bnb, hyper, accounts, existing) {
  const { sourceBalance, targetBalance } = await preflight(bnb, hyper, accounts);
  if (existing) assert.deepEqual(accounts, existing.accounts, 'Resume with the same test wallets');
  if (existing?.publication) return verifyDelivery(hyper, existing);
  if (!sourceBalance || !targetBalance) throw new Error('Both test wallets need test gas before deployment.');
  if (!process.stdin.isTTY) throw new Error('Run deploy in your terminal so the test wallet key prompts stay hidden.');
  const record = existing ?? { accounts, transactions: {} };
  const source = new Wallet(deployerKey(await askHidden('BNB Testnet wallet key (hidden): ')), bnb);
  assert.equal(source.address, accounts.bnb, 'BNB Testnet wallet address');
  const target = new Wallet(deployerKey(await askHidden('HyperEVM Testnet wallet key (hidden): ')), hyper);
  assert.equal(target.address, accounts.hyper, 'HyperEVM Testnet wallet address');
  const artifacts = compileV4({ includeMocks: true });
  const artifact = name => Object.values(artifacts).find(contracts => contracts[name])[name];

  const send = async (label, signer, tx) => {
    let txHash = record.transactions[label];
    if (!txHash) {
      txHash = (await signer.sendTransaction(await tx())).hash;
      record.transactions[label] = txHash;
      await save(record);
    }
    console.log(`${label}: ${txHash}`);
    return receiptFor(signer, txHash, label);
  };
  const deployContract = async (label, signer, name, args = [], expectedNonce) => {
    const { abi, evm } = artifact(name);
    const factory = new ContractFactory(abi, evm.bytecode.object, signer);
    const receipt = await send(label, signer, async () => ({ ...await factory.getDeployTransaction(...args), nonce: expectedNonce }));
    assert.ok(receipt.contractAddress, `Missing ${label} deployment address`);
    return new Contract(receipt.contractAddress, abi, signer);
  };

  const baseToken = await deployContract('synthetic BNB token', source, 'MockIssuerStock');
  const shareOracle = await deployContract('synthetic shares oracle', source, 'MockSharesOracle');
  await send('set synthetic multiplier', source, () => shareOracle.set.populateTransaction(baseToken.target, SHARES, false));
  const marketFeed = await deployContract('synthetic share price', source, 'MockUsdFeed', [PRICE]);
  const adapter = await deployContract('synthetic NVDAon adapter', source, 'ElpidaOndoStockFeed',
    [marketFeed.target, shareOracle.target, baseToken.target, 'Synthetic NVDAon / USD (test only)']);
  const targetToken = await deployContract('synthetic HyperEVM token', target, 'MockIssuerStock');

  if (record.publisherNonce == null) {
    record.publisherNonce = await bnb.getTransactionCount(source.address, 'pending');
    await save(record);
  }
  const publisherAddress = getCreateAddress({ from: source.address, nonce: record.publisherNonce });
  const receiver = await deployContract('test price receiver', target, 'ElpidaHyperevmNvdaonUsdFeed',
    [targetToken.target, HYPER.router, BNB.selector, publisherAddress, STATUS_AGE]);
  if (!record.transactions['test price publisher']) {
    assert.equal(await bnb.getTransactionCount(source.address, 'pending'), record.publisherNonce,
      'The BNB wallet nonce reserved for the publisher changed');
  }
  const publisher = await deployContract('test price publisher', source, 'ElpidaNvdaonUsdPublisher',
    [adapter.target, BNB.router, HYPER.selector, receiver.target, DELIVERY_GAS], record.publisherNonce);
  assert.equal(publisher.target, publisherAddress, 'Receiver is bound to the deployed publisher');

  const sent = await send('publish synthetic test round', source, async () => {
    const fee = await publisher.quoteFee();
    console.log(`Quoted CCIP fee: ${formatEther(fee)} tBNB before transaction gas`);
    return publisher.relay.populateTransaction({ value: fee + fee / 5n });
  });
  const [observation] = sent.logs.filter(log => log.address === publisher.target)
    .map(log => publisher.interface.parseLog(log)).filter(log => log?.name === 'ObservationSent');
  assert.ok(observation && !observation.args.paused, 'Expected a price publication');
  record.publication = sent.hash;
  record.receiver = receiver.target;
  record.messageId = observation.args.messageId;
  record.checkedAt = observation.args.checkedAt.toString();
  record.round = Array.from(await adapter.latestRoundData({ blockTag: sent.blockNumber }), String);
  await save(record);
  console.log(`Receipt record: ${RECORD}`);
  await verifyDelivery(hyper, record);
}

const [command, bnbAddress, hyperAddress] = process.argv.slice(2);
const bnb = provider(BNB);
const hyper = provider(HYPER);
try {
  if (command === 'status') await verifyDelivery(hyper, await readRecord());
  else if ((command === 'check' || command === 'deploy') && bnbAddress && hyperAddress) {
    const accounts = { bnb: getAddress(bnbAddress), hyper: getAddress(hyperAddress) };
    assert.notEqual(accounts.bnb, accounts.hyper, 'Use distinct test wallets on BNB and HyperEVM');
    if (command === 'check') await preflight(bnb, hyper, accounts);
    else await deploy(bnb, hyper, accounts, await readRecord());
  } else {
    console.log('Usage: node scripts/nvdaon-ccip-testnet.mjs check|deploy <BNB-test-wallet> <HyperEVM-test-wallet>');
    console.log('       node scripts/nvdaon-ccip-testnet.mjs status');
    process.exitCode = 2;
  }
} catch (error) {
  console.error(error.shortMessage ?? error.message);
  process.exitCode = 1;
} finally {
  bnb.destroy();
  hyper.destroy();
}
