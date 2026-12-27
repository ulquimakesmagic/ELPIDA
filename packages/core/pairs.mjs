// Trading pairs, the same four kinds on every chain:
//   native  the chain's own coin (ETH, BNB, SOL…), the default
//   usdc    verified USDC, with a deployed migration configuration
//   xstock  a tokenized stock (xStocks); on test networks a clearly labelled simulated stock
//   token   another approved token, for example a graduated Elpida token
// Creation fees support oracle-priced native currency or verified USDC. Network gas remains native.
// A network offers a kind when its launchpad has at least one approved asset of that kind. The web app
// shows all four everywhere and explains why a kind is unavailable on a given network.

export const PAIR_KINDS = ['native', 'usdc', 'xstock', 'token'];

/**
 * USD reference for a token's quote asset, used to show prices, liquidity and market caps in dollars.
 * Native pairs use the chain's oracle price (`nativeReference`). USDC pairs are valued at $1 per USDC:
 * an explicit parity assumption, labelled as such, not an oracle reading. Other kinds keep whatever
 * reference they already carry; labelled test assets on test networks fall back to the price their approval implies.
 */
export const USDC_PARITY_SOURCE = 'USDC valued at $1 (assumed parity)';
export function usdReferenceFor(token, nativeReference, now = Math.floor(Date.now() / 1000)) {
  if (token?.pair === 'native') return nativeReference ?? null;
  if (token?.pair === 'usdc') return { status: 'fresh', usd: 1, updatedAt: now, maxAge: Number.MAX_SAFE_INTEGER, source: USDC_PARITY_SOURCE };
  // Only the explicitly simulated issuer on public test networks supplies this reference.
  // Never promote test issuer data into a live stock valuation.
  const stock=token?.stock;
  if(token?.pair==='xstock'&&['ethereum-sepolia','base-sepolia','bnb-testnet','robinhood-testnet'].includes(token.network)&&stock?.provider==='ondo-test'){
    // A simulated price is a test parameter, not market data, so its age does not blank the dollar values on screen
    // (5 November 2026: STKTEST showed "USD unavailable" once the test feed had not been set for five days). The source
    // says when it was last set. The graduation gate still checks the on-chain feed's freshness itself.
    const usd=Number(stock.price),updatedAt=Number(stock.updatedAt),age=now-updatedAt;
    // Paused or in a corporate action, the stock still has its last price: shown, never traded on (the gates check).
    if(!Number.isFinite(usd)||usd<=0||!Number.isFinite(updatedAt)||age<-300)return testPairReference(token,now);
    if(age<=172800)return {status:'fresh',usd,updatedAt:Math.min(now,updatedAt),maxAge:172800,source:'Simulated test-stock USD feed (no monetary value)',feed:stock.feed};
    return {status:'fresh',usd,updatedAt:now,maxAge:172800,source:`Simulated test-stock USD feed, last set ${new Date(updatedAt*1000).toISOString().slice(0,16).replace('T',' ')} UTC (no monetary value)`,feed:stock.feed};
  }
  if(token?.usdReference)return token.usdReference;
  return testPairReference(token,now);
}

/** The test networks (and the local simulation), where test pair assets carry an implied test price. */
const TEST_NETWORKS=['ethereum-sepolia','base-sepolia','bnb-testnet','robinhood-testnet','local'];
/**
 * A labelled test asset with no market (TEST-MEME, TEST-STOCK, an Ondo-style stand-in whose feed is unset) is valued at
 * the price its pair approval implies: the launchpad's $50 test starting FDV over the asset's starting FDV in units
 * (TEST-MEME: $50 / 500,000), or the stand-in's round test price. Test networks only; the source says so.
 */
export function testPairReference(token,now=Math.floor(Date.now()/1000)){
  if(!['token','xstock'].includes(token?.pair)||!TEST_NETWORKS.includes(token.network??'local'))return null;
  const t=EVM_TEST_PAIRS.find(p=>p.symbol===token.quoteSymbol);
  if(!t)return null;
  const usd=t.ondo?Number(t.ondo.price):TEST_PAIR_START_FDV_USD/Number(t.startFdv);
  if(!(usd>0))return null;
  return {status:'fresh',usd,updatedAt:now,maxAge:Number.MAX_SAFE_INTEGER,source:t.ondo?`${t.symbol} round test price (no monetary value)`:`Test price implied by the ${t.symbol} pair: $${TEST_PAIR_START_FDV_USD} starting FDV / ${Number(t.startFdv).toLocaleString('en-US')} ${t.symbol} (no monetary value)`};
}
/** The test launchpads' starting FDV in dollars (curve-model.mjs TESTNET_START_FDV_USD). */
const TEST_PAIR_START_FDV_USD=50;

