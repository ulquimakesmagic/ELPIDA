// Referral and cashback (Malik, 22 Dec 2026): tiers by trading volume, Standard, Gold from $500K and Platinum from $1M,
// cashback/referral "30/30, 40/40 and 55/45" (also settings); an admin can start a partner at Gold or Platinum; "Paid inside each trade but claimed later, balance should be visible and available to claim".
import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';
import { rewardShares, DEFAULT_REWARD_CAP_BPS, VAULT_USER, TIER_LEVELS, tierFor, progressBar, usdText } from '../apps/bots/core/rewards.mjs';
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
  m = await h.say(user, 'button', { data: `xb:${data(m).find(d => d.startsWith('xr:')).split(':')[1]}:a${amount}` });
  const review = m;
  await h.say(user, 'button', { data: data(m).find(d => d.startsWith('ok:')) });
  return { review, trade: h.calls.filter(c => c[0] === 'evmTrade').at(-1)[1] };
}

test('tiers come from volume, or from where an admin started a partner if higher', () => {
  assert.equal(DEFAULT_REWARD_CAP_BPS, 10000);
  assert.deepEqual(TIER_LEVELS.map(l => [l.key, l.minUsd, l.cashBps, l.refBps]), [['standard', 0, 3000, 3000], ['gold', 500_000, 4000, 4000], ['platinum', 1_000_000, 5500, 4500]]);
  let t = tierFor(TIER_LEVELS, 0);
  assert.equal(t.key, 'standard'); assert.equal(t.next.key, 'gold'); assert.equal(t.toNextUsd, 500_000); assert.equal(t.progress, 0);
  t = tierFor(TIER_LEVELS, 620_000);
  assert.equal(t.key, 'gold'); assert.equal(t.toNextUsd, 380_000); assert.equal(t.progress, 0.24, 'from Gold to Platinum, not from zero'); assert.equal(t.partner, false);
  t = tierFor(TIER_LEVELS, 2_000_000);
  assert.equal(t.key, 'platinum'); assert.equal(t.next, null); assert.equal(t.progress, 1);
  t = tierFor(TIER_LEVELS, 10_000, 'platinum');
  assert.equal(t.key, 'platinum'); assert.equal(t.partner, true);
  t = tierFor(TIER_LEVELS, 1_500_000, 'gold');
  assert.equal(t.key, 'platinum', 'volume beyond the partner start moves them up'); assert.equal(t.partner, false);
  assert.equal(progressBar(0.62), '▰▰▰▰▰▰▱▱▱▱');
  assert.deepEqual([usdText(380_000), usdText(1_000_000), usdText(3200)], ['$380K', '$1M', '$3,200']);
  assert.deepEqual([usdText(999_999.4), usdText(999_940), usdText(999_999_999), usdText(2.5e9)], ['$1M', '$999.9K', '$1B', '$2.5B'], 'never $1000K');
});

test('the shares stop at the cap and shrink in proportion above it', () => {
  assert.deepEqual(rewardShares({ cashBps: 1500, refBps: 3000, capBps: 7000 }), { cashBps: 1500, refBps: 3000 });
  assert.deepEqual(rewardShares({ cashBps: 5000, refBps: 5000, capBps: 7000 }), { cashBps: 3500, refBps: 3500 });
  assert.deepEqual(rewardShares({ cashBps: 5000, refBps: 3000, capBps: 7000 }), { cashBps: 4375, refBps: 2625 });
});

test('Kyber takes a split fee as comma-separated lists; one receiver stays as it was', () => {
  assert.deepEqual(feeLists({ bps: 100, receiver: TREASURY }), { amounts: '100', receivers: TREASURY });
  assert.deepEqual(feeLists({ bps: 100, receiver: TREASURY, parts: [{ bps: 55, receiver: TREASURY }, { bps: 45, receiver: '0xV' }] }), { amounts: '55,45', receivers: `${TREASURY},0xV` });
});

