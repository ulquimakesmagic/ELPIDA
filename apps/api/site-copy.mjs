// The site template has production social cards and testnet safety notices. Give each deployment mode its own
// metadata. The mainnet site (ELPIDA_MODE=mainnet) replaces the network notices before any script
// runs, so search engines, link previews and visitors without JavaScript never read "testnet" on the mainnet site.
// app.mjs sets the same notes again once the page loads.
import { MAINNET_OG_IMAGE_PATH, OG_IMAGE_PATH, SPLIT } from '../../packages/core/seo.mjs';

// Match both the unversioned sitemap URL and fingerprinted Open Graph/Twitter tags.
function mainnetPreview(html) {
  return html.replace(/\/assets\/brand\/og-image(?:-mainnet)?\.png(?:\?v=[\w.-]+)?/g, MAINNET_OG_IMAGE_PATH);
}

/** V2.3, the only launchpad on every mainnet (23 November 2026): 50% traders / 30% creator / 20% Elpida. */
export const MAINNET_SPLIT = '50% to a monthly USDC airdrop for traders, 30% to the creator and 20% to the Elpida treasury';

/** Chain names as a sentence: 'Base', 'Base and Solana', 'Base, BNB Chain and Solana'. */
export const joinNames = names => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

/** index.html with the network wording for `mode`. `names`: the mainnet chain names, for example ['Base']. */
export function siteHtml(html, { mode, names = [] } = {}) {
  if (mode !== 'mainnet') return html.replaceAll('Trade across chains on Elpida.', 'Live on public testnets.')
    .replaceAll(MAINNET_OG_IMAGE_PATH, OG_IMAGE_PATH);
  const where = names.length ? joinNames(names) : 'a supported';
  const swaps = [
    ['Elpida runs on a local simulation and public testnets.', `Elpida is live on ${where} mainnet.`],
    ['Trade across chains on Elpida.', `Live on ${where} mainnet.`],
    ['Live on public testnets.', `Live on ${where} mainnet.`],
    ['Currently running on public testnets.', `Live on ${where} mainnet.`],
    ['Elpida currently runs on a local simulation and public testnets only. No mainnet launch is available.', `Elpida runs on ${where} mainnet with real funds.`],
    // The mainnet footer carries no notice (Malik, 20 Nov): it is on How it works (#how-network-note).
    ['<span id="footer-note">Prototype on test networks. Test tokens have no monetary value.</span>', '<span id="footer-note" hidden></span>'],
    // 18 Dec 2026: the How it works step still described the V1 curve and its 50/50 split on the mainnet site.
    ['The price comes from a virtual bonding curve. It is not a funded pool at launch: purchases build a trading reserve, and sales are paid from that reserve. Each trade pays a 1.25% fee, split equally between Elpida and the creator.',
      `The price follows a fixed curve inside the token's own Uniswap v4 pool. Each trade pays the fee the creator set at launch: ${MAINNET_SPLIT}.`],
    // Mainnet launches are V2 only: liquidity sits in a Uniswap v4 pool from launch and graduates in that same pool.
    ['When the curve sells out, its trading reserve and the remaining tokens open a DEX pool at the final curve price: Uniswap v3 on Base Sepolia and the local DEX simulation. Other EVM testnets use a locked test pool. Existing Solana tokens use PumpSwap. That liquidity is locked permanently.',
      'Every token trades in its own Uniswap v4 pool from the first block. At five times its starting market cap it graduates in that same pool: what the sale raised becomes permanent liquidity that nobody can withdraw.'],
  ];
  return swaps.reduce((page, [from, to]) => page.split(from).join(to), mainnetPreview(html));
}

/**
 * The /learn guides, the FAQ (page and JSON-LD) and llms.txt with the network wording for `mode`. Exact sentence swaps,
 * kept free of quotes and apostrophes so the HTML-escaped and JSON copies match alike.
 */
