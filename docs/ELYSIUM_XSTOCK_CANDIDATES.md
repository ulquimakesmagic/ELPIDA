# Elysium and Arbitrum One xStocks candidates

Elysium and Arbitrum One are under review for stock launch pairs as of 29 November 2026. The active Elysium and Arbitrum launch menus offer native and USDC pairs.

## Elysium

[Enso announced xStocks support on Elysium](https://blog.enso.build/enso-is-live-on-elysium/). The candidate file records 326 bridged ERC-20 contracts found in the [Elysium explorer](https://elysiumexplore.com/tokens?pad=bridged) and matched to [Backed's public asset registry](https://api.xstocks.fi/api/v2/public/assets). Each Elysium token pointed to Backed's published HyperEVM `wrapperAddressV2`, and that wrapper's `asset()` matched the registry's underlying HyperEVM xStock. Both canonical gateway contracts agreed on the Elysium address. The gateway, name, symbol, decimals and supply checks used Elysium block `11248020` and HyperEVM block `52333139` on 26 November 2026.

Five candidates had nonzero supply at that block (`wMUx`, `wNVDAx`, `wQQQx`, `wSKHYx`, `wSPYx`). The supply snapshot measures tokens minted and does not establish swap depth. The explorer also showed a funded `wSPCXx`, which was excluded because Backed's registry did not publish a HyperEVM `wrapperAddressV2` for it.

Prices remain unset. A USD feed for each bridged wrapper needs a verified USD reference and the correct [wrapped xStocks conversion](https://docs.xstocks.fi/developers/wrapped-xstocks), with freshness checks for both inputs. The standard priced list build rejects the null feeds in this file.

On 29 November, KyberSwap quoted a 10 USDC buy and a 0.01-token sale in each of `wNVDAx`, `wSPYx` and `wQQQx`. The live HyperEVM wrappers' `convertToAssets(1e18)` returned approximately 1.00170, 1.00747 and 1.00346 underlying xStocks per wrapped token, respectively. Those reads confirm that the wrapper unit matters. The issuer lists Chainlink Data Streams for the underlying xStocks on HyperEVM and publishes no Elysium entry for these three assets. Elpida still needs an authenticated, fresh wrapped-token USD feed on Elysium before a fork rehearsal. See the [issuer oracle directory](https://docs.xstocks.fi/apis/openapi/oracles/get_public_oracles_by_symbol) and [V2 pricing requirements](V2_0_STOCKS.md).

For the native rollout, Elysium USDC at `0xb47c4c8f73f009cc0c0d3f92b388d13e293f0b65` reports six decimals and points to Circle USDC on HyperEVM through the canonical bridge. Elpida's existing converter quoted 0.002264 USDC for 0.1 HYPE in the 1% [Uniswap v3](https://developers.uniswap.org/docs/protocols/v3/deployments/v3-elysium-deployments) pool `0x5bbF2D96a995FA3E97372Ca4F611BAD86C670fD6`. The [mainnet keeper](../apps/api/v2-keeper.mjs) waits for a USDC distributor before paying trader rewards. Verify a deeper HYPE-to-USDC route and rehearse the conversion before enabling distributions. Native staging needs a verified HYPE/USD feed and a treasury Safe.

## Arbitrum One

[xStocks lists Arbitrum One](https://docs.xstocks.fi/docs) as a native issuance network. On 29 November, the issuer's current `wNVDAx`, `wSPYx` and `wQQQx` wrappers returned the expected underlying asset from `asset()`. The observed wrapped supplies were about 0.16926 `wNVDAx`, zero `wSPYx` and zero `wQQQx`. KyberSwap returned no route in either direction for the same USDC probes. The issuer lists Pyth and Chainlink pull feeds for these assets on Arbitrum. The Chainlink directory lists a push feed for the underlying NVIDIA equity, and no push feed matching any of the three wrappers was verified. Before listing any candidate, verify pricing for its exact wrapper units and an acquisition and exit route, then rehearse launch, buy, sell and fee transfers on a fork.