test('a Standard trader gets 30% cashback inside the trade, booked to claim later', async () => {
  const h = harness();
  const { review, trade } = await buyOutside(h, 'tg:1');
  assert.doesNotMatch(review.text, /Elpida (bot )?fee|Route|Cashback|Blue buttons|before the trade stops|Trading fee/, 'reviews and cards stay lean (22 Dec 2026)');
  const vault = h.store.wallets(VAULT_USER, 'evm')[0].address;
  assert.deepEqual(trade.fee.parts, [{ bps: 70, receiver: TREASURY }, { bps: 30, receiver: vault }]);
  const [b] = h.store.rewardBalances('tg:1');
  assert.equal(b.cash, 30n * 10n ** 13n);
  const m = await h.say('tg:1', 'command', { command: 'rewards' });
  assert.match(m.text, /Tier: \*\*Standard\*\*, 30% cashback, 30% referral/);
  assert.match(m.text, /(\{e:segempty\}){8} \{e:tiergold\} 0% to \*\*Gold\*\*/);
  assert.match(m.text, /more reaches \*\*Gold\*\*: 40% cashback, 40% referral/);
  assert.match(m.text, /BNB Chain: \*\*0\.0003 BNB\*\*/);
  assert.match(m.text, /https:\/\/t\.me\/ElpidaLaunchBot\?start=ref_[a-z0-9]{6,}/);
  const button = m.buttons.flat().find(b => b.data === 'rw:c:bnb-mainnet');
  assert.equal(button?.label, 'Claim BNB', 'Claim shows below the minimum too');
  assert.equal(button.style, undefined, 'green only once it can be claimed');
  const early = await h.say('tg:1', 'button', { data: 'rw:c:bnb-mainnet' });
  assert.match(early.text, /start at \*\*0\.005 BNB\*\*\. You have \*\*0\.0003 BNB\*\*, so 0\.0047 BNB to go/);
  assert.equal(early.notice, true, 'the rewards screen stays');
  assert.equal(h.store.rewardBalances('tg:1')[0].available, 30n * 10n ** 13n);
});

