// Elpida's LP fees on graduated LaunchLab pools, collected through a Squads proposal (Malik, 17 December 2026).
//
//   node scripts/launchlab-lp-fees.mjs [--cluster mainnet] [--rpc <url>] [--out lp-fees.txt]
//
// Reads only. Finds the Fee Key NFTs that the Squads vault (the platform's NFT wallet) holds for Elpida's graduated
// pools, and prints transactions in base58 that collect their LP fees:
//   - the SOL or USDC side goes to the keeper's claim wallet, which credits it to the token and splits it 50% airdrop,
//     30% creators, 20% treasury, like trading fees;
//   - the token side goes to the vault.
// In Squads: Developers → TX Builder → Create transaction → Add instruction → Import base58 encoded tx → paste one →
// Add instruction → Run Simulation (it must pass) → Initiate. Two of the three members approve, then execute.
// Run it again later for new fees; a pool with nothing new collects nothing.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import * as web3 from '@solana/web3.js';
import { createLaunchLab, launchlabQuotes } from '../packages/solana/launchlab.mjs';
import { findFeeKeys, collectTransactions } from '../packages/solana/launchlab-lp-fees.mjs';

const { values: args } = parseArgs({ options: { cluster: { type: 'string', default: 'mainnet' }, rpc: { type: 'string' }, out: { type: 'string' } } });
const cluster = args.cluster === 'mainnet-beta' ? 'mainnet' : args.cluster;
if (!['mainnet', 'devnet'].includes(cluster)) throw new Error('--cluster must be mainnet or devnet');
const root = fileURLToPath(new URL('../', import.meta.url));
const record = JSON.parse(readFileSync(`${root}deployments/solana-${cluster}-launchlab.json`, 'utf8'));
if (!record.lockNftWallet || !record.claimFeeWallet || !record.cpConfigId) throw new Error('The platform record needs lockNftWallet, claimFeeWallet and cpConfigId.');
const connection = new web3.Connection(args.rpc ?? process.env.SOLANA_RPC_URL ?? (cluster === 'mainnet' ? 'https://api.mainnet-beta.solana.com' : 'https://api.devnet.solana.com'), 'confirmed');
const ll = createLaunchLab(web3, { cluster, programId: record.launchlabProgram ?? record.programId });
const quoteMints = launchlabQuotes({ ...record, globalConfigs: record.globalConfigs ?? { SOL: 'x' } }, cluster).map(q => q.mint);

const feeKeys = await findFeeKeys({ web3, connection, ll, record, vault: record.lockNftWallet, quoteMints, cluster });
console.log(`Squads vault ${record.lockNftWallet}: ${feeKeys.length} Fee Key${feeKeys.length === 1 ? '' : 's'} of Elpida's graduated pools.`);
if (!feeKeys.length) process.exit(0);
const { blockhash } = await connection.getLatestBlockhash('confirmed');
const txs = collectTransactions({ web3, ll, feeKeys, vault: record.lockNftWallet, keeper: record.claimFeeWallet, blockhash, cluster });
const text = txs.map((t, i) => `# Transaction ${i + 1} of ${txs.length}: collects LP fees for ${t.pools.join(', ')}\n${t.base58}\n`).join('\n');
console.log(`\n${text}`);
if (args.out) { writeFileSync(args.out, text); console.log(`Saved to ${args.out}.`); }
console.log('In Squads: TX Builder → Import base58 encoded tx → Run Simulation → Initiate; two members approve, then execute.');
