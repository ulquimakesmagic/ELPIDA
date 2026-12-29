// The token header's launchpad, price impact under the quote, stock pairs, and the (i) info card (Malik, 28 Dec 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, PublicKey } from '@solana/web3.js';
import { BotStore } from '../apps/bots/core/store.mjs';
import { WalletService } from '../apps/bots/core/wallets.mjs';
import { CodeGuard } from '../apps/bots/core/auth.mjs';
import { BotEngine } from '../apps/bots/core/engine.mjs';
import { venueOf, venueText, bubblemapsUrl, ageText, codexInfo, solanaTop, INFO_PART_NAMES } from '../apps/bots/core/token-info.mjs';
import { linkPreview } from '../apps/bots/telegram/bot.mjs';

const MINT = Keypair.generate().publicKey.toBase58(), DEV = Keypair.generate().publicKey.toBase58();
const W1 = Keypair.generate().publicKey.toBase58(), W2 = Keypair.generate().publicKey.toBase58();

function harness({ codex = {}, chain = {}, details = {}, dex = {}, sale = null, lp = null, own = null, top = null } = {}) {
  const t = Date.parse('2026-12-28T12:00:00Z');
  const store = new BotStore(':memory:', { now: () => t }), wallets = new WalletService({ store, masterKey: Buffer.alloc(32, 3) }), codes = new CodeGuard({ store, masterKey: Buffer.alloc(32, 3), now: () => t });
  const engine = new BotEngine({ store, wallets, codes, networks: [], providerFor: () => ({}), now: () => t, solanaConnection: () => ({}), eventsPerMinute: 1000, publishMetadata: async () => 'ipfs://x', codexKey: 'k' });
  engine.anyTokenTools = { lookup: async () => [{ chain: 'solana', dexId: 'pumpswap', priceUsd: 0.0005, website: 'https://edger.example', ...dex }], details: async () => ({ dexPaid: true, sellTax: 0, feesTotal: 12345, feesTotalNative: 61.7, poolFeePct: 1.25, volume24: 50_000, launchpad: { name: 'Pump.fun', migrated: true }, ...details }) };
  engine.tokenInfoTools = { codexInfo: async () => codex, chainFacts: async () => ({ renounced: true, freezeRevoked: true, supply: 1_000_000_000n * 10n ** 6n, devUnits: 20_000_000n * 10n ** 6n, ...chain }), simulateSale: async () => sale, lpBurned: async () => lp, solanaSellCheck: async () => own, solanaTop: async () => top };
  const sent = [], io = { send: async m => { sent.push(m); return {}; }, replace: async m => { sent.push({ ...m, replaced: true }); return {}; } };
  const card = { chain: 'solana', address: MINT, symbol: 'EDGER', name: 'EdgerOne', decimals: 6, program: null, taxBps: null, elpida: null, dex: { chain: 'solana', priceUsd: 0.0005, mcap: 500_000, liquidityUsd: 40_000, dexId: 'pumpswap' } };
  const id = engine.keepCard('tg:1', card);
  return { engine, sent, io, id, card };
}

test('launchpads and DEXes: names from Codex and DexScreener, and the move a migration makes', () => {
  assert.deepEqual(venueOf('Pump.fun'), { icon: 'pumpfun', name: 'Pump.fun' });
  assert.deepEqual(venueOf('pumpswap'), { icon: 'pumpswap', name: 'PumpSwap' });
  assert.equal(venueOf('Meteora DBC').icon, 'meteora');
  assert.equal(venueOf('raydium-launchlab').icon, 'launchlab');
  for (const [name, icon] of [['StonkFun', 'stonkfun'], ['pons', 'pons'], ['Pons V2', 'pons'], ['Flap', 'flap'], ['flap_stocks', 'flap'], ['Brew', 'brew'], ['brew.family', 'brew'], ['FloatLaunch', 'floatlaunch'], ['Float', 'floatlaunch'], ['StonkBrokers', 'stonkbrokers'], ['BONAD.fun', 'nadfun'], ['Jupiter Studio', 'jupstudio'], ['pumpswap-amm', 'pumpswap'], ['MeteoraDBC', 'meteora'], ['time.fun', 'timefun']]) assert.equal(venueOf(name).icon, icon, name);
  assert.equal(venueOf('Risen Pad').icon, null, 'a short name must be the whole name');
  assert.equal(venueOf('Some New Pad').icon, null, 'an unknown one keeps its own name, without an icon');
  assert.equal(venueText({ launchpad: 'Pump.fun', migrated: true, dex: 'pumpswap' }), '{e:pumpfun} Pump.fun → {e:pumpswap} PumpSwap');
  assert.equal(venueText({ launchpad: 'Pump.fun', migrated: false, dex: 'pumpswap' }), '{e:pumpfun} Pump.fun', 'still on its curve');
  assert.equal(venueText({ dex: 'raydium' }), '{e:raydium} Raydium');
  assert.equal(venueText({ elpida: true, dex: 'uniswap' }), '{e:elpida} Elpida');
  assert.equal(bubblemapsUrl('solana', MINT), `https://app.bubblemaps.io/sol/token/${MINT}`);
  assert.equal(bubblemapsUrl('hyperevm-mainnet', '0x1'), null);
  assert.equal(ageText(3 * 86400 + 4 * 3600), '3d 4h'); assert.equal(ageText(5 * 3600 + 720), '5h 12m'); assert.equal(ageText(400 * 86400), '1y 1mo');
});

