// Regenerates tests/fixtures/launchlab-sdk-vectors.json from Raydium's own SDK, so tests/launchlab.test.mjs can check
// packages/solana/launchlab.mjs against it without the SDK being a dependency of this repo.
//
//   mkdir /tmp/rsdk && cd /tmp/rsdk && npm init -y && npm i --ignore-scripts @raydium-io/raydium-sdk-v2@0.2.88-alpha
//   node scripts/launchlab-vectors.mjs --sdk /tmp/rsdk
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const sdkDir = arg('--sdk');
if (!sdkDir) { console.error('usage: node scripts/launchlab-vectors.mjs --sdk <dir with node_modules/@raydium-io/raydium-sdk-v2>'); process.exit(1); }
const require = createRequire(`${sdkDir.replace(/\/$/, '')}/package.json`);
const sdk = require('@raydium-io/raydium-sdk-v2');
const { PublicKey, Keypair } = require('@solana/web3.js');
const BN = require('bn.js');
const version = require('@raydium-io/raydium-sdk-v2/package.json').version;

// Deterministic keys.
const k = i => Keypair.fromSeed(Uint8Array.from({ length: 32 }, (_, j) => (i * 31 + j) % 256)).publicKey;
const admin = k(1), claimWallet = k(2), nftWallet = k(3), creator = k(4), mintA = k(5), trader = k(6), cpConfig = k(7), usdc = k(8);
const WSOL = new PublicKey('So11111111111111111111111111111111111111112');
const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const ixJson = ix => ({ data: Buffer.from(ix.data).toString('hex'), keys: ix.keys.map(m => [m.pubkey.toBase58(), m.isWritable, m.isSigner]) });
const s = v => v.toString();

const out = { sdkVersion: version, keys: Object.fromEntries(Object.entries({ admin, claimWallet, nftWallet, creator, mintA, trader, cpConfig, usdc }).map(([n, v]) => [n, v.toBase58()])), clusters: {} };

for (const [cluster, programId] of [['mainnet', sdk.LAUNCHPAD_PROGRAM], ['devnet', sdk.DEV_LAUNCHPAD_PROGRAM]]) {
  const platformId = sdk.getPdaPlatformId(programId, admin).publicKey;
  const configId = sdk.getPdaLaunchpadConfigId(programId, WSOL, 0, 0).publicKey;
  const poolId = sdk.getPdaLaunchpadPoolId(programId, mintA, WSOL).publicKey;
  const vaultA = sdk.getPdaLaunchpadVaultId(programId, poolId, mintA).publicKey;
  const vaultB = sdk.getPdaLaunchpadVaultId(programId, poolId, WSOL).publicKey;
  const metadata = sdk.getPdaMetadataKey(mintA).publicKey;
  const auth = sdk.getPdaLaunchpadAuth(programId).publicKey;
  const platformVault = sdk.getPdaPlatformVault(programId, platformId, WSOL).publicKey;
  const creatorVault = sdk.getPdaCreatorVault(programId, creator, WSOL).publicKey;
  const pdas = {
    programId: programId.toBase58(), platformId: platformId.toBase58(), configId: configId.toBase58(),
    configUsdc3: sdk.getPdaLaunchpadConfigId(programId, usdc, 0, 3).publicKey.toBase58(),
    poolId: poolId.toBase58(), vaultA: vaultA.toBase58(), vaultB: vaultB.toBase58(), metadata: metadata.toBase58(), auth: auth.toBase58(),
    eventAuthority: sdk.getPdaCpiEvent(programId).publicKey.toBase58(),
    platformVault: platformVault.toBase58(), creatorVault: creatorVault.toBase58(),
    platformFeeVaultAuth: sdk.getPdaPlatformFeeVaultAuth(programId).publicKey.toBase58(),
    creatorFeeVaultAuth: sdk.getPdaCreatorFeeVaultAuth(programId).publicKey.toBase58(),
  };
  const curve = { supply: new BN('1000000000000000'), totalSellA: new BN('759000000000000'), totalFundRaisingB: new BN('124000000000') };
  const init = sdk.initializeV2(programId, creator, creator, configId, platformId, auth, poolId, mintA, WSOL, vaultA, vaultB, metadata, TOKEN,
    6, 'Hope Coin', 'HOPE', 'https://elpida.fun/m/hope.json', { type: 'ConstantCurve', migrateType: 'cpmm', ...curve },
    new BN(0), new BN(0), new BN(0), 0);
  const traderA = sdk.getATAAddress(trader, mintA, TOKEN).publicKey, traderB = sdk.getATAAddress(trader, WSOL, TOKEN).publicKey;
  const buy = sdk.buyExactInInstruction(programId, trader, auth, configId, platformId, poolId, traderA, traderB, vaultA, vaultB, mintA, WSOL, TOKEN, TOKEN,
    platformVault, creatorVault, new BN('1500000000'), new BN('1000000'));
  const sell = sdk.sellExactInInstruction(programId, trader, auth, configId, platformId, poolId, traderA, traderB, vaultA, vaultB, mintA, WSOL, TOKEN, TOKEN,
    platformVault, creatorVault, new BN('5000000000'), new BN('1'));
  const platform = sdk.createPlatformConfig(programId, admin, claimWallet, nftWallet, claimWallet, platformId, cpConfig, admin,
    { platformScale: new BN(100000), creatorScale: new BN(0), burnScale: new BN(900000) }, new BN(10000), new BN(5000),
    'Elpida', 'https://elpida.fun', 'https://elpida.fun/logo.png', new BN(0));
  const claimWalletB = sdk.getATAAddress(claimWallet, WSOL, TOKEN).publicKey;
  const claimPlatform = sdk.claimPlatformFeeFromVault(programId, platformId, claimWallet, sdk.getPdaPlatformFeeVaultAuth(programId).publicKey,
    platformVault, claimWalletB, WSOL, TOKEN);
  const creatorB = sdk.getATAAddress(creator, WSOL, TOKEN).publicKey;
  const claimCreator = sdk.claimCreatorFee(programId, creator, sdk.getPdaCreatorFeeVaultAuth(programId).publicKey, creatorVault, creatorB, WSOL, TOKEN);
  const update = sdk.updatePlatformConfig(programId, admin, platformId, { type: 'updateAll', value: {
    platformClaimFeeWallet: claimWallet, platformLockNftWallet: nftWallet, platformVestingWallet: claimWallet, cpConfigId: cpConfig,
    migrateCpLockNftScale: { platformScale: new BN(100000), creatorScale: new BN(0), burnScale: new BN(900000) }, feeRate: new BN(7000),
    name: 'Elpida', web: 'https://elpida.fun', img: 'https://elpida.fun/logo.png', transferFeeExtensionAuth: admin, creatorFeeRate: new BN(3000), platformVestingScale: new BN(0) } });
  out.clusters[cluster] = { pdas, instructions: { updatePlatformAll: ixJson(update), initializeV2: ixJson(init), buyExactIn: ixJson(buy), sellExactIn: ixJson(sell), createPlatformConfig: ixJson(platform),
    claimPlatformFeeFromVault: ixJson(claimPlatform), claimCreatorFee: ixJson(claimCreator) } };
}

