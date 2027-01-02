import {CreatorFeeTotals} from './creator-fees.mjs';
import { indexedChange, indexedActivity, activityOf } from '../web/discovery.mjs';
import { marketActivity } from './market-activity.mjs';
import { protocolAnalytics } from './protocol-analytics.mjs';
import { feeAnalytics } from './fee-analytics.mjs';
import { AdminAuth, parseAdminAddresses, sessionCookie, clearCookie } from './admin-auth.mjs';
import { prelaunchPolicy } from './prelaunch.mjs';
import { createAdminSafeWiring, elysiumWiringProvider } from './admin-safe-wiring.mjs';
import { createAdminSafeTreasury } from './admin-safe-treasury.mjs';
import { createElysiumRelay } from './elysium-relay.mjs';
import { readTreasuries, operatorAddresses, cachedLoader } from './admin-overview.mjs';
import { SiteAnalytics, cleanEvent, telemetryLimiter, restrictedJurisdictions } from './site-analytics.mjs';
import { createElpidaSolana, creatorRowDue, v2Owed } from '../../packages/solana/client.mjs';
import { reviewedStockQuotes } from '../../packages/solana/stock-quotes.mjs';
import { PriceKeeper } from './price-keeper.mjs';
import {configuredGraduationKeeper} from './graduation-keeper.mjs';
import {configuredBuybackKeeper} from './buyback-keeper.mjs';
import {configuredFlywheelKeeper} from './flywheel-keeper.mjs';
import {createStockCatalog} from './stock-catalog.mjs';
import {createCoinbaseStocks} from './coinbase-stocks.mjs';
import {createRobinhoodStockIcons} from './robinhood-stock-icons.mjs';
import {createOndoStatus} from './ondo-status.mjs';
import {createDexscreener} from './dexscreener.mjs';
import {gmgnChart} from './gmgn.mjs';
import {v2CreatorLifetime} from './v2-creator-fees.mjs';
import {feeSplitOf} from '../../packages/core/v2-economics.mjs';
import {scannerFeed,scannerToken} from './scanner-feed.mjs';
import {createSwap,swapTokens,swapFeeFor,KYBER_CHAINS} from './swap.mjs';
import {createSolanaSwap} from './solana-swap.mjs';
import { createCashQuotes } from './cash-quotes.mjs';
import {createXStockIcons} from './xstock-icons.mjs';
import {latestUpdate as pythLatestUpdate,PYTH_ID} from './pyth-hermes.mjs';
import {StockPrices} from './stock-prices.mjs';
import { SolanaStockPrices } from './solana-stock-prices.mjs';
import {testnetDexes} from '../../packages/core/uniswap.mjs';
import { FeedRelay } from './feed-relay.mjs';
import { testDexArtifacts } from './test-dex-artifacts.mjs';
import { v4Artifacts } from './v4-artifacts.mjs';
import { createStaticAssets, contentVersion } from './static-assets.mjs';
import { PublicIndexer, recentTrade, feedTrades } from './public-indexer.mjs';
import { TradeFeed } from './trade-feed.mjs';
import { SolanaIndexer } from '../../packages/indexer/solana-indexer.mjs';
import { configuredLaunchLabKeeper } from './launchlab-keeper.mjs';
import { configuredLease } from './active-lease.mjs';
import { configuredReplica } from './failover-replica.mjs';
import { configuredWeeklyCopy } from './weekly-copy.mjs';
import { startBots, BOT_DB } from '../bots/index.mjs';
import { solanaLaunchTiers, executeSolanaLaunch } from '../bots/solana/launch.mjs';
import { RotatingRpcProvider as BotRpcProvider } from './rotating-provider.mjs';
import { KeeperLease } from '../../packages/core/keeper-lease.mjs';
// Reads the site makes with POST: served on a standby server too (nothing is saved).
const STANDBY_POSTS = new Set(['/api/swap/build', '/api/telemetry', '/api/identity/status', '/api/identity/names', '/api/identity/native', '/api/identity/activity', '/api/identity/holdings', '/api/solana-swap/order', '/api/metadata/challenge', '/api/cash/quote']);
import { LaunchLabClaims } from './launchlab-claims.mjs';
import { validateSolanaRpc, solanaRpcList, rpcHost, rpcRotation } from '../../packages/solana/rpc-config.mjs';
import * as solanaWeb3 from '@solana/web3.js';
import { createCircleFunding } from './circle-test-wallets.mjs';
import { VanityMintPool, vanityKey, clientAddress } from './vanity-mints.mjs';
import { publicApiV1 } from './public-api-v1.mjs';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { brotliCompressSync, gzipSync, constants as zlibConstants } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createRuntime } from './curve-runtime.mjs';
import {MetadataStore, validCid} from './metadata-store.mjs';
import { BRANDING } from '../web/branding-spec.mjs';
import {UploadAdmission} from './upload-admission.mjs';
import {configuredBackup} from './backup-runner.mjs';
import {OperationsMonitor,evaluateOperations} from './operations-health.mjs';
import {tmpdir} from 'node:os';
import {Contract,keccak256,formatUnits,parseUnits,Network} from 'ethers';
import {HolderTheses,thesisIdentity} from './holder-theses.mjs';
import {walletData,nativeBalanceReader,solBalances,solanaUsdc} from './wallet-data.mjs';
import {WalletProfiles} from './wallet-profiles.mjs';
import {HolderChat} from './holder-chat.mjs';
import {positionSummary,reconcileFills} from '../../packages/core/position.mjs';
import { walletHistory, historyTotals } from './wallet-pnl.mjs';
import { publicOrigin, acceptsRequest } from './network-policy.mjs';
import { graphicCache, artworkRecord } from './token-graphic.mjs';
import { TOKEN_PATH, renderTokenPage, renderTokenNotFound, renderTokenUnavailable } from '../../packages/core/token-seo.mjs';
import { memoryReport } from './memory-report.mjs';
import { Thumbnails, thumbWidth } from './thumbnails.mjs';
import { PriceHistory, priceEntries } from './price-history.mjs';
import { usdReferenceFor, stockRegionStatus, blockedCountriesFrom, STOCK_BLOCKED_COUNTRIES } from '../../packages/core/pairs.mjs';
const stockBlockedCountries=blockedCountriesFrom(process.env.ELPIDA_STOCK_BLOCKED_COUNTRIES)??STOCK_BLOCKED_COUNTRIES;
import { trendingCards, withPreloads, withFirstScreen, storedMetadataImage } from './home-preload.mjs';
import { getHeapStatistics } from 'node:v8';
import { productionGuard, formatGuardReport, durableStorage } from './production-guard.mjs';
import { PAGES, canonicalOrigin, renderPage, renderSitemap, renderRobots, renderLlms } from '../../packages/core/seo.mjs';
import { createTokenizedEquity } from '../../packages/core/tokenized-equity.mjs';
import { MAX_METADATA_REQUEST_BYTES, normalizeMetadata } from '../web/metadata.mjs';
import { WalletTokenLists, walletTokenEntries } from './wallet-tokenlist.mjs';
const tokenizedEquity=createTokenizedEquity(JSON.parse(readFileSync(new URL('../../config/tokenized-equity-registry.json',import.meta.url),'utf8')),{env:process.env});
import { solanaDevnet, solanaLocalnet, solanaMainnet } from '../../packages/core/networks.mjs';
// The EVM networks this server runs: the public testnets, or on the mainnet site (ELPIDA_MODE=mainnet) the mainnets
// whose V2 deployment record is ready (apps/api/evm-networks.mjs).
import { evm, evmNetworks } from './evm-networks.mjs';
import { siteHtml, seoText } from './site-copy.mjs';
import { payoutReport, payoutsCsv, payoutPageHtml, validMonth } from './airdrop-payouts.mjs';
import { payoutGraphic } from './payout-graphic.mjs';
import { isDexModel } from '../../packages/core/curve-model.mjs';
import { V2RewardsService } from './v2-rewards-service.mjs';
import { usdOracles } from '../../packages/core/usd-oracles.mjs';
import { configuredV2Keeper } from './v2-keeper.mjs';
import { configuredSolanaV2Keeper } from './v2-keeper-solana.mjs';
import { V2Identities, xResultLink } from './v2-identities.mjs';
import { SolanaV2Rewards } from './v2-rewards-solana.mjs';
import { toJson } from '../../packages/indexer/v2-rewards.mjs';
import { isHiddenToken } from '../../packages/core/hidden-tokens.mjs';

const webRoot = fileURLToPath(new URL('../web/', import.meta.url));
const ethersFile = fileURLToPath(new URL('../../node_modules/ethers/dist/ethers.min.js', import.meta.url));
const resources = new Map([['/', ['index.html', 'text/html']], ['/launch', ['index.html', 'text/html']], ['/reward-policy.mjs', ['reward-policy.mjs', 'text/javascript']], ['/reward-ui.mjs', ['reward-ui.mjs', 'text/javascript']], ['/metadata.mjs', ['metadata.mjs', 'text/javascript']], ['/launch-capabilities.mjs', ['launch-capabilities.mjs', 'text/javascript']], ['/styles.css', ['styles.css', 'text/css']], ['/app.mjs', ['app.mjs', 'text/javascript']], ['/live-trades.mjs', ['live-trades.mjs', 'text/javascript']], ['/chart-format.mjs', ['chart-format.mjs', 'text/javascript']], ['/wallet.mjs', ['wallet.mjs', 'text/javascript']], ['/solana-wallet.mjs', ['solana-wallet.mjs', 'text/javascript']], ['/ui.mjs', ['ui.mjs', 'text/javascript']], ['/launch-flow.mjs', ['launch-flow.mjs', 'text/javascript']], ['/token-page.mjs', ['token-page.mjs', 'text/javascript']], ['/amounts.mjs', ['amounts.mjs', 'text/javascript']], ['/rewards-view.mjs', ['rewards-view.mjs', 'text/javascript']]]);
// Static design assets (brand, fonts, icon sprite): only these extensions, only inside apps/web/assets.
const assetRoot = fileURLToPath(new URL('../web/assets/', import.meta.url));
resources.set('/branding-editor.mjs',['branding-editor.mjs','text/javascript']);
resources.set('/branding-spec.mjs',['branding-spec.mjs','text/javascript']);
for(const name of ['chart-draw','chart-model','chart-controls'])resources.set('/'+name+'.mjs',[name+'.mjs','text/javascript']);
resources.set('/chart-studies.mjs',['chart-studies.mjs','text/javascript']);
resources.set('/terminal-chart.mjs',['terminal-chart.mjs','text/javascript']);
resources.set('/token-workspace-chart.mjs',['token-workspace-chart.mjs','text/javascript']);
resources.set('/vendor-loader.mjs',['vendor-loader.mjs','text/javascript']);
resources.set('/holder-terminal.mjs',['holder-terminal.mjs','text/javascript']);
resources.set('/token-market.mjs',['token-market.mjs','text/javascript']);
resources.set('/chat-signature.mjs',['chat-signature.mjs','text/javascript']);
for(const file of ['wallet-policy','wallet-identity','wallet-profile','wallet-portfolio','wallet-label'])resources.set('/'+file+'.mjs',[file+'.mjs','text/javascript']);
resources.set('/holder-chat.mjs',['holder-chat.mjs','text/javascript']);
resources.set('/trade-filter.mjs',['trade-filter.mjs','text/javascript']);
resources.set('/token-insights.mjs',['token-insights.mjs','text/javascript']);
resources.set('/burn-labels.mjs',['burn-labels.mjs','text/javascript']);
resources.set('/creator-split.mjs',['creator-split.mjs','text/javascript']);
resources.set('/token-lock.mjs',['token-lock.mjs','text/javascript']);
resources.set('/launchlab-wallet.mjs',['launchlab-wallet.mjs','text/javascript']);
resources.set('/launchlab-creator-view.mjs',['launchlab-creator-view.mjs','text/javascript']);
resources.set('/solana-creator-vault-view.mjs',['solana-creator-vault-view.mjs','text/javascript']);
resources.set('/native-trade-router.mjs',['native-trade-router.mjs','text/javascript']);
resources.set('/trade-draft.mjs',['trade-draft.mjs','text/javascript']);
resources.set('/test-stock-liquidity-ui.mjs',['test-stock-liquidity-ui.mjs','text/javascript']);
resources.set('/test-stock-liquidity.mjs',['test-stock-liquidity.mjs','text/javascript']);
resources.set('/test-stock.mjs',['test-stock.mjs','text/javascript']);
resources.set('/portfolio-view.mjs',['portfolio-view.mjs','text/javascript']);
resources.set('/portfolio-model.mjs',['portfolio-model.mjs','text/javascript']);
resources.set('/admin-view.mjs',['admin-view.mjs','text/javascript']);
resources.set('/admin-safe-wiring.mjs',['admin-safe-wiring.mjs','text/javascript']);
resources.set('/admin-safe-treasury.mjs',['admin-safe-treasury.mjs','text/javascript']);
resources.set('/admin-pairs.mjs',['admin-pairs.mjs','text/javascript']);
resources.set('/stock-approval.mjs',['stock-approval.mjs','text/javascript']);
resources.set('/tax-policy.mjs',['tax-policy.mjs','text/javascript']);
resources.set('/tax-wallet.mjs',['tax-wallet.mjs','text/javascript']);
resources.set('/v4-launchpad.mjs',['v4-launchpad.mjs','text/javascript']);
resources.set('/admin-launchpads.mjs',['admin-launchpads.mjs','text/javascript']);
resources.set('/admin-funds.mjs',['admin-funds.mjs','text/javascript']);
resources.set('/tax-allocation.mjs',['tax-allocation.mjs','text/javascript']);
resources.set('/wallet-discovery.mjs', ['wallet-discovery.mjs','text/javascript']);
resources.set('/wallet-token.mjs', ['wallet-token.mjs','text/javascript']);
resources.set('/discovery.mjs', ['discovery.mjs','text/javascript']);
resources.set('/official-tokens.mjs', ['official-tokens.mjs','text/javascript']);
resources.set('/chain-ui.mjs', ['chain-ui.mjs','text/javascript']);
resources.set('/stock-picker.mjs', ['stock-picker.mjs','text/javascript']);
resources.set('/usdc-conversion.mjs', ['usdc-conversion.mjs','text/javascript']);
resources.set('/launch-conversion.mjs', ['launch-conversion.mjs','text/javascript']);
resources.set('/usdc-funding.mjs', ['usdc-funding.mjs','text/javascript']);
resources.set('/payment-errors.mjs', ['payment-errors.mjs','text/javascript']);
resources.set('/analytics', ['index.html', 'text/html']);
resources.set('/payouts-view.mjs', ['payouts-view.mjs', 'text/javascript']);
resources.set('/analytics-view.mjs', ['analytics-view.mjs', 'text/javascript']);
resources.set('/swap-view.mjs', ['swap-view.mjs', 'text/javascript']);
resources.set('/solana-swap-view.mjs', ['solana-swap-view.mjs', 'text/javascript']);
resources.set('/solana-swap-check.mjs', ['solana-swap-check.mjs', 'text/javascript']);
resources.set('/hype-bridge.mjs', ['hype-bridge.mjs', 'text/javascript']);
resources.set('/relay-bridge.mjs', ['relay-bridge.mjs', 'text/javascript']);
resources.set('/solana-cash.mjs', ['solana-cash.mjs', 'text/javascript']);
resources.set('/solana-cash-view.mjs', ['solana-cash-view.mjs', 'text/javascript']);
resources.set('/cash-buy.mjs', ['cash-buy.mjs', 'text/javascript']);
resources.set('/rewards-cash-view.mjs', ['rewards-cash-view.mjs','text/javascript']);
resources.set('/launch-countdown.mjs', ['launch-countdown.mjs', 'text/javascript']);
resources.set('/v2-rewards-view.mjs', ['v2-rewards-view.mjs', 'text/javascript']);
resources.set('/analytics-figures.mjs', ['analytics-figures.mjs', 'text/javascript']);
resources.set('/v2-launchpad.mjs', ['v2-launchpad.mjs', 'text/javascript']);
resources.set('/metadata-cache.mjs', ['metadata-cache.mjs', 'text/javascript']);
resources.set('/wallet-batch.mjs', ['wallet-batch.mjs', 'text/javascript']);
resources.set('/public-rpc-signer.mjs', ['public-rpc-signer.mjs', 'text/javascript']);
resources.set('/one-confirmation.mjs', ['one-confirmation.mjs', 'text/javascript']);
resources.set('/paced-rpc.mjs', ['paced-rpc.mjs', 'text/javascript']);
resources.set('/graduation-unblock.mjs', ['graduation-unblock.mjs', 'text/javascript']);
resources.set('/safe-batch.mjs', ['safe-batch.mjs', 'text/javascript']);
resources.set('/upload-proof.mjs', ['upload-proof.mjs', 'text/javascript']);
resources.set('/upload-proof-worker.mjs', ['upload-proof-worker.mjs', 'text/javascript']);
resources.set('/circle-funding.mjs', ['circle-funding.mjs', 'text/javascript']);
resources.set('/clock.mjs', ['clock.mjs', 'text/javascript']);
resources.set('/theme.css', ['theme.css', 'text/css']);
resources.set('/search.mjs',['search.mjs','text/javascript']);
resources.set('/shell.mjs', ['shell.mjs', 'text/javascript']);
resources.set('/i18n.mjs', ['i18n.mjs', 'text/javascript']);
resources.set('/theme-boot.js', ['theme-boot.js', 'text/javascript']);
for (const name of ['hub','pulse','practice','studio','studio-models','studio-prompts','community','proof','install']) resources.set('/'+name+'.mjs',[name+'.mjs','text/javascript']);
for(const file of ['performance','pnl-scene','pnl-share','sell-presets','pnl-data','pnl-templates','pnl-images','pnl-layers','pnl-render','pnl-editor','pnl-output','pnl-export','pnl-viewer'])resources.set('/'+file+'.mjs',[file+'.mjs','text/javascript']);
resources.set('/studio.css',['studio.css','text/css']);
resources.set('/card',['card.html','text/html']);
resources.set('/hub.css',['hub.css','text/css']);
resources.set('/sw.js',['sw.js','text/javascript']);
resources.set('/explore-view.mjs', ['explore-view.mjs', 'text/javascript']);
resources.set('/bot-link.mjs', ['bot-link.mjs', 'text/javascript']);
resources.set('/odometer.mjs', ['odometer.mjs', 'text/javascript']);
resources.set('/explore.css', ['explore.css', 'text/css']);
resources.set('/token.css', ['token.css', 'text/css']);
resources.set('/launch.css', ['launch.css', 'text/css']);
resources.set('/docs.css', ['docs.css', 'text/css']);
resources.set('/learn.css', ['learn.css', 'text/css']);
resources.set('/resilience.mjs', ['resilience.mjs', 'text/javascript']);
resources.set('/resilience.css', ['resilience.css', 'text/css']);
resources.set('/token-landing.mjs', ['token-landing.mjs', 'text/javascript']);
resources.set('/docs-view.mjs', ['docs-view.mjs', 'text/javascript']);
resources.set('/consent.mjs', ['consent.mjs', 'text/javascript']);
resources.set('/terms.mjs', ['terms.mjs', 'text/javascript']);
resources.set('/consent.css', ['consent.css', 'text/css']);
resources.set('/glass.css', ['glass.css', 'text/css']);
resources.set('/admin-visitors.mjs', ['admin-visitors.mjs', 'text/javascript']);
const assetTypes = { '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const vendorFiles = new Map([
  ['/vendor/qrcode.mjs',fileURLToPath(new URL('../../node_modules/qrcode-generator/dist/qrcode.mjs',import.meta.url))],
  ['/vendor/lightweight-charts.js', fileURLToPath(new URL('../../node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.js', import.meta.url))],
  ['/vendor/ethers.js', ethersFile],
  ['/vendor/solana-web3.js', fileURLToPath(new URL('../../node_modules/@solana/web3.js/lib/index.iife.min.js', import.meta.url))],
  // PumpSwap's official SDK, bundled by scripts/build-pumpswap-vendor.mjs; loaded only to trade a migrated Solana token.
  ['/vendor/pumpswap.mjs', fileURLToPath(new URL('../web/vendor/pumpswap.mjs', import.meta.url))],
  ['/elpida-solana.mjs', fileURLToPath(new URL('../../packages/solana/client.mjs', import.meta.url))],
  ['/launchlab.mjs', fileURLToPath(new URL('../../packages/solana/launchlab.mjs', import.meta.url))],
  // launchlab.mjs imports './stock-quotes.mjs', which the browser asks for at the root.
  ['/stock-quotes.mjs', fileURLToPath(new URL('../../packages/solana/stock-quotes.mjs', import.meta.url))],
  ['/creator-split-doc.mjs', fileURLToPath(new URL('../../packages/core/creator-split-doc.mjs', import.meta.url))],
  ['/cpmm.mjs', fileURLToPath(new URL('../../packages/solana/cpmm.mjs', import.meta.url))],
  ['/pairs.mjs', fileURLToPath(new URL('../../packages/core/pairs.mjs', import.meta.url))],
  ['/stock-catalog.mjs', fileURLToPath(new URL('../../packages/core/stock-catalog.mjs', import.meta.url))],
  ['/chain-brands.mjs', fileURLToPath(new URL('../../packages/core/chain-brands.mjs', import.meta.url))],
  ['/dex-router.mjs', fileURLToPath(new URL('../../packages/core/dex-router.mjs', import.meta.url))],
  ['/curve-model.mjs', fileURLToPath(new URL('../../packages/core/curve-model.mjs', import.meta.url))],
  ['/v4-model.mjs', fileURLToPath(new URL('../../packages/core/v4-model.mjs', import.meta.url))],
  ['/v2-economics.mjs', fileURLToPath(new URL('../../packages/core/v2-economics.mjs', import.meta.url))],
  ['/stock-list.mjs', fileURLToPath(new URL('../../packages/core/stock-list.mjs', import.meta.url))],
  ['/payout-stable.mjs', fileURLToPath(new URL('../../packages/core/payout-stable.mjs', import.meta.url))],
]);
const base58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const IMMUTABLE = 'public, max-age=31536000, immutable';
// Compressed copies of the app's JavaScript and CSS, made once per file and build. Cloudflare compresses in front of
// Railway, but a host without it (Oracle, local) sent about 2 MB uncompressed on every first visit (PageSpeed, 14 Nov).
const compressedCache = new Map();
function sendCompressed(req, res, headers, body) {
  const accept = String(req.headers['accept-encoding'] ?? ''), size = Buffer.byteLength(body);
  const encoding = size < 1024 ? null : /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
  if (!encoding) { res.writeHead(200, headers); return res.end(body); }
  // A URL's body only changes with a deploy, which restarts the process and empties this cache.
  const key = `${encoding}:${req.url}:${size}`;
  let out = compressedCache.get(key);
  if (!out) {
    out = encoding === 'br' ? brotliCompressSync(body, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 9 } }) : gzipSync(body, { level: 9 });
    compressedCache.set(key, out);
    while (compressedCache.size > 400) compressedCache.delete(compressedCache.keys().next().value);
  }
  res.writeHead(200, { ...headers, 'Content-Encoding': encoding, 'Vary': 'Accept-Encoding', 'Content-Length': out.length });
  return res.end(out);
}
function chartBoundary(url,key){
  const end=Number(url.searchParams.get(key));
  return Number.isSafeInteger(end)&&end>0&&end<1e10?end:undefined;
}
/** A list size from ?limit= (trades and candles), 1 to 500. */
const listLimit = (url, fallback) => Math.max(1, Math.min(500, Number(url.searchParams.get('limit')) || fallback));
// Every served script and stylesheet, for versioned URLs and the modulepreload list (apps/api/static-assets.mjs).
const staticFiles = new Map([...[...resources].filter(([, [, type]]) => type !== 'text/html').map(([path, [name]]) => [path, resolve(webRoot, name)]), ...vendorFiles]);
const staticAssets = createStaticAssets({ files: staticFiles, version: process.env.ELPIDA_STATIC_CACHE === 'off' ? null : process.env.RAILWAY_ENVIRONMENT_NAME || process.env.NODE_ENV === 'production' || process.env.ELPIDA_STATIC_CACHE === 'on' ? contentVersion(staticFiles) : null });
const SOLANA_TICK_MS = Math.max(1500, Math.min(60000, Number(process.env.ELPIDA_SOLANA_INDEX_INTERVAL_MS) || 3000));