test('the card header shows ticker, name, network and launchpad; price impact sits under the quote', async () => {
  const h = harness();
  await h.engine.detailsOf(h.card);
  h.engine.nativePrices = new Map([['SOL', { usd: 200, at: Date.now() }]]);
  const m = h.engine.cardMessage('tg:1', h.id, h.card, { coin: 0n, nat: { symbol: 'SOL', decimals: 9 } });
  assert.match(m.text.split('\n')[0], /^\*\*\$EDGER\*\* · EdgerOne · \{e:solana\} Solana · \{e:pumpfun\} Pump\.fun → \{e:pumpswap\} PumpSwap$/);
  assert.equal(m.text.split('\n')[1], `\`${MINT}\``);
  assert.match(m.text, /1 SOL ≈ \*\*400K\*\* \$EDGER/); assert.doesNotMatch(m.text, /Price Impact/, 'no figure without a quote');
  h.engine.anyTokenTools = { ...h.engine.anyTokenTools, solOrder: async () => ({ out: 1n, priceImpact: 0.1318 }) };
  await h.engine.impactOf(h.card);
  const again = h.engine.cardMessage('tg:1', h.id, h.card, { coin: 0n, nat: { symbol: 'SOL', decimals: 9 } });
  assert.match(again.text, /\$EDGER\n\{e:chart\} Price Impact: \*\*0\.132%\*\*\n/);
  assert.match(m.text, new RegExp(`\\[Info\\]\\(https://t\\.me/\\w+\\?start=t_i_${h.id}\\)`), 'the Info link');
});

test('a token paired to a tokenized stock shows both icons', () => {
  const h = harness();
  const m = h.engine.cardMessage('tg:1', h.id, { ...h.card, quoteSymbol: 'TSLAx' }, { coin: 0n, nat: { symbol: 'SOL', decimals: 9 } });
  assert.match(m.text.split('\n')[0], /\{e:solana\}\{e:ttsla\} Solana/);
});

