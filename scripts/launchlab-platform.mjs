// Elpida as a Raydium LaunchLab platform (Solana). Malik runs this on his PC; nothing here touches a key unless
// --yes is given, and it never prints one.
//
//   node scripts/launchlab-platform.mjs configs --cluster devnet [--sol-usd 58]
//       LaunchLab's SOL and USDC global configs on the cluster (Raydium's trade fee, migrate fee, limits), the
//       CPMM fee configs a graduated pool can use, and whether Elpida's $3K and $20K curves fit.
//   node scripts/launchlab-platform.mjs create --cluster devnet --keypair <admin keypair file> \
//       --claim-wallet <address> --nft-wallet <address> --fee-bps 100 --creator-fee-bps 50 --platform-lp-pct 10 \
//       --cp-config <CPMM AmmConfig address> --treasury <address> [--launch-fee-usd 10 --launch-fee-floor-sol 0.02]
//       [--name Elpida --web https://elpida.fun --img <logo url>] [--yes]
//       Dry run without --yes. With --yes the admin key signs createPlatformConfig, the account is read back and
//       deployments/solana-<cluster>-launchlab.json is written (commit it in a PR). --treasury receives the $10 launch
//       fee inside every launch transaction and the keeper's 20%; on mainnet it is required (a Squads vault address).
//   node scripts/launchlab-platform.mjs keygen --out <file>
//       A new keypair file (for the admin or the keeper) that is never printed; prints only its address. Refuses to
//       overwrite a file.
//   node scripts/launchlab-platform.mjs set-fees --cluster devnet --keypair <admin keypair file> --fee-bps 100 --creator-fee-bps 0 [--yes]
//       Changes the platform and creator fee (every other setting is kept); dry run without --yes; updates the record.
//   node scripts/launchlab-platform.mjs status --cluster devnet --admin <address>
//   node scripts/launchlab-platform.mjs stocks --cluster mainnet [--write] [--list <jupiter json>] [--batch 100]
//       Every Ondo stock on Solana as a quote asset (finds them in Jupiter's verified list; reads only): each mint's
//       Ondo check, whether Raydium registered it for CPMM (so a curve can graduate), and which have a LaunchLab
//       config. --write puts the stocks with a config in deployments/solana-mainnet-launchlab.json (commit it in a PR).
//       Use --batch 10 with an RPC that caps getMultipleAccounts at 10 accounts. xStocks (Backed) the same way: those with
//       a constant-product config that pass the mint check are written too, with Backed's mint authority and decimals.
//
// Options: --rpc <url> (or SOLANA_RPC_URL). The admin wallet owns the platform (one platform per wallet); the claim
// wallet signs fee claims (the keeper); the NFT wallet receives the Fee Key NFT of every graduated pool (a Squads
// vault on mainnet).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { ondoInTokenList, xStocksInTokenList, stockMintCheck, stockMetadata, stockConfigCandidates, mintExtensions, mintAuthorityOf, EXT } from '../packages/solana/stock-quotes.mjs';

const JUPITER_VERIFIED = 'https://lite-api.jup.ag/tokens/v2/tag?query=verified';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import * as web3 from '@solana/web3.js';
import { createLaunchLab, elpidaCurve, curveMarketCaps, curveProblems, ELPIDA_PRESETS, FEE_DENOM, WSOL_MINT, LAUNCHLAB_PROGRAM, CPMM_PROGRAM } from '../packages/solana/launchlab.mjs';

const USDC = { mainnet: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', devnet: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU' };
const CPMM_CONFIG_API = { mainnet: 'https://api-v3.raydium.io/main/cpmm-config', devnet: 'https://api-v3-devnet.raydium.io/main/cpmm-config' };
const DEFAULT_RPC = { mainnet: 'https://api.mainnet-beta.solana.com', devnet: 'https://api.devnet.solana.com' };