// Solana Devnet by default; ELPIDA_SOLANA_CLUSTER=localnet targets a local solana-test-validator.
// The deployment comes from networks.mjs `shared`, else from `npm run solana:deploy` output.
export function solanaConfig() {
  const cluster = process.env.ELPIDA_SOLANA_CLUSTER;
  // The mainnet site serves Solana only once Solana itself is on mainnet (ELPIDA_SOLANA_CLUSTER=mainnet); never devnet.
  if (evm.mode === 'mainnet' && cluster !== 'mainnet') return { ...solanaMainnet, deployment: null, disabled: true };
  const net = cluster === 'localnet' ? solanaLocalnet : cluster === 'mainnet' ? solanaMainnet : solanaDevnet;
  let deployment = null;
  if (net.shared?.programId && base58.test(net.shared.programId)) deployment = { programId: net.shared.programId, shared: true };
  else {
    // This machine's own deploy record first, then the committed public copy (what Railway serves).
    const file = [`../../local-data/solana-${net.cluster}.json`, `../../deployments/solana-${net.cluster}.json`].map(path => fileURLToPath(new URL(path, import.meta.url))).find(path => existsSync(path));
    if (file) {
      try {
        const record = JSON.parse(readFileSync(file, 'utf8'));
        if (base58.test(record.programId) && record.cluster === net.cluster) deployment = { programId: record.programId, shared: false, build: record.build ?? 'testnet', usdPricing: record.usdPricing && base58.test(record.usdPricing.priceAccount ?? '') ? { priceAccount: record.usdPricing.priceAccount, feeUsdE6: String(record.usdPricing.feeUsdE6), startFdvUsdE6: String(record.usdPricing.startFdvUsdE6), maxAgeSecs: Number(record.usdPricing.maxAgeSecs), usdcMint: base58.test(record.usdPricing.usdcMint ?? '') ? record.usdPricing.usdcMint : null } : null, pairs: Array.isArray(record.pairs) ? record.pairs.filter(p => p && base58.test(p.config ?? '') && base58.test(p.mint ?? '') && ['native', 'usdc', 'xstock', 'token'].includes(p.kind)).map(({ kind, key, symbol, name, mint, config, decimals, tokenProgram, test, wsol, faucet }) => ({ kind, key, symbol, name, mint, config, decimals, tokenProgram, test: !!test, wsol: !!wsol, faucet: faucet ?? null })) : null,
          // ELPIDA V2 SOL pair and distributors (npm run solana:deploy -- --v2): addresses and terms only.
          v2: record.v2 && base58.test(record.v2.config ?? '') ? { config: record.v2.config, creatorVaults: record.v2.creatorVaults === true, minFeeBps: Number(record.v2.minFeeBps), maxFeeBps: Number(record.v2.maxFeeBps), keeper: base58.test(record.v2.keeper ?? '') ? record.v2.keeper : null,
            flywheelVault: base58.test(record.v2.flywheelVault ?? '') ? record.v2.flywheelVault : null,
            // V2 test stock pairs (--v2-stocks): addresses, the bound test price and terms only.
            // V2 USDC and paired-token pairs (--v2-pairs): addresses and terms only.
            pairs: (Array.isArray(record.v2.pairs) ? record.v2.pairs : []).filter(x => ['usdc', 'token'].includes(x?.kind) && [x.config, x.mint, x.tokenProgram].every(v => base58.test(v ?? '')) && /^[A-Za-z0-9-]{1,16}$/.test(x.symbol ?? ''))
              .map(x => ({ kind: x.kind, key: String(x.key ?? x.symbol), symbol: x.symbol, name: String(x.name ?? x.symbol).slice(0, 80), mint: x.mint, decimals: Number(x.decimals), tokenProgram: x.tokenProgram, test: x.test !== false, config: x.config, faucet: x.faucet ? String(x.faucet) : null })),
            stocks: (Array.isArray(record.v2.stocks) ? record.v2.stocks : []).filter(x => [x?.config, x?.mint, x?.tokenProgram, x?.quotePricing?.priceAccount].every(v => base58.test(v ?? '')) && /^[A-Za-z0-9]{1,16}$/.test(x.symbol ?? ''))
              .map(x => ({ kind: 'xstock', key: String(x.key ?? x.symbol), symbol: x.symbol, name: String(x.name ?? x.symbol).slice(0, 80), mint: x.mint, decimals: Number(x.decimals), tokenProgram: x.tokenProgram, test: x.test !== false, config: x.config,
                quotePricing: { priceAccount: x.quotePricing.priceAccount, testPriceUsd: String(x.quotePricing.testPriceUsd ?? ''), startFdvUsdE6: String(x.quotePricing.startFdvUsdE6 ?? '') } })),
            distributors: Object.fromEntries(['airdrop', 'holder'].filter(k => base58.test(record.v2.distributors?.[k]?.address ?? '')).map(k => [k, { address: record.v2.distributors[k].address, vault: record.v2.distributors[k].vault, period: Number(record.v2.distributors[k].period), genesis: Number(record.v2.distributors[k].genesis) }])) } : null };
      } catch {}
    }
  }
  return { ...net, deployment, launchlab: launchlabConfig(net.cluster) };
}

/**
 * Elpida's Raydium LaunchLab platform on this cluster (scripts/launchlab-platform.mjs writes the record), addresses and
 * rates only. Solana launches go through it when it is present (Malik, 15 December 2026).
 */
const launchFeeOf = f => (f && Number.isFinite(Number(f.usd)) && Number(f.usd) > 0 && Number(f.usd) <= 1000 && base58.test(f.treasury ?? '') && /^\d{1,12}$/.test(String(f.minLamports)) && Number.isFinite(Date.parse(f.since))
  ? { usd: Number(f.usd), treasury: f.treasury, minLamports: String(f.minLamports), since: new Date(f.since).toISOString() } : null);
const stockQuotesOf = list => { const out = reviewedStockQuotes(list); return out.length ? { stockQuotes: out } : {}; };
export function launchlabConfig(cluster) {
  const file = fileURLToPath(new URL(`../../deployments/solana-${cluster}-launchlab.json`, import.meta.url));
  if (!existsSync(file)) return null;
  try {
    const r = JSON.parse(readFileSync(file, 'utf8'));
    const keys = [r.launchlabProgram, r.platformId, r.cpConfigId, r.claimFeeWallet, r.globalConfigs?.SOL];
    if (r.cluster !== cluster || !keys.every(k => base58.test(k ?? ''))) return null;
    const rate = v => (/^\d{1,7}$/.test(String(v)) ? String(v) : '0');
    return { programId: r.launchlabProgram, platformId: r.platformId, cpConfigId: r.cpConfigId, claimFeeWallet: r.claimFeeWallet,
      // USDC pairs (16 December 2026): Raydium's USDC config and mint pass through when the record lists them; the
      // browser, the index and the keeper read the record from here, so without them USDC stays off everywhere.
      globalConfigs: { SOL: r.globalConfigs.SOL, ...(base58.test(r.globalConfigs?.USDC ?? '') ? { USDC: r.globalConfigs.USDC } : {}) },
      ...(base58.test(r.quoteMints?.USDC ?? '') ? { quoteMints: { USDC: r.quoteMints.USDC } } : {}),
      // Tokenized stock pairs: only Ondo's reviewed Solana mints, each with the config Raydium made for it.
      ...stockQuotesOf(r.stockQuotes),
      feeRate: rate(r.feeRate), creatorFeeRate: rate(r.creatorFeeRate), platformScale: rate(r.platformScale),
      feesChangedAt: Number.isFinite(Date.parse(r.feesChangedAt)) ? new Date(r.feesChangedAt).toISOString() : null,
      // Elpida's launch fee (Malik, 15 December 2026): paid to the treasury inside the launch transaction; launches
      // since `since` that paid less than `minLamports` are not listed.
      launchFee: launchFeeOf(r.launchFee) };
  } catch { return null; }
}

/**
 * Mainnet: forwards the browser's Solana JSON-RPC calls to SOLANA_RPC_URL (for example a Helius URL with
 * its API key), so the key stays on the server. Only the read, simulate and send methods the app uses are
 * allowed, one call per request, with a per-address rate limit.
 */
export const RPC_METHODS = new Set(['getAccountInfo', 'getMultipleAccounts', 'getProgramAccounts', 'getBalance', 'getLatestBlockhash', 'getBlockHeight', 'getSlot', 'getBlockTime', 'getSignatureStatuses', 'simulateTransaction', 'sendTransaction', 'getMinimumBalanceForRentExemption', 'getTransaction', 'getEpochInfo', 'getVersion', 'getGenesisHash', 'getFeeForMessage', 'isBlockhashValid', 'getTokenAccountBalance']);
export function createRpcProxy(targets, { perSecond = 15, burst = 60 } = {}) {
  // https only, except a local validator used to rehearse a mainnet deployment. Several endpoints (SOLANA_RPC_URL then
  // SOLANA_RPC_URLS): a request that one refuses (429, 401/403, 5xx) or cannot reach is tried on the next.
  const list = []; for (const t of Array.isArray(targets) ? targets : [targets]) { try { const u = validateSolanaRpc(t); if (!list.includes(u)) list.push(u); } catch {} }
  if (!list.length) { console.warn('Solana needs at least one valid HTTPS SOLANA_RPC_URL (or SOLANA_RPC_URLS) for the RPC proxy.'); return null; }
  let preferred = 0;
  const buckets = new Map();
  return async (req, res, send) => {
    const ip = clientAddress(req), now = Date.now();
    const bucket = buckets.get(ip) ?? { tokens: burst, at: now };
    bucket.tokens = Math.min(burst, bucket.tokens + (now - bucket.at) / 1000 * perSecond); bucket.at = now; buckets.set(ip, bucket);
    if (buckets.size > 10_000) buckets.clear();
    if (bucket.tokens < 1) return send(429, { jsonrpc: '2.0', error: { code: 429, message: 'Too many requests. Slow down.' }, id: null });
    bucket.tokens -= 1;
    const chunks = []; let size = 0;
    for await (const chunk of req) { size += chunk.length; if (size > 65_536) return send(413, { jsonrpc: '2.0', error: { code: 413, message: 'Request too large.' }, id: null }); chunks.push(chunk); }
    let body; try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { return send(400, { jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null }); }
    if (!body || Array.isArray(body) || !RPC_METHODS.has(body.method)) return send(400, { jsonrpc: '2.0', error: { code: -32601, message: 'Method not allowed' }, id: body?.id ?? null });
    const payload = JSON.stringify({ jsonrpc: '2.0', id: body.id ?? 1, method: body.method, params: body.params ?? [] });
    for (let i = 0; i < list.length; i++) {
      const at = (preferred + i) % list.length;
      try {
        const upstream = await fetch(list[at], { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, signal: AbortSignal.timeout(20_000) });
        if ([401, 403, 429].includes(upstream.status) || upstream.status >= 500) { if (i < list.length - 1) { await upstream.body?.cancel(); continue; } }
        if (at !== preferred && upstream.ok) preferred = at; // stay on the endpoint that answered
        res.writeHead(upstream.status, { 'Content-Type': 'application/json' }); return res.end(await upstream.text());
      } catch { /* unreachable or timed out: try the next endpoint */ }
    }
    return send(502, { jsonrpc: '2.0', error: { code: 502, message: 'Solana RPC unavailable' }, id: body.id ?? null });
  };
}

