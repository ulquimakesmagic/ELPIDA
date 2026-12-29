// Back buttons on every screen and step (Malik, 24 Dec 2026: "checking that every procedure or command indepth has a back
// button to easily go back instead of just a cancel or home"). No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';
import { navKind } from '../apps/bots/core/nav.mjs';

const KEY = Buffer.alloc(32, 4);
const NET = { key: 'base-mainnet', name: 'Base', kind: 'evm', mainnet: true, explorer: 'https://basescan.org', nativeCurrency: { symbol: 'ETH', decimals: 18 },
  v2: { shared: { factory: '0x' + '1'.repeat(40), hook: '0x' + '2'.repeat(40), model: 'v2.3-hook', treasury: '0x' + '9'.repeat(40) }, lowcap: { factory: '0x' + '3'.repeat(40), hook: '0x' + '4'.repeat(40), model: 'lowcap-hook', terms: { startMcapUsd: 3000, graduationMcapUsd: 30000, launchFeeUsd: 10, virtualToken: '1000000000000000000000000000' } } },
  v4: { poolManager: '0x' + '5'.repeat(40) } };

function harness() {
  const t = 1_000_000_000_000;
  const store = new BotStore(':memory:', { now: () => t }), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY, now: () => t });
  const sent = [];
  const provider = { getBalance: async () => 10n ** 18n, getFeeData: async () => ({ maxFeePerGas: 10n ** 9n }) };
  const launcher = { quote: async ({ feeBps = 125, firstBuy = 0n, from }) => ({ tier: { id: 'lowcap' }, feeBps, minFeeBps: 100, fee: 4n * 10n ** 15n, launchValue: 4_040_000_000_000_000n, feeUsd: 10, vQ: 10n ** 19n, vT: 0n, cap: 10n ** 17n, firstBuy, tokens: firstBuy * 1000n, total: 4_040_000_000_000_000n + firstBuy, gasCost: 6_500_000n * 10n ** 9n, balance: from ? await provider.getBalance(from) : null, symbol: 'ETH', decimals: 18 }), execute: async () => ({}) };
  const engine = new BotEngine({ store, wallets, codes, networks: [NET], providerFor: () => provider, now: () => t, launcher, eventsPerMinute: 1000, market: async () => [], publishMetadata: async () => 'ipfs://x' });
  const io = { send: async m => { sent.push(m); return {}; }, deleteIncoming: async () => {} };
  const user = 'tg:5', say = async (type, extra) => { await engine.handle({ userId: user, platform: 'telegram', account: '@m', type, ...extra }, io); return sent.at(-1); };
  return { store, engine, sent, say, user };
}
const data = m => (m?.buttons ?? []).flat().map(b => b.data).filter(Boolean);
/** Data for a card's button: its id is in the card's Refresh button. */
const on = (m, key, v = null) => `${key}:${data(m).find(d => d.startsWith('xr:')).split(':')[1]}${v == null ? '' : `:${v}`}`;
const back = m => data(m).find(d => d.startsWith('back:'));

test('which presses go into the history: screens yes; changes, reviews, secrets and pictures no', () => {
  assert.equal(navKind({ type: 'button', data: 'wal' }), 'screen');
  assert.equal(navKind({ type: 'button', data: 'menu' }), 'root');
  assert.equal(navKind({ type: 'button', data: 'ok:ab12' }), 'root');
  assert.equal(navKind({ type: 'button', data: 'slip:300' }), 'skip');
  assert.equal(navKind({ type: 'button', data: 'gen:evm' }), 'screen', 'asks how many');
  assert.equal(navKind({ type: 'button', data: 'gen:evm:3' }), 'skip', 'makes wallets');
  assert.equal(navKind({ type: 'button', data: 'al:c1:x' }), 'screen', 'asks for a custom level');
  assert.equal(navKind({ type: 'button', data: 'al:c1:2500' }), 'skip', 'sets an alert');
  assert.equal(navKind({ type: 'command', command: 'wallets' }), 'command');
  assert.equal(navKind({ type: 'command', command: 'import', args: ['secret'] }), 'root');
  assert.equal(navKind({ type: 'text', text: 'k' }, { flow: 'import' }), 'skip');
  assert.equal(navKind({ type: 'text', text: 'Hope' }, { flow: 'launch' }), 'screen');
  assert.equal(navKind({ type: 'photo' }, { flow: 'launch' }), 'skip');
});

