// Creator token locks (Malik, 9 December 2026): contracts/evm/v2/ElpidaTokenLock.sol, the token page card
// (apps/web/token-lock.mjs), the per-chain record the site reads (packages/core/token-lock.mjs) and the deploy script.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { network } from 'hardhat';
import { BrowserProvider, ContractFactory, parseEther } from 'ethers';
import './helpers/browser-modules.mjs';
import { v4Art, mined } from './helpers/v4-fixture.mjs';
import { revertsWith, errorSelector } from './helpers/v2-fixture.mjs';
import { tokenLockOf } from '../packages/core/token-lock.mjs';
import { EVM_MAINNETS } from '../packages/core/mainnets.mjs';
import { loadEvmNetworks } from '../apps/api/evm-networks.mjs';
import { chainFor, recordPath, approvalPath, deployLock, lockArtifact } from '../scripts/token-lock-deploy.mjs';

const { lockSummary, lockState, unlockAfter, tokenLockAddress, tokenLockCard, lockTokens, MAX_LOCK_DAYS, LOCK_PRESETS } = await import('../apps/web/token-lock.mjs');
const DAY = 86_400;

async function lockFixture(t) {
  const connection = await network.create('localCancun'), provider = new BrowserProvider(connection.provider, undefined, { cacheTimeout: -1 });
  provider.pollingInterval = 10; t.after(async () => { provider.destroy(); await connection.close(); });
  const signers = await Promise.all([0, 1, 2].map(i => provider.getSigner(i))), [creator, other, third] = signers;
  const deploy = async (name, ...args) => { const a = v4Art(name), c = await new ContractFactory(a.abi, a.evm.bytecode.object, creator).deploy(...args); await c.waitForDeployment(); return c; };
  const lock = await deploy('ElpidaTokenLock'), token = await deploy('MockUSDC'), fee = await deploy('MockFeeToken');
  await mined(token.setDecimals(18));
  for (const t of [token, fee]) await mined(t.mint(await creator.getAddress(), parseEther('1000000')));
  const now = async () => (await provider.getBlock('latest')).timestamp;
  const jump = async to => { await provider.send('evm_setNextBlockTimestamp', [to]); await provider.send('evm_mine', []); };
  return { provider, creator, other, third, lock, token, fee, now, jump, me: await creator.getAddress() };
}

test('a creator locks tokens until a date; nobody can take them early, only the owner withdraws after', async t => {
  const f = await lockFixture(t), { lock, token } = f, amount = parseEther('40000');
  assert.equal(await lock.VERSION(), 1n);
  const until = (await f.now()) + 30 * DAY;
  await mined(token.approve(lock.target, amount));
  const receipt = await mined(lock.lock(token.target, amount, until));
  const ev = receipt.logs.map(l => { try { return lock.interface.parseLog(l); } catch { return null; } }).find(e => e?.name === 'Locked');
  assert.equal(ev.args.id, 0n); assert.equal(ev.args.amount, amount); assert.equal(ev.args.owner, f.me);
  assert.equal(await token.balanceOf(lock.target), amount);
  assert.equal(await lock.lockedAmount(token.target), amount);
  const [ids, rows] = await lock.locksOfToken(token.target);
  assert.deepEqual(ids.map(Number), [0]); assert.equal(rows[0].unlockAt, BigInt(until)); assert.equal(rows[0].withdrawn, false);
  assert.equal((await lock.locksOfOwner(f.me))[0].length, 1);
  // Early: refused for the owner; never allowed for anyone else.
  await revertsWith(lock.withdraw(0n), errorSelector(lock, 'StillLocked'));
  await revertsWith(lock.connect(f.other).withdraw(0n), errorSelector(lock, 'NotOwner'));
  await revertsWith(lock.connect(f.other).extend(0n, until + DAY), errorSelector(lock, 'NotOwner'));
  // Extend: later only.
  await revertsWith(lock.extend(0n, until - DAY), errorSelector(lock, 'BadUnlock'));
  await revertsWith(lock.extend(0n, until), errorSelector(lock, 'BadUnlock'));
  await mined(lock.extend(0n, until + 10 * DAY));
  assert.equal((await lock.lockInfo(0n)).unlockAt, BigInt(until + 10 * DAY));
  await f.jump(until + 1);
  await revertsWith(lock.withdraw(0n), errorSelector(lock, 'StillLocked'));
  await f.jump(until + 10 * DAY);
  const before = await token.balanceOf(f.me);
  await revertsWith(lock.connect(f.other).withdraw(0n), errorSelector(lock, 'NotOwner'));
  await mined(lock.withdraw(0n));
  assert.equal(await token.balanceOf(f.me), before + amount);
  assert.equal(await lock.lockedAmount(token.target), 0n);
  await revertsWith(lock.withdraw(0n), errorSelector(lock, 'AlreadyWithdrawn'));
  await revertsWith(lock.extend(0n, (await f.now()) + DAY), errorSelector(lock, 'AlreadyWithdrawn'));
});

