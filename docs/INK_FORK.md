# Ink and X Layer verification, 27 December 2026

These checks extend the staged network templates in PR #647. They create no approval, deployment record or visible network. Keep the original plans and approval hashes intact.

## Reproduce

- Run `node scripts/check-ink-xlayer.mjs` for public read-only checks of both plans. The script exits nonzero if a read or configured payout quote fails. Treasury code presence is informational and does not establish Safe ownership or threshold.
- Run `node scripts/ink-v4-quote.mjs` to cross-check the pinned Ink route through the published [Uniswap v4 contracts](https://developers.uniswap.org/docs/protocols/v4/deployments). This cannot enable payouts.
- Run `node scripts/ink-fork.mjs` for the V2.3 launch and native trade rehearsal. The runner uses in-process Hardhat with public Ink state and a temporary 2-of-2 mock Safe. Its signers and records are local. The generic Hardhat chain type matches the staged Cancun history. This simulation does not reproduce sequencer outages or OP fee accounting.

Use `node scripts/ink-fork.mjs xlayer` for the equivalent X Layer rehearsal. Both runners advance the local clock 61 seconds before the buy so the measurement uses the normal fee. The first minute has a declining fee starting at 90%. The test sells all purchased tokens to a separate recipient for gas-independent measurement.

### Payout and low-cap coverage

Run each command from the repository root. Both models use the staged plans, with temporary fork roles only.

```sh
node scripts/ink-fork.mjs ink lowcap
node scripts/ink-fork.mjs ink v23
node scripts/ink-fork.mjs xlayer lowcap
node scripts/ink-fork.mjs xlayer v23
```

The low-cap launch checks the $3,000 starting value within 0.2% for tick rounding and compares the treasury balance change with the launch fee. V2.3 retains $20,000. The runner adds 0.05 native units to the local source distributor and advances past month end. It posts and claims the source allocation, converts it, posts a USDC root, and checks a recipient's balance and remaining reserves. This exercises a single simulated recipient. It does not validate production trader scoring or replay the index.

### Local results on 27 December 2026

| Chain and plan | Local block after trades | Starting cap | Source amount | Quoted and claimed |
| --- | ---: | ---: | ---: | ---: |
| Ink low-cap | 64881281 | $3,000.16 | 0.05 ETH | 78.910604 USDC |
| Ink V2.3 | 64881358 | $20,016.77 | 0.05 ETH | 78.910604 USDC |
| X Layer low-cap | 79610676 | $3,002.18 | 0.05 OKB | 4.179117 USDC |
| X Layer V2.3 | 79610851 | $20,010.24 | 0.05 OKB | 4.183703 USDC |

All four runs passed the guardian stop and left zero USDC reserved. They used fork balances and a test Safe. These values are observations at one point in time, not indicative quotes.

### Ink payout design

Each Ink distributor constructs a dedicated adapter bound to that distributor. It accepts only the fixed WETH to native USDC path with a zero marker. The swap executes against the pinned v4 manager, dynamic fee hook and tick spacing 1. The adapter rejects partial fills. The distributor checks the actual increase in its USDC balance. The keeper requires the higher of 97% of the refreshed quote and 97% of the Chainlink ETH/USD to USDC/USD cross rate, rounded up. The adapter enforces the oracle floor even if the caller sets a lower minimum. ETH/USD expires after two hours and USDC/USD after twelve. Sequencer downtime and the first hour after recovery block swaps. Before sweeping, the keeper checks the combined balance. If a quote falls below the oracle floor, it halves the input up to six times. A failed read, missing quote or stale feed stops that search. If no chunk qualifies, new funds stay at the source.

After sweeping, the keeper sizes the actual held balance again and refreshes both minimums before submitting one native conversion per pass. The adapter checks the oracle again at execution. Subsequent passes resume from the distributor balance. The round stays open until the native remainder clears, so all chunks fund the same round. If liquidity does not recover, the remaining ETH and converted USDC can wait indefinitely.

Run `node scripts/ink-fork.mjs ink v23 --sizes` and `node scripts/ink-fork.mjs ink lowcap --sizes`. Ink uses an equivalent local source deployed with the previous month's genesis to exercise the monthly flow without aging real feeds. Each size starts from the same snapshot with a simulated target balance. Up to twelve consecutive passes share pool state within each size. The test stops when no safe chunk is found and checks the total proceeds against the oracle value of the amount actually converted. At local blocks 64891105 (V2.3) and 64891117 ($3k), both 25 and 50 ETH inputs filled 12.5 ETH each. V2.3 received 19,522.907539 USDC and the $3k model received 19,524.794863 USDC per case. The next search stopped below the floor with 12.5 or 37.5 ETH left. These are partial conversions with no simulated pool recovery. Both runs rejected stale prices and completed the separate 0.05 ETH monthly claim.

Before splitting, the V2.3 run at local block 64889542 converted 0.5, 2, 5 and 10 ETH. It deferred 25 and 50 ETH, rejected stale data after a 7,201 second time jump and paid the separate 0.05 ETH claim. The threshold varies with liquidity, prices and fees. The rehearsal also checks rejected callbacks, unauthorized swaps, a wrong path, an impossible minimum, and zero remaining WETH allowance.

The spot quote can move and the external hook can change its fee. Review the hook's controls, liquidity at expected monthly amounts, independent price limits and transaction ordering before funding. Other chains continue using their existing v3 routers. Rehearse again with the actual deployed source record before approving the distributor.

## Earlier V2.3 fork results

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

Ink's WETH/USDC v3 pools at 100, 500 and 10000 ppm had zero active liquidity. At block 64877930, the v4 quoter returned 159.050027 USDC for 0.1 WETH. The candidate [pool](https://dexscreener.com/ink/0xa440c7fd3cf42fdb083109ee84da8ac6bf05aa3e736a587a6d1c0855a2f8350a) uses dynamic fees and hook `0xe449E013004DB4a5681E9622ca10c5Ba0eA610cc`. The script verifies its full pool ID against the key returned by PositionManager. The Ink distributor uses this pool through the dedicated adapter.

The [Chainlink X Layer directory](https://reference-data-directory.vercel.app/feeds-ethereum-mainnet-xlayer-1.json) lists the staged standard proxy `0x4Ff345b18a2bF894F8627F41501FBf30d5C5e7BE` with an 86,400-second heartbeat. Twelve consecutive rounds ending at 18446744073709581607 had positive answers and increasing timestamps. The longest gap was 7,293 seconds. This is a short sample. The plan rejects ages beyond one heartbeat, so delayed updates may pause launches. Monitor freshness and review sequencer recovery. Avoid the older wOKB/USD contract `0x90AB4bc4991c71889A67F25eec044fD90E255e77`, which returned an age of 48,939,671 seconds at block 79605605.

The [Ink directory](https://reference-data-directory.vercel.app/feeds-ethereum-mainnet-ink-1.json) confirms the staged standard ETH/USD feed and 3,600-second heartbeat. The unmodified Ink V2.3 plan failed fork preflight only at the treasury Safe check. Verify the real Safe, launch controls, index replay and trader distribution independently before considering deployment. All transactions in this report are local simulations.