test('the launch flow goes back one step at a time, with the earlier choices kept, and from its first step to Home', async () => {
  const h = harness();
  let m = await h.say('command', { command: 'launch' });
  assert.equal(back(m), 'back:0', 'the first step has Back as well as Cancel');
  assert.ok(data(m).includes('cancel'));
  m = await h.say('button', { data: 'lc:base-mainnet' });
  assert.match(m.text, /starting market cap/);
  m = await h.say('button', { data: back(m) });
  assert.match(m.text, /network/i, 'back on the network step');
  assert.equal(h.engine.session(h.user).step, 'chain');
  m = await h.say('button', { data: 'lc:base-mainnet' });
  m = await h.say('button', { data: 'lt:lowcap' });
  const nameStep = m.text;
  m = await h.say('text', { text: 'Hope Coin' });
  assert.notEqual(m.text, nameStep, 'on to the next step');
  m = await h.say('button', { data: back(m) });
  assert.equal(m.text, nameStep, 'Back from a typed answer shows the question again');
  assert.equal(h.engine.session(h.user).step, 'name');
  assert.equal(h.engine.session(h.user).draft.chain, 'base-mainnet');
  assert.equal(h.engine.session(h.user).draft.tier, 'lowcap', 'earlier choices kept');
  m = await h.say('button', { data: back(m) });
  assert.match(m.text, /starting market cap/);
  assert.equal(h.engine.session(h.user).draft.tier, undefined, 'the step it goes back to is open again');
  // Back to Home from the first step closes the flow, so a later message is not read as a token name.
  await h.say('command', { command: 'launch' });
  m = await h.say('button', { data: 'back:0' });
  assert.match(m.text, /\*\*Elpida\*\*/);
  assert.equal(h.engine.session(h.user).flow, null);
});

test('screens inside screens go back to the one they came from; a refresh never goes back to itself', async () => {
  const h = harness();
  await h.say('command', { command: 'wallets' });
  let m = await h.say('button', { data: 'def' });
  assert.match(m.text, /Which wallet should be the default/);
  m = await h.say('button', { data: back(m) });
  assert.match(m.text, /EVM wallets/);
  assert.equal(back(m), 'back:0', 'nothing came before the command, so Back is Home');
  m = await h.say('command', { command: 'rewards' });
  m = await h.say('button', { data: back(m) });
  assert.match(m.text, /EVM wallets/, 'Back from a typed command is the screen before it');
  m = await h.say('command', { command: 'rewards' });
  m = await h.say('button', { data: 'rw:cb' });
  assert.ok(data(m).includes('rw'), 'Back to Rewards');
  m = await h.say('button', { data: 'rw:cb' });      // Refresh
  m = await h.say('button', { data: 'rw' });
  m = await h.say('button', { data: 'rw:rf' });
  m = await h.say('button', { data: 'rwl:0' });
  m = await h.say('button', { data: back(m) });
  assert.match(m.text, /\*\*Referral\*\*/, 'Back from the referred list to the Referral screen');
});

test('a change is never made again by Back, and a review goes back to the step before it', async () => {
  const h = harness();
  await h.say('command', { command: 'settings' });
  await h.say('button', { data: 'slip:300' });
  let m = await h.say('button', { data: 'slip:500' });
  m = await h.say('button', { data: back(m) });
  assert.equal(h.engine.slippageOf(h.user), 500, 'Back did not set 3% again');
  assert.match(m.text, /Settings/);
  // Remove a wallet: the review has Back to the list, and the review is closed by it.
  await h.say('command', { command: 'generate', args: ['evm', '1'] });
  await h.say('command', { command: 'wallets' });
  m = await h.say('button', { data: 'rm' });
  const pick = data(m).find(d => /^rm:\d+$/.test(d));
  m = await h.say('button', { data: pick });
  assert.match(m.text, /Remove .* from your list\?/);
  assert.ok(back(m), 'the review has Back');
  m = await h.say('button', { data: back(m) });
  assert.match(m.text, /Remove which wallet/);
  assert.equal(h.engine.session(h.user).pending, null, 'the review is closed');
  // After a cancelled review the path starts again.
  m = await h.say('button', { data: pick });
  m = await h.say('button', { data: data(m).find(d => d.startsWith('no:')) });
  assert.equal(back(m), undefined);
});

