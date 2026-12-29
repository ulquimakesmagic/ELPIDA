// Withdrawals (Malik, 26 Dec 2026): the coin or the network's dollar, any share or amount, and 2FA advised but not
// required unless it is on. No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Wallet } from 'ethers';
import { Keypair } from '@solana/web3.js';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';
import { SolanaMover } from '../apps/bots/core/transfers.mjs';
import { codeAt, stepOf } from '../apps/bots/core/totp.mjs';
import { USDC_MINT } from '../apps/bots/core/cash.mjs';

const KEY = Buffer.alloc(32, 5), DOLLAR = '0x' + 'd'.repeat(40);
const NET = { key: 'base-mainnet', name: 'Base', kind: 'evm', mainnet: true, explorer: 'https://basescan.org', nativeCurrency: { symbol: 'ETH', decimals: 18 }, payoutStable: { address: DOLLAR, symbol: 'USDC', decimals: 6 } };
const SIG = '5'.repeat(88), HASH = '0x' + 'a'.repeat(64);

/** sol, usdc: base units the wallet holds. to: what a receiving address holds. send(m): replaces a transfer. */
function harness({ sol = 2_800_000n, usdc = 12_500_000n, to = 1_000_000_000n, send = null, held = [] } = {}) {
  let t = 1_000_000_000_000;
  const store = new BotStore(':memory:', { now: () => t }), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY, now: () => t });
  const sent = [], moved = [], user = 'tg:9', provider = { getBalance: async () => 10n ** 18n, getFeeData: async () => ({ maxFeePerGas: 10n ** 9n }) };
  const engine = new BotEngine({ store, wallets, codes, networks: [NET, { ...NET, key: 'elysium-mainnet', name: 'Elysium', payoutStable: undefined }], providerFor: () => provider, solanaConnection: () => ({}), now: () => t, eventsPerMinute: 1000, market: async () => [], publishMetadata: async () => 'ipfs://x' });
  const mine = a => a === wallets.defaultWallet(user, 'solana').address || a === wallets.defaultWallet(user, 'evm').address;
  const push = (asset, hash) => async (_signer, dest, value) => { if (send) return send(); moved.push({ asset, to: dest, value }); return hash; };
  engine.mover = chain => {
    if (chain === 'solana') return Object.assign(new SolanaMover({}), { balance: async a => (mine(a) ? sol : to), send: push('SOL', SIG) });
    return { symbol: 'ETH', decimals: 18, balance: async () => 10n ** 18n, feePerTransfer: async () => 10n ** 14n, sweepable: async () => 10n ** 18n - 10n ** 14n, send: push('ETH', HASH) };
  };
  engine.assetMover = (chain, asset) => (asset ? { symbol: asset.symbol, decimals: asset.decimals, balance: async () => usdc, gas: async () => (chain === 'solana' ? sol : 10n ** 18n), feeTo: async () => (chain === 'solana' ? 2_044_280n : 10n ** 14n), send: push(asset.address, chain === 'solana' ? SIG : HASH) } : engine.mover(chain));
  engine.holdings = async (u, chain) => (chain === 'solana' ? held.map(t => ({ ...t, amount: usdc })) : []);
  engine.tokenInfo = async (chain, address) => { const t = held.find(x => x.address === address); if (!t) throw new Error('That address is not a token on this network.'); return t; };
  const io = { send: async m => { sent.push(m); return {}; }, deleteIncoming: async () => {} };
  engine.deliver = async () => {};
  const say = async (type, extra) => { await engine.handle({ userId: user, platform: 'telegram', account: '@m', type, ...extra }, io); return sent.at(-1); };
  const tap = d => say('button', { data: d }), type = text => say('text', { text });
  const open = async (chain = 'solana', asset = 'native') => { await say('command', { command: 'withdraw' }); await tap(`tc:${chain}`); return asset ? tap(`ta:${asset}`) : sent.at(-1); };
  return { store, engine, sent, moved, user, say, tap, type, open, advance: ms => { t += ms; }, now: () => t };
}
const flat = m => (m?.buttons ?? []).flat(), data = m => flat(m).map(b => b.data).filter(Boolean);
const confirm = m => data(m).find(d => d.startsWith('ok:'));
const solAddress = () => Keypair.generate().publicKey.toBase58();

