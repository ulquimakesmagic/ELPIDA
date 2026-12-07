# Low-cap model

7 December 2026. A second launch model for every EVM chain, next to V2.3: **start at $3,000, graduate at $30,000, in the same pool, with no launch fee.** Not audited. **Phase 1 only (contracts, economics and tests): nothing is deployed, nothing on the site uses it yet.**

## Terms

| | V2.3 (live) | Low-cap |
|---|---|---|
| Start market cap | $20,000 | **$3,000** |
| Graduation market cap | $100,000 (×5) | **$30,000 (×10)** |
| Launch fee | $10 | **none** |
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
```

Unset or empty means these defaults. `lowCapTermsFromEnv` (packages/core/lowcap-economics.mjs) rejects anything the factory would: whole dollars only, start $1 to $1,000,000, graduation between ×2 and ×1,000 of the start. The multiple need not be whole (for example $2,000 → $15,000 is ×7.5).

## Contracts

- `contracts/evm/v2/ElpidaLowCapHook.sol` is `ElpidaV23Hook` with `VIRTUAL_TOKEN` and `SALE_TICKS` turned from constants into immutable constructor arguments. The constructor refuses a pair that does not describe one price multiple (the sale width must be the smallest multiple of the tick spacing whose price ratio reaches vT/(vT − supply)). `tests/lowcap-hook.test.mjs` checks that this is the **only** code difference from the V2.3 hook, line by line, so the audit scope is the diff.
- `contracts/evm/v2/ElpidaLowCapFactory.sol` is the V2 factory without the launch fee. `launch(...)` keeps V2's signature. `msg.value` must equal the native first buy exactly, and `inUsdc` must be false. `launchFee()` returns 0 and `MODEL_VERSION` is 24, so the V2 site code, which checks version 20, refuses to treat it as a V2 factory until phase 3 teaches it. The factory ties the hook to its curve in `setHook` (treasury, factory and virtual token must all match).
- V2.3 contracts are untouched, so the live addresses and their explorer verification are unaffected.

## Spam

With no fee the only brake is `dailyLaunchCap`. Set it on deployment (the plans use 1,000 for V2.3) and lower it if the new factory fills with junk; the Safe or the guardian can change or pause it at any time.

## Phases

1. **Done here:** contracts, `packages/core/lowcap-economics.mjs`, tests.
2. **Deployment:** plans and records per chain (`deployments/plans/<chain>-lowcap.json`), the deploy script's model switch, Safe batch, and one low-cap factory and hook per chain that shares the chain's treasury, keeper, trader-airdrop distributor, PoolManager and dollar. Needs Malik's approval per chain; mainnet.
3. **Site:** the indexer, API, keeper and launch form follow more than one launchpad per chain (today `v2.shared` is one), the launch form offers the model, and token pages show the right start and graduation.
4. **Solana:** the Solana program is separate Rust with its own curve and fee; it needs its own change.