export async function startServer({ port = Number(process.env.PORT ?? 3000), seed = true, publicUrl = publicOrigin(), host = process.env.HOST ?? '127.0.0.1', circleFunding = null, stockCatalog: injectedStockCatalog, coinbaseStocks: injectedCoinbaseStocks, ondoStatus: injectedOndoStatus, dexscreener: injectedDexscreener = null, swap: injectedSwap = null, robinhoodFetch: injectedRobinhoodFetch = null } = {}) {
  const testnetStaging = process.env.ELPIDA_STAGING === '1' && process.env.ELPIDA_MODE === 'testnet';
  const mainnetStaging = process.env.ELPIDA_STAGING === '1' && process.env.ELPIDA_MODE === 'mainnet';
  const dataPrefix=port===3000||process.env.RAILWAY_ENVIRONMENT_NAME||mainnetStaging?'':`preview-${port}-`;
  const stagingProxyHost = testnetStaging || mainnetStaging ? process.env.ELPIDA_STAGING_PROXY_HOST : undefined;
  const dataDir=resolve(process.env.ELPIDA_DATA_DIR??process.env.RAILWAY_VOLUME_MOUNT_PATH??fileURLToPath(new URL('../../local-data/',import.meta.url)));
  const dataFile=name=>resolve(dataDir,dataPrefix+name);
  const circle = circleFunding ?? createCircleFunding({ path: port === 0 ? null : dataFile('circle-test-wallets.json') });
  const graphic=graphicCache(),payoutCard=graphicCache(payoutGraphic);
  const thumbnails=new Thumbnails({dir:port===0?null:dataFile('thumbnails')});
  const metadataStore=new MetadataStore({path:port===0?null:dataFile('ipfs-content'),publicOrigin:publicUrl,chainBound:Boolean(publicUrl),...(process.env.ELPIDA_METADATA_MAX_BYTES?{maxBytes:Number(process.env.ELPIDA_METADATA_MAX_BYTES)}:{}),...(process.env.ELPIDA_METADATA_MAX_PENDING_BYTES?{maxPendingBytes:Number(process.env.ELPIDA_METADATA_MAX_PENDING_BYTES)}:{})});
  const walletTokenLists=new WalletTokenLists({path:port===0?null:dataFile('wallet-tokenlists.json')});
  const bootStarted=Date.now(),buildId=String(process.env.RAILWAY_GIT_COMMIT_SHA??process.env.ELPIDA_BUILD??'dev').slice(0,12);
  const bootPhase=phase=>console.log(JSON.stringify({event:'boot_phase',phase,build:buildId,ms:Date.now()-bootStarted}));
  const bootFailure=error=>console.log(JSON.stringify({event:'subsystem_unavailable',code:String(error?.code??error?.name??'INIT').slice(0,40),message:String(error?.message??error).slice(0,160)}));
  const soft=(name,make,disabled)=>{try{return make();}catch(error){bootFailure(error);console.log(JSON.stringify({event:'subsystem_unavailable',subsystem:name,degraded:true}));return disabled();}};
  // The simulation is rebuilt from its action journal on the data volume, so its index can stay in memory.
  const runtime = await createRuntime({ seed, metadataStore, metadataPath:port===0?null:dataFile('token-metadata.json'), dex:port!==0, indexerPath:":memory:", journalPath:port===0?null:dataFile('simulation-journal-v2.jsonl'), log:console.log });
  bootPhase('runtime_ready');
  const tradeFeed=new TradeFeed({log:line=>console.log(line)});
  const publicIndex=new PublicIndexer({staging:testnetStaging||mainnetStaging,networks:port===0?[]:evmNetworks,contracts:runtime.config.contracts,dataDir,metadataStore,onTrades:(network,trades)=>tradeFeed.publish(network,feedTrades(network,trades,publicIndex.listings(network)))}).start();
  bootPhase('indexers_ready');
  // Testnet-only price relay for test chains without a Chainlink feed (Robinhood testnet). Idle without its key.
  const feedRelay=soft('feedRelay',()=>new FeedRelay({networks:port===0?[]:evmNetworks,env:port===0?{}:process.env}).start(),()=>new FeedRelay({networks:[],env:{}}).start());
  // The failover lock (21 Dec 2026): one active server at a time, decided in Cloudflare. Required on the mainnet site.
  // Before taking over: load the latest data copy (failover-replica.mjs) and check the Solana claim wallet on chain.
  // The EVM keeper checks its rounds against the chain itself (state_behind_chain) before posting.
  const activeLease = configuredLease({ env: port === 0 ? {} : process.env, log: e => console.log(JSON.stringify(e)),
    prepare: async ({ lastHolder } = {}) => { await failoverPrepare?.({ lastHolder }); if (launchlabKeeper) await launchlabKeeper.reconcile(); } });
  const failoverReplica = port === 0 ? null : configuredReplica({ env: process.env, dataDir, host: activeLease.host, canRun: () => activeLease.isActive(), log: e => console.log(JSON.stringify(e)) });
  const weeklyCopy = port === 0 ? null : configuredWeeklyCopy({ env: process.env, dataDir, lease: activeLease, log: e => console.log(JSON.stringify(e)) });
  let failoverPrepare = failoverReplica ? options => failoverReplica.prepare(options) : null;
  KeeperLease.external = () => activeLease.isActive();
  const canSign = () => activeLease.isActive();
  const elysiumRelay = createElysiumRelay({ env: process.env.ELPIDA_STAGING === '1' && !activeLease.secret ? {} : process.env, canSign,
    enabled: port !== 0 && Boolean(publicUrl) && process.env.ELPIDA_MODE === 'mainnet',
    durable: durableStorage(), ledgerPath: dataFile('elysium-price-relay.sqlite') });
  elysiumRelay.start();
  const graduationKeeper=soft('graduationKeeper',()=>configuredGraduationKeeper({env:port===0?{}:process.env,publicIndex,path:port===0?null:dataFile('graduation-keeper.sqlite')}),()=>configuredGraduationKeeper({env:{},publicIndex,path:null}));
  // Solana public indexer: the deployed program's pools and trades, read-only, stored on the data volume.
  // Solana RPCs: SOLANA_RPC_URL, then every endpoint in SOLANA_RPC_URLS (the rotator), then the network's public ones.
  const solanaNet=solanaConfig(),solanaKeys=solanaRpcList(process.env),solanaRpc=solanaKeys.urls[0]??(/^https?:\/\//.test(solanaNet.rpcUrl)?solanaNet.rpcUrl:null);
  // Chains named in link previews and search text (23 Dec 2026: Solana, the busiest chain, was left out of them).
  const siteNames=()=>[...evmNetworks.map(n=>n.name),...(solanaNet.cluster==='mainnet'&&!solanaNet.disabled?[solanaNet.name]:[])];
  if(solanaKeys.invalid)console.log(JSON.stringify({event:'solana_rpc_config',invalid:solanaKeys.invalid,message:'Some SOLANA_RPC_URL(S) entries are not single HTTPS URLs and were skipped.'}));
  // The Solana V2 keeper, rewards reader and admin balance use the indexer's RPC and follow it when it fails over to a backup.
  const solanaFollowers=new Set(),solanaConnection=()=>solanaIndex?.connection??(solanaRpc?new solanaWeb3.Connection(solanaRpc,'confirmed'):null);
  // D9: pre-ground Solana mint addresses ending in "hope" (encrypted at rest; random mint fallback).
  const vanity=soft('vanity',()=>new VanityMintPool({path:port===0?null:dataFile('solana-vanity-mints.json'),key:vanityKey(process.env.ELPIDA_VANITY_KEY),programId:solanaNet.deployment?.programId,suffix:process.env.ELPIDA_VANITY_SUFFIX||'hope',target:Number(process.env.ELPIDA_VANITY_TARGET??3),workers:Number(process.env.ELPIDA_VANITY_WORKERS??1)}),()=>new VanityMintPool({path:null,key:null,programId:solanaNet.deployment?.programId,suffix:'hope',target:0,workers:0}));
  if(process.env.ELPIDA_VANITY_KEY&&!vanity.enabled)console.log(JSON.stringify({event:'vanity_mints_disabled',reason:'ELPIDA_VANITY_KEY must be 32 bytes (64 hex characters or base64), with a Solana deployment configured.'}));
  let solanaIndex=null,solanaTimer=null,solanaTick=null;
  if(port!==0&&(solanaNet.deployment||solanaNet.launchlab)&&solanaRpc&&process.env.ELPIDA_SOLANA_INDEXER!=='off'){
    try{
      // The configured RPC first, then the cluster's public RPC: three failed full passes in a row move the index to
      // the next one (3 Nov 2026: a failing devnet RPC stalled the Solana index for eight days).
      const solanaRpcs=[...new Set([...solanaKeys.urls,solanaRpc,...(/^https:\/\//.test(solanaNet.rpcUrl??'')?[solanaNet.rpcUrl]:[]),...(solanaNet.rpcFallbacks??[])])].map(u=>{try{return validateSolanaRpc(u);}catch{return null;}}).filter(Boolean);
      // Rotation (packages/solana/rpc-config.mjs): next RPC after 3 failed passes, or at once on a rate limit or rejected
      // key; back to the preferred one after 30 minutes away. The V2 keeper and rewards reader follow every switch.
      const solanaRotation=rpcRotation(solanaRpcs.length);
      const useSolanaRpc=(at,reason)=>{if(at==null)return;const next=new solanaWeb3.Connection(solanaRpcs[at],'confirmed');solanaIndex.useConnection(next,rpcHost(solanaRpcs[at]));for(const f of solanaFollowers)f.connection=next;console.log(JSON.stringify({event:'public_indexer_rpc_switched',network:solanaNet.key,rpc:solanaIndex.rpcHost,position:at+1,of:solanaRpcs.length,reason}));};
      solanaIndex=new SolanaIndexer({web3:solanaWeb3,connection:new solanaWeb3.Connection(solanaRpcs[0],'confirmed'),deployment:solanaNet.deployment,launchlab:solanaNet.launchlab,network:solanaNet,metadataStore,path:dataFile(`public-solana-${solanaNet.cluster}-${solanaNet.deployment?.programId??`launchlab-${solanaNet.launchlab.platformId}`}.sqlite`)});
      solanaIndex.rpcHost=rpcHost(solanaRpcs[0]);
      const fullTick=()=>solanaIndex.sync().then(()=>{if(!solanaTick)return;useSolanaRpc(solanaRotation.succeeded(),'retry_preferred');console.log(JSON.stringify({event:'public_indexer_synced',...solanaIndex.status()}));}).catch(()=>{
        if(!solanaTick)return;
        console.log(JSON.stringify({event:'public_indexer_error',network:solanaNet.key,code:solanaIndex.lastError,phase:solanaIndex.lastErrorPhase,rpc:solanaIndex.rpcHost,message:'Indexing unavailable; retrying.'}));
        useSolanaRpc(solanaRotation.failed(solanaIndex.lastError),solanaIndex.lastError??'failing');
      });
      // Fast pass every few seconds (new transactions, then pools only if something traded), full pass every 30 s.
      // New trades go to the live feed; the first pass after a restart only records where history ends.
      let fedRow=null,lastFull=0;
      // A pending refresh can finish after shutdown has closed the SQLite connection.
      const feed=()=>{if(!solanaTick)return;if(fedRow===null){fedRow=solanaIndex.lastTradeRow();return;}const {trades,last}=solanaIndex.tradesAfter(fedRow);fedRow=last;if(trades.length)tradeFeed.publish(solanaNet.key,feedTrades(solanaNet.key,trades,solanaIndex.listings()));};
      solanaTick=()=>{const full=Date.now()-lastFull>=30000;if(full)lastFull=Date.now();return (full?fullTick():solanaIndex.syncRecent().catch(()=>console.log(JSON.stringify({event:'public_indexer_error',network:solanaNet.key,code:solanaIndex.lastError,phase:solanaIndex.lastErrorPhase,message:'Indexing unavailable; retrying.'})))).then(feed,feed);};
      solanaTick();solanaTimer=setInterval(solanaTick,SOLANA_TICK_MS);solanaTimer.unref();
    }catch(error){console.log(JSON.stringify({event:'public_indexer_error',network:solanaNet.key,code:String(error.name??'INIT').slice(0,40),message:error.message.slice(0,120)}));}
  }
  // Automatic post-graduation buyback for partner tokens (docs/AUTOMATIC_BUYBACK.md). Off until a keeper key is set.
  let buybackKeeper={status:()=>({enabled:false,state:port===0?'not_configured':'starting'}),close:async()=>{}};
  if(port!==0)configuredBuybackKeeper({env:process.env,publicIndex,solanaIndex,path:dataFile('buyback-keeper.sqlite'),log:e=>console.log(JSON.stringify(e))})
    .then(k=>{buybackKeeper=k;if(k.status().enabled)console.log(JSON.stringify({event:'buyback_keeper_started',chains:k.status().chains.map(c=>c.chain)}));})
    .catch(error=>{console.log(JSON.stringify({event:'subsystem_unavailable',subsystem:'buybackKeeper',degraded:true,message:String(error.message).slice(0,120)}));buybackKeeper={status:()=>({enabled:false,state:'unavailable'}),close:async()=>{}};});
  // Revenue flywheel (docs/REVENUE_FLYWHEEL.md): buys and burns the top ten tokens by market cap from a wallet the
  // treasury tops up. Off until ELPIDA_FLYWHEEL_EVM_KEY is set; testnets only.
  // Ondo stock catalog and issuer icons for the launch picker (display only; apps/api/stock-catalog.mjs). Tests inject
  // their own; a test server (port 0) never fetches.
  const stockCatalog=injectedStockCatalog??createStockCatalog({dataDir:port===0?null:resolve(dataDir,dataPrefix+'stock-catalog'),autoRefresh:port!==0,log:e=>console.log(JSON.stringify(e))}).start();
  // Coinbase Tokenized Stocks (Base): names and icons (apps/api/coinbase-stocks.mjs). Tests inject a fake.
  const coinbaseStocks=injectedCoinbaseStocks??createCoinbaseStocks({autoRefresh:port!==0,log:e=>console.log(JSON.stringify(e))}).start();
  // Ondo GM pauses and sValue changes for token pages (display only; apps/api/ondo-status.mjs). Off until ONDO_API_KEY is set.
  // DexScreener pair lookups for mainnet token page charts (apps/api/dexscreener.mjs).
  const dexscreener=injectedDexscreener??createDexscreener();
  // Swap page (apps/api/swap.mjs): native coin, USDC and the network's verified stocks, routed by KyberSwap.
  const stockListFor=key=>{try{return JSON.parse(readFileSync(fileURLToPath(new URL(`../../config/stocks/${key}.json`,import.meta.url)),'utf8'));}catch{return null;}};
  // Real stocks as pair assets on mainnet (21 Nov): marked 'xstock' in listings, with dollars from their approved feed.
  const stockPrices=new StockPrices({networks:port===0?[]:evmNetworks.filter(n=>n.mainnet).map(n=>n.key),listFor:stockListFor,providerFor:key=>publicIndex.providerFor(key),log:line=>console.log(line)});
  if(port!==0)stockPrices.start();
  // Ondo stocks on Solana (16 Dec 2026): Pyth × Ondo's multiplier, or the EVM feed; set up once the Solana index is.
  let solanaStockPrices=new SolanaStockPrices();
  publicIndex.decorate=(key,t)=>t?.launchlab?solanaStockPrices.decorate(t):stockPrices.decorate(key,t);
  const swapListFor=key=>{try{return JSON.parse(readFileSync(fileURLToPath(new URL(`../../config/swap/${key}.json`,import.meta.url)),'utf8'));}catch{return null;}};
  const robinhoodIcons=createRobinhoodStockIcons({fetchImpl:injectedRobinhoodFetch??fetch,log:e=>console.log(JSON.stringify(e)),listed:a=>(stockListFor('robinhood-mainnet')?.stocks??[]).some(x=>String(x.address).toLowerCase()===a)});
  const swapTokensFor=key=>{const n=evmNetworks.find(x=>x.key===key&&x.mainnet);return n?swapTokens(n,stockListFor(key),swapListFor(key)):[];};
  const swapFee=key=>{const n=evmNetworks.find(x=>x.key===key&&x.mainnet);return n?swapFeeFor(n,process.env):null;};
  const swapLaunchPairs=key=>{const n=evmNetworks.find(x=>x.key===key&&x.mainnet);if(!n)return [];return [n.payoutStable?.address??n.usd?.usdc,...(stockListFor(key)?.stocks??[]).map(x=>x.address)].filter(a=>/^0x[0-9a-fA-F]{40}$/.test(String(a??'')));};
  const swap=injectedSwap??createSwap({tokensFor:swapTokensFor,feeFor:swapFee,launchPairsFor:swapLaunchPairs});
  // Solana swap (18 December 2026): Jupiter, with the server's key; mainnet only. A stock's mint is read before each order.
  const solanaSwap=createSolanaSwap({stocks:()=>solanaNet?.cluster==='mainnet'?(solanaNet.launchlab?.stockQuotes??[]):[],apiKey:solanaNet?.cluster==='mainnet'&&/^[A-Za-z0-9_-]{8,200}$/.test(process.env.JUPITER_API_KEY??'')?process.env.JUPITER_API_KEY:null,readMint:async mint=>{const c=solanaConnection();return c?await c.getAccountInfo(new solanaWeb3.PublicKey(mint)):null;},readMints:async mints=>{const c=solanaConnection();if(!c)return null;const out=[];for(let i=0;i<mints.length;i+=100)out.push(...await c.getMultipleAccountsInfo(mints.slice(i,i+100).map(m=>new solanaWeb3.PublicKey(m))));return out;}});
  const xstockIcons=createXStockIcons({iconUrl:async symbol=>(await solanaSwap.tokens().catch(()=>[])).find(t=>t.provider==='xStocks'&&t.symbol===symbol)?.icon??null,log:e=>console.log(JSON.stringify(e))});
  const ondoStatus=injectedOndoStatus??createOndoStatus({apiKey:port===0?'':process.env.ONDO_API_KEY,log:e=>console.log(JSON.stringify(e))}).start();
  // ELPIDA V2.0 rewards (vault sizes, rounds, countdowns, flywheel burns): only networks with a pinned V2 deployment.
  const v2Rewards=new V2RewardsService({networks:port===0?[]:evmNetworks,env:process.env,oracles:usdOracles(process.env,evmNetworks),dataDir:port===0?null:resolve(dataDir,dataPrefix+'v2-rewards')}).start();
  // Tokens the flywheels bought and burned on a network (V2 vault burns on chain, plus the Model 10 keeper's burns),
  // keyed by lowercase token address, in base units. Explore cards and token pages show it as a share of supply.
  const flywheelBurns=key=>{const total=new Map();for(const m of [v2Rewards.burnedByToken(key),flywheelKeeper.burnedByToken?.(key)])for(const [token,amount] of m??[])total.set(token,(total.get(token)??0n)+amount);return total;};
  // Solana tokens have 6 decimals; the V2 flywheel's burns per mint come from its order accounts.
  const solanaBurn=(burns,mint)=>{const n=burns.get(mint);return n>0n?{flywheelBurned:formatUnits(n,6)}:{};};
  const burnFields=(burns,address)=>{const n=burns.get(String(address).toLowerCase());return n>0n?{flywheelBurned:formatUnits(n,18)}:{};};
  // ELPIDA V2.0 keeper: daily fee payouts, monthly airdrop and weekly holder rounds, daily flywheel. Off until
  // ELPIDA_V2_KEEPER_KEY is set and a V2 deployment is pinned; test networks only.
  // ELPIDA V2 rewards on Solana for Analytics (step 4c): read from the program's accounts once a minute, when V2 is set up.
  let solanaRewards=null;
  if(port!==0&&solanaRpc&&solanaNet.deployment?.v2?.config)try{solanaRewards=new SolanaV2Rewards({connection:solanaConnection(),net:solanaNet,path:dataFile('v2-rewards-solana.sqlite'),manifest:(k,r)=>solanaV2Keeper.manifest?.(k,r)??null,log:e=>console.log(JSON.stringify(e))}).start();solanaFollowers.add(solanaRewards);}catch(error){console.error(JSON.stringify({event:'solana_v2_rewards_unavailable',message:String(error.message).slice(0,200)}));}
  // ELPIDA V2 keeper on Solana (step 4b): fee payouts, harvests, SOL sweeps, flywheel. Off until ELPIDA_V2_KEEPER_SOLANA_KEY is
  // set and the deployment recorded `v2`.
  // Raydium LaunchLab keeper (15 December 2026): claims Elpida's platform fees and splits them 50% monthly trader airdrop, 30% to each token's creator, 20% treasury.
  // Payouts the keepers send reach the chat bots, which tell each user paid (Malik, 28 Dec 2026). The bots start later.
  let payoutListener=null;const payoutFeed=e=>payoutListener?.(e);
  let launchlabKeeper=null,launchlabTimer=null;
  if(port!==0&&solanaIndex?.launchlab)try{launchlabKeeper=configuredLaunchLabKeeper({env:process.env,canSign,web3:solanaWeb3,swap:solanaSwap,connection:solanaIndex.connection,solanaNet,index:solanaIndex,metadataDocument:uri=>metadataStore.document(uri),path:dataFile(`launchlab-keeper-${solanaNet.cluster}.sqlite`),log:e=>console.log(JSON.stringify(e)),
    priceUsd:()=>{const p=priceSnapshot()[solanaNet.key];return p?.status==='fresh'&&p.usd>0?p.usd:null;},
    stockUsd:mint=>{const p=solanaStockPrices.snapshot()[mint];return p?.status==='fresh'&&p.usd>0?p.usd:null;}});
    if(launchlabKeeper){launchlabKeeper.onPaid=payoutFeed;solanaFollowers.add(launchlabKeeper);launchlabTimer=setInterval(()=>launchlabKeeper.tick(),3_600_000);launchlabTimer.unref?.();setTimeout(()=>launchlabKeeper.tick(),60_000).unref?.();console.log(JSON.stringify({event:'launchlab_keeper_started',network:solanaNet.key,claimWallet:launchlabKeeper.payer.publicKey.toBase58()}));}
  }catch(error){console.log(JSON.stringify({event:'launchlab_keeper_disabled',network:solanaNet.key,reason:String(error.message).slice(0,160)}));}
  // Stock prices for the stocks in the record (mainnet only), from Jupiter's Price API (solana-stock-prices.mjs).
  if(port!==0&&solanaIndex?.launchlab&&solanaNet.cluster==='mainnet'){const stockEntries=solanaNet.launchlab.stockQuotes??[];if(stockEntries.length)solanaStockPrices=new SolanaStockPrices({entries:()=>stockEntries,jupiterKey:/^[A-Za-z0-9_-]{8,200}$/.test(process.env.JUPITER_API_KEY??'')?process.env.JUPITER_API_KEY:null,connection:solanaIndex.connection,web3:solanaWeb3,evm:symbol=>stockPrices.bySymbol(symbol),log:e=>console.log(JSON.stringify(e))}).start();}
  // Creator fee claims per token: the token page reads a token's fees and its creator signs to claim them (launchlab-claims.mjs).
  const launchlabClaims=new LaunchLabClaims({network:solanaNet.key,keeper:()=>launchlabKeeper,token:mint=>{try{return solanaIndex?.token(mint)??null;}catch{return null;}}});
  let solanaV2Keeper={enabled:false,status:()=>({enabled:false,state:'not_configured'}),close:async()=>{}};
  if(port!==0&&solanaRpc)try{solanaV2Keeper=configuredSolanaV2Keeper({env:process.env,net:solanaNet,connection:solanaConnection(),path:dataFile('v2-keeper-solana.sqlite'),log:e=>console.log(JSON.stringify(e)),index:()=>solanaIndex,solUsd:()=>{const p=priceSnapshot()[solanaNet.key];return p?.status==='fresh'&&p.usd>0?p.usd:null;},publicUrl:publicUrl||undefined}).start();solanaV2Keeper.onPaid=payoutFeed;solanaFollowers.add(solanaV2Keeper);}catch(error){console.error(JSON.stringify({event:'solana_v2_keeper_unavailable',message:String(error.message).slice(0,200)}));}
  // Admin Operations: what the V2 keepers are doing (state, address, the Solana keeper's SOL for fees, recent jobs).
  const keeperStatus=async()=>{
    const sol=solanaV2Keeper.status(),address=solanaV2Keeper.address??sol.keeper??null;let balance=null;
    const conn=solanaConnection();if(address&&conn)try{balance=await Promise.race([conn.getBalance(new solanaWeb3.PublicKey(address)),new Promise((_,reject)=>setTimeout(()=>reject(new Error('timeout')),5000))])/1e9;}catch{balance=null;}
    let evm;try{evm=v2Keeper.status();}catch(error){evm={enabled:false,state:'error',error:String(error.message).slice(0,160)};}
    return {evm,solana:{network:solanaNet.key,name:solanaNet.name,state:solanaV2Keeper.enabled?'running':sol.state,address,balance,runs:solanaV2Keeper.enabled?sol.runs:[],jobs:solanaV2Keeper.enabled?sol.jobs??[]:[],airdropNext:sol.airdropNext??null,holderNext:sol.holderNext??null}};
  };
  // V2 X and website allocations: ownership checks, then the network's V2 keeper (the verifier) binds the payout wallet.
  const v2Identities=new V2Identities({signerFor:key=>{const w=v2Keeper.workers?.find(x=>x.chain===key);return w?{signer:w.signer,chainId:w.net.chainId}:null;},solanaKeeper:()=>solanaV2Keeper,launchlabKeeper:()=>launchlabKeeper});
  let v2Keeper={enabled:false,status:()=>({enabled:false,state:'not_configured'}),manifest:()=>null,close:async()=>{}};
  queueMicrotask(()=>{if(port===0)return;try{v2Keeper=configuredV2Keeper({env:process.env,networks:evmNetworks,indexFor:(key,factory)=>publicIndex.v2Index(key,factory),prices:()=>priceSnapshot(),stockUsd:(key,asset)=>{const r=stockPrices.reference(key,asset);return r?.status==='fresh'?r.usd:null;},path:dataFile('v2-keeper.sqlite'),publicUrl:process.env.ELPIDA_PUBLIC_URL||'https://elpida.fun',log:e=>console.log(JSON.stringify(e))});if(v2Keeper.enabled){v2Keeper.onPaid=payoutFeed;v2Keeper.start();console.log(JSON.stringify({event:'v2_keeper_started',keeper:v2Keeper.address}));}}catch(error){console.log(JSON.stringify({event:'subsystem_unavailable',subsystem:'v2Keeper',degraded:true,message:String(error.message).slice(0,120)}));}});
  const flywheelKeeper=port===0?{summary:()=>({enabled:false,state:'not_configured'}),close:async()=>{}}:soft('flywheelKeeper',()=>configuredFlywheelKeeper({env:process.env,publicIndex,dexes:testnetDexes,path:dataFile('flywheel-keeper.sqlite'),log:e=>console.log(JSON.stringify(e))}),()=>({summary:()=>({enabled:false,state:'unavailable'}),close:async()=>{}}));
  console.log(JSON.stringify({event:'storage_ready',durable:durableStorage(),dataDir,publicNetworks:[...publicIndex.entries.keys()],simulation:runtime.config.simulation?.durable?`journal replay: ${runtime.config.simulation.replayed} actions restored, ${runtime.config.simulation.skipped} skipped`:'resets on process restart'}));
  const priceKeeper=soft('priceKeeper',()=>new PriceKeeper({networks:evmNetworks}),()=>({refresh:async()=>{},snapshot:()=>({})}));
  const updatePrices=async()=>{await priceKeeper.refresh();const prices=priceKeeper.snapshot();const p=[prices.local,prices['base-sepolia'],prices['ethereum-sepolia']].find(p=>p.status==='fresh');if(p)await runtime.updatePrice(p.usd);};
  const priceTimer=port===0?null:setInterval(()=>updatePrices().catch(()=>{}),60000);priceTimer?.unref();
  if(port!==0)updatePrices().catch(()=>{});
  const priceSnapshot=()=>({...priceKeeper.snapshot(),local:runtime.config.local.price});
  // Hourly USD prices for analytics (fees valued at the hour they happened). Recorded a minute after start, then hourly.
  const priceHistory=port===0?new PriceHistory():new PriceHistory({path:dataFile('price-history.sqlite')});
  const recordPrices=()=>{try{const tokens=[...evmNetworks.flatMap(net=>publicIndex.listings(net.key).map(t=>({...t,network:net.key}))),...(solanaIndex?solanaIndex.listings().map(t=>({...t,network:solanaIndex.network.key})):[])];priceHistory.record(priceEntries(priceKeeper.snapshot(),tokens,usdReferenceFor));}catch(error){console.error(JSON.stringify({event:'price_history_error',error:String(error.message).slice(0,200)}));}};
  const priceHistoryStart=port===0?null:setTimeout(recordPrices,60_000),priceHistoryTimer=port===0?null:setInterval(recordPrices,3_600_000);priceHistoryStart?.unref?.();priceHistoryTimer?.unref?.();
  const cookieSecurity = publicUrl ? '; Secure' : '';
  const creatorFeeTotals=new CreatorFeeTotals();
  const csrf = randomBytes(24).toString('hex');
  // Operator panel (read-only): wallet sign-in against the factory treasuries plus ELPIDA_ADMIN_ADDRESSES.
  const adminAuth=new AdminAuth({host:(()=>{try{return publicUrl?new URL(publicUrl).host:'localhost';}catch{return 'elpida';}})()});
  const adminAddresses=parseAdminAddresses(process.env.ELPIDA_ADMIN_ADDRESSES);
  const prelaunch=prelaunchPolicy(process.env);
  const safeWiring = createAdminSafeWiring({ provider: elysiumWiringProvider(process.env), adminAddresses });
  const safeWiringRequest = async (req, send, operation) => {
    const session = adminAuth.session(req.headers.cookie);
    if (!session) return send(401, { error: 'Sign in to view Elysium Safe wiring.' });
    try { return send(200, await operation(session.address)); }
    catch (error) { return send(error.status ?? 500, { error: error.status ? error.message : 'Elysium Safe wiring is unavailable.' }); }
  };
  const safeTreasury = createAdminSafeTreasury({ provider: elysiumWiringProvider(process.env), adminAddresses });
  const safeTreasuryRequest = async (req, send, operation) => {
    const session = adminAuth.session(req.headers.cookie);
    if (!session) return send(401, { error: 'Sign in to use the Elysium treasury Safe.' });
    try { return send(200, await operation(session.address)); }
    catch (error) { return send(error.status ?? 500, { error: error.status ? error.message : 'The Elysium treasury Safe is unavailable.' }); }
  };
  const treasuryNetworks=()=>evmNetworks.filter(n=>publicIndex.entries.get(n.key)).map(n=>({key:n.key,name:n.name,explorer:n.explorer,nativeSymbol:n.nativeCurrency?.symbol,factory:n.shared?.factory??n.v2?.shared?.factory,provider:publicIndex.entries.get(n.key).provider}));
  const treasuries=cachedLoader(()=>readTreasuries(treasuryNetworks()),60000);
  const siteHost=(()=>{try{return publicUrl?new URL(publicUrl).host:'localhost';}catch{return 'elpida';}})();
  // Opt-in visitor analytics for the Visitors tab (docs/SITE_ANALYTICS.md). No IP or user agent is stored.
  const siteAnalytics=new SiteAnalytics({path:port===0?':memory:':dataFile('site-analytics.sqlite')}),telemetryLimit=telemetryLimiter();
  const consentConfig={restricted:restrictedJurisdictions(process.env.ELPIDA_RESTRICTED_JURISDICTIONS)};
  const analyticsSources=()=>{
    const sources=evmNetworks.map(net=>({key:net.key,name:net.name,status:publicIndex.status(net.key),tokens:publicIndex.listings(net.key),trades:publicIndex.tradeRows(net.key)}));
    if(solanaIndex)sources.push({key:solanaIndex.network.key,name:solanaIndex.network.name,status:{enabled:true,...solanaIndex.status(),scope:'Elpida curves and Raydium / PumpSwap swaps on migrated Elpida pools'},tokens:solanaIndex.listings(),trades:solanaIndex.db.prepare('SELECT data FROM trades ORDER BY timestamp').iterate()});
    if(!solanaIndex)sources.push({key:solanaNet.key,name:solanaNet.name,status:{enabled:false,reason:'No public Solana deployment configured.'},tokens:[],trades:[]});
    for(const source of sources){const rows=source.trades;source.trades=(function*(){for(const row of rows)yield JSON.parse(row.data);})();}
    return sources;
  };
  // Fee and revenue sources (analytics step 2): EVM V2 deployments only carry the five-way ledgers; Solana is counted as untracked.
  const feeCache=new Map(),creatorVaultCache=new Map();
  const feeSources=()=>{
    const rows=it=>(function*(){for(const row of it)yield JSON.parse(row.data);})();
    const sources=evmNetworks.map(net=>({key:net.key,name:net.name,mainnet:!!net.mainnet,split:feeSplitOf(net.v2?.shared?.model),tokens:publicIndex.listings(net.key),trades:rows(publicIndex.tradeRows(net.key)),launchFees:publicIndex.launchFees(net.key),feePayouts:publicIndex.feePayouts(net.key)}));
    // Solana LaunchLab (21 Dec 2026): curve trades and launch fees from the index; payouts, what the keeper holds and LP
    // fees from the keeper's ledger (empty when the keeper does not run on this server).
    if(solanaIndex){let ledger=null;try{ledger=launchlabKeeper?.feeLedger?.()??null;}catch{}sources.push({key:solanaIndex.network.key,name:solanaIndex.network.name,mainnet:!!solanaIndex.network.mainnet,tokens:solanaIndex.listings().map(t=>({...t,model:t.launchlab?'launchlab':(t.model??'solana-curve')})),trades:solanaIndex.tradeRows(),launchFees:{complete:true,rows:solanaIndex.launchFeeRows()},feePayouts:[],payouts:ledger?.payouts??[],held:ledger?.held??[],lpIncome:ledger?.lpIncome??[]});}
    return sources;
  };
  // Trader airdrop payouts (1 Jan 2027): the payments every chain's indexer and the Solana keeper recorded, kept 30 s. On
  // the mainnet site test networks are left out. Without the Solana keeper on this server its payouts are unknown, not zero.
  let payoutCache={at:0,report:null};
  const airdropPayouts=()=>{
    if(payoutCache.report&&Date.now()-payoutCache.at<30_000)return payoutCache.report;
    const prices=priceSnapshot(),chains=v2Rewards.airdropPayouts(key=>publicIndex.listings(key));
    if(launchlabKeeper)chains.push(launchlabKeeper.airdropPayouts());
    else if(solanaNet.launchlab&&!solanaNet.disabled)chains.push({network:solanaNet.key,name:solanaNet.name,mainnet:!!solanaNet.mainnet,error:true});
    const report=payoutReport({chains:chains.filter(c=>evm.mode!=='mainnet'||c.mainnet),usdAt:(n,a,t)=>priceHistory.usdAt(n,a,t),
      usdNow:(n,a)=>a==='native'&&prices[n]?.status==='fresh'&&prices[n].usd>0?prices[n].usd:null});
    payoutCache={at:Date.now(),report};return report;
  };
  // The home page's first trending logos, ranked as the browser ranks them, named as preloads in the HTML (60 s cache).
  // The home page's first trending cards, ranked as the browser ranks them: worked out in the background every minute and
  // served from memory, so the page itself never waits for it (it read every index on the request path before).
  let homeCards=[];
  function homePage(page){return withFirstScreen(withPreloads(page,homeCards.slice(0,2).map(c=>c.src).filter(Boolean)),homeCards);}
  function refreshHomeCards(){
    try{
      const sources=evmNetworks.map(net=>{const activity=new Map();return {network:net.key,tokens:publicIndex.listings(net.key,(e,t)=>{if(!activity.has(e))activity.set(e,indexedActivity(e.index.db));return activityOf(activity.get(e),t.address);}).filter(t=>!isHiddenToken(net.key,t.address))};});
      if(solanaIndex){const activity=indexedActivity(solanaIndex.db);sources.push({network:solanaIndex.network.key,solana:true,tokens:solanaIndex.listings().map(t=>({...t,...activityOf(activity,t.address)}))});}
      homeCards=trendingCards({sources,prices:priceSnapshot(),limit:5,imageOf:t=>storedMetadataImage(metadataStore,t)});
    }catch(error){console.error(JSON.stringify({event:'home_preload_failed',message:String(error?.message??error).slice(0,200)}));}
  }
  const homeCardsStart=port===0?null:setTimeout(refreshHomeCards,5_000),homeCardsTimer=port===0?null:setInterval(refreshHomeCards,60_000);homeCardsStart?.unref?.();homeCardsTimer?.unref?.();
  function indexedMarket(network,address){
    if(network==='local'){const token=runtime.indexer.listings().find(t=>t.address===address.toLowerCase());if(!token)throw new Error('Token not indexed.');return {token,index:runtime.indexer.indexFor?.(address)??runtime.indexer,sol:false};}
    if(network.startsWith('solana-')){if(!solanaIndex||solanaIndex.network.key!==network||solanaIndex.status().error||!solanaIndex.status().lastSuccess||Date.now()-Date.parse(solanaIndex.status().lastSuccess)>180000)throw new Error('Network not indexed.');const token=solanaIndex.token(address);if(!token)throw new Error('Token not indexed.');return {token,index:solanaIndex,sol:true};}
    const current=publicIndex.entries.get(network),e=publicIndex.entryFor(network,address)??current;if(!e?.validated||e.error||Date.now()-Date.parse(e.lastSuccess)>180000)throw new Error('Indexing is behind. Retry shortly.');const token=e.index.listings().find(t=>t.address===address.toLowerCase());if(!token)throw new Error('Token not indexed.');return {token,index:e.index,sol:false};
  }
  async function heldBalance(i,live=false){const {index,sol}=indexedMarket(i.network,i.token);if(!sol&&live)return formatUnits(await new Contract(i.token,['function balanceOf(address) view returns (uint256)'],index.provider).balanceOf(i.author),18);if(!sol)return index.holders(i.token,Number.MAX_SAFE_INTEGER).find(h=>h.address===i.author)?.balance??'0';
    const accounts=await index.connection.getTokenAccountsByOwner(new solanaWeb3.PublicKey(i.author),{mint:new solanaWeb3.PublicKey(i.token)},'confirmed');return formatUnits(accounts.value.reduce((n,a)=>n+(a.account.data.length>=72?a.account.data.readBigUInt64LE(64):0n),0n),6);
  }
  const theses=new HolderTheses({path:port===0?':memory:':dataFile('public-theses.sqlite'),origin:publicUrl??`http://${host}:${port}`,holding:async i=>Number(await heldBalance(i,true))>0});
  const chat=new HolderChat({path:port===0?':memory:':dataFile('public-holder-chat.sqlite'),origin:()=>publicUrl??`http://${host}:${server.address().port}`,holding:async i=>Number(await heldBalance(i,true))>0});
  let chatWindow=Date.now(),chatReads=0,chatWrites=0;
  const walletPnlCache=new Map();let walletPnlWindow=Date.now(),walletPnlCount=0;
  const chatLimit=write=>{if(Date.now()-chatWindow>=60000){chatWindow=Date.now();chatReads=0;chatWrites=0;}return write?++chatWrites>120:++chatReads>600;};
  // The routes below await a chain sync per request, so without a window one client can force unbounded RPC work.
  let syncWindow=Date.now(),syncReads=0;
  let nudgeWindow=0,nudges=0;const lastNudge=new Map();
  const syncLimit=()=>{if(Date.now()-syncWindow>=60000){syncWindow=Date.now();syncReads=0;}return ++syncReads>240;};
  let terminalWindow=Date.now(),terminalCount=0,thesisCount=0;
  const uploadAdmission=new UploadAdmission({path:port===0?':memory:':dataFile('metadata-admission.sqlite')});
  let diagnosticWindow=Date.now(),diagnosticCount=0;
  let metadataWindow=Date.now(),metadataCount=0;
  const solana = solanaConfig();
  const solanaBalancesCache=new Map();let solanaBalancesWindow=0,solanaBalancesCount=0;
  // Elpida's 1% fee on Solana USDC cash trades on the site (apps/web/solana-cash.mjs), paid as a Relay app fee to the same
  // EVM address the bot uses (Malik, 28 December 2026). Without it the site's cash panel stays hidden.
  const cashFeeConfig = /^0x[0-9a-fA-F]{40}$/.test(String(process.env.ELPIDA_RELAY_FEE_ADDRESS ?? '').trim()) ? { address: String(process.env.ELPIDA_RELAY_FEE_ADDRESS).trim(), bps: 100 } : null;
  // The site's Relay quotes, asked with the bot's Relay key (cash-quotes.mjs); without a key browsers ask Relay themselves.
  const cashQuotes = createCashQuotes({ apiKey: process.env.RELAY_API_KEY?.trim() || null, backupKey: process.env.RELAY_API_KEY_BACKUP?.trim() || null, networks: evmNetworks, fee: cashFeeConfig });
  const profiles=new WalletProfiles({path:port===0?':memory:':dataFile('wallet-profiles.sqlite'),
    networks:[...evmNetworks,...(solana.disabled?[]:[solanaNet])],mainnet:evm.mode==='mainnet'||!!solana.mainnet,restricted:consentConfig.restricted});
  const nativeBalance=nativeBalanceReader({publicIndex,solanaIndex,priceSnapshot});
  const profileLimits=new Map();
  const connectSources = [...evmNetworks.flatMap(net => [net.rpcUrl,...(net.rpcFallbacks??[])]), solana.rpcUrl, solana.wsUrl, ...(evmNetworks.some(net => net.key === 'elysium-mainnet' || (net.mainnet && solana.mainnet && !solana.disabled)) ? ['https://api.relay.link'] : [])].filter(url => /^(https?|wss?):/.test(url ?? '')).join(' ');
  const rpcProxy = solana.mainnet ? createRpcProxy(solanaRpcList(process.env).urls) : null;
  const operationsStartedAt=Date.now();
  const backupRunner=configuredBackup({env:port===0?{}:process.env,dataDir,walletPath:port===0?undefined:dataFile('wallet-profiles.sqlite'),statePath:port===0?null:dataFile('ops-backup-state.json'),workDir:process.env.ELPIDA_BACKUP_WORK_DIR??resolve(tmpdir(),'elpida-backups-'+dataPrefix.replace(/[^a-z0-9-]/gi,'')),log:console.log});
  // The graduation keeper serves Base Sepolia's Model 10 launchpad only; the mainnet site has no such network.
  const operationsInput=()=>({relay:feedRelay.status(),elysiumRelay:elysiumRelay.status(),graduation:evmNetworks.some(n=>n.key==='base-sepolia')?graduationKeeper.status():undefined,startedAt:operationsStartedAt,durable:durableStorage(),storage:metadataStore.status().storage,networks:Object.fromEntries([...publicIndex.entries.keys()].map(key=>[key,publicIndex.status(key)])),prices:priceSnapshot(),backup:backupRunner.status()});
  const monitor=new OperationsMonitor({read:operationsInput});
  const operationsTimer=port===0?null:setInterval(()=>monitor.tick(),60000);operationsTimer?.unref();
  const memoryNow=()=>memoryReport({heapLimit:getHeapStatistics().heap_size_limit,extra:{uptimeMinutes:Math.round(process.uptime()/60),streams:tradeFeed.status().clients,vanityWorkers:vanity.status().grinding}});
  const memoryTimer=port===0?null:setInterval(()=>console.log(JSON.stringify({event:'memory',...memoryNow()})),15*60000);memoryTimer?.unref();
  // Backups come only from the active server: a standby's data is older and would replace newer copies.
  backupRunner.canRun=canSign;
  if(port!==0){activeLease.start();failoverReplica?.start();weeklyCopy?.start();backupRunner.start();monitor.tick();}
  // Chat bots (Telegram and Discord; Malik, 21 December 2026): launch and manage tokens from chat with Elpida-held wallets.
  // Off unless ELPIDA_BOT_WALLET_KEY and a bot's settings are set; they act only while this server holds the failover lock.
  const botProviders=new Map();
  const chatBots=port===0?null:await startBots({env:process.env,dbPath:dataFile(BOT_DB),networks:evmNetworks,siteUrl:publicUrl??'https://elpida.fun',canRun:()=>activeLease.isActive(),log:e=>console.log(JSON.stringify(e)),
    // The chain id is known, so the bots' providers skip ethers' network detection: one RPC call less per first read,
    // and no endless retry when an RPC is down (21 Dec 2026: home card "6 networks did not answer").
    providerFor:net=>{if(!botProviders.has(net.key))botProviders.set(net.key,new BotRpcProvider(net,process.env,Network.from(net.chainId),{cacheTimeout:-1,batchMaxCount:1,staticNetwork:Network.from(net.chainId)}));return botProviders.get(net.key);},
    solanaConnection,
    // Trending, runners and search (apps/bots/core/market.mjs): every indexed Elpida token with its 5m to 24h activity.
    market:()=>{const rows=[],row=(chain,chainName,t,index,sol,quote)=>{try{rows.push({chain,chainName,address:t.address,symbol:t.symbol,name:t.name,quoteSymbol:t.quoteSymbol??quote,spotPrice:t.spotPrice??null,supply:t.supply??null,graduated:!!t.graduated,image:typeof t.metadata?.image==='string'?t.metadata.image:null,market:marketActivity(index.db,t.address,{solana:sol})});}catch{}};
      for(const net of evmNetworks.filter(n=>n.shared?.factory))for(const t of publicIndex.listings(net.key)){if(t.hidden)continue;let m;try{m=indexedMarket(net.key,t.address);}catch{continue;}row(net.key,net.name,t,m.index,false,net.nativeCurrency.symbol);}
      if(solanaIndex)for(const t of solanaIndex.listings()){let m;try{m=indexedMarket(solanaIndex.network.key,t.address);}catch{break;}row('solana','Solana',t,m.index,true,'SOL');}
      return rows;},
    // Solana launches (Raydium LaunchLab), offered once this network has a LaunchLab record (on mainnet: after the platform is created).
    solanaLauncher:solanaNet?.launchlab&&(process.env.ELPIDA_MODE!=='mainnet'||solanaNet.mainnet)?{net:solanaNet,connection:solanaConnection,tiers:solanaLaunchTiers,execute:executeSolanaLaunch}:null,
    publishMetadata:async(net,body)=>{
      const pinned=metadataStore.status().publicEnabled;
      if(net.mainnet&&!pinned)throw new Error('Launching needs public IPFS pinning, which is not set up on this server yet. Nothing was submitted.');
      if(!pinned&&!durableStorage())throw new Error('Token details cannot be stored on this server right now. Nothing was submitted.');
      return {uri:(await metadataStore.publish(body,pinned,{provisional:true})).uri,storage:pinned?'public-ipfs':'elpida-hosted'};
    }}).catch(error=>{console.log(JSON.stringify({event:'chat_bots_unavailable',code:String(error.code??error.name??'Error').slice(0,40)}));
  return null;});
  // Each payout round a keeper sends is told to the bot users it paid (core/payouts.mjs).
  if(chatBots)payoutListener=e=>chatBots.engine.notifyPayout(e).catch(error=>console.log(JSON.stringify({event:'bot_payout_notify_failed',code:String(error.code??error.name??'Error').slice(0,40)})));
  // The public read API for builders (/api/v1; docs/PUBLIC_API.md): stable, documented, rate limited per client.
  const apiV1=publicApiV1({networks:()=>evmNetworks,index:publicIndex,origin:()=>canonicalOrigin(),ewpr:w=>v2Keeper.ewprStatus?.(w)??null,clientIp:req=>clientAddress(req)});
  const server = createServer(async (req, res) => {
    const actualPort = server.address().port;
    const requestId=randomBytes(8).toString('hex');res.setHeader('X-Request-Id',requestId);
    const send = (code, data) => { if(code>=400)console.error(JSON.stringify({event:'request_failed',requestId,status:code,method:req.method,path:String(req.url).split('?')[0].slice(0,160)}));res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
    res.setHeader('Cache-Control', 'no-store');
    // Public reads change on the indexer's 15 s tick; static vendor files never change for a given URL.
    if (req.method === 'GET' && String(req.url).startsWith('/api/public/')) res.setHeader('Cache-Control', 'public, max-age=5, stale-while-revalidate=10');
    if (/^\/(api\/|health|ready)/.test(String(req.url))) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https:; media-src 'self' blob:; connect-src 'self' https://openrouter.ai/api/v1/ ${connectSources}; frame-src https://www.gmgn.cc; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`);
    // Crawlers and link checkers probe public pages with HEAD. Node drops the body of a HEAD response itself, so a public
    // non-API path is handled exactly like GET; the API keeps its strict method rules.
    // Uptime monitors on free plans can only send HEAD (UptimeRobot, 1 Dec 2026), so the health probes answer it too.
    if (req.method === 'HEAD' && (!/^\/(api\/|health)/.test(String(req.url)) || /^\/(health|ready|api\/operations\/status)$/.test(String(req.url).split('?')[0]) || String(req.url).startsWith('/api/content/'))) req.method = 'GET';
    // Public read-only wallet assets allow cross-origin consumers; mutations retain origin checks.
    const walletRead=req.method==='GET'&&(String(req.url).split('?')[0]==='/api/wallet-tokenlist.json'||/^\/api\/wallet-logo\/[a-z0-9-]+\/0x[0-9a-fA-F]{40}$/.test(req.url)||/^\/api\/content\/(b[a-z2-7]{30,100}|Qm[1-9A-HJ-NP-Za-km-z]{44})$/.test(req.url));
    if (!acceptsRequest({host:req.headers.host,stagingProxyHost,
      standbyTransportHost:mainnetStaging ? process.env.ELPIDA_STANDBY_TRANSPORT_HOST : undefined,
      forwardedHost:req.headers['x-forwarded-host'],
      origin:walletRead?undefined:req.headers.origin,method:req.method,path:req.url,port:actualPort,publicUrl})) return send(403, { error: 'Host or origin not allowed.' });
    if(walletRead)res.setHeader('Access-Control-Allow-Origin','*');
    // Readiness, apart from liveness (audit OPS-01): /health answers as soon as the process serves requests and is what
    // the platform's healthcheck uses; /ready says whether the indexes are fresh and how the keepers stand. Codes only.
    if (/^\/api\/v1(\/|\?|$)/.test(String(req.url))) { try { if (await apiV1(req, res, new URL(req.url, 'http://local'), send)) return; } catch (error) { return send(500, { error: 'Internal error.' }); } }
    if (req.method === 'GET' && req.url === '/ready') {
      const networks = evmNetworks.map(n => { const st = publicIndex.status(n.key), at = st?.lastSuccess ? Date.parse(st.lastSuccess) : NaN; return { network: n.key, enabled: !!st?.enabled, lastSuccess: st?.lastSuccess ?? null, fresh: !st?.enabled || (Number.isFinite(at) && Date.now() - at < 300_000), errorCode: st?.errorCode ?? null }; });
      const keeper = v2Keeper.status?.() ?? {}, ready = networks.every(n => n.fresh);
      return send(ready ? 200 : 503, { ready, networks, keeper: { enabled: !!keeper.enabled, idle: keeper.idle ?? null, distributions: keeper.distributions ?? null }, failover: { ...activeLease.status(), replica: failoverReplica?.status() ?? null } });
    }
    if (req.method === 'GET' && req.url === '/health') return send(200, {status:'ok',mode:runtime.config.siteMode==='mainnet'?'mainnet':'simulation',build:buildId,active:activeLease.isActive()});
    try {
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (req.method === 'GET') {
        if(url.pathname==='/api/creator-fees'){
          if(chatLimit(false))return send(429,{error:'Fee history is busy. Retry shortly.'});
          const network=url.searchParams.get('network')??'local',address=url.searchParams.get('token'),{index,sol}=indexedMarket(network,address);
          // Solana V2: the creator's lifetime 30% from the pool's own ledger (owed plus paid), in the pair asset.
          // Raydium LaunchLab: the token's creator fees from the keeper's per-token ledger (earned, counted or paid), in SOL.
          if(sol&&index.token(address)?.launchlab){if(!launchlabKeeper)return send(200,{status:'unavailable'});const f=launchlabKeeper.creatorFees(address);return send(200,{status:'ready',indexedBlock:'latest',assets:[{symbol:f.asset??'SOL',amount:String(Number(BigInt(f.earned)+BigInt(f.pending))/10**Number(f.decimals??9))}]});}
          if(sol){const t=index.token(address);return send(200,t?.v2&&t.creatorFeesLifetime!=null?{status:'ready',indexedBlock:'latest',assets:[{symbol:t.quoteSymbol,amount:t.creatorFeesLifetime}]}:{status:'unavailable'});}
          // EVM V2: the hook's own ledger, owed plus paid to the creator. creatorFeeTotals only reads older curve events,
          // so Portfolio showed "Unavailable" for every V2 token (Malik, 30 Nov 2026).
          if(evmNetworks.some(n=>n.key===network)){const v=v2CreatorLifetime(publicIndex.detail(network,address),evmNetworks.find(n=>n.key===network));if(v)return send(200,v);}
          return send(200,creatorFeeTotals.read({index,provider:index.provider},address));
        }
        if(url.pathname==='/api/chat'){
          if(chatLimit(false))return send(429,{error:'Chat is busy. Retry shortly.'});
          const network=url.searchParams.get('network'),token=url.searchParams.get('token'),author=url.searchParams.get('author');
          const i=thesisIdentity(network,token,author??token);
          const market=indexedMarket(i.network,i.token);
          if(url.searchParams.get('pins')==='1')return send(200,{pins:chat.pins(i.network,i.token,market.token.creator)});
          const data=chat.list(i.network,i.token,{before:url.searchParams.has('before')?Number(url.searchParams.get('before')):null});
          const canPost=author?Number(await heldBalance(i,true))>0:false;
          return send(200,{...data,canPost});
        }
        const logoMatch=url.pathname.match(/^\/api\/wallet-logo\/([a-z0-9-]+)\/(0x[0-9a-fA-F]{40})$/);
        if(logoMatch){
          const [_,key,address]=logoMatch;
          if(!evmNetworks.some(n=>n.key===key))return send(400,{error:'Unknown EVM network.'});
          const entry=publicIndex.entryFor(key,address),token=publicIndex.detail(key,address);
          if(!entry?.validated||!token||!['creator-signed','published'].includes(token.metadataStatus))return send(404,{error:'No published token image.'});
          const image=publicIndex.rawImage(key,address)??normalizeMetadata(token.metadata).image;
          const data=image.match(/^data:(image\/(?:png|jpeg|webp|gif|avif|bmp));base64,([A-Za-z0-9+/]+=*)$/);
          if(!data)return send(404,{error:'Use the public image URL in the token list.'});
          res.writeHead(200,{'Content-Type':data[1],'Cache-Control':'public, max-age=3600'});return res.end(Buffer.from(data[2],'base64'));
        }
        if(url.pathname==='/api/wallet-tokenlist.json'){
          if(!publicUrl)return send(503,{error:'Configure ELPIDA_PUBLIC_URL or RAILWAY_PUBLIC_DOMAIN for public wallet metadata.'});
          const key=url.searchParams.get('network');
          if(key&&!evmNetworks.some(n=>n.key===key))return send(400,{error:'Unknown EVM network.'});
          const networks=evmNetworks.filter(n=>n.shared?.factory&&(!key||n.key===key));
          if(networks.some(n=>!publicIndex.all(n.key).length||publicIndex.all(n.key).some(e=>!e.validated||e.index.status().indexedBlock==null)))return send(503,{error:'Token index is not ready. Retry after synchronization.'});
          return send(200,walletTokenLists.publish(key??'all',walletTokenEntries(networks,n=>publicIndex.listings(n),publicUrl)));
        }
        if(url.pathname==='/api/terminal'){
          if(Date.now()-terminalWindow>=60000){terminalWindow=Date.now();terminalCount=0;thesisCount=0;}if(++terminalCount>120)return send(429,{error:'Terminal data is busy. Retry shortly.'});
          const network=url.searchParams.get('network')??'local',rawToken=url.searchParams.get('token'),author=url.searchParams.get('author'),i=thesisIdentity(network,rawToken,author??(network.startsWith('solana-')?rawToken:rawToken)),{token,index,sol}=indexedMarket(network,i.token);
          const holders=sol?await index.holders(i.token):index.holders(i.token,Number.MAX_SAFE_INTEGER),balances=new Map();for(const h of holders)balances.set(h.address,formatUnits(parseUnits(balances.get(h.address)??'0',18)+parseUnits(h.balance,18),18));
          let position=null;
          if(author){const balance=await heldBalance(i),rows=sol?index.db.prepare("SELECT data FROM trades WHERE mint=? AND json_extract(data,'$.account')=? ORDER BY slot,idx").iterate(i.token,i.author):index.db.prepare("SELECT data FROM trades WHERE address=? AND lower(json_extract(data,'$.account'))=? ORDER BY height,idx").iterate(i.token,i.author),trades=[];for(const r of rows){if(trades.length>=100000)throw new Error('Position history exceeds review capacity.');trades.push(JSON.parse(r.data));}
            const verified=sol?{trades}:reconcileFills(trades,index.db.prepare("SELECT tx,data FROM events WHERE address=? AND (sender=? OR recipient=?) AND json_extract(data,'$.name')='Transfer' ORDER BY height,idx").iterate(i.token,i.author,i.author),i.author);
            position=positionSummary({...verified,balance,price:token.spotPrice??'0',supply:token.supply??'1000000000'});balances.set(i.author,balance);
          }
          const feed=theses.list(network,i.token).map(r=>({...r,balance:balances.get(r.author)??(sol?null:'0')})).filter(r=>r.balance===null||Number(r.balance)>0).sort((a,b)=>Number(b.balance??-1)-Number(a.balance??-1)||a.author.localeCompare(b.author)).slice(0,100);
          const market=marketActivity(index.db,i.token,{solana:sol,now:network==='local'?runtime.marketNow(index):undefined}),day=market['24h'];
          return send(200,{position,theses:feed,market,volume24hQuote:String(day.buyVolume+day.sellVolume),holderCoverage:sol?'Solana ranking covers the largest indexed token accounts; other authors are unranked.':'Ranked by current confirmed indexed wallet balances.',indexedBlock:sol?index.status().cursorSlot:index.tip()?.height,own:author?theses.latest(i):null});
        }
        if(url.pathname==='/api/theses/history'){const i=thesisIdentity(url.searchParams.get('network'),url.searchParams.get('token'),url.searchParams.get('author'));indexedMarket(i.network,i.token);return send(200,theses.history(i));}
        if(url.pathname==='/api/admin/challenge')return send(200,adminAuth.challenge());
        if(url.pathname==='/api/admin/session'){const s=adminAuth.session(req.headers.cookie);return send(200,s?{signedIn:true,address:s.address,expires:s.expires,...(safeWiring.allows(s.address)?{safeWiring:true}:{}),...(safeTreasury.allows(s.address)?{safeTreasury:true}:{})}:{signedIn:false});}
        if (url.pathname === '/api/admin/safe-wiring') return safeWiringRequest(req, send, address => safeWiring.status(address, url.searchParams.get('batch') ?? undefined));
        if (url.pathname === '/api/admin/safe-treasury') return safeTreasuryRequest(req, send, safeTreasury.status);
        if(url.pathname==='/api/admin/overview'){
          const s=adminAuth.session(req.headers.cookie);if(!s)return send(401,{error:'Sign in as an operator to see this.'});
          const health=evaluateOperations(operationsInput());
          const activity=Object.fromEntries(['24h','7d','all'].map(period=>{try{const a=protocolAnalytics({sources:analyticsSources(),prices:priceSnapshot(),period});return [period,{totals:a.totals,coverage:a.coverage}];}catch(error){return [period,{error:error.message}];}}));
          let treasury=[];try{treasury=await treasuries();}catch(error){treasury=[{error:String(error.message).slice(0,160)}];}
          const keepers=await keeperStatus();
          return send(200,{operator:s.address,keepers,generatedAt:Date.now(),memory:memoryNow(),health,backup:backupRunner.status(),relay:feedRelay.status(),elysiumRelay:elysiumRelay.status(),graduation:graduationKeeper.status(),storage:{durable:durableStorage(),metadata:metadataStore.status().storage},prices:priceSnapshot(),networks:{...Object.fromEntries(evmNetworks.map(n=>[n.key,{name:n.name,...publicIndex.status(n.key)}])),...(solanaIndex?{[solanaIndex.network.key]:{name:solanaIndex.network.name,enabled:true,...solanaIndex.status()}}:{})},treasury,activity,admins:{configured:adminAddresses.length,treasuries:treasury.filter(t=>t.treasury).length}});
          return send(200,{operator:s.address,keepers,generatedAt:Date.now(),health,backup:backupRunner.status(),relay:feedRelay.status(),graduation:graduationKeeper.status(),storage:{durable:durableStorage(),metadata:metadataStore.status().storage},prices:priceSnapshot(),networks:{...Object.fromEntries(evmNetworks.map(n=>[n.key,{name:n.name,...publicIndex.status(n.key)}])),...(solanaIndex?{[solanaIndex.network.key]:{name:solanaIndex.network.name,enabled:true,...solanaIndex.status()}}:{})},treasury,activity,admins:{configured:adminAddresses.length,treasuries:treasury.filter(t=>t.treasury).length}});
        }
        if(url.pathname==='/api/admin/visitors'){
          const s=adminAuth.session(req.headers.cookie);if(!s)return send(401,{error:'Sign in as an operator to see this.'});
          const label=(network,address)=>{if(!network||!address)return null;const t=network.startsWith('solana-')?(solanaIndex&&solanaIndex.network.key===network?solanaIndex.token(address):null):evmNetworks.some(n=>n.key===network)?publicIndex.detail(network,address):null;return t?(t.metadata?.symbol??t.symbol??null):null;};
          return send(200,{operator:s.address,...siteAnalytics.summary({days:Number(url.searchParams.get('days')??30),label})});
        }
        if(url.pathname==='/api/operations/status'){const result=evaluateOperations(operationsInput());return send(result.status==='critical'?503:200,{...result,backup:backupRunner.status(),metadataStorage:metadataStore.status().storage});}
        if(url.pathname==='/api/metadata/challenge'){
          let client=String(req.headers.cookie??'').split(';').map(v=>v.trim()).find(v=>v.startsWith('elpida_upload='))?.slice(14);
          if(!/^[a-f0-9]{64}$/.test(client??'')){client=randomBytes(32).toString('hex');res.setHeader('Set-Cookie',`elpida_upload=${client}; HttpOnly; SameSite=Strict; Path=/api/metadata; Max-Age=86400${cookieSecurity}`);}
          return send(200,uploadAdmission.issue({digest:url.searchParams.get('digest'),client,transport:clientAddress(req)}));
        }
        if(url.pathname==='/api/rewards/x/callback'&&profiles.x.sessions.has(url.searchParams.get('state'))){
          const state=url.searchParams.get('state');
          const {network,wallet}=profiles.x.sessions.get(state).claim;
          const cookie=String(req.headers.cookie??'').split(';').map(x=>x.trim()).find(x=>x.startsWith('elpida_profile_x='))?.split('=')[1];
          const back=new URLSearchParams({chain:network,wallet});
          try{await profiles.finishX({state,code:url.searchParams.get('code'),cookie});}
          catch{back.set('x','failed');}
          res.writeHead(303,{Location:'/#/profile?'+back,'Cache-Control':'no-store','Set-Cookie':`elpida_profile_x=; HttpOnly; SameSite=Lax; Path=/api/rewards/x/callback; Max-Age=0${cookieSecurity}`});
          return res.end();
        }
        if(url.pathname==='/api/rewards/x/callback'&&v2Identities.owns(url.searchParams.get('state'))){
          // Back to the token's claim page in the app, which shows the result (verified with the blue tick, or why not).
          const cookie=String(req.headers.cookie??'').split(';').map(x=>x.trim()).find(x=>x.startsWith('elpida_x='))?.slice(9),state=url.searchParams.get('state');
          const back=v2Identities.backFor(state);let result;
          try{const done=await v2Identities.finishX({state,code:url.searchParams.get('code'),cookie});result={ok:true,handle:done.handle,wallet:done.wallet};}catch(error){result={ok:false,reason:String(error.message)};}
          res.writeHead(303,{Location:xResultLink(back,result),'Cache-Control':'no-store','Set-Cookie':`elpida_x=; HttpOnly; SameSite=Lax; Path=/api/rewards/x/callback; Max-Age=0${cookieSecurity}`});
          return res.end();
        }
        if(url.pathname==='/api/rewards/x/callback'){
          try{const cookie=String(req.headers.cookie??'').split(';').map(x=>x.trim()).find(x=>x.startsWith('elpida_x='))?.slice(9);await runtime.transact('reward-x-finish',{state:url.searchParams.get('state'),code:url.searchParams.get('code'),cookie});res.writeHead(200,{'Content-Type':'text/html','Set-Cookie':`elpida_x=; HttpOnly; SameSite=Lax; Path=/api/rewards/x/callback; Max-Age=0${cookieSecurity}`});return res.end('<!doctype html><title>X verified</title><h1>X profile verified</h1><p>Your rewards are bound to the signed payout wallet. Return to Creator rewards and refresh to claim.</p><a href="/">Return to Elpida</a>');}catch{ return send(400,{error:'X verification failed or expired. Return to the dashboard and try again.'});}
        }
        if (url.pathname === '/api/rewards') return send(200,await runtime.rewards.dashboard());
        if(url.pathname==='/api/prices')return send(200,priceSnapshot());
        if(url.pathname==='/api/solana-stock-prices')return send(200,solanaStockPrices.snapshot());
        if(url.pathname==='/api/public/analytics'){
          const sources=analyticsSources();
          try{return send(200,protocolAnalytics({sources,prices:priceSnapshot(),period:url.searchParams.get('period')??'7d',network:url.searchParams.get('network')??'all'}));}catch(error){return send(400,{error:error.message});}
        }
        if(url.pathname==='/api/public/fees'){
          // Cached 30 s per period and network: each answer reads every trade row.
          const period=url.searchParams.get('period')??'7d',network=url.searchParams.get('network')??'all',key=period+'|'+network,hit=feeCache.get(key);
          if(hit&&Date.now()-hit.at<30_000)return send(200,hit.body);
          try{const body=feeAnalytics({sources:feeSources(),priceHistory,prices:priceSnapshot(),period,network});if(feeCache.size>40)feeCache.clear();feeCache.set(key,{at:Date.now(),body});return send(200,body);}catch(error){return send(400,{error:error.message});}
        }
        if(url.pathname==='/api/public/tokenized-equity'){const view=tokenizedEquity.describeNetwork(url.searchParams.get('network')??'',url.searchParams.get('provider'));return view?send(200,{...view,live:false,note:'Tokenized stocks are disabled until each capability is verified with the provider. Nothing here is an official partnership.'}):send(404,{error:'No tokenized-stock provider is designated for this network.'});}
        if(url.pathname==='/api/public/launchlab/unlisted'){res.setHeader('Cache-Control','public, max-age=30');return send(200,solanaIndex?.launchlab&&url.searchParams.get('network')===solanaIndex.network.key?solanaIndex.unlistedLaunches():[]);}
        if(url.pathname.startsWith('/api/public/launchlab/creator-fees/')){if(chatLimit(false))return send(429,{error:'Busy. Retry shortly.'});res.setHeader('Cache-Control','no-store');try{return send(200,await launchlabClaims.view(decodeURIComponent(url.pathname.slice('/api/public/launchlab/creator-fees/'.length))));}catch(error){return send(error.status??500,{error:error.status?error.message:'Creator fees are unavailable.'});}}
        if(url.pathname==='/api/graduation/status')return send(200,graduationKeeper.status());
        if(url.pathname==='/api/buyback/status')return send(200,buybackKeeper.status());
        if(url.pathname==='/api/public/flywheel')return send(200,flywheelKeeper.summary());
        if (url.pathname === '/api/public/v2-rewards') {
          const prices = priceSnapshot();
          const evm = v2Rewards.summary(prices, undefined, key => publicIndex.listings(key).filter(t => t.deploymentModel === 'v2-hook'));
          const sol = toJson(solanaRewards?.summary(prices) ?? null);
          // Solana on Raydium LaunchLab (16 Dec 2026): the keeper's trader airdrop joins the pool.
          const ll = sol ? null : toJson(launchlabKeeper?.summary?.({ ...prices, solanaStocks: solanaStockPrices.snapshot() }) ?? null);
          const chains = [...(evm.chains ?? []), ...(sol ? [sol] : []), ...(ll ? [ll] : [])];
          const publicStatus = { includeDetails: false };
          return send(200, { ...evm, deployed: chains.length > 0, chains,
            keeper: { ...v2Keeper.status(publicStatus), solana: solanaV2Keeper.status(publicStatus) } });
        }
        {const m=url.pathname.match(/^\/api\/public\/v2-rewards\/solana-creator-manifest\/([1-9A-HJ-NP-Za-km-z]{32,44})\/(\d{1,6})$/);if(m){const manifest=solanaV2Keeper.creatorManifest?.(m[1],m[2]);return manifest?send(200,manifest):send(404,{error:'No such creator round list.'});}}
        {const m=url.pathname.match(/^\/api\/public\/v2-rewards\/solana-manifest\/([01])\/(\d{1,6})$/);if(m){const manifest=solanaV2Keeper.manifest?.(m[1],m[2]);return manifest?send(200,manifest):send(404,{error:'No such Solana round list.'});}}
        {const m=url.pathname.match(/^\/api\/public\/v2-rewards\/manifest\/(\d+)\/(0x[0-9a-fA-F]{40})\/(\d+)\/(0x[0-9a-fA-F]{40})$/);if(m){const manifest=v2Keeper.manifest(m[1],m[2],m[3],m[4]);return manifest?send(200,manifest):send(404,{error:'No published payout list for that round.'});}}
        // Trader rewards (EWPR, 22 Nov 2026): this month's progress, estimated from indexed trades; finalized amounts are the posted rounds.
        if(url.pathname==='/api/public/v2-rewards/ewpr'){const w=url.searchParams.get('wallet');if(w&&!/^0x[0-9a-fA-F]{40}$/.test(w))return send(400,{error:'Enter a 0x wallet address.'});const out=v2Keeper.ewprStatus?.(w||null)??null;return out?send(200,toJson(out)):send(404,{error:'Trader rewards are not running on this server.'});}
        if(url.pathname==='/api/public/airdrop-payouts'||url.pathname==='/api/public/airdrop-payouts.csv'){
          const month=url.searchParams.get('month');if(month&&!validMonth(month))return send(400,{error:'Use a month like 2026-12.'});
          const report=airdropPayouts(),selected=report.months.find(m=>m.month===month)??(month?null:report.months[0]??null);
          if(url.pathname.endsWith('.csv')){
            // Every month unless one is asked for; the file is the same list the page shows.
            const body=payoutsCsv(month?report.payouts.filter(p=>p.month===month):report.payouts);
            res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="elpida-airdrop-payouts${month?'-'+month:''}.csv"`,'Cache-Control':'public, max-age=30'});return res.end(body);
          }
          const rows=selected?report.payouts.filter(p=>p.month===selected.month):[],offset=Math.max(0,Math.floor(Number(url.searchParams.get('offset')))||0);
          res.setHeader('Cache-Control','public, max-age=30');
          return send(200,{months:report.months.map(({chains,...m})=>m),selected,total:rows.length,offset,payouts:rows.slice(offset,offset+100)});
        }
        if(url.pathname==='/api/public/v2-rewards/payouts'){try{return send(200,v2Rewards.payouts(url.searchParams.get('wallet')));}catch(error){return send(400,{error:error.message});}}
        // The verified stock list for a chain (config/stocks/<network>.json, built by scripts/stock-list.mjs): what the operator approves.
        if(url.pathname==='/api/public/stock-list'){const key=String(url.searchParams.get('network')??'');if(!/^[a-z0-9-]{2,40}$/.test(key))return send(400,{error:'Choose a network.'});let list=null;try{list=JSON.parse(readFileSync(fileURLToPath(new URL(`../../config/stocks/${key}.json`,import.meta.url)),'utf8'));}catch{list=null;}res.setHeader('Cache-Control','public, max-age=300');return list?send(200,list):send(404,{error:'No verified stock list for this network yet.'});}
        if(url.pathname==='/api/public/swap/tokens'){const key=String(url.searchParams.get('network')??'');res.setHeader('Cache-Control','public, max-age=300');const fee=swapFee(key);return send(200,{network:key,available:!!KYBER_CHAINS[key]&&swapTokensFor(key).length>0,tokens:swapTokensFor(key),feeBps:fee?.bps??0});}
        // Pyth-priced stock launches: the latest signed Pyth update for one feed id, which the launch page stores in Pyth Core
        // just before launching (apps/api/pyth-hermes.mjs). Pyth's signatures are checked on chain; this only relays.
        if(url.pathname==='/api/public/pyth-update'){res.setHeader('Cache-Control','no-store');const id=String(url.searchParams.get('id')??'');if(!PYTH_ID.test(id))return send(400,{error:'Unknown price feed.'});try{const u=await pythLatestUpdate([id]);const p=[...u.parsed.values()][0];return send(200,{data:u.data,publishTime:p?.publishTime??null});}catch{return send(502,{error:'Pyth prices are unavailable right now. Try again shortly.'});}}
        if(url.pathname==='/api/public/solana-swap/tokens'){res.setHeader('Cache-Control','public, max-age=300');try{const tokens=await solanaSwap.tokens();return send(200,{network:solanaNet?.key??null,available:solanaSwap.available&&tokens.length>2,tokens,feeBps:0});}catch{return send(200,{network:solanaNet?.key??null,available:false,tokens:[],feeBps:0});}}
        if(url.pathname==='/api/public/solana-swap/order'){res.setHeader('Cache-Control','no-store');const q=k=>url.searchParams.get(k);try{return send(200,await solanaSwap.order({inputMint:q('inputMint'),outputMint:q('outputMint'),amount:q('amount'),slippageBps:q('slippageBps')??100,taker:q('taker')||null}));}catch(error){return send(error.status??502,{error:error.message});}}
        if(url.pathname==='/api/public/swap/quote'){res.setHeader('Cache-Control','no-store');try{return send(200,await swap.quote({network:String(url.searchParams.get('network')??''),tokenIn:String(url.searchParams.get('tokenIn')??''),tokenOut:String(url.searchParams.get('tokenOut')??''),amountIn:String(url.searchParams.get('amountIn')??''),purpose:['first-buy','pair'].includes(url.searchParams.get('purpose'))?url.searchParams.get('purpose'):null}));}catch(error){return send(error.status??502,{error:error.message});}}
        // Launch feed for scanners and aggregators (apps/api/scanner-feed.mjs, 22 Nov 2026): every mainnet V2 launch with its image and links.
        if(url.pathname==='/api/public/scanner/tokens'){const network=url.searchParams.get('network'),since=Number(url.searchParams.get('since')??0),limit=Number(url.searchParams.get('limit')??100);if(network&&!/^[a-z0-9-]{2,40}$/.test(network))return send(400,{error:'Unknown network.'});res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Cache-Control','public, max-age=30');return send(200,scannerFeed({networks:evmNetworks,listings:key=>publicIndex.listings(key),origin:canonicalOrigin(),network,since:Number.isFinite(since)?since:0,limit}));}
        {const m=url.pathname.match(/^\/api\/public\/scanner\/token\/([a-z0-9-]{2,40})\/(0x[0-9a-fA-F]{40})$/);if(m){const net=evmNetworks.find(n=>n.key===m[1]&&n.mainnet),t=net?publicIndex.listing(m[1],m[2].toLowerCase()):null;res.setHeader('Access-Control-Allow-Origin','*');if(!t||t.deploymentModel!=='v2-hook')return send(404,{error:'No Elpida launch at that address on that network.'});res.setHeader('Cache-Control','public, max-age=60');return send(200,scannerToken(t,net,canonicalOrigin()));}}
        if(url.pathname==='/api/public/dex-chart'){const network=String(url.searchParams.get('network')??''),token=String(url.searchParams.get('token')??'');if(!/^[a-z0-9-]{2,40}$/.test(network)||!/^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/.test(token))return send(400,{error:'Choose a network and token.'});const r=gmgnChart(network,token);res.setHeader('Cache-Control','public, max-age=3600');return send(200,r);}
        if(url.pathname==='/api/public/stock-status'){const sym=url.searchParams.get('symbol');if(sym!=null&&!/^[A-Za-z0-9.]{1,16}on$/.test(sym))return send(400,{error:'Unknown stock symbol.'});res.setHeader('Cache-Control','public, max-age=300');return send(200,ondoStatus.summary(sym));}
        if(url.pathname==='/api/public/coinbase-stocks'){res.setHeader('Cache-Control','public, max-age=3600');return send(200,coinbaseStocks.summary());}
        {const m=url.pathname.match(/^\/api\/public\/coinbase-stock-icon\/([A-Z.]{1,8}c)\.png$/);if(m){/* Ondo's icon for the same company first (Malik, 20 Nov), then Coinbase's own. */const ondo=await stockCatalog.icon(`${m[1].slice(0,-1)}on`);const img=ondo?{bytes:ondo,type:'image/png'}:await coinbaseStocks.icon(m[1]);if(!img){res.setHeader('Cache-Control','no-store');return send(404,{error:'No icon for this stock.'});}res.writeHead(200,{'Content-Type':img.type,'Cache-Control':'public, max-age=86400','X-Content-Type-Options':'nosniff'});return res.end(img.bytes);}}
        {const m=url.pathname.match(/^\/api\/public\/xstock-icon\/([A-Z.]{1,8})x\.png$/);if(m){/* xStocks (18 Dec): Ondo's icon for the same company first, then the one Jupiter lists for the xStock. */const ondo=await stockCatalog.icon(`${m[1]}on`);const img=ondo?{bytes:ondo,type:'image/png'}:await xstockIcons.icon(`${m[1]}x`);if(!img){res.setHeader('Cache-Control','no-store');return send(404,{error:'No icon for this stock.'});}res.writeHead(200,{'Content-Type':img.type,'Cache-Control':'public, max-age=86400','X-Content-Type-Options':'nosniff'});return res.end(img.bytes);}}
        {const m=url.pathname.match(/^\/api\/public\/robinhood-stock-icon\/(0x[0-9a-f]{40})\.png$/);if(m){/* Ondo's icon for the same company first (Malik, 24 Nov: Robinhood's logos are all its feather), then Robinhood's own. */const listed=(stockListFor('robinhood-mainnet')?.stocks??[]).find(x=>String(x.address).toLowerCase()===m[1]);const ondo=listed&&/^[A-Z.]{1,8}$/.test(String(listed.symbol))?await stockCatalog.icon(`${listed.symbol}on`):null;const img=ondo?{bytes:ondo,type:'image/png'}:await robinhoodIcons.icon(m[1]);if(!img){res.setHeader('Cache-Control','no-store');return send(404,{error:'No icon for this stock.'});}res.writeHead(200,{'Content-Type':img.type,'Cache-Control':'public, max-age=86400','X-Content-Type-Options':'nosniff'});return res.end(img.bytes);}}
        if(url.pathname==='/api/public/stock-catalog'){res.setHeader('Cache-Control','public, max-age=3600');return send(200,stockCatalog.summary());}
        const stockIcon=url.pathname.match(/^\/api\/public\/stock-icon\/([A-Z0-9.]{1,12}on)\.png$/);
        if(stockIcon){const bytes=await stockCatalog.icon(stockIcon[1]);if(!bytes)return send(404,{error:'No icon for this stock.'});res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'public, max-age=86400','X-Content-Type-Options':'nosniff'});return res.end(bytes);}
        // The chat bots the site points to (Malik, 21 Dec 2026: "make it known that launches and trades can also be carried
        // out on the telegram bot"). The username is the one Telegram reported to the running bot, so the site never links a
        // guessed account; ELPIDA_TELEGRAM_BOT_USERNAME covers a server where the bot itself is off.
        if(url.pathname==='/api/public/bots'){const name=String(chatBots?.telegram?.username||process.env.ELPIDA_TELEGRAM_BOT_USERNAME||'').replace(/^@/,'');return send(200,{telegram:/^[A-Za-z][A-Za-z0-9_]{3,30}[Bb][Oo][Tt]$/.test(name)?{username:name,url:`https://t.me/${name}`}:null,chains:siteNames().length});}
        if(url.pathname==='/api/public/status')return send(200,{stream:tradeFeed.status(),graduation:graduationKeeper.status(),buyback:buybackKeeper.status(),relay:feedRelay.status(),storage:{durable:durableStorage(),simulationEphemeral:!runtime.config.simulation?.durable,simulation:runtime.config.simulation},networks:{...Object.fromEntries(evmNetworks.map(n=>[n.key,publicIndex.status(n.key)])),...(solanaIndex?{[solanaIndex.network.key]:{enabled:true,...solanaIndex.status()}}:{})}});
        if(url.pathname==='/api/public/stream'){
          if(req.method!=='GET')return send(405,{error:'Use GET for the event stream.'});
          const address=clientAddress(req);
          const opened=tradeFeed.subscribe({res,address});
          if(!opened.ok)return send(opened.status,{error:opened.error});
          return;
        }
        if(url.pathname==='/api/public/recent-trades'){
          // Newest trades across every public index, for the "Last sale" strip: token identity, side and time only.
          const limit=Math.max(1,Math.min(50,Number(url.searchParams.get('limit'))||20)),list=publicIndex.recentTrades(limit);
          if(solanaIndex){const tokens=new Map(solanaIndex.listings().map(t=>[t.address,t]));for(const trade of solanaIndex.recentTrades(limit)){const t=tokens.get(trade.token);if(t)list.push(recentTrade(solanaIndex.network.key,t,trade));}}
          return send(200,list.filter(t=>!isHiddenToken(t.network,t.address)).sort((a,b)=>b.timestamp-a.timestamp).slice(0,limit));
        }
        if(url.pathname==='/api/public/quotes'){const data=publicIndex.quotes(url.searchParams.get('network')??evmNetworks[0]?.key??'base-sepolia');return data?send(200,data):send(503,{error:'Trading pair index is catching up. Retry shortly.'});}
        // Solana creator vaults (16 November 2026): a token's vault as the token page shows it (rows and what each is owed,
        // or a holder strategy's threshold, gathered amount and rounds). Read from chain, cached 10 s.
        {const m=url.pathname.match(/^\/api\/public\/solana-creator-vault\/([1-9A-HJ-NP-Za-km-z]{32,44})$/);if(m){
          const conn=solanaConnection();if(!conn||!solanaNet.deployment?.programId)return send(404,{error:'No public Solana deployment.'});
          const hit=creatorVaultCache.get(m[1]);if(hit&&Date.now()-hit.at<5_000)return send(200,hit.data);
          const client=createElpidaSolana(solanaWeb3,solanaNet.deployment.programId),mint=new solanaWeb3.PublicKey(m[1]),address=client.creatorVaultFor(mint);
          const [vaultInfo,poolInfo]=await conn.getMultipleAccountsInfo([address,client.poolPda(mint)]),v=client.decodeCreatorVault(vaultInfo?.data),pool=poolInfo?client.decodePool(poolInfo.data):null;
          // The creator's 30% still in the pool (paid into the vault or wallet at the next collection), so amounts follow every trade.
          const pending=pool?.v2?(v2Owed(pool.v2)[0]>0n?v2Owed(pool.v2)[0]:0n):0n,quoteDecimals=pool?(client.decodeConfig((await conn.getAccountInfo(pool.config))?.data)?.quoteDecimals??9):9;
          if(!v){const data={vault:null,quoteDecimals,...(pool?.v2?{creatorWallet:pool.reward.toBase58(),pending:pending.toString(),paid:pool.v2.paid[0].toString()}:{})};creatorVaultCache.set(m[1],{at:Date.now(),data});return send(200,data);}
          const balanceOf=async owner_mint=>{const info=await conn.getAccountInfo(owner_mint);return client.tokenAmount((await conn.getAccountInfo(client.ata(address,owner_mint,info?.owner??new solanaWeb3.PublicKey(client.tokenProgram))))?.data);};
          const [heldQuote,heldPayout]=await Promise.all([balanceOf(v.quoteMint),v.payoutMint.equals(v.quoteMint)?null:balanceOf(v.payoutMint)]);
          const rounds=[];for(let r=Math.max(0,v.rounds-5);r<v.rounds;r++){const info=await conn.getAccountInfo(client.creatorRoundFor(mint,r));if(info){const d=info.data,dv=new DataView(d.buffer,d.byteOffset,d.byteLength);rounds.push({round:r,total:dv.getBigUint64(76,true).toString(),claimed:dv.getBigUint64(84,true).toString(),recipients:dv.getUint32(92,true)});}}
          const fromPool=pool?.reward?.equals(address)?pending:0n;
          const data={vault:address.toBase58(),quoteDecimals,pending:fromPool.toString(),mode:['allocation','holders','paired'][v.mode]??String(v.mode),quoteMint:v.quoteMint.toBase58(),payoutMint:v.payoutMint.toBase58(),operator:v.operator.toBase58(),
            threshold:v.threshold.toString(),minimumHolding:v.minimumHolding.toString(),thresholdUsd:Number(v.thresholdUsdE6)/1e6,minimumHoldingUsd:Number(v.minimumHoldingUsdE6)/1e6,
            held:heldQuote.toString(),heldPayout:heldPayout?.toString()??null,reserved:v.reserved.toString(),roundCount:v.rounds,rounds:rounds.reverse(),
            rows:v.rows.map(r=>{const[kind,...rest]=r.label.split(':');return {index:r.index,kind:r.kind===0?'wallet':kind==='x'?'x':'domain',target:r.kind===0?null:rest.join(':'),wallet:r.wallet?.toBase58()??null,bps:r.shareBps,claimed:r.claimed.toString(),due:creatorRowDue(v,r,heldQuote+fromPool).toString()};})};
          creatorVaultCache.set(m[1],{at:Date.now(),data});if(creatorVaultCache.size>500)creatorVaultCache.delete(creatorVaultCache.keys().next().value);return send(200,data);}}
        // A Solana wallet's P&L on every token it traded, closed positions included (17 Dec 2026; wallet-pnl.mjs).
        if(url.pathname==='/api/public/wallet-pnl'){
          const wallet=String(url.searchParams.get('wallet')??''),net=url.searchParams.get('network')??solanaNet.key;
          if(net!==solanaNet.key||!solanaIndex)return send(404,{error:'Wallet history covers Solana.'});
          if(!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet))return send(400,{error:'Invalid wallet address.'});
          const hit=walletPnlCache.get(wallet);if(hit&&Date.now()-hit.at<30_000)return send(200,hit.body);
          if(Date.now()-walletPnlWindow>=60000){walletPnlWindow=Date.now();walletPnlCount=0;}if(++walletPnlCount>60)return send(429,{error:'Wallet history is busy. Retry shortly.'});
          const balances=new Map();
          try{const r=await solanaIndex.connection.getTokenAccountsByOwner(new solanaWeb3.PublicKey(wallet),{programId:new solanaWeb3.PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')},'confirmed');for(const a of r.value){const d=a.account.data;if(d.length<72)continue;const m=new solanaWeb3.PublicKey(d.subarray(0,32)).toBase58();balances.set(m,(balances.get(m)??0n)+d.readBigUInt64LE(64));}}
          catch{return send(503,{error:'Balances are unavailable right now. Retry shortly.'});}
          const rows=walletHistory({db:solanaIndex.db,wallet,tokenOf:mint=>{const t=solanaIndex.token(mint);return t?{...t,network:t.network??solanaNet.key}:null;},balances});
          const body={network:solanaNet.key,wallet,tokens:rows,totals:historyTotals(rows)};
          walletPnlCache.set(wallet,{at:Date.now(),body});if(walletPnlCache.size>500)walletPnlCache.delete(walletPnlCache.keys().next().value);
          return send(200,body);
        }
        const solanaMatch=url.pathname.match(/^\/api\/public\/tokens(?:\/([1-9A-HJ-NP-Za-km-z]{32,44})(?:\/(trades|candles|holders))?)?$/);
        if(solanaMatch&&url.searchParams.get('network')?.startsWith('solana-')){
          if(!solanaIndex||url.searchParams.get('network')!==solanaIndex.network.key)return send(404,{error:'No public Solana index for this network.'});
          if(!solanaMatch[1]){const activity=indexedActivity(solanaIndex.db),burns=solanaRewards?.burnedByToken()??new Map();return send(200,solanaIndex.listings().map(t=>({...t,priceChange24h:indexedChange(solanaIndex.db,t),...activityOf(activity,t.address),...solanaBurn(burns,t.address)})));}
          const indexedToken=solanaIndex.token(solanaMatch[1]);if(!indexedToken)return send(404,{error:'Token not indexed yet. Check indexer status and retry.'});
          const token=solanaMatch[2]?indexedToken:{...indexedToken,priceChange24h:indexedChange(solanaIndex.db,indexedToken),...activityOf(indexedActivity(solanaIndex.db),indexedToken.address)};
          return send(200,solanaMatch[2]==='trades'?solanaIndex.trades(token.address,listLimit(url,100)):solanaMatch[2]==='candles'?solanaIndex.candles(token.address,Number(url.searchParams.get('interval')??60),listLimit(url,100),chartBoundary(url,'until'),chartBoundary(url,'since')):solanaMatch[2]==='holders'?await solanaIndex.holders(token.address):token);
        }
        // One wallet's indexed balances on every EVM testnet, for the cross-chain Portfolio. Balances come from Transfer
        // events, like holders; `networks` says which ones answered and whether their index is fresh.
        if(url.pathname==='/api/public/balances'){
          // One portfolio across chains (Malik, 28 December 2026): an EVM owner, a Solana owner (?solana=), or both. The
          // Solana side adds the wallet's Elpida tokens and, on mainnet, its USDC as the cash balance.
          const owner=String(url.searchParams.get('owner')??''),solOwner=String(url.searchParams.get('solana')??'');
          const evmOk=/^0x[0-9a-fA-F]{40}$/.test(owner),solOk=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(solOwner);
          if(!evmOk&&!solOk)return send(400,{error:'Invalid owner address.'});
          if(owner&&!evmOk||solOwner&&!solOk)return send(400,{error:'Invalid owner address.'});
          const balances=[],networks=[];let cash=null;
          if(evmOk)for(const net of evmNetworks){const e=publicIndex.entries.get(net.key);if(!e)continue;
            const fresh=!!(e.validated&&!e.error&&e.lastSuccess&&Date.now()-Date.parse(e.lastSuccess)<=180000);
            try{balances.push(...publicIndex.balancesOf(net.key,owner));networks.push({network:net.key,fresh});}catch{networks.push({network:net.key,fresh:false,error:'unavailable'});}}
          if(solOk&&solanaIndex){
            const hit=solanaBalancesCache.get(solOwner);
            let sol=hit&&Date.now()-hit.at<30_000?hit.value:null;
            if(!sol){
              if(Date.now()-solanaBalancesWindow>=60000){solanaBalancesWindow=Date.now();solanaBalancesCount=0;}
              if(++solanaBalancesCount>120)networks.push({network:solanaNet.key,fresh:false,error:'busy'});
              else{
                try{const [rows,usdc]=await Promise.all([solBalances(solanaIndex,solOwner),solanaNet.mainnet?solanaUsdc(solanaIndex,solOwner).catch(()=>null):Promise.resolve(null)]);
                  sol={rows:rows.filter(t=>!isHiddenToken(solanaNet.key,t.address)).map(t=>({...t,network:solanaNet.key})),usdc};
                  solanaBalancesCache.set(solOwner,{at:Date.now(),value:sol});if(solanaBalancesCache.size>500)solanaBalancesCache.delete(solanaBalancesCache.keys().next().value);}
                catch{networks.push({network:solanaNet.key,fresh:false,error:'unavailable'});}
              }
            }
            if(sol){balances.push(...sol.rows);networks.push({network:solanaNet.key,fresh:!solanaIndex.lastError});if(sol.usdc!=null)cash={network:solanaNet.key,symbol:'USDC',amount:sol.usdc};}
          }
          return send(200,{owner:evmOk?owner.toLowerCase():null,solana:solOk?solOwner:null,balances,networks,cash});
        }
        const publicMatch=url.pathname.match(/^\/api\/public\/tokens(?:\/(0x[a-fA-F0-9]{40})(?:\/(trades|candles|holders))?)?$/);
        if(publicMatch){
            const key=url.searchParams.get('network')??evmNetworks[0]?.key??'base-sepolia';
            if(!evmNetworks.some(n=>n.key===key))return send(400,{error:'Unknown public network.'});
            const nativeReference=priceSnapshot()[key],now=Math.floor(Date.now()/1000);
            const withUsdReference=token=>({...token,usdReference:usdReferenceFor(token,nativeReference,now),...(isHiddenToken(key,token.address)?{hidden:true}:{})});
            if(!publicMatch[1]){
                const activity=new Map(),burns=flywheelBurns(key);
                const listings=publicIndex.listings(key,(e,t)=>{
                    if(!activity.has(e))activity.set(e,indexedActivity(e.index.db));
                    return {priceChange24h:indexedChange(e.index.db,t),...activityOf(activity.get(e),t.address),...burnFields(burns,t.address)};
                });
                return send(200,listings.map(withUsdReference));
            }
            let data=null,failure=null;
            try{data=publicIndex.detail(key,publicMatch[1],publicMatch[2],Number(url.searchParams.get('interval')??60),listLimit(url,100),chartBoundary(url,'until'),chartBoundary(url,'since'));}
            catch(error){failure=publicErrorCode(error);}
            // A missing token and a failed lookup are different problems; say which one this was.
            if(data===null){if(failure)console.error(JSON.stringify({event:'public_token_lookup_failed',requestId,network:key,kind:publicMatch[2]??'token',code:failure}));return send(failure?503:404,{error:failure?'Indexer unavailable for this token. Retry shortly.':'Token not indexed yet. Check indexer status and retry.',...(failure?{code:failure}:{})});}
            // Freshness travels with the data (audit BE-06): a reader can tell "no trades" from "the index is behind".
            const fresh=publicIndex.freshness(key,publicMatch[1]);if(fresh?.stale){res.setHeader('X-Index-Stale','1');res.setHeader('Cache-Control','no-store');}
            return send(200,publicMatch[2]?data:{...withUsdReference(data),...burnFields(flywheelBurns(key),data.address),...(fresh??{})});
        }
        // Bytecode for the labelled test DEX and relay feed, fetched only when the launchpad owner deploys them.
        if (url.pathname === '/api/test-dex-artifacts') return send(200, testDexArtifacts());
        if (url.pathname === '/api/v4-artifacts') return send(200, v4Artifacts());
        if (url.pathname === '/api/prelaunch') return send(200, { launchAt: prelaunch.launchAt(), allowed: prelaunch.allowed(url.searchParams.get('address')) });
        if (url.pathname === '/api/config') return send(200, { ...runtime.config, serverTime: Date.now()/1000, launchAt: prelaunch.launchAt(), vanity: vanity.status(), circle: circle.status(), prices:priceSnapshot(), hostedSimulation:Boolean(publicUrl), metadataPublishing:metadataStore.status(), solana: solanaConfig(), relay: feedRelay.publicConfig(), v2Keeper: v2Keeper.address?{address:v2Keeper.address,active:Boolean(v2Keeper.enabled),distributions:Boolean(v2Keeper.distributions)}:null,v2Identities:{x:v2Identities.xEnabled}, launchlabHolders: launchlabKeeper ? { swap: Boolean(launchlabKeeper.swapper) } : null, cashFee: cashFeeConfig, consent: consentConfig, stockRegion: stockRegionStatus(req.headers['cf-ipcountry'], stockBlockedCountries), csrf });
        if(url.pathname==='/api/metadata/resolve')return send(200,await metadataStore.resolve(url.searchParams.get('uri')));
        if (url.pathname.startsWith('/api/content/')) {
          const cid = url.pathname.slice('/api/content/'.length);
          const record = validCid(cid) ? metadataStore.getPublic(cid) : null;
          if (!record) return send(404, { error: 'Content not found.' });
          const kind = url.searchParams.get('asset'), requestWidth = url.searchParams.get('w');
          let variant, width = thumbWidth(requestWidth);
          if (kind !== null) {
            const spec = kind === 'image' ? BRANDING.image : kind === 'banner' ? BRANDING.banner : null;
            const format = url.searchParams.get('format') ?? 'webp';
            width = Number(requestWidth);
            if (!spec || !['webp', 'png'].includes(format) || !(spec.widths.includes(width) || kind === 'image' && format === 'png' && width === 200)) {
              return send(400, { error: 'Choose a supported artwork size and format.' });
            }
            variant = { kind, format, height: width * spec.height / spec.width };
          }
          const thumb = width ? await thumbnails.get(cid, record, width, url.searchParams.get('fit'), variant) : null;
          if (variant && !thumb) return send(503, { error: 'This artwork variant is temporarily unavailable.' });
          const bytes = thumb ?? Buffer.from(record.data, 'base64');
          const etag = `"${createHash('sha256').update(bytes).digest('base64url')}"`;
          const cache = { 'Cache-Control': width && !thumb ? 'public, max-age=300' : IMMUTABLE, ETag: etag, 'X-Content-Type-Options': 'nosniff' };
          if (req.headers['if-none-match']?.split(',').map(tag => tag.trim().replace(/^W\//, '')).some(tag => tag === etag || tag === '*')) {
            res.writeHead(304, cache);
            return res.end();
          }
          res.writeHead(200, { ...cache, 'Content-Type': thumb ? `image/${variant?.format ?? 'webp'}` : record.type, 'Content-Length': bytes.length });
          return res.end(bytes);
        }
        if (url.pathname === '/api/indexer/status') { if(syncLimit())return send(429,{error:'Indexer is busy. Retry shortly.'}); await runtime.indexer.sync(); return send(200,runtime.indexer.status()); }
        if (url.pathname === '/api/tokens') { if(syncLimit())return send(429,{error:'Indexer is busy. Retry shortly.'}); await runtime.indexer.sync(); return send(200,runtime.listings()); }
        const indexed = url.pathname.match(/^\/api\/tokens\/(0x[a-fA-F0-9]{40})(?:\/(trades|candles|holders))?$/);
        if (indexed) { if(syncLimit())return send(429,{error:'Indexer is busy. Retry shortly.'}); await runtime.indexer.sync(); const token=runtime.listings().find(t=>t.address===indexed[1].toLowerCase()); if(!token)return send(404,{error:'Token not found.'}); return send(200,indexed[2]==='trades'?runtime.indexer.trades(token.address,listLimit(url,100)):indexed[2]==='holders'?runtime.indexer.holders(token.address):indexed[2]==='candles'?runtime.indexer.candles(token.address,Number(url.searchParams.get('interval')??60),listLimit(url,100),chartBoundary(url,'until'),chartBoundary(url,'since')):token); }
        if (url.pathname === '/api/state') return send(200, await runtime.state(url.searchParams.get('account') ?? '0'));
        // Simulation buys for the Explore live feed: the same public shape as /api/public/recent-trades.
        if (url.pathname === '/api/recent-trades') { const limit=Math.max(1,Math.min(50,Number(url.searchParams.get('limit'))||20)),tokens=new Map(runtime.listings().map(t=>[t.address.toLowerCase(),t])); return send(200, runtime.indexer.recentTrades(limit).flatMap(trade=>{const t=tokens.get(String(trade.token).toLowerCase());return t?[recentTrade('local',t,trade)]:[];})); }
        if (vendorFiles.has(url.pathname)) { const out = staticAssets.serve(url.pathname, url.searchParams.get('v')); return sendCompressed(req, res, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': out.immutable ? IMMUTABLE : 'no-cache' }, out.body); }
        const seoOrigin = canonicalOrigin(), seoPage = PAGES.find(p => p.path === url.pathname);
        const seoBody = url.pathname === '/robots.txt' ? [renderRobots(seoOrigin), 'text/plain'] : url.pathname === '/sitemap.xml' ? [renderSitemap(seoOrigin), 'application/xml'] : url.pathname === '/llms.txt' ? [renderLlms(seoOrigin), 'text/plain'] : seoPage ? [renderPage(seoPage, seoOrigin), 'text/html'] : null;
        if (seoBody) { res.setHeader('Cache-Control', 'public, max-age=3600'); res.writeHead(200, { 'Content-Type': `${seoBody[1]}; charset=utf-8` }); return res.end(seoText(seoBody[0], { mode: evm.mode, names: siteNames() })); }
        const wantsGraphic = url.pathname.startsWith('/token/') && url.pathname.endsWith('/card.png');
        const tokenRoute = (wantsGraphic ? url.pathname.slice(0,-9) : url.pathname).match(TOKEN_PATH);
        if (tokenRoute) {
          const [, key, addr] = tokenRoute, nets = new Map([['local', 'Local simulation'], ...evmNetworks.map(n => [n.key, n.name]), ...[solanaDevnet, solanaLocalnet, solanaMainnet].map(n => [n.key, n.name])]);
          const found = async () => {
            if (!nets.has(key)) return null;
            if (key === 'local') { await runtime.indexer.sync(); return runtime.listings().find(t => t.address === addr.toLowerCase()) ?? null; }
            if (key.startsWith('solana-')) return solanaIndex && solanaIndex.network.key === key ? solanaIndex.token(addr) ?? null : null;
            return /^0x/.test(addr) ? publicIndex.detail(key, addr) : null;
          };
          // Three different answers (audit WEB-05): an unknown network and a missing token are 404s; a lookup that failed
          // is a 503 with a retry, never "Token not found". A token from a stale index is served but never cached.
          let token = null, failure = null; try { token = await found(); } catch (error) { failure = publicErrorCode(error); }
          if (failure) console.error(JSON.stringify({ event: 'token_page_lookup_failed', requestId, network: key, code: failure }));
          const stale = token && /^0x/.test(addr) && !key.startsWith('solana-') && key !== 'local' ? publicIndex.freshness(key, addr)?.stale : false;
          res.setHeader('Cache-Control', token && !stale ? 'public, max-age=60' : 'no-store');
          if (failure) res.setHeader('Retry-After', '30');
          const testnet = key !== 'solana-mainnet' && !evmNetworks.some(n => n.key === key && n.mainnet);
          if (wantsGraphic) {
            if (!token) return send(failure?503:404,{error:'Graphic unavailable.'});
            const artwork = artworkRecord(token.metadata?.image,metadataStore,canonicalOrigin(),validCid);
            const cacheKey=JSON.stringify([key,token.address,token.symbol,token.name,token.quoteSymbol,token.complete,token.graduated,!!artwork,token.metadataURI]);
            const bytes=await graphic(cacheKey,{token,networkName:nets.get(key),testnet,artwork});
            if (!bytes) { res.setHeader('Cache-Control','no-store'); return send(503,{error:'Graphic busy. Retry shortly.'}); }
            res.writeHead(200,{'Content-Type':'image/png','Content-Length':bytes.length});
            return res.end(bytes);
          }
          res.writeHead(token ? 200 : failure ? 503 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
          return res.end(token ? renderTokenPage({ token, network: key, networkName: nets.get(key), origin: canonicalOrigin(), testnet, graphic: true })
            : failure ? renderTokenUnavailable({ origin: canonicalOrigin(), networkName: nets.get(key) }) : renderTokenNotFound({ origin: canonicalOrigin(), unknownNetwork: !nets.has(key) }));
        }
        function publicErrorCode(error){return String(error?.code??error?.name??'LOOKUP_FAILED').replace(/[^a-zA-Z0-9_]/g,'').slice(0,64)||'LOOKUP_FAILED';}
        // A month's airdrop payouts at an address of its own, so a shared link previews that payout's picture on X.
        const payoutRoute = url.pathname.match(/^\/payouts(?:\/(\d{4}-\d{2})(\/card\.png)?)?$/);
        if (payoutRoute) {
          const report = airdropPayouts(), month = report.months.find(m => m.month === payoutRoute[1]) ?? (payoutRoute[1] ? null : report.months[0] ?? null);
          if (payoutRoute[2]) {
            if (!month) return send(404, { error: 'No payouts for that month.' });
            const rows = report.payouts.filter(p => p.month === month.month), bytes = await payoutCard(JSON.stringify(month), { month, payouts: rows, origin: canonicalOrigin() });
            if (!bytes) { res.setHeader('Cache-Control', 'no-store'); return send(503, { error: 'Graphic busy. Retry shortly.' }); }
            res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': bytes.length, 'Cache-Control': 'public, max-age=300' });
            return res.end(bytes);
          }
          const page = siteHtml(staticAssets.html(await readFile(resolve(webRoot, 'index.html'), 'utf8')), { mode: evm.mode, names: siteNames() });
          // Not through sendCompressed: it keeps a page by address and size, and a new amount can have the same size.
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
          return res.end(payoutPageHtml(page, month, canonicalOrigin()));
        }
        const resource = resources.get(url.pathname);
        if (resource) {
          // App code changes with every deploy: unversioned URLs are revalidated, versioned ones (?v=<build>, which
          // index.html and every import use) are immutable because a deploy changes the build id.
          if (resource[1] === 'text/html') {
            const page = siteHtml(staticAssets.html(await readFile(resolve(webRoot, resource[0]), 'utf8')), { mode: evm.mode, names: siteNames() });
            return sendCompressed(req, res, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }, url.pathname === '/' ? homePage(page) : page);
          }
          const out = staticAssets.serve(url.pathname, url.searchParams.get('v'));
          return sendCompressed(req, res, { 'Content-Type': `${resource[1]}; charset=utf-8`, 'Cache-Control': out.immutable ? IMMUTABLE : 'no-cache' }, out.body);
        }
        if (url.pathname.startsWith('/assets/')) {
          // Older crawlers and cached documents may still request the original image URL.
          const path=evm.mode==='mainnet'&&url.pathname==='/assets/brand/og-image.png'
            ?'/assets/brand/og-image-mainnet.png':url.pathname;
          const file = resolve(assetRoot, '.' + decodeURIComponent(path.slice('/assets'.length)));
          const type = assetTypes[file.slice(file.lastIndexOf('.'))];
          if (!type || !file.startsWith(assetRoot) || !existsSync(file)) return send(404, { error: 'Not found.' });
          res.setHeader('Cache-Control', 'public, max-age=3600');
          res.writeHead(200, { 'Content-Type': type }); return res.end(await readFile(file));
        }
        if (url.pathname === '/favicon.ico') { res.writeHead(302, { Location: '/assets/brand/favicon-32.png' }); return res.end(); }
        return send(404, { error: 'Not found.' });
      }
      if (req.method === 'POST' && url.pathname === '/api/solana-rpc') return rpcProxy ? rpcProxy(req, res, send) : send(404, { error: 'Not found.' });
      // Discord's signed interactions (apps/bots/discord/bot.mjs): no CSRF token, the Ed25519 signature is the check.
      if (req.method === 'POST' && url.pathname === '/api/discord/interactions') return chatBots?.discord ? chatBots.discord.handle(req, res) : send(404, { error: 'Not found.' });
      if (req.method !== 'POST' || !url.pathname.startsWith('/api/')) return send(405, { error: 'Method not allowed.' });
      // On standby only reads that happen to be POSTs are served; anything that saves waits for the active server.
      if (!activeLease.isActive() && !STANDBY_POSTS.has(url.pathname)) return send(503, { error: 'Elpida is switching servers. Try again in a minute.' });
      if (req.headers['x-elpida-token'] !== csrf || req.headers['content-type'] !== 'application/json') return send(403, { error: 'Refresh this page before submitting.' });
      // A disabled route must not parse large bodies or spend the protected upload budget.
      // Token details are published only inside the launch transaction (never after), on every network.
      if(['/api/public/metadata/prepare','/api/public/metadata/save'].includes(url.pathname))return send(410,{error:'Token details are published only at launch, inside the launch transaction. They cannot be added afterwards.'});
      if(publicUrl&&url.pathname==='/api/metadata/publish')return send(410,{error:'Public metadata uploads must use the launch staging flow; retention is verified from the launch transaction.'});
      let uploadDigest;
      if(url.pathname==='/api/metadata/stage'){
        const client=String(req.headers.cookie??'').split(';').map(v=>v.trim()).find(v=>v.startsWith('elpida_upload='))?.slice(14)??'';
        uploadDigest=uploadAdmission.consume({id:req.headers['x-elpida-upload-id'],nonce:req.headers['x-elpida-upload-nonce'],client,transport:clientAddress(req)});
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of req) { size += chunk.length; if (size > (['/api/launch','/api/metadata/stage','/api/metadata/publish'].includes(url.pathname) ? MAX_METADATA_REQUEST_BYTES : 8192)) { send(413, { error: 'Request too large.' }); return; } chunks.push(chunk); }
      let body;
      const rawBody=Buffer.concat(chunks);if(uploadDigest&&keccak256(rawBody)!==uploadDigest)return send(403,{error:'Upload payload changed. Prepare it again; no launch was submitted.'});
      try { body = JSON.parse(rawBody.toString()); } catch { return send(400, { error: 'Invalid request.' }); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return send(400, { error: 'Invalid request.' });
      const action = url.pathname.slice('/api/'.length);
      if(action==='launchlab/creator-claim'){
        if(req.headers.origin!==(publicUrl??('http://'+req.headers.host)))return send(403,{error:'Unexpected signing origin.'});
        if(chatLimit(true))return send(429,{error:'Busy. Retry shortly.'});
        try{return send(200,await launchlabClaims.claim(body));}catch(error){return send(error.status??500,{error:error.status?error.message:'The claim could not be completed.'});}
      }
      if(action.startsWith('identity/')){
        const origin=publicUrl??('http://'+req.headers.host);
        if(req.headers.origin!==origin)return send(403,{error:'Unexpected signing origin.'});
        const op=action.slice(9), minute=Math.floor(Date.now()/60000);
        const bucket=(op==='names'||op==='status'?'read':op==='native'?'native':op==='activity'||op==='holdings'?'data':'write')+':'+clientAddress(req);
        if(profileLimits.size>4096)for(const [key,value] of profileLimits)if(value.minute!==minute)profileLimits.delete(key);
        let counter=profileLimits.get(bucket);
        if(!counter||counter.minute!==minute){
          if(profileLimits.size>8192)return send(429,{error:'Please retry shortly.'});
          counter={minute,count:0};profileLimits.set(bucket,counter);
        }
        if(++counter.count>(bucket.startsWith('read')?240:40))return send(429,{error:'Please retry in a minute.'});
        if(op==='native'||op==='activity'||op==='holdings'){
          const {network,wallet}=body;
          if(!profiles.networks.has(network)||typeof wallet!=='string'||wallet.length>48)throw Error('Invalid wallet or network.');
          const owner=thesisIdentity(network,wallet,wallet).author;
          if(op==='native')return send(200,await nativeBalance(profiles.networks.get(network),owner));
          return send(200,await walletData({op,network,owner,publicIndex,solanaIndex}));
        }
        const result=profiles.handle(op,body,origin);
        if(result.cookie){
          res.setHeader('Set-Cookie',`elpida_profile_x=${result.cookie}; HttpOnly; SameSite=Lax; Path=/api/rewards/x/callback; Max-Age=600${cookieSecurity}`);
          delete result.cookie;
        }
        return send(200,result);
      }
      if(action==='admin/session'){
        const isAllowed=async signer=>adminAddresses.includes(signer)||operatorAddresses([],await treasuries()).has(signer);
        try{const r=await adminAuth.signIn(body,isAllowed);res.setHeader('Set-Cookie',sessionCookie(r.token,{secure:!!publicUrl}));return send(200,{signedIn:true,address:r.address,expires:r.expires});}
        catch(error){return send(error.status??400,{error:error.message});}
      }
      if (action === 'admin/safe-wiring/sign') return safeWiringRequest(req, send, address => safeWiring.sign(address, body.signature, body.batch));
      if (action === 'admin/safe-wiring/prepare') return safeWiringRequest(req, send, address => safeWiring.prepare(address, body.batch));
      if (action === 'admin/safe-treasury/propose') return safeTreasuryRequest(req, send, address => safeTreasury.propose(address, body));
      if (action === 'admin/safe-treasury/sign') return safeTreasuryRequest(req, send, address => safeTreasury.sign(address, body.signature));
      if (action === 'admin/safe-treasury/cancel') return safeTreasuryRequest(req, send, safeTreasury.cancel);
      if (action === 'admin/safe-treasury/prepare') return safeTreasuryRequest(req, send, safeTreasury.prepare);
      // A wallet just confirmed a trade, launch or migration: index that network now instead of at the next tick, so
      // the trade reaches every open page within a second or two. Coalesced per network and capped; nothing is signed.
      if(action==='index-now'){
        const key=String(body.network??''),now=Date.now();
        if(Date.now()-nudgeWindow>=60000){nudgeWindow=now;nudges=0;}
        if(++nudges>120||now-(lastNudge.get(key)??0)<1000)return send(202,{queued:false});
        lastNudge.set(key,now);
        if(solanaIndex&&key===solanaNet.key)solanaTick?.();
        else if(publicIndex.entries.has(key))publicIndex.tick(key);
        else return send(404,{error:'Unknown network.'});
        return send(202,{queued:true});
      }
      if(action==='cash/quote'){try{return send(200,await cashQuotes.quote(body,clientAddress(req)));}catch(error){return send(error.status??502,{error:error.message});}}
      if(action==='solana-swap/execute'){try{return send(200,await solanaSwap.execute({signedTransaction:body.signedTransaction,requestId:body.requestId}));}catch(error){return send(error.status??502,{error:error.message,signature:error.signature??null});}}
      if(action==='swap/build'){try{return send(200,await swap.build({network:String(body.network??''),routeSummary:body.routeSummary,sender:String(body.sender??''),slippageBps:body.slippageBps,purpose:['first-buy','pair'].includes(body.purpose)?body.purpose:null}));}catch(error){return send(error.status??502,{error:error.message});}}
      if(action==='telemetry'){
        if(telemetryLimit(clientAddress(req)))return send(429,{error:'Too many events.'});
        try{const event=cleanEvent(body,{networks:new Set([...evmNetworks.map(n=>n.key),solanaNet.key,'local']),ownHost:siteHost});return send(202,siteAnalytics.record(event,{country:req.headers['cf-ipcountry'],userAgent:req.headers['user-agent']}));}
        catch(error){return send(error.status??400,{error:error.message});}
      }
      if(action==='admin/logout'){adminAuth.signOut(req.headers.cookie);res.setHeader('Set-Cookie',clearCookie({secure:!!publicUrl}));return send(200,{signedIn:false});}
      if(['chat/report/prepare','chat/report/save'].includes(action)){if(chatLimit(true))return send(429,{error:'Chat reporting is busy. Retry shortly.'});return send(200,action==='chat/report/prepare'?await chat.prepareReport(body):await chat.saveReport(body));}
      if(['chat/prepare','chat/save'].includes(action)){if(chatLimit(true))return send(429,{error:'Chat publishing is busy. Retry shortly.'});return send(200,action==='chat/prepare'?await chat.prepare(body):await chat.save(body));}
      if(['theses/prepare','theses/save'].includes(action)){if(Date.now()-terminalWindow>=60000){terminalWindow=Date.now();terminalCount=0;thesisCount=0;}if(++thesisCount>30)return send(429,{error:'Thesis publishing is busy. Retry in a minute.'});return send(200,action==='theses/prepare'?await theses.prepare(body):await theses.save(body));}
      if(action==='client-error'){if(Date.now()-diagnosticWindow>=60000){diagnosticWindow=Date.now();diagnosticCount=0;}if(++diagnosticCount>60)return send(429,{error:'Diagnostics request limit reached.'});const stage=String(body.stage??'unknown').replace(/[^a-zA-Z0-9_-]/g,'').slice(0,40),code=String(body.code??'UNKNOWN').replace(/[^a-zA-Z0-9_-]/g,'').slice(0,40),rpcMethod=/^eth_[a-zA-Z]{1,40}$/.test(body.rpcMethod??'')?body.rpcMethod:undefined,rpcCode=Number.isSafeInteger(body.rpcCode)?body.rpcCode:undefined;console.error(JSON.stringify({event:'client_error',requestId,stage,code,rpcMethod,rpcCode}));return send(200,{recorded:true,requestId});}
      if (action === 'circle/funding') {
        try { return send(200, await circle.execute(req.headers.authorization, body)); }
        catch (error) { return send(error.status ?? 502, { error: error.message }); }
      }
      if(['metadata/publish','metadata/stage'].includes(action)){
        if(Date.now()-metadataWindow>=60000){metadataWindow=Date.now();metadataCount=0;}
        if(++metadataCount>20)return send(429,{error:'Metadata upload limit reached. Wait a minute before retrying; no launch was submitted.'});
      }
      if(action==='metadata/publish'){if(publicUrl)return send(410,{error:'Public metadata uploads must use the launch staging flow; retention is verified from the launch transaction.'});return send(200,await metadataStore.publish(body,true));}
      if(action==='metadata/stage'){
        const net=evmNetworks.find(n=>n.key===body.network);
        // Solana launches write the staged IPFS URI into immutable Metaplex metadata (program D11 build).
        // Raydium LaunchLab launches (devnet and mainnet, 15 Dec 2026) do the same through LaunchLab's Metaplex metadata.
        const solana=body.network===solanaNet.key&&Boolean(solanaNet.deployment||solanaNet.launchlab);
        // Model 10 launchpads and V2 launchpads (the only kind on the mainnet site) take token details at launch.
        if(!solana&&(!net||!(isDexModel(net.shared?.model)||net.v2?.shared?.factory)))return send(400,{error:'On-chain launch metadata staging is unavailable on this network.'});
        const pinned=metadataStore.status().publicEnabled;
        // Mainnet tokens must point at publicly pinned IPFS content, never Elpida-hosted storage alone.
        if(((solana&&solanaNet.mainnet)||(!solana&&net.mainnet))&&!pinned)return send(503,{error:'Mainnet token details need public IPFS pinning. Configure PINATA_JWT on the server first; no launch was submitted.'});
        if(!pinned&&!durableStorage())return send(503,{error:'Configure public IPFS pinning or a persistent testnet data volume before launching with metadata.'});
        if (!body.brandingCrop) return send(400, { error: 'Upload and frame your token icon in the launch form before submitting. Refresh the page if needed.' });
        return send(200,{...(await metadataStore.publish(body,pinned,{provisional:true})),storage:pinned?'public-ipfs':'elpida-hosted',retention:'pending-chain-verification'});
      }
      if(action==='solana/vanity-mint')return send(200,vanity.reserve({wallet:String(body.wallet??''),address:clientAddress(req)}));
      if(action==='solana/vanity-sign')return send(200,vanity.sign({id:String(body.id??''),wallet:String(body.wallet??''),message:body.message}));
      if(action==='v2-identity/challenge')return send(200,await v2Identities.challenge(body));
      if(action==='v2-identity/verify-domain')return send(200,await v2Identities.verifyDomain(body));
      if(action==='v2-identity/verify-github')return send(200,await v2Identities.verifyGithub(body));
      if(action==='v2-identity/x-start'){const result=v2Identities.startX(body);res.setHeader('Set-Cookie',`elpida_x=${result.cookie}; HttpOnly; SameSite=Lax; Path=/api/rewards/x/callback; Max-Age=600${cookieSecurity}`);return send(200,{url:result.url});}
      if(action==='reward-x-start'){const result=await runtime.transact(action,body);res.setHeader('Set-Cookie',`elpida_x=${result.cookie}; HttpOnly; SameSite=Lax; Path=/api/rewards/x/callback; Max-Age=600${cookieSecurity}`);return send(200,{url:result.url});}
      if (action === 'quote') return send(200, await runtime.getQuote(body));
      if (action === 'conversion-quote') return send(200, await runtime.getConversionQuote(body));
      if (action === 'convert-usdc') return send(200, await runtime.transact(action,body));
      if (!['launch', 'buy', 'sell', 'withdraw', 'graduate', 'reopen', 'reward-claim', 'reward-challenge', 'reward-verify', 'reward-process', 'reward-stock-faucet'].includes(action)) return send(404, { error: 'Action not found.' });
      return send(200, await runtime.transact(action, body));
    } catch (error) {
      const message = error.reason ?? error.shortMessage ?? error.message ?? 'Request failed.';
      console.error(JSON.stringify({event:'request_error',requestId,code:String(error.code??error.name??'UNKNOWN').replace(/[^a-zA-Z0-9_-]/g,'').slice(0,40),reason:error.reason?'Contract reverted':'Request rejected'}));
      return send(error.code==='METADATA_QUOTA'?503:[400,403,429].includes(error.status)?error.status:400, { error: String(message).slice(0, 250) });
    }
  });
  const rewardTimer=port===0?null:setInterval(()=>runtime.transact('reward-process',{}).catch(()=>{}),30000);rewardTimer?.unref();
  await new Promise((done, reject) => { server.once('error', reject); server.listen(port, host, done); });
  bootPhase('listening');
  return { url: `http://localhost:${server.address().port}`, runtime, publicIndex, tradeFeed, vanity, async close() {await chatBots?.close();await activeLease.stop();weeklyCopy?.stop();solanaTick=null;clearInterval(solanaTimer);clearInterval(launchlabTimer);launchlabKeeper?.db?.close?.();v2Rewards.stop();coinbaseStocks.stop?.();ondoStatus.stop?.();await elysiumRelay.close();await v2Keeper.close();solanaRewards?.stop();await solanaV2Keeper.close();await buybackKeeper.close();await flywheelKeeper.close();stockCatalog.close?.();tradeFeed.close();vanity.stop();clearInterval(priceTimer);clearInterval(rewardTimer);clearInterval(operationsTimer);clearInterval(memoryTimer);clearTimeout(priceHistoryStart);clearInterval(priceHistoryTimer);clearTimeout(homeCardsStart);clearInterval(homeCardsTimer);try{priceHistory.close();}catch{};try{solanaIndex?.close();}catch{} await new Promise(done => server.close(done));await backupRunner.close();await creatorFeeTotals.close(); await graduationKeeper.close(); await feedRelay.close(); await publicIndex.close();uploadAdmission.close();theses.close();chat.close();profiles.close();siteAnalytics.close();await runtime.close(); } };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log('Starting Elpida API, private simulation and public chain indexer…');
  const guard = productionGuard({ env: process.env, solana: solanaConfig(), evm });
  for (const s of evm.skipped) console.log(JSON.stringify({ event: 'mainnet_network_skipped', network: s.key, reason: s.reason }));
  if (guard.mainnet) console.log(formatGuardReport(guard));
  if (!guard.ok) { console.error('Refusing to start: fix the errors above (see docs/PRODUCTION_GUARD.md).'); process.exit(1); }
  let app;
  try { app = await startServer(); }
  catch (error) {
    if (error.code !== 'EADDRINUSE') throw error;
    const port = process.env.PORT ?? 3000;
    console.error(`\nPort ${port} is already in use, probably by another Elpida server.`);
    console.error(`Open http://localhost:${port}, stop the other server, or pick another port:`);
    console.error(`  PowerShell:  $env:PORT=${Number(port) + 1}; npm.cmd run dev`);
    console.error(`  bash:        PORT=${Number(port) + 1} npm run dev\n`);
    process.exit(1);
  }
  console.log(`Elpida is ready: ${app.url}`);
  console.log('Simulation state is journaled to the data directory and replayed on restart. Public token history is indexed from chain and stored in SQLite.');
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => { await app.close(); process.exit(0); });
}
