// scripts/launchlab-platform.mjs keygen: a new keypair file that is never printed and never overwritten (Malik makes the
// mainnet admin and keeper keys with it on Windows, without the Solana CLI). create's mainnet guard needs no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as web3 from '@solana/web3.js';

const script = new URL('../scripts/launchlab-platform.mjs', import.meta.url).pathname;
const run = args => { try { return { out: execFileSync(process.execPath, [script, ...args], { encoding: 'utf8', stdio: 'pipe' }), code: 0 }; } catch (e) { return { out: `${e.stdout}${e.stderr}`, code: e.status }; } };

test('keygen writes a keypair file, prints only its address and never overwrites', () => {
  const dir = mkdtempSync(join(tmpdir(), 'll-keygen-')), file = join(dir, 'admin.json');
  const { out, code } = run(['keygen', '--out', file]);
  assert.equal(code, 0);
  const secret = JSON.parse(readFileSync(file, 'utf8')), kp = web3.Keypair.fromSecretKey(Uint8Array.from(secret));
  assert.match(out, new RegExp(kp.publicKey.toBase58()));
  assert.ok(!out.includes(JSON.stringify(secret).slice(1, 40)), 'the secret is never printed');
  writeFileSync(join(dir, 'taken.json'), 'x');
  assert.notEqual(run(['keygen', '--out', join(dir, 'taken.json')]).code, 0);
  assert.equal(readFileSync(join(dir, 'taken.json'), 'utf8'), 'x', 'an existing file is left alone');
});

test('create on mainnet requires the treasury before touching the network', () => {
  const dir = mkdtempSync(join(tmpdir(), 'll-create-')), file = join(dir, 'admin.json');
  run(['keygen', '--out', file]);
  const k = () => web3.Keypair.generate().publicKey.toBase58();
  const { out, code } = run(['create', '--cluster', 'mainnet', '--rpc', 'https://127.0.0.1:9', '--keypair', file, '--claim-wallet', k(), '--nft-wallet', k(), '--fee-bps', '100', '--creator-fee-bps', '0', '--platform-lp-pct', '10', '--cp-config', k()]);
  assert.notEqual(code, 0);
  assert.match(out, /--treasury <address> is required on mainnet/);
});