test('the (i) card: every field a source answered, with links, the banner above, and Refresh', async () => {
  const codex = {
    about: { createdAt: Math.floor(Date.parse('2026-12-25T08:00:00Z') / 1000), creatorAddress: DEV, info: { description: 'The edge of everything.', imageLargeUrl: 'https://img.example/e.png', imageBannerUrl: 'https://img.example/b.png', totalSupply: '1000000000' }, socialLinks: { twitter: 'https://x.com/edger', github: 'https://github.com/edger' } },
    stats: { results: [{ holders: 1234, change24: '0.123', volume24: '50000', uniqueBuys1: 120, uniqueSells1: 80 }] },
    flow5m: { results: [{ uniqueBuys5m: 12, uniqueSells5m: 7 }] },
    traders: { results: [{ sniperHeldPercentage: 2.0, bundlerHeldPercentage: 4.1, insiderHeldPercentage: null, devHeldPercentage: null }] },
    top: { count: 1234, items: [{ address: W1, shiftedBalance: '22000000' }, { address: W2, shiftedBalance: '34000000' }] },
    ath: { t: [1766600000], h: ['0.0012', '0.0009'] },
  };
  const h = harness({ codex, own: { sells: true }, lp: { burned: 100, locked: null }, dex: { mcap: 500_000, liquidityUsd: 40_000 } });
  await h.engine.detailsOf(h.card);
  await h.engine.handle?.bind(h.engine);
  await h.engine.showTokenInfo('tg:1', h.io, h.id);
  const m = h.sent.at(-1), text = m.text;
  const lines = text.split('\n'), has = line => assert.ok(lines.includes(line), `${line}\n--- in ---\n${text}`);
  has('{e:info} **$EDGER** · EdgerOne');
  has('{e:solana} Solana · {e:pumpfun} Pump.fun → {e:pumpswap} PumpSwap');
  has('{e:description} Description: The edge of everything.');
  // Every field on a line of its own, with its own icon (Ulquiorra, 29 Dec 2026).
  for (const line of ['{e:mcap} MC: **$500.0K**', '{e:balance} Price: **$0.0005**', '{e:liquidity} Liquidity: **$40.0K**', '{e:star} ATH: **$1.20M** (-58.3%)', '{e:volume} 24h volume: **$50.0K**', '{e:up} 24h change: **+12.3%**',
    '{e:swap} Buyers/sellers 1h: **120/80**', '{e:live} Buyers/sellers 5m: **12/7**', '{e:fee} Fees paid: **$12.3K** (62 SOL)', '{e:receipt} Pool tax: **1.25%**',
    `{e:user} Dev: [${DEV.slice(0, 4)}…${DEV.slice(-4)}](https://solscan.io/account/${DEV})`, '{e:wallets} Dev hold: **2.00%**', '{e:holders} Holders: **1,234**', '{e:consolidate} Bundles: **4.10%**', '{e:runners} Snipers: **2.00%**',
    '{e:shield} Honeypot: **No**', '{e:key} Renounced: **Yes**', '{e:unlock} Freeze revoked: **Yes**', '{e:burn} LP burned: **Yes**', '{e:verified} DEX paid: {e:yes}', '{e:calendar} Age: **3d 4h**']) has(line);
  has(`{e:pin} [2.2](https://solscan.io/account/${W1}), [3.4](https://solscan.io/account/${W2})`);
  const icons = lines.filter(l => /^\{e:[a-z0-9]+\} [A-Z0-9]/.test(l)).map(l => l.match(/^\{e:([a-z0-9]+)\}/)[1]);
  assert.equal(new Set(icons).size, icons.length, `an icon is used twice: ${icons}`);
  assert.match(text, /\[Website\]\(https:\/\/edger\.example\/\) · \[X\]\(https:\/\/x\.com\/edger\) · \[GitHub\]\(https:\/\/github\.com\/edger\)/);
  assert.match(text, new RegExp(`\\[Bubblemaps\\]\\(https://app\\.bubblemaps\\.io/sol/token/${MINT}\\)`));
  assert.equal(m.preview, 'https://img.example/b.png', 'the banner shows above');
  assert.ok(m.buttons.flat().some(b => b.data === `xi:${h.id}:r`));
  assert.ok(m.buttons.flat().some(b => b.data === `xr:${h.id}`));
});

test('the (i) card leaves off what no source answered, and never guesses', async () => {
  const h = harness({ chain: { renounced: null, freezeRevoked: null, devUnits: null }, details: { sellTax: null, dexPaid: null, feesTotal: null, poolFeePct: null, volume24: null, launchpad: null }, dex: { dexId: null, website: null } });
  await h.engine.detailsOf(h.card);
  await h.engine.showTokenInfo('tg:1', h.io, h.id);
  const text = h.sent.at(-1).text;
  for (const gone of ['Dev:', 'Holders', 'Top 10', 'Renounced', 'DEX paid', 'Age', 'ATH', 'Fees paid', 'Website', 'Honeypot', 'LP ', 'Bundle', 'Sniper', 'Description', 'Paired Stock', 'not available', 'not checked']) assert.ok(!text.includes(gone), gone);
  assert.match(text, /Bubblemaps/, 'a link that needs no data');
});

