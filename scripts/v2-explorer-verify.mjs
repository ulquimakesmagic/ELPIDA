// Publishes the source of a V2 deployment on the chain's explorer (BaseScan through the Etherscan V2 API), so anyone can
// read the contracts behind elpida.fun and so the guardian and the Safe can use the explorer's Read and Write tabs.
//
//   node scripts/v2-explorer-verify.mjs --plan deployments/plans/base-sepolia-rehearsal.json
//
// Needs ELPIDA_MAINNET_RPC_URL (the chain the plan names) and ETHERSCAN_API_KEY (a free key from etherscan.io; one key
// covers every chain). Both may live in .env; the key is never printed. Run it on the machine that deployed: the
// creation bytecode is compared with this checkout's build before anything is submitted, so a different commit is
// reported instead of failing on the explorer. Line endings are part of the metadata hash: a Windows checkout (git
// autocrlf) builds with CRLF sources, so when the build on disk does not match, the other line ending is tried and the
// sources are submitted the way they were deployed. The Base Sepolia rehearsal (13 November) was built with CRLF.
// Constructor arguments are taken from the creation transactions themselves, so they are exactly what was deployed.
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Interface, JsonRpcProvider, getAddress } from 'ethers';
import { V4_SETTINGS } from './compile-v4.mjs';
import { artifacts, readPlan } from './v2-mainnet-deploy.mjs';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
const solc = require('solc-0.8.26');

/** Record key → the fully qualified contract name the explorer compiles. */
export const CONTRACTS = {
  create2: 'contracts/evm/v4/ElpidaV4Factory.sol:ElpidaCreate2Deployer',
  factory: 'contracts/evm/v2/ElpidaV2Factory.sol:ElpidaV2Factory',
  airdrop: 'contracts/evm/v2/ElpidaV2Distributor.sol:ElpidaV2Distributor',
  holder: 'contracts/evm/v2/ElpidaV2Distributor.sol:ElpidaV2Distributor',
  flywheel: 'contracts/evm/v2/ElpidaV2FlywheelVault.sol:ElpidaV2FlywheelVault',
  hook: 'contracts/evm/v2/ElpidaV2Hook.sol:ElpidaV2Hook',
  router: 'contracts/evm/v4/ElpidaV4Router.sol:ElpidaV4Router',
  usdcAirdrop: 'contracts/evm/v2/ElpidaV2UsdcDistributor.sol:ElpidaV2UsdcDistributor',
};
/**
 * Contracts that differ by launchpad model: V2.3's hook (23 November 2026) and the $3K launchpad's factory and hook
 * (7 December 2026). Their creation code is built from this checkout rather than taken from the V2 artifacts.
 */
export const MODEL_CONTRACTS = {
  'v2.3-hook': { hook: 'contracts/evm/v2/ElpidaV23Hook.sol:ElpidaV23Hook' },
  'lowcap-hook': { factory: 'contracts/evm/v2/ElpidaLowCapFactory.sol:ElpidaLowCapFactory', hook: 'contracts/evm/v2/ElpidaLowCapHook.sol:ElpidaLowCapHook' },
};
const ART_KEY = { create2: 'create2', factory: 'factory', airdrop: 'distributor', holder: 'distributor', flywheel: 'flywheel', hook: 'hook', router: 'router' };
export const EXPLORERS = { 999: 'https://hyperevmscan.io', 8453: 'https://basescan.org', 84532: 'https://sepolia.basescan.org', 1: 'https://etherscan.io', 11155111: 'https://sepolia.etherscan.io', 56: 'https://bscscan.com', 97: 'https://testnet.bscscan.com', 4663: 'https://robinhoodchain.blockscout.com', 42161: 'https://arbiscan.io', 196: 'https://repo.sourcify.dev' };
/**
 * Chains whose explorer is a Blockscout (Robinhood Chain, 23 November 2026): Etherscan API V2 does not cover them, so
 * the same calls go to the explorer's own Etherscan-compatible API, which needs no key.
 */
