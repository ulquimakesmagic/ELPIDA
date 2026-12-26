// Solana launches in the chat bots (PR 4): the shared flow with a Solana launcher, the bot wallet's signing for the
// launch page's LaunchLab code, and that code loading in Node through the bots' module map.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, SystemProgram, PublicKey } from '@solana/web3.js';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';
import { botSolanaWallet, solanaLaunchReady } from '../apps/bots/solana/launch.mjs';
import { registerBrowserModules } from '../apps/bots/solana/modules.mjs';

const KEY = Buffer.alloc(32, 5);
const NET = { key: 'solana-mainnet', name: 'Solana', kind: 'solana', mainnet: true, launchlab: { platformId: Keypair.generate().publicKey.toBase58() } };

function harness({ lamports = 2_000_000_000 } = {}) {
  const store = new BotStore(':memory:'), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY });
  const executed = [], published = [], sent = [];
  let balance = lamports;
  const connection = { getBalance: async () => balance };
  const solanaLauncher = { net: NET, connection: () => connection,
    tiers: async () => [{ id: 'lowcap', label: '$3K', startUsd: 3000, graduationUsd: 30000, feeLamports: 50_000_000n, feeUsd: 10 }, { id: 'standard', label: '$20K', startUsd: 20000, graduationUsd: 100000, feeLamports: 50_000_000n, feeUsd: 10 }],
    execute: async args => { executed.push(args); const meta = await args.publishMetadata({ name: args.body.name, symbol: args.body.symbol }); return { hash: 'sig' + meta.uri.length, token: Keypair.generate().publicKey.toBase58() }; } };
  const engine = new BotEngine({ store, wallets, codes, networks: [], providerFor: () => null, solanaLauncher, eventsPerMinute: 1000, publishMetadata: async (net, body) => { published.push({ net, body }); return { uri: 'ipfs://bafysol', storage: 'public-ipfs' }; } });
  const io = { send: async m => { sent.push(m); return {}; }, deleteIncoming: async () => {} };
  const say = async (type, extra) => { await engine.handle({ userId: 'tg:9', platform: 'telegram', account: '@s', type, ...extra }, io); return sent.at(-1); };
  return { store, engine, executed, published, sent, say, setLamports: v => { balance = v; } };
}
const data = m => (m.buttons ?? []).flat().map(b => b.data);

test('Solana is offered in /launch when the network has a LaunchLab record, and a launch goes through after Confirm', async () => {
  const h = harness();
  let m = await h.say('command', { command: 'launch' });
  assert.ok(data(m).includes('lc:solana'));
  m = await h.say('button', { data: 'lc:solana' });
  assert.deepEqual(data(m).slice(0, 2), ['lt:lowcap', 'lt:standard']);
  m = await h.say('button', { data: 'lt:standard' });
  assert.match(m.text, /up to 32 characters/);
  m = await h.say('text', { text: 'x'.repeat(33) });
  assert.match(m.text, /up to 32 characters/);
  await h.say('text', { text: 'Sol Hope' });
  await h.say('text', { text: 'shope' });
  await h.say('photo', { photo: { dataUrl: 'data:image/png;base64,iVBORw0KGgo=' } });
  await h.say('button', { data: 'lskip:description' });
  m = await h.say('text', { text: 'x.com/solhope' });
  assert.match(m.text, /first buy/i, 'no fee step on LaunchLab, and one Solana wallet is picked by itself');
  assert.ok(data(m).includes('lb:0'), 'the first buy is optional on Solana');
  m = await h.say('button', { data: 'lb:100000000' });
  assert.match(m.text, /Review your launch/);
  assert.match(m.text, /Raydium LaunchLab/);
  assert.match(m.text, /\$20K/);
  assert.equal(h.executed.length, 0);
  await h.say('button', { data: data(m).find(d => d.startsWith('ok:')) });
  assert.equal(h.executed.length, 1);
  const x = h.executed[0];
  assert.deepEqual({ name: x.body.name, symbol: x.body.symbol, tier: x.body.tier, firstBuy: x.body.firstBuy }, { name: 'Sol Hope', symbol: 'SHOPE', tier: 'standard', firstBuy: '0.1' });
  assert.equal(x.keypair.publicKey.toBase58(), h.engine.wallets.defaultWallet('tg:9', 'solana').address, 'signed by the user\'s Solana wallet');
  assert.equal(h.published[0].body.twitter, 'https://x.com/solhope');
  assert.equal(h.published[0].body.network, 'solana-mainnet');
  assert.match(h.sent.at(-1).text, /SHOPE is live on Solana/);
  assert.match(h.sent.at(-1).text, /\[Open the token page\]\(https:\/\/\S+\)\n\{e:receipt\} \[View on Solscan\]\(https:\/\/solscan\.io\/tx\/\S+\)/, 'named links, no raw addresses');
  assert.equal(h.store.launches('tg:9')[0].network, 'solana-mainnet');
});

