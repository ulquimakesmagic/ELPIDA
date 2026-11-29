# HyperEVM V2.3 native HYPE rehearsal

26 November 2026. `deployments/plans/hyperevm-mainnet-v23.json` stages chain 999 with native HYPE, Circle USDC, and the standard Chainlink HYPE/USD proxy. The site requires a separately published ready deployment record. The production treasury must first be set up and verified as a Safe.

An Anvil fork at block **52,332,308** used a temporary Safe and test wallets. V2.3 deployment and wiring verified, the native launch started at about $20,004 after tick rounding, and the guardian stop worked. With new launches stopped, a native HYPE buy delivered tokens and selling the full position returned native HYPE. The buy used 239,311 gas and the sell used 136,561 gas. No transactions were sent to HyperEVM.

The factory used **3,079,559 gas** and the hook **3,998,931 gas**. The public RPC reported a 3 million gas limit on an observed small block. Configure the real deployer for big blocks through HyperCore before deployment and use the current big-block fee to estimate funding. The plan's **0.025 HYPE** balance floor is provisional. It excludes separate Safe and keeper funding.

HyperSwap v3 is the verified route for the payout rehearsal below. The router and quoter use the published factory and the same wrapped HYPE contract.

The first HyperEVM mainnet smoke test runs on the live site at Malik's direction. The [Safe wiring batch](https://hyperevmscan.io/tx/0x33ccdb9fd6f1bd2fd24fea1a7b125bbb06df9bfdd125cacd4b138bdbec52b94f) executed and all seven deployment checks passed. Configure `ELPIDA_RPC_999` and `ELPIDA_INDEX_RPC_999` on Oracle before merging the verified record.

Once the public indexer catches up, launch a native HYPE pair, buy, and sell through the live site. Stock-pair approval for Ondo on HyperEVM and the USDC distribution rollout follow their own checks. See the [stock rollout scope](claude/STOCK-PAIRS-NEW-CHAINS-2026-11-26.md).

## Trader airdrop in USDC

On 29 November 2026, the read-only preflight passed at HyperEVM block `52548828`. The HyperSwap v3 0.3% WHYPE/USDC pool `0xe712D505572b3f84C1B4deB99E1BeAb9dd0E23c9` quoted `6.164857 USDC` for `0.1 HYPE`, `61.647098 USDC` for `1 HYPE` and `6,148.573097 USDC` for `100 HYPE`. The existing rewards distributor and its keeper both held zero HYPE at that block.

On a fork pinned to that block, `scripts/v2-usdc-airdrop.mjs rehearse` deployed the USDC distributor, simulated a completed month with `0.05 HYPE`, moved the balance through HyperSwap, and paid `3.082432 USDC` to one test recipient. The recipient received the full quote and the distributor had zero reserved USDC after the claim. All twelve preflight checks, nine constructor read-backs and four payout checks passed. The [rehearsal record](../deployments/hyperevm-mainnet-v23-usdc-airdrop-rehearsal.json) is fork evidence.

The deployment used `1,630,098` gas, within the observed three-million gas small block. The five keeper transactions used `606,244` gas in this single-recipient simulation. At the sampled max fee of `0.210901258 gwei`, the respective estimates were approximately `0.000344 HYPE` and `0.000128 HYPE`. Recheck live fees and fund the keeper for the actual number of recipients before publishing rewards. Mainnet deployment requires explicit approval and the live deployer must rerun the preflight before signing.

Sources: [Uniswap v4 deployments](https://developers.uniswap.org/docs/protocols/v4/deployments#hyperevm-999), [Chainlink HYPE/USD feed](https://docs.chain.link/data-feeds/price-feeds/addresses?network=hyperevm&page=1&search=HYPE&showSvr=true), [Circle USDC contracts](https://developers.circle.com/stablecoins/usdc-contract-addresses), [HyperSwap v3 contracts](https://docs.hyperswap.exchange/docs/amm/contracts/hyper-evm/v3/), [HyperEVM block modes](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/dual-block-architecture), [Safe on HyperEVM](https://safe.global/blog/hyperliquid-and-the-safe-standard-the-future-of-defi).
