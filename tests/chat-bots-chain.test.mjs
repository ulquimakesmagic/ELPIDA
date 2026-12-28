// A chat-bot launch through the real V2 contracts on a local chain (tests/helpers/v2-fixture.mjs): a generated bot
// wallet is funded, walks the whole Telegram flow and launches with the same factory call as the launch page. Then the
// split and consolidate flows move real ETH between the user's wallets. Local only, no real funds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Contract, parseEther } from 'ethers';
import { v2Fixture, LAUNCH_FEE, v4Art } from './helpers/v2-fixture.mjs';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';
import { quoteLaunch } from '../apps/bots/core/evm-launch.mjs';

const KEY = Buffer.alloc(32, 9);
const ERC20 = ['function balanceOf(address) view returns(uint256)', 'function symbol() view returns(string)'];
const DEAD = '0x000000000000000000000000000000000000dEaD';

const BOT_FEE_TO = '0x' + '7'.repeat(40);
test('a bot wallet launches on the V2 launchpad, splits and consolidates ETH, trades, burns and locks', { timeout: 240_000 }, async t => {
  const f = await v2Fixture(t);
  const tokenLock = await f.deploy(v4Art('ElpidaTokenLock'));
  const net = { key: 'local-v2', name: 'Local chain', kind: 'evm', mainnet: false, explorer: '', nativeCurrency: { symbol: 'ETH', decimals: 18 },
    v2: { shared: { factory: f.factory.target, hook: f.hook.target, router: f.router.target, model: 'v2-hook', treasury: BOT_FEE_TO } }, v4: { poolManager: f.manager.target }, tokenLock: { address: tokenLock.target } };
  const store = new BotStore(':memory:');
  const wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY });
  const sent = [], published = [];
  const engine = new BotEngine({ store, wallets, codes, networks: [net], providerFor: () => f.provider, eventsPerMinute: 1000, publishMetadata: async (_n, body) => { published.push(body); return 'ipfs://bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy'; } });
  const io = { send: async m => { sent.push(m); return {}; }, deleteIncoming: async () => {} };
  const say = async (type, extra) => { await engine.handle({ userId: 'tg:1', platform: 'telegram', account: '@a', type, ...extra }, io); return sent.at(-1); };
  const data = m => (m.buttons ?? []).flat().map(b => b.data);

  await say('command', { command: 'start' });
  const main = wallets.defaultWallet('tg:1', 'evm');
  await (await f.signers[0].sendTransaction({ to: main.address, value: parseEther('2') })).wait();

  const q = await quoteLaunch({ net, tier: 'standard', provider: f.provider, from: main.address });
  assert.equal(q.fee, LAUNCH_FEE);
  assert.ok(q.cap > 0n && q.minFeeBps === 100);

  await say('command', { command: 'launch' });
  await say('button', { data: 'lc:local-v2' });               // one tier: straight to the name
  await say('text', { text: 'Bot Hope' });
  await say('text', { text: 'BHOPE' });
  await say('photo', { photo: { dataUrl: 'data:image/png;base64,iVBORw0KGgo=' } });
  await say('button', { data: 'lskip:description' });
  await say('button', { data: 'lskip:links' });
  await say('button', { data: 'lf:125' });
  let m = await say('text', { text: '0.05' });
  assert.match(m.text, /Review your launch/, m.text);
  m = await say('button', { data: data(m).find(d => d.startsWith('ok:')) });
  assert.match(m.text, /BHOPE is live on Local chain/, m.text);
  const [launch] = store.launches('tg:1');
  assert.ok(launch.token);
  const token = new Contract(launch.token, ERC20, f.provider);
  assert.equal(await token.symbol(), 'BHOPE');
  assert.ok(await token.balanceOf(main.address) > 0n, 'the first buy landed in the bot wallet');
  const info = await f.hook.launchOf(launch.token);
  assert.equal(info.feeBps ?? 125n, 125n);
  assert.equal(published[0].symbol, 'BHOPE');

  // Split 0.1 ETH to each of 2 new wallets, then gather it back.
  await say('command', { command: 'split' });
  await say('button', { data: 'tc:local-v2' });
  await say('button', { data: 'ta:native' });
  await say('button', { data: 'st:new:2' });
  m = await say('text', { text: '0.1' });
  await say('button', { data: data(m).find(d => d.startsWith('ok:')) });
  const others = store.wallets('tg:1', 'evm').filter(w => w.id !== main.id);
  assert.equal(others.length, 2);
  for (const w of others) assert.equal(await f.provider.getBalance(w.address), parseEther('0.1'));
  await say('command', { command: 'consolidate' });
  await say('button', { data: 'tc:local-v2' });
  await say('button', { data: 'ta:native' });
  m = await say('button', { data: `cd:${main.id}` });
  await say('button', { data: data(m).find(d => d.startsWith('ok:')) });
  assert.match(sent.at(-1).text, /from 2 wallets is now in/, sent.at(-1).text);
  for (const w of others) assert.ok(await f.provider.getBalance(w.address) < parseEther('0.001'), 'each kept only its fee margin');
  // Buy with a second wallet, sell half, then burn and lock some of the creator's tokens.
  const second = others[0];
  await say('command', { command: 'buy' });
  await say('button', { data: 'kc:local-v2' });
  m = await say('text', { text: launch.token });
  assert.ok(data(m).includes(`kw:${second.id}`), m.text);
  await (await f.signers[0].sendTransaction({ to: second.address, value: parseEther('0.5') })).wait();
  await say('button', { data: `kw:${second.id}` });
  m = await say('button', { data: 'ka:0.1' });
  assert.match(m.text, /Review your buy/, m.text);
  assert.doesNotMatch(m.text, /Elpida (bot )?fee|Route|Cashback|Blue buttons|before the trade stops|Trading fee/, 'reviews and cards stay lean (22 Dec 2026)');
  const feeBefore = await f.provider.getBalance(BOT_FEE_TO);
  m = await say('button', { data: data(m).find(d => d.startsWith('ok:')) });
  assert.match(m.text, /Bought about [\d.,]+ \$BHOPE for 0\.1 ETH/, m.text);
  // The 1% bot fee (28 Dec 2026): 70% to the treasury, 30% (the buyer's Standard cashback, 22 Dec 2026) to the rewards wallet.
  assert.equal(await f.provider.getBalance(BOT_FEE_TO) - feeBefore, parseEther('0.0007'), 'the treasury\'s part of the 1% bot fee');
  const vault = store.wallets('sys:rewards', 'evm')[0];
  assert.equal(await f.provider.getBalance(vault.address), parseEther('0.0003'), 'the cashback part reached the rewards wallet');
  const held = await token.balanceOf(second.address);
  assert.ok(held > 0n);
  await say('command', { command: 'sell' });
  await say('button', { data: 'kc:local-v2' });
  m = await say('text', { text: launch.token });
  if (data(m).some(d => d.startsWith('kw:'))) await say('button', { data: `kw:${second.id}` });
  m = await say('button', { data: 'ka:50%' });
  assert.match(m.text, /Review your sell/, m.text);
  m = await say('button', { data: data(m).find(d => d.startsWith('ok:')) });
  assert.match(m.text, /Sold/, m.text);
  assert.equal(await token.balanceOf(second.address), held - held / 2n);
  const deadBefore = await token.balanceOf(DEAD), mine = await token.balanceOf(main.address);
  await say('command', { command: 'burn' });
  await say('button', { data: 'kc:local-v2' });
  m = await say('text', { text: launch.token });
  if (data(m).some(d => d.startsWith('kw:'))) m = await say('button', { data: `kw:${main.id}` });
  m = await say('button', { data: 'ka:25%' });
  m = await say('button', { data: data(m).find(d => d.startsWith('ok:')) });
  assert.match(m.text, /Burned/, m.text);
  assert.equal(await token.balanceOf(DEAD) - deadBefore, mine / 4n);
  await say('command', { command: 'lock' });
  await say('button', { data: 'kc:local-v2' });
  m = await say('text', { text: launch.token });
  if (data(m).some(d => d.startsWith('kw:'))) m = await say('button', { data: `kw:${main.id}` });
  await say('button', { data: 'ka:50%' });
  m = await say('button', { data: 'kd:30' });
  assert.match(m.text, /Review your lock/, m.text);
  m = await say('button', { data: data(m).find(d => d.startsWith('ok:')) });
  assert.match(m.text, /Locked/, m.text);
  assert.ok(await token.balanceOf(tokenLock.target) > 0n);
  // Split the launched token (not only ETH, Malik 21 Dec 2026) from the main wallet to the other two, then gather it back.
  const before = await token.balanceOf(main.address), otherBefore = await Promise.all(others.map(w => token.balanceOf(w.address)));
  await say('command', { command: 'split' });
  await say('button', { data: 'tc:local-v2' });
  m = await say('button', { data: `ss:${main.id}` });
  assert.ok(data(m).includes(`ta:${launch.token}`) || data(m).includes(`ta:${String(launch.token).toLowerCase()}`) || data(m).some(d => d.toLowerCase() === `ta:${String(launch.token).toLowerCase()}`), m.text);
  assert.match(m.text, /BHOPE: /, 'lists the token the wallet holds');
  m = await say('button', { data: data(m).find(d => d.toLowerCase() === `ta:${String(launch.token).toLowerCase()}`) });
  m = await say('button', { data: 'st:existing' });
  assert.match(m.text, /How much BHOPE should \*\*each\*\*/, m.text);
  m = await say('text', { text: '1000' });
  assert.match(m.text, /Review your split/, m.text);
  assert.match(m.text, /1000 BHOPE to each of 2/, m.text);
  m = await say('button', { data: data(m).find(d => d.startsWith('ok:')) });
  assert.match(m.text, /Done: 1000 BHOPE sent to each of 2 wallets/, m.text);
  for (const [i, w] of others.entries()) assert.equal(await token.balanceOf(w.address), otherBefore[i] + parseEther('1000'));
  assert.equal(await token.balanceOf(main.address), before - parseEther('2000'));
  await say('command', { command: 'consolidate' });
  await say('button', { data: 'tc:local-v2' });
  m = await say('button', { data: data(sent.at(-1)).find(d => d.toLowerCase() === `ta:${String(launch.token).toLowerCase()}`) });
  m = await say('button', { data: `cd:${main.id}` });
  assert.match(m.text, /Review your consolidation/, m.text);
  // The ETH consolidation above left the third wallet without enough ETH for a token transfer: it is named and skipped.
  assert.match(m.text, new RegExp(`Skipped, with no ETH for the fee: ${others[1].label}`), m.text);
  m = await say('button', { data: data(m).find(d => d.startsWith('ok:')) });
  assert.match(m.text, /BHOPE from 1 wallet is now in .*1 wallet kept its BHOPE/, m.text);
  assert.equal(await token.balanceOf(others[0].address), 0n);
  assert.equal(await token.balanceOf(others[1].address), parseEther('1000'));
  m = await say('command', { command: 'tokens' });
  assert.match(m.text, /BHOPE\*\* on Local chain/, m.text);
  assert.match(m.text, /Profit and loss/);
});
