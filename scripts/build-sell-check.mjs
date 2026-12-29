#!/usr/bin/env node
// Compiles apps/bots/core/sell-check/SellCheck.sol (the honeypot test sale, run only inside eth_call) to the code that
// sell-check.mjs reads: node scripts/build-sell-check.mjs. The tests compile it again and compare.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const dir = new URL('../apps/bots/core/sell-check/', import.meta.url);
export function compileSellCheck() {
  const solc = createRequire(import.meta.url)('solc');
  const out = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'SellCheck.sol': { content: readFileSync(new URL('SellCheck.sol', dir), 'utf8') } },
    settings: { optimizer: { enabled: true, runs: 200 }, viaIR: true, evmVersion: 'paris', metadata: { bytecodeHash: 'none', appendCBOR: false }, outputSelection: { '*': { '*': ['evm.deployedBytecode.object'] } } } })));
  const bad = (out.errors ?? []).filter(e => e.severity === 'error'); if (bad.length) throw new Error(bad.map(e => e.formattedMessage).join('\n'));
  return `0x${out.contracts['SellCheck.sol'].SellCheck.evm.deployedBytecode.object}`;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const code = compileSellCheck();
  writeFileSync(new URL('SellCheck.json', dir), `${JSON.stringify({ compiler: '0.8.24', code })}\n`);
  console.log(`SellCheck: ${(code.length - 2) / 2} bytes`);
}
