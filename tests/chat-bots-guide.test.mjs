// /guide (Ulquiorra, 29 Dec 2026: "a /guide command to guide user on every part of the bot and also showing that blue buy
// is usdc and green is native chain"). No network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine, HELP } from '../apps/bots/core/engine.mjs';
import { GUIDE } from '../apps/bots/core/guide.mjs';
import { ICONS, drawIcons } from '../apps/bots/core/icons.mjs';
import { BUTTON_CHARS, buttonWidth } from '../apps/bots/core/nav.mjs';
import { COMMANDS as TG, keyboard } from '../apps/bots/telegram/bot.mjs';
import { toDiscord, commandDefinitions } from '../apps/bots/discord/bot.mjs';

const net = (key, name, symbol, extra = {}) => ({ key, name, kind: 'evm', mainnet: true, nativeCurrency: { symbol, decimals: 18 }, v2: { shared: {} }, ...extra });
const NETS = [net('base-mainnet', 'Base', 'ETH'), net('bnb-mainnet', 'BNB Chain', 'BNB'), net('hyperevm-mainnet', 'HyperEVM', 'HYPE'),
  net('robinhood-mainnet', 'Robinhood Chain', 'ETH', { payoutStable: { address: '0x' + '7'.repeat(40), symbol: 'USDG', decimals: 6 } })];

function harness({ cash = true, user = 'tg:7' } = {}) {
  const now = () => 1_000_000_000_000, store = new BotStore(':memory:', { now }), masterKey = Buffer.alloc(32, 9), sent = [];
  const engine = new BotEngine({ store, wallets: new WalletService({ store, masterKey }), codes: new CodeGuard({ store, masterKey, now }), networks: NETS, now, eventsPerMinute: 10_000,
    providerFor: () => ({ getBalance: async () => 0n }), solanaConnection: () => (cash ? { getBalance: async () => 0 } : null), publishMetadata: async () => 'ipfs://x' });
  engine.cashOn = () => cash; engine.cashReaches = () => true; engine.cashLines = async () => [];
  const io = { send: async m => { sent.push(m); return {}; }, deleteIncoming: async () => {} };
  const say = async (type, extra) => { sent.length = 0; await engine.handle({ userId: user, platform: user.startsWith('dc') ? 'discord' : 'telegram', account: '@u', type, ...extra }, io); return sent.at(-1); };
  return { engine, say, user, sent };
}
const flat = m => m.buttons.flat(), topicsOf = m => flat(m).filter(b => /^gd:/.test(b.data ?? '')).map(b => b.data.slice(3));

test('/guide lists every topic, and Next reads them all in order with a way back on each', async () => {
  const h = harness(), menu = await h.say('command', { command: 'guide' }), topics = topicsOf(menu);
  assert.deepEqual(topics, GUIDE.map(t => t.key));
  assert.ok(flat(menu).some(b => b.data === 'menu'));
  let m = await h.say('button', { data: `gd:${topics[0]}` }); const seen = [topics[0]];
  assert.ok(!flat(m).some(b => b.label === 'Previous'));
  for (let next; (next = flat(m).find(b => b.label === 'Next')); ) { seen.push(next.data.slice(3)); m = await h.say('button', { data: next.data }); for (const l of ['Previous', 'Topics', 'Back', 'Home']) assert.ok(flat(m).some(b => b.label === l), `${next.data} has ${l}`); }
  assert.deepEqual(seen, topics);
  assert.match((await h.say('command', { command: 'guide', args: ['cash'] })).text, /\*\*Cash\*\* · /);
  assert.match((await h.say('command', { command: 'guide', args: ['constructor'] })).text, /\*\*Guide\*\*/, 'an unknown topic shows the list');
});

