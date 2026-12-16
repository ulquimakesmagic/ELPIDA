// Solana mainnet runs on Raydium LaunchLab only (no Elpida program record). Token details must still be stageable for a
// LaunchLab launch: on 16 Dec 2026 Malik's first mainnet launch stopped at "On-chain launch metadata staging is
// unavailable on this network" because staging required the program record.
import test from 'node:test';
import assert from 'node:assert/strict';
import { keccak256, toUtf8Bytes } from 'ethers';

test('metadata staging is offered for a LaunchLab-only Solana mainnet and still needs public pinning there', async t => {
  const saved = { cluster: process.env.ELPIDA_SOLANA_CLUSTER, pinata: process.env.PINATA_JWT };
  process.env.ELPIDA_SOLANA_CLUSTER = 'mainnet'; delete process.env.PINATA_JWT;
  // A plain import (no ?query): a second module URL splits server.mjs in the coverage report, which dropped function
  // coverage from 82.97% to 80.14% on 16 Dec. The cluster is read when the server starts, so this still runs as mainnet.
  const { startServer, solanaConfig } = await import('../apps/api/server.mjs');
  const net = solanaConfig();
  assert.equal(net.key, 'solana-mainnet'); assert.equal(net.deployment, null); assert.ok(net.launchlab?.platformId);
  const app = await startServer({ port: 0, seed: false, publicUrl: 'https://elpida-preview.up.railway.app' });
  t.after(async () => { await app.close(); for (const [k, v] of [['ELPIDA_SOLANA_CLUSTER', saved.cluster], ['PINATA_JWT', saved.pinata]]) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  const base = app.url, config = await (await fetch(`${base}/api/config`)).json();
  const stage = async network => {
    const payload = JSON.stringify({ network, name: 'Hope', symbol: 'HOPE' });
    const r = await fetch(`${base}/api/metadata/challenge?digest=${keccak256(toUtf8Bytes(payload))}`), c = await r.json();
    let nonce = 0; while (!keccak256(toUtf8Bytes(`${c.id}:${c.digest}:${nonce}`)).slice(2).startsWith('0'.repeat(c.difficulty))) nonce++;
    const res = await fetch(`${base}/api/metadata/stage`, { method: 'POST', body: payload, headers: { 'Content-Type': 'application/json', 'X-Elpida-Token': config.csrf,
      Cookie: r.headers.get('set-cookie').split(';')[0], 'X-Elpida-Upload-Id': c.id, 'X-Elpida-Upload-Nonce': String(nonce) } });
    return { status: res.status, error: (await res.json()).error };
  };
  const mainnet = await stage('solana-mainnet');
  assert.doesNotMatch(String(mainnet.error), /unavailable on this network/, 'LaunchLab counts as a Solana launch network');
  assert.equal(mainnet.status, 503); assert.match(mainnet.error, /public IPFS pinning/, 'mainnet token details must be pinned');
  assert.equal((await stage('solana-devnet')).status, 400, 'another network is still refused');
});
