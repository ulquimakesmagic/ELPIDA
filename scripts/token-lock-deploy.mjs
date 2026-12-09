#!/usr/bin/env node
// The creator token-lock contract on a mainnet (contracts/evm/v2/ElpidaTokenLock.sol). Malik, 9 December 2026: a
// token's creator can lock part of its supply until a date, from the token page. One contract per chain, no owner, no
// admin, no constructor arguments. Nothing else changes: no Safe transaction, no launchpad change.
//
//   node scripts/token-lock-deploy.mjs check    --chain robinhood-mainnet
//   node scripts/token-lock-deploy.mjs rehearse --chain robinhood-mainnet --node http://127.0.0.1:8545
//   node scripts/token-lock-deploy.mjs deploy   --chain robinhood-mainnet
//
// `check` and `deploy` need ELPIDA_MAINNET_RPC_URL for that chain. `rehearse` runs on a dev node forking the chain
// (anvil): deploys, locks a test token for a day, checks nobody can take it early, moves past the date and withdraws.
// `deploy` needs the approval file deployments/approvals/<planKey>-token-lock.json and a passing rehearsal, asks for
// the deployer key with a hidden prompt (or ELPIDA_MAINNET_DEPLOYER_KEY; never printed) and writes
// deployments/<planKey>-token-lock.json, which the site reads to show the lock card on that chain.
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Contract, ContractFactory, JsonRpcProvider, Wallet, formatEther, parseEther } from 'ethers';
import { compileV4 } from './compile-v4.mjs';
import { EVM_MAINNETS } from '../packages/core/mainnets.mjs';
import { askHidden, askTyped, deployerKey } from './v2-mainnet-deploy.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const saveJson = (path, value) => { writeFileSync(path + '.tmp', JSON.stringify(value, null, 2) + '\n'); renameSync(path + '.tmp', path); };
const DAY = 86_400;

const pick = a => ({ abi: a.abi, bytecode: '0x' + a.evm.bytecode.object.replace(/^0x/, '') });
export function lockArtifact({ includeMocks = false } = {}) {
  const out = compileV4({ includeMocks }), find = n => Object.values(out).find(e => e[n]?.evm?.bytecode?.object)?.[n];
  return { lock: pick(find('ElpidaTokenLock')), ...(includeMocks ? { mock: pick(find('MockUSDC')) } : {}) };
}

/** The mainnet template for `key` (packages/core/mainnets.mjs), or an error. Retired chains are refused. */
export function chainFor(key) {
  const t = EVM_MAINNETS.find(n => n.key === key);
  if (!t) throw new Error(`Unknown chain "${key}". Use one of: ${EVM_MAINNETS.filter(n => !n.retired).map(n => n.key).join(', ')}.`);
  if (t.retired) throw new Error(`${t.name} is retired from the site. Nothing was deployed.`);
  return t;
}
export const recordPath = (t, r = root) => join(r, 'deployments', `${t.planKey}-token-lock.json`);
export const approvalPath = (t, r = root) => join(r, 'deployments', 'approvals', `${t.planKey}-token-lock.json`);
export const rehearsalPath = (t, r = root) => join(r, 'deployments', `${t.planKey}-token-lock-rehearsal.json`);

export async function checks({ provider, chain, record }) {
  const out = [], ok = (check, pass, detail = '') => out.push({ check, ok: !!pass, detail });
  ok('chain id matches', Number((await provider.getNetwork()).chainId) === chain.chainId, String(chain.chainId));
  ok('no token lock recorded yet', !record?.contracts?.tokenLock, record?.contracts?.tokenLock ?? '');
  return out;
}

/** Deploys and reads the contract's constants back. `onSent` runs as soon as the transaction is sent. */
export async function deployLock({ signer, art = lockArtifact().lock, confirmations = 2, onSent = () => {} }) {
  const c = await new ContractFactory(art.abi, art.bytecode, signer).deploy(), tx = c.deploymentTransaction(), address = await c.getAddress();
  await onSent({ address, hash: tx.hash });
  const receipt = await tx.wait(confirmations), d = new Contract(address, art.abi, signer.provider);
  const readBack = [
    ['VERSION is 1', (await d.VERSION()) === 1n], ['MAX_LOCK is ten years', (await d.MAX_LOCK()) === 3650n * BigInt(DAY)], ['no locks yet', (await d.lockCount()) === 0n],
    ['contract code is on chain', (await signer.provider.getCode(address)).length > 2],
  ].map(([check, pass]) => ({ check: `read back: ${check}`, ok: pass }));
  return { address, hash: tx.hash, block: receipt.blockNumber, readBack };
}

