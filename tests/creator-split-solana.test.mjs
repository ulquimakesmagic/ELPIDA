// Creator splits for Raydium LaunchLab tokens (16 December 2026: "allocation is only available on creator wallets and
// not the rest on sol"). The split is checked, saved in the token's metadata (whose IPFS address the launch writes on
// chain), and its X, website and GitHub rows are verified through the same identity service as EVM allocations.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import * as web3 from '@solana/web3.js';
import './helpers/browser-modules.mjs';
import { checkedSplit, splitFromRecipients, creatorOnly, singleWallet } from '../packages/core/creator-split-doc.mjs';
import { MetadataStore } from '../apps/api/metadata-store.mjs';
import { V2Identities } from '../apps/api/v2-identities.mjs';

const W1 = web3.Keypair.generate().publicKey.toBase58(), W2 = web3.Keypair.generate().publicKey.toBase58();

test('a split is up to 8 known recipients, valid targets, no duplicates, totalling 100%', () => {
  const ok = { version: 1, rows: [{ kind: 'wallet', target: W1, bps: 5_000 }, { kind: 'x', target: 'elpidadotfun', bps: 2_000 }, { kind: 'domain', target: 'elpida.fun', bps: 2_000 }, { kind: 'github', target: 'ulquimakesmagic/elpida', bps: 1_000 }] };
  assert.deepEqual(checkedSplit(ok), ok);
  const bad = rows => () => checkedSplit({ version: 1, rows });
  assert.throws(bad([{ kind: 'wallet', target: W1, bps: 9_000 }]), /total 100%/);
  assert.throws(bad([{ kind: 'wallet', target: '0xabc', bps: 10_000 }]), /not a valid/);
  assert.throws(bad([{ kind: 'email', target: 'a@b.c', bps: 10_000 }]), /not a valid/);
  assert.throws(bad([{ kind: 'wallet', target: W1, bps: 5_000 }, { kind: 'wallet', target: W1, bps: 5_000 }]), /only once/);
  assert.throws(bad(Array.from({ length: 9 }, () => ({ kind: 'wallet', target: web3.Keypair.generate().publicKey.toBase58(), bps: 1 }))), /1 to 8/);
  assert.throws(bad([{ kind: 'wallet', target: W1, bps: 0 }, { kind: 'wallet', target: W2, bps: 10_000 }]), /above zero/);
  assert.throws(() => checkedSplit({ version: 2, rows: [] }), /Invalid/);
  // The launch form's rows: an empty first wallet is the creator.
  assert.deepEqual(splitFromRecipients([{ kind: 'wallet', target: '', bps: 7_000 }, { kind: 'wallet', target: W2, bps: 3_000 }], W1).rows.map(r => r.target), [W1, W2]);
  assert.ok(singleWallet(creatorOnly(W1)));
  assert.ok(!singleWallet(ok));
});

test('the split is saved in the token metadata, so its IPFS address (on chain at launch) changes with it', async t => {
  const path = mkdtempSync(join(tmpdir(), 'elpida-split-')); t.after(() => rmSync(path, { recursive: true }));
  const store = new MetadataStore({ path, jwt: null }), split = { version: 1, rows: [{ kind: 'wallet', target: W1, bps: 6_000 }, { kind: 'x', target: 'elpidadotfun', bps: 4_000 }] };
  const base = { name: 'Hope', symbol: 'HOPE', description: 'x' };
  const withSplit = await store.publish({ ...base, creatorSplit: split }), without = await store.publish(base);
  assert.notEqual(withSplit.uri, without.uri, 'a different split is a different address');
  assert.match(withSplit.uri, /^ipfs:\/\/bafkre/);
  const reader = new MetadataStore({ path, jwt: null, fetcher: () => { throw new Error('Unexpected network access'); } });
  assert.deepEqual((await reader.document(withSplit.uri)).creatorSplit, split);
  assert.equal((await reader.document(without.uri)).creatorSplit, undefined);
  assert.equal((await reader.resolve(withSplit.uri)).description, 'x', 'the page still reads the details');
  await assert.rejects(store.publish({ ...base, creatorSplit: { version: 1, rows: [{ kind: 'wallet', target: W1, bps: 1 }] } }), /total 100%/);
});

