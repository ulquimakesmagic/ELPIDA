// Rehearse against the real contracts on two local Anvil forks. The configured public RPCs only provide fork state.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { AbiCoder, Contract, ContractFactory, formatEther, formatUnits, getCreateAddress, JsonRpcProvider, toBeHex } from 'ethers';
import { compileV4 } from './compile-v4.mjs';

const BNB_RPC = 'https://bsc-dataseed.bnbchain.org';
const HYPEREVM_RPC = 'https://rpc.hyperliquid.xyz/evm';
const SOURCE_SELECTOR = 11344663589394136015n;
const DEST_SELECTOR = 2442541497099098535n;
const SOURCE_ROUTER = '0x34B03Cb9086d7D758AC55af71584F81A598759FE';
const DEST_ROUTER = '0x13b3332b66389B1467CA6eBd6fa79775CCeF65ec';
const NVDAON = '0xB989ad9b91886b1Aaed8DaADb26F028b29b40945';
const RECEIVE_GAS = 180_000;
const MAX_STATUS_AGE = 1800;
const MAX_PRICE_AGE = 4 * 86400;
const abi = AbiCoder.defaultAbiCoder();
const publicFactory = JSON.parse(await readFile(new URL('../deployments/hyperevm-mainnet-v23.json', import.meta.url))).contracts.factory;
const list = JSON.parse(await readFile(new URL('../config/stocks/bnb-mainnet.json', import.meta.url)));
const sourceAsset = list.stocks.find(asset => asset.symbol === 'NVDAon');
const artifacts = compileV4();
const artifact = name => Object.values(artifacts).find(contracts => contracts[name])[name];

async function freePort() {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  return port;
}

const forks = [];
async function fork(rpc, chain) {
  const port = await freePort();
  const child = spawn(process.env.ELPIDA_ANVIL_BIN || 'anvil', [
    '--host', '127.0.0.1', '--port', String(port), '--fork-url', rpc, '--hardfork', 'cancun', '--silent',
  ], { windowsHide: true, stdio: 'ignore' });
  const provider = new JsonRpcProvider(`http://127.0.0.1:${port}`, chain, { staticNetwork: true, cacheTimeout: -1 });
  provider.pollingInterval = 100;
  forks.push({ child, provider });
  let failure;
  child.once('error', error => { failure = error; });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (failure || child.exitCode !== null) throw failure ?? new Error(`Anvil exited on chain ${chain}`);
    try {
      assert.equal(BigInt(await provider.send('eth_chainId', [])), BigInt(chain));
      await provider.send('anvil_nodeInfo', []);
      return provider;
    } catch { await wait(200); }
  }
  throw new Error(`Anvil startup timed out on chain ${chain}`);
}

async function deploy(signer, name, ...args) {
  const { abi: contractAbi, evm } = artifact(name);
  const contract = await new ContractFactory(contractAbi, evm.bytecode.object, signer).deploy(...args);
  await contract.waitForDeployment();
  return contract;
}

async function sendAs(provider, address, to, data) {
  await provider.send('anvil_impersonateAccount', [address]);
  try {
    await provider.send('anvil_setBalance', [address, toBeHex(10n ** 18n)]);
    const tx = await provider.send('eth_sendTransaction', [{ from: address, to, data, gas: toBeHex(500_000) }]);
    for (let attempt = 0; attempt < 20; attempt++) {
      const receipt = await provider.getTransactionReceipt(tx);
      if (receipt) {
        assert.equal(receipt.status, 1);
        return receipt;
      }
      await wait(100);
    }
    throw new Error(`No fork receipt for ${tx}`);
  } finally {
    await provider.send('anvil_stopImpersonatingAccount', [address]);
  }
}