const root = fileURLToPath(new URL('../', import.meta.url));
const { values: args, positionals: [command] } = parseArgs({ allowPositionals: true, options: {
  cluster: { type: 'string', default: 'devnet' }, rpc: { type: 'string' }, keypair: { type: 'string' }, admin: { type: 'string' },
  'claim-wallet': { type: 'string' }, 'nft-wallet': { type: 'string' }, 'fee-bps': { type: 'string' }, 'creator-fee-bps': { type: 'string' },
  'platform-lp-pct': { type: 'string' }, 'cp-config': { type: 'string' }, name: { type: 'string', default: 'Elpida' },
  web: { type: 'string', default: 'https://elpida.fun' }, img: { type: 'string', default: 'https://elpida.fun/assets/brand/apple-touch-icon.png' },
  treasury: { type: 'string' }, 'launch-fee-usd': { type: 'string', default: '10' }, 'launch-fee-floor-sol': { type: 'string', default: '0.02' }, out: { type: 'string' },
  'sol-usd': { type: 'string' }, yes: { type: 'boolean', default: false }, list: { type: 'string' }, batch: { type: 'string' }, write: { type: 'boolean', default: false },
} });
const cluster = args.cluster === 'mainnet-beta' ? 'mainnet' : args.cluster;
if (!['mainnet', 'devnet'].includes(cluster)) throw new Error('--cluster must be mainnet or devnet');
const connection = new web3.Connection(args.rpc ?? process.env.SOLANA_RPC_URL ?? DEFAULT_RPC[cluster], 'confirmed');
const ll = createLaunchLab(web3, { cluster });
const key = text => { try { return new web3.PublicKey(String(text).trim()); } catch { throw new Error(`Not a Solana address: ${text}`); } };
const recordPath = `${root}deployments/solana-${cluster}-launchlab.json`;
const pct = rate => `${(Number(rate) / Number(FEE_DENOM) * 100).toFixed(3).replace(/\.?0+$/, '')}%`;
const sol = lamports => (Number(lamports) / 1e9).toLocaleString('en-US', { maximumFractionDigits: 4 });

async function globalConfigs() {
  const found = [];
  for (const [label, mint] of [['SOL', WSOL_MINT], ['USDC', USDC[cluster]]]) for (let index = 0; index < 4; index++) {
    const id = ll.globalConfig(mint, 0, index);
    const info = await connection.getAccountInfo(id);
    if (info && info.owner.equals(ll.programId)) found.push({ label, mint, index, id, config: ll.decodeGlobalConfig(info.data) });
  }
  return found;
}

async function solUsd() {
  if (args['sol-usd']) return Number(args['sol-usd']);
  try {
    const res = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd');
    return (await res.json()).solana.usd;
  } catch { throw new Error('Could not fetch the SOL price; pass --sol-usd'); }
}

async function configs() {
  console.log(`LaunchLab ${cluster}: program ${ll.programId.toBase58()}`);
  const price = await solUsd();
  for (const { label, index, id, config: c } of await globalConfigs()) {
    const decimals = label === 'SOL' ? 9 : 6;
    const unit = n => (Number(n) / 10 ** decimals).toLocaleString('en-US', { maximumFractionDigits: 4 });
    console.log(`\n${label} config #${index}: ${id.toBase58()}`);
    console.log(`  Raydium trade fee ${pct(c.tradeFeeRate)}; migrate fee ${unit(c.migrateFee)} ${label}; minimum raise ${unit(c.minFundRaisingB)} ${label}`);
    console.log(`  min sell ${pct(c.minSellRateA)} of supply; min left for the pool ${pct(c.minMigrateRateA)}; max locked ${pct(c.maxLockRate)}; max referral ${pct(c.maxShareFeeRate)}`);
    for (const preset of Object.values(ELPIDA_PRESETS)) {
      const quoteUsd = label === 'SOL' ? price : 1;
      const curve = elpidaCurve(preset.id, { quoteUsd, quoteDecimals: decimals, migrateFee: c.migrateFee });
      const caps = curveMarketCaps(curve, { migrateFee: c.migrateFee });
      const usd = atoms => Math.round(atoms / 10 ** decimals * quoteUsd).toLocaleString('en-US');
      const problems = curveProblems(curve, c);
      console.log(`  ${preset.label} launchpad: raises ${unit(curve.totalFundRaisingB)} ${label}, sells ${Number(curve.totalSellA / 1_000_000n).toLocaleString('en-US')} tokens, $${usd(caps.start)} -> $${usd(caps.graduation)}${problems.length ? `  NOT VALID: ${problems.join('; ')}` : '  ok'}`);
    }
  }
  console.log(`\nSOL price used: $${price}`);
  try {
    const res = await fetch(CPMM_CONFIG_API[cluster]);
    const list = (await res.json()).data ?? [];
    console.log(`\nCPMM fee configs (program ${CPMM_PROGRAM[cluster]}); a graduated pool trades at the one the platform picks:`);
    for (const c of list) console.log(`  ${c.id}  trade fee ${pct(c.tradeFeeRate)}  (index ${c.index}, pool creation ${sol(c.createPoolFee)} SOL)`);
  } catch (error) { console.log(`\nCould not list CPMM configs from ${CPMM_CONFIG_API[cluster]}: ${error.message}`); }
}

