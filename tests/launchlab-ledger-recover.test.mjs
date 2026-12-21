// Recovering the Solana keeper's ledger from the chain (21 Dec 2026): Oracle's keeper claimed and paid after the data copy
// Altare loaded, and Altare's keeper halted. Each unknown transaction becomes the row the keeper would have written.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as web3 from '@solana/web3.js';
import { DatabaseSync } from 'node:sqlite';
import { LaunchLabKeeper } from '../apps/api/launchlab-keeper.mjs';
import { planRecovery, applyRecovery, readMoves, classify } from '../apps/api/launchlab-ledger-recover.mjs';
import { launchlabTables } from '../packages/indexer/launchlab-sync.mjs';
import { LAUNCHLAB_PROGRAM, WSOL_MINT } from '../packages/solana/launchlab.mjs';

const payer = web3.Keypair.generate(), treasury = web3.Keypair.generate().publicKey, platformId = web3.Keypair.generate().publicKey;
const creator = web3.Keypair.generate().publicKey.toBase58(), stranger = web3.Keypair.generate().publicKey.toBase58(), MINT = web3.Keypair.generate().publicKey.toBase58();
const launchlab = { programId: LAUNCHLAB_PROGRAM.devnet, platformId: platformId.toBase58(), claimFeeWallet: payer.publicKey.toBase58(), globalConfigs: { SOL: web3.Keypair.generate().publicKey.toBase58() }, feeRate: '10000', creatorFeeRate: '0' };
const W = payer.publicKey.toBase58(), T = treasury.toBase58();

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE trades (signature TEXT, idx INTEGER, mint TEXT, slot INTEGER, timestamp INTEGER, data TEXT); CREATE TABLE tokens (mint TEXT PRIMARY KEY, created INTEGER, data TEXT)');
  launchlabTables(db);
  db.prepare('INSERT INTO tokens VALUES(?,?,?)').run(MINT, 1, JSON.stringify({ address: MINT, creator }));
  // One curve trade that paid Elpida 0.01 SOL: 0.003 SOL is the creator's.
  db.prepare('INSERT INTO trades VALUES(?,?,?,?,?,?)').run('t1', 0, MINT, 1, 1_000, JSON.stringify({ launchlab: true, feeRaw: '10000000', quoteMint: WSOL_MINT }));
  const keeper = new LaunchLabKeeper({ web3, connection: {}, launchlab, network: { key: 'solana-devnet' }, payer: { publicKey: payer.publicKey }, treasury, index: { db }, canSign: () => false });
  return keeper;
}
const ptx = ({ at, keys, instructions, pre = [], post = [], inner = [], err = null }) => ({ blockTime: at, slot: at, meta: { err, preTokenBalances: pre, postTokenBalances: post, innerInstructions: inner },
  transaction: { message: { accountKeys: keys.map(pubkey => ({ pubkey })), instructions } } });
const transfer = (to, lamports) => ({ program: 'system', programId: '11111111111111111111111111111111', parsed: { type: 'transfer', info: { source: W, destination: to, lamports } } });

function chainTxs(keeper) {
  const vault = keeper.ll.platformFeeVault(keeper.platformId, WSOL_MINT).toBase58();
  const bal = (i, amount, owner = 'vault-authority') => ({ accountIndex: i, mint: WSOL_MINT, owner, uiTokenAmount: { amount } });
  return [
    // Out of order on purpose: the plan sorts by time.
    { signature: 'treasury1', tx: ptx({ at: 2_010, keys: [W, T], instructions: [transfer(T, 2_000_000)] }) },
    { signature: 'claim1', tx: ptx({ at: 2_000, keys: [W, vault, 'keeper-wsol'], instructions: [{ programId: launchlab.programId, accounts: [], data: '' }, { program: 'spl-token', programId: 'Tokenkeg', parsed: { type: 'closeAccount', info: {} } }],
      pre: [bal(1, '10000000'), bal(2, '0', W)], post: [bal(1, '0')] }) },
    { signature: 'creator1', tx: ptx({ at: 3_000, keys: [W, creator], instructions: [transfer(creator, 3_000_000)] }) },
    { signature: 'unwrap1', tx: ptx({ at: 3_100, keys: [W, 'keeper-wsol'], instructions: [{ program: 'spl-token', programId: 'Tokenkeg', parsed: { type: 'closeAccount', info: {} } }] }) },
  ];
}