test('Codex info parts are asked one by one, so a part a plan lacks leaves the others', async () => {
  const asked = [];
  const fetchImpl = async (url, init) => { const q = JSON.parse(init.body).query; asked.push(q); const bad = /sniperHeldPercentage/.test(q);
    return { ok: true, json: async () => (bad ? { errors: [{ message: 'Cannot query field' }] } : { data: { x: { ok: true } } }) }; };
  const out = await codexInfo(MINT, { chain: 'solana', apiKey: 'k', fetchImpl, now: Date.now() });
  assert.equal(asked.length, INFO_PART_NAMES.length);
  assert.equal(out.traders, null); assert.deepEqual(out.about, { ok: true });
  assert.deepEqual(await codexInfo(MINT, { chain: 'solana', apiKey: null, fetchImpl }), {});
});

test('Telegram: no link previews unless a message asks for a picture, and then only https', () => {
  assert.deepEqual(linkPreview(null), { disable_web_page_preview: true });
  assert.deepEqual(linkPreview('http://img.example/b.png'), { disable_web_page_preview: true });
  assert.deepEqual(linkPreview('https://img.example/b.png'), { link_preview_options: { url: 'https://img.example/b.png', prefer_large_media: true, show_above_text: true } });
});

test('bundles and snipers: raw amounts over supply win; an uncovered token or a percentage with an unclear unit is not shown', async () => {
  const show = async codex => { const h = harness({ codex }); await h.engine.detailsOf(h.card); await h.engine.showTokenInfo('tg:1', h.io, h.id); return h.sent.at(-1).text; };
  const wallets = { covered: true, tokenTotalSupply: '1000000', sniperHeldAmount: '4000', bundlerHeldAmount: '0', insiderHeldAmount: '120000', devHeldAmount: '5000' };
  assert.match(await show({ wallets, traders: { results: [{ sniperHeldPercentage: 0.4 }] } }), /Bundles: \*\*0\.00%\*\*\n\{e:runners\} Snipers: \*\*0\.40%\*\*\n\{e:eye\} Insiders: \*\*12\.0%\*\*/);
  assert.doesNotMatch(await show({ wallets: { ...wallets, covered: false } }), /Bundles|Snipers/, 'zeros that were never measured');
  assert.doesNotMatch(await show({ traders: { results: [{ sniperHeldPercentage: 0.4 }] } }), /Snipers/, '0.4 could be 0.4% or 40%');
  assert.doesNotMatch(await show({ top: { count: 5, items: [{ address: W1, shiftedBalance: '18160000000' }] } }), /Top 10/, 'more than the whole supply is a wrong supply, not a share');
});