export const BLOCKSCOUT = { 4663: 'https://robinhoodchain.blockscout.com/api' };
/**
 * Chains verified on Sourcify (X Layer, 1 January 2027): Etherscan API V2 and Blockscout do not serve X Layer, and its
 * own explorer has no Etherscan-compatible API this script can use. Sourcify needs no key and publishes the same
 * Standard JSON source against the bytecode on chain.
 */
export const SOURCIFY = { 196: 'https://sourcify.dev/server' };
export const needsApiKey = chainId => !BLOCKSCOUT[Number(chainId)] && !SOURCIFY[Number(chainId)];
// With a Blockscout key (proapi_…, free at dev.blockscout.com) calls go to Blockscout's PRO API, which has far higher
// limits than the explorer's own keyless API (that one answered 429 on Robinhood Chain, 24 November 2026).
const BLOCKSCOUT_PRO = 'https://api.blockscout.com/v2/api';
const endpoint = (chainId, key = '') => !BLOCKSCOUT[Number(chainId)] ? `${API}?chainid=${chainId}&`
  : String(key).startsWith('proapi_') ? `${BLOCKSCOUT_PRO}?chainid=${chainId}&` : `${BLOCKSCOUT[Number(chainId)]}?`;
const codeLink = (site, chainId, address) => SOURCIFY[Number(chainId)] ? `${site}/${chainId}/${address}` : BLOCKSCOUT[Number(chainId)] ? `${site}/address/${address}?tab=contract` : `${site}/address/${address}#code`;
export const compilerVersion = () => 'v' + solc.version().replace(/\.Emscripten.*$/, '');
const API = 'https://api.etherscan.io/v2/api';
const CREATE2 = new Interface(['function deploy(bytes,bytes32) returns(address)']);