test('a typed key never goes into the history, and an old Back goes Home', async () => {
  const h = harness();
  await h.say('command', { command: 'import' });
  await h.say('button', { data: 'imp:evm' }).catch(() => {});
  const SECRET = '0x' + 'ab'.repeat(32);
  await h.say('text', { text: SECRET });
  assert.ok(!JSON.stringify([...(h.engine.navs?.values() ?? [])]).includes('abab'), 'no key kept');
  const m = await h.say('button', { data: 'back:999' });
  assert.match(m.text, /\*\*Elpida\*\*/);
});

test('a token card\'s inner screens (orders, alerts, a custom amount) go back to the card', async () => {
  const h = harness();
  const BNB = { key: 'bnb-mainnet', name: 'BNB Chain', kind: 'evm', mainnet: true, chainId: 56, explorer: 'https://x.example', nativeCurrency: { symbol: 'BNB', decimals: 18 }, v2: { shared: { treasury: '0x' + 'f'.repeat(40) } } };
  h.engine.networks.push(BNB);
  h.engine.tokenTools = { findToken: async () => { throw new Error('not Elpida'); }, tokenBalance: async () => 3n * 10n ** 18n };
  h.engine.anyTokenTools = { lookup: async () => [], evmToken: async (p, a) => ({ address: a, symbol: 'FOMO', name: 'Fomo', decimals: 18 }), evmQuote: async a => ({ out: a.amountIn / 1000n }) };
  let card = await h.say('text', { text: '0x04f23F6510664a154a54dB920C910f9116C37777' });
  assert.match(card.text, /several networks/);
  card = await h.say('button', { data: data(card).find(d => d.startsWith('xc:') && d.endsWith(':bnb-mainnet')) });
  assert.match(card.text, /FOMO/);
  assert.ok(back(card), 'the card goes back to the network question');
  for (const key of ['xo:', 'xa:']) {
    let m = await h.say('button', { data: on(card, key.slice(0, -1)) });
    assert.ok(back(m), `${key} has Back`);
    m = await h.say('button', { data: back(m) });
    assert.match(m.text, /FOMO/);
    assert.ok(data(m).some(d => d.startsWith('xo:')), 'back on the token card');
  }
  let m = await h.say('button', { data: on(card, 'xa') });
  m = await h.say('button', { data: data(m).find(d => /^al:\w+:x$/.test(d)) });
  assert.match(m.text, /When do you want to be alerted/);
  m = await h.say('button', { data: back(m) });
  assert.match(m.text, /Alert for \[\$FOMO\]\(\S+?\)/);
  assert.equal(h.engine.session(h.user).flow, null, 'the custom level question is closed');
});