// Account layouts: encode sample values with the SDK's layouts, so the test decodes the same bytes.
const enc = (layout, value) => { const b = Buffer.alloc(layout.span); layout.encode(value, b); return b; };
const disc = Buffer.alloc(8, 7);
const poolValue = {
  epoch: new BN(1110), bump: 254, status: 0, mintDecimalsA: 6, mintDecimalsB: 9, migrateType: 1,
  supply: new BN('1000000000000000'), totalSellA: new BN('759000000000000'), virtualA: new BN('1073000000000000'), virtualB: new BN('30000000000'),
  realA: new BN('123456789000'), realB: new BN('4567000000'), totalFundRaisingB: new BN('124000000000'), protocolFee: new BN(11), platformFee: new BN(22), migrateFee: new BN(33),
  vestingSchedule: { totalLockedAmount: new BN(1), cliffPeriod: new BN(2), unlockPeriod: new BN(3), startTime: new BN(4), totalAllocatedShare: new BN(5) },
  configId: k(20), platformId: k(21), mintA, mintB: WSOL, vaultA: k(22), vaultB: k(23), creator, mintProgramFlag: 0, cpmmCreatorFeeOn: 1, platformVestingShare: new BN(6),
  [`${''}`]: undefined,
};
const configValue = {
  epoch: new BN(9), curveType: 0, index: 0, migrateFee: new BN(0), tradeFeeRate: new BN(2500), maxShareFeeRate: new BN(10000), minSupplyA: new BN(10000000),
  maxLockRate: new BN(300000), minSellRateA: new BN(200000), minMigrateRateA: new BN(200000), minFundRaisingB: new BN('30000000000'),
  mintB: WSOL, protocolFeeOwner: k(30), migrateFeeOwner: k(31), migrateToAmmWallet: k(32), migrateToCpmmWallet: k(33),
};
const name = Array.from({ length: 64 }, (_, i) => i < 6 ? 'Elpida'.charCodeAt(i) : 0);
const web = Array.from({ length: 256 }, (_, i) => i < 18 ? 'https://elpida.fun'.charCodeAt(i) : 0);
const img = Array.from({ length: 256 }, () => 0);
const platformValue = {
  epoch: new BN(1), platformClaimFeeWallet: claimWallet, platformLockNftWallet: nftWallet, platformScale: new BN(100000), creatorScale: new BN(0), burnScale: new BN(900000),
  feeRate: new BN(10000), name, web, img, cpConfigId: cpConfig, creatorFeeRate: new BN(5000), transferFeeExtensionAuth: admin, platformVestingWallet: claimWallet,
  platformVestingScale: new BN(0), platformCpCreator: PublicKey.default, restrictGlobalConfig: 0, restrictCurveParam: 1, curveRuleManager: admin,
};
const withDisc = (layout, value) => {
  const fields = layout.fields.slice(1); // the first unnamed u64 is the discriminator slot
  const b = Buffer.alloc(layout.span);
  layout.encode({ ...value }, b);
  disc.copy(b, 0);
  return { span: layout.span, fields: fields.length, hex: b.toString('hex') };
};
out.layouts = {
  pool: withDisc(sdk.LaunchpadPool, poolValue),
  globalConfig: withDisc(sdk.LaunchpadConfig, configValue),
  platformConfig: withDisc(sdk.PlatformConfig, platformValue),
};
out.layoutValues = {
  pool: { ...Object.fromEntries(Object.entries(poolValue).filter(([n]) => n).map(([n, v]) => [n, v instanceof PublicKey ? v.toBase58() : BN.isBN(v) ? s(v) : typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([a, b]) => [a, s(b)])) : v])) },
  globalConfig: Object.fromEntries(Object.entries(configValue).map(([n, v]) => [n, v instanceof PublicKey ? v.toBase58() : BN.isBN(v) ? s(v) : v])),
  platformConfig: { feeRate: '10000', creatorFeeRate: '5000', platformScale: '100000', burnScale: '900000', name: 'Elpida', web: 'https://elpida.fun', cpConfigId: cpConfig.toBase58(), restrictCurveParam: 1, curveRuleManager: admin.toBase58() },
};

