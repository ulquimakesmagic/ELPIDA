# HyperEVM V2.3 native HYPE rehearsal

26 November 2026. `deployments/plans/hyperevm-mainnet-v23.json` stages chain 999 with native HYPE, Circle USDC, and the standard Chainlink HYPE/USD proxy. The site requires a separately published ready deployment record. The production treasury must first be set up and verified as a Safe.

An Anvil fork at block **52,332,308** used a temporary Safe and test wallets. V2.3 deployment and wiring verified, the native launch started at about $20,004 after tick rounding, and the guardian stop worked. With new launches stopped, a native HYPE buy delivered tokens and selling the full position returned native HYPE. The buy used 239,311 gas and the sell used 136,561 gas. No transactions were sent to HyperEVM.

The factory used **3,079,559 gas** and the hook **3,998,931 gas**. The public RPC reported a 3 million gas limit on an observed small block. Configure the real deployer for big blocks through HyperCore before deployment and use the current big-block fee to estimate funding. The plan's **0.025 HYPE** balance floor is provisional. It excludes separate Safe and keeper funding.

HyperSwap v3 is the verified route for the payout rehearsal below. The router and quoter use the published factory and the same wrapped HYPE contract.

The first HyperEVM mainnet smoke test runs on the live site at Malik's direction. The [Safe wiring batch](https://hyperevmscan.io/tx/0x33ccdb9fd6f1bd2fd24fea1a7b125bbb06df9bfdd125cacd4b138bdbec52b94f) executed and all seven deployment checks passed. Configure `ELPIDA_RPC_999` and `ELPIDA_INDEX_RPC_999` on Oracle before merging the verified record.