function plan() {
  for (const name of ['claim-wallet', 'nft-wallet', 'fee-bps', 'creator-fee-bps', 'platform-lp-pct', 'cp-config'])
    if (args[name] === undefined) throw new Error(`--${name} is required`);
  const feeRate = BigInt(Math.round(Number(args['fee-bps']) * 100));
  const creatorFeeRate = BigInt(Math.round(Number(args['creator-fee-bps']) * 100));
  const platformScale = BigInt(Math.round(Number(args['platform-lp-pct']) * 10_000));
  if (cluster === 'mainnet' && !args.treasury) throw new Error('--treasury <address> is required on mainnet (the Squads vault that receives launch fees and the 20%)');
  const launchFee = args.treasury ? { usd: Number(args['launch-fee-usd']), treasury: key(args.treasury).toBase58(), minLamports: String(BigInt(Math.round(Number(args['launch-fee-floor-sol']) * 1e9))) } : null;
  if (launchFee && !(launchFee.usd > 0 && launchFee.usd <= 1000)) throw new Error('--launch-fee-usd must be between 0 and 1000');
  return { claimFeeWallet: key(args['claim-wallet']), lockNftWallet: key(args['nft-wallet']), cpConfigId: key(args['cp-config']),
    feeRate, creatorFeeRate, platformScale, burnScale: FEE_DENOM - platformScale, name: args.name, web: args.web, img: args.img, launchFee };
}

async function create() {
  if (!args.keypair) throw new Error('--keypair <admin keypair file> is required');
  const p = plan();
  const admin = web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(args.keypair, 'utf8'))));
  const { launchFee, ...config } = p;
  const { instruction, platformId } = ll.createPlatformConfig({ admin: admin.publicKey, ...config });
  const cp = await connection.getAccountInfo(p.cpConfigId);
  if (!cp || !cp.owner.equals(new web3.PublicKey(CPMM_PROGRAM[cluster]))) throw new Error(`${p.cpConfigId.toBase58()} is not a CPMM fee config on ${cluster}`);
  if (await connection.getAccountInfo(platformId)) throw new Error(`This admin already has a platform: ${platformId.toBase58()} (run status)`);
  const balance = await connection.getBalance(admin.publicKey);
  console.log(`Create the Elpida platform on LaunchLab ${cluster}:
  admin          ${admin.publicKey.toBase58()} (balance ${sol(balance)} SOL)
  platform       ${platformId.toBase58()}
  fee claims     ${p.claimFeeWallet.toBase58()}
  Fee Key NFTs   ${p.lockNftWallet.toBase58()}
  platform fee   ${pct(p.feeRate)} of every curve trade; creator fee ${pct(p.creatorFeeRate)}
  at graduation  ${pct(p.platformScale)} of the pool's LP locked for Elpida's Fee Key, ${pct(p.burnScale)} burned
  CPMM config    ${p.cpConfigId.toBase58()}
  branding       ${p.name} · ${p.web} · ${p.img}
  launch fee     ${launchFee ? `$${launchFee.usd} in SOL to ${launchFee.treasury}, listed only if at least ${sol(launchFee.minLamports)} SOL was paid` : 'none (no --treasury)'}`);
  // The keeper splits Elpida's 1% itself and refuses any other rates (apps/api/launchlab-keeper.mjs).
  if (p.feeRate !== 10_000n || p.creatorFeeRate !== 0n) console.log('\nNote: the fee keeper only runs with --fee-bps 100 --creator-fee-bps 0 (1% platform, 0% creator).');
  if (p.claimFeeWallet.equals(admin.publicKey)) console.log('\nNote: the claim wallet is the admin. On mainnet the claim wallet should be the keeper, a separate key.');
  if (!args.yes) { console.log('\nDry run. Add --yes to sign and send.'); return; }
  const tx = new web3.Transaction().add(instruction);
  const signature = await web3.sendAndConfirmTransaction(connection, tx, [admin], { commitment: 'confirmed' });
  const info = await connection.getAccountInfo(platformId);
  const onChain = ll.decodePlatformConfig(info.data);
  const record = { cluster, launchlabProgram: LAUNCHLAB_PROGRAM[cluster], platformId: platformId.toBase58(), admin: admin.publicKey.toBase58(),
    claimFeeWallet: onChain.platformClaimFeeWallet.toBase58(), lockNftWallet: onChain.platformLockNftWallet.toBase58(),
    feeRate: String(onChain.feeRate), creatorFeeRate: String(onChain.creatorFeeRate), platformScale: String(onChain.platformScale), burnScale: String(onChain.burnScale),
    cpConfigId: onChain.cpConfigId.toBase58(), name: onChain.name, web: onChain.web, img: onChain.img,
    globalConfigs: Object.fromEntries((await globalConfigs()).filter(g => g.index === 0).map(g => [g.label, g.id.toBase58()])),
    createdAt: new Date().toISOString(), createTx: signature };
  if (launchFee) record.launchFee = { ...launchFee, since: record.createdAt };
  writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`\nCreated: ${signature}\nWrote ${recordPath}. Commit it on a branch and open a PR.`);
}

