# ELPIDA V2.0 — keepers (roadmap step 6)

9 November 2026, branch `v2-keepers`. Test networks only. Every job runs from indexed chain data with the plans in
`packages/core/v2-keeper-plan.mjs`, so anyone can recompute every payout list and flywheel order.

## Decisions (Malik, 9 November)

- **Holder rewards.** Each token's 10% builds up. Once it reaches a set amount, it is paid to that token's holders:
  - native pairs in the native coin;
  - stock pairs in the stock (the fee already arrives in it);
  - USDC pairs converted to the native coin first.
  
  The threshold is $25 on mainnet and $0.25 on test networks, until Malik sets it.
- **Assumed, not yet confirmed by Malik:**
  - Holders share a payout by the same blend as the airdrop (20% equal, 40% square root, 40% pro-rata), over their
    time-weighted balance in the week, with the same 1% cap. Holdings shorter than a day in total don't count.
  - Linked wallets: wallets that received a token directly from its creator, and wallets first funded by the same
    **personal** wallet. Finding the funder needs a block-explorer key (`ELPIDA_EXPLORER_API_KEY`, Etherscan's
    multichain API). Without one, only creator transfers link wallets.
  - Funders that never link anyone (Malik, 9 November: exchange-funded users must not be joined):
    - contracts: bridges, routers, exchange batchers;
    - wallets with 5,000 or more transactions: exchange hot wallets, faucets, market makers;
    - addresses in `ELPIDA_FUNDER_IGNORE`;
    - any funder of more than 200 of the period's wallets.
    
    A funder's status is re-checked weekly.

## Contract change

`ElpidaV2Distributor` has three more constructor arguments: `convertible` (USDC), `swapRouter` (Uniswap v3
SwapRouter02) and `wrappedNative`. They are all zero to turn conversion off. Two functions use them:
- `convertToNative(amountIn, minOut, poolFee)`, operator only. It converts **unpromised** USDC into the native coin,
  and the proceeds stay in the distributor.
- `withdraw` of the wrapped coin, checked against the balance.

Only the holder distributor turns conversion on, and only where the network's Uniswap v3 router is SwapRouter02.
`ElpidaV2FlywheelVault.setRouter` may now also be called once by its deployer, because the operator is usually the
server keeper. On the operator panel, the distributors and the flywheel are deployed with the server keeper as
operator when it is configured (`/api/config` → `v2Keeper.address`), and with the connected wallet otherwise.

## Jobs (`apps/api/v2-keeper.mjs`)

| Job | When | What |
|---|---|---|
| Fees | Daily (and before each round) | `withdrawFees` for every V2 token with unpaid vault shares |
| Flywheel | Daily | The top 10 tokens by net buying from independent wallets over 7 days. A token needs at least 2 such buyers on test networks and 10 on mainnet. Each cycle spends up to 10% of the asset's balance, spread by net buying. Each order is checked against the pool's one-hour time-weighted price: a pool more than 10% above it is skipped. Otherwise the order is sent at the live quote less 1%. |
| Holder rewards | Each weekly round | Tokens whose holder share reached the threshold. USDC is converted first (at least 97% of the oracle value), then one round per payout asset is published, posted and pushed. |
| Trader airdrop | Each monthly round | Trades in the month, less trades on a token by wallets linked to its creator. Qualifying: $20 of volume, 2 active days, a first trade at least 7 days before the round ends. One round per pool asset, with the 20/40/40 blend and the 1% cap. Payouts under $1 carry to the next month. |

- **Published lists:** each payout list is published at
  `/api/public/v2-rewards/manifest/<chainId>/<distributor>/<round>/<asset>`, and that address is stored on chain with
  the root.
- **Keeper status:** it is in `/api/public/v2-rewards` (`keeper`).
- **Re-runs:** running a job again does nothing new.

## Configuration (Malik; Railway variables)

- `ELPIDA_V2_KEEPER_KEY`: a dedicated test-network keeper key. **It is never printed.** Fund its address with test gas
  on each network. Deploy V2 after setting it, so the reward contracts take the keeper as operator.