test('lock terms: no zero amount, no past date, at most ten years, no lock id that does not exist', async t => {
  const f = await lockFixture(t), { lock, token } = f, now = await f.now();
  await mined(token.approve(lock.target, parseEther('10')));
  await revertsWith(lock.lock(token.target, 0n, now + DAY), errorSelector(lock, 'ZeroAmount'));
  await revertsWith(lock.lock(token.target, 1n, now - 1), errorSelector(lock, 'BadUnlock'));
  await revertsWith(lock.lock(token.target, 1n, now + 3651 * DAY), errorSelector(lock, 'BadUnlock'));
  await revertsWith(lock.lockInfo(5n), errorSelector(lock, 'NoSuchLock'));
  await revertsWith(lock.withdraw(5n), errorSelector(lock, 'NoSuchLock'));
  // Two owners, one token: each only controls their own lock.
  await mined(token.transfer(await f.other.getAddress(), parseEther('5')));
  await mined(token.connect(f.other).approve(lock.target, parseEther('5')));
  await mined(lock.lock(token.target, parseEther('3'), now + 3650 * DAY - 60));
  await mined(lock.connect(f.other).lock(token.target, parseEther('5'), now + 2 * DAY));
  assert.equal(await lock.lockedAmount(token.target), parseEther('8'));
  assert.equal((await lock.locksOfToken(token.target))[0].length, 2);
  await f.jump(now + 3 * DAY);
  await revertsWith(lock.withdraw(1n), errorSelector(lock, 'NotOwner'));
  await mined(lock.connect(f.other).withdraw(1n));
  assert.equal(await lock.lockedAmount(token.target), parseEther('3'));
});

test('a fee-on-transfer token is recorded at what the lock actually received, and all of it comes back', async t => {
  const f = await lockFixture(t), { lock, fee } = f, until = (await f.now()) + DAY;
  await mined(fee.approve(lock.target, parseEther('100')));
  await mined(lock.lock(fee.target, parseEther('100'), until));
  assert.equal((await lock.lockInfo(0n)).amount, parseEther('99'));
  assert.equal(await fee.balanceOf(lock.target), parseEther('99'));
  await f.jump(until);
  await mined(lock.withdraw(0n));
  assert.equal(await fee.balanceOf(lock.target), 0n);
});

test('the card summary: share of supply still locked, the next unlock date, and each lock\'s state', () => {
  const supply = parseEther('1000000000'), now = 1_000_000;
  const locks = [
    { id: 2, owner: '0xa', amount: parseEther('39884994'), unlockAt: now + 90 * DAY, withdrawn: false },
    { id: 1, owner: '0xa', amount: parseEther('10000000'), unlockAt: now + 10 * DAY, withdrawn: false },
    { id: 0, owner: '0xb', amount: parseEther('5000000'), unlockAt: now - 1, withdrawn: true },
  ];
  const s = lockSummary(locks, supply, now);
  assert.equal(s.count, 2); assert.equal(s.amount, parseEther('49884994')); assert.equal(s.pct, 4.9884); assert.equal(s.nextUnlock, now + 10 * DAY);
  assert.deepEqual(lockSummary([], supply, now), { amount: 0n, pct: 0, count: 0, nextUnlock: null });
  assert.equal(lockState(locks[0], now), 'locked'); assert.equal(lockState({ ...locks[1], unlockAt: now }, now), 'unlocked'); assert.equal(lockState(locks[2], now), 'withdrawn');
  assert.equal(unlockAfter(30, now), now + 30 * DAY);
  assert.throws(() => unlockAfter(0, now), /between 1 day/); assert.throws(() => unlockAfter(MAX_LOCK_DAYS + 1, now), /Nothing was submitted/);
  assert.ok(LOCK_PRESETS.every(p => p.days <= MAX_LOCK_DAYS));
});