function keygen() {
  if (!args.out) throw new Error('--out <file> is required');
  if (existsSync(args.out)) throw new Error(`${args.out} exists; choose another file (it is never overwritten)`);
  const k = web3.Keypair.generate();
  writeFileSync(args.out, JSON.stringify([...k.secretKey]), { mode: 0o600, flag: 'wx' });
  console.log(`New keypair: ${k.publicKey.toBase58()}\nSaved to ${args.out}. Keep it private: never paste it anywhere or commit it.`);
}

async function status() {
  const adminKey = args.admin ? key(args.admin) : existsSync(recordPath) ? key(JSON.parse(readFileSync(recordPath, 'utf8')).admin) : null;
  if (!adminKey) throw new Error('--admin <address> is required (no record yet)');
  const platformId = ll.platform(adminKey);
  const info = await connection.getAccountInfo(platformId);
  if (!info) { console.log(`No platform for ${adminKey.toBase58()} on ${cluster} (would be ${platformId.toBase58()}).`); return; }
  const p = ll.decodePlatformConfig(info.data);
  console.log(`Platform ${platformId.toBase58()} (${p.name}, ${p.web})
  fee claims ${p.platformClaimFeeWallet.toBase58()}; Fee Key NFTs ${p.platformLockNftWallet.toBase58()}
  platform fee ${pct(p.feeRate)}; creator fee ${pct(p.creatorFeeRate)}; LP kept ${pct(p.platformScale)}, burned ${pct(p.burnScale)}
  CPMM config ${p.cpConfigId.toBase58()}; curve rules ${p.restrictCurveParam ? 'on' : 'off'}; config allowlist ${p.restrictGlobalConfig ? 'on' : 'off'}`);
  for (const [label, mint] of [['SOL', WSOL_MINT], ['USDC', USDC[cluster]]]) {
    const vault = ll.platformFeeVault(platformId, mint);
    const balance = await connection.getTokenAccountBalance(vault).catch(() => null);
    console.log(`  unclaimed ${label} fees: ${balance ? balance.value.uiAmountString : '0'} (vault ${vault.toBase58()})`);
  }
}