// 25 Dec 2026: "there are still places without the back button" (the key picker from /export had only Cancel).
test('a picker opened by a typed command, with only Cancel, also has Back to Home', async () => {
  const h = harness();
  h.engine.codes.enabled = () => true;
  let m = await h.say('command', { command: 'export' });
  assert.match(m.text, /Which wallet's key do you want to see\?/);
  assert.equal(back(m), 'back:0');
  m = await h.say('button', { data: 'back:0' });
  assert.match(m.text, /\*\*Elpida\*\*/);
  // From Wallets, the same picker goes back to Wallets.
  await h.say('command', { command: 'wallets' });
  m = await h.say('button', { data: 'exp' });
  m = await h.say('button', { data: back(m) });
  assert.match(m.text, /EVM wallets/);
});

// 25 Dec 2026: "links should be embedded".
test('transaction links are named links, drawn as links on Telegram', async () => {
  const { toHtml } = await import('../apps/bots/telegram/bot.mjs');
  const h = harness();
  h.engine.solanaConnection = () => ({});
  assert.equal(h.engine.txLink('solana', 'abc123'), '{e:receipt} [View on Solscan](https://solscan.io/tx/abc123)');
  assert.equal(h.engine.txLink('base-mainnet', '0xfeed'), '{e:receipt} [View on Basescan](https://basescan.org/tx/0xfeed)');
  assert.equal(toHtml('Sent.\n[View on Solscan](https://solscan.io/tx/abc)'), 'Sent.\n<a href="https://solscan.io/tx/abc">View on Solscan</a>');
  assert.equal(toHtml('[x](javascript:alert(1))'), '[x](javascript:alert(1))', 'only https links');
  assert.equal(toHtml('[a](https://x.io/?a=1&b=2)'), '<a href="https://x.io/?a=1&amp;b=2">a</a>');
  const { TelegramBot } = await import('../apps/bots/telegram/bot.mjs');
  assert.ok(TelegramBot.isReceipt(h.engine.txLink('solana', '4WqbZhsp6MNiBDM6aRuYPkqGn5h4kLTB8p')), 'still kept as a receipt');
});

// 25 Dec 2026: "if a user exports their wallet hope it doesn't give them access to someone else's wallet?"
test('one user can never reach another user\'s wallet, by button, review or key', async () => {
  const h = harness();
  await h.say('command', { command: 'start' });
  const other = 'tg:6';
  h.engine.wallets.ensureDefaults(other, 'telegram');
  const theirs = h.engine.wallets.defaultWallet(other, 'evm');
  assert.equal(h.store.wallet(h.user, theirs.id), null, 'every lookup is by the owner as well as the id');
  h.engine.codes.enabled = () => true;
  for (const data of [`exp:${theirs.id}`, `setdef:${theirs.id}`, `rm:${theirs.id}`]) {
    const m = await h.say('button', { data });
    assert.match(m.text, /Wallet not found/, data);
  }
  assert.equal(h.engine.session(h.user).pending, null, 'no review was made for their wallet');
  assert.throws(() => h.engine.wallets.secret(h.user, theirs.id), /Wallet not found/);
  // Even a copied sealed key opens only for its owner and its address.
  const { open, walletAad } = await import('../apps/bots/core/keystore.mjs');
  const row = h.store.db.prepare('SELECT sealed, kind, address FROM bot_wallets WHERE id = ?').get(theirs.id);
  assert.ok(open(KEY, row.sealed, walletAad(other, row.kind, row.address)), 'it opens for its owner');
  assert.throws(() => open(KEY, row.sealed, walletAad(h.user, row.kind, row.address)), err => !(err instanceof TypeError), 'and fails for anyone else');
  assert.equal(h.engine.wallets.defaultWallet(other, 'evm').id, theirs.id, 'their default is untouched');
});

// 25 Dec 2026: "back buttons still not in some commands" (screens opened by a command had only Home).
test('every command\'s screen has Back', async () => {
  const commands = ['rewards', 'cashback', 'referral', 'referrals', 'stats', 'help', 'wallets', 'balance', 'generate', 'import', 'export', '2fa', 'withdraw', 'split', 'consolidate', 'launch',
    'launches', 'buy', 'sell', 'send', 'burn', 'lock', 'positions', 'deposit', 'cash', 'orders', 'alerts', 'trending', 'runners', 'search', 'chains', 'settings', 'docs', 'support', 'myid'];
  for (const codes of [false, true]) for (const command of commands) {
    const h = harness();
    h.engine.codes.enabled = () => codes;
    const m = await h.say('command', { command });
    assert.ok(m.buttons.flat().some(b => /^Back\b/.test(b.label)), `/${command} has Back`);
  }
  // Home itself has nowhere to go back to.
  const h = harness();
  for (const command of ['start', 'home', 'cancel']) assert.equal(back(await h.say('command', { command })), undefined, command);
});

test('a command typed in the middle of a flow goes back to that step, with the answers kept', async () => {
  const h = harness();
  await h.say('command', { command: 'launch' });
  await h.say('button', { data: 'lc:base-mainnet' });
  const step = await h.say('button', { data: 'lt:lowcap' });
  let m = await h.say('command', { command: 'balance' });
  assert.match(m.text, /Balances/);
  m = await h.say('button', { data: back(m) });
  assert.equal(m.text, step.text);
  assert.equal(h.engine.session(h.user).draft.tier, 'lowcap');
});
