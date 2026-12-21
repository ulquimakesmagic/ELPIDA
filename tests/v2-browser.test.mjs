// ELPIDA V2 in the browser: the operator deploys the V2 test launchpad with its reward contracts from the page, a creator
// launches with their own fee and a capped first buy, and a trader buys and sells through the router, exactly as the
// site calls them, on a local cancun chain with Uniswap's own PoolManager.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Contract, ContractFactory, Interface, ZeroAddress, formatUnits, parseEther, getAddress } from 'ethers';
import './helpers/browser-modules.mjs';
import { v4Fixture, v4Art, mined, TEST_URI } from './helpers/v4-fixture.mjs';
import { v4Artifacts } from '../apps/api/v4-artifacts.mjs';
import { V2Indexer } from '../packages/indexer/v2-indexer.mjs';
import { V2_MODEL, splitFee } from '../packages/core/v2-economics.mjs';
import { DEFAULT_CROP } from '../apps/web/branding-spec.mjs';

const { deployV2, launchV2, v2LaunchTerms, splitPreview, feeBpsFrom, v2StockPairs, approveV2Stock, claimCreatorSplit, creatorSplitState, creatorStrategyState, identityAllocationState, claimIdentityRow, allocationKind, creatorWalletState, claimV2CreatorFees, creatorEarnings, V2_HOOK_FEES_ABI } = await import('../apps/web/v2-launchpad.mjs');
const { v2Deployment, v4Quote, v4Trade, isV4Token, isV2Token, v4WithdrawFees } = await import('../apps/web/v4-launchpad.mjs');

test('creator allocations treat EIP-7702 accounts as the payout wallet', async () => {
  const address = digit => '0x' + digit.repeat(40);
  const recipient = address('1'), token = address('2'), hook = address('3');
  const net = { mainnet: true, v4: { poolManager: address('4') }, v2: { shared: { factory: address('5'), hook } } };
  const abi = new Interface([...V2_HOOK_FEES_ABI, 'function ledgers(address) view returns(uint256[5] owed,uint128[5] paid)']);
  let walletCode = '0xef0100' + '6'.repeat(40);
  const provider = {
    getCode: async at => { assert.equal(at, recipient); return walletCode; },
    call: async ({ to, data }) => {
      assert.equal(to, hook, 'only the hook should be read for a delegated payout wallet');
      const { name, args } = abi.parseTransaction({ data });
      assert.equal(args[0], token);
      const result = name === 'launchOf' ? [ZeroAddress, recipient, 1, 125, false, 0, 0, 0, 0]
        : [[23n, 0n, 0n, 0n, 0n], [42n, 0n, 0n, 0n, 0n]];
      return abi.encodeFunctionResult(name, result);
    }
  };
  const args = { provider, net, token };
  assert.deepEqual((await creatorWalletState(args)).rows, [
    { kind: 'wallet', wallet: recipient, bps: 10000, claimable: 23n, claimed: 42n }
  ]);
  assert.equal(await allocationKind(args), null);
  assert.equal(await creatorSplitState(args), null);
  assert.equal(await identityAllocationState(args), null);
  assert.equal(await creatorStrategyState(args), null);
  walletCode += '00';
  assert.equal(await creatorWalletState(args), null, 'a longer contract code with this prefix is not a delegation indicator');
});

function browser(t) {
  const store = new Map(), oldStorage = globalThis.localStorage, oldFetch = globalThis.fetch;
  globalThis.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
  const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u === '/api/v4-artifacts') return reply(JSON.parse(JSON.stringify(v4Artifacts())));
    if (u.startsWith('/api/metadata/challenge')) return reply({ id: 'a'.repeat(48), digest: new URL(u, 'http://x').searchParams.get('digest'), difficulty: 1, expires: Date.now() + 60000 });
    if (u === '/api/metadata/stage') {
      store.set('staged', JSON.parse(init.body));
      if (store.has('reject-artwork')) return reply({ error: 'Artwork could not be processed' }, 400);
      return reply({ uri: TEST_URI, storage: 'elpida-hosted', metadata: {} });
    }
    throw new Error('unexpected fetch ' + u);
  };
  t.after(() => { globalThis.localStorage = oldStorage; globalThis.fetch = oldFetch; });
  return store;
}

