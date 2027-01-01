#!/usr/bin/env node
// The post-quantum contracts Elpida talks to on X Layer (docs/XLAYER_PQ.md). The pq-one repository deploys them and
// writes deployments/xlayer-<chainId>.json and deployments/abi/; this script copies what Elpida needs into config/pq/.
//
//   node scripts/pq-config.mjs sync  --from <pq-one>/deployments --chain 196    copy the record and the ABIs
//   node scripts/pq-config.mjs check --chain 196 [--rpc <url>]                  read only: compare the file with the chain
//
// A `null` address means "not deployed". Anything that reads these files must hide the feature then, never guess.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Contract, JsonRpcProvider, getAddress } from 'ethers';

const DIR = fileURLToPath(new URL('../config/pq/', import.meta.url));
/** Contracts Elpida calls. PQ One's own contracts stay in its repository. */
export const ABIS = ['PQAccount', 'PQAccountFactory', 'PQPassport', 'ElpidaPQGuardian', 'ElpidaPQFairLaunch', 'ElpidaPQRound'];
export const CHAINS = { 196: 'https://rpc.xlayer.tech', 1952: 'https://testrpc.xlayer.tech/terigon' };
const SHAPE = { core: ['PQAccountImpl', 'PQAccountFactory', 'PQPassport'], elpida: ['ElpidaPQGuardian', 'ElpidaPQFairLaunch'], precompiles: ['mlDsa65', 'slhDsa128s'] };

/** Keeps the parts Elpida uses, checksums every address, and refuses a record that is incomplete or for another chain. */
export function pqConfig(record, chainId) {
  if (Number(record?.chainId) !== Number(chainId)) throw new Error(`The record is for chain ${record?.chainId}, not ${chainId}.`);
  // pq-one raises `version` each time it redeploys with new addresses.
  if (!Number.isInteger(record.version) || record.version < 1) throw new Error('The record has no version number.');
  const out = { version: record.version, chainId: Number(chainId), block: record.block ?? null };
  for (const [group, keys] of Object.entries(SHAPE)) {
    out[group] = {};
    for (const k of keys) {
      const v = record[group]?.[k];
      if (v === undefined) throw new Error(`The record has no ${group}.${k}.`);
      out[group][k] = v === null ? null : getAddress(v);
    }
  }
  const core = Object.values(out.core);
  if (core.some(Boolean) && !core.every(Boolean)) throw new Error('The record has only part of the core contracts.');
  return out;
}

/** Reads the chain: each address has code and the factory names the same implementation and passport. */
export async function checkOnChain(config, provider, abi) {
  const out = [], add = (check, ok, detail = '') => out.push({ check, ok: Boolean(ok), detail });
  add('chain id', Number((await provider.getNetwork()).chainId) === config.chainId, String(config.chainId));
  for (const group of ['core', 'elpida']) for (const [k, a] of Object.entries(config[group])) {
    if (a === null) add(k, true, 'not deployed'); else add(`${k} has code`, (await provider.getCode(a)) !== '0x', a);
  }
  if (config.core.PQAccountFactory) {
    const f = new Contract(config.core.PQAccountFactory, abi('PQAccountFactory'), provider);
    add('factory implementation matches', (await f.implementation()) === config.core.PQAccountImpl);
    add('factory passport matches', (await f.passport()) === config.core.PQPassport);
  }
  if (config.elpida.ElpidaPQGuardian) {
    const g = new Contract(config.elpida.ElpidaPQGuardian, abi('ElpidaPQGuardian'), provider);
    add('guardian uses the ML-DSA-65 precompile', (await g.ML_DSA_VERIFIER()) === config.precompiles.mlDsa65);
  }
  if (config.elpida.ElpidaPQFairLaunch) {
    const l = new Contract(config.elpida.ElpidaPQFairLaunch, abi('ElpidaPQFairLaunch'), provider);
    add('fair launch uses the same passport', (await l.PASSPORT()) === config.core.PQPassport);
  }
  return out;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2), arg = n => { const i = rest.indexOf(`--${n}`); return i >= 0 ? rest[i + 1] : null; };
  const chain = Number(arg('chain')), from = arg('from');
  if (!['sync', 'check'].includes(cmd) || !CHAINS[chain] || (cmd === 'sync' && !from)) { console.log('usage: node scripts/pq-config.mjs sync --from <pq-one>/deployments --chain 196|1952, or check --chain 196|1952 [--rpc <url>]'); process.exit(2); }
  const file = join(DIR, `xlayer-${chain}.json`);
  if (cmd === 'sync') {
    const config = pqConfig(JSON.parse(readFileSync(join(from, `xlayer-${chain}.json`), 'utf8')), chain);
    mkdirSync(join(DIR, 'abi'), { recursive: true });
    for (const name of ABIS) { const src = join(from, 'abi', `${name}.json`); if (existsSync(src)) copyFileSync(src, join(DIR, 'abi', `${name}.json`)); else console.log(`no ABI for ${name} yet`); }
    writeFileSync(`${file}.tmp`, JSON.stringify(config, null, 2) + '\n'); renameSync(`${file}.tmp`, file);
    console.log(`written: config/pq/xlayer-${chain}.json. Now run check.`);
    return;
  }
  const provider = new JsonRpcProvider(arg('rpc') ?? CHAINS[chain], undefined, { staticNetwork: true });
  const out = await checkOnChain(JSON.parse(readFileSync(file, 'utf8')), provider, n => JSON.parse(readFileSync(join(DIR, 'abi', `${n}.json`), 'utf8')));
  for (const c of out) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.check}${c.detail ? `: ${c.detail}` : ''}`);
  provider.destroy(); process.exit(out.every(c => c.ok) ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch(e => { console.error(e.message); process.exit(1); });