test('the card and the lock action only exist on a chain whose lock contract is recorded', async () => {
  const lockAddress = '0x1111111111111111111111111111111111111111';
  assert.equal(tokenLockAddress({ tokenLock: { address: lockAddress } }), lockAddress);
  assert.equal(tokenLockAddress({}), null); assert.equal(tokenLockAddress({ tokenLock: { address: 'nope' } }), null);
  const ctx = { config: { testnets: [{ key: 'robinhood-mainnet', chainId: 4663, rpcUrl: 'https://example.invalid' }] } };
  assert.equal(tokenLockCard(ctx, { address: '0x19C335c4dDEFA2e7a6a85cED0093D1a71307b80D', network: 'robinhood-mainnet' }), null);
  assert.equal(tokenLockCard(ctx, { address: 'So1', network: 'solana-mainnet' }), null);
  const w = { net: { name: 'Robinhood Chain' }, checkNetwork: async () => {} };
  await assert.rejects(lockTokens(w, { token: lockAddress, amount: '1', days: 30 }), /not available on Robinhood Chain yet\. Nothing was submitted/);
});

test('the site reads a chain\'s lock from its record only when it was read back, on the right chain', () => {
  const rh = EVM_MAINNETS.find(n => n.key === 'robinhood-mainnet'), address = '0x2222222222222222222222222222222222222222';
  const good = { chainId: 4663, contracts: { tokenLock: address }, block: 140000000, readBack: 'ok' };
  assert.deepEqual(tokenLockOf(rh, good), { address, block: 140000000 });
  for (const bad of [null, { ...good, chainId: 8453 }, { ...good, readBack: 'pending' }, { ...good, block: 0 }, { ...good, contracts: {} }]) assert.equal(tokenLockOf(rh, bad), null);
  // A chain shows the lock card exactly when its record is in deployments/ (Robinhood from 9 Dec 2026).
  const { networks } = loadEvmNetworks({ env: { ELPIDA_MODE: 'mainnet' } });
  assert.ok(networks.length > 0);
  for (const n of networks) {
    const t = EVM_MAINNETS.find(m => m.key === n.key), file = join(process.cwd(), 'deployments', `${t.planKey}-token-lock.json`);
    let rec = null; try { rec = JSON.parse(readFileSync(file, 'utf8')); } catch { /* none yet */ }
    assert.deepEqual(n.tokenLock ?? null, tokenLockOf(t, rec), n.key);
  }
  assert.equal(networks.find(n => n.key === 'robinhood-mainnet')?.tokenLock?.address, '0x10A67c9A3e7D0Fb4d0AaB2B35e042aDfF94897bD');
  // With a record beside the launchpad files, that chain (and only it) gets its lock.
  const root = mkdtempSync(join(tmpdir(), 'elpida-lock-'));
  try {
    mkdirSync(join(root, 'deployments', 'plans'), { recursive: true });
    for (const name of ['robinhood-mainnet', 'robinhood-mainnet-v23', 'robinhood-mainnet-lowcap']) {
      for (const dir of ['deployments', 'deployments/plans']) {
        try { writeFileSync(join(root, dir, `${name}.json`), readFileSync(join(process.cwd(), dir, `${name}.json`))); } catch { /* not every file exists */ }
      }
    }
    writeFileSync(join(root, 'deployments', 'robinhood-mainnet-token-lock.json'), JSON.stringify(good));
    const out = loadEvmNetworks({ env: { ELPIDA_MODE: 'mainnet' }, root, mainnets: [rh] });
    assert.equal(out.networks.length, 1); assert.deepEqual(out.networks[0].tokenLock, { address, block: 140000000 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the deploy script: known chains only, its own record and approval paths, and a deploy that reads itself back', async t => {
  assert.throws(() => chainFor('solana-mainnet'), /Unknown chain/);
  assert.throws(() => chainFor('arbitrum-mainnet'), /retired/);
  const elysium = chainFor('elysium-mainnet');
  assert.match(recordPath(elysium), /deployments[\\/]elysium-mainnet-token-lock\.json$/);
  assert.match(approvalPath(elysium), /approvals[\\/]elysium-mainnet-token-lock\.json$/);
  const connection = await network.create('localCancun'), provider = new BrowserProvider(connection.provider, undefined, { cacheTimeout: -1 });
  provider.pollingInterval = 10; t.after(async () => { provider.destroy(); await connection.close(); });
  let sent = null;
  const dep = await deployLock({ signer: await provider.getSigner(0), art: lockArtifact().lock, confirmations: 1, onSent: s => { sent = s; } });
  assert.equal(sent.address, dep.address);
  assert.ok(dep.readBack.length >= 3 && dep.readBack.every(c => c.ok), JSON.stringify(dep.readBack));
});
