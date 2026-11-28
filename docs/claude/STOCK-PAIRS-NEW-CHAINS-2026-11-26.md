# Tokenized stock pairs on the new chains — decided 26 Nov 2026

Public-repo copy of the Claude Project note. Companion to `HANDOFF-2026-11-26.md`.

**Rollout scope updated 28 November 2026.** HyperEVM is the only network in this rollout planned for tokenized stock pairs. The HyperEVM candidate list covers 35 Ondo addresses checked against issuer metadata and the shared compliance contract.

Elysium, Arcium, Arbitrum One and Arc are outside this stock-pair rollout. The Elysium xStocks candidate list records prior research.

## Availability (checked 26 Nov)

| Chain | Stocks | Notes |
|---|---|---|
| HyperEVM | Ondo, since 11 May 2026 | Bridged from Ethereum and BNB Chain via the Ondo Bridge (LayerZero OFT); 35 stocks/ETFs (SPYon, QQQon, NVDAon, TSLAon…); used by Felix and Melt; the bridge has an Ondo emergency pause. |
| Elysium | xStocks (Backed) via Enso | No Ondo or Ondo Bridge on Elysium. A competing Uniswap v4 launchpad (Volta) already operates there. |
| Arbitrum One | No Ondo | Other issuers exist (Robinhood's EU stock tokens). |
| Arc | None found | — |

## Order and gates

1. Deploy the chain's V2.3 launchpad with the native HYPE pair; pass a public launch, buy and sell.
2. Rehearse a HyperEVM stock pair on a fork to prove contract custody and transfers (factory, hook, PoolManager,
   router can hold and move the tokens under the issuer's compliance rules); a usable HYPE → stock first-buy route
   (#402 found no HyperSwap quote for NVDAon/SPYon/TSLAon at the sampled routes — needs liquidity or another route);
   a USD price per stock (Chainlink → RedStone/Pyth → `ElpidaOndoStockFeed`-style adapter; otherwise list unpriced, as on
   Robinhood Chain #309 — never invent prices); issuer eligibility and the existing US-person region block; full suite;
   Malik's Safe approval (`approvedQuotes`).
3. Submit `config/stocks/hyperevm-mainnet.json` in a PR for Malik's Safe approval.

## Reuse the existing stock-pair code

`packages/core/stock-list.mjs`, `stock-catalog.mjs`, `stock-prices.mjs`, `ondo-assets.mjs`, `ondo-market.mjs`,
`ondo-valuation.mjs`, `tokenized-equity.mjs`, `pairs.mjs`; `scripts/stock-list.mjs`; `config/stocks/` and
`config/stocks/candidates/`; `config/tokenized-equity-registry.json`. `docs/HUMAN_ACTIONS.md` sections: Ondo stocks
per EVM chain (18 Nov), Ondo on Ethereum (13 Nov), Ondo on BNB price adapters (13 Nov), Robinhood stock tokens (24 Nov),
stock-pair region block (19 Nov).