export const PAIR_INFO = {
  native: { title: 'Native coin', glyph: 'coins', note: symbol => `Buyers pay in ${symbol}.` },
  usdc: { title: 'USDC', glyph: 'coins', note: () => 'Buyers pay in USDC.' },
  xstock: { title: 'Tokenized stock', glyph: 'chart-candlestick', note: () => 'Buyers pay in a tokenized stock. Choose it below.' },
  token: { title: 'Paired token', glyph: 'layers', note: () => 'Buyers pay in another approved token.' },
};

/**
 * Why a kind is unavailable on a chain even though it is part of the structure. On Solana, xStocks carry an issuer
 * permanent delegate the program refuses as a quote; Ondo's stocks (pause, freeze, transfer-hook authority) are
 * accepted and complete into the program's own locked pool (docs/SOLANA_STOCK_PAIRING.md).
 */
// New Solana launches pair with SOL (graduating to Raydium, decided 1 November 2026) or with a tokenized stock the
// operator panel approved (completing into Elpida's own locked pool, decided 4 November 2026; the devnet program runs it
// since 5 November). Tokens already launched on USDC or token pairs keep trading on their PumpSwap pools.
const SOL_ONLY = 'New Solana launches pair with SOL (graduating to Raydium) or an approved tokenized stock. Tokens already launched on other pairs keep trading on PumpSwap.';
export const SOLANA_LAUNCH_KINDS = Object.freeze(['native', 'xstock']);
export const PAIR_LIMITS = {
  solana: { usdc: SOL_ONLY, token: SOL_ONLY },
};

/**
 * Mainnet chains where new launches may not pair with, or reward holders in, a tokenized stock (Malik, 16 November
 * 2026). Keyed by chain id. Base: neither Ondo (docs.ondo.finance/addresses) nor xStocks issues there, so stock pairing
 * stays out of the launch flow until a provider is chosen and verified. The code stays; only the launch flow hides it.
 * Testnets (Base Sepolia's labelled test stocks) are unaffected.
 */
// Base came off this list on 16 November 2026: the ten Coinbase Tokenized Stocks launched, traded and graduated in a
// fork rehearsal (docs/evidence/base-coinbase-stock-rehearsal-2026-11-16.json). A stock still needs its registry
// capabilities switched on and the Safe's approval before it can be a pair.
export const STOCK_PAIRS_OFF = Object.freeze({
  42161: 'Arbitrum One supports native and USDC pairs.',
  99901: 'Elysium supports native and USDC pairs.',
  196: 'X Layer supports native and USDC pairs.',
  57073: 'Ink supports native and USDC pairs.',
});
/** Why new stock-paired launches are off on this chain id, or null when they are allowed. */
export function stockPairsOff(chainId) { return STOCK_PAIRS_OFF[Number(chainId)] ?? null; }

/**
 * Regions where tokenized-stock pairs are not offered (issuer eligibility rules; Ondo, 19 November 2026: "geofencing
 * prohibited regions such as the US"). Two-letter codes from Cloudflare's CF-IPCountry header. The US and its
 * territories, Canada, comprehensively sanctioned countries, and Tor exits (T1, location unknown). The issuer's
 * published rules prevail; ELPIDA_STOCK_BLOCKED_COUNTRIES (comma list) replaces this list on the server.
 */
// Ondo's prohibited jurisdictions (docs.ondo.finance/ondo-global-markets/eligibility, read 18 December 2026) add
// Afghanistan, Libya, Myanmar, Somalia, South Sudan, Sudan and Venezuela. Crimea and the occupied regions of Ukraine are
// prohibited too, but CF-IPCountry reports them as UA, so they cannot be told apart and the Terms cover them.
export const STOCK_BLOCKED_COUNTRIES = Object.freeze(['US', 'PR', 'GU', 'VI', 'AS', 'MP', 'UM', 'CA', 'CU', 'IR', 'KP', 'SY', 'RU', 'BY',
  'AF', 'LY', 'MM', 'SO', 'SS', 'SD', 'VE', 'T1']);