async function walletFor(f, signer, net) {
  const address = await signer.getAddress(), progress = [];
  return { net, provider: f.provider, signer, address, config: { csrf: 'test' }, progress, onProgress: m => progress.push(m),
    oracle: { available: true, feed: f.feed.target, maxAge: 86400, usdc: f.usdc.target },
    async oraclePrice() { return { usd: 2500, status: 'fresh' }; }, async checkNetwork() {},
    async wait(pending, message) { this.onProgress(message); const tx = await pending; return { tx, receipt: await tx.wait() }; },
    async sendCalls(calls, message) { this.onProgress(message); let last; for (const c of calls) { const tx = await signer.sendTransaction({ to: c.to, data: c.data, value: c.value ?? 0n }); last = { tx, receipt: await tx.wait() }; } return last; } };
}

test('the launch form’s fee helpers', () => {
  assert.equal(feeBpsFrom('1.25'), 125); assert.equal(feeBpsFrom('4'), 400); assert.throws(() => feeBpsFrom('1.255'), /two decimals/);
  const p = splitPreview('1000', 250, 6);
  assert.equal(p.fee, '25.0');
  assert.deepEqual(p.parts.map(x => x.amount), ['7.5', '7.5', '2.5', '2.5', '5.0']);
  assert.deepEqual(splitFee(25_000_000n), { creator: 7_500_000n, traderAirdrop: 7_500_000n, flywheel: 2_500_000n, holderRewards: 2_500_000n, treasury: 5_000_000n });
});