const IMPORT = /^\s*import\s+(?:[^'"]*?\sfrom\s+)?["']([^"']+)["']/gm;
const readSource = key => readFileSync(key.startsWith('@') ? join(root, 'node_modules', key) : join(root, key), 'utf8');

/**
 * The Standard JSON input for one contract: its file and every file it imports, read from disk exactly as the build
 * reads them, with the build's settings. Source keys match the build's (`contracts/…`, `@uniswap/…`), so the metadata
 * hash the explorer computes is the one in the deployed bytecode.
 */
export function standardInput(contractName, { eol = 'disk' } = {}) {
  const sources = {}, queue = [contractName.split(':')[0]];
  while (queue.length) {
    const key = queue.pop(); if (sources[key]) continue;
    let content = readSource(key);
    // Only this repository's files follow the checkout's line endings; packages come from npm as published.
    if (eol !== 'disk' && !key.startsWith('@')) content = content.replace(/\r?\n/g, eol === 'crlf' ? '\r\n' : '\n');
    sources[key] = { content };
    for (const [, spec] of content.matchAll(IMPORT)) queue.push(spec.startsWith('.') ? posix.normalize(posix.join(posix.dirname(key), spec)) : spec);
  }
  const { outputSelection, ...settings } = V4_SETTINGS;
  return { language: 'Solidity', sources, settings: { ...settings, outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object', 'metadata'] } } } };
}

/** Creation bytecode (hex, no 0x) of one contract built from `standardInput(contractName, { eol })`, no import callback. */
export function buildBytecode(contractName, eol) {
  const out = JSON.parse(solc.compile(JSON.stringify(standardInput(contractName, { eol }))));
  const errors = (out.errors ?? []).filter(e => e.severity === 'error');
  if (errors.length) throw new Error(errors[0].formattedMessage);
  const [file, name] = contractName.split(':');
  return out.contracts[file][name].evm.bytecode.object.toLowerCase();
}

/**
 * A creation transaction's input, read raw: BNB Chain RPCs (Alchemy, 20 Nov 2026) return `"to": ""` instead of null for
 * contract creations, which ethers' getTransaction refuses ("invalid value for value.to").
 */
export async function creationTx(provider, hash) {
  if (typeof provider.send === 'function') {
    const raw = await provider.send('eth_getTransactionByHash', [hash]);
    if (!raw) return null;
    return { data: String(raw.input ?? raw.data ?? '0x') };
  }
  return provider.getTransaction(hash);
}

/**
 * One job per deployed contract: its address, its creation code from the chain, whether that code starts with this
 * checkout's build, and the constructor arguments that follow it. The hook went through the CREATE2 deployer, so its
 * creation code is the `deploy(bytes,bytes32)` call's first argument.
 */
export async function explorerJobs({ provider, record, art = artifacts(), build = buildBytecode }) {
  const jobs = [], built = new Map(), build1 = build;
  build = (cn, eol) => { const k = `${cn}|${eol}`; if (!built.has(k)) built.set(k, build1(cn, eol)); return built.get(k); };
  // V2.3 and the $3K launchpad name their own factory or hook (MODEL_CONTRACTS); neither has a holder or flywheel contract.
  const own = MODEL_CONTRACTS[record.model] ?? {};
  for (const [key, name] of Object.entries(CONTRACTS)) {
    const contractName = own[key] ?? name;
    const address = record.contracts?.[key], hash = record.txs?.[key]?.hash;
    if (!address) continue;
    if (!hash) { jobs.push({ key, address, contractName, ok: false, detail: 'no creation transaction in the record' }); continue; }
    const tx = await creationTx(provider, hash);
    if (!tx) { jobs.push({ key, address, contractName, ok: false, detail: `creation transaction ${hash} not found on this RPC` }); continue; }
    let initCode = tx.data.toLowerCase();
    if (key === 'hook') { try { initCode = CREATE2.decodeFunctionData('deploy', tx.data)[0].toLowerCase(); } catch { /* not a CREATE2 deployment: use the data as is */ } }
    // The V2 artifacts cover the shared contracts; a model's own contract and the USDC distributor are built here.
    const shared = !own[key] && art[ART_KEY[key]]?.bytecode;
    let eol = 'disk', bytecode = '0x' + (shared ? art[ART_KEY[key]].bytecode.replace(/^0x/, '') : build(contractName, 'disk')).toLowerCase();
    for (const other of ['crlf', 'lf']) {
      if (initCode.startsWith(bytecode)) break;
      const built = '0x' + build(contractName, other);
      if (initCode.startsWith(built)) { eol = other; bytecode = built; }
    }
    const ok = initCode.startsWith(bytecode);
    jobs.push({ key, address: getAddress(address), contractName, ok, eol, txHash: hash, args: ok ? initCode.slice(bytecode.length) : null,
      detail: ok ? null : 'the deployed creation code differs from this checkout\'s build with either line ending: check out the commit in the deployment record (gitCommit) and run this again' });
  }
  return jobs;
}

const form = o => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)])).toString();

const wait = ms => new Promise(r => setTimeout(r, ms));

/**
 * The explorer's answer, without ever echoing the request (it carries the API key). The free tier allows 3 calls a
 * second; a rate-limit answer is waited out and retried rather than reported as a failed verification.
 */
async function call(fetchImpl, chainId, params, post, sleep = wait) {
  for (let attempt = 0; ; attempt++) {
    const url = endpoint(chainId, params.apikey), query = post ? url.slice(0, -1) : url + form(params);
    // Blockscout sits behind bot protection that answers 403 to a bare script request (Robinhood Chain, 24 November
    // 2026): say who is asking and that JSON is wanted, as a browser or Foundry would.
    const headers = { accept: 'application/json', 'user-agent': 'Mozilla/5.0 (compatible; elpida-verify/1.0; +https://elpida.fun)', ...(post ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) };
    const res = await fetchImpl(query, post ? { method: 'POST', headers, body: form(params) } : { headers });
    // HTTP 429 (Blockscout's per-IP limit without a key, Robinhood Chain 24 November 2026) is waited out like a
    // rate-limit answer in the body.
    if (res.status === 429 && attempt < 8) { await sleep(3_000 * (attempt + 1)); continue; }
    if (!res.ok) throw new Error(`explorer answered HTTP ${res.status}${res.status === 403 && BLOCKSCOUT[Number(chainId)] ? ` (Blockscout refused the request; verify by hand at ${BLOCKSCOUT[Number(chainId)].replace(/\/api$/, '')} (Contract, Verify & Publish))` : ''}`);
    const body = await res.json();
    if (attempt < 8 && /rate limit/i.test(String(body.result ?? body.message))) { await sleep(1_500 * (attempt + 1)); continue; }
    return { status: String(body.status), result: body.result, message: body.message };
  }
}

/** One Sourcify API v2 call. 429 and 5xx answers are waited out; a 404 comes back as `null`. */
async function sourcify(fetchImpl, chainId, path, body, sleep = wait) {
  const headers = { accept: 'application/json', 'user-agent': 'elpida-verify/1.0 (+https://elpida.fun)', ...(body ? { 'content-type': 'application/json' } : {}) };
  for (let attempt = 0; ; attempt++) {
    const res = await fetchImpl(SOURCIFY[Number(chainId)] + path, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers });
    if ((res.status === 429 || res.status >= 500) && attempt < 5) { await sleep(3_000 * (attempt + 1)); continue; }
    if (res.status === 404) return null;
    const answer = await res.json().catch(() => ({}));
    // 409: this contract is already verified with an equal or better match.
    if (!res.ok && res.status !== 409) throw new Error(`Sourcify answered HTTP ${res.status}${answer.message ? `: ${String(answer.message).slice(0, 200)}` : ''}`);
    return answer;
  }
}

