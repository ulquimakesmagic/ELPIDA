// Recovers the Solana LaunchLab keeper's ledger from the chain after a failover (apps/api/launchlab-ledger-recover.mjs).
//
//   node --env-file=<server env file> scripts/launchlab-ledger-recover.mjs [--cluster mainnet] [--write]
//
// Run it on the server, while the Elpida server is stopped (for example as a step before it in the startup command). It
// reads ELPIDA_DATA_DIR and SOLANA_RPC_URL, finds the claim wallet's transactions the ledger does not know (the keeper's own
// check), and prints what each one is and the row it becomes. Without --write nothing changes. With --write it first copies
// the ledger next to itself (launchlab-keeper-<cluster>.sqlite.before-recover-<time>), then adds the rows in one
// transaction, and refuses if any transaction is unexplained. It never signs or sends anything and never reads a key: the
// keeper is built with the claim wallet's public address only.
import { parseArgs } from 'node:util';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as web3 from '@solana/web3.js';
import { LaunchLabKeeper } from '../apps/api/launchlab-keeper.mjs';
import { planRecovery, applyRecovery } from '../apps/api/launchlab-ledger-recover.mjs';
import { launchlabConfig } from '../apps/api/server.mjs';
import { rpcHost, solanaRpcList } from '../packages/solana/rpc-config.mjs';

const { values: args } = parseArgs({ options: { cluster: { type: 'string', default: 'mainnet' }, write: { type: 'boolean', default: false }, 'data-dir': { type: 'string' },
  'index-db': { type: 'string' }, 'keeper-db': { type: 'string' }, limit: { type: 'string', default: '1000' } } });
const say = fields => console.log(JSON.stringify({ event: 'launchlab_recover', ...fields }));

const cluster = args.cluster, rec = launchlabConfig(cluster);
if (!rec) throw new Error(`No LaunchLab record for ${cluster}.`);
const dataDir = resolve(args['data-dir'] ?? process.env.ELPIDA_DATA_DIR ?? 'local-data');
const files = readdirSync(dataDir);
const keeperDb = args['keeper-db'] ?? join(dataDir, files.find(f => f.endsWith(`launchlab-keeper-${cluster}.sqlite`)) ?? `launchlab-keeper-${cluster}.sqlite`);
const indexDb = args['index-db'] ?? join(dataDir, files.find(f => new RegExp(`(^|-)public-solana-${cluster}-.*\\.sqlite$`).test(f)) ?? '');
if (!indexDb.endsWith('.sqlite')) throw new Error(`No Solana index database in ${dataDir}; pass --index-db.`);
// SOLANA_RPC_URL may list several RPCs (comma-separated); use the first that answers, so a key that has run out of
// credits (Alchemy: "Monthly capacity limit exceeded") does not stop the recovery. Only hosts are printed.
const { urls } = solanaRpcList(process.env);
if (!urls.length) throw new Error('SOLANA_RPC_URL is not set.');
// The probe fails fast on a rate limit; the connection then used keeps web3's own retry with backoff, and each
// transaction read below waits between calls and moves to the next answering RPC on a 429.
const answering = [];
for (const url of urls) {
  const probe = new web3.Connection(url, { commitment: 'confirmed', disableRetryOnRateLimit: true });
  try { await probe.getSlot(); answering.push(url); }
  catch (error) { say({ step: 'rpc_skipped', host: rpcHost(url), reason: String(error?.message ?? error).slice(0, 80).replace(/https?:\/\/\S+/g, '<url>') }); }
}
if (!answering.length) throw new Error(`None of the ${urls.length} Solana RPC(s) answered.`);
const connections = answering.map(url => new web3.Connection(url, 'confirmed'));
const connection = connections[0];
say({ step: 'rpc', host: rpcHost(answering[0]), answering: answering.length });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function readTransaction(signature) {
  let last;
  for (let attempt = 0; attempt < 4 * connections.length; attempt++) {
    const c = connections[attempt % connections.length];
    try { return await c.getParsedTransaction(signature, { maxSupportedTransactionVersion: 0, commitment: 'confirmed' }); }
    catch (error) { last = error; await sleep(Math.min(8000, 500 * 2 ** Math.floor(attempt / connections.length))); }
  }
  throw last;
}
const index = { db: new DatabaseSync(indexDb, { readOnly: true }) };
const treasury = rec.launchFee?.treasury;
if (!treasury) throw new Error('The LaunchLab record has no treasury.');
// Only the claim wallet's address: this keeper cannot sign.
const keeper = new LaunchLabKeeper({ web3, connection, launchlab: rec, network: { key: `solana-${cluster}`, cluster, mainnet: cluster === 'mainnet' },
  payer: { publicKey: new web3.PublicKey(rec.claimFeeWallet) }, treasury: new web3.PublicKey(treasury), index, path: keeperDb, canSign: () => false, log: () => {} });

const unknown = await keeper.reconcile({ limit: Number(args.limit) });
say({ step: 'unknown', wallet: rec.claimFeeWallet, keeperDb, indexDb, count: unknown.length });
const txs = [];
for (const signature of unknown) {
  const tx = await readTransaction(signature);
  await sleep(250);
  if (!tx) throw new Error(`Transaction ${signature} is not available from the RPC.`);
  txs.push({ signature, tx });
}
const plan = planRecovery({ keeper, txs });
for (const c of plan.claims) say({ row: 'claim', ...c, when: new Date(c.at * 1000).toISOString() });
for (const t of plan.treasury) say({ row: 'treasury_paid', ...t, when: new Date(t.at * 1000).toISOString() });
for (const p of plan.payouts) say({ row: 'creator_payout', ...p, when: new Date(p.at * 1000).toISOString() });
for (const a of plan.acknowledged) say({ row: 'acknowledged', ...a, when: new Date(a.at * 1000).toISOString() });
for (const u of plan.unexplained) say({ row: 'UNEXPLAINED', ...u, when: new Date(u.at * 1000).toISOString() });
say({ step: 'plan', claims: plan.claims.length, treasury: plan.treasury.length, payouts: plan.payouts.length, acknowledged: plan.acknowledged.length, unexplained: plan.unexplained.length, write: args.write });

if (args.write) {
  if (plan.unexplained.length) { say({ step: 'refused', reason: 'unexplained transactions; nothing written' }); process.exitCode = 1; }
  else if (!unknown.length) say({ step: 'nothing_to_write' });
  else {
    const backup = `${keeperDb}.before-recover-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    keeper.db.exec(`VACUUM INTO '${backup.replace(/'/g, "''")}'`);
    applyRecovery(keeper.db, plan);
    const left = await keeper.reconcile({ limit: Number(args.limit) });
    say({ step: 'written', backup, stillUnknown: left.length });
  }
}
keeper.db.close(); index.db.close();