test('a Solana wallet short of the fee and new-account SOL is told how much it holds', async () => {
  const h = harness();
  await h.say('command', { command: 'launch' });
  await h.say('button', { data: 'lc:solana' }); await h.say('button', { data: 'lt:lowcap' });
  h.setLamports(10_000_000);
  await h.say('text', { text: 'A' }); await h.say('text', { text: 'A' });
  await h.say('photo', { photo: { dataUrl: 'data:image/png;base64,iVBORw0KGgo=' } });
  await h.say('button', { data: 'lskip:description' }); await h.say('button', { data: 'lskip:links' });
  const m = await h.say('button', { data: 'lb:0' });
  assert.match(m.text, /not enough/);
  assert.equal(h.executed.length, 0);
});

test('no Solana launches without a LaunchLab record', async () => {
  const h = harness();
  h.engine.solanaLauncher = { ...h.engine.solanaLauncher, net: { ...NET, launchlab: null } };
  const m = await h.say('command', { command: 'launch' });
  assert.match(m.text, /not available/);
  assert.equal(solanaLaunchReady({ launchlab: null }, {}), false);
  assert.equal(solanaLaunchReady(NET, {}), true);
});

test('the bot wallet signs a LaunchLab transaction with its key and the new mint, simulates first and waits for confirmation', async () => {
  const keypair = Keypair.generate(), mint = Keypair.generate(), calls = [];
  const connection = {
    getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 100 }),
    simulateTransaction: async tx => { calls.push('simulate'); assert.equal(tx.signatures.length, 2); return { value: { err: null } }; },
    sendRawTransaction: async () => { calls.push('send'); return 'sig1'; },
    getSignatureStatuses: async () => ({ value: [{ confirmationStatus: 'confirmed' }] }),
    getBlockHeight: async () => 1,
  };
  const w = botSolanaWallet({ net: NET, connection, keypair });
  const ix = SystemProgram.transfer({ fromPubkey: keypair.publicKey, toPubkey: mint.publicKey, lamports: 1 });
  const ix2 = SystemProgram.transfer({ fromPubkey: mint.publicKey, toPubkey: keypair.publicKey, lamports: 1 });
  assert.equal(await w.sendInstructions([ix, ix2], [mint], 'Confirm your token launch in your wallet'), 'sig1');
  assert.deepEqual(calls, ['simulate', 'send']);
  const failing = botSolanaWallet({ net: NET, connection: { ...connection, simulateTransaction: async () => ({ value: { err: 'x' } }) }, keypair });
  await assert.rejects(failing.sendInstructions([ix]), /nothing was sent/);
});

test('the launch page\'s LaunchLab code loads in Node through the bots\' module map', async () => {
  registerBrowserModules();
  const code = await import('../apps/web/launchlab-wallet.mjs');
  for (const name of ['launchlabSetup', 'launchlabPrice', 'launchlabTiers', 'launchlabLaunch']) assert.equal(typeof code[name], 'function', name);
  assert.equal(await code.launchlabSetup({ net: { key: 'x' } }, {}), null, 'no record, no setup');
  assert.ok(PublicKey);
});
