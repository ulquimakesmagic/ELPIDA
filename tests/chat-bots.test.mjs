// The chat bots' shared core (apps/bots): sealed keys, authenticator codes, wallet imports, the conversation engine and
// the Telegram front-end. No network: the engine runs against fake chain adapters here; tests/chat-bots-chain.test.mjs
// launches through the real V2 contracts on a local chain.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Wallet } from 'ethers';
import { Keypair } from '@solana/web3.js';
import { parseMasterKey, seal, open, walletAad } from '../apps/bots/core/keystore.mjs';
import { base32Decode, codeAt, verifyCode, stepOf, otpauthUri } from '../apps/bots/core/totp.mjs';
import { base58Encode, base58Decode } from '../apps/bots/core/base58.mjs';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService, parseImport, MAX_WALLETS_PER_KIND } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine, sortLinks, friendly } from '../apps/bots/core/engine.mjs';
import { planSplit, planConsolidate, checkEvmAddress, checkSolanaAddress } from '../apps/bots/core/transfers.mjs';
import { launchTiers, launchNetworks } from '../apps/bots/core/evm-launch.mjs';
import { toHtml, toEvent, imageType, TelegramBot, keyboard } from '../apps/bots/telegram/bot.mjs';
import { botConfig } from '../apps/bots/index.mjs';
import { REPLICA_FILES } from '../apps/api/failover-replica.mjs';

const KEY = Buffer.alloc(32, 7);
const HARDHAT_PHRASE = 'test test test test test test test test test test test junk';
const HARDHAT_0 = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';

test('sealed keys open only with the same master key and owner binding', () => {
  const sealed = seal(KEY, 'secret-value', 'a');
  assert.match(sealed, /^v1:/);
  assert.ok(!sealed.includes('secret-value'));
  assert.equal(open(KEY, sealed, 'a'), 'secret-value');
  assert.throws(() => open(KEY, sealed, 'b'), /unreadable/, 'another owner cannot open it');
  assert.throws(() => open(Buffer.alloc(32, 8), sealed, 'a'), /unreadable/, 'another key cannot open it');
  assert.notEqual(seal(KEY, 'x', 'a'), seal(KEY, 'x', 'a'), 'a fresh IV each time');
});

test('the master key is 32 bytes as hex or base64, and is never echoed in errors', () => {
  assert.equal(parseMasterKey(''), null);
  assert.equal(parseMasterKey('07'.repeat(32)).length, 32);
  assert.equal(parseMasterKey(Buffer.alloc(32, 1).toString('base64')).length, 32);
  assert.throws(() => parseMasterKey('short-secret'), e => !String(e.message).includes('short-secret'));
});

test('authenticator codes follow RFC 6238 and refuse a replayed code', () => {
  // RFC 6238 appendix B, SHA-1: T = 59 s gives 94287082 (8 digits) → 287082 for six.
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(base32Decode(secret).toString(), '12345678901234567890');
  assert.equal(codeAt(secret, 1), '287082');
  const now = 59_000, step = verifyCode(secret, '287082', { now });
  assert.equal(step, stepOf(now));
  assert.equal(verifyCode(secret, '287082', { now, lastStep: step }), null, 'the same code cannot be used twice');
  assert.equal(verifyCode(secret, '000000', { now }), null);
  assert.match(otpauthUri(secret, '@me'), /^otpauth:\/\/totp\/Elpida%3A%40me\?secret=GEZ/);
});

test('base58 matches Solana keys', () => {
  const kp = Keypair.generate();
  assert.equal(base58Encode(kp.publicKey.toBytes()), kp.publicKey.toBase58());
  assert.deepEqual(base58Decode(base58Encode(kp.secretKey)), kp.secretKey);
  assert.deepEqual([...base58Decode('11')], [0, 0]);
});

