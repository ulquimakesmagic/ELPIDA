// ELPIDA low-cap fixture: a local cancun chain with Uniswap's own v4 PoolManager, the low-cap factory with a mock ETH/USD
// feed and mock USDC, the low-cap hook at a mined CREATE2 address, and the Model 11 router. The treasury and the trader
// airdrop recipient are fresh addresses so their balances start at zero. Local only.
import { network } from 'hardhat';
import { BrowserProvider, Contract, ContractFactory, concat, AbiCoder, ZeroAddress, Wallet, parseEther } from 'ethers';
import { uniswapV4Artifact } from '../../scripts/compile-v4.mjs';
import { v4Art, mined, mineHookSalt, parse } from './v4-fixture.mjs';
import { lowCapTerms, lowCapVirtualQuote } from '../../packages/core/lowcap-economics.mjs';

export { v4Art, mined, parse };
export const ETH_USD = 2500n;
export const TEST_MIN_FEE_BPS = 100;
const hex = s => (s.startsWith('0x') ? s : '0x' + s);

/**
 * `startMcapUsd` / `graduationMcapUsd`: the model's terms (default $3,000 → $30,000). `hookArgs`: overrides the hook's curve
 * arguments to test a mismatch. `launchFeeUsd`: the launch fee in whole dollars (default 0 here so most tests launch for free;
 * the model's own default is $10). `setHook: false` leaves the factory without its hook.
 */
export async function lowCapFixture(t, { startMcapUsd = 3_000, graduationMcapUsd = 30_000, minFeeBps = TEST_MIN_FEE_BPS, requireMetadata = false, launchFeeUsd = 0, hookArgs, wireHook = true } = {}) {
  const connection = await network.create('localCancun');
  const provider = new BrowserProvider(connection.provider, undefined, { cacheTimeout: -1 });
  provider.pollingInterval = 10; t.after(async () => { provider.destroy(); await connection.close(); });
  const signers = await Promise.all([0, 1, 2, 3, 4].map(i => provider.getSigner(i))), addresses = await Promise.all(signers.map(s => s.getAddress()));
  const deploy = async (a, ...args) => { const c = await new ContractFactory(a.abi, a.bytecode ?? a.evm.bytecode.object, signers[0]).deploy(...args); await c.waitForDeployment(); return c; };
  const treasury = addresses[2], owner = signers[2], terms = lowCapTerms({ startMcapUsd, graduationMcapUsd });
  const airdrop = Wallet.createRandom().address;
  const manager = await deploy(uniswapV4Artifact('PoolManager'), addresses[0]);
  const factory = await deploy(v4Art('ElpidaLowCapFactory'), treasury, startMcapUsd, graduationMcapUsd, requireMetadata, launchFeeUsd);
  const usdc = await deploy(v4Art('MockUSDC'));
  const stock = await deploy(v4Art('MockIssuerStock'));
  const feed = await deploy(v4Art('MockUsdFeed'), ETH_USD * 10n ** 8n);
  await mined(factory.connect(owner).configureUsdPricing(feed.target, 86400, usdc.target));
  await mined(factory.connect(owner).approveQuote(usdc.target, lowCapVirtualQuote({ startMcapUsd, graduationMcapUsd }, { quoteUsdE6: 1_000_000n, quoteDecimals: 6 })));
  for (const a of addresses) { await mined(usdc.mint(a, 10_000_000n * 10n ** 6n)); await mined(stock.mint(a, parseEther('1000000'))); }
  const create2 = await deploy(v4Art('ElpidaCreate2Deployer'));
  const hookArt = v4Art('ElpidaLowCapHook');
  const f = { provider, signers, addresses, treasury, owner, airdrop, terms, manager, factory, router: null, feed, usdc, stock, deploy, create2, hookArt, minFeeBps };
  const [virtualToken, saleTicks] = hookArgs ?? [terms.virtualToken, terms.saleTicks];
  const hook = await deployHook(f, { virtualToken, saleTicks });
  if (wireHook) await mined(factory.connect(owner).setHook(hook.target));
  const router = await deploy(v4Art('ElpidaV4Router'), manager.target, hook.target);
  Object.assign(f, { hook, router });
  f.recipient = (l, r) => (r === 'creator' ? l.reward : r === 'treasury' ? treasury : r === 'traderAirdrop' ? airdrop : ZeroAddress);
  f.now = async () => (await provider.getBlock('latest')).timestamp;
  f.advance = async s => { await provider.send('evm_increaseTime', [s]); await provider.send('evm_mine', []); };
  return f;
}

/**
 * Deploys a low-cap hook on the fixture's chain at a mined CREATE2 address (its permission bits) and returns it. The
 * constructor's checks on the curve arguments run here: a bad pair rejects. `factory` is only recorded in the hook.
 */
export async function deployHook(f, { virtualToken, saleTicks, factory = f.factory.target, minFeeBps = f.minFeeBps }) {
  const args = AbiCoder.defaultAbiCoder().encode(['address', 'address', 'address', 'address', 'address', 'address', 'uint256', 'uint256', 'int24'],
    [f.manager.target, factory, f.treasury, f.airdrop, ZeroAddress, ZeroAddress, minFeeBps, virtualToken, saleTicks]);
  const initCode = concat([hex(f.hookArt.evm.bytecode.object), args]);
  const { salt, address } = mineHookSalt(f.create2.target, initCode);
  await mined(f.create2.deploy(initCode, salt));
  return new Contract(address, f.hookArt.abi, f.signers[0]);
}

/** Launches a low-cap token. `pair`: 'native' | 'usdc'. `value` overrides msg.value to test the exact-value rule; `extra` adds to the default value (a native launch fee); `approveUsdc` approves the factory for a USDC launch fee. */
export async function launchLowCap(f, { signer = f.signers[0], pair = 'native', feeBps = 125, firstBuy = 0n, minOut = 0n, name = 'Hope', symbol = 'HOPE', reward, uri = '', inUsdc = false, value, extra = 0n, approveUsdc = 0n } = {}) {
  const quote = pair === 'usdc' ? f.usdc : null, asset = quote ? quote.target : ZeroAddress;
  reward ??= Wallet.createRandom().address;
  if (quote && firstBuy > 0n) await mined(quote.connect(signer).approve(f.factory.target, firstBuy));
  if (approveUsdc > 0n) await mined(f.usdc.connect(signer).approve(f.factory.target, approveUsdc));
  const receipt = await mined(f.factory.connect(signer).launch(name, symbol, asset, feeBps, firstBuy, minOut, reward, uri, inUsdc, { value: value ?? ((quote ? 0n : firstBuy) + extra) }));
  const [ev] = parse(f.factory, receipt, 'Launched'), [launched] = parse(f.hook, receipt, 'Launched');
  const token = new Contract(ev.args.token, v4Art('ElpidaV2Token').abi, signer);
  return { receipt, token, quote, asset, reward, key: [asset, ev.args.token, 0, 10, f.hook.target], bought: ev.args.bought, launched: launched.args };
}

/** Buys or sells through the Elpida router (exact input). */
export async function trade(f, l, { signer = f.signers[1], buy, amount }) {
  const to = await signer.getAddress(), deadline = (await f.now()) + 3600;
  if (buy) {
    if (l.quote) await mined(l.quote.connect(signer).approve(f.router.target, amount));
    return mined(f.router.connect(signer).buy(l.token.target, amount, 0n, to, deadline, { value: l.quote ? 0n : amount }));
  }
  await mined(l.token.connect(signer).approve(f.router.target, amount));
  return mined(f.router.connect(signer).sell(l.token.target, amount, 0n, to, deadline));
}