test('Solana shows the SOL and USDC balances and asks which to withdraw', async () => {
  const h = harness(), m = await h.open('solana', null);
  assert.match(m.text, /0\.0028 SOL/); assert.match(m.text, /12\.5 USDC/);
  assert.deepEqual(data(m).slice(0, 2), ['ta:native', 'ta:dollar']);
  const amount = await h.tap('ta:dollar');
  assert.match(amount.text, /holds 12\.5 USDC/);
  assert.deepEqual(data(amount).slice(0, 5), ['tp:25', 'tp:50', 'tmax', 'tx:pct', 'tx:amt']);
  assert.ok(flat(amount).some(b => b.label === 'X USDC'));
});

test('a network with no dollar offers its coin and tokens; one with a dollar offers it too', async () => {
  const h = harness();
  assert.deepEqual(data(await h.open('elysium-mainnet', null)).slice(0, 2), ['ta:native', 'ta:other']);
  assert.match((await h.open('elysium-mainnet')).text, /holds 1 ETH on Elysium/);
  assert.deepEqual(data(await h.open('base-mainnet', null)).slice(0, 2), ['ta:native', 'ta:dollar']);
});

test('without 2FA a withdrawal goes ahead after Confirm, and the review advises turning it on', async () => {
  const h = harness(), to = solAddress();
  await h.open('solana', 'dollar');
  await h.tap('tx:pct');
  await h.type('40');
  let m = await h.type(to);
  assert.match(m.text, /Review your withdrawal/); assert.match(m.text, /5 USDC on Solana/); assert.match(m.text, /Network fee: about 0\.002044 SOL/);
  assert.match(m.text, /2FA is off/); assert.doesNotMatch(m.text, /you will be asked for your authenticator code/);
  assert.ok(data(m).includes('go:2fa'));
  assert.equal(h.moved.length, 0, 'nothing before Confirm');
  m = await h.tap(confirm(m));
  assert.deepEqual(h.moved, [{ asset: USDC_MINT, to, value: 5_000_000n }]);
  assert.match(m.text, /Sent 5 USDC/); assert.match(m.text, /\{e:receipt\} \[View on Solscan\]/);
});

test('with 2FA on, the code is always asked, also when it was turned on after the review', async () => {
  const h = harness(), to = solAddress();
  let m = await h.say('command', { command: '2fa' });
  const secret = m.text.match(/`([A-Z2-7]{32})`/)[1];
  await h.open('solana', 'dollar'); await h.type('2.5');
  const review = await h.type(to);
  assert.match(review.text, /2FA is off/, 'a setup that was never finished does not count as on');
  h.engine.codes.check(h.user, codeAt(secret, stepOf(h.now())));
  m = await h.tap(confirm(review));
  assert.match(m.text, /6-digit/); assert.equal(h.moved.length, 0);
  m = await h.type('000000');
  assert.match(m.text, /not right/); assert.equal(h.moved.length, 0);
  h.advance(30_000);
  await h.type(codeAt(secret, stepOf(h.now())));
  assert.equal(h.moved[0].value, 2_500_000n);
  // The next review says so, with no 2FA button.
  await h.open('solana', 'dollar'); await h.tap('tmax');
  m = await h.type(to);
  assert.match(m.text, /you will be asked for your authenticator code/); assert.ok(!data(m).includes('go:2fa'));
});

test('keys are never exported without 2FA: the command and its buttons ask to turn it on', async () => {
  const h = harness(), offer = m => { assert.match(m.text, /Turn on 2FA to export a key/); assert.ok(data(m).includes('go:2fa')); assert.equal(confirm(m), undefined); };
  offer(await h.say('command', { command: 'export' }));
  for (const w of h.store.wallets(h.user)) offer(await h.tap(`exp:${w.id}`));
  for (const kind of ['evm', 'solana']) offer(await h.tap(`exp:all-${kind}`));
  await h.say('command', { command: '2fa' });
  offer(await h.say('command', { command: 'export' }));
  for (const w of h.store.wallets(h.user)) assert.ok(!h.sent.some(m => m.text.includes(h.engine.wallets.secret(h.user, w.id))));
});

const DAY = 24 * 60 * 60_000;
/** Turns 2FA on through the bot; returns the secret. */
async function turnOn(h) {
  const m = await h.say('command', { command: '2fa' }), secret = m.text.match(/`([A-Z2-7]{32})`/)[1];
  await h.type(codeAt(secret, stepOf(h.now())));
  return secret;
}
const hasKey = (h, list) => h.store.wallets(h.user).some(w => list.some(m => m.text.includes(h.engine.wallets.secret(h.user, w.id))));

