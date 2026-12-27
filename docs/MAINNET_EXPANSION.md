# V2.3 expansion checks

26 November 2026. Scope: Arbitrum One, HyperEVM, Elysium (Kinetiq), and Arc. The public RPCs returned the expected chain IDs and bytecode at each chain's [published Uniswap v4 PoolManager](https://developers.uniswap.org/docs/protocols/v4/deployments). The planned Elpida Treasury address had no contract code on any of the four chains.

| Chain | Checked | Before deployment |
| --- | --- | --- |
| Arbitrum One (42161) | Fresh ETH/USD feed, native 6-decimal Circle USDC, and a live WETH-to-USDC quote on Uniswap v3. Safe supports the chain. | Set up and verify the treasury Safe, run preflight and a fork rehearsal, and confirm funding. The staged plan is `deployments/plans/arbitrum-mainnet-v23.json`. Review sequencer downtime and recovery behavior before approving the oracle setup. |
| HyperEVM (999) | Fresh standard Chainlink HYPE/USD proxy, native 6-decimal Circle USDC, and Safe support. The published Uniswap v3 router and quoter share a factory, but no active direct WHYPE-to-USDC pool was found at the checked fee tiers. | Verify deployment and typical launch gas against HyperEVM's small and big block limits, set up the Safe, and verify a USDC conversion route. The current mainnet keeper waits for a USDC distributor. Native payouts would require a separate policy and implementation. |
| Elysium (99901) | HYPE gas and the v4 PoolManager on Kinetiq's network. | Verify a compatible HYPE/USD oracle with timestamps, the approved stablecoin and its issuer or bridge, and a supported Safe setup. |
| Arc (5042) | Circle's published USDC address returns six ERC-20 decimals. The native interface uses 18 decimals and shares that balance. Safe lists Arc. | Confirm how the factory will price an Arc-native launch, verify both amount paths without counting the balance twice, and set up the Safe. |

Use the [mainnet deployment runbook](V2_MAINNET_DEPLOY.md) for the Arbitrum preflight. A plan in Git leaves the chain hidden. Before publishing a `ready` record, verify the Safe configuration, launch a token and complete a buy and sell, confirm index catch-up and the trader payout path, and configure the chain's server RPC. Each mainnet transaction requires Malik's approval.

Arbitrum's live read-only preflight passed every check except the missing treasury Safe. A local fork using a temporary Safe and test wallets passed preflight, contract deployment and wiring verification, a native token launch, and the guardian stop. The launchpad fork rehearsal does not include a buy/sell or an airdrop conversion. Its deployment record was temporary.

The Arbitrum plan uses a provisional **0.003 ETH** deployer balance floor and a gas estimate carried over from the Ethereum V2.3 plan. Recheck with current fees and a rehearsal before funding. Budget Safe setup, keeper funding, and the smoke test separately. HyperEVM funding needs a big-block estimate if deployment uses big blocks. Elysium and Arc remain at prerequisite review.

## X Layer and Ink, 27 December 2026

Read from each project's own docs on 27 December 2026. This session could not reach either chain's RPC, so `check` must
confirm each address on chain before an approval.

| | X Layer (196) | Ink (57073) |
| --- | --- | --- |
| What it is | OKX's layer 2, OP Stack with AggLayer | Kraken's layer 2, OP Stack (Superchain) |
| Gas | OKB | ETH |
| Uniswap v4 PoolManager | `0x360E68faCcca8cA495c1B759Fd9EEe466db9FB32` | `0x360E68faCcca8cA495c1B759Fd9EEe466db9FB32` |
| USD feed (Chainlink) | OKB / USD `0x4Ff345b18a2bF894F8627F41501FBf30d5C5e7BE`, 24 h heartbeat | ETH / USD `0x963d5d3aD2Dfd3fe759d376fF62A0963176DBdF5`, 1 h heartbeat |
| USDC (Circle, native) | `0xB6CEceAB302E2E4948951eE7843FC24E92933061` | `0x2D270e6886d130D724215A266106e6832161EAEd` |
| USDC payout route | Uniswap v3 SwapRouter02 `0x4f0C…9bcA`, QuoterV2 `0xD1b7…4343`, WOKB | Uniswap v3 SwapRouter02 `0x1777…4B53`, QuoterV2 `0x96b5…6652`, WETH (listed by Uniswap governance, not shown in Uniswap's app) |
| Safe | Live since June 2024 | Not confirmed in Safe's docs: check the Safe app |
| Codex (bot token data) | Listed | Listed |
| DexScreener | Not confirmed | Listed (`ink`) |
| KyberSwap (Swap panel) | Not listed | Listed; chain name for the API not confirmed |
| GMGN chart | Not confirmed | Not confirmed |

The PR stages both chains: templates in `packages/core/mainnets.mjs`, V2.3 and low-cap plans, Alchemy hosts, Hardhat
fork rules, price asset, Codex and DexScreener ids, stand-in chain icons, and stock pairs off (no issuer on either chain).
Swap and the GMGN chart stay off on both until KyberSwap and GMGN are checked. Token pages keep Elpida's own chart.

Sources: [Uniswap v4 deployments](https://developers.uniswap.org/docs/protocols/v4/deployments), [Uniswap v3 on X Layer](https://developers.uniswap.org/docs/protocols/v3/deployments/v3-xlayer-deployments), [Official Uniswap v3 deployments list](https://gov.uniswap.org/t/official-uniswap-v3-deployments-list/24323), [Chainlink X Layer directory](https://reference-data-directory.vercel.app/feeds-ethereum-mainnet-xlayer-1.json), [Chainlink Ink directory](https://reference-data-directory.vercel.app/feeds-ethereum-mainnet-ink-1.json), [Circle USDC addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses), [Safe on X Layer](https://safe.global/blog/safe-is-now-live-on-xlayer), [Codex networks](https://docs.codex.io/networks), [KyberSwap networks](https://docs.kyberswap.com/getting-started/supported-exchanges-and-networks).

Sources (26 November): [Circle USDC addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses), [Uniswap v3 on Arbitrum](https://developers.uniswap.org/docs/protocols/v3/deployments/v3-arbitrum-deployments), [Safe supported networks](https://docs.safe.global/advanced/smart-account-supported-networks), [Safe on HyperEVM](https://safe.global/blog/hyperliquid-and-the-safe-standard-the-future-of-defi), [HyperEVM block modes](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/dual-block-architecture), [Chainlink HyperEVM feeds](https://docs.chain.link/data-feeds/price-feeds/addresses?network=hyperevm&page=1&search=HYPE&showSvr=true), [Chainlink sequencer uptime feeds](https://docs.chain.link/data-feeds/l2-sequencer-feeds), [Arc USDC integration](https://www.arc.io/blog/usdc-for-every-action-how-arc-simplifies-building-onchain).
