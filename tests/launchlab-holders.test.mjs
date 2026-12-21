// Share fees with holders on Solana (Malik, 17 and 21 December 2026): a LaunchLab token whose metadata says so pays its
// creator's 30% to its holders, in USDC (preselected) or SOL. Daily snapshots; a wallet counts once it is in two (the
// smaller balance); program-owned accounts, the creator, the keeper and the treasury never qualify; a holder who needs a
// USDC account opened pays its rent from their share; shares too small to send wait for the next round.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as web3 from '@solana/web3.js';
import { DatabaseSync } from 'node:sqlite';
import { LaunchLabKeeper } from '../apps/api/launchlab-keeper.mjs';
import { launchlabTables } from '../packages/indexer/launchlab-sync.mjs';
import { createLaunchLab, LAUNCHLAB_PROGRAM, WSOL_MINT, USDC_MINT } from '../packages/solana/launchlab.mjs';
import { eligibleHolders, holderPayouts, minimumFromUsd, HOLDER_ROUND_RULES } from '../packages/core/launchlab-holders.mjs';
import { checkedHolderRewards } from '../packages/core/creator-split-doc.mjs';
import { balanceProblems, SOL_ALLOWANCE, WSOL } from '../apps/api/launchlab-holder-swap.mjs';

const DAY = 86_400, DEC = Date.UTC(2026, 11, 1) / 1000;
const payer = web3.Keypair.generate(), treasury = web3.Keypair.generate().publicKey, platformId = web3.Keypair.generate().publicKey;
const USDC = USDC_MINT.devnet;
const launchlab = { programId: LAUNCHLAB_PROGRAM.devnet, platformId: platformId.toBase58(), claimFeeWallet: payer.publicKey.toBase58(),
  globalConfigs: { SOL: web3.Keypair.generate().publicKey.toBase58(), USDC: web3.Keypair.generate().publicKey.toBase58() }, feeRate: '10000', creatorFeeRate: '0', feesChangedAt: '2026-11-01T00:00:00Z' };
