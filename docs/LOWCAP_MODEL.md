# Low-cap model

7 December 2026. A second launch model for every EVM chain, next to V2.3: **start at $3,000, graduate at $30,000, in the same pool, with a $10 launch fee that can be edited or turned off.** Not audited. **Contracts, economics, tests and the deploy tool are built; nothing is deployed and nothing on the site uses it yet.**

## Terms

| | V2.3 (live) | Low-cap |
|---|---|---|
| Start market cap | $20,000 | **$3,000** |
| Graduation market cap | $100,000 (×5) | **$30,000 (×10)** |
| Launch fee | $10 (fixed) | **$10 by default; amount and on/off set in the environment, changeable later by the treasury** |
| Pool | one locked Uniswap v4 pool; no migration | same |
| Curve sells | 69.1% of supply | 75.97% of supply |
| Virtual token | 1.25 × supply | 10/9 × supply |
| Sale width | 16,100 ticks | 23,030 ticks |
| Trading fee | 1–4% (1.25% default), chosen at launch | same |
| Fee split | 50% traders / 30% creator / 20% Elpida | same |
| Anti-snipe fee | 90% falling over 60 s; surplus joins locked liquidity | same |
| First buy | at most 3% of supply | same (about $94 at the $3,000 start, against about $620 at V2.3's $20,000) |
| Launch controls | guardian stop, treasury resume, daily cap | same |

"Graduation" changes nothing about the pool. At the milestone the hook moves the quote it has raised into locked liquidity above the milestone price, inside the same pool, so there is no migration transaction, no new listing and no fresh liquidity for early holders to sell into.

## What is configurable

The start and graduation market caps are **constructor arguments, immutable once deployed**. They are picked at deploy time from the environment, written into the deployment record, and the site, indexer and API read them from that record, never from the environment:

```text
ELPIDA_LOWCAP_START_MCAP_USD=3000
ELPIDA_LOWCAP_GRADUATION_MCAP_USD=30000
ELPIDA_LOWCAP_LAUNCH_FEE_ENABLED=true
ELPIDA_LOWCAP_LAUNCH_FEE_USD=10
```

**Launch fee (7 December 2026).** Nothing about the fee is hardcoded in the contract: `launchFeeUsd` is a constructor argument in whole dollars, 0 meaning off. `ELPIDA_LOWCAP_LAUNCH_FEE_ENABLED=false` turns it off whatever the amount is; `ELPIDA_LOWCAP_LAUNCH_FEE_USD` edits it (0 to 1,000; default 10). It is written into the plan, so the approval's hash names it. After deployment the treasury Safe can change it or turn it off with `setLaunchFeeUsd(usd)` (at most $1,000). The creator pays it on top of the first buy, straight to the treasury: in the native coin at the oracle price (`launchFee()`; send at least first buy + fee, any excess is refunded) or, with `inUsdc`, in the chain's dollar. A stale oracle stops a fee launch, as on V2.3. The event is V2's `LaunchFeePaid`.

Unset or empty means these defaults. `lowCapTermsFromEnv` (packages/core/lowcap-economics.mjs) rejects anything the factory would: whole dollars only, start $1 to $1,000,000, graduation between ×2 and ×1,000 of the start. The multiple need not be whole (for example $2,000 → $15,000 is ×7.5).

## Contracts

- `contracts/evm/v2/ElpidaLowCapHook.sol` is `ElpidaV23Hook` with `VIRTUAL_TOKEN` and `SALE_TICKS` turned from constants into immutable constructor arguments. The constructor refuses a pair that does not describe one price multiple (the sale width must be the smallest multiple of the tick spacing whose price ratio reaches vT/(vT − supply)). `tests/lowcap-hook.test.mjs` checks that this is the **only** code difference from the V2.3 hook, line by line, so the audit scope is the diff.
- `contracts/evm/v2/ElpidaLowCapFactory.sol` is the V2 factory with a configurable launch fee instead of V2's fixed $10. `launch(...)` keeps V2's signature. With the fee off, `msg.value` must equal the native first buy exactly and `inUsdc` must be false; with it on, see above. `launchFee()` returns the native quote (0 when off) and `MODEL_VERSION` is 24, so the V2 site code, which checks version 20, refuses to treat it as a V2 factory until phase 3 teaches it. The factory ties the hook to its curve in `setHook` (treasury, factory and virtual token must all match).
- V2.3 contracts are untouched, so the live addresses and their explorer verification are unaffected.

## Spam

By Malik's choice (7 December 2026) the plans set no daily launch cap. The $10 fee is the main brake (and earns for the treasury); the others are the guardian's pause and the Safe's ability to set `dailyLaunchCap` later with one transaction, so the plan leaves it unlimited. If the fee is turned off, think again about a cap. If the factory fills with junk, the guardian can pause launches and the Safe can add a cap.

## Deploying (phase 2, built 7 December 2026; nothing is deployed)

`scripts/lowcap-mainnet-deploy.mjs` is a separate script with the same gate as V2.3's (`scripts/v2-mainnet-deploy.mjs`, which it leaves alone apart from letting its preflight judge a low-cap plan by its own terms). One low-cap factory, hook, router and trader-airdrop distributor per chain, wired by the chain's existing treasury Safe, keeper, guardian, PoolManager, feed and dollar. The distributor is the low-cap hook's own: it is a separate vault from V2.3's, so the keeper's airdrop job and the rewards service must learn about it in phase 3.

Plans are `deployments/plans/<chain>-mainnet-lowcap.json` for Base, BNB Chain, Robinhood Chain, Ethereum, HyperEVM and Elysium, written from each chain's V2.3 plan by `plan --from … --write`. The terms are chosen by environment variables when the plan is written, and then live inside the plan, so the plan's SHA-256, which an approval signs, names them:

| Variable | Default | Rule |
| --- | --- | --- |
| `ELPIDA_LOWCAP_START_MCAP_USD` | 3000 | whole dollars, 1 to 1,000,000 |
| `ELPIDA_LOWCAP_GRADUATION_MCAP_USD` | 30000 | whole dollars, 2× to 1,000× the start |
| `ELPIDA_LOWCAP_LAUNCH_FEE_ENABLED` | true | `true` or `false`; false means no launch fee |
| `ELPIDA_LOWCAP_LAUNCH_FEE_USD` | 10 | whole dollars, 0 to 1,000; the Safe can change it later |

Per chain, in order:
1. `check --plan <plan> --deployer <deployer address>`: every on-chain check (Safe, keeper, PoolManager, feed, USDC, gas, terms). Reads only.
2. `rehearse --plan <plan>`: the whole sequence on a local chain with mocks, no key.
3. Malik merges `deployments/approvals/<key>-<first 16 hex of the plan hash>.json` with `planSha256`, `approvedBy`, `date` and the exact statement the script prints. Without it `deploy` refuses. An approval is good for 14 days and for exactly that plan: change a term and it needs a new one.
4. `deploy --plan <plan>` on Malik's computer with `ELPIDA_MAINNET_RPC_URL` set; the deployer key goes into a hidden prompt, from a fresh wallet that holds only gas. It deploys, reads every constructor argument back, and writes `deployments/<key>.json` and `deployments/<key>-safe-batch.json`.
5. The treasury Safe executes the batch (Transaction Builder, load the JSON): `setHook`, `configureUsdPricing`, `approveQuote` for USDC, `setGuardian`. No daily launch cap is set.
6. `verify --plan <plan>` marks the record ready. Commit the record.

A deployed low-cap factory is invisible to the site until phase 3 (it reports model 24, which the V2 page and indexer refuse on purpose), so deploying early is safe but nothing shows or trades through the site yet.

## Phases

1. **Done:** contracts, `packages/core/lowcap-economics.mjs`, tests (#468).
2. **Done here, not deployed:** the deploy script, the six plans, a local rehearsal on each, and the runbook above. Deployment itself needs Malik's approval file per chain.
3. **Site:** the indexer, API, keeper, rewards service and launch form follow more than one launchpad per chain (today `v2.shared` is one), the launch form offers the model, and token pages show the right start and graduation. The keeper also runs the second airdrop distributor.
4. **Solana:** the Solana program is separate Rust with its own curve and fee; it needs its own change.