test('imports accept EVM keys and phrases and Solana keys, and refuse anything else', () => {
  const w = Wallet.createRandom();
  assert.equal(parseImport(w.privateKey, 'evm').address, w.address);
  assert.equal(parseImport(w.privateKey.slice(2), 'evm').address, w.address);
  assert.equal(parseImport(HARDHAT_PHRASE, 'evm').address, HARDHAT_0);
  const kp = Keypair.generate();
  assert.equal(parseImport(base58Encode(kp.secretKey), 'solana').address, kp.publicKey.toBase58());
  assert.equal(parseImport(JSON.stringify([...kp.secretKey]), 'solana').address, kp.publicKey.toBase58());
  assert.throws(() => parseImport('hello', 'evm'), /not an EVM private key/);
  assert.throws(() => parseImport(w.privateKey, 'solana'), /not a Solana secret key/);
  assert.throws(() => parseImport('one two three four five six seven eight nine ten eleven twelve', 'evm'), /not valid/);
});

function services(now = () => Date.now()) {
  const store = new BotStore(':memory:', { now });
  return { store, wallets: new WalletService({ store, masterKey: KEY }), codes: new CodeGuard({ store, masterKey: KEY, now }) };
}

test('every user gets one EVM and one Solana wallet, stored sealed', () => {
  const { store, wallets } = services();
  const user = wallets.ensureDefaults('tg:1', 'telegram');
  assert.ok(user.default_evm && user.default_sol);
  wallets.ensureDefaults('tg:1', 'telegram');
  assert.equal(store.wallets('tg:1').length, 2, 'idempotent');
  const evm = wallets.defaultWallet('tg:1', 'evm'), sol = wallets.defaultWallet('tg:1', 'solana');
  const raw = store.db.prepare('SELECT sealed FROM bot_wallets').all().map(r => r.sealed).join(' ');
  const evmKey = wallets.secret('tg:1', evm.id), solKey = wallets.secret('tg:1', sol.id);
  assert.ok(!raw.includes(evmKey.slice(2)) && !raw.includes(solKey), 'no plaintext key in the database');
  assert.equal(new Wallet(evmKey).address, evm.address);
  assert.equal(wallets.solanaKeypair('tg:1', sol.id).publicKey.toBase58(), sol.address);
  assert.throws(() => wallets.secret('tg:2', evm.id), /not found/, 'another user cannot read it');
  // A sealed key moved onto another user's row does not open.
  wallets.ensureDefaults('tg:2', 'telegram');
  const other = wallets.defaultWallet('tg:2', 'evm');
  store.db.prepare('UPDATE bot_wallets SET sealed = ? WHERE id = ?').run(store.db.prepare('SELECT sealed FROM bot_wallets WHERE id = ?').get(evm.id).sealed, other.id);
  assert.throws(() => wallets.secret('tg:2', other.id), /unreadable/);
});

test('wallets: duplicates, limits, default and removal', () => {
  const { store, wallets } = services();
  wallets.ensureDefaults('tg:1', 'telegram');
  const w = Wallet.createRandom();
  const imported = wallets.import('tg:1', 'evm', w.privateKey);
  assert.equal(imported.origin, 'imported');
  assert.throws(() => wallets.import('tg:1', 'evm', w.privateKey), /already in your list/);
  wallets.setDefault('tg:1', imported.id);
  assert.equal(wallets.defaultWallet('tg:1', 'evm').id, imported.id);
  wallets.remove('tg:1', imported.id);
  assert.notEqual(wallets.defaultWallet('tg:1', 'evm').id, imported.id, 'the default moves on');
  assert.equal(wallets.import('tg:1', 'evm', w.privateKey).id, imported.id, 'importing again restores it');
  const sol = store.wallets('tg:1', 'solana');
  assert.throws(() => wallets.remove('tg:1', sol[0].id), /at least one/);
  for (let i = store.wallets('tg:1', 'solana').length; i < MAX_WALLETS_PER_KIND; i++) wallets.generate('tg:1', 'solana');
  assert.throws(() => wallets.generate('tg:1', 'solana'), /up to 25/);
});