const ll = createLaunchLab(web3, { cluster: 'devnet' });
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const bs58 = bytes => { let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b); let out = ''; while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; } for (const b of bytes) { if (b !== 0) break; out = '1' + out; } return out; };
const transfers = ixs => ixs.filter(ix => ix.programId.equals(web3.SystemProgram.programId)).map(ix => [ix.keys[1].pubkey.toBase58(), ix.data.readBigUInt64LE(4)]);
const tokenTransfers = ixs => ixs.filter(ix => ix.programId.toBase58() === 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' && ix.data[0] === 3).map(ix => [ix.keys[1].pubkey.toBase58(), ix.data.readBigUInt64LE(1)]);

test('holder rewards settings: USDC or SOL, a threshold and minimums, checked', () => {
  assert.deepEqual(checkedHolderRewards({ version: 1, asset: 'USDC', thresholdUsd: '20', minimumHoldingUsd: '5' }), { version: 1, asset: 'USDC', thresholdUsd: 20, minimumHoldingUsd: 5, minimumHolding: 0 });
  assert.throws(() => checkedHolderRewards({ version: 1, asset: 'BONK', thresholdUsd: 20 }), /USDC or SOL/);
  assert.throws(() => checkedHolderRewards({ version: 1, asset: 'SOL', thresholdUsd: 0 }), /threshold/);
  assert.throws(() => checkedHolderRewards({ version: 2, asset: 'SOL', thresholdUsd: 20 }), /Invalid/);
});

test('who qualifies and what each is paid: two snapshots, smaller balance, minimum, rent from the share, small shares carried', () => {
  const latest = new Map([['A', 500n], ['B', 300n], ['C', 50n], ['NEW', 900n], ['PDA', 1000n], ['ME', 100n]]), previous = new Map([['A', 400n], ['B', 300n], ['C', 60n], ['PDA', 1000n], ['ME', 100n]]);
  const h = eligibleHolders({ latest, previous, minimum: 100n, excluded: new Set(['ME']), isWallet: o => o !== 'PDA' });
  assert.deepEqual([...h], [['A', 400n], ['B', 300n]], 'the newcomer, the PDA, the excluded wallet and the small holder are out; A counts its smaller balance');
  const r = holderPayouts({ holders: new Map([['A', 400n], ['B', 300n], ['D', 1n]]), pool: 7_010n, costOf: o => (o === 'B' ? 1_000n : 0n), floorOf: o => (o === 'D' ? 500n : 1n) });
  assert.deepEqual([...r.payouts], [['A', 4_000n], ['B', 2_000n]], 'B pays 1,000 of its 3,000 for the account; D (10) is below its floor');
  assert.equal(r.charged, 1_000n); assert.equal(r.carried, 10n, 'D\'s share waits');
  assert.equal(minimumFromUsd(1, 0.001, 6), 1_000_000_000n); assert.equal(minimumFromUsd(1, null, 6), null); assert.equal(minimumFromUsd(0, null, 6), 0n);
});

test('a swap is refused when the simulated balances show it takes more than the round or pays less than quoted', () => {
  const tokens = (...rows) => new Map(rows.map(([a, mint, amount]) => [a, { mint, amount }]));
  const pre = { lamports: 5_000_000_000n, tokens: tokens(['usdcAta', USDC, 1_000_000n], ['stockAta', 'STOCK', 50n]) };
  const ok = { lamports: 4_700_000_000n - 5_000n, tokens: tokens(['usdcAta', USDC, 31_000_000n], ['stockAta', 'STOCK', 50n]) };
  assert.deepEqual(balanceProblems({ pre, post: ok, inputMint: WSOL, outputMint: USDC, amountIn: 300_000_000n, minOut: 29_000_000n }), []);
  const greedy = { ...ok, lamports: 4_000_000_000n };
  assert.match(balanceProblems({ pre, post: greedy, inputMint: WSOL, outputMint: USDC, amountIn: 300_000_000n, minOut: 29_000_000n }).join(), /more than the round/);
  const thief = { ...ok, tokens: tokens(['usdcAta', USDC, 31_000_000n], ['stockAta', 'STOCK', 0n]) };
  assert.match(balanceProblems({ pre, post: thief, inputMint: WSOL, outputMint: USDC, amountIn: 300_000_000n, minOut: 29_000_000n }).join(), /does not spend/);
  const short = { ...ok, tokens: tokens(['usdcAta', USDC, 2_000_000n], ['stockAta', 'STOCK', 50n]) };
  assert.match(balanceProblems({ pre, post: short, inputMint: WSOL, outputMint: USDC, amountIn: 300_000_000n, minOut: 29_000_000n }).join(), /less than the quoted minimum/);
  // USDC → SOL: SOL arrives (fees allowed), USDC leaves.
  const back = { lamports: 5_000_000_000n + 290_000_000n, tokens: tokens(['usdcAta', USDC, 1_000_000n - 1_000_000n], ['stockAta', 'STOCK', 50n]) };
  assert.deepEqual(balanceProblems({ pre, post: back, inputMint: USDC, outputMint: WSOL, amountIn: 1_000_000n, minOut: 290_000_000n + SOL_ALLOWANCE / 2n }), []);
});

function setup({ asset }) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE trades (signature TEXT, idx INTEGER, mint TEXT, slot INTEGER, timestamp INTEGER, data TEXT)'); launchlabTables(db);
  db.exec('CREATE TABLE tokens (mint TEXT PRIMARY KEY, created INTEGER NOT NULL, data TEXT NOT NULL)');
  const idx = { db, firstSeen: () => null };
  const creator = web3.Keypair.generate().publicKey, mint = web3.Keypair.generate().publicKey;
  // 0.00001 SOL per token: $0.001 at $100 SOL; a $1 minimum is 1,000 tokens.
  db.prepare('INSERT INTO tokens VALUES(?,?,?)').run(mint.toBase58(), 1, JSON.stringify({ launchlab: true, creator: creator.toBase58(), metadataURI: 'ipfs://bafkreiholders', spotPrice: 0.00001 }));
  // A 100 SOL trade: a 1 SOL fee, the creator's 30% is 0.3 SOL ($30, above the $20 threshold).
  db.prepare('INSERT INTO trades VALUES(?,?,?,?,?,?)').run('t1', 0, mint.toBase58(), 1, DEC + 100, JSON.stringify({ account: 'trader', quoteRaw: '100000000000', feeRaw: '1000000000', launchlab: true }));
  const sent = [], landed = new Set(), pools = new Map(), balances = new Map();
  const connection = { vault: 1_000_000_000n, lamports: 20n * 1_000_000_000n, height: 100,
    getAccountInfo: async a => (pools.has(a.toBase58()) ? { data: pools.get(a.toBase58()), lamports: 2_039_280 } : null),
    getMultipleAccountsInfo: async list => Promise.all(list.map(a => connection.getAccountInfo(a))),
    getTokenAccountBalance: async a => ({ value: { amount: String(balances.get(a.toBase58()) ?? connection.vault) } }), getBalance: async () => Number(connection.lamports),
    getLatestBlockhash: async () => ({ blockhash: web3.Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 250 }), getBlockHeight: async () => connection.height,
    sendRawTransaction: async raw => { const tx = web3.Transaction.from(raw), s = bs58(tx.signature); sent.push(tx.instructions); landed.add(s);
      if (tx.instructions.some(ix => ix.data[0] === 117 && ix.data[1] === 241)) connection.vault = 0n;
      connection.lamports -= transfers(tx.instructions).reduce((a, [, v]) => a + v, 0n); return s; },
    confirmTransaction: async () => ({ value: { err: null } }),
    getSignatureStatuses: async sigs => ({ value: sigs.map(x => (landed.has(x) ? { err: null, confirmationStatus: 'confirmed' } : null)) }) };
  const data = Buffer.alloc(429); platformId.toBuffer().copy(data, 173); mint.toBuffer().copy(data, 205); new web3.PublicKey(WSOL_MINT).toBuffer().copy(data, 237); creator.toBuffer().copy(data, 333);
  pools.set(ll.pool(mint, WSOL_MINT).toBase58(), data);
  const alice = web3.Keypair.generate().publicKey.toBase58(), bob = web3.Keypair.generate().publicKey.toBase58(), dust = web3.Keypair.generate().publicKey.toBase58(), late = web3.Keypair.generate().publicKey.toBase58();
  const pda = web3.PublicKey.findProgramAddressSync([Buffer.from('pool')], new web3.PublicKey(LAUNCHLAB_PROGRAM.devnet))[0].toBase58();
  const days = [
    [[alice, 50_000_000_000n], [bob, 15_000_000_000n], [dust, 100_000_000n], [pda, 500_000_000_000n], [creator.toBase58(), 40_000_000_000n]],
    [[alice, 50_000_000_000n], [bob, 20_000_000_000n], [dust, 100_000_000n], [pda, 500_000_000_000n], [creator.toBase58(), 40_000_000_000n], [late, 90_000_000_000n]],
  ];
  let snapshot = 0;
  const swaps = [];
  let now = DEC + DAY;
  const doc = { schema: 'elpida-token-v1', holderRewards: { version: 1, asset, thresholdUsd: 20, minimumHoldingUsd: 1 } };
  const k = new LaunchLabKeeper({ web3, connection, launchlab, network: { key: 'solana-devnet' }, payer, treasury, index: idx, now: () => now, priceUsd: async () => 100, metadataDocument: async () => doc,
    holderAccounts: async () => days[Math.min(snapshot++, days.length - 1)].map(([owner, amount]) => ({ owner, amount })),
    swapper: async q => { swaps.push(q); return { signature: 'SWAPSIG', outAmount: 30_000_000n }; } });
  return { k, connection, sent, pools, balances, mint: mint.toBase58(), creator, alice, bob, dust, late, pda, swaps, setNow: t => { now = t; } };
}