test('keys stay locked for 24 hours after 2FA is turned on, with an alert then and at each refused export', async () => {
  const h = harness(), alerts = []; h.engine.deliver = async (id, m) => { alerts.push({ id, ...m }); };
  const secret = await turnOn(h);
  assert.equal(alerts.length, 1); assert.equal(alerts[0].id, h.user);
  assert.match(alerts[0].text, /2FA was just turned on/); assert.match(alerts[0].text, /If not, someone is using your Telegram account/);
  const w = h.store.wallets(h.user)[0];
  for (const [i, go] of [() => h.say('command', { command: 'export' }), () => h.tap(`exp:${w.id}`), () => h.tap('exp:all-evm')].entries()) {
    const m = await go();
    assert.match(m.text, /You can export keys in 24 hours/); assert.equal(confirm(m), undefined);
    assert.equal(alerts.length, i + 2); assert.match(alerts.at(-1).text, /tried to export a wallet key/);
  }
  h.advance(DAY - 60_000);
  assert.match((await h.tap(`exp:${w.id}`)).text, /in 1 minute\./);
  assert.ok(!hasKey(h, h.sent));
  h.advance(60_000);
  const m = await h.tap(`exp:${w.id}`), told = alerts.length;
  await h.tap(confirm(m));
  assert.ok((await h.type(codeAt(secret, stepOf(h.now())))).text.includes(h.engine.wallets.secret(h.user, w.id)));
  assert.equal(alerts.length, told, 'no alert once the wait is over');
});

test('someone who already had 2FA on does not wait; ordinary codes never restart the wait', async () => {
  const h = harness(), secret = await turnOn(h), w = h.store.wallets(h.user)[0];
  h.store.updateUser(h.user, { totp_since: null }); // as every row from before this change
  h.advance(30_000);
  await h.tap(confirm(await h.tap(`exp:${w.id}`)));
  assert.equal((await h.type(codeAt(secret, stepOf(h.now())))).secret, true);
  assert.equal(h.engine.codes.exportWait(h.user), 0);
});

test('turning 2FA off and on, or moving it, starts the wait again, even with a review already open', async () => {
  const h = harness(); await turnOn(h); h.advance(DAY);
  const w = h.store.wallets(h.user)[0];
  // Off (as support would) and on again.
  h.store.updateUser(h.user, { totp_enabled: 0, totp_sealed: null });
  await turnOn(h);
  assert.match((await h.tap(`exp:${w.id}`)).text, /in 24 hours/);
  h.advance(DAY);
  // Moved to a new phone while an export review waits for Confirm.
  const ok = confirm(await h.tap(`exp:${w.id}`)), { secret } = h.engine.codes.begin(h.user, 'x'), before = h.sent.length;
  await h.tap(ok);
  await h.type(codeAt(secret, stepOf(h.now())));
  assert.ok(h.sent.slice(before).some(m => /in 24 hours/.test(m.text)));
  assert.ok(!hasKey(h, h.sent));
});

test('where the bot cannot message first, the alert follows as a reply', async () => {
  const h = harness(); h.engine.deliver = async () => { throw new Error('Only Telegram users can be messaged.'); };
  await turnOn(h);
  assert.match(h.sent.at(-1).text, /2FA was just turned on/);
  await h.say('command', { command: 'export' });
  assert.match(h.sent.at(-1).text, /tried to export/);
});

test('custom amounts and percents: typed at the amount step or after X, and refused when they cannot work', async () => {
  const h = harness({ sol: 1_000_000_000n }), draft = () => h.engine.session(h.user).draft;
  await h.open(); await h.type('12.5%');
  assert.equal(draft().amount, '125000000');
  await h.open(); await h.tap('tx:amt'); await h.type('0.2');
  assert.equal(draft().amount, '200000000');
  await h.open(); await h.tap('tx:pct');
  assert.match((await h.type('140')).text, /percent above 0 and up to 100/);
  await h.type('10'); assert.equal(draft().amount, '100000000');
  await h.open(); assert.match((await h.type('3')).text, /holds 1 SOL, less than that/);
  assert.equal(h.engine.session(h.user).step, 'amount', 'and it can be typed again');
  assert.match((await h.type('0')).text, /above zero/);
});

test('SOL: 99.99% leaves room for the fee; amounts Solana would refuse are explained', async () => {
  const h = harness({ sol: 1_000_000n }), to = solAddress();
  await h.open(); await h.type('99.99%');
  let m = await h.type(to);
  await h.tap(confirm(m));
  assert.equal(h.moved[0].value, 995_000n, 'everything but the network fee');
  await h.open(); await h.type('50%');
  assert.match((await h.type(to)).text, /keep less than 0\.00089 SOL/);
  const fresh = harness({ sol: 1_000_000_000n, to: 0n });
  await fresh.open(); await fresh.type('0.0001');
  assert.match((await fresh.type(solAddress())).text, /at least 0\.00089 SOL/);
});

