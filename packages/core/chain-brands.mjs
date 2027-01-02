// How each chain looks everywhere Elpida shows one: the one list the site's chain pickers, filters and analytics, the
// payout picture and the bot's artwork script read. Keyed by the first part of a network key (base-mainnet -> base).
// Browser-safe; served as /chain-brands.mjs. Which chains are live comes from the server's network list, not from here:
// tests/chain-brands.test.mjs fails when a live chain has no entry, so a new chain cannot ship half-dressed.
//
// `icon`: file in apps/web/assets/chains. `fit`: how the logo sits in a round slot: 'cover' (artwork fills it), 'glyph'
// (a tall mark that needs room and its own backing) or 'mark' (the default). `short`: the label where space is tight.
export const CHAIN_BRANDS = Object.freeze({
  solana: Object.freeze({ icon: 'solana.svg', fit: 'glyph' }),
  bnb: Object.freeze({ icon: 'bnb.svg', fit: 'mark', short: 'BNB' }),
  base: Object.freeze({ icon: 'base.png', fit: 'cover' }),
  ethereum: Object.freeze({ icon: 'ethereum.png', fit: 'glyph' }),
  robinhood: Object.freeze({ icon: 'robinhood.png', fit: 'cover', short: 'Robinhood' }),
  arbitrum: Object.freeze({ icon: 'arbitrum-one.svg', fit: 'mark', short: 'Arbitrum' }),
  hyperevm: Object.freeze({ icon: 'hyperevm.svg', fit: 'cover' }),
  elysium: Object.freeze({ icon: 'elysium.svg', fit: 'cover' }),
  xlayer: Object.freeze({ icon: 'xlayer.svg', fit: 'mark' }),
  ink: Object.freeze({ icon: 'ink.svg', fit: 'mark' }),
});

/** 'base' for base-mainnet, base-sepolia or base-mainnet-v23. */
export const chainFamily = key => String(key ?? '').split('-')[0];
/** The chain's entry, or null for one without artwork (the local simulation). */
export const chainBrand = key => (Object.hasOwn(CHAIN_BRANDS, chainFamily(key)) ? CHAIN_BRANDS[chainFamily(key)] : null);
/** The label for a filter chip: the short name when there is one, else the network's own. */
export const chainShortName = net => (net?.mainnet && chainBrand(net.key)?.short) || net?.name || '';

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
/** 'Eight chains', 'One chain': a count that starts a sentence. */
export const chainCountText = n => `${WORDS[n] ?? n} ${n === 1 ? 'chain' : 'chains'}`;