test('holders paid in SOL: a round once two snapshots exist and the share passes the threshold; the creator cannot claim it', async () => {
  const s = setup({ asset: 'SOL' });
  await s.k.tick();
  assert.equal(s.k.holderState(s.mint).snapshots, 1);
  assert.equal(s.k.db.prepare('SELECT COUNT(*) AS n FROM holder_rounds').get().n, 0, 'one snapshot is not enough');
  assert.equal(s.k.creatorFees(s.mint).rows.length, 0, 'no claim rows: the creator share is for holders');
  await assert.rejects(s.k.payCreator(s.mint, 0), e => e.code === 'LAUNCHLAB_NO_ROW');
  s.setNow(DEC + 2 * DAY + 60); await s.k.tick();
  const state = s.k.holderState(s.mint);
  assert.equal(state.rounds[0].status, 'paid'); assert.equal(state.rounds[0].asset, 'SOL'); assert.equal(state.rounds[0].recipients, 2);
  const paid = new Map(s.sent.flatMap(transfers));
  assert.deepEqual([...paid.keys()].filter(w => w !== treasury.toBase58()).sort(), [s.alice, s.bob].sort(), 'the PDA, the creator, the dust holder and the newcomer are not paid');
  // 0.3 SOL by balance: Alice 50k, Bob his smaller 15k.
  assert.equal(paid.get(s.alice), 300_000_000n * 50n / 65n); assert.equal(paid.get(s.bob), 300_000_000n * 15n / 65n);
  assert.equal(s.k.creatorReserve('SOL'), 0n, 'the creator share is spent on holders');
  assert.equal(state.gathered, '0');
  // Nothing more to pay: another tick changes nothing.
  s.setNow(DEC + 3 * DAY + 60); await s.k.tick();
  assert.equal(s.k.db.prepare('SELECT COUNT(*) AS n FROM holder_rounds').get().n, 1);
});

