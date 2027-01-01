// Which EVM networks this server runs (17 November 2026). ELPIDA_MODE=mainnet serves only mainnets whose V2 deployment
// record is "ready" (packages/core/mainnets.mjs); any other value, or none, serves the public testnets as before.
// The testnet site and the mainnet site run the same code as two services; a chain moves from one to the other when its
// mainnet record lands.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evmTestnets } from '../../packages/core/networks.mjs';
import { EVM_MAINNETS, mainnetNetwork, privateRpcProblem } from '../../packages/core/mainnets.mjs';
import { tokenLockOf } from '../../packages/core/token-lock.mjs';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const readJson = path => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null);

/** `mainnet` when ELPIDA_MODE=mainnet, otherwise `testnet`. */
export const siteMode = (env = process.env) => (String(env.ELPIDA_MODE ?? '').trim().toLowerCase() === 'mainnet' ? 'mainnet' : 'testnet');

/**
 * The EVM networks for `env`: { mode, networks, skipped } where `skipped` lists each mainnet left out and why
 * (shown in the start-up log and refused by the production guard when none is ready).
 */
export function loadEvmNetworks({ env = process.env, root = ROOT, mainnets = EVM_MAINNETS } = {}) {
  const mode = siteMode(env);
  if (mode !== 'mainnet') return { mode, networks: evmTestnets, skipped: [] };
  const networks = [], skipped = [];
  for (const template of mainnets) {
    if (template.retired) { skipped.push({ key: template.key, reason: `${template.name}: retired from the site; its contracts stay on chain.` }); continue; }
    let result;
    try {
      const files = key => ({ record: readJson(join(root, 'deployments', `${key}.json`)), plan: readJson(join(root, 'deployments', 'plans', `${key}.json`)) });
      const v20 = files(template.planKey), v23 = files(`${template.planKey}-v23`);
      const lowcap = files(`${template.planKey}-lowcap`);
      result = mainnetNetwork(template, v20.record, v20.plan, v23.record ? v23 : null, lowcap.record ? lowcap : null);
      // The chain's creator token-lock contract (9 December 2026), once deployed and read back; the token page hides its card without it.
      const lock = result.net ? tokenLockOf(template, readJson(join(root, 'deployments', `${template.planKey}-token-lock.json`))) : null;
      if (lock) result.net = { ...result.net, tokenLock: lock };
    } catch (error) { result = { net: null, reason: `${template.name}: the deployment files could not be read (${String(error.message).slice(0, 80)}).` }; }
    if (result.net) networks.push(result.net); else skipped.push({ key: template.key, reason: result.reason });
  }
  return { mode, networks, skipped };
}

/**
 * `evm` without the chains marked `offWithoutRpc` whose private RPC setting is missing or invalid: one chain's missing
 * connection then leaves that chain off, with the reason in the start-up log, and the rest of the site starts. Every
 * other chain still stops the start (the production guard), so a lost setting cannot quietly hide a chain with tokens.
 */
export function withoutUnconnected(evm, env = process.env, mainnets = EVM_MAINNETS) {
  if (evm.mode !== 'mainnet') return evm;
  const networks = [], skipped = [...evm.skipped];
  for (const net of evm.networks) {
    const problem = mainnets.find(t => t.key === net.key)?.offWithoutRpc ? privateRpcProblem(net, env) : null;
    if (problem) skipped.push({ key: net.key, reason: `${net.name}: switched off, its private RPC is ${problem}. Set ALCHEMY_API_KEYS, or ELPIDA_RPC_${net.chainId} to a hosted HTTPS URL, and restart.` });
    else networks.push(net);
  }
  return { ...evm, networks, skipped };
}

/** This process's networks, read once at start-up. */
export const evm = withoutUnconnected(loadEvmNetworks());
export const evmNetworks = evm.networks;