test('every page is short, uses known icons, fits a phone, and never speaks as "I" or names an admin command', async () => {
  for (const opts of [{}, { cash: false }, { user: 'dc:7' }]) {
    const h = harness(opts), topics = topicsOf(await h.say('command', { command: 'guide' })), pages = [...topics, 'colours:buy', 'colours:sell', ...(opts.cash === false ? [] : ['colours:cashbuy', 'colours:cashsell'])];
    for (const key of ['', ...pages]) {
      const m = await h.say('button', { data: key ? `gd:${key}` : 'gd' });
      if (key) assert.ok(!/\*\*Guide\*\*/.test(m.text), `${key} opens its page`);
      assert.ok(drawIcons(m.text).length < 1900, `${key} fits a Discord message`);
      assert.ok(!/undefined|null|NaN|\bI\b|\bI'll\b|\/admin|broadcast/.test(m.text), `${key}: ${m.text}`);
      for (const [, icon] of m.text.matchAll(/\{e:(\w+)\}/g)) assert.ok(Object.hasOwn(ICONS, icon), `${key}: ${icon}`);
      for (const row of m.buttons) for (const b of row) { assert.ok(ICONS[b.icon] || !b.icon); assert.ok(buttonWidth(b) <= BUTTON_CHARS[row.length], `${key}: "${b.label}" is too long for a row of ${row.length}`); }
      if (opts.user) assert.ok(!toDiscord(m).content.endsWith('…'));
    }
  }
});

test('the colour page shows green for the network\'s coin, blue for USDC and red for selling, as on a real card', async () => {
  const h = harness(), m = await h.say('button', { data: 'gd:colours' }), by = label => flat(m).find(b => b.label === label);
  assert.deepEqual(['Buy with SOL', 'Buy with USDC', 'Sell for SOL', 'Sell for USDC'].map(l => by(l).style), ['success', 'primary', 'danger', 'danger']);
  assert.match(m.text, /\{e:solana\} SOL on Solana/); assert.match(m.text, /ETH on Base and Robinhood Chain/); assert.match(m.text, /BNB on BNB Chain/); assert.match(m.text, /USDG on Robinhood Chain/);
  assert.equal(keyboard(m.buttons, {}).inline_keyboard.flat().find(b => /Buy with USDC/.test(b.text)).style, 'primary', 'the colour reaches Telegram');
  // The card itself: if its colours change, this page must too.
  const [buy, sell] = [h.engine.cashCardRows({ chain: 'base-mainnet' }, 'c1', h.user).flat().filter(b => /^c[bx]:/.test(b.data)), h.engine.cashCardRows({ chain: 'base-mainnet' }, 'c1', h.user).flat().filter(b => /^cs:/.test(b.data))];
  assert.ok(buy.length && buy.every(b => b.style === 'primary' && b.icon === 'usdc')); assert.ok(sell.length && sell.every(b => b.style === 'danger'));
  const card = h.engine.cardMessage(h.user, 'c1', { chain: 'base-mainnet', address: '0x' + 'c'.repeat(40), symbol: 'HOPE', name: 'Hope', dex: null }, { coin: 0n, nat: { symbol: 'ETH', decimals: 18 } });
  assert.ok(flat(card).filter(b => /^(xb:|xx:c1:buy)/.test(b.data)).every(b => b.style === 'success')); assert.ok(flat(card).filter(b => /^(xs:|xx:c1:sell)/.test(b.data)).every(b => b.style === 'danger'));
});

test('an example button explains itself and starts nothing', async () => {
  const h = harness();
  for (const [key, says] of [['buy', /spends SOL/], ['cashbuy', /spends your cash/], ['sell', /brings back SOL/], ['cashsell', /into your cash/]]) {
    const m = await h.say('button', { data: `gd:colours:${key}` });
    assert.match(m.text, says); assert.match(m.text, /Nothing was traded/);
    const s = h.engine.session(h.user); assert.equal(s.pending, null); assert.equal(s.flow, null);
  }
});

test('what a front-end or server does not offer is left out: no cash pages without cash, no alerts on Discord', async () => {
  const off = harness({ cash: false }), t = topicsOf(await off.say('command', { command: 'guide' }));
  assert.ok(!t.includes('cash')); const m = await off.say('button', { data: 'gd:colours' });
  assert.ok(!/USDC|USDG|Blue/.test(m.text)); assert.ok(!flat(m).some(b => /USDC/.test(b.label)));
  assert.match((await off.say('button', { data: 'gd:colours:cashbuy' })).text, /Button colours/);
  const dc = harness({ user: 'dc:7' }); assert.ok(!topicsOf(await dc.say('command', { command: 'guide' })).includes('alerts'));
});

test('the guide is easy to find: the command lists, Home and /help; its shortcuts all open something', async () => {
  assert.ok(TG.some(([c]) => c === 'guide')); assert.ok(commandDefinitions().some(c => c.name === 'guide')); assert.ok(HELP.includes('/guide'));
  const h = harness();
  for (const command of ['start', 'help']) assert.ok(flat(await h.say('command', { command })).some(b => b.data === 'gd'), command);
  const c = h.engine.guideContext(h.user);
  // Every "go:" shortcut and every /command a page names is a real command.
  const names = new Set(GUIDE.flatMap(t => [...(t.open?.(c) ?? []).map(b => b.data).filter(d => d.startsWith('go:')).map(d => d.slice(3)), ...[...t.lines(c).join('\n').matchAll(/(?:^|[\s*`])\/([a-z0-9]+)/g)].map(x => x[1])]));
  assert.ok(names.size > 15);
  const listed = new Set(TG.map(([x]) => x));
  for (const n of names) assert.ok(listed.has(n) || n === 'search', `/${n}`);
});
