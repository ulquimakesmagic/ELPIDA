// Referral and cashback (Malik, 22 Dec 2026): regular users get 30% of their referrals' fees and 15% cashback; partners
// (admin only) 30/50% and 20/35/50%; together capped at 70% of the fee ("Keep the 70% cap"); "Paid inside each trade but
// claimed later, balance should be visible and available to claim".
import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';
import { rewardShares, DEFAULT_REWARD_CAP_BPS, VAULT_USER } from '../apps/bots/core/rewards.mjs';
import { feeLists } from '../apps/api/swap.mjs';

const KEY = Buffer.alloc(32, 9), TREASURY = '0x' + 'f'.repeat(40), SOL_TREASURY = Keypair.generate().publicKey.toBase58();
const BNB = { key: 'bnb-mainnet', name: 'BNB Chain', kind: 'evm', mainnet: true, explorer: 'https://x.example', nativeCurrency: { symbol: 'BNB', decimals: 18 }, v2: { shared: { treasury: TREASURY } } };
const OUTSIDE = '0x04f23F6510664a154a54dB920C910f9116C37777', E18 = 10n ** 18n;

function harness({ vaultBalance = 10n ** 18n } = {}) {
  const store = new BotStore(':memory:'), wallets = new WalletService({ store, masterKey: KEY }), codes = new CodeGuard({ store, masterKey: KEY });
  const calls = [], sent = [];
  const provider = { getBalance: async a => (store.wallets(VAULT_USER, 'evm')[0]?.address === a ? vaultBalance : 10n * E18), getFeeData: async () => ({ maxFeePerGas: 10n ** 9n }) };
  const engine = new BotEngine({ store, wallets, codes, networks: [BNB], providerFor: () => provider, eventsPerMinute: 1000, market: async () => [], admins: ['tg:9'], publishMetadata: async () => 'x',
    solanaConnection: () => null });
  engine.tokenTools = { findToken: async () => { throw new Error('not Elpida'); }, tokenBalance: async () => 3n * E18 };
  engine.anyTokenTools = {
    lookup: async () => [{ chain: 'bnb-mainnet', symbol: 'FOMO', name: 'Fomo', priceUsd: 0.0001, mcap: 271_790, liquidityUsd: 80_000, url: 'https://dexscreener.com/bsc/0xabc' }],
    evmToken: async (p, a) => ({ address: a, symbol: 'FOMO', name: 'Fomo', decimals: 18 }),
    evmQuote: async () => ({ out: 1234n * E18 }),
    evmTrade: async a => { calls.push(['evmTrade', a]); return { hash: '0x' + 'a'.repeat(64), out: 1200n * E18 }; },
  };
  engine.botUsername = 'ElpidaLaunchBot';
  // Claims: a fake mover records what the rewards wallet sends.
  engine.mover = () => ({ balance: async a => provider.getBalance(a), feePerTransfer: async () => 21_000n * 10n ** 9n, send: async (signer, to, value) => { calls.push(['claim', { from: signer.address, to, value }]); return '0x' + 'c'.repeat(64); } });
  const io = { send: async m => { sent.push(m); return {}; }, deleteIncoming: async () => {} };
  const say = async (user, type, extra) => { await engine.handle({ userId: user, platform: 'telegram', account: '@m', type, ...extra }, io); return sent.at(-1); };
  return { store, engine, sent, calls, say };
}
const data = m => (m?.buttons ?? []).flat().map(b => b.data).filter(Boolean);
async function buyOutside(h, user, amount = '0.1') {
  let m = await h.say(user, 'text', { text: OUTSIDE });
  m = await h.say(user, 'button', { data: data(m).find(d => d.endsWith(`:${amount}`) && d.startsWith('xb:')) });
  const review = m;
  await h.say(user, 'button', { data: data(m).find(d => d.startsWith('ok:')) });
  return { review, trade: h.calls.filter(c => c[0] === 'evmTrade').at(-1)[1] };
}

test('the shares stop at the cap and shrink in proportion above it', () => {
  assert.equal(DEFAULT_REWARD_CAP_BPS, 7000);
  assert.deepEqual(rewardShares({ cashBps: 1500, refBps: 3000, capBps: 7000 }), { cashBps: 1500, refBps: 3000 });
  assert.deepEqual(rewardShares({ cashBps: 5000, refBps: 5000, capBps: 7000 }), { cashBps: 3500, refBps: 3500 });
  assert.deepEqual(rewardShares({ cashBps: 5000, refBps: 3000, capBps: 7000 }), { cashBps: 4375, refBps: 2625 });
});