export const STOCK_REGION_REASON = 'Tokenized stock pairs are not available in your region (Terms, “Tokenized stock pairs”).';
/** Server side: whether a visitor from `country` may use stock pairs. `blocked` overrides the default list. */
export function stockRegionStatus(country, blocked = STOCK_BLOCKED_COUNTRIES) {
  const code = /^[A-Za-z][A-Za-z0-9]$/.test(String(country ?? '').trim()) ? String(country).trim().toUpperCase() : null;
  const off = code != null && blocked.includes(code);
  return { allowed: !off, reason: off ? STOCK_REGION_REASON : null };
}
/** Parses ELPIDA_STOCK_BLOCKED_COUNTRIES; null (use the default) when unset or empty. */
export function blockedCountriesFrom(value) {
  const list = String(value ?? '').split(',').map(c => c.trim().toUpperCase()).filter(c => /^[A-Z][A-Z0-9]$/.test(c));
  return list.length ? list : null;
}
let regionReason = null;
/** Browser side: set once from /api/config (stockRegion). Anything other than an explicit allow keeps the last value. */
export function setStockRegion(status) { if (status && typeof status.allowed === 'boolean') regionReason = status.allowed ? null : (status.reason || STOCK_REGION_REASON); }
/** Why this visitor may not open or buy into a stock pair, or null. */
export function stockRegionOff() { return regionReason; }
/** Why a new stock pair is off for this visitor on this chain: the chain rule first, then the region. */
export function stockPairsBlocked(chainId) { return stockPairsOff(chainId) ?? regionReason; }

/**
 * Designated tokenized-stock provider per network (mainnet and test keys). One provider each; there is no
 * fallback to another. Live capabilities are tracked in config/tokenized-equity-registry.json and are off
 * until verified. Display names only; nothing here implies a partnership.
 */
export const EQUITY_PROVIDERS = {
  ethereum: 'xStocks', 'ethereum-sepolia': 'xStocks', 'solana-mainnet': 'Ondo Global Markets', 'solana-devnet': 'Ondo Global Markets', 'solana-localnet': 'Ondo Global Markets',
  'robinhood-testnet': 'Robinhood Stock Tokens', 'bnb-testnet': 'Binance bStocks', 'base-sepolia': 'Coinbase Tokenized Stocks',
};

/**
 * Issuer-risk text shown before a live (non-test) tokenized stock is used as a trading pair. Every sentence is
 * backed by the provider's own documentation or by the local fork checks recorded in docs/TOKENIZED_EQUITY.md.
 * Providers we have not verified get the generic text only; nothing is invented for them.
 */
const GENERIC_ISSUER_NOTICE = 'This is a tokenized stock issued and controlled by its provider, not by Elpida. The provider can restrict, pause or change it, and eligibility rules apply, including exclusions for US persons. Elpida cannot reverse an issuer action.';
export const ISSUER_NOTICES = {
  'Robinhood Stock Tokens': 'Robinhood can block any account, pause a token, burn tokens from any account and upgrade every token at once. In our fork tests a block on a curve or pool stopped all buys and sells until the issuer unblocked it, and a burn from a curve would leave it short of funds.',
  'Coinbase Tokenized Stocks': 'Coinbase sets transfer policies and can pause these tokens; a transfer to a blocked address fails. A policy change could stop a curve or pool from trading until it is reversed.',
  xStocks: 'xStocks are issued by Backed Finance and can be paused around corporate actions such as dividends and splits. On Solana the mint carries an issuer permanent delegate, which some pools refuse.',
};
export function issuerNotice(provider) {
  const specific = ISSUER_NOTICES[provider];
  return specific ? `${specific} ${GENERIC_ISSUER_NOTICE}` : GENERIC_ISSUER_NOTICE;
}

/**
 * Solana pair templates for a cluster. `native` is that cluster's entry in config/native-pricing.json
 * (launchFee in SOL, startFdv / endFdv in SOL). Test networks add a labelled test paired token, minted
 * only by the program's faucet PDA; its curve is sized in that token, its creation fee is still SOL.
 */