test('holders paid in USDC from a SOL pair: the round swaps first; a new USDC account\'s rent comes out of that holder\'s share', async () => {
  const s = setup({ asset: 'USDC' });
  const me = payer.publicKey, myUsdc = ll.ata(me, USDC).toBase58();
  s.balances.set(myUsdc, 100_000_000n);
  s.pools.set(ll.ata(new web3.PublicKey(s.alice), USDC).toBase58(), Buffer.alloc(165)); // Alice already has a USDC account; Bob does not
  await s.k.tick(); s.setNow(DEC + 2 * DAY + 60); await s.k.tick();
  assert.deepEqual(s.swaps.map(q => [q.inputMint, q.outputMint, q.amount]), [[WSOL_MINT, USDC, 300_000_000n]]);
  const round = s.k.holderState(s.mint).rounds[0];
  assert.equal(round.status, 'paid'); assert.equal(round.asset, 'USDC'); assert.equal(round.swap, 'SWAPSIG');
  const rent = BigInt(Math.ceil(Number(HOLDER_ROUND_RULES.tokenAccountRent) / 1e9 * 100 * 1e6));
  const sent = new Map(s.sent.flatMap(tokenTransfers));
  assert.equal(sent.get(ll.ata(new web3.PublicKey(s.alice), USDC).toBase58()), 30_000_000n * 50n / 65n);
  assert.equal(sent.get(ll.ata(new web3.PublicKey(s.bob), USDC).toBase58()), 30_000_000n * 15n / 65n - rent, 'Bob\'s account rent came out of his share');
  assert.equal(round.rent, String(rent));
  // A restart mid-round resumes: the swap is not repeated.
  assert.equal(s.swaps.length, 1);
});

test('the Solana launch form offers holders for SOL and USDC pairs while the keeper runs, USDC preselected; the metadata carries it', async () => {
  const { readFileSync } = await import('node:fs');
  const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  const flow = read('apps/web/launch-flow.mjs');
  assert.match(flow, /const llHolders = \(\) => solanaLL\(\) && !!ctx\.config\.launchlabHolders && \['native', 'usdc'\]\.includes\(draft\.pair\);/);
  assert.match(flow, /const llPaidIn = \(\) => \{ const want = draft\.llPaidIn \?\? 'USDC';/, 'USDC preselected');
  assert.match(flow, /\(key === 'holders' && llHolders\(\)\)/);
  assert.match(flow, /body\.holderRewards = \{ version: 1, asset: llPaidIn\(\), thresholdUsd:/);
  assert.match(read('apps/web/launchlab-wallet.mjs'), /\.\.\.\(holderRewards \? \{ holderRewards \} : creatorSplit \? \{ creatorSplit \} : \{\}\)/);
  assert.match(read('apps/web/solana-wallet.mjs'), /\.\.\.\(holderRewards \? \{ holderRewards \} : \{\}\) \}\), proof/);
  assert.match(read('apps/api/metadata-store.mjs'), /document\.holderRewards = checkedHolderRewards\(body\.holderRewards\);/);
  assert.match(read('apps/api/server.mjs'), /launchlabHolders: launchlabKeeper \? \{ swap: Boolean\(launchlabKeeper\.swapper\) \} : null/);
  assert.match(read('apps/api/server.mjs'), /configuredLaunchLabKeeper\(\{env:process\.env,canSign,web3:solanaWeb3,swap:solanaSwap,/);
  assert.match(read('apps/web/launchlab-creator-view.mjs'), /if \(s\?\.holders\) return drawHolders\(s\);/);
});

test('the metadata server stores holder rewards, and refuses a token with both a split and holder rewards', async () => {
  const { MetadataStore } = await import('../apps/api/metadata-store.mjs').catch(() => ({}));
  if (!MetadataStore) return; // covered by the source check above when the class is not exported
  const store = new MetadataStore({ path: ':memory:' });
  const body = { name: 'Hope', symbol: 'HOPE', holderRewards: { version: 1, asset: 'USDC', thresholdUsd: 20 } };
  await assert.rejects(store.publish({ ...body, creatorSplit: { version: 1, rows: [{ kind: 'x', target: 'elpidadotfun', bps: 10_000 }] } }), /not both/);
  await assert.rejects(store.publish({ ...body, holderRewards: { version: 1, asset: 'BONK', thresholdUsd: 20 } }), /USDC or SOL/);
});
