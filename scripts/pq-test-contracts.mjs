#!/usr/bin/env node
// Rebuilds tests/fixtures/pq/contracts.json: the creation code of pq-one's account factory and guardian, which
// tests/pq-launch.test.mjs runs against Elpida's own V2.3 contracts. Run it after pq-one changes a contract.
//
//   node scripts/pq-test-contracts.mjs --from <pq-one>      (reads X Layer testnet; writes one file; sends nothing)
//
// It refuses to write code that differs from what config/pq/xlayer-1952.json has deployed, so the tests cannot pass
// against contracts nobody uses. Immutables and the compiler's trailing metadata hash are left out of the comparison.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { JsonRpcProvider } from 'ethers';
import { CHAINS } from './pq-config.mjs';

const from = process.argv[process.argv.indexOf('--from') + 1];
if (!process.argv.includes('--from') || !from) throw new Error('Give the pq-one folder: --from <pq-one>');
const solc = createRequire(import.meta.url)('solc-0.8.26'), root = join(from, 'contracts');
const read = p => readFileSync(join(root, p), 'utf8');
const ENTRY = ['src/core/PQAccountFactory.sol', 'src/elpida/ElpidaPQGuardian.sol'];
// The same settings as pq-one's contracts/foundry.toml.
const input = {
  language: 'Solidity', sources: Object.fromEntries(ENTRY.map(f => [f, { content: read(f) }])),
  settings: { optimizer: { enabled: true, runs: 1000 }, evmVersion: 'cancun', remappings: ['@openzeppelin/contracts/=lib/openzeppelin-contracts/'], outputSelection: { '*': { '*': ['evm.bytecode.object', 'evm.deployedBytecode.object', 'evm.deployedBytecode.immutableReferences'] } } },
};
const out = JSON.parse(solc.compile(JSON.stringify(input), { import: p => { try { return { contents: read(p) }; } catch { return { error: `Missing ${p}` }; } } }));
const errors = (out.errors ?? []).filter(e => e.severity === 'error');
if (errors.length) throw new Error(errors.map(e => e.formattedMessage).join('\n'));

const config = JSON.parse(readFileSync(new URL('../config/pq/xlayer-1952.json', import.meta.url), 'utf8'));
const METADATA = 53 * 2;
const comparable = (code, refs) => {
  let c = code.replace(/^0x/, '');
  for (const { start, length } of Object.values(refs ?? {}).flat()) c = c.slice(0, start * 2) + '0'.repeat(length * 2) + c.slice((start + length) * 2);
  return c.slice(0, -METADATA);
};
const provider = new JsonRpcProvider(CHAINS[1952]);
try {
  for (const [file, name, address] of [[ENTRY[0], 'PQAccountFactory', config.core.PQAccountFactory], ['src/core/PQAccount.sol', 'PQAccount', config.core.PQAccountImpl], ['src/core/PQPassport.sol', 'PQPassport', config.core.PQPassport], [ENTRY[1], 'ElpidaPQGuardian', config.elpida.ElpidaPQGuardian]]) {
    const { object, immutableReferences } = out.contracts[file][name].evm.deployedBytecode;
    if (comparable(await provider.getCode(address), immutableReferences) !== comparable(object, immutableReferences)) throw new Error(`${name} differs from the one on X Layer testnet at ${address}.`);
    console.log(`${name} matches ${address}`);
  }
} finally { provider.destroy(); }
const code = (file, name) => '0x' + out.contracts[file][name].evm.bytecode.object;
writeFileSync(new URL('../tests/fixtures/pq/contracts.json', import.meta.url), JSON.stringify({
  note: 'Creation code from pq-one, for local tests only. Written by scripts/pq-test-contracts.mjs.',
  commit: execFileSync('git', ['-C', from, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), configVersion: config.version,
  PQAccountFactory: code(ENTRY[0], 'PQAccountFactory'), ElpidaPQGuardian: code(ENTRY[1], 'ElpidaPQGuardian'),
}, null, 1) + '\n');