async function setFees() {
  if (!args.keypair) throw new Error('--keypair <admin keypair file> is required');
  for (const name of ['fee-bps', 'creator-fee-bps']) if (args[name] === undefined) throw new Error(`--${name} is required`);
  const admin = web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(args.keypair, 'utf8'))));
  const platformId = ll.platform(admin.publicKey), info = await connection.getAccountInfo(platformId);
  if (!info) throw new Error(`No platform for ${admin.publicKey.toBase58()} on ${cluster}.`);
  const current = ll.decodePlatformConfig(info.data);
  const feeRate = BigInt(Math.round(Number(args['fee-bps']) * 100)), creatorFeeRate = BigInt(Math.round(Number(args['creator-fee-bps']) * 100));
  console.log(`Change the fees of platform ${platformId.toBase58()} on ${cluster}:
  platform fee  ${pct(current.feeRate)} -> ${pct(feeRate)}
  creator fee   ${pct(current.creatorFeeRate)} -> ${pct(creatorFeeRate)}
  everything else stays as it is (wallets, LP split, CPMM config, branding).`);
  if (!args.yes) { console.log('\nDry run. Add --yes to sign and send.'); return; }
  const signature = await web3.sendAndConfirmTransaction(connection, new web3.Transaction().add(ll.updatePlatformAll({ admin: admin.publicKey, current, feeRate, creatorFeeRate })), [admin], { commitment: 'confirmed' });
  const after = ll.decodePlatformConfig((await connection.getAccountInfo(platformId)).data);
  if (after.feeRate !== feeRate || after.creatorFeeRate !== creatorFeeRate) throw new Error('The platform did not take the new fees; check the transaction.');
  if (existsSync(recordPath)) {
    const record = JSON.parse(readFileSync(recordPath, 'utf8'));
    Object.assign(record, { feeRate: String(after.feeRate), creatorFeeRate: String(after.creatorFeeRate), feesChangedAt: new Date().toISOString(), feesTx: signature });
    writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`);
  }
  console.log(`\nDone: ${signature}\nUpdated ${recordPath}. Commit it on a branch and open a PR.`);
}

async function stocks() {
  if (cluster !== 'mainnet') throw new Error('Ondo stocks are on mainnet only: pass --cluster mainnet');
  const batch = Math.max(1, Math.min(100, Number(args.batch ?? 100)));
  const read = async keys => { const out = []; for (let i = 0; i < keys.length; i += batch) out.push(...await connection.getMultipleAccountsInfo(keys.slice(i, i + batch))); return out; };
  // Discovery: Jupiter's verified tokens (or --list <file> of that JSON). Only the on-chain check below decides.
  const list = args.list ? JSON.parse(readFileSync(args.list, 'utf8')) : await (await fetch(JUPITER_VERIFIED)).json();
  const mints = ondoInTokenList(list).map(key);
  console.log(`${mints.length} Ondo stocks in ${args.list ?? 'Jupiter\'s verified list'}`);
  const registryOf = mint => web3.PublicKey.findProgramAddressSync([Buffer.from('support_mint'), mint.toBytes()], key(CPMM_PROGRAM.mainnet))[0];
  const mintInfos = await read(mints), registries = await read(mints.map(registryOf));
  const candidates = mints.map(m => stockConfigCandidates(ll, m)), configInfos = await read(candidates.flat().map(c => c.address));
  const entries = [], rows = [];
  mints.forEach((mint, i) => {
    const info = mintInfos[i], check = info ? stockMintCheck(info.data, info.owner.toBase58()) : { problems: ['mint not found'] };
    const meta = info ? stockMetadata(info.data) : null;
    const found = candidates[i].filter((c, j) => configInfos[i * 12 + j]?.owner.equals(ll.programId));
    const config = found.find(c => c.curveType === 0);
    rows.push({ symbol: meta?.symbol ?? '?', ok: !check.problems.length, registered: !!registries[i], configs: found.length });
    if (check.problems.length) console.log(`  ${meta?.symbol ?? mint.toBase58()}: NOT usable (${check.problems.join('; ')})`);
    else if (config && meta) entries.push({ mint: mint.toBase58(), configId: config.address.toBase58(), symbol: meta.symbol, name: meta.name });
  });
  console.log(`Ondo mint check passed: ${rows.filter(r => r.ok).length}/${rows.length}`);
  console.log(`Registered for Raydium CPMM (can graduate): ${rows.filter(r => r.registered).length}`);
  console.log(`With a LaunchLab config: ${rows.filter(r => r.configs).length}${rows.some(r => r.configs) ? ` (${rows.filter(r => r.configs).map(r => r.symbol).join(', ')})` : ''}`);
  if (!entries.length) console.log('\nNo Ondo stock has a constant-product LaunchLab config yet; Ondo stock pairs stay off.');
  entries.push(...await xStocksReport(list, read, registryOf));
  if (!entries.length) { console.log('\nNo stock is usable yet; stock pairs stay off.'); return; }
  if (!args.write) { console.log(`\n${entries.length} stocks are ready. Run again with --write to put them in ${recordPath}, then commit it in a PR.`); return; }
  const record = JSON.parse(readFileSync(recordPath, 'utf8'));
  record.stockQuotes = entries.sort((x, y) => x.symbol.localeCompare(y.symbol));
  record.stockQuotesCheckedAt = new Date().toISOString();
  writeFileSync(recordPath, `${JSON.stringify(record, null, 2)}\n`);
  console.log(`\nWrote ${entries.length} stocks to ${recordPath}. Commit it on a branch and open a PR.`);
}

// LaunchLab curve types; Elpida launches on constant product (0).
const CURVE_NAMES = ['constant product', 'fixed price', 'linear'];
// xStocks (Malik, 18 December 2026: "Yes proceed with that"): every xStock with a constant-product LaunchLab config
// becomes a quote, like Ondo's. Backed's mint authority is the one most xStocks share; it is printed, recorded with
// each entry, and checked again before every launch and trade. Every xStock carries an issuer permanent delegate.
async function xStocksReport(list, read, registryOf) {
  const found = xStocksInTokenList(list);
  console.log(`\n${found.length} xStocks in ${args.list ?? 'Jupiter\'s verified list'}`);
  if (!found.length) return [];
  const mints = found.map(x => key(x.mint));
  const infos = await read(mints), registries = await read(mints.map(registryOf));
  const candidates = mints.map(m => stockConfigCandidates(ll, m)), configInfos = await read(candidates.flat().map(c => c.address));
  const counts = new Map();
  for (const info of infos) { const a = info ? mintAuthorityOf(info.data)?.authority : null; if (a) counts.set(a, (counts.get(a) ?? 0) + 1); }
  const [authority, shared] = [...counts].sort((x, y) => y[1] - x[1])[0] ?? [null, 0];
  console.log(`xStocks mint authority (shared by ${shared} of ${found.length}): ${authority ?? 'none found'}`);
  const withConfig = [], delegate = [], entries = [];
  found.forEach((x, i) => {
    const info = infos[i], ext = info ? mintExtensions(info.data) : null;
    if (ext?.has(EXT.permanentDelegate)) delegate.push(x.symbol);
    const own = candidates[i].filter((c, j) => configInfos[i * 12 + j]?.owner.equals(ll.programId));
    const types = [...new Set(own.map(c => c.curveType))];
    if (types.length) withConfig.push(`${x.symbol} (${types.map(t => CURVE_NAMES[t] ?? t).join(', ')})`);
    const config = own.find(c => c.curveType === 0);
    if (!config || !info || !authority) return;
    const decimals = mintAuthorityOf(info.data)?.decimals;
    const check = stockMintCheck(info.data, info.owner.toBase58(), undefined, { provider: 'xStocks', authority, decimals, permanentDelegate: true });
    if (check.problems.length) { console.log(`  ${x.symbol}: NOT usable (${check.problems.join('; ')})`); return; }
    entries.push({ mint: x.mint, configId: config.address.toBase58(), symbol: x.symbol, name: stockMetadata(info.data)?.name || x.name, provider: 'xStocks', mintAuthority: authority, decimals });
  });
  console.log(`xStocks registered for Raydium CPMM (can graduate): ${registries.filter(Boolean).length}`);
  console.log(`xStocks with a LaunchLab config: ${withConfig.length}${withConfig.length ? ` (${withConfig.join(', ')})` : ''}`);
  console.log(`  usable now (constant product, mint check passed): ${entries.length}${entries.length ? ` (${entries.map(e => e.symbol).join(', ')})` : ''}`);
  console.log(`xStocks with an issuer permanent delegate (Backed can move tokens out of any account, pool vaults included): ${delegate.length}`);
  return entries;
}

const commands = { configs, create, status, 'set-fees': setFees, keygen, stocks };
if (!commands[command]) { console.error('usage: node scripts/launchlab-platform.mjs configs|create|set-fees|status|keygen|stocks --cluster devnet|mainnet …'); process.exit(1); }
await commands[command]();