test('a referral link links a new user once; the referrer earns 30% of their fees', async () => {
  const h = harness();
  await h.say('tg:2', 'command', { command: 'rewards' });
  const code = h.store.refCode('tg:2');
  await h.say('tg:1', 'command', { command: 'start', args: [`ref_${code}`] });
  assert.equal(h.store.referrer('tg:1'), 'tg:2');
  const { trade } = await buyOutside(h, 'tg:1');
  assert.deepEqual(trade.fee.parts.map(x => x.bps), [40, 60], '30% cashback plus 30% referral of the 1% fee');
  assert.equal(h.store.rewardBalances('tg:1')[0].cash, 30n * 10n ** 13n);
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

test('volume moves a trader up a tier, and the referral share follows the referrer\'s tier', async () => {
  const h = harness();
  for (const u of ['tg:1', 'tg:2']) await h.say(u, 'command', { command: 'rewards' });
  await h.say('tg:1', 'command', { command: 'start', args: [`ref_${h.store.refCode('tg:2')}`] });
  h.store.recordTrade({ userId: 'tg:1', network: 'bnb-mainnet', token: OUTSIDE, wallet: '0x1', side: 'buy', native: 1n, tokens: 1n, tx: 'v1', usd: 620_000 });
  h.store.recordTrade({ userId: 'tg:2', network: 'bnb-mainnet', token: OUTSIDE, wallet: '0x2', side: 'buy', native: 1n, tokens: 1n, tx: 'v2', usd: 1_200_000 });
  const { trade } = await buyOutside(h, 'tg:1');
  assert.deepEqual(trade.fee.parts.map(x => x.bps), [15, 85], 'Gold cashback 40% plus Platinum referral 45%');
  let m = await h.say('tg:1', 'command', { command: 'rewards' });
  assert.match(m.text, /Tier: \*\*Gold\*\*, 40% cashback, 40% referral/);
  assert.match(m.text, /\{e:tiergold\} (\{e:seg(full|half|empty)\}){8} \{e:tierplatinum\} 24% to \*\*Platinum\*\*/);
  assert.match(m.text, /\$380K more reaches \*\*Platinum\*\*/);
  m = await h.say('tg:2', 'command', { command: 'referral' });
  assert.match(m.text, /You get \*\*45%\*\* of Elpida's bot fee on every trade by people you refer/);
  assert.match(m.text, /You're at the top tier/);
  assert.match(m.text, /\{e:tierplatinum\} \*\*Platinum \(\$1M\): 45%\*\*/);
  assert.match(m.text, /\{e:tierstandard\} Standard: 30%/, 'every tier has its own icon');
  assert.match(m.text, /Referral earned/);
  assert.ok(data(m).includes('rw'), 'Back to Rewards');
  m = await h.say('tg:1', 'button', { data: 'rw:cb' });
  assert.match(m.text, /You get \*\*40%\*\* of Elpida's bot fee back on every trade you make/);
  assert.match(m.text, /Cashback earned/);
  assert.match(m.text, /\{e:tierplatinum\} Platinum \(\$1M\): 55%/, 'a tier not reached yet shows its own icon, not a padlock');
  assert.doesNotMatch(m.text, /tierlocked/);
});

test('an admin starts a partner at Gold or Platinum, changes a tier\'s rates and the cap', async () => {
  const h = harness();
  for (const u of ['tg:1', 'tg:2']) await h.say(u, 'command', { command: 'rewards' });
  await h.say('tg:1', 'command', { command: 'start', args: [`ref_${h.store.refCode('tg:2')}`] });
  let m = await h.say('tg:1', 'button', { data: 'ad:partner' });
  assert.ok(!/Which user/.test(m?.text ?? ''), 'only admins');
  await h.say('tg:9', 'command', { command: 'admin' });
  await h.say('tg:9', 'button', { data: 'ad:partner' });
  await h.say('tg:9', 'text', { text: '1' });
  await assert.doesNotReject(h.say('tg:9', 'text', { text: 'diamond' }));
  assert.equal(h.store.level('tg:1'), null, 'refused: not a tier');
  await h.say('tg:9', 'button', { data: 'ad:partner' }); await h.say('tg:9', 'text', { text: '2' }); m = await h.say('tg:9', 'text', { text: 'Platinum' });
  assert.match(m.text, /\{e:tierplatinum\} tg:2: starts at Platinum/);
  assert.match(m.text, /Gold from \$500K: 40% cashback, 40% referral/);
  assert.match(m.text, /Cap per trade: \*\*100%\*\*/);
  m = await h.say('tg:2', 'command', { command: 'rewards' });
  assert.match(m.text, /Tier: \*\*Platinum\*\* \(partner\), 55% cashback, 45% referral/);
  // New Gold rates.
  await h.say('tg:9', 'button', { data: 'ad:rates' });
  await assert.doesNotReject(h.say('tg:9', 'text', { text: 'gold 60 60' }));
  m = await h.say('tg:9', 'button', { data: 'ad:rates' });
  m = await h.say('tg:9', 'text', { text: 'standard 25 45' });
  assert.match(m.text, /Standard: 25% cashback, 45% referral/);
  const { trade } = await buyOutside(h, 'tg:1');
  assert.deepEqual(trade.fee.parts.map(x => x.bps), [30, 70], 'Standard cashback 25% plus Platinum referral 45%');
  // The cap holds both shares down in proportion.
  await h.say('tg:9', 'button', { data: 'ad:cap' }); m = await h.say('tg:9', 'text', { text: '60' });
  assert.match(m.text, /Cap per trade: \*\*60%\*\*/);
  assert.deepEqual(h.engine.rewardPlan('tg:1'), { cashBps: 2142, refBps: 3857, referrer: 'tg:2', totalBps: 5999 });
  // Back to tiers by volume.
  await h.say('tg:9', 'button', { data: 'ad:partner' }); await h.say('tg:9', 'text', { text: '2' }); await h.say('tg:9', 'text', { text: 'off' });
  assert.equal(h.store.level('tg:2'), null);
});

test('a balance above the minimum is claimed from the rewards wallet to the default wallet, less the network fee', async () => {
  const h = harness();
  await h.say('tg:1', 'command', { command: 'rewards' });
  for (let i = 0; i < 2; i++) await buyOutside(h, 'tg:1', '1');       // 2 × 0.003 BNB cashback = 0.006 BNB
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
  for (let i = 0; i < 2; i++) await buyOutside(h, 'tg:1', '1');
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

const trade = (h, user, usd) => h.store.recordTrade({ userId: user, network: 'bnb-mainnet', token: OUTSIDE, wallet: '0x1', side: 'buy', native: 1n, tokens: 1n, tx: 'v', usd });
const settle = () => new Promise(r => setImmediate(r));
/** The tier messages delivered (admins also hear of each new user). */
function told(h) { const out = []; h.engine.deliver = async (to, m) => { if (/tier(gold|platinum)/.test(m.text)) out.push({ to, ...m }); }; return out; }
async function promote(h, id, tier) {
  await h.say('tg:9', 'command', { command: 'admin' }); await h.say('tg:9', 'button', { data: 'ad:partner' });
  await h.say('tg:9', 'text', { text: id }); await h.say('tg:9', 'text', { text: tier }); await settle();
}

test('a promoted user\'s volume to the next tier counts on from the promoted tier', async () => {
  const h = harness(), out = told(h);
  let now = Date.now(); h.store.now = () => now;
  await h.say('tg:1', 'command', { command: 'rewards' });
  trade(h, 'tg:1', 100_000); now += 1000;
  await promote(h, '1', 'gold'); now += 1000;
  let m = await h.say('tg:1', 'command', { command: 'rewards' });
  assert.match(m.text, /Tier: \*\*Gold\*\* \(partner\)/);
  assert.match(m.text, /0% to \*\*Platinum\*\*/);
  assert.match(m.text, /\$100K traded\. \$500K more reaches \*\*Platinum\*\*/);
  trade(h, 'tg:1', 200_000); now += 1000;
  await promote(h, '1', 'gold');
  m = await h.say('tg:1', 'command', { command: 'rewards' });
  assert.match(m.text, /40% to \*\*Platinum\*\*/, 'setting the same tier again does not restart the count');
  assert.match(m.text, /\$300K more reaches/);
  trade(h, 'tg:1', 300_000); await settle();
  assert.equal(h.engine.tierOf('tg:1').key, 'platinum');
  assert.deepEqual(out.map(x => x.to), ['tg:1', 'tg:1'], 'once for each move up');
  assert.match(out[0].text, /\{e:tiergold\} \*\*Elpida promoted you to Gold\*\*/);
  assert.match(out[1].text, /\{e:tierplatinum\} \*\*You reached Platinum\*\*/);
});

test('a user is told once when their volume reaches a tier; a failed message never fails the trade', async () => {
  const h = harness(), out = told(h);
  await h.say('tg:1', 'command', { command: 'rewards' });
  trade(h, 'tg:1', 499_999); await settle();
  assert.equal(out.length, 0);
  trade(h, 'tg:1', 1); trade(h, 'tg:1', 5); await settle();
  assert.equal(out.length, 1);
  assert.match(out[0].text, /You reached Gold/);
  assert.match(out[0].text, /\*\*40%\*\* cashback and \*\*40%\*\* referral/);
  assert.ok(data(out[0]).includes('rw'));
  // Back to tiers by volume is a move down or none: no message.
  await promote(h, '1', 'off');
  assert.equal(out.length, 1);
  h.engine.deliver = async () => { throw new Error('blocked'); };
  assert.doesNotThrow(() => trade(h, 'tg:1', 600_000)); await settle();
  assert.equal(h.engine.tierOf('tg:1').key, 'platinum');
});

test('Claim shows with nothing earned yet and says so; two balances in one coin are told apart', async () => {
  const h = harness();
  let m = await h.say('tg:1', 'command', { command: 'rewards' });
  assert.ok(data(m).includes('rw:c'));
  m = await h.say('tg:1', 'button', { data: 'rw:c' });
  assert.match(m.text, /Nothing to claim yet/);
  h.engine.networks.push({ ...BNB, key: 'bnb-testnet', name: 'BNB Testnet' });
  const row = chain => ({ chain, available: 1n });
  assert.deepEqual(h.engine.claimButtons(['cash-sol', 'bnb-mainnet', 'bnb-testnet'].map(row)).flat().map(b => b.label), ['Claim USDC', 'Claim BNB (BNB)', 'Claim BNB (BNB Testnet)']);
});

test('short numbers never read as 1000 of a unit', async () => {
  const { carryUnit } = await import('../apps/bots/core/numbers.mjs');
  const { compact } = await import('../apps/bots/core/market.mjs');
  const { compactCount } = await import('../apps/bots/core/any-token-flow.mjs');
  const { formatUsd } = await import('../apps/web/pnl-scene.mjs');
  assert.deepEqual(['$1000K', '$1000.0K', '$1000.00M', '$999.9K', '$21000K'].map(carryUnit), ['$1M', '$1.00M', '$1.00B', '$999.9K', '$21000K']);
  assert.deepEqual([compact(999_999), compactCount(999_999), formatUsd(999_999), formatUsd(999_999_999), formatUsd(999_940)], ['1M', '1M', '$1.00M', '$1.00B', '$999.9K']);
});
