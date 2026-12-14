import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

for (const file of ['elpida_launchpad.so', 'elpida_launchpad-mainnet.so']) {
  test(`${file} is a little-endian ELF64 sBPFv3 program`, () => {
    const elf = readFileSync(new URL('../contracts/solana/build/' + file, import.meta.url));
    assert.ok(elf.length >= 64, 'truncated ELF header');
    assert.deepEqual([...elf.subarray(0, 6)], [0x7f, 0x45, 0x4c, 0x46, 2, 1]);
    assert.equal(elf.readUInt32LE(48), 3, 'expected sBPFv3 e_flags');
  });
}