export function solanaPairTemplates(native, { test = false, usdcMint = null, usdcStartFdv = '5000', stocks = false } = {}) {
  const sol = { kind: 'native', key: 'sol', symbol: 'SOL', name: 'SOL (wrapped automatically)', decimals: 9, wsol: true, startFdv: native.startFdv, endFdv: native.endFdv, launchFee: native.launchFee, testSized: !!native.testSized };
  const pairs = [sol];
  if (usdcMint) pairs.push({ kind: 'usdc', key: 'usdc', symbol: 'USDC', name: test ? 'Circle test USDC (no value)' : 'USDC', mint: usdcMint, decimals: 6, startFdv: usdcStartFdv, endFdv: String(Number(usdcStartFdv)*10), launchFee: native.launchFee, testSized: !!test });
  if (test) pairs.push({ kind: 'token', key: 'test-meme', symbol: 'TEST-MEME', name: 'Elpida test paired token (no value)', decimals: 6, startFdv: '500000', endFdv: '5000000', launchFee: native.launchFee, faucet: '6000000' });
  // Solana stock pairing (decided 4 November 2026): a devnet stand-in shaped exactly like Ondo's TSLAon (Token-2022,
  // 9 decimals, pause, freeze, transfer-hook authority, confidential transfers, scaled UI amount). Its curve completes
  // into the program's own locked pool. Only with the upgraded program (`npm run solana:deploy -- --stock-pairs`).
  if (test && stocks) pairs.push({ kind: 'xstock', key: 'test-ondo-tsla', symbol: 'tTSLAon', name: 'Elpida test Ondo-style TSLA stock (no value)', decimals: 9, ondoStandIn: true, startFdv: '50', endFdv: '500', launchFee: native.launchFee, faucet: '25' });
  return pairs;
}

/** EVM test-network paired assets the treasury can deploy and approve from the browser (DEX launchpads). */
export const EVM_TEST_PAIRS = [
  { kind: 'xstock', key: 'test-stock', symbol: 'TEST-STOCK', name: 'Elpida test stock (simulated xStock, no value)', decimals: 18, startFdv: '20', faucet: '250' },
  { kind: 'token', key: 'test-meme', symbol: 'TEST-MEME', name: 'Elpida test paired token (no value)', decimals: 18, startFdv: '500000', faucet: '6000000' },
  // An Ondo-style test stock (contracts/evm/testnet/ElpidaTestOndoStock.sol): issuer pause, blocklist and a test
  // total-return price feed, so the stock gate can be rehearsed end to end. Not an Ondo token; no value.
  { kind: 'xstock', key: 'test-ondo-nvda', symbol: 'tNVDAon', name: 'Elpida test Ondo-style NVDA stock (no value)', decimals: 18, startFdv: '20', faucet: '25',
    ondo: { feed: 'tNVDAon / USD (test total-return)', price: '180' } },
  // More Ondo-style stand-ins (2 November 2026), so the stock dropdown can be tried with several stocks. Same contracts
  // and controls as tNVDAon; prices are round test values near the real stocks', posted by the treasury afterwards.
  { kind: 'xstock', key: 'test-ondo-tsla', symbol: 'tTSLAon', name: 'Elpida test Ondo-style TSLA stock (no value)', decimals: 18, startFdv: '20', faucet: '25',
    ondo: { feed: 'tTSLAon / USD (test total-return)', price: '410' } },
  { kind: 'xstock', key: 'test-ondo-spy', symbol: 'tSPYon', name: 'Elpida test Ondo-style SPY ETF (no value)', decimals: 18, startFdv: '20', faucet: '25',
    ondo: { feed: 'tSPYon / USD (test total-return)', price: '765' } },
  { kind: 'xstock', key: 'test-ondo-qqq', symbol: 'tQQQon', name: 'Elpida test Ondo-style QQQ ETF (no value)', decimals: 18, startFdv: '20', faucet: '25',
    ondo: { feed: 'tQQQon / USD (test total-return)', price: '695' } },
  { kind: 'xstock', key: 'test-ondo-aapl', symbol: 'tAAPLon', name: 'Elpida test Ondo-style AAPL stock (no value)', decimals: 18, startFdv: '20', faucet: '25',
    ondo: { feed: 'tAAPLon / USD (test total-return)', price: '340' } },
];