test('a dollar withdrawal without the coin for its fee is refused before the review', async () => {
  const h = harness({ sol: 10_000n });
  await h.open('solana', 'dollar'); await h.tap('tmax');
  const m = await h.type(solAddress());
  assert.match(m.text, /needs about 0\.002044 SOL for the network fee/); assert.equal(confirm(m), undefined);
});

test('addresses that would lose the coins are refused', async () => {
  const h = harness();
  await h.say('command', { command: 'start' });
  const step = async a => { await h.open('base-mainnet', 'dollar'); await h.tap('tmax'); return (await h.type(a)).text; };
  assert.match(await step(h.engine.wallets.defaultWallet(h.user, 'evm').address), /withdrawing from/);
  assert.match(await step(DOLLAR), /would be lost/);
  assert.match(await step('0x' + '0'.repeat(40)), /would be lost/);
  assert.match(await step(Wallet.createRandom().address), /Review your withdrawal/);
});

test('a transfer that went out but was not confirmed never says try again', async () => {
  for (const [error, link] of [[Object.assign(new Error('Transaction was not confirmed in 30.00 seconds'), { signature: SIG }), true], [Object.assign(new Error('timeout'), { code: 'TIMEOUT' }), false]]) {
    const h = harness({ send: () => { throw error; } });
    await h.open('solana', 'dollar'); await h.tap('tmax');
    const m = await h.tap(confirm(await h.type(solAddress())));
    assert.match(m.text, /withdrawal could not be confirmed/); assert.match(m.text, /not paid twice/); assert.doesNotMatch(m.text, /Try again|Nothing was sent/);
    assert.equal(/View on Solscan/.test(m.text), link);
    assert.equal(h.store.auditLog(h.user)[0].action, 'withdraw_unknown');
  }
  const h = harness({ send: () => { throw new Error('insufficient funds for gas'); } });
  await h.open('solana', 'dollar'); await h.tap('tmax');
  assert.match((await h.tap(confirm(await h.type(solAddress())))).text, /Nothing was sent/);
});

test('Back from a custom amount returns to the amount step, still on the same asset', async () => {
  const h = harness();
  await h.open('solana', 'dollar');
  let m = await h.tap('tx:pct');
  m = await h.tap(data(m).find(d => d.startsWith('back:')));
  assert.match(m.text, /holds 12\.5 USDC/);
});

test('any held token can be withdrawn to an address: listed or pasted, with the same amounts, 2FA advice and receipt', async () => {
  const PEPE = { address: solAddress(), program: 'p', decimals: 6, symbol: 'PEPE', taxBps: 100 }, USDC = { address: USDC_MINT, program: 'p', decimals: 6, symbol: 'USDC' };
  const h = harness({ held: [USDC, PEPE] }), to = solAddress();
  let m = await h.open('solana', null);
  assert.match(m.text, /PEPE: 12\.5/); assert.ok(data(m).includes(`ta:${PEPE.address}`));
  assert.ok(!data(m).includes(`ta:${USDC_MINT}`), 'USDC is listed once');
  m = await h.tap(`ta:${PEPE.address}`);
  assert.match(m.text, /holds 12\.5 PEPE/);
  await h.type('40%');
  assert.match((await h.type(PEPE.address)).text, /would be lost/);
  m = await h.type(to);
  assert.ok(m.text.includes(PEPE.address), 'the review shows which token'); assert.match(m.text, /takes 1\.00% of every transfer/); assert.match(m.text, /2FA is off/);
  m = await h.tap(confirm(m));
  assert.deepEqual(h.moved, [{ asset: PEPE.address, to, value: 5_000_000n }]);
  assert.match(m.text, /Sent 5 PEPE/); assert.match(m.text, /\{e:receipt\} \[View on Solscan\]/);
  await h.open('solana', null);
  assert.match((await h.type(PEPE.address)).text, /holds 12\.5 PEPE/, 'pasted straight away');
  await h.open('solana', 'other');
  assert.match((await h.type(solAddress())).text, /not a token/);
  assert.match((await h.type(PEPE.address)).text, /holds 12\.5 PEPE/);
});

test('tokens that cannot be read are said to be unread, and the coin can still be withdrawn', async () => {
  const h = harness(); h.engine.holdings = async () => { throw new Error('timeout'); };
  const m = await h.open('solana', null);
  assert.match(m.text, /other tokens could not be read/); assert.ok(data(m).includes('ta:native'));
});