/** Submits one job to Sourcify and waits for its verdict. Returns { ok, detail } like `submit`. */
async function submitSourcify({ fetchImpl, sleep, chainId, job, input, polls }) {
  const known = await sourcify(fetchImpl, chainId, `/v2/contract/${chainId}/${job.address}`, null, sleep);
  if (known?.match) return { ok: true, detail: 'already verified' };
  const sent = await sourcify(fetchImpl, chainId, `/v2/verify/${chainId}/${job.address}`, { stdJsonInput: input, compilerVersion: compilerVersion().slice(1),
    contractIdentifier: job.contractName, ...(job.txHash ? { creationTransactionHash: job.txHash } : {}) }, sleep);
  if (sent?.customCode === 'already_verified') return { ok: true, detail: 'already verified' };
  if (!sent?.verificationId) return { ok: false, detail: String(sent?.message ?? 'Sourcify returned no verification job').slice(0, 200) };
  for (let i = 0; i < polls; i++) {
    await sleep(i === 0 ? 5_000 : 3_000);
    const r = await sourcify(fetchImpl, chainId, `/v2/verify/${sent.verificationId}`, null, sleep);
    if (!r?.isJobCompleted) continue;
    return r.contract?.match ? { ok: true, detail: 'verified' } : { ok: false, detail: String(r.error?.message ?? 'no match').slice(0, 200) };
  }
  return { ok: false, detail: 'Sourcify has not answered yet; run this again in a few minutes' };
}

/** True when the explorer already shows this address's source. */
export async function isVerified({ fetch: fetchImpl = fetch, sleep = wait, chainId, apiKey, address }) {
  const r = await call(fetchImpl, chainId, { module: 'contract', action: 'getsourcecode', address, apikey: apiKey }, false, sleep);
  return Array.isArray(r.result) && Boolean(r.result[0]?.SourceCode);
}

/** Submits one job and waits for the explorer's verdict. Returns { ok, detail }. */
export async function submit({ fetch: fetchImpl = fetch, sleep = wait, chainId, apiKey, job, input = standardInput(job.contractName, { eol: job.eol ?? 'disk' }), polls = 40 }) {
  if (SOURCIFY[Number(chainId)]) return submitSourcify({ fetchImpl, sleep, chainId, job, input, polls });
  if (await isVerified({ fetch: fetchImpl, sleep, chainId, apiKey, address: job.address })) return { ok: true, detail: 'already verified' };
  const sent = await call(fetchImpl, chainId, { apikey: apiKey, module: 'contract', action: 'verifysourcecode', contractaddress: job.address, sourceCode: JSON.stringify(input),
    codeformat: 'solidity-standard-json-input', contractname: job.contractName, compilerversion: compilerVersion(), constructorArguements: job.args ?? '' }, true, sleep);
  if (sent.status !== '1') return /already verified/i.test(String(sent.result)) ? { ok: true, detail: 'already verified' } : { ok: false, detail: String(sent.result ?? sent.message).slice(0, 200) };
  for (let i = 0; i < polls; i++) {
    await sleep(i === 0 ? 5_000 : 3_000);
    const r = await call(fetchImpl, chainId, { module: 'contract', action: 'checkverifystatus', guid: sent.result, apikey: apiKey }, false, sleep);
    const text = String(r.result);
    if (/pending|queue/i.test(text)) continue;
    if (/^pass|already verified/i.test(text)) return { ok: true, detail: 'verified' };
    return { ok: false, detail: text.slice(0, 200) };
  }
  return { ok: false, detail: 'the explorer has not answered yet; run this again in a few minutes' };
}