On 29 November, SPIDERMAN completed the first native HYPE smoke test on the live site. The [launch and 0.05 HYPE first buy](https://hyperevmscan.io/tx/0x18849d80662c42aeed41d309b0eb1a697cc34df3f4ace7ce455f09d11c4c052f), [standalone 0.02 HYPE buy](https://hyperevmscan.io/tx/0x98bedd98d9e418fecd8e3bc794e216d8bc61c4afd7d49d5125aed3fff285921c), and [standalone sell](https://hyperevmscan.io/tx/0xef4d821b4066e7940c3716a4b63ebbeecc653f4dfdd3a706fc7f3e41b8707d39) all settled in the same Uniswap v4 pool and appeared in the public index. The sell returned 0.03413335754484509 HYPE before network gas. Stock pairs and USDC rewards have separate release checks.

## Tokenized stock custody rehearsal

An Anvil fork of HyperEVM block `52553770` (`0x9bdc8c25837d163e9ba32e626d91fba8b4e5fabd12276f22902264a621abdc8d`) exercised the deployed V2.3 factory, hook, router and PoolManager using Ondo's canonical [NVDAon](https://hyperevmscan.io/token/0xB989ad9b91886b1Aaed8DaADb26F028b29b40945). NVDAon reported a total supply of 3.911598 on HyperEVM at the fork block, and its issuer pause was off. SPYon reported a total supply of 0.000043, so the test used NVDAon. An existing NVDAon holder transferred 0.1 tokens to each test wallet through the unchanged issuer contract.

The fork impersonated the treasury for quote approval and used a **synthetic $150 price** with a 900-second expiry. The factory computed a virtual quote of 166.666666666666666667 NVDAon. The completed checks cover the following operations.

| Operation | Fork result | Gas |
|---|---|---:|
| Stock-paired launch | 0.05 NVDAon bought 370,126.924863 launched tokens | 1,365,466 |
| Standalone buy | 0.02 NVDAon bought 147,989.396542 launched tokens | 227,799 |
| Standalone sell | 73,994.698271 launched tokens returned 0.009752140026 NVDAon | 199,012 |
| Fee payouts | 0.000299533443 NVDAon to the creator, 0.000499222405 to the trader vault and 0.000199688962 to the treasury | 308,893 |

The router and factory held zero NVDAon after the sell, the fee ledgers cleared after payout, the V2 indexer matched all three trades, and the factory rejected the expired synthetic quote. A separate read of the public factory confirmed the live NVDAon quote remains unapproved.

The fork verifies custody and settlement. A live pilot still needs a verified USD price for NVDAon, issuer eligibility checks, and a rehearsed acquisition and exit route at the intended order sizes. HyperFlow found no NVDAon route at the sampled sizes. KyberSwap, which Elpida uses for HyperEVM conversion, quoted about 0.004882 NVDAon for 0.02 HYPE and about 0.033773 HYPE for 0.01 NVDAon. Its 0.1 HYPE and 1 HYPE buy probes both returned no route. These live quotes indicate limited capacity in the sampled routes and were not executed.

The live Safe approval and stock-list publication follow those checks. See the [stock rollout scope](claude/STOCK-PAIRS-NEW-CHAINS-2026-11-26.md), [KyberSwap network support](https://docs.kyberswap.com/getting-started/supported-exchanges-and-networks), and [Ondo's HyperEVM announcement](https://ondo.finance/blog/tokenized-stocks-bridged-to-hyperliquid).

### NVDAon price relay preflight

On 29 November 2026, the [Elpida BNB Chain adapter](../config/stocks/bnb-mainnet.json) returned `150.26229589 USD` per NVDAon at BNB block `136450679` for source round `36893488147419113416`. The source observation was about 22 hours old, within the configured four-day price window. The adapter reads the NVIDIA share price and the issuer's current shares per token, and reverts when Ondo pauses the asset. Ondo lists NVDAon as bridgeable from BNB Chain to HyperEVM. [Ondo bridge announcement](https://ondo.finance/blog/tokenized-stocks-bridged-to-hyperliquid)

The BNB CCIP router at `0x34B03Cb9086d7D758AC55af71584F81A598759FE` reported support for HyperEVM selector `2442541497099098535`. At HyperEVM block `52572781`, the CCIP router at `0x13b3332b66389B1467CA6eBd6fa79775CCeF65ec` listed the v2 off-ramp `0x99bF17A320a981710F9b53C0c0b27219c1121d8d` for BNB selector `11344663589394136015`. A read-only quote for a 192-byte data message was `0.000199332384741919 BNB` before source transaction gas. [BNB CCIP directory](https://docs.chain.link/ccip/directory/mainnet/chain/bsc-mainnet) · [HyperEVM CCIP directory](https://docs.chain.link/ccip/directory/mainnet/chain/hyperliquid-mainnet)

A historical data-only message from the same lane had successful receipts at both ends, with the same message ID in the BNB on-ramp and HyperEVM v2 off-ramp logs. The observed interval was 565 seconds. The receipt belongs to another application. Elpida's price delivery still needs a rehearsal. [CCIP message](https://ccip.chain.link/msg/0x71fbdb5a5c6b2818602ebf1ea9b7b27f7edae750da6e024196324d042efb0882) · [BNB receipt](https://bscscan.com/tx/0x5fb386452a3aa98b0c718c8b0cf644a4c92c6cd3ff59519f3f6a9483990f2e86) · [HyperEVM receipt](https://hyperevmscan.io/tx/0xa09d411064daac2097729a833c085511706baa2ceaec3c0ec850cc7d146f8c89)

### NVDAon price relay rehearsal

`node scripts/nvdaon-ccip-fork.mjs` starts two local Anvil forks. Set `ELPIDA_ANVIL_BIN` to the Anvil executable if it is outside `PATH`. The BNB publisher reads the pinned adapter and sends through the forked CCIP router. On the HyperEVM fork, the rehearsal impersonates the registered CCIP off-ramp and calls the real router with the message observed on the BNB fork. CCIP's off-chain verification and public delivery require a separate test.

On forks of BNB block `136452741` and HyperEVM block `52573728`, the destination feed returned all five fields from source round `36893488147419113416`. The factory accepted the `150.26229589 USD` answer, computed a virtual quote of `166.375735522511454953 NVDAon`, and rejected the quote when the issuer status expired. The source fee quote was `0.000199332384741919 BNB`. The fork measured 374,969 gas for publication and 207,397 gas for the destination router transaction.

The receiver authenticates the router, BNB selector and publisher. It rejects stale or out-of-order observations. The original price timestamp and the time of the issuer status check have independent expiry limits. A newly observed pause immediately invalidates the feed on delivery. A fresh issuer observation can update the token price while the underlying NVIDIA round stays the same. The 30-minute status window in the rehearsal is a test parameter. Ondo documents its cross-chain burn and mint mechanism, and both issuer tokens returned the same symbol and 18 decimals. [Ondo Bridge documentation](https://docs.ondo.finance/tools/ondo-bridge)

The refreshed KyberSwap sample returned `0.005134 NVDAon` for `0.02 HYPE` and `0.031969 HYPE` for `0.01 NVDAon`. Buys of `0.05`, `0.1`, `0.25` and `1 HYPE` had no route. The USDC alternative returned `0.004042 NVDAon` for `1 USDC` and no route for `3`, `7.5`, `10` or `20 USDC`. These are quotes, with availability subject to liquidity and no execution evidence. The tested acquisition routes did not support the `0.05 NVDAon` first buy from the custody rehearsal. [KyberSwap network support](https://docs.kyberswap.com/getting-started/supported-exchanges-and-networks)

### Public CCIP rehearsal

Use two funded test wallets, one on BNB Testnet (97) and one on HyperEVM Testnet (998). The script checks the chain IDs and testnet routers, then uses synthetic stock data to exercise public CCIP delivery. The deployment prompts for the two test wallet keys in the local terminal with input hidden. The receipt record in `local-data/nvdaon-ccip-public-testnet.json` contains public addresses and hashes. [BNB Testnet CCIP](https://docs.chain.link/ccip/directory/testnet/chain/bsc-testnet) · [HyperEVM Testnet CCIP](https://docs.chain.link/ccip/directory/testnet/chain/hyperliquid-testnet)

```text
node scripts/nvdaon-ccip-testnet.mjs check <BNB-test-wallet> <HyperEVM-test-wallet>
node scripts/nvdaon-ccip-testnet.mjs deploy <BNB-test-wallet> <HyperEVM-test-wallet>
node scripts/nvdaon-ccip-testnet.mjs status
```

The deployment reserves the BNB publisher nonce to bind the HyperEVM receiver to that publisher. Keep the BNB test wallet free of other transactions during deployment. Run `deploy` with the same two wallets to resume recorded transactions. `status` looks up the CCIP message, checks the destination receipt and verifies all five source round fields at the delivery block.

The command sequence passed on local forks of both testnets with simulated delivery. The source wallet used about `0.00305 tBNB` and the destination wallet used about `0.00134 test HYPE` at the sampled fork fees. Use `0.01 tBNB` and `0.005 test HYPE` as funding targets and recheck fees if needed before deploying on the public testnets.

## Trader airdrop in USDC

On 29 November 2026, the read-only preflight passed at HyperEVM block `52548828`. The HyperSwap v3 0.3% WHYPE/USDC pool `0xe712D505572b3f84C1B4deB99E1BeAb9dd0E23c9` quoted `6.164857 USDC` for `0.1 HYPE`, `61.647098 USDC` for `1 HYPE` and `6,148.573097 USDC` for `100 HYPE`. The existing rewards distributor and its keeper both held zero HYPE at that block.

On a fork pinned to that block, `scripts/v2-usdc-airdrop.mjs rehearse` deployed the USDC distributor, simulated a completed month with `0.05 HYPE`, moved the balance through HyperSwap, and paid `3.082432 USDC` to one test recipient. The recipient received the full quote and the distributor had zero reserved USDC after the claim. All twelve preflight checks, nine constructor read-backs and four payout checks passed. The [rehearsal record](../deployments/hyperevm-mainnet-v23-usdc-airdrop-rehearsal.json) is fork evidence.

The deployment used `1,630,098` gas, within the observed three-million gas small block. The five keeper transactions used `606,244` gas in this single-recipient simulation. At the sampled max fee of `0.210901258 gwei`, the respective estimates were approximately `0.000344 HYPE` and `0.000128 HYPE`. Recheck live fees and fund the keeper for the actual number of recipients before publishing rewards. Mainnet deployment requires explicit approval and the live deployer must rerun the preflight before signing.

Sources: [Uniswap v4 deployments](https://developers.uniswap.org/docs/protocols/v4/deployments#hyperevm-999), [Chainlink HYPE/USD feed](https://docs.chain.link/data-feeds/price-feeds/addresses?network=hyperevm&page=1&search=HYPE&showSvr=true), [Circle USDC contracts](https://developers.circle.com/stablecoins/usdc-contract-addresses), [HyperSwap v3 contracts](https://docs.hyperswap.exchange/docs/amm/contracts/hyper-evm/v3/), [HyperEVM block modes](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/dual-block-architecture), [Safe on HyperEVM](https://safe.global/blog/hyperliquid-and-the-safe-standard-the-future-of-defi).