test('X, website and GitHub rows of a LaunchLab split are verified like EVM allocations, and the keeper binds the wallet', async () => {
  const mint = web3.Keypair.generate().publicKey.toBase58(), bound = [];
  const rows = [{ kind: 'wallet', target: W1, bps: 5_000 }, { kind: 'domain', target: 'community.org', bps: 3_000 }, { kind: 'github', target: 'ulquimakesmagic', bps: 2_000 }];
  const ll = { tokenCreator: m => (m === mint ? W1 : null), splitRow: async (m, i) => (rows[i] ? { ...rows[i], index: i, wallet: rows[i].kind === 'wallet' ? rows[i].target : null } : null), bindRow: async (...a) => bound.push(a) };
  let txt = null;
  const gists = [];
  const fetcher = async url => (String(url).includes('/gists') ? { ok: true, status: 200, text: async () => JSON.stringify(gists) } : { ok: true, status: 200, text: async () => txt ?? '' });
  const ids = new V2Identities({ signerFor: () => null, launchlabKeeper: () => ll, dnsResolver: async () => (txt ? [[txt]] : []), fetcher });
  const { publicKey, privateKey } = generateKeyPairSync('ed25519'), wallet = new web3.PublicKey(publicKey.export({ format: 'der', type: 'spki' }).subarray(12)).toBase58();
  await assert.rejects(ids.challenge({ network: 'solana-mainnet', vault: mint, index: 0, wallet }), /need no verification/);
  await assert.rejects(ids.challenge({ network: 'solana-mainnet', vault: mint, index: 7, wallet }), /not found/);
  const c = await ids.challenge({ network: 'solana-mainnet', vault: mint, index: 1, wallet });
  assert.equal(c.name, '_elpida.community.org');
  const signature = sign(null, Buffer.from(c.message), privateKey).toString('base64');
  await assert.rejects(ids.verifyDomain({ nonce: c.nonce, signature }), /not visible yet/);
  txt = c.txt;
  assert.match((await ids.verifyDomain({ nonce: c.nonce, signature })).message, /community\.org verified/);
  assert.deepEqual(bound, [[mint, 1, wallet]]);
  // GitHub works on Solana LaunchLab too (verified off chain by the same check as EVM).
  const g = await ids.challenge({ network: 'solana-mainnet', vault: mint, index: 2, wallet });
  assert.equal(g.gist, true);
  gists.push({ owner: { login: 'ulquimakesmagic' }, public: true, files: { a: { raw_url: 'https://gist.githubusercontent.com/x/raw/a.txt', size: 100 } } });
  txt = g.txt;
  assert.match((await ids.verifyGithub({ nonce: g.nonce, signature: sign(null, Buffer.from(g.message), privateKey).toString('base64') })).message, /GitHub ulquimakesmagic verified/);
  assert.deepEqual(bound.at(-1), [mint, 2, wallet]);
});

test('the launch form offers splits and X, website and GitHub allocations on LaunchLab, and the launch saves the split', () => {
  const flow = readFileSync(new URL('../apps/web/launch-flow.mjs', import.meta.url), 'utf8');
  assert.match(flow, /\(solanaLL\(\) && key === 'exclusive'\)/);
  assert.match(flow, /body\.creatorSplit = policy\.recipients; \}/);
  assert.match(flow, /The split is saved in the token\\'s metadata, whose address is written on chain at launch, so it can never change\./);
  const wallet = readFileSync(new URL('../apps/web/launchlab-wallet.mjs', import.meta.url), 'utf8');
  assert.match(wallet, /const published = await publishMetadata\(\{ name, symbol, \.\.\.\(holderRewards \? \{ holderRewards \} : creatorSplit \? \{ creatorSplit \} : \{\}\) \}\);/, 'a split, or (21 Dec 2026) holder rewards instead');
});