test('five wrong authenticator codes lock the check for 15 minutes', () => {
  let t = 1_000_000_000_000;
  const { store, codes } = services(() => t);
  store.ensureUser('tg:1', 'telegram');
  const { secret } = codes.begin('tg:1', '@me');
  assert.equal(codes.enabled('tg:1'), false, 'off until the first correct code');
  assert.ok(codes.check('tg:1', codeAt(secret, stepOf(t))));
  assert.equal(codes.enabled('tg:1'), true);
  for (let i = 0; i < 4; i++) assert.throws(() => codes.check('tg:1', '000000'), /not right/);
  assert.throws(() => codes.check('tg:1', '000000'), /15 minutes/);
  t += 31_000;
  assert.throws(() => codes.check('tg:1', codeAt(secret, stepOf(t))), /15 minutes/, 'locked even with the right code');
  t += 15 * 60_000;
  assert.ok(codes.check('tg:1', codeAt(secret, stepOf(t))));
});

/* ---------- the engine, with fake chains ---------- */
const NET = { key: 'base-mainnet', name: 'Base', kind: 'evm', mainnet: true, explorer: 'https://basescan.org', nativeCurrency: { symbol: 'ETH', decimals: 18 },
  v2: { shared: { factory: '0x' + '1'.repeat(40), hook: '0x' + '2'.repeat(40), model: 'v2.3-hook' }, lowcap: { factory: '0x' + '3'.repeat(40), hook: '0x' + '4'.repeat(40), model: 'lowcap-hook', terms: { startMcapUsd: 3000, graduationMcapUsd: 30000, launchFeeUsd: 10, virtualToken: '1111111111111111111111111111' } } },
  v4: { poolManager: '0x' + '5'.repeat(40) } };

function harness({ balance = 10n ** 18n } = {}) {
  let t = 1_000_000_000_000;
  const s = services(() => t), sent = [], deleted = [], launches = [], transfers = [];
  const balances = new Map();
  const provider = {
    getBalance: async a => balances.get(a) ?? balance,
    getFeeData: async () => ({ maxFeePerGas: 1_000_000_000n }),
  };
  const launcher = {
    quote: async ({ feeBps = 125, firstBuy = 0n, from }) => ({ tier: { id: 'standard' }, feeBps, minFeeBps: 100, fee: 4n * 10n ** 15n, launchValue: 4_040_000_000_000_000n, feeUsd: 10, vQ: 10n ** 19n, vT: 0n, cap: 10n ** 17n, firstBuy, tokens: firstBuy * 1000n, total: 4_040_000_000_000_000n + firstBuy, gasCost: 6_500_000n * 10n ** 9n, balance: from ? await provider.getBalance(from) : null, symbol: 'ETH', decimals: 18 }),
    execute: async args => { launches.push(args); const uri = await args.publish(); args.progress('Sending…'); return { hash: '0x' + 'a'.repeat(64), token: '0x' + 'b'.repeat(40), uri }; },
  };
  const published = [];
  const engine = new BotEngine({ ...s, networks: [NET], providerFor: () => provider, now: () => t, launcher, publishMetadata: async (net, body) => { published.push(body); return 'ipfs://bafytest'; } });
  // Native transfers go through a fake signer's sendTransaction.
  const realSigner = engine.wallets.evmSigner.bind(engine.wallets);
  engine.wallets.evmSigner = (userId, id) => { const w = realSigner(userId, id); return { address: w.address, sendTransaction: async tx => { transfers.push({ from: w.address, ...tx }); return { hash: '0x' + String(transfers.length).padStart(64, '0'), wait: async () => ({ status: 1 }) }; } }; };
  const io = { send: async m => { sent.push(m); return { message_id: sent.length }; }, deleteIncoming: async () => { deleted.push(sent.length); } };
  const user = 'tg:42', ev = (type, extra) => ({ userId: user, platform: 'telegram', account: '@tester', type, ...extra });
  const say = async (type, extra) => { await engine.handle(ev(type, extra), io); return sent.at(-1); };
  return { ...s, engine, sent, deleted, launches, published, transfers, balances, say, user, advance: ms => { t += ms; }, now: () => t };
}
const buttonData = m => (m.buttons ?? []).flat().map(b => b.data);

