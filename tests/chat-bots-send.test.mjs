// Send to a username (Ulquiorra, 26 Dec 2026). No network: fake chains, and a fake Telegram that says who holds a name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Wallet } from 'ethers';
import { Keypair, PublicKey } from '@solana/web3.js';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';
import { parseUsername, cleanName, surelyFailed, SEND_WAIT_MS } from '../apps/bots/core/send-user.mjs';
import { EvmMover, SolanaMover } from '../apps/bots/core/transfers.mjs';
import { codeAt, stepOf } from '../apps/bots/core/totp.mjs';
import { startBots } from '../apps/bots/index.mjs';

const KEY = Buffer.alloc(32, 9), E18 = 10n ** 18n;
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', JUNK = '0x' + 'c'.repeat(40), HOPE = '0x' + 'a'.repeat(40);
const NET = { key: 'base-mainnet', name: 'Base', kind: 'evm', mainnet: true, explorer: 'https://basescan.org', nativeCurrency: { symbol: 'ETH', decimals: 18 }, payoutStable: { address: USDC, symbol: 'USDC', decimals: 6 } };

function harness({ solana = false } = {}) {
  let t = 1_000_000_000_000;
  const store = new BotStore(':memory:', { now: () => t }), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY, now: () => t });
  const sent = [], delivered = [], moves = [], profiles = new Map(), native = new Map(), tokens = new Map(), state = { deliverFails: false, telegramDown: false, sendError: null };
  const provider = { getBalance: async a => native.get(a) ?? 0n, getFeeData: async () => ({ maxFeePerGas: 10n ** 9n }) };
  const connection = { getBalance: async k => Number(native.get(k.toBase58()) ?? 0n) };
  const engine = new BotEngine({ store, wallets, codes, networks: [NET], providerFor: () => provider, solanaConnection: () => (solana ? connection : null), now: () => t, eventsPerMinute: 1000,
    market: async () => [{ chain: 'base-mainnet', address: HOPE, symbol: 'HOPE' }], deliver: async (to, m) => { if (state.deliverFails) throw Object.assign(new Error('blocked'), { code: 403 }); delivered.push({ to, ...m }); return {}; } });
  engine.telegramProfile = async id => { if (state.telegramDown) throw Object.assign(new Error('x'), { code: 'timeout' }); const p = profiles.get(String(id)); if (!p) throw Object.assign(new Error('chat not found'), { code: 400 }); return { id: Number(id), ...p }; };
  // Token reads and transfers are faked at the mover; plans and the native coin run the real code.
  const info = { [USDC]: { symbol: 'USDC', decimals: 6 }, [JUNK]: { symbol: 'USDC', decimals: 18 }, [HOPE]: { symbol: 'HOPE', decimals: 18 } };
  const key = a => Object.keys(info).find(k => k.toLowerCase() === a.toLowerCase());
  engine.tokenInfo = async (_c, a) => { if (!key(a)) throw new Error('That address is not a token on this network.'); return { address: key(a), ...info[key(a)] }; };
  engine.holdings = async (user, chain, owners) => { if (chain === 'solana') return []; const seen = new Set(engine.evmCandidates(user, chain).map(a => key(a)).filter(Boolean)); return [...seen].map(a => ({ address: a, ...info[a], amount: owners.reduce((n, o) => n + (tokens.get(`${a}:${o}`) ?? 0n), 0n) })).filter(x => x.amount > 0n); };
  const real = engine.mover.bind(engine);
  const go = async (from, to, value, opts, token = null) => { if (state.sendError) throw state.sendError; moves.push({ from, to, value, token, opts }); return token || !solana ? '0x' + String(moves.length).padStart(64, '0') : 'S'.repeat(87); };
  engine.mover = chain => { const m = real(chain); m.send = (signer, to, value, o) => go(signer.address ?? signer.publicKey.toBase58(), to, value, o); return m; };
  engine.assetMover = (chain, asset) => { const m = engine.mover(chain); return !asset ? m : { symbol: asset.symbol, decimals: asset.decimals, native: m, balance: async a => tokens.get(`${asset.address}:${a}`) ?? 0n, gas: a => m.balance(a), feeTo: async () => 90_000n * 10n ** 9n, send: (signer, to, value, o) => go(signer.address, to, value, o, asset.address) }; };
  const person = (id, username) => {
    const user = `tg:${id}`, account = username ? `@${username}` : user;
    const io = { send: async m => { sent.push(m); return {}; }, deleteIncoming: async () => {} };
    if (username) profiles.set(String(id), { username, first_name: `Name ${id}` });
    return { id: user, say: async (type, extra) => { await engine.handle({ userId: user, platform: 'telegram', account, type, ...extra }, io); return sent.at(-1); },
      wallet: kind => wallets.defaultWallet(user, kind).address };
  };
  return { store, wallets, engine, sent, delivered, moves, profiles, native, tokens, state, person, advance: ms => { t += ms; }, now: () => t };
}
const data = m => (m?.buttons ?? []).flat().map(b => b.data).filter(Boolean);
const ok = m => data(m).find(d => d.startsWith('ok:'));
async function pair(opts) {
  const h = harness(opts), a = h.person(1, 'alice'), b = h.person(2, 'Bob_B');
  await a.say('command', { command: 'menu' }); await b.say('command', { command: 'menu' });
  h.native.set(a.wallet('evm'), E18); h.native.set(a.wallet('solana'), 10n ** 9n);
  return { h, a, b };
}
/** Alice's send up to the recipient question. */
async function toWhom(a, { asset = 'native', amount = '0.5', chain = 'base-mainnet' } = {}) {
  await a.say('command', { command: 'send' });
  await a.say('button', { data: `sn:c:${chain}` });
  await a.say('button', { data: `sn:t:${asset}` });
  return a.say('text', { text: amount });
}