test('Kyber takes a split fee as comma-separated lists; one receiver stays as it was', () => {
  assert.deepEqual(feeLists({ bps: 100, receiver: TREASURY }), { amounts: '100', receivers: TREASURY });
  assert.deepEqual(feeLists({ bps: 100, receiver: TREASURY, parts: [{ bps: 55, receiver: TREASURY }, { bps: 45, receiver: '0xV' }] }), { amounts: '55,45', receivers: `${TREASURY},0xV` });
});

test('a regular trader gets 15% cashback inside the trade, shown on the review and booked to claim later', async () => {
  const h = harness();
  const { review, trade } = await buyOutside(h, 'tg:1');
  assert.doesNotMatch(review.text, /Elpida (bot )?fee|Route|Cashback|Blue buttons|before the trade stops|Trading fee/, 'reviews and cards stay lean (22 Dec 2026)');
  const vault = h.store.wallets(VAULT_USER, 'evm')[0].address;
  assert.deepEqual(trade.fee.parts, [{ bps: 85, receiver: TREASURY }, { bps: 15, receiver: vault }]);
  const [b] = h.store.rewardBalances('tg:1');
  assert.equal(b.cash, 15n * 10n ** 13n);
  const m = await h.say('tg:1', 'command', { command: 'rewards' });
  assert.match(m.text, /15% cashback on your trades, 30% of the fees from people you refer/);
  assert.match(m.text, /BNB Chain: \*\*0\.00015 BNB\*\*/);
  assert.match(m.text, /https:\/\/t\.me\/ElpidaLaunchBot\?start=ref_[a-z0-9]{6,}/);
  assert.ok(!data(m).some(d => d.startsWith('rw:c:')), 'below the 0.005 BNB minimum: no Claim button yet');
});

test('a referral link links a new user once; the referrer earns 30% of their fees', async () => {
  const h = harness();
  await h.say('tg:2', 'command', { command: 'rewards' });
  const code = h.store.refCode('tg:2');
  await h.say('tg:1', 'command', { command: 'start', args: [`ref_${code}`] });
  assert.equal(h.store.referrer('tg:1'), 'tg:2');
  const { trade } = await buyOutside(h, 'tg:1');
  assert.deepEqual(trade.fee.parts.map(x => x.bps), [55, 45], '15% cashback plus 30% referral of the 1% fee');
  assert.equal(h.store.rewardBalances('tg:1')[0].cash, 15n * 10n ** 13n);
  assert.equal(h.store.rewardBalances('tg:2')[0].ref, 30n * 10n ** 13n);
  // Not again, not to yourself, not after trading, and not back to someone you referred.
  await h.say('tg:3', 'command', { command: 'rewards' });
  await h.say('tg:1', 'command', { command: 'start', args: [`ref_${h.store.refCode('tg:3')}`] });
  assert.equal(h.store.referrer('tg:1'), 'tg:2');
  await h.say('tg:2', 'command', { command: 'start', args: [`ref_${h.store.refCode('tg:1') ?? h.engine.refCodeOf('tg:1')}`] });
  assert.equal(h.store.referrer('tg:2'), null, 'no referring back');
  await h.say('tg:3', 'command', { command: 'start', args: [`ref_${h.store.refCode('tg:3')}`] });
  assert.equal(h.store.referrer('tg:3'), null, 'not yourself');
});

test('an admin makes a partner; 50% referral and 50% cashback are held to the 70% cap', async () => {
  const h = harness();
  for (const u of ['tg:1', 'tg:2']) await h.say(u, 'command', { command: 'rewards' });
  await h.say('tg:1', 'command', { command: 'start', args: [`ref_${h.store.refCode('tg:2')}`] });
  let m = await h.say('tg:1', 'button', { data: 'ad:partner' });
  assert.ok(!/Which user/.test(m?.text ?? ''), 'only admins');
  await h.say('tg:9', 'command', { command: 'admin' });
  await h.say('tg:9', 'button', { data: 'ad:partner' });
  await h.say('tg:9', 'text', { text: '1' });
  await assert.doesNotReject(h.say('tg:9', 'text', { text: '40 40' }));
  assert.equal(h.store.tier('tg:1'), null, 'refused: not a partner rate');
  await h.say('tg:9', 'button', { data: 'ad:partner' }); await h.say('tg:9', 'text', { text: '1' }); await h.say('tg:9', 'text', { text: '50 50' });
  await h.say('tg:9', 'button', { data: 'ad:partner' }); await h.say('tg:9', 'text', { text: '2' }); m = await h.say('tg:9', 'text', { text: '50 50' });
  assert.match(m.text, /Cap per trade: \*\*70%\*\*/);
  assert.match(m.text, /tg:1: 50% referral, 50% cashback/);
  const { trade, review } = await buyOutside(h, 'tg:1');
  assert.deepEqual(trade.fee.parts.map(x => x.bps), [30, 70], 'the cap holds: 70% of the fee, split 35/35');
  assert.equal(h.store.rewardBalances('tg:1')[0].cash, 35n * 10n ** 13n);
  assert.equal(h.store.rewardBalances('tg:2')[0].ref, 35n * 10n ** 13n);
  // The admin changes the cap.
  await h.say('tg:9', 'button', { data: 'ad:cap' }); m = await h.say('tg:9', 'text', { text: '60' });
  assert.match(m.text, /Cap per trade: \*\*60%\*\*/);
});