test('/start shows both default wallets and the menu', async () => {
  const h = harness();
  const m = await h.say('command', { command: 'start' });
  assert.match(m.text, /\*\*EVM\*\* `0x[0-9a-fA-F]{40}`/);
  assert.match(m.text, /\*\*Solana\*\* `[1-9A-HJ-NP-Za-km-z]{32,44}`/);
  assert.ok(buttonData(m).includes('go:launch') && buttonData(m).includes('go:split') && buttonData(m).includes('go:consolidate'));
});

test('a launch walks through every step and sends only after Confirm', async () => {
  const h = harness();
  let m = await h.say('command', { command: 'launch' });
  assert.deepEqual(buttonData(m).slice(0, 1), ['lc:base-mainnet']);
  m = await h.say('button', { data: 'lc:base-mainnet' });
  assert.ok(buttonData(m).includes('lt:lowcap') && buttonData(m).includes('lt:standard'), 'both starting market caps offered');
  m = await h.say('button', { data: 'lt:lowcap' });
  assert.match(m.text, /name/);
  m = await h.say('text', { text: 'Hope Coin' });
  m = await h.say('text', { text: '$hope' });
  assert.match(m.text, /logo/);
  m = await h.say('text', { text: 'not a photo' });
  assert.match(m.text, /as a photo/);
  m = await h.say('photo', { photo: { dataUrl: 'data:image/png;base64,iVBORw0KGgo=' } });
  m = await h.say('text', { text: 'A coin for everyone' });
  m = await h.say('text', { text: 'x.com/hopecoin t.me/hope hope.example' });
  assert.ok(buttonData(m).includes('lf:125') && !buttonData(m).includes('lf:50'), 'fees from the minimum up');
  m = await h.say('button', { data: 'lf:150' });
  assert.match(m.text, /first buy/);
  m = await h.say('text', { text: '1' });
  assert.match(m.text, /more than 3%/);
  m = await h.say('button', { data: `lb:${(5n * 10n ** 16n).toString()}` });
  assert.match(m.text, /Review your launch/);
  assert.match(m.text, /HOPE/);
  assert.match(m.text, /1\.50%/);
  assert.equal(h.launches.length, 0, 'nothing sent before Confirm');
  const ok = buttonData(m).find(d => d.startsWith('ok:'));
  await h.say('button', { data: ok });
  assert.equal(h.launches.length, 1);
  const l = h.launches[0];
  assert.equal(l.tier, 'lowcap'); assert.equal(l.feeBps, 150); assert.equal(l.symbol, 'HOPE'); assert.equal(l.firstBuy, 5n * 10n ** 16n);
  assert.equal(h.published[0].twitter, 'https://x.com/hopecoin');
  assert.equal(h.published[0].telegram, 'https://t.me/hope');
  assert.equal(h.published[0].website, 'https://hope.example/');
  assert.deepEqual(h.published[0].brandingCrop.image, { x: 0.5, y: 0.5, zoom: 1, rotation: 0 });
  assert.match(h.sent.at(-1).text, /HOPE is live on Base/);
  assert.match(h.sent.at(-1).text, /#\/token\/0xbbbb/);
  assert.equal(h.store.launches(h.user).length, 1);
  // A second press of the same Confirm does nothing.
  await h.say('button', { data: ok });
  assert.equal(h.launches.length, 1);
  assert.match(h.sent.at(-1).text, /expired/);
});

test('a launch review expires after two minutes, and a short wallet is told how much to add', async () => {
  const h = harness();
  await h.say('command', { command: 'launch' });
  await h.say('button', { data: 'lc:base-mainnet' });
  await h.say('button', { data: 'lt:standard' });
  await h.say('text', { text: 'Hope' }); await h.say('text', { text: 'HOPE' });
  await h.say('photo', { photo: { dataUrl: 'data:image/png;base64,iVBORw0KGgo=' } });
  await h.say('button', { data: 'lskip:description' }); await h.say('button', { data: 'lskip:links' });
  // The wallet could pay when the launch started, and has been emptied since.
  h.balances.set(h.engine.wallets.defaultWallet(h.user, 'evm').address, 10n ** 15n);
  await h.say('button', { data: 'lf:125' });
  let m = await h.say('text', { text: '0.01' });
  assert.match(m.text, /not enough/);
  assert.ok(buttonData(m).includes('lreview'));
  h.balances.set(h.engine.wallets.defaultWallet(h.user, 'evm').address, 10n ** 18n);
  m = await h.say('button', { data: 'lreview' });
  const ok = buttonData(m).find(d => d.startsWith('ok:'));
  h.advance(3 * 60_000);
  m = await h.say('button', { data: ok });
  assert.match(m.text, /expired/);
  assert.equal(h.launches.length, 0);
});

test('importing deletes the message holding the key; a stray key is deleted too', async () => {
  const h = harness();
  await h.say('command', { command: 'import' });
  await h.say('button', { data: 'imp:evm' });
  const w = Wallet.createRandom();
  const m = await h.say('text', { text: w.privateKey });
  assert.equal(h.deleted.length, 1, 'the key message is deleted');
  assert.match(m.text, new RegExp(w.address));
  assert.ok(!h.sent.some(s => s.text.includes(w.privateKey.slice(2))), 'the key is never echoed');
  const stray = Wallet.createRandom().privateKey;
  await h.say('text', { text: stray });
  assert.equal(h.deleted.length, 2);
});

test('withdrawals and exports need an authenticator code; the key shows once and deletes itself', async () => {
  const h = harness();
  let m = await h.say('command', { command: 'withdraw' });
  assert.match(m.text, /\/2fa first/);
  m = await h.say('command', { command: '2fa' });
  assert.equal(m.secret, true); assert.ok(m.deleteAfterMs > 0);
  const secret = m.text.match(/`([A-Z2-7]{32})`/)[1];
  m = await h.say('text', { text: codeAt(secret, stepOf(h.now())) });
  assert.match(m.text, /code is on/);
  // Withdraw 0.1 ETH on Base.
  await h.say('command', { command: 'withdraw' });
  await h.say('button', { data: 'tc:base-mainnet' });
  await h.say('text', { text: '0.1' });
  const to = Wallet.createRandom().address;
  m = await h.say('text', { text: to.toLowerCase() });
  assert.match(m.text, /Review your withdrawal/);
  const ok = buttonData(m).find(d => d.startsWith('ok:'));
  m = await h.say('button', { data: ok });
  assert.match(m.text, /authenticator code/);
  m = await h.say('text', { text: '000000' });
  assert.match(m.text, /not right/);
  assert.equal(h.transfers.length, 0);
  h.advance(30_000);
  m = await h.say('text', { text: codeAt(secret, stepOf(h.now())) });
  assert.equal(h.transfers.length, 1);
  assert.equal(h.transfers[0].to, to); assert.equal(h.transfers[0].value, 10n ** 17n);
  assert.match(m.text, /Sent 0\.1 ETH/);
  // Export.
  const evm = h.engine.wallets.defaultWallet(h.user, 'evm');
  m = await h.say('button', { data: `exp:${evm.id}` });
  await h.say('button', { data: buttonData(m).find(d => d.startsWith('ok:')) });
  h.advance(30_000);
  m = await h.say('text', { text: codeAt(secret, stepOf(h.now())) });
  assert.equal(m.secret, true); assert.equal(m.deleteAfterMs, 60_000);
  assert.ok(m.text.includes(h.engine.wallets.secret(h.user, evm.id)));
  assert.equal(h.store.auditLog(h.user)[0].action, 'key_exported');
  assert.ok(!JSON.stringify(h.store.auditLog(h.user)).includes(h.engine.wallets.secret(h.user, evm.id).slice(2)), 'the audit log never holds a key');
});

test('split sends the same amount to new wallets after Confirm, and consolidate gathers them back', async () => {
  const h = harness();
  await h.say('command', { command: 'split' });
  let m = await h.say('button', { data: 'tc:base-mainnet' });
  assert.ok(buttonData(m).includes('ta:native'), 'asks what to split');
  m = await h.say('button', { data: 'ta:native' });
  assert.ok(buttonData(m).includes('st:new:3'));
  await h.say('button', { data: 'st:new:3' });
  m = await h.say('text', { text: '0.02' });
  assert.match(m.text, /Review your split/);
  assert.match(m.text, /each of 3 new wallets/);
  assert.equal(h.store.wallets(h.user, 'evm').length, 1, 'no wallet is created before Confirm');
  await h.say('button', { data: buttonData(m).find(d => d.startsWith('ok:')) });
  assert.equal(h.store.wallets(h.user, 'evm').length, 4);
  assert.equal(h.transfers.length, 3);
  assert.ok(h.transfers.every(t => t.value === 2n * 10n ** 16n));
  assert.match(h.sent.at(-1).text, /each of 3 wallets/);
  // Consolidate into the main wallet.
  const main = h.engine.wallets.defaultWallet(h.user, 'evm');
  for (const w of h.store.wallets(h.user, 'evm')) if (w.id !== main.id) h.balances.set(w.address, 2n * 10n ** 16n);
  await h.say('command', { command: 'consolidate' });
  await h.say('button', { data: 'tc:base-mainnet' });
  await h.say('button', { data: 'ta:native' });
  m = await h.say('button', { data: `cd:${main.id}` });
  assert.match(m.text, /Review your consolidation/);
  await h.say('button', { data: buttonData(m).find(d => d.startsWith('ok:')) });
  const back = h.transfers.slice(3);
  assert.equal(back.length, 3);
  assert.ok(back.every(t => t.to === main.address && t.value < 2n * 10n ** 16n && t.value > 0n), 'each keeps its own fee');
});

test('split and consolidate plans check balances, fees and limits', async () => {
  const mover = { feePerTransfer: async () => 10n, balance: async a => (a === 'src' ? 1000n : 50n), sweepable: async a => (a === 'empty' ? 0n : 40n) };
  const plan = await planSplit(mover, 'src', ['a', 'b'], 100n);
  assert.equal(plan.total, 200n); assert.equal(plan.fees, 20n);
  await assert.rejects(planSplit(mover, 'src', ['a', 'b'], 495n), e => e.short);
  await assert.rejects(planSplit(mover, 'src', ['src'], 1n), /cannot also receive/);
  await assert.rejects(planSplit(mover, 'src', Array(21).fill('x'), 1n), /at most 20/);
  const c = await planConsolidate(mover, ['a', 'empty', 'dest'], 'dest');
  assert.deepEqual(c.rows, [{ from: 'a', value: 40n }]);
  await assert.rejects(planConsolidate(mover, ['empty'], 'dest'), /None of the other wallets/);
  assert.equal(checkEvmAddress(HARDHAT_0.toLowerCase()), HARDHAT_0);
  assert.throws(() => checkEvmAddress('0x123'), /not an EVM address/);
  assert.throws(() => checkSolanaAddress('nope'), /not a Solana wallet/);
  assert.equal(checkSolanaAddress(Keypair.generate().publicKey.toBase58()).length > 30, true);
});

test('launch tiers and networks come from the deployment records', () => {
  assert.deepEqual(launchTiers(NET).map(t => [t.id, t.startUsd, t.graduationUsd]), [['lowcap', 3000, 30000], ['standard', 20000, 100000]]);
  assert.deepEqual(launchNetworks([NET, { key: 'x', kind: 'evm', v2: {} }, { key: 'solana-mainnet', kind: 'solana' }]).map(n => n.key), ['base-mainnet']);
});

test('links are sorted into X, Telegram, Discord and website; errors stay plain', () => {
  assert.deepEqual(sortLinks('https://twitter.com/a\nt.me/b discord.gg/c https://site.io/x'), { twitter: 'https://twitter.com/a', telegram: 'https://t.me/b', discord: 'https://discord.gg/c', website: 'https://site.io/x' });
  assert.match(friendly(new Error('insufficient funds for gas * price + value')), /Not enough funds/);
  assert.match(friendly({ message: `bad ${'0x' + 'f'.repeat(64)}` }), /Something went wrong/, 'never repeats a long hex string');
});

/* ---------- Telegram ---------- */
test('Telegram: private chats only, commands, buttons and photos become engine events', () => {
  const from = { id: 7, username: 'me' }, chat = { id: 7, type: 'private' };
  assert.equal(toEvent({ message: { from, chat: { id: -1, type: 'group' }, text: '/start' } }), null, 'groups are ignored');
  assert.deepEqual(toEvent({ message: { from, chat, text: '/import@ElpidaBot evm', message_id: 3 } }, 'ElpidaBot'), { userId: 'tg:7', platform: 'telegram', account: '@me', chatId: 7, type: 'command', command: 'import', args: ['evm'], messageId: 3 });
  assert.equal(toEvent({ message: { from, chat, text: '/start@OtherBot' } }, 'ElpidaBot').type, 'text');
  assert.equal(toEvent({ callback_query: { id: 'q', from, data: 'ok:ab', message: { chat, message_id: 9 } } }).type, 'button');
  assert.equal(toEvent({ message: { from, chat, photo: [{ file_id: 's' }, { file_id: 'l', file_size: 10 }] } }).fileId, 'l');
  assert.equal(toEvent({ message: { from: { ...from, is_bot: true }, chat, text: 'x' } }), null);
});

test('Telegram: markup is escaped, buttons fit, picture types are sniffed', () => {
  assert.equal(toHtml('**A** <b> `x&y`'), '<b>A</b> &lt;b&gt; <code>x&amp;y</code>');
  assert.equal(keyboard([[{ label: 'Go', data: 'x'.repeat(80) }]]).inline_keyboard[0][0].callback_data.length, 64);
  assert.equal(imageType(Buffer.from('89504e470d0a1a0a0000', 'hex')), 'image/png');
  assert.equal(imageType(Buffer.from('ffd8ffe0', 'hex')), 'image/jpeg');
  assert.equal(imageType(Buffer.from('<svg>')), null);
});

test('Telegram: polls only while this server holds the failover lock, and a Confirm card loses its buttons when pressed', async () => {
  const calls = [];
  let active = false, updatesServed = 0;
  const api = { call: async (method, params) => {
    calls.push({ method, params });
    if (method === 'getUpdates') { updatesServed++; return updatesServed === 1 ? [{ update_id: 5, callback_query: { id: 'q', from: { id: 1 }, data: 'ok:12', message: { chat: { id: 1, type: 'private' }, message_id: 4 } } }] : []; }
    return { message_id: 1 };
  } };
  const handled = [];
  const bot = new TelegramBot({ api, engine: { handle: async e => { handled.push(e); } }, canRun: () => active, sleep: () => new Promise(r => setTimeout(r, 5)) });
  bot.running = true; const loop = bot.poll();
  await new Promise(r => setTimeout(r, 30));
  assert.equal(calls.filter(c => c.method === 'getUpdates').length, 0, 'standby does not poll');
  active = true;
  await new Promise(r => setTimeout(r, 60));
  await bot.stop(); await loop.catch(() => {});
  assert.ok(calls.some(c => c.method === 'getUpdates'));
  assert.equal(bot.offset, 6);
  assert.equal(handled[0].data, 'ok:12');
  assert.ok(calls.some(c => c.method === 'editMessageReplyMarkup' && c.params.message_id === 4));
  assert.ok(calls.some(c => c.method === 'answerCallbackQuery'));
});

test('the bots stay off without both secrets, and their database is copied to the standby', () => {
  assert.equal(botConfig({}).enabled, false);
  assert.match(botConfig({ TELEGRAM_BOT_TOKEN: '1:x' }).reason, /ELPIDA_BOT_WALLET_KEY/);
  assert.equal(botConfig({ TELEGRAM_BOT_TOKEN: '1:x', ELPIDA_BOT_WALLET_KEY: 'bad' }).enabled, false);
  assert.equal(botConfig({ TELEGRAM_BOT_TOKEN: '1:x', ELPIDA_BOT_WALLET_KEY: '07'.repeat(32) }).enabled, true);
  assert.ok(REPLICA_FILES.includes('chat-bots.sqlite'));
  assert.equal(walletAad('tg:1', 'evm', '0xA'), 'elpida-bot-wallet:tg:1:evm:0xA');
});

/* ---------- trading and token tools (PR 3) ---------- */
import { profitOf } from '../apps/bots/core/tokens.mjs';

test('profit and loss counts what was spent, got back and is still held', () => {
  const trades = [{ side: 'buy', native: '100', tokens: '1000' }, { side: 'sell', native: '80', tokens: '500' }];
  const p = profitOf(trades, 500n, 60n);
  assert.equal(p.spent, 100n); assert.equal(p.received, 80n); assert.equal(p.pnl, 40n); assert.equal(p.pnlPct, 40);
  assert.equal(profitOf([], 5n, 1n).pnlPct, null);
});

test('token tools: a send outside your wallets needs the code, one between your wallets does not; trades check the pair', async () => {
  const h = harness();
  const TOKEN = '0x' + 'c'.repeat(40), sent = [];
  h.engine.tokenTools = {
    findToken: async (_n, _p, a) => ({ address: a.toLowerCase() === TOKEN ? TOKEN : a, symbol: a.toLowerCase() === TOKEN ? 'HOPE' : 'USDP', native: a.toLowerCase() === TOKEN, feeBps: 125, launchpad: {} }),
    tokenBalance: async () => 1000n * 10n ** 18n,
    quoteTrade: async ({ amountIn }) => ({ out: amountIn, minimum: amountIn }),
    executeTrade: async () => ({ hash: '0x' + 'd'.repeat(64), minimum: 1n }),
    sendToken: async args => { sent.push(args); return '0x' + 'e'.repeat(64); },
    lockToken: async () => ({ hash: '0x' + 'f'.repeat(64), id: 1 }),
  };
  let m = await h.say('command', { command: 'lock' });
  assert.match(m.text, /not set up/, 'no lock contract on this network');
  await h.say('command', { command: 'buy' });
  await h.say('button', { data: 'kc:base-mainnet' });
  m = await h.say('text', { text: '0x' + '9'.repeat(40) });
  assert.match(m.text, /trades against a token/);
  await h.say('command', { command: 'sell' });
  await h.say('button', { data: 'kc:base-mainnet' });
  await h.say('text', { text: TOKEN });
  m = await h.say('text', { text: '5000' });
  assert.match(m.text, /more than this wallet holds/);
  // Send to an outside address: needs the authenticator code.
  m = await h.say('command', { command: '2fa' });
  const secret = m.text.match(/`([A-Z2-7]{32})`/)[1];
  await h.say('text', { text: codeAt(secret, stepOf(h.now())) });
  await h.say('command', { command: 'send' });
  await h.say('button', { data: 'kc:base-mainnet' });
  await h.say('text', { text: TOKEN });
  await h.say('button', { data: 'ka:50%' });
  m = await h.say('text', { text: Wallet.createRandom().address });
  assert.match(m.text, /authenticator code/);
  m = await h.say('button', { data: buttonData(m).find(d => d.startsWith('ok:')) });
  assert.match(m.text, /6-digit/);
  assert.equal(sent.length, 0);
  h.advance(30_000);
  await h.say('text', { text: codeAt(secret, stepOf(h.now())) });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].amount, 500n * 10n ** 18n);
  // Send to one of your own wallets: no code.
  const other = h.engine.wallets.generate(h.user, 'evm');
  await h.say('command', { command: 'send' });
  await h.say('button', { data: 'kc:base-mainnet' });
  await h.say('text', { text: TOKEN });
  await h.say('button', { data: `kw:${h.engine.wallets.defaultWallet(h.user, 'evm').id}` });
  await h.say('button', { data: 'ka:25%' });
  m = await h.say('button', { data: `kto:${other.id}` });
  assert.match(m.text, /one of your wallets/);
  await h.say('button', { data: buttonData(m).find(d => d.startsWith('ok:')) });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].to, other.address);
});