test('operator deploys V2 with its reward contracts from the browser; a creator launches at 2.5%; a trader buys and sells', async t => {
  const store = browser(t), f = await v4Fixture(t), owner = f.signers[2];
  const net = { key: 'base-sepolia', name: 'Local v4', chainId: 31337, nativeCurrency: { symbol: 'ETH' }, v4: { poolManager: f.manager.target, shared: null } };
  const ow = await walletFor(f, owner, net);
  const { record, message } = await deployV2(ow);
  assert.match(message, /v2\.shared/);
  assert.equal(record.model, V2_MODEL); assert.equal(record.minFeeBps, 100);
  for (const k of ['factory', 'hook', 'router', 'airdrop', 'holder', 'flywheel']) assert.match(record[k], /^0x[0-9a-fA-F]{40}$/, k);
  assert.equal(v2Deployment(net).factory, record.factory); assert.equal(v2Deployment(net).pinned, false);
  const hook = new Contract(record.hook, v4Art('ElpidaV2Hook').abi, f.provider), factory = new Contract(record.factory, v4Art('ElpidaV2Factory').abi, f.provider);
  assert.equal((await hook.flywheelVault()).toLowerCase(), record.flywheel.toLowerCase());
  assert.equal(await factory.startMcapUsd(), 50n); assert.equal(await factory.testSized(), true);
  assert.equal((await new Contract(record.flywheel, v4Art('ElpidaV2FlywheelVault').abi, f.provider).router()).toLowerCase(), record.router.toLowerCase());
  assert.equal(Number(await new Contract(record.airdrop, v4Art('ElpidaV2Distributor').abi, f.provider).period()), 0, 'airdrop rounds are calendar months');
  assert.ok(await factory.approvedQuotes(f.usdc.target) === 62_500_000n, 'USDC pair at $50 × 5/4');
  await assert.rejects(deployV2(ow), /already deployed from this browser/);
  assert.ok(![...store.keys()].some(k => k.endsWith(':progress')));
  // The creator: terms, a first buy above 3% refused before anything is sent, then a launch at 2.5%.
  const cw = await walletFor(f, f.signers[0], net);
  const terms = await v2LaunchTerms(cw, { feeBps: 250 });
  assert.equal(terms.minFeeBps, 100); assert.equal(terms.maxFeeBps, 400); assert.equal(terms.firstBuyCapTokens, '30000000.0');
  const tooMuch = (parseEther(terms.maxFirstBuy) * 102n / 100n).toString();
  await assert.rejects(launchV2(cw, { name: 'Hope', symbol: 'hope', feeBps: 250, firstBuy: formatUnits(tooMuch, 18) }), /at most 3% of the supply/);
  await assert.rejects(launchV2(cw, { name: 'Hope', symbol: 'HOPE!', feeBps: 250 }), /1 to 10 letters or digits/);
  await assert.rejects(launchV2(cw, { name: 'Hope', symbol: 'HOPE', feeBps: 401 }), /from 1\.00% to 4\.00%/);
  // A first buy paid in the native coin: only on a pair-asset launch, only where a conversion route exists, before any send.
  const sentBefore = await f.provider.getTransactionCount(cw.address);
  await assert.rejects(launchV2(cw, { name: 'Hope', symbol: 'HOPE', feeBps: 250, firstBuyPayment: 'native', nativeBuy: '0.01' }), /already uses the native coin/);
  await assert.rejects(launchV2(cw, { name: 'Hope', symbol: 'HOPE', feeBps: 250, pair: 'usdc', firstBuyPayment: 'native', nativeBuy: '0.01' }), /no ETH conversion route/);
  assert.equal(await f.provider.getTransactionCount(cw.address), sentBefore, 'nothing was sent');
  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
  const brandingCrop = { image: DEFAULT_CROP, banner: DEFAULT_CROP };
  const artwork = { image, banner: image, brandingCrop };
  store.set('reject-artwork', true);
  await assert.rejects(launchV2(cw, { name: 'Rejected', symbol: 'FAIL', feeBps: 250, pair: 'usdc', firstBuy: '0.01', ...artwork }), /Artwork could not be processed/);
  assert.equal(await f.provider.getTransactionCount(cw.address), sentBefore, 'failed artwork staging never submits a transaction');
  store.delete('reject-artwork');
  const launched = await launchV2(cw, { name: 'Hope', symbol: 'hope', feeBps: 250, firstBuy: terms.maxFirstBuy, description: 'test', ...artwork });
  assert.deepEqual(store.get('staged').brandingCrop, brandingCrop);
  assert.equal(store.get('staged').banner, image);
  assert.equal(launched.feeBps, 250);
  const token = new Contract(launched.token, v4Art('ElpidaV2Token').abi, f.provider);
  assert.equal(await token.symbol(), 'hope', 'tickers are kept as typed');
  const held = await token.balanceOf(cw.address);
  assert.ok(held <= 30_000_000n * 10n ** 18n && held > 29_900_000n * 10n ** 18n, `the maximum first buy takes just under 3% (${formatUnits(held, 18)})`);
  // The site lists it from the V2 index and trades it through the router like a Model 11 token.
  const index = new V2Indexer({ provider: f.provider, factory: record.factory, hook: record.hook, poolManager: f.manager.target, router: record.router, fromBlock: record.block });
  t.after(() => index.close());
  await index.sync();
  const item = { ...index.listings()[0], deploymentModel: V2_MODEL, factory: record.factory };
  assert.equal(isV2Token(item), true); assert.equal(isV4Token(item), true);
  await f.advance(120);
  const bw = await walletFor(f, f.signers[1], net);
  const q = await v4Quote(bw, item, 'buy', '0.02');
  assert.equal(q.feeBps, 250); assert.equal(q.fee, '0.0005'); assert.equal(q.antiSnipeActive, false);
  const before = await token.balanceOf(bw.address);
  await v4Trade(bw, item, 'buy', { amount: '0.02', slippage: '1' });
  assert.equal(formatUnits(await token.balanceOf(bw.address) - before, 18), q.out, 'the quote is the trade');
  await v4Trade(bw, item, 'sell', { amount: formatUnits((await token.balanceOf(bw.address)) / 2n, 18), slippage: '1' });
  await index.sync();
  assert.deepEqual(index.trades(item.address).map(x => x.side).reverse(), ['buy', 'buy', 'sell']);
  // Fees go to the five recipients; the flywheel vault receives its share directly.
  await v4WithdrawFees(bw, item);
  assert.ok(await f.provider.getBalance(record.flywheel) > 0n);
  await assert.rejects(v4Trade(bw, { ...item, factory: '0x0000000000000000000000000000000000000001' }, 'buy', { amount: '0.01' }), /another V2 launchpad/);
  // A token whose creator share goes to one wallet: the Allocations card shows that wallet at 100% with what the hook
  // owes it after each trade (before anyone collects), and "Collect and pay out" pays it (Malik, 14 Nov).
  assert.equal((await creatorWalletState({ provider: f.provider, net, token: item.address })).rows[0].claimable, 0n, 'nothing owed right after a collection');
  await v4Trade(bw, item, 'buy', { amount: '0.01', slippage: '1' });
  const plain = await creatorWalletState({ provider: f.provider, net, token: item.address });
  assert.equal(plain.rows.length, 1); assert.equal(plain.rows[0].bps, 10000); assert.equal(plain.rows[0].wallet, cw.address);
  assert.ok(plain.rows[0].claimable > 0n, 'the creator\'s share shows straight after the trades, before any payout');
  const creatorBefore = await f.provider.getBalance(cw.address), owedBefore = plain.rows[0].claimable;
  await assert.rejects(claimV2CreatorFees(bw, { token: item.address }), /allocated wallet/);
  const receipt = await f.provider.getTransactionReceipt((await claimV2CreatorFees(cw, { token: item.address })).hash);
  assert.equal(await f.provider.getBalance(cw.address) - creatorBefore + receipt.fee, owedBefore, 'collecting pays exactly what the card showed');
  assert.equal((await creatorWalletState({ provider: f.provider, net, token: item.address })).rows[0].claimable, 0n);
  // Lifetime creator fees (the header tag) are what was paid out plus what is waiting; the card shows what was claimed.
  const earned = await creatorEarnings({ provider: f.provider, net, token: item.address });
  assert.equal(earned.owed, 0n); assert.equal(earned.earned, earned.paid);
  assert.equal((await creatorWalletState({ provider: f.provider, net, token: item.address })).rows[0].claimed, earned.paid);
  await v4Trade(bw, item, 'buy', { amount: '0.01', slippage: '1' });
  const after = await creatorEarnings({ provider: f.provider, net, token: item.address });
  assert.ok(after.earned > earned.earned && after.owed > 0n && after.paid === earned.paid, 'a trade raises the lifetime total at once');

  // Creator split: the creator's 30% goes to an ownerless split contract for 3 wallets (50/30/20); each wallet is paid
  // only its share, whoever presses the button; a second launch with the same split reuses the same contract.
  const { art } = await import('./helpers/dex-fixture.mjs'), { Wallet } = await import('ethers');
  const alloc = art('ElpidaCreatorAllocation');
  cw.config.contracts = { creatorAllocation: { abi: alloc.abi, bytecode: '0x' + alloc.evm.bytecode.object } };
  const tw = await walletFor(f, owner, net), third = tw.address;
  const rewardSplit = [{ wallet: cw.address, bps: 5000 }, { wallet: bw.address, bps: 3000 }, { wallet: third, bps: 2000 }];
  await assert.rejects(launchV2(cw, { name: 'Split', symbol: 'SPLIT', feeBps: 300, rewardSplit: [{ wallet: cw.address, bps: 5000 }, { wallet: third, bps: 4000 }] }), /exactly 100%/);
  await assert.rejects(launchV2(cw, { name: 'Split', symbol: 'SPLIT', feeBps: 300, rewardSplit: [{ wallet: cw.address, bps: 5000 }, { wallet: cw.address, bps: 5000 }] }), /appear once/);
  const splitLaunch = await launchV2(cw, { name: 'Split', symbol: 'SPLIT', feeBps: 300, rewardSplit, description: '', image: '' });
  assert.ok(cw.progress.some(m => /Deploy your creator split \(3 wallets\)/.test(m)));
  await index.sync();
  const splitItem = { ...index.listings().find(x => x.address.toLowerCase() === splitLaunch.token.toLowerCase()), deploymentModel: V2_MODEL, factory: record.factory };
  await f.advance(120);
  await v4Trade(bw, splitItem, 'buy', { amount: '0.05', slippage: '1' });
  const owedFirst = await creatorSplitState({ provider: f.provider, net, token: splitItem.address });
  assert.ok(owedFirst.rows[2].claimable > 0n, 'a split wallet sees its share before anyone collects');
  await assert.rejects(claimCreatorSplit(bw, { token: splitItem.address, wallet: third }), /allocated wallet/);
  await claimCreatorSplit(tw, { token: splitItem.address, wallet: third });
  const state = await creatorSplitState({ provider: f.provider, net, token: splitItem.address });
  const paid3 = state.rows[2].claimed;
  assert.equal(paid3, owedFirst.rows[2].claimable, 'the third wallet collected its own share');
  assert.deepEqual(state.rows.map(r => r.bps), [5000, 3000, 2000]);
  assert.equal(state.rows[2].claimable, 0n, 'paid out');
  const [a, b] = state.rows.map(r => r.claimable);
  assert.ok(a > 0n && a * 3000n / 5000n - b <= 1n && paid3 * 5000n / 2000n - a <= 2n, `shares follow 50/30/20 (${a}, ${b}, ${paid3})`);
  await assert.rejects(claimCreatorSplit(bw, { token: splitItem.address, wallet: Wallet.createRandom().address }), /not in this token's creator split/);
  cw.progress.length = 0;
  await launchV2(cw, { name: 'Split two', symbol: 'SPLIT2', feeBps: 300, rewardSplit, description: '', image: '' });
  assert.ok(cw.progress.some(m => /Reusing your creator split/.test(m)), 'the same split is reused');

  // Holder strategy: a vault run by the server keeper, its settings fixed at deployment; the token page reads them back.
  await assert.rejects(launchV2(cw, { name: 'Strat', symbol: 'STRAT', feeBps: 300, rewardStrategy: { mode: 'holders', threshold: '0.01', minimumHolding: '1000' } }), /keeper, which is not running/);
  cw.config.v2Keeper = { address: await f.signers[3].getAddress(), active: true };
  await assert.rejects(launchV2(cw, { name: 'Strat', symbol: 'STRAT', feeBps: 300, rewardStrategy: { mode: 'paired', threshold: '0.01', minimumHolding: '0', rewardAsset: f.usdc.target } }), /There is no swap route between the trading pair and that payout asset/);
  await assert.rejects(launchV2(cw, { name: 'Strat', symbol: 'STRAT', feeBps: 300, rewardStrategy: { mode: 'buyback', threshold: '0.01', minimumHolding: '1000', vestingDays: 30 } }), /no longer offered/);
  const strat = await launchV2(cw, { name: 'Strat', symbol: 'STRAT', feeBps: 300, rewardStrategy: { mode: 'holders', threshold: '0.01', minimumHolding: '1000' }, description: '', image: '' });
  const s = await creatorStrategyState({ provider: f.provider, net, token: strat.token });
  assert.equal(s.mode, 'holders'); assert.equal(s.threshold, parseEther('0.01')); assert.equal(s.minimumHolding, parseEther('1000')); assert.equal(s.vesting, 0); assert.equal(s.roundCount, 0);
  assert.equal(await creatorSplitState({ provider: f.provider, net, token: strat.token }), null, 'a strategy vault is not a split');
  // "Claim fees" on the token page shows for split and allocation tokens only.
  assert.equal(await allocationKind({ provider: f.provider, net, token: splitItem.address }), 'split');
  assert.equal(await allocationKind({ provider: f.provider, net, token: strat.token }), null);

  // Wallet, X and website allocations: X and website shares are held until the owner proves control and the keeper
  // (the verifier) binds the wallet they signed for, which can then claim.
  const { V2Identities } = await import('../apps/api/v2-identities.mjs');
  const verifierSigner = f.signers[3], idOwner = f.signers[1], ownerAddr = await idOwner.getAddress();
  await assert.rejects(launchV2(cw, { name: 'Ids', symbol: 'IDS', feeBps: 300, rewardIdentities: [{ kind: 'wallet', target: '', bps: 5000 }, { kind: 'domain', target: 'not a domain', bps: 5000 }] }), /website domain/);
  const ids = await launchV2(cw, { name: 'Ids', symbol: 'IDS', feeBps: 300, description: '', image: '',
    rewardIdentities: [{ kind: 'wallet', target: '', bps: 5000 }, { kind: 'domain', target: 'Community.org', bps: 3000 }, { kind: 'x', target: '@Elpida_Fun', bps: 1000 },
      { kind: 'github', target: 'https://github.com/Elpida-Labs/Launchpad.git', bps: 500 }, { kind: 'github', target: 'Elpida-Dev', bps: 500 }] });
  await index.sync();
  const idsItem = { ...index.listings().find(x => x.address.toLowerCase() === ids.token.toLowerCase()), deploymentModel: V2_MODEL, factory: record.factory };
  await f.advance(120);
  await v4Trade(bw, idsItem, 'buy', { amount: '0.05', slippage: '1' });
  let st = await identityAllocationState({ provider: f.provider, net, token: ids.token });
  // Fees still in the hook count straight away: nobody has collected yet, and each row already shows its share.
  assert.ok(st.rows.every(r => r.claimable > 0n), 'every row shows its share of fees still in the pool');
  assert.ok(st.rows[0].claimable * 3000n / 5000n - st.rows[1].claimable <= 1n, 'in proportion to the shares');
  assert.deepEqual(st.rows.map(r => [r.kind, r.target, r.bps, r.wallet]), [['wallet', null, 5000, cw.address], ['domain', 'community.org', 3000, null], ['x', 'elpida_fun', 1000, null], ['github', 'elpida-labs/launchpad', 500, null], ['github', 'elpida-dev', 500, null]]);
  await assert.rejects(claimIdentityRow(bw, { token: ids.token, index: 1 }), /held until its owner verifies/);
  await assert.rejects(claimIdentityRow(bw, { token: ids.token, index: 0 }), /allocated wallet/);
  await claimIdentityRow(cw, { token: ids.token, index: 0 });
  // The website owner: a signed claim plus the TXT record.
  let dns = [];
  const xSessions = new Map();
  const x = { enabled: true, sessions: xSessions, begin: claim => { xSessions.set('state-1', claim); return { url: 'https://x.com/i/oauth2/authorize?state=state-1', cookie: 'c' }; },
    complete: async ({ state }) => { const c = xSessions.get(state); xSessions.delete(state); return c; } };
  // GitHub, stubbed: a repository file on the default branch, and an account's public gists.
  const gh = new Map(), asked = [];
  const fetcher = async url => { asked.push(url); const body = gh.get(url); return { ok: body !== undefined, status: body === undefined ? 404 : 200, text: async () => body ?? '' }; };
  const service = new V2Identities({ signerFor: key => (key === net.key ? { signer: verifierSigner, chainId: 31337 } : null), x, dnsResolver: async () => dns, fetcher, githubToken: null });
  const vaultAddr = st.vault;
  await assert.rejects(service.challenge({ network: net.key, vault: vaultAddr, index: 0, wallet: ownerAddr }), /need no verification/);
  const c1 = await service.challenge({ network: net.key, vault: vaultAddr, index: 1, wallet: ownerAddr });
  assert.equal(c1.name, '_elpida.community.org');
  await assert.rejects(service.verifyDomain({ nonce: c1.nonce, signature: await f.signers[2].signMessage(c1.message) }), /does not match/);
  await assert.rejects(service.verifyDomain({ nonce: c1.nonce, signature: await idOwner.signMessage(c1.message) }), /not visible yet/);
  dns = [[c1.txt]];
  await service.verifyDomain({ nonce: c1.nonce, signature: await idOwner.signMessage(c1.message) });
  await assert.rejects(service.challenge({ network: net.key, vault: vaultAddr, index: 1, wallet: ownerAddr }), /already pays a verified wallet/);
  // The X owner: a signed claim, then X sign-in (stubbed here) as that handle.
  const c2 = await service.challenge({ network: net.key, vault: vaultAddr, index: 2, wallet: ownerAddr, token: ids.token });
  const start = service.startX({ nonce: c2.nonce, signature: await idOwner.signMessage(c2.message) });
  assert.match(start.url, /x\.com/); assert.ok(service.owns('state-1'));
  assert.equal(service.backFor('state-1'), `/#/rewards?claim=${getAddress(ids.token)}&network=${net.key}`, 'a failed sign-in still returns to the claim page');
  const done = await service.finishX({ state: 'state-1', code: 'ok', cookie: 'c' });
  assert.equal(done.back, `/#/rewards?claim=${getAddress(ids.token)}&network=${net.key}`, 'X sign-in returns to the claim page');
  assert.equal(done.handle, 'elpida_fun'); assert.equal(getAddress(done.wallet), ownerAddr);
  const { xResultLink } = await import('../apps/api/v2-identities.mjs');
  assert.equal(xResultLink(done.back, { ok: true, handle: done.handle, wallet: done.wallet }), `${done.back}&x=verified&handle=elpida_fun&wallet=${done.wallet}`);
  assert.equal(xResultLink('/#/rewards', { ok: false, reason: 'Sign in to the X profile named <here> & retry' }), '/#/rewards?x=failed&reason=Sign+in+to+the+X+profile+named+%3Chere%3E+%26+retry', 'the reason is encoded, never markup');
  // GitHub repository: elpida-claim.txt with the line, on the default branch (HEAD).
  const c3 = await service.challenge({ network: net.key, vault: vaultAddr, index: 3, wallet: ownerAddr });
  assert.equal(c3.kind, 'github'); assert.equal(c3.file, 'elpida-claim.txt'); assert.equal(c3.url, 'https://github.com/elpida-labs/launchpad');
  await assert.rejects(service.verifyDomain({ nonce: c3.nonce, signature: await idOwner.signMessage(c3.message) }), /GitHub check/);
  const repoFile = 'https://raw.githubusercontent.com/elpida-labs/launchpad/HEAD/elpida-claim.txt';
  await assert.rejects(service.verifyGithub({ nonce: c3.nonce, signature: await idOwner.signMessage(c3.message) }), /not visible on elpida-labs\/launchpad/);
  gh.set(repoFile, 'something else'); await assert.rejects(service.verifyGithub({ nonce: c3.nonce, signature: await idOwner.signMessage(c3.message) }), /not visible/);
  gh.set(repoFile, `# Elpida\n  ${c3.txt}  \n`);
  assert.match((await service.verifyGithub({ nonce: c3.nonce, signature: await idOwner.signMessage(c3.message) })).message, /GitHub elpida-labs\/launchpad verified/);
  // GitHub account: a public gist of that account; a gist of someone else, or a secret gist, does not count.
  const c4 = await service.challenge({ network: net.key, vault: vaultAddr, index: 4, wallet: ownerAddr });
  assert.equal(c4.gist, true); assert.equal(c4.file, undefined);
  const list = 'https://api.github.com/users/elpida-dev/gists?per_page=30', raw = n => `https://gist.githubusercontent.com/elpida-dev/${n}/raw/claim.txt`;
  gh.set(list, JSON.stringify([{ public: true, owner: { login: 'someone-else' }, files: { 'a.txt': { raw_url: raw(1), size: 10 } } }, { public: false, owner: { login: 'Elpida-Dev' }, files: { 'b.txt': { raw_url: raw(2), size: 10 } } }]));
  gh.set(raw(1), c4.txt); gh.set(raw(2), c4.txt);
  await assert.rejects(service.verifyGithub({ nonce: c4.nonce, signature: await idOwner.signMessage(c4.message) }), /No public gist of elpida-dev/);
  gh.set(list, JSON.stringify([{ public: true, owner: { login: 'Elpida-Dev' }, files: { 'c.txt': { raw_url: raw(3), size: 80 }, 'evil.txt': { raw_url: 'https://evil.example/x', size: 1 } } }]));
  gh.set(raw(3), `hello\n${c4.txt}`); gh.set('https://evil.example/x', c4.txt);
  await service.verifyGithub({ nonce: c4.nonce, signature: await idOwner.signMessage(c4.message) });
  assert.ok(!asked.includes('https://evil.example/x'), 'only gist.githubusercontent.com files are read');
  st = await identityAllocationState({ provider: f.provider, net, token: ids.token });
  assert.deepEqual(st.rows.map(r => r.wallet), [cw.address, ownerAddr, ownerAddr, ownerAddr, ownerAddr]);
  assert.equal(await allocationKind({ provider: f.provider, net, token: ids.token }), 'identity');
  await assert.rejects(claimIdentityRow(cw, { token: ids.token, index: 1 }), /allocated wallet/);
  await claimIdentityRow(bw, { token: ids.token, index: 1 });
  // Each row shows what it has already been paid: the wallet and website rows were paid out, the X row was not.
  const paidRows = await identityAllocationState({ provider: f.provider, net, token: ids.token });
  assert.ok(paidRows.rows[0].claimed > 0n && paidRows.rows[1].claimed > 0n, 'paid rows show what they received');
  assert.equal(paidRows.rows[2].claimed, 0n, 'an unpaid row shows nothing claimed');
  assert.equal(paidRows.rows[1].claimed, st.rows[1].claimable, 'the verified website owner collected their own share');
  const e2 = await creatorEarnings({ provider: f.provider, net, token: ids.token });
  const total = paidRows.rows.reduce((a, r) => a + r.claimed + r.claimable, 0n);
  assert.ok(total <= e2.earned && e2.earned - total <= 10n, `claimed plus claimable adds up to the lifetime total (${total} of ${e2.earned})`);
  // Only the verifier can bind; an allocation verified by another server is refused.
  await assert.rejects(new Contract(vaultAddr, v4Art('ElpidaV2IdentityAllocation').abi, bw.signer).bind(2, bw.address));
  const other = new V2Identities({ signerFor: () => ({ signer: f.signers[0], chainId: 31337 }), x, dnsResolver: async () => [] });
  await assert.rejects(other.challenge({ network: net.key, vault: vaultAddr, index: 2, wallet: ownerAddr }), /another server/);
});

test('V2 deploy: a lagging wallet’s reused nonce is asked again; a resumed deploy replaces reward contracts run by the wrong operator; test stocks become V2 pairs', async t => {
  browser(t); const f = await v4Fixture(t), owner = f.signers[2], keeper = await f.signers[3].getAddress();
  const net = { key: 'base-sepolia', name: 'Local v4', chainId: 31337, nativeCurrency: { symbol: 'ETH' }, v4: { poolManager: f.manager.target, shared: null } };
  const ow = await walletFor(f, owner, net), send = owner.sendTransaction.bind(owner);
  let sends = 0, refusedNonce = false;
  owner.sendTransaction = async tx => {
    sends++;
    if (sends === 2 && !refusedNonce) { refusedNonce = true; throw new Error('could not coalesce error (error={ "code": -32000, "message": "nonce too low: next nonce 135, tx nonce 134" })'); }
    if (sends === 5) throw Object.assign(new Error('user rejected action'), { code: 'ACTION_REJECTED' });
    return send(tx);
  };
  // First attempt: no keeper configured (the wallet would run the reward contracts); the operator rejects step 4.
  await assert.rejects(deployV2(ow), /rejected/);
  assert.ok(refusedNonce && ow.progress.some(m => /reused a transaction number/.test(m)), 'the reused nonce was asked again');
  // Second attempt, with the server keeper: the airdrop distributor run by the wallet is replaced.
  const { record } = await deployV2(ow, { keeper });
  owner.sendTransaction = send;
  for (const k of ['airdrop', 'holder', 'flywheel']) assert.equal((await new Contract(record[k], ['function operator() view returns(address)'], f.provider).operator()).toLowerCase(), keeper.toLowerCase(), `${k} is run by the keeper`);
  assert.equal(record.keeper.toLowerCase(), keeper.toLowerCase());
  const hook = new Contract(record.hook, v4Art('ElpidaV2Hook').abi, f.provider);
  assert.equal((await hook.traderAirdropVault()).toLowerCase(), record.airdrop.toLowerCase(), 'the hook pays the new airdrop distributor');
  // A test stock (approved on Model 10 at start × 10/9) becomes a V2 pair at start × 5/4, and a creator launches on it.
  const stock = await new ContractFactory(v4Art('MockIssuerStock').abi, v4Art('MockIssuerStock').evm.bytecode.object, owner).deploy();
  await stock.waitForDeployment();
  const m10 = 55_555_555_555_555_555_555n; // Model 10's virtual quote for this test stock
  const listed = [{ kind: 'xstock', test: true, address: stock.target, symbol: 'mSTK', virtualQuote: m10.toString() }];
  ow.approvedQuotes = listed;
  assert.deepEqual((await v2StockPairs(ow)).map(s => s.approved), [false]);
  await approveV2Stock(ow, { asset: stock.target });
  const factory = new Contract(record.factory, v4Art('ElpidaV2Factory').abi, f.provider);
  assert.equal(await factory.approvedQuotes(stock.target), m10 * 9n / 8n);
  assert.match((await approveV2Stock(ow, { asset: stock.target })).message, /already a V2 pair/);
  const cw = await walletFor(f, f.signers[0], net); cw.approvedQuotes = listed;
  await mined(stock.mint(cw.address, parseEther('10')));
  const launched = await launchV2(cw, { name: 'Stocky', symbol: 'STK', feeBps: 200, pair: 'xstock', quoteAsset: stock.target, firstBuy: '1', description: '', image: '' });
  const token = new Contract(launched.token, v4Art('ElpidaV2Token').abi, f.provider);
  assert.ok(await token.balanceOf(cw.address) > 0n);
  assert.equal((await hook.launchOf(launched.token)).quote.toLowerCase(), stock.target.toLowerCase());
});

test('a test stock listed twice (overlapping pair loads) shows once in the V2 and Model 11 lists', async t => {
  browser(t);
  const stock = { kind: 'xstock', test: true, address: '0x00000000000000000000000000000000000000aa', symbol: 'tAAPLon', virtualQuote: '1' };
  const net = { key: 'base-sepolia', chainId: 999001, v4: { poolManager: '0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408' }, v2: { shared: { factory: '0x0000000000000000000000000000000000000f01', hook: '0x0000000000000000000000000000000000000f02', router: '0x0000000000000000000000000000000000000f03', block: 1 } } };
  const provider = { call: async () => '0x' + '0'.repeat(64) };
  const w = { net, provider, approvedQuotes: [stock, { ...stock, address: stock.address.toUpperCase().replace('0X', '0x') }] };
  assert.equal((await v2StockPairs(w)).length, 1);
});

test('mainnet: the ready V2 record is the launchpad the launch form and operator panel use (19 Nov)', async () => {
  const { v2Deployment } = await import('../apps/web/v4-launchpad.mjs');
  const net = { key: 'base-mainnet', chainId: 8453, mainnet: true, v4: { poolManager: '0x498581fF718922c3f8e6A244956aF099B2652b2b' }, v2: { shared: { factory: '0x29f0D2A8F2DD5B2dF872222f10bE35D6B27aFD71', hook: '0xf53DddE8e792D8645f256ddE71Bb91e16dc7a8cC', router: '0x63Cb3BCbDB6F00302EaD64Bd8D17A614FfBBD4B9', minFeeBps: 100, block: 59162718 } } };
  const d = v2Deployment(net);
  assert.equal(d.factory, net.v2.shared.factory); assert.equal(d.pinned, true); assert.equal(d.poolManager, net.v4.poolManager); assert.equal(d.minFeeBps, 100);
  assert.equal(v2Deployment({ ...net, v2: undefined }), null, 'no record, no launchpad');
});