test('a balance above the minimum is claimed from the rewards wallet to the default wallet, less the network fee', async () => {
  const h = harness();
  await h.say('tg:1', 'command', { command: 'rewards' });
  for (let i = 0; i < 4; i++) await buyOutside(h, 'tg:1', '1');       // 4 × 0.0015 BNB cashback = 0.006 BNB
  let m = await h.say('tg:1', 'command', { command: 'rewards' });
  const claim = data(m).find(d => d === 'rw:c:bnb-mainnet');
  assert.ok(claim, m.text);
  m = await h.say('tg:1', 'button', { data: claim });
  assert.match(m.text, /Claim your rewards: BNB Chain/);
  assert.match(m.text, /Balance: 0\.006 BNB/);
  m = await h.say('tg:1', 'button', { data: data(m).find(d => d.startsWith('ok:')) });
  const sent = h.calls.find(c => c[0] === 'claim')[1];
  assert.equal(sent.from, h.store.wallets(VAULT_USER, 'evm')[0].address);
  assert.equal(sent.to, h.engine.wallets.defaultWallet('tg:1', 'evm').address);
  assert.equal(sent.value, 6n * 10n ** 15n - 21_000n * 10n ** 9n * 12n / 10n);
  assert.match(m.text, /Claimed .* BNB to Main EVM \(BNB Chain\)/);
  assert.equal(h.store.rewardBalances('tg:1')[0].available, 0n);
});

test('a claim the rewards wallet cannot cover is paused and leaves the balance as it was', async () => {
  const h = harness({ vaultBalance: 0n });
  for (let i = 0; i < 4; i++) await buyOutside(h, 'tg:1', '1');
  let m = await h.say('tg:1', 'button', { data: 'rw:c:bnb-mainnet' });
  m = await h.say('tg:1', 'button', { data: data(m).find(d => d.startsWith('ok:')) });
  assert.match(m.text, /paused for a moment/);
  assert.ok(!h.calls.some(c => c[0] === 'claim'));
  assert.equal(h.store.rewardBalances('tg:1')[0].available, 6n * 10n ** 15n);
});

test('an admin sees both rewards wallet addresses before any reward, so the Solana one can be funded first', async () => {
  const h = harness();
  await h.say('tg:9', 'command', { command: 'admin' });
  const m = await h.say('tg:9', 'button', { data: 'ad:rw' });
  const evm = h.store.wallets(VAULT_USER, 'evm')[0], sol = h.store.wallets(VAULT_USER, 'solana')[0];
  assert.ok(evm && sol, 'made when the admin opens Rewards');
  assert.ok(m.text.includes(`EVM: \`${evm.address}\``));
  assert.ok(m.text.includes(`Solana: \`${sol.address}\``));
  assert.match(m.text, /about 0\.01 SOL and 1 USDC once/);
  const again = await h.say('tg:9', 'button', { data: 'ad:rw' });
  assert.ok(again.text.includes(sol.address), 'the same wallet each time');
  assert.equal(h.store.wallets(VAULT_USER, 'solana').length, 1);
});

test('the launch review names the fee split each launchpad really pays', async () => {
  const { feeSplitText } = await import('../apps/bots/core/evm-launch.mjs');
  assert.equal(feeSplitText('v2.3-hook'), '50% traders, 30% you, 20% Elpida');
  assert.equal(feeSplitText('lowcap-hook'), '50% traders, 30% you, 20% Elpida');
  assert.equal(feeSplitText('v2-hook'), '30% traders, 30% you, 10% flywheel, 10% holders, 20% Elpida');
});