export async function verifyOnExplorer({ provider, plan, record, apiKey, fetch: fetchImpl = fetch, sleep, build, log = () => {} }) {
  const chainId = Number(plan.chainId), site = EXPLORERS[chainId];
  if (!site) throw new Error(`No explorer configured for chain ${chainId}.`);
  const net = Number((await provider.getNetwork()).chainId);
  if (net !== chainId) throw new Error(`The RPC is chain ${net}, the plan is chain ${chainId}.`);
  log('comparing the deployed bytecode with this checkout\'s build…');
  const jobs = await explorerJobs({ provider, record, build }), out = [];
  for (const job of jobs) {
    const link = codeLink(site, chainId, job.address);
    if (!job.ok) { out.push({ check: job.key, ok: false, detail: job.detail }); continue; }
    log(`submitting ${job.key} (${job.contractName.split(':')[1]}${job.eol === 'disk' ? '' : `, ${job.eol.toUpperCase()} sources`})…`);
    const r = await submit({ fetch: fetchImpl, sleep, chainId, apiKey, job });
    await (sleep ?? wait)(400);
    out.push({ check: job.key, ok: r.ok, detail: r.ok ? `${r.detail}: ${link}` : r.detail });
  }
  return out;
}

async function main() {
  const rest = process.argv.slice(2), arg = n => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : null; };
  const planPath = arg('plan'); if (!planPath) { console.log('usage: node scripts/v2-explorer-verify.mjs --plan deployments/plans/<key>.json'); process.exit(2); }
  const envFile = join(root, '.env');
  if ((!process.env.ETHERSCAN_API_KEY || !process.env.BLOCKSCOUT_API_KEY || !process.env.ELPIDA_MAINNET_RPC_URL) && existsSync(envFile)) { try { process.loadEnvFile(envFile); } catch { /* unreadable .env: the checks below say what is missing */ } }
  const { plan } = readPlan(planPath), recordPath = join(root, 'deployments', `${plan.key}.json`);
  const apiKey = ((needsApiKey(plan.chainId) ? process.env.ETHERSCAN_API_KEY : process.env.BLOCKSCOUT_API_KEY) ?? '').trim(), rpc = process.env.ELPIDA_MAINNET_RPC_URL;
  if (!apiKey && needsApiKey(plan.chainId)) throw new Error('Set ETHERSCAN_API_KEY (a free key from etherscan.io/myapikey) in .env or the shell. Nothing was submitted.');
  if (!rpc) throw new Error('Set ELPIDA_MAINNET_RPC_URL to the plan\'s chain. Nothing was submitted.');
  if (!existsSync(recordPath)) throw new Error(`No deployment record at deployments/${plan.key}.json.`);
  const provider = new JsonRpcProvider(rpc, undefined, { staticNetwork: true });
  console.log(`plan ${plan.key} (${plan.name}), compiler ${compilerVersion()}`);
  const out = await verifyOnExplorer({ provider, plan, record: JSON.parse(readFileSync(recordPath, 'utf8')), apiKey, log: m => console.log(m) });
  for (const c of out) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.check}${c.detail ? `: ${c.detail}` : ''}`);
  provider.destroy();
  process.exit(out.every(c => c.ok) ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch(e => { console.error(e.message); process.exit(1); });