test('each unknown transaction becomes the row the keeper would have written', () => {
  const keeper = setup(), txs = chainTxs(keeper);
  const plan = planRecovery({ keeper, txs });
  assert.deepEqual(plan.claims.map(c => [c.signature, c.lamports, c.treasury, c.creators, c.airdrop, c.vault, c.asset]), [['claim1', '10000000', '2000000', '3000000', '5000000', null, 'SOL']]);
  assert.deepEqual(plan.treasury.map(t => [t.signature, t.claim]), [['treasury1', 'claim1']], 'the treasury payment is matched to its claim by exact amount');
  assert.deepEqual(plan.payouts.map(p => [p.signature, p.mint, p.idx, p.wallet, p.lamports]), [['creator1', MINT, 0, creator, '3000000']], 'the creator payout is the one allocation that could claim exactly that');
  assert.deepEqual(plan.acknowledged.map(a => a.signature), ['unwrap1']);
  assert.equal(plan.unexplained.length, 0);

  applyRecovery(keeper.db, plan);
  assert.equal(keeper.db.prepare('SELECT treasury_sig FROM claims WHERE signature=?').get('claim1').treasury_sig, 'treasury1', 'the treasury is not paid again');
  const fees = keeper.creatorFees(MINT);
  assert.equal(fees.paid, '3000000'); assert.equal(fees.claimable, '0', 'the creator is not paid again');
  assert.equal(keeper.airdropAvailable('SOL'), 5_000_000n, 'the airdrop share is held');
  assert.equal(keeper.db.prepare("SELECT kind FROM reconciled WHERE signature='unwrap1'").get().kind, 'recovered');
  // Every recovered signature is now known to the keeper's wallet check (reconcile reads every `signature` column).
  const known = new Set();
  for (const { name } of keeper.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all())
    for (const { name: col } of keeper.db.prepare(`PRAGMA table_info(${name})`).all())
      if (/^(signature|treasury_sig|swap_sig)$/.test(col)) for (const r of keeper.db.prepare(`SELECT ${col} AS s FROM ${name} WHERE ${col} IS NOT NULL`).all()) known.add(r.s);
  for (const { signature } of txs) assert.ok(known.has(signature), signature);
});

test('a payment nothing explains stops the whole write', () => {
  const keeper = setup(), txs = [...chainTxs(keeper), { signature: 'mystery', tx: ptx({ at: 4_000, keys: [W, stranger], instructions: [transfer(stranger, 123_456)] }) }];
  const plan = planRecovery({ keeper, txs });
  assert.deepEqual(plan.unexplained.map(u => u.signature), ['mystery']);
  assert.throws(() => applyRecovery(keeper.db, plan), /unexplained/);
  assert.equal(keeper.db.prepare('SELECT COUNT(*) AS n FROM claims').get().n, 0, 'nothing was written');
});

test('a treasury payment with no matching claim, or a payout no allocation could claim exactly, is unexplained', () => {
  const keeper = setup();
  const plan = planRecovery({ keeper, txs: [
    { signature: 'orphan', tx: ptx({ at: 2_010, keys: [W, T], instructions: [transfer(T, 999)] }) },
    { signature: 'toomuch', tx: ptx({ at: 3_000, keys: [W, creator], instructions: [transfer(creator, 5_000_000)] }) },
  ] });
  assert.deepEqual(plan.unexplained.map(u => u.signature), ['orphan', 'toomuch']);
});

test('reading a transaction: rent for a new token account is not a payment; several payments are not guessed', () => {
  const rent = ptx({ at: 1, keys: [W, 'new-ata'], instructions: [transfer('new-ata', 2_039_280)], post: [{ accountIndex: 1, mint: WSOL_MINT, owner: W, uiTokenAmount: { amount: '0' } }] });
  assert.equal(classify(readMoves(rent, { wallet: W, programId: launchlab.programId })).kind, 'other');
  const batch = ptx({ at: 1, keys: [W, creator, stranger], instructions: [transfer(creator, 1), transfer(stranger, 2)] });
  assert.equal(classify(readMoves(batch, { wallet: W, programId: launchlab.programId })).kind, 'unexplained');
});

// 21 Dec 2026, Altare's dry run: Oracle paid the treasury 0.0027875 SOL for a claim that swept 0.0178875 SOL. The keeper
// had recorded the 0.0139375 SOL it read before claiming; the rest arrived in between and stayed in the wallet unsplit.
test('a treasury payment for less than the claim swept: the claim is recorded at the amount the keeper used', () => {
  const keeper = setup(), vault = keeper.ll.platformFeeVault(keeper.platformId, WSOL_MINT).toBase58();
  const bal = (i, amount) => ({ accountIndex: i, mint: WSOL_MINT, owner: 'vault-authority', uiTokenAmount: { amount } });
  const plan = planRecovery({ keeper, txs: [
    { signature: 'claimP', tx: ptx({ at: 5_000, keys: [W, vault], instructions: [{ programId: launchlab.programId, accounts: [], data: '' }], pre: [bal(1, '17887500')], post: [bal(1, '0')] }) },
    { signature: 'treasuryP', tx: ptx({ at: 5_001, keys: [W, T], instructions: [transfer(T, 2_787_500)] }) },
  ] });
  assert.equal(plan.unexplained.length, 0);
  assert.deepEqual(plan.claims.map(c => [c.lamports, c.treasury, c.creators, c.airdrop, c.swept]), [['13937500', '2787500', '4181250', '6968750', '17887500']]);
  assert.deepEqual(plan.treasury.map(t => [t.signature, t.claim]), [['treasuryP', 'claimP']]);
  // Much later, or for a share no smaller amount explains, it stays unexplained.
  const late = planRecovery({ keeper, txs: [
    { signature: 'claimQ', tx: ptx({ at: 5_000, keys: [W, vault], instructions: [{ programId: launchlab.programId, accounts: [], data: '' }], pre: [bal(1, '17887500')], post: [bal(1, '0')] }) },
    { signature: 'treasuryQ', tx: ptx({ at: 9_000, keys: [W, T], instructions: [transfer(T, 2_787_500)] }) },
  ] });
  assert.deepEqual(late.unexplained.map(u => u.signature), ['treasuryQ']);
});