test('usernames are read in every form people type them; names are printed without markup or links', () => {
  for (const x of ['@bob_b', 'bob_b', 't.me/bob_b', 'https://t.me/bob_b']) assert.equal(parseUsername(x), 'bob_b');
  for (const x of ['', '@bo', '1bob', 'bob b', '0x' + '1'.repeat(40), 'a'.repeat(33)]) assert.equal(parseUsername(x), null);
  assert.equal(cleanName('**Bob** [x](https://evil.com)`'), 'Bob x https evil com');
});

test('the native coin goes to a username: the review names the person and address, and both get a linked receipt', async () => {
  const { h, a, b } = await pair();
  let m = await toWhom(a);
  assert.match(m.text, /@username/);
  m = await a.say('text', { text: '@bob_b' });
  assert.match(m.text, /0\.5 ETH/); assert.match(m.text, /@Bob_B\*\* \(Name 2\)/);
  assert.match(m.text, /cannot be reversed/);
  assert.match(m.text, /2FA is off/, '2FA is advised, not required'); assert.ok(data(m).includes('go:2fa'));
  assert.equal(h.moves.length, 0, 'nothing before Confirm');
  const confirm = ok(m);
  m = await a.say('button', { data: confirm });
  assert.equal(h.moves.length, 1);
  assert.deepEqual({ ...h.moves[0] }, { from: a.wallet('evm'), to: b.wallet('evm'), value: E18 / 2n, token: null, opts: { waitMs: SEND_WAIT_MS } });
  assert.match(m.text, /Sent/); assert.match(m.text, /basescan\.org\/tx\//);
  assert.equal(h.delivered.length, 1); assert.equal(h.delivered[0].to, 'tg:2');
  assert.match(m.text, /\{e:receipt\}/); assert.match(h.delivered[0].text, /\{e:receipt\}/);
  assert.match(h.delivered[0].text, /0\.5 ETH/); assert.match(h.delivered[0].text, /@alice/); assert.match(h.delivered[0].text, /basescan\.org\/tx\//);
  await a.say('button', { data: confirm });
  assert.equal(h.moves.length, 1, 'a review works once');
  assert.ok(data(await toWhom(a, { amount: '0.1' })).includes('sn:u:tg:2'), 'Bob is offered next time');
  m = await a.say('button', { data: 'sn:u:tg:2' });
  assert.match(m.text, /Review your send/);
});

test('with an authenticator code on, the send waits for it; a wrong code sends nothing', async () => {
  const { h, a } = await pair();
  const secret = (await a.say('command', { command: '2fa' })).text.match(/`([A-Z2-7]{32})`/)[1];
  await a.say('text', { text: codeAt(secret, stepOf(h.now())) });
  await toWhom(a);
  let m = await a.say('text', { text: '@bob_b' });
  assert.match(m.text, /asked for your authenticator code/);
  m = await a.say('button', { data: ok(m) });
  assert.match(m.text, /6-digit/);
  await a.say('text', { text: '000000' });
  assert.equal(h.moves.length, 0);
  h.advance(30_000);
  await a.say('text', { text: codeAt(secret, stepOf(h.now())) });
  assert.equal(h.moves.length, 1);
});

test('someone who never opened the bot gets an invite, and nothing is sent or held', async () => {
  const { h, a } = await pair();
  await toWhom(a);
  let m = await a.say('text', { text: '@stranger' });
  assert.match(m.text, /@stranger\*\* is not among/); assert.match(m.text, /start=ref_/);
  assert.ok(m.buttons.flat().some(b => /^https:\/\/t\.me\/share\/url/.test(b.url ?? '')));
  m = await a.say('text', { text: '@bob_b' });
  assert.match(m.text, /Review your send/, 'another name can be typed straight away');
  assert.equal(h.moves.length, 0);
});

test('a username that moved to someone else never pays its old owner', async () => {
  const { h, a, b } = await pair();
  // Bob gave the name up; the bot has not heard from him since.
  h.profiles.set('2', { username: 'bob_new', first_name: 'Bob' });
  await toWhom(a);
  let m = await a.say('text', { text: '@bob_b' });
  assert.match(m.text, /is not among/);
  // Carol takes the name and opens the bot: the send goes to her.
  const c = h.person(3, 'bob_b'); await c.say('command', { command: 'menu' });
  assert.equal(h.store.username('tg:2'), null, 'the old owner loses the name');
  m = await a.say('text', { text: '@bob_b' });
  assert.match(m.text, /Name 3/);
  assert.equal(h.engine.session(a.id).pending.payload.to, c.wallet('evm')); assert.notEqual(c.wallet('evm'), b.wallet('evm'));
  // The name moves again between the review and Confirm.
  h.profiles.set('3', { username: 'carol', first_name: 'Carol' });
  m = await a.say('button', { data: ok(m) });
  assert.match(m.text, /changed hands/); assert.equal(h.moves.length, 0);
});

test('nothing is sent when Telegram cannot be asked, the receiver changed wallet, or the name is your own', async () => {
  const { h, a, b } = await pair();
  await toWhom(a);
  h.state.telegramDown = true;
  assert.match((await a.say('text', { text: '@bob_b' })).text, /That username could not be checked/);
  h.state.telegramDown = false;
  assert.match((await a.say('text', { text: '@alice' })).text, /That is you/);
  const m = await a.say('text', { text: '@bob_b' });
  h.wallets.setDefault(b.id, h.wallets.generate(b.id, 'evm').id);
  assert.match((await a.say('button', { data: ok(m) })).text, /changed their wallet/);
  h.store.ban('tg:2', 'tg:9');
  await toWhom(a);
  assert.match((await a.say('text', { text: '@bob_b' })).text, /cannot receive/);
  assert.equal(h.moves.length, 0);
});

test('USDC and tokens: listed when held, sent whole at 100%, and a token Elpida does not know carries its address', async () => {
  const { h, a, b } = await pair(), from = a.wallet('evm');
  h.tokens.set(`${USDC}:${from}`, 25_000_000n); h.tokens.set(`${JUNK}:${from}`, 7n * E18); h.tokens.set(`${HOPE}:${from}`, 9n * E18);
  await a.say('command', { command: 'send', args: ['@bob_b'] });
  let m = await a.say('button', { data: 'sn:c:base-mainnet' });
  assert.match(m.text, /USDC: 25/);
  await a.say('button', { data: `sn:t:${USDC}` });
  m = await a.say('button', { data: 'sn:p:100' });
  assert.match(m.text, /Review your send/, 'the name given with /send is used'); assert.match(m.text, /\*\*25 USDC\*\*/); assert.ok(!m.text.includes('Token:'));
  await a.say('button', { data: ok(m) });
  assert.equal(h.moves[0].token, USDC); assert.equal(h.moves[0].value, 25_000_000n); assert.ok(!h.delivered[0].text.includes('does not know this token'));
  // A token that calls itself USDC.
  await a.say('command', { command: 'send', args: [JUNK] });
  await a.say('button', { data: 'sn:c:base-mainnet' });
  await a.say('text', { text: '7' });
  m = await a.say('text', { text: '@bob_b' });
  assert.ok(m.text.includes(`Token: \`${JUNK}\``));
  await a.say('button', { data: ok(m) });
  assert.match(h.delivered[1].text, /does not know this token/); assert.ok(h.delivered[1].text.includes(JUNK));
  // An Elpida token, part of the holding.
  await toWhom(a, { asset: 'other', amount: HOPE });
  await a.say('text', { text: '50%' });
  m = await a.say('text', { text: 'bob_b' });
  await a.say('button', { data: ok(m) });
  assert.equal(h.moves[2].value, 9n * E18 / 2n);
  // Bob can send all three on; only the Elpida token joins his positions.
  const seen = h.engine.evmCandidates(b.id, 'base-mainnet').map(x => x.toLowerCase());
  for (const x of [USDC, JUNK, HOPE]) assert.ok(seen.includes(x.toLowerCase()));
  assert.deepEqual(h.store.knownTokens(b.id), [{ network: 'base-mainnet', token: HOPE }].map(x => Object.assign(Object.create(null), x)));
});

test('amounts are checked against the balance and the network fee', async () => {
  const { h, a } = await pair();
  assert.match((await toWhom(a, { amount: '2' })).text, /more than this wallet holds/);
  await a.say('text', { text: '1' });
  let m = await a.say('text', { text: '@bob_b' });
  assert.match(m.text, /not enough for that amount plus the network fee/);
  m = await a.say('text', { text: '100%' });
  assert.match(m.text, /@username/, 'the next message is a new amount');
  m = await a.say('text', { text: '@bob_b' });
  await a.say('button', { data: ok(m) });
  assert.equal(h.moves[0].value, E18 - 21_000n * 10n ** 9n * 12n / 10n, 'everything but the fee');
  h.tokens.set(`${USDC}:${a.wallet('evm')}`, 5n); h.native.set(a.wallet('evm'), 0n);
  await toWhom(a, { asset: USDC, amount: '100%' });
  assert.match((await a.say('text', { text: '@bob_b' })).text, /ETH for the network fee/);
});

test('the amount step has a Custom button that asks for a typed amount (Malik, 26 Dec 2026)', async () => {
  const { a } = await pair();
  await a.say('command', { command: 'send' });
  await a.say('button', { data: 'sn:c:base-mainnet' });
  let m = await a.say('button', { data: 'sn:t:native' });
  assert.deepEqual(m.buttons[0].map(b => b.label), ['25%', '50%', '100%', 'Custom']);
  m = await a.say('button', { data: 'sn:x' });
  assert.match(m.text, /Type how much ETH to send, like 0\.5/); assert.equal(m.input?.max, 40);
  assert.match((await a.say('text', { text: '0.25' })).text, /@username/, 'the typed amount is taken');
});

test('Solana: SOL goes to their Solana wallet, and Solana\'s minimum balance is explained first', async () => {
  const { h, a, b } = await pair({ solana: true });
  await toWhom(a, { chain: 'solana', amount: '0.0001' });
  assert.match((await a.say('text', { text: '@bob_b' })).text, /at least 0\.00089 SOL/);
  await a.say('text', { text: '0.9995' });
  assert.match((await a.say('text', { text: '@bob_b' })).text, /Solana refuses/);
  await a.say('text', { text: '100%' });
  const m = await a.say('text', { text: '@bob_b' });
  await a.say('button', { data: ok(m) });
  assert.equal(h.moves[0].value, 10n ** 9n - 5000n); assert.equal(h.moves[0].to, b.wallet('solana'));
  assert.match(h.delivered[0].text, /solscan\.io\/tx/);
});

test('an unclear result is never called a failure: no "try again", and the transaction is linked', async () => {
  const { h, a } = await pair(), hash = '0x' + 'f'.repeat(64);
  const send = async error => { h.state.sendError = error; await toWhom(a); const m = await a.say('text', { text: '@bob_b' }); return a.say('button', { data: ok(m) }); };
  let m = await send(Object.assign(new Error('timeout'), { code: 'TIMEOUT', hash }));
  assert.match(m.text, /could not be confirmed/); assert.match(m.text, /Do not send it again/); assert.ok(m.text.includes(hash)); assert.ok(!/try again/i.test(m.text));
  m = await send(Object.assign(new Error('insufficient funds'), { code: 'INSUFFICIENT_FUNDS' }));
  assert.match(m.text, /Not enough funds/);
  assert.equal(h.delivered.length, 0, 'the receiver hears only about money that moved');
  assert.deepEqual(h.store.auditLog('tg:1', 4).map(r => r.action), ['send_failed', 'send_started', 'send_unknown', 'send_started']);
  assert.equal(surelyFailed(new Error('fetch failed')), false);
});

test('the movers put the transaction hash on an error that came after it was sent', async () => {
  const hash = '0x' + 'b'.repeat(64), waits = [];
  const signer = { sendTransaction: async () => ({ hash, wait: async (...x) => { waits.push(x); throw Object.assign(new Error('timeout'), { code: 'TIMEOUT' }); } }) };
  await assert.rejects(new EvmMover(NET, {}).send(signer, USDC, 1n, { waitMs: 5 }), e => e.hash === hash);
  await assert.rejects(new EvmMover(NET, {}).send(signer, USDC, 1n), e => e.hash === hash);
  assert.deepEqual(waits, [[1, 5], []]);
  const kp = Keypair.generate();
  const connection = { sendTransaction: async (tx, signers) => { tx.recentBlockhash = PublicKey.default.toBase58(); tx.feePayer = kp.publicKey; tx.sign(...signers); throw new Error('fetch failed'); } };
  await assert.rejects(new SolanaMover(connection).send(kp, Keypair.generate().publicKey.toBase58(), 1n), e => /^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(e.hash) && !surelyFailed(e));
});

test('when the receiver cannot be messaged, the sender is told', async () => {
  const { h, a } = await pair();
  h.state.deliverFails = true;
  await toWhom(a);
  let m = await a.say('text', { text: '@bob_b' });
  m = await a.say('button', { data: ok(m) });
  assert.match(m.text, /@Bob_B could not be messaged/); assert.equal(h.moves.length, 1);
});

test('username to username only: addresses are refused, and no screen, receipt, alert or error shows a wallet', async () => {
  for (const solana of [false, true]) {
    const { h, a, b } = await pair({ solana }), chain = solana ? 'solana' : 'base-mainnet', own = h.wallets.generate(a.id, solana ? 'solana' : 'evm');
    h.sent.length = 0;
    let m = await toWhom(a, { chain, amount: '0.1' });
    assert.ok(!data(m).some(x => x.startsWith('sn:o')), 'own wallets are not offered');
    for (const text of [solana ? Keypair.generate().publicKey.toBase58() : Wallet.createRandom().address, own.address]) {
      m = await a.say('text', { text });
      assert.match(m.text, /usernames only.*\/withdraw/);
    }
    await a.say('text', { text: '@nobody_here' });
    m = await a.say('text', { text: '@bob_b' });
    await a.say('button', { data: ok(m) });
    assert.equal(h.moves.length, 1);
    h.state.sendError = new Error('fetch failed');
    await toWhom(a, { chain, amount: '0.1' });
    m = await a.say('text', { text: '@bob_b' });
    assert.match((await a.say('button', { data: ok(m) })).text, /could not be confirmed/);
    h.state.sendError = Object.assign(new Error(`rejected: ${h.moves[0].from} to ${h.moves[0].to}`), { name: 'SendTransactionError' });
    await toWhom(a, { chain, amount: '0.1' });
    m = await a.say('text', { text: '@bob_b' });
    assert.match((await a.say('button', { data: ok(m) })).text, /rejected: .* to their wallet/);
    const shown = JSON.stringify([h.sent, h.delivered]);
    for (const w of [...h.store.wallets(a.id), ...h.store.wallets(b.id)]) for (const part of [w.address, w.address.slice(0, 6), w.address.slice(-4)]) assert.ok(!shown.includes(part), `${w.label} is not shown`);
  }
});

test('the running bot asks Telegram who a user is, and keeps a delivered receipt in the chat', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { const method = String(url).split('/').pop(); calls.push({ method, body: JSON.parse(init.body) }); if (method === 'getUpdates') await new Promise(r => setTimeout(r, 20)); return { status: 200, json: async () => ({ ok: true, result: method === 'getChat' ? { id: 7, username: 'x_y_z' } : method === 'getUpdates' ? [] : { message_id: 55 } }) }; };
  const bots = await startBots({ env: { TELEGRAM_BOT_TOKEN: `12345:${'a'.repeat(35)}`, ELPIDA_BOT_WALLET_KEY: '07'.repeat(32) }, dbPath: ':memory:', networks: [NET], providerFor: () => ({}), solanaConnection: () => null, fetchImpl });
  try {
    assert.equal((await bots.engine.liveProfile('tg:7')).username, 'x_y_z');
    assert.equal(calls.find(c => c.method === 'getChat').body.chat_id, '7');
    await bots.engine.deliver('tg:7', { text: `[View](https://basescan.org/tx/0x${'a'.repeat(64)})` });
    assert.ok(bots.telegram.marked(bots.telegram.kept, 7, 55));
  } finally { await bots.close(); }
});