export function seoText(text, { mode, names = [] } = {}) {
  if (mode !== 'mainnet') return text;
  const where = names.length ? joinNames(names) : 'a supported';
  const swaps = [
    ['Elpida currently runs on public testnets: Base Sepolia, Ethereum Sepolia, BNB Chain Testnet, Robinhood Chain Testnet and Solana Devnet. Mainnet is not open to the public.', `Elpida runs on ${where} mainnet. More chains follow as each gets its own deployment and checks.`],
    ['No. Elpida is in testnet. Its contracts have not had an independent audit. Do not treat any testnet token as having value, and do not send funds you cannot afford to lose to any contract that has not been audited.', `Yes, on ${where} mainnet. The contracts are open source. The Docs page links to each chain explorer. Only trade what you can afford to lose.`],
    [' On testnets the amounts use test funds.', ''],
    [' On testnets the sizes are scaled down with the same shape.', ''],
    ['Only as test assets on testnets.', 'Yes. Approved tokenized stocks can be a trading pair: stocks issued by Coinbase on Base, Ondo Global Markets stocks on BNB Chain and Ethereum, and Robinhood stock tokens on Robinhood Chain. Each is priced by a Chainlink feed. Stock pairs are not available to US persons.'],
    // 24 November 2026: the V2.3 split, no Solana on the mainnet site, stocks live.
    [SPLIT, MAINNET_SPLIT],
    ['every trading fee is shared between the creator, traders, holders, a buy-and-burn flywheel and the protocol', 'every trading fee is shared between traders, the creator and the protocol'],
    ['every fee shared with creators, traders and holders', 'every fee shared with traders and creators'],
    ['how every fee is shared five ways', 'how every fee is shared three ways'],
    ['Tokenized stocks are test assets only. Their issuers', 'Tokenized stocks are issued by third parties. Their issuers'],
    [' On Solana, SOL pairs move to a Raydium CPMM pool and other pairs to PumpSwap, with the liquidity locked in a program-controlled account.', ''],
    [' On Solana the graduated position is locked in a program account.', ''],
    ['On EVM networks the pool', 'The pool'],
    [', and on Solana graduated tokens move to Raydium or PumpSwap', ''],
    ['<tr><th scope="row">Solana after graduation</th><td>SOL pairs trade in a Raydium CPMM pool (its own 1% fee tier); other pairs in PumpSwap. Fees earned by the locked position are harvested and shared the same way.</td></tr>', ''],
    ['What about test tokens launched before V2?', 'Do fees continue after graduation?'],
    ['They keep the rules they launched with: an earlier curve that graduates into a locked pool and a fee split between the protocol and the creator. Each token page says which model the token uses.',
      'Yes. Graduation happens inside the same Uniswap v4 pool, so every trade keeps paying the fee the creator chose, shared the same way, for good. There is no migration to another pool.'],
    ['Elpida currently runs on public testnets.', `Elpida runs on ${where} mainnet.`],
    ['Elpida currently runs on testnets.', `Elpida runs on ${where} mainnet.`],
    ['Launch a token on testnet', 'Launch a token'],
    ['Elpida runs on a local simulation and public testnets, its contracts are not audited, and nothing here is financial advice.', `Elpida runs on ${where} mainnet, and nothing here is financial advice.`],
    ['Choose where the token lives (Base Sepolia, Ethereum Sepolia, BNB Chain Testnet, Robinhood Chain Testnet and Solana Devnet)', `Choose where the token lives (${where})`],
    ['Elpida runs on Base Sepolia, Ethereum Sepolia, BNB Chain Testnet, Robinhood Chain Testnet and Solana Devnet.', `Elpida runs on ${where} mainnet.`],
    ['Elpida is in testnet and its contracts have not had an independent audit.', 'The contracts are open source. The Docs page lists the deployed addresses and their explorer links.'],
    ['Currently running on public testnets.', `Live on ${where} mainnet.`],
    ['It is in testnet; its contracts are not audited', 'It runs on mainnet with real funds'],
  ];
  return swaps.reduce((out, [from, to]) => out.split(from).join(to), mainnetPreview(text));
}