/** On a dev node forking the chain: deploy, lock a test token for a day, refuse an early or foreign withdrawal, withdraw after. */
export async function rehearseLock({ node, chain, log = () => {} }) {
  const provider = new JsonRpcProvider(node, undefined, { staticNetwork: true, cacheTimeout: -1 });
  const [first, second] = await provider.send('eth_accounts', []);
  const owner = await provider.getSigner(first), stranger = await provider.getSigner(second ?? first);
  const pre = await checks({ provider, chain, record: null });
  const { lock: art, mock } = lockArtifact({ includeMocks: true });
  const dep = await deployLock({ signer: owner, art, confirmations: 1 });
  log(`deployed on the fork at ${dep.address}`);
  const token = await new ContractFactory(mock.abi, mock.bytecode, owner).deploy(); await token.waitForDeployment();
  await (await token.setDecimals(18)).wait();
  const me = await owner.getAddress(), amount = parseEther('1000');
  await (await token.mint(me, amount)).wait();
  const lock = new Contract(dep.address, art.abi, owner), now = (await provider.getBlock('latest')).timestamp, unlockAt = now + DAY;
  await (await token.approve(dep.address, amount)).wait();
  await (await lock.lock(token.target, amount, unlockAt)).wait();
  const refused = async p => { try { await p; return false; } catch { return true; } };
  const early = await refused(lock.withdraw.staticCall(0n));
  const foreign = second ? await refused(lock.connect(stranger).withdraw.staticCall(0n)) : true;
  await provider.send('evm_setNextBlockTimestamp', ['0x' + (unlockAt + 1).toString(16)]); await provider.send('evm_mine', []);
  await (await lock.withdraw(0n)).wait();
  const flow = [
    { check: 'locked 1,000 test tokens for a day', ok: (await lock.lockCount()) === 1n },
    { check: 'the owner cannot withdraw before the date', ok: early },
    { check: 'another wallet cannot withdraw', ok: foreign },
    { check: 'after the date the owner withdrew all of it', ok: (await token.balanceOf(me)) === amount && (await lock.lockedAmount(token.target)) === 0n },
  ];
  return { checks: pre, readBack: dep.readBack, flow, address: dep.address };
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2), arg = n => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : null; };
  if (!['check', 'rehearse', 'deploy'].includes(cmd) || !arg('chain')) { console.log('usage: node scripts/token-lock-deploy.mjs check|rehearse|deploy --chain <key> [--node <anvil url>]'); process.exit(2); }
  const chain = chainFor(arg('chain')), path = recordPath(chain), record = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
  const print = list => { for (const c of list) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.check}${c.detail ? `: ${c.detail}` : ''}`); };
  console.log(`${chain.name}: creator token lock`);
  if (cmd === 'rehearse') {
    if (!arg('node')) throw new Error('rehearse needs --node <anvil forking the chain>.');
    const r = await rehearseLock({ node: arg('node'), chain, log: m => console.log(m) });
    print(r.checks); print(r.readBack); print(r.flow);
    const ok = [...r.checks, ...r.readBack, ...r.flow].every(c => c.ok);
    saveJson(rehearsalPath(chain), { network: chain.key, chainId: chain.chainId, at: new Date().toISOString(), scope: 'LOCAL FORK ONLY: nothing was sent to the public chain', ok, checks: r.checks, readBack: r.readBack, flow: r.flow });
    console.log(ok ? `Rehearsal passed. Evidence: deployments/${chain.planKey}-token-lock-rehearsal.json` : 'Rehearsal FAILED: do not deploy.');
    process.exit(ok ? 0 : 1);
  }
  const rpc = process.env.ELPIDA_MAINNET_RPC_URL; if (!rpc) throw new Error('Set ELPIDA_MAINNET_RPC_URL.');
  const provider = new JsonRpcProvider(rpc, undefined, { staticNetwork: true });
  const c = await checks({ provider, chain, record }); print(c);
  if (cmd === 'check') process.exit(c.every(x => x.ok) ? 0 : 1);
  if (!existsSync(approvalPath(chain))) throw new Error(`No approval file deployments/approvals/${chain.planKey}-token-lock.json. Nothing was deployed.`);
  if (c.some(x => !x.ok)) throw new Error('A check failed. Nothing was deployed.');
  if (!existsSync(rehearsalPath(chain)) || !JSON.parse(readFileSync(rehearsalPath(chain), 'utf8')).ok) throw new Error('Run the fork rehearsal first (rehearse --node …); it must pass. Nothing was deployed.');
  const key = deployerKey(process.env.ELPIDA_MAINNET_DEPLOYER_KEY ?? await askHidden('Deployer private key (hidden, then Enter): '));
  const signer = new Wallet(key, provider);
  console.log(`deployer ${signer.address}, balance ${formatEther(await provider.getBalance(signer.address))}`);
  if ((await askTyped('Type DEPLOY to deploy on mainnet: ')).trim() !== 'DEPLOY') throw new Error('Cancelled. Nothing was deployed.');
  let sent = null;
  const base = { network: chain.key, name: chain.name, chainId: chain.chainId, model: 'token-lock', version: 1 };
  const onSent = ({ address, hash }) => { sent = { address, hash }; saveJson(path, { ...base, contracts: { tokenLock: address }, txs: { tokenLock: { hash } }, readBack: 'pending' }); console.log(`sent: ${address} (transaction ${hash}), recorded as pending`); };
  let dep;
  try { dep = await deployLock({ signer, onSent }); }
  catch (e) { if (sent) throw new Error(`${e.message}\nThe deploy transaction was sent: ${sent.address} (${sent.hash}). It is recorded as pending; do not deploy again. Tell Claude, who will read it back from the chain.`); throw e; }
  print(dep.readBack);
  const passed = dep.readBack.every(x => x.ok);
  saveJson(path, { ...base, contracts: { tokenLock: dep.address }, txs: { tokenLock: { hash: dep.hash, block: dep.block } }, block: dep.block, deployedAt: new Date().toISOString(), deployer: signer.address, readBack: passed ? 'ok' : 'FAILED' });
  if (!passed) throw new Error('Deployed, but a read-back check failed. Do not merge the record; tell Claude.');
  console.log(`Deployed at ${dep.address}. Recorded in deployments/${chain.planKey}-token-lock.json: commit it on a branch and open a PR.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch(e => { console.error(e.message); process.exit(1); });