try {
  // Start sequentially so each fork retains a distinct loopback port.
  const bnb = await fork(BNB_RPC, 56);
  const hyper = await fork(HYPEREVM_RPC, 999);
  const [bnbBlock, hyperBlock, sender, receiverDeployer] = await Promise.all([
    bnb.getBlock('latest'), hyper.getBlock('latest'), bnb.getSigner(0), hyper.getSigner(1),
  ]);
  const receiver = getCreateAddress({
    from: receiverDeployer.address, nonce: await hyper.getTransactionCount(receiverDeployer.address),
  });
  const pub = await deploy(sender, 'ElpidaNvdaonUsdPublisher', sourceAsset.feed, SOURCE_ROUTER, DEST_SELECTOR, receiver, RECEIVE_GAS);
  const feed = await deploy(receiverDeployer, 'ElpidaHyperevmNvdaonUsdFeed', NVDAON, DEST_ROUTER, SOURCE_SELECTOR, pub.target, MAX_STATUS_AGE);
  assert.equal(feed.target, receiver);

  const tokenAbi = ['function symbol() view returns(string)', 'function decimals() view returns(uint8)'];
  for (const token of [new Contract(sourceAsset.address, tokenAbi, bnb), new Contract(NVDAON, tokenAbi, hyper)]) {
    assert.equal(await token.symbol(), 'NVDAon');
    assert.equal(await token.decimals(), 18n);
  }

  const sourceRouter = new Contract(SOURCE_ROUTER, ['function getOnRamp(uint64) view returns(address)'], bnb);
  const onRamp = await sourceRouter.getOnRamp(DEST_SELECTOR);
  const source = new Contract(sourceAsset.feed, artifact('ElpidaOndoStockFeed').abi, bnb);
  assert.equal((await source.token()).toLowerCase(), sourceAsset.address.toLowerCase());
  const fee = await pub.quoteFee();
  const sent = await (await pub.relay({ value: fee + fee / 10n })).wait();
  const sentEvent = sent.logs.filter(log => log.address === pub.target)
    .map(log => pub.interface.parseLog(log)).find(log => log?.name === 'ObservationSent');
  assert.ok(sentEvent);
  const { messageId, checkedAt } = sentEvent.args;
  const round = await source.latestRoundData({ blockTag: sent.blockNumber });
  const data = abi.encode(['uint80', 'int256', 'uint256', 'uint256', 'uint80', 'uint256'], [...round, checkedAt]);
  assert.ok(sent.logs.some(log => log.address === onRamp && log.topics.includes(messageId) && log.data.includes(data.slice(2))));

  const destRouter = new Contract(DEST_ROUTER, [
    'function getOffRamps() view returns ((uint64 sourceChainSelector,address offRamp)[])',
    'function routeMessage((bytes32 messageId,uint64 sourceChainSelector,bytes sender,bytes data,(address token,uint256 amount)[] destTokenAmounts),uint16,uint256,address) returns(bool,bytes,uint256)',
  ], hyper);
  const deliveryRamp = (await destRouter.getOffRamps()).find(entry => entry.sourceChainSelector === SOURCE_SELECTOR
    && entry.offRamp.toLowerCase() === '0x99bf17a320a981710f9b53c0c0b27219c1121d8d');
  assert.ok(deliveryRamp, 'BNB CCIP v2 off-ramp is registered on HyperEVM');
  const message = [messageId, SOURCE_SELECTOR, abi.encode(['address'], [pub.target]), data, []];
  const delivery = [message, 5000, RECEIVE_GAS, receiver];
  const deliveryTime = Math.max((await hyper.getBlock('latest')).timestamp + 1, Number(checkedAt) + 565);
  await hyper.send('evm_setNextBlockTimestamp', [deliveryTime]);
  const delivered = await sendAs(hyper, deliveryRamp.offRamp, DEST_ROUTER, destRouter.interface.encodeFunctionData('routeMessage', delivery));
  const observed = delivered.logs.find(log => log.address === feed.target && feed.interface.parseLog(log)?.name === 'ObservationReceived');
  assert.ok(observed, 'CCIP router delivered the observation');
  assert.equal(feed.interface.parseLog(observed).args.messageId, messageId);
  assert.deepEqual([...(await feed.latestRoundData())], [...round]);
  await assert.rejects(feed.ccipReceive.staticCall(message), /UnauthorizedDelivery/);

  const factory = new Contract(publicFactory, artifact('ElpidaV2Factory').abi, hyper);
  const treasury = await factory.treasury();
  assert.equal(await factory.quoteVirtual(NVDAON), 0n);
  await sendAs(hyper, treasury, factory.target, factory.interface.encodeFunctionData('approvePricedQuote', [NVDAON, receiver, MAX_PRICE_AGE]));
  const virtualQuote = await factory.quoteVirtual(NVDAON);
  const numerator = (await factory.startMcapUsd()) * 5n * 10n ** 26n;
  const denominator = 4n * round[1];
  assert.equal(virtualQuote, (numerator + denominator - 1n) / denominator);
  await hyper.send('evm_setNextBlockTimestamp', [Number(checkedAt) + MAX_STATUS_AGE + 1]);
  await hyper.send('evm_mine', []);
  await assert.rejects(factory.quoteVirtual(NVDAON), error => error.data === feed.interface.getError('PriceUnavailable').selector);

  console.log(JSON.stringify({ bnbFork: bnbBlock.number, hyperevmFork: hyperBlock.number, sourceRound: round[0].toString(),
    usdPerNvdaon: formatUnits(round[1], 8), sourceTimestamp: Number(round[3]),
    statusCheckedAt: Number(checkedAt), forkDeliveryInterval: deliveryTime - Number(checkedAt),
    quotedBnb: formatEther(fee), publisherGas: sent.gasUsed.toString(), deliveryGas: delivered.gasUsed.toString(),
    virtualQuoteNvdaon: formatEther(virtualQuote), expiredQuoteRejected: true }, null, 2));
} finally {
  for (const { provider, child } of forks) {
    provider.destroy();
    child.kill();
  }
}