test('the top 10 line: from the chain or GMGN when Codex has none, and added up only when all ten were read', async () => {
  const wallets = Array.from({ length: 10 }, (_, i) => ({ address: Keypair.generate().publicKey.toBase58(), pct: 2 - i / 10 }));
  const show = async (o, gmgn) => { const h = harness({ details: { top10: 41 }, ...o }); if (gmgn) h.engine.gmgn = gmgn; await h.engine.detailsOf(h.card); await h.engine.showTokenInfo('tg:1', h.io, h.id); return h.sent.at(-1).text; };
  const all = await show({ top: wallets });
  assert.match(all, /Top 10: \*\*15\.5%\*\*\n\{e:pin\} \[2\.0\]\(https:\/\/solscan/); assert.equal(all.match(/solscan\.io\/account/g).length, 10);
  assert.match(await show({ top: wallets.slice(0, 6) }), /Top 10: \*\*41\.0%\*\*\n\{e:pin\}/);
  assert.match(await show({}, { security: async () => null, holders: async () => wallets.slice(0, 3) }), /Top 10: \*\*41\.0%\*\*\n\{e:pin\} \[2\.0\]/);
  // From the chain: pools (addresses no key can sign for) are left out, and one wallet's accounts are added up.
  const person = Keypair.generate().publicKey, [pda] = PublicKey.findProgramAddressSync([Buffer.from('pool')], person), accounts = [[pda, 500n], [person, 30n], [person, 20n]];
  const connection = { getTokenLargestAccounts: async () => ({ value: accounts.map(([, amount]) => ({ address: person, amount: String(amount) })) }), getMultipleParsedAccounts: async () => ({ value: accounts.map(([o]) => ({ data: { parsed: { info: { owner: o.toBase58() } } } })) }) };
  assert.deepEqual(await solanaTop({ connection, address: MINT, supply: 1000n }), [{ address: person.toBase58(), pct: 5 }]);
  assert.equal(await solanaTop({ connection: { getTokenLargestAccounts: async () => { throw new Error('429'); } }, address: MINT, supply: 1000n }), null);
});

test('a paired stock has a line with its icon; a description says None when a source has none, and carries no links', async () => {
  const show = async (o, gmgn) => { const h = harness(o); if (gmgn) h.engine.gmgn = gmgn; await h.engine.detailsOf(h.card); await h.engine.showTokenInfo('tg:1', h.io, h.id); return h.sent.at(-1).text; };
  assert.match(await show({ dex: { quoteSymbol: 'SOL', stockPair: 'SPYx' } }), /\n\{e:chart\} Paired Stock: \{e:tspy\} \*\*SPYx\*\*\n/);
  assert.match(await show({ codex: { about: { info: {} } } }), /Description: None/);
  assert.match(await show({}, { security: async () => null, info: async () => ({ description: 'Moon [shadow](x) https://bad.example/claim now' }) }), /Description: Moon shadow\(x\) now/);
  assert.match(await show({ details: { dexPaid: false } }), /DEX paid: \{e:no\}/);
});

test('trades from DexScreener fill in for buyers and sellers, under their own name', async () => {
  const trades = { h1: { buys: 30, sells: 12 }, m5: { buys: 4, sells: 1 } };
  const show = async o => { const h = harness({ dex: { trades }, ...o }); await h.engine.detailsOf(h.card); await h.engine.showTokenInfo('tg:1', h.io, h.id); return h.sent.at(-1).text; };
  assert.match(await show({}), /Buys\/sells 1h: \*\*30\/12\*\*\n\{e:live\} Buys\/sells 5m: \*\*4\/1\*\*/);
  const both = await show({ codex: { stats: { results: [{ uniqueBuys1: 9, uniqueSells1: 5 }] } } });
  assert.match(both, /Buyers\/sellers 1h: \*\*9\/5\*\*/); assert.match(both, /Buys\/sells 5m: \*\*4\/1\*\*/);
});

test('a contract with no owner() is called renounced only when a source read it as such', async () => {
  const show = async gmgn => { const h = harness({ chain: { renounced: 'none', freezeRevoked: null } }); if (gmgn) h.engine.gmgn = gmgn; await h.engine.detailsOf(h.card); await h.engine.showTokenInfo('tg:1', h.io, h.id); return h.sent.at(-1).text; };
  assert.doesNotMatch(await show(), /Renounced|Owner/); assert.match(await show({ security: async () => ({ renounced: false }) }), /Renounced: \*\*No\*\*/);
});

test('GMGN, when switched on, fills only what the others left empty', async () => {
  const gm = { honeypot: null, sellTax: null, lpBurned: true, top10: 21, insiders: 0.4, bundledVolume: 12, sniperWallets: 7 };
  const off = harness(); assert.equal(off.engine.gmgn, null, 'off by default');
  await off.engine.showTokenInfo('tg:1', off.io, off.id); assert.doesNotMatch(off.sent.at(-1).text, /Bundled|LP burned/);
  const on = harness(); on.engine.gmgn = { security: async () => gm, info: async () => ({ athPrice: 0.001 }) };
  await on.engine.showTokenInfo('tg:1', on.io, on.id);
  assert.match(on.sent.at(-1).text, /Bundled volume: \*\*12\.0%\*\*\n\{e:runners\} Sniper wallets: \*\*7\*\*\n\{e:eye\} Insiders: \*\*0\.40%\*\*/);
  assert.match(on.sent.at(-1).text, /LP burned: \*\*Yes\*\*/); assert.match(on.sent.at(-1).text, /ATH: \*\*\$1\.00M\*\* \(-50\.0%\)/); assert.doesNotMatch(on.sent.at(-1).text, /GMGN/);
  const codex = harness({ codex: { wallets: { covered: true, tokenTotalSupply: '1000', sniperHeldAmount: '50', bundlerHeldAmount: '20', insiderHeldAmount: '10' } }, lp: { burned: 0, locked: null } });
  codex.engine.gmgn = { security: async () => gm };
  await codex.engine.showTokenInfo('tg:1', codex.io, codex.id);
  assert.doesNotMatch(codex.sent.at(-1).text, /Bundled volume/); assert.match(codex.sent.at(-1).text, /LP burned: \*\*No\*\*/);
});
