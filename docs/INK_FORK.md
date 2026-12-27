# Ink and X Layer verification, 27 December 2026

These checks extend the staged network templates in PR #647. They create no approval, deployment record or visible network. Keep the original plans and approval hashes intact.

## Reproduce

- Run `node scripts/check-ink-xlayer.mjs` for public read-only checks of both plans. The script exits nonzero if a read or direct v3 quote fails. Treasury code presence is informational and does not establish Safe ownership or threshold.
- Run `node scripts/ink-v4-quote.mjs` to price an alternative through the published [Uniswap v4 contracts](https://developers.uniswap.org/docs/protocols/v4/deployments). This cannot enable payouts.
- Run `node scripts/ink-fork.mjs` for the V2.3 launch and native trade rehearsal. The runner uses in-process Hardhat with public Ink state and a temporary 2-of-2 mock Safe. Its signers and records are local. The generic Hardhat chain type matches the staged Cancun history. This simulation does not reproduce sequencer outages or OP fee accounting.

Use `node scripts/ink-fork.mjs xlayer` for the equivalent X Layer rehearsal. Both runners advance the local clock 61 seconds before the buy so the measurement uses the normal fee. The first minute has a declining fee starting at 90%. The test sells all purchased tokens to a separate recipient for gas-independent measurement.

## Fork results

With the original wallets, both V2.3 preflights failed only on the treasury Safe. With temporary roles, deployment, wiring, launch, buy, full sell and the guardian stop passed on both forks. No production configuration was changed.

The Ink run reached local block 64880059. The launch started at $20,013.96. A 0.01 ETH trade returned 0.0097515625 ETH before gas after selling the tokens, consistent with two 1.25% fees. The separate immediate post-launch test returned only 0.0001657712 ETH due to the fee ramp.

The X Layer run reached local block 79609474. The launch started at $20,010.24. The 0.01 OKB trade returned 0.0097515625 OKB before gas after the fee ramp.

## Findings

| Evidence | Ink | X Layer |
| --- | --- | --- |
| RPC block | 64877763 | 79607144 |
| Chainlink price | ETH/USD, age 3 seconds | OKB/USD, age 19,708 seconds |
| PoolManager and Circle USDC | Code present, 6 decimals | Code present, 6 decimals |
| Planned treasury | No code | No code |
| Uniswap v3 quote for 0.1 native | No quote across the distributor fee tiers | 8.406631 USDC at 500 ppm |

Ink's WETH/USDC v3 pools at 100, 500 and 10000 ppm had zero active liquidity. At block 64877930, the v4 quoter returned 159.050027 USDC for 0.1 WETH. The candidate [pool](https://dexscreener.com/ink/0xa440c7fd3cf42fdb083109ee84da8ac6bf05aa3e736a587a6d1c0855a2f8350a) uses dynamic fees and hook `0xe449E013004DB4a5681E9622ca10c5Ba0eA610cc`. The script verifies its full pool ID against the key returned by PositionManager. The current distributor calls the v3 router. Require hook and route review, price impact and slippage checks, and an end-to-end distribution rehearsal before relying on a v4 conversion.

The [Chainlink X Layer directory](https://reference-data-directory.vercel.app/feeds-ethereum-mainnet-xlayer-1.json) lists the staged standard proxy `0x4Ff345b18a2bF894F8627F41501FBf30d5C5e7BE` with an 86,400-second heartbeat. Twelve consecutive rounds ending at 18446744073709581607 had positive answers and increasing timestamps. The longest gap was 7,293 seconds. This is a short sample. The plan rejects ages beyond one heartbeat, so delayed updates may pause launches. Monitor freshness and review sequencer recovery. Avoid the older wOKB/USD contract `0x90AB4bc4991c71889A67F25eec044fD90E255e77`, which returned an age of 48,939,671 seconds at block 79605605.

The [Ink directory](https://reference-data-directory.vercel.app/feeds-ethereum-mainnet-ink-1.json) confirms the staged standard ETH/USD feed and 3,600-second heartbeat. The unmodified Ink V2.3 plan failed fork preflight only at the treasury Safe check. Verify the real Safe, launch controls, index replay and trader distribution independently before considering deployment. No low-cap fork or public transaction is covered by these checks.