- `ELPIDA_EXPLORER_API_KEY` (optional): an Etherscan API key, for funder links.
- `ELPIDA_PUBLIC_URL` (optional): the base URL of the published lists (default https://elpida.fun).
- `ELPIDA_FUNDER_IGNORE` (optional): comma-separated exchange or service wallets that must never link the wallets they fund.

## Tests

`tests/v2-keeper.test.mjs`:
- Plans: time-weighted balances; airdrop qualification, linking and carry-forward; flywheel ranking without creator
  wallets or thin tokens, within 10% per cycle, with the price guard.
- End to end on the real contracts with a local Uniswap v3 USDC/WETH pool:
  - daily fees into the vaults;
  - flywheel burns of an ETH-paired token and a USDC-paired token;
  - holder rewards with USDC converted to ETH: traders who hold are paid; the creator, a creator-linked wallet and
    the pool are not; every payout is pushed and every proof checks;
  - the monthly airdrop in ETH and USDC: only the two independent traders qualify, all payouts are pushed;
  - re-running changes nothing.

## Creator holder strategies (Malik, 10 November)

A V2 launch on a public EVM test network can send the creator's 30% to a holder strategy instead of wallets. The launch
deploys `contracts/evm/v2/ElpidaV2CreatorRewards.sol` (NOT AUDITED) with this keeper as its operator and names it as the
token's creator vault. Its strategy and settings are fixed in the contract:

| Strategy | What the keeper does once the vault holds the threshold |
|---|---|
| Share fees with holders | pays the fees to holders |
| Share fees with holders, paid in another asset (formerly "Buy a reward token") | swaps the fees into the chosen asset, then pays holders in it. On mainnets with KyberSwap (version 3, 17 December 2026) through Kyber's router (`swapVia`), so any asset Kyber routes works, stocks included; otherwise on the network's Uniswap v3 pool (fee tier fixed at launch from the deepest funded pool) |
| Buy back and vest | buys the token through the V2 router (the token's own fee applies); holders receive it linearly over the vesting period, pushed daily |

- **Job `creator` (hourly).** It finds V2 tokens whose creator vault is such a contract with this keeper as operator, binds it to its token (anyone may; checked against the hook), and collects the creator share from the hook. When the vault holds at least the threshold, it swaps (with a 3% bound on the expected output), then posts a Merkle round and pushes every payout. The list is published at `/api/public/v2-rewards/manifest/<chain>/<vault>/<round>/<asset>`.
- **Who gets paid.** Holders are paid by their balance at that moment, at least the vault's minimum holding. The pool manager, the hook, the router, the factory, the reward vaults, the vault itself and the burn addresses are excluded. A USD minimum holding is local-simulation only for now.
- **Aggregator swaps (version 3).** The launch page fixes Kyber's router (`0x6131B5fae19EA4f9D964eAc0408E4408b66337b5`) in the vault when Kyber quotes the pair at launch. The keeper asks Kyber for a route with no Elpida fee, the vault as sender and recipient, and 3% slippage, then calls `swapVia` with at least 97% of the simulated output. The vault checks balances, not the route: it gives up at most the amount in, must gain at least the minimum, and promised funds stay covered; the allowance is exactly the amount and is cleared after. Vaults from before keep their v3 path.
- **What the keeper cannot do.** It cannot move funds anywhere but to the wallets in a posted round. It cannot post more than the vault holds unpromised, or swap below the threshold or with a zero minimum output. Anyone may pay any listed wallet with its proof.
- **Where it shows.** The token page shows a **Creator rewards** card with the strategy, settings, what has gathered toward the threshold and the latest rounds. The admin keepers card shows the `creator` job.

## X and website allocations (Malik, 10 November)

A V2 launch on a public EVM test network can split the creator's 30% between up to 8 wallets, X accounts and websites.
The launch deploys `contracts/evm/v2/ElpidaV2IdentityAllocation.sol` (NOT AUDITED) with this keeper as its verifier.
- **Rows.** Wallet rows are paid directly. An X or website row is held until its owner proves control.
- **Verification on the token page (Allocations card, "Verify ownership").** The owner connects the wallet that should receive the share and signs a claim message.
  - Website: they add a DNS TXT record at `_elpida.<domain>` with the given value; the server checks it.
  - X account: they sign in to X as that handle.
  - The server (`apps/api/v2-identities.mjs`) then has the network's V2 keeper bind that wallet, once.
- **Payouts.** "Collect and pay out" collects the token's fees from the pool and pays a row. Anyone may press it; the money goes only to the row's wallet.
- **Limits.** Nobody, including the creator and the keeper, can take a held share, and a bound wallet cannot be changed.

**X sign-in needs an X developer app.** Set `ELPIDA_X_CLIENT_ID` (and `ELPIDA_X_CLIENT_SECRET` for a confidential app) and `ELPIDA_X_REDIRECT_URI=https://elpida.fun/api/rewards/x/callback` in Railway. Without them, X shares stay held and the button says so; websites work without any setup.

## USDC payouts (Malik, 10 November)

The trader airdrop and holder rewards pay **only USDC**, on every EVM test network that has a USDC distributor pinned.
The flywheel is unchanged. Solana is a later phase (it needs a program upgrade and a devnet SOL/USDC pool).

- **Contract** `contracts/evm/v2/ElpidaV2UsdcDistributor.sol` (VERSION 2): the same rounds, Merkle leaves, claim window
  and push payouts as `ElpidaV2Distributor`, but a root may only be posted in USDC. Its operator (the keeper) can also
  `convert(asset, amountIn, minOut, path)`: an asset it holds (or the native coin, wrapped first) to USDC through the
  network's Uniswap v3 SwapRouter02, along a path that must start at that asset and end at USDC, keeping the USDC.
  It cannot send anything anywhere else. One per kind per chain; it copies its source distributor's schedule.
- **No hook redeploy.** The hook still pays the old distributors. At each round's end the keeper posts a one-recipient
  round there that pays the USDC distributor (published like any round), converts what arrived (at least 97% of a fresh
  QuoterV2 quote; direct pool or through the wrapped coin, 0.05% / 0.3% / 1% tiers), then posts the real round in USDC.
- **Airdrop:** every asset with a route moves and is converted; the USDC pool is split by the same rules (fees in USD,
  qualification, linked wallets, $ minimum carried forward in USDC).
- **Holder rewards:** a token is due when its pending share's USDC quote reaches the threshold (so a priced-by-route
  pair such as a test stock counts too). Due shares move per asset, are converted, split back pro rata and paid in one
  USDC round. USDC a token cannot pay yet (no eligible holders) is kept for it.
- **No route, no move.** An asset with no Uniswap v3 path to USDC (an unseeded test stock, a chain whose router is not
  SwapRouter02, e.g. BNB Chain testnet's PancakeSwap router) stays in the old distributor until a route exists. The
  operator panel's keeper card names what was not converted and why.
- **Keeper gas:** when native coin moves to USDC, the keeper tops its own wallet up to `ELPIDA_V2_KEEPER_GAS_TARGET`
  (default 0.05 of the native coin) from it, never more than `ELPIDA_V2_KEEPER_GAS_SHARE_BPS` (default 1000 = 10%) of
  that move, as a second recipient of the same published round. Analytics show it as keeper gas, not as a payout.
  USDC-paired fees cannot pay gas, so a chain with little native-coin volume still needs the keeper funded by hand.
- **Already-posted rounds** keep paying from the old distributors as before; only unpromised balances move.
- **Analytics:** the moves are internal (not payouts) and hidden; a conversion takes the asset out of the vault and adds
  its USDC; payouts show in USDC.
- **Turning it on:** operator panel → Launchpads → the V2 card → *Deploy USDC payout distributors* (2 confirmations),
  then pin `usdcAirdrop` and `usdcHolder` in `networks.mjs` (`v2.shared`). Until pinned, nothing changes.
- **Tests:** `tests/v2-usdc-rewards.test.mjs` (the contract's guards; native, USDC and an unrouted stock through both
  jobs on real contracts; the analytics; the browser deploy).

### Every EVM test chain (11 November)

- **Payout stablecoin per network** (`packages/core/payout-stable.mjs`): a network's pinned `payoutStable`
  ({ address, symbol, decimals, test }) or else its configured USDC. Robinhood Chain pays **USDG**; test chains with no
  official test stablecoin (BNB Chain testnet: no Circle USDC; Robinhood Chain testnet: no official test USDG, only
  unofficial copies) use **Elpida's labelled, no-value test dollar** (`contracts/evm/testnet/ElpidaTestDollar.sol`:
  "Elpida Test USDC/USDG (no value)", `tUSDC` / `tUSDG`, 6 decimals, public faucet, refuses mainnet chain ids).
- **Operator panel → V2 card → Set up tUSDx for payouts** (4 confirmations, 0.01 of the native coin): deploys the
  test dollar, takes 1,000 from its faucet and opens a full-range 1% native/test-dollar pool at the oracle price; the
  position stays in the operator's wallet. Then *Deploy tUSDx payout distributors* as on Base and Sepolia, and pin
  both the distributors and `payoutStable`.
- **PancakeSwap v3** (BNB Chain): `ElpidaV2UsdcDistributor` VERSION 3 takes `routerDeadline` (true for routers whose
  `exactInput` takes a deadline). The keeper also quotes PancakeSwap's 0.25% and the 0.01% tiers.
- Analytics label the payout stablecoin by its symbol at $1, whether or not any token pairs with it.
- Tests: `tests/v2-payout-stables.test.mjs` (per-network choice, a deadline-style router converting, the test-dollar
  setup with its pool and the distributors deployed on it).