// Curve maths: SDK results for a grid of pools, amounts and rates.
const rates = [
  { protocolFeeRate: 2500, platformFeeRate: 10000, creatorFeeRate: 5000, shareFeeRate: 0 },
  { protocolFeeRate: 2500, platformFeeRate: 50000, creatorFeeRate: 10000, shareFeeRate: 1000 },
  { protocolFeeRate: 0, platformFeeRate: 0, creatorFeeRate: 0, shareFeeRate: 0 },
];
const curves = [
  { supply: '1000000000000000', totalSellA: '759000000000000', totalFundRaisingB: '124000000000', migrateFee: '0' },
  { supply: '1000000000000000', totalSellA: '691000000000000', totalFundRaisingB: '533000000000', migrateFee: '1000000' },
  { supply: '1000000000000000', totalSellA: '793100000000000', totalFundRaisingB: '85000000000', migrateFee: '0' },
];
out.curves = [];
for (const c of curves) {
  const init = sdk.LaunchpadPoolInitParam ?? null;
  const { a, b } = sdk.Curve.getCurve(0).getInitParam({ supply: new BN(c.supply), totalFundRaising: new BN(c.totalFundRaisingB), totalSell: new BN(c.totalSellA), totalLockedAmount: new BN(0), migrateFee: new BN(c.migrateFee) });
  const entry = { ...c, virtualA: s(a), virtualB: s(b), quotes: [] };
  for (const realB of ['0', '30000000000', String(BigInt(c.totalFundRaisingB) - 1000n)]) {
    const realBn = new BN(realB);
    const realA = realB === '0' ? new BN(0) : sdk.Curve.getCurve(0).buyExactIn({ poolInfo: { virtualA: a, virtualB: b, realA: new BN(0), realB: new BN(0) }, amount: realBn });
    const pool = { virtualA: a, virtualB: b, realA, realB: realBn, totalSellA: new BN(c.totalSellA), totalFundRaisingB: new BN(c.totalFundRaisingB) };
    for (const r of rates) {
      const R = Object.fromEntries(Object.entries(r).map(([n, v]) => [n, new BN(v)]));
      for (const amountB of ['1000', '1500000000', '200000000000']) {
        const q = sdk.Curve.buyExactIn({ poolInfo: pool, amountB: new BN(amountB), curveType: 0, ...R, transferFeeConfigA: undefined, transferFeeConfigB: undefined, slot: 0 });
        entry.quotes.push({ side: 'buy', realA: s(realA), realB, rates: r, amount: amountB, amountA: s(q.amountA.amount), amountB: s(q.amountB), fees: Object.fromEntries(Object.entries(q.splitFee).map(([n, v]) => [n, s(v)])) });
      }
      if (!realA.isZero()) for (const amountA of ['1000000', realA.div(new BN(2)).toString()]) {
        const q = sdk.Curve.sellExactIn({ poolInfo: pool, amountA: new BN(amountA), curveType: 0, ...R, transferFeeConfigA: undefined, transferFeeConfigB: undefined, slot: 0 });
        entry.quotes.push({ side: 'sell', realA: s(realA), realB, rates: r, amount: amountA, amountA: s(q.amountA.amount), amountB: s(q.amountB), fees: Object.fromEntries(Object.entries(q.splitFee).map(([n, v]) => [n, s(v)])) });
      }
    }
  }
  out.curves.push(entry);
}

const file = fileURLToPath(new URL('../tests/fixtures/launchlab-sdk-vectors.json', import.meta.url));
writeFileSync(file, `${JSON.stringify(out, null, 1)}\n`);
console.log(`wrote ${file} from @raydium-io/raydium-sdk-v2 ${version}`);
