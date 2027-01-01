# Solana on Raydium LaunchLab

Malik decided on 15 December 2026 that Elpida's Solana launches go through **Raydium LaunchLab**, with Elpida registered as a LaunchLab *platform*. Elpida's own Solana program (`contracts/solana`) stays on devnet and gets no mainnet deploy.

## How it works

- **Launching.** A launch calls LaunchLab's `initializeV2` with Elpida's platform. The creator's first buy goes in the same transaction. The token has a 1B supply and 6 decimals, and its Metaplex metadata comes from the details Elpida stages, as for every launch.
- **Starting market cap.** There are two curves, as on the EVM chains. Both are solved at the SOL price at launch time (`packages/solana/launchlab.mjs`, `elpidaCurve`):

  | Launchpad | Starts at | Graduates at | Launch fee |
  |---|---|---|---|
  | `lowcap` | $3K | $30K | none |
  | `standard` | $20K | $100K | none |
- **Trading fees.** Every curve trade pays 1.25%:
  - Raydium's trade fee, set in its global config (0.25% on devnet);
  - 1% for Elpida's split, 50/30/20 as on the EVM launchpads (Malik, 15 December 2026).

  On-chain, all of that 1% is LaunchLab's platform fee and the creator fee is 0% (`scripts/launchlab-platform.mjs set-fees --fee-bps 100 --creator-fee-bps 0`). Malik wants creators to claim per token, and LaunchLab can't do that: `claimCreatorFee` takes only the creator wallet, and that wallet's vault also collects its fees from other LaunchLab platforms. So the claim wallet sweeps the platform fee vault with `claimPlatformFeeFromVault`, and the keeper splits each sweep 50% to the monthly trader airdrop, 30% to the creators of the tokens that earned it, and 20% to the treasury. The first devnet platform was created at 0.75% / 0.25%.

- **Launch fee.** $10 in SOL at the on-chain Pyth price, rounded up (Malik, 15 December 2026: it keeps spam launches off Elpida and pays for running the site). The fee is a SOL transfer to the record's `launchFee.treasury` inside the launch transaction. Launching straight on LaunchLab skips it, so:
  - the indexer records what the treasury gained in each launch transaction;
  - launches since `launchFee.since` that paid less than `launchFee.minLamports` (0.02 SOL, which is $10 only if SOL reaches $500) are left out of the listings;
  - the browser's own chain reads drop the same mints (`/api/public/launchlab/unlisted`);
  - such a token's page still opens by its address, and its trades still pay Elpida's fee.

  With a first buy, the launch transaction leaves out the compute budget instruction, because eight instructions already get enough units by default. That keeps it near 1,190 bytes with the longest name and symbol.
- **Graduation.** Raydium migrates a complete curve into a CPMM pool by itself. The pool uses the platform's CPMM config, which is 1% on devnet. Elpida's Fee Key NFT receives 10% of the pool's LP, and the other 90% is burned.
- **Indexing.** Terminals and aggregators index LaunchLab pools from the first trade.
- **What it doesn't have, compared with the EVM chains:**
  - the 90% anti-snipe fee in the first minute;
  - stock pairs;
  - the on-chain split. The keeper does the split from the platform fee wallet instead.

## Files

| What | Where |
|---|---|
| Client: PDAs, decoders, curve maths, presets, instructions | `packages/solana/launchlab.mjs`, checked against Raydium's SDK in `tests/launchlab.test.mjs` |
| Platform script: `configs`, `create`, `set-fees`, `status`, `keygen` | `scripts/launchlab-platform.mjs` |
| Platform record per cluster | `deployments/solana-<cluster>-launchlab.json` |
| Server config (`net.launchlab`) and `/launchlab.mjs` | `apps/api/server.mjs` |
| Browser: list, quote, buy, sell, launch | `apps/web/launchlab-wallet.mjs`, called from `apps/web/solana-wallet.mjs` |
| Launch form: $3K / $20K picker on Solana | `apps/web/launch-flow.mjs` (`solanaLL`) |
| Public index: pools, launches, trades, candles, logos | `packages/indexer/launchlab-sync.mjs`, run by `SolanaIndexer` beside the Elpida program (devnet) or alone (mainnet) |
| Keeper: fee claims, treasury, creator payouts, trader airdrop | `apps/api/launchlab-keeper.mjs` |
| Creator claims: signed request, token page card | `apps/api/launchlab-claims.mjs`, `apps/web/launchlab-creator-view.mjs` |
| Tests | `tests/launchlab.test.mjs`, `tests/launchlab-site.test.mjs`, `tests/launchlab-indexer.test.mjs`, `tests/launchlab-keeper.test.mjs` |

## Status

| Network | Platform | Admin, fee claims and Fee Key |
|---|---|---|
| Devnet | `5VjhesfacnYSDaY1B36kQy8qrkzcGMkTrP93J4cUohQT`, created 15 Dec 2026 | `FeUWF…KaH8`, the devnet deployer |
| Mainnet | not created yet | see below |

On mainnet the roles are separate wallets (Malik, 15 Dec 2026):
- a fresh admin keypair, used to create the platform and change its fees, then kept offline;
- the keeper as claim wallet: a separate keypair that only the server holds;
- a Squads vault for the Fee Key NFTs, which also takes the $10 launch fees and the 20% treasury share.

### Mainnet runbook

Malik runs every step that signs. Nothing here runs from the site.

1. **Squads vault.** Create it at app.squads.so. Use its **vault** address, not the multisig account address.
2. **Keys.** Run `node scripts/launchlab-platform.mjs keygen --out <file>` twice: once for the admin, once for the keeper. It prints only the address. Fund the admin with about 0.02 SOL and the keeper with about 0.06 SOL, which covers its 0.05 SOL gas reserve.
3. **CPMM config.** `configs --cluster mainnet` lists Raydium's mainnet CPMM fee configs. Pick the 1% one.
4. **Platform.** `create --cluster mainnet --keypair <admin file> --claim-wallet <keeper address> --nft-wallet <vault> --treasury <vault> --fee-bps 100 --creator-fee-bps 0 --platform-lp-pct 10 --cp-config <id>`. Do a dry run first, then add `--yes`. The platform account's rent is about 0.003 SOL. The command writes `deployments/solana-mainnet-launchlab.json` with `launchFee`; commit it in a PR.
5. **Server** (the mainnet site):
   - `ELPIDA_SOLANA_CLUSTER=mainnet`;
   - `SOLANA_RPC_URL` and `SOLANA_RPC_URLS`, comma-separated. The RPC proxy, the indexer and the keeper move to the next URL when one is rate-limited;
   - `ELPIDA_LAUNCHLAB_KEEPER_KEY`, the keeper keypair JSON. The treasury defaults to the record's `launchFee.treasury`.
6. **Test.** One small launch with a first buy, two or three trades, a fee sweep and a creator claim. Then check the vault received the launch fee and the 20%.

The keeper is a hot wallet. Between sweeps it holds the 50% airdrop pool (for up to a month) and the creators' unclaimed 30%.

## Indexing

- **Pools:** `getProgramAccounts` on LaunchLab, filtered by `PoolState` size and Elpida's platform id.
- **Launches and trades:** every launch and trade on the platform lists the platform account. One cursor over `getSignaturesForAddress(platform)` finds them all, and amounts come from the pool and fee vault balance changes.
- **Logos and details:** each token's Metaplex URI goes into `token_meta`, so the server keeps the staged logo and details (`retainPublished`) past their 7-day staging window.

## Keeper

`apps/api/launchlab-keeper.mjs` runs when the server has `ELPIDA_LAUNCHLAB_KEEPER_KEY` (the platform's fee-claim wallet, as a keypair JSON) and `ELPIDA_LAUNCHLAB_TREASURY`. Every hour it:

1. Claims the platform fee vault once it holds at least 0.01 SOL, and unwraps the claim to SOL.
2. Sends 20% of each claim to the treasury.
3. Reserves 30% for creators.
4. Keeps 50% for the trader airdrop.

It refuses to start unless the platform record says 1% platform fee and 0% creator fee.

**Legacy fee vaults (Raydium's fee vault migration, changelog 2026-12-07).** From 7 Dec 2026 13:00 UTC to 21 Dec 2026
13:00 UTC, LaunchLab accepted a platform's legacy fee vault, PDA `[platform_config, quote_mint]` with no prefix, as well
as the current `[platform_fee_vault_seed, platform_config, quote_mint]`. Bots on a Raydium SDK older than 0.2.88-alpha
paid Elpida's 1% into the legacy one (PEPE, 15 Dec: 11 trades, 0.0457 SOL). The keeper swept those "stray" vaults
before the cutoff. After it, LaunchLab refuses legacy vaults and Raydium's admin moves what is left into the current
vault, where the normal claim picks it up, so the keeper skips them (`LEGACY_FEE_VAULT_CUTOFF`). Any stray sweep that
fails is logged as `launchlab_stray_claim_failed` and skipped, so it never holds up the treasury share, creator payouts
or the airdrop.

**Creator fees, per token.** `payCreator(mint)` pays a token's creator 30% of the fees of that token's curve trades, minus what was paid for it before:
- It counts only trades a claim has already swept: trades up to a minute before the last claim, and only those after `feesChangedAt`. Before that date, LaunchLab paid creators its own creator fee.
- The money always goes to the creator recorded in the pool account on chain, never to whoever asked. One wallet's tokens are paid separately.
- A payout is never larger than the creators' reserve and never smaller than 0.001 SOL.
- Payouts are journaled like every other transfer.

On the token page, the creator fees card shows what is claimable now, what waits for the next sweep and what was paid. The creator wallet signs one message (`creatorClaimMessage`: the token, the network and the time) and the server calls `payCreator` for that token only:
- `GET /api/public/launchlab/creator-fees/<mint>`;
- `POST /api/launchlab/creator-claim`.

A signature works for five minutes and only once. The money still goes to the pool's creator, whoever asks.

After each calendar month (UTC) it pays that month's trader airdrop by the published rules, the same as on EVM (EWPR, `ewprAssetRound`; December 2026's round used older, looser ones): $100 traded, 8 trades of $1 or more, 4 active days over 2 weeks and $1 in fees, counted over all of a trader's Solana trades together. Each asset's pool is shared by score among the qualifying traders who traded in that asset. Nobody gets more than the fees they paid to Elpida in that asset that month (the 1%, without Raydium's 0.25%; `maxRewardBps`, as on EVM); what the limit leaves stays in the pool. Trades after graduation do not count: the pool is open to outside liquidity, so a trader could earn their own fees back. Creators are excluded, and shares under $1 carry over to the next month; with nobody qualifying the whole pool does. If a price is missing the round waits for it, up to three days. Linked wallets are not detected on Solana. Payouts go out as pushed SOL transfers in batches fixed when the round is planned.

Every transaction is signed and its signature journaled before it is sent. After a timeout or a restart, the keeper asks the chain whether the transaction landed, so nobody is paid twice. The keeper keeps 0.05 SOL for gas and never pays that out.

## Creator splits (16 December 2026)

The creator's 30% can go to one wallet (the default), or be split between up to 8 recipients: Solana wallets, X
accounts, websites and GitHub accounts or repositories (`packages/core/creator-split-doc.mjs`).

- **Fixed at launch.** The launch form's split is saved in the token's metadata JSON (`creatorSplit`). The launch writes
  that JSON's IPFS address on chain in the token's metadata, and the address is a hash of the bytes (`bafkre…`), so the
  split cannot change afterwards. A memo would not fit: the launch transaction is already up to 1,220 of 1,232 bytes.
- **Keeper.** It reads each token's split once (`splits` table), checks the bytes against the address, and keeps it.
  While the metadata cannot be read, nobody is paid. A token with no split, or with a split that is invalid, pays its
  pool's creator 100%. Each row earns its share of the token's creator fees, and each row is paid on its own
  (`creator_payouts.idx`).
- **Claims.** Every wallet row claims its own row on the token page, signing a text that names the row. X, website and
  GitHub rows are held until the owner verifies through the same checks as EVM allocations (`v2-identities.mjs`: X
  sign-in, a DNS TXT record, or a GitHub file or gist). The keeper then binds the payout wallet once
  (`split_bindings`).
- Holder strategies ("Share fees with holders", "Buy a reward token") come after the Solana holder index.

## USDC pairs (16 December 2026)

Tokens pair with SOL or USDC. A pair is offered where the platform record lists Raydium's global config for it
(`globalConfigs.USDC`: mainnet `8gj14w…`, devnet `4wHbNk…`, whose mint is Raydium's devnet USDC `USDCoct…`, not
Circle's faucet mint). Raydium's USDC config charges the same 0.25% protocol fee and has no minimum raise, so the $3K and
$20K curves fit; they are priced at $1 per USDC and need no SOL price, but the $10 launch fee is still paid in SOL.

- Trading: USDC tokens are bought and sold from the wallet's USDC account (no wrapping); a little SOL pays network fees.
- Index: each trade records its quote mint (`quoteMint`); trades version 3 re-reads the platform's history once.
- Keeper: one ledger per asset (`asset` column; older rows are SOL). The USDC fee vault is swept on its own; the
  treasury's 20% goes to its USDC account, a USDC token's creator is paid in USDC, and each asset has its own monthly
  airdrop round (`YYYY-MM:USDC`), weighted by trading in that asset. USDC payouts may open recipients' USDC accounts,
  so the claim wallet needs a little SOL for rent; minimums: 1 USDC per sweep, 0.10 USDC per creator payout.
- Tokenized stock pairs need a Raydium global config per stock mint, which only Raydium can create (below).

## Tokenized stock pairs (16 December 2026, waiting on Raydium)

Every Ondo stock on Solana can be a quote asset (Malik: "we need all stocks on solana"). On 16 December Jupiter's
verified list had 462 Ondo stocks, and all 462 read the same on chain: Token-2022, 9 decimals, Ondo's mint authority
`9foMHs…cUxD`, the reviewed extensions, none paused, no hook. Everything is built and **off** until Raydium creates a
LaunchLab global config per stock. Raydium has already registered TSLAon for CPMM and CLMM (the `support_mint` accounts
exist), so a curve paired with it can graduate. Our request went to Raydium through their contact form on 16 December.

- Record: `stockQuotes` in `deployments/solana-mainnet-launchlab.json` lists the stocks on, as `{ mint, configId,
  symbol, name }`. `node scripts/launchlab-platform.mjs stocks --cluster mainnet` finds Ondo's stocks in Jupiter's
  verified list, checks each mint on chain, and counts those registered for CPMM and those with a LaunchLab config;
  `--write` puts every stock with a config in the record (commit it in a PR). Jupiter is only the discovery: the
  on-chain check decides, and the browser repeats it.
- xStocks (18 December 2026, Malik: "Yes proceed with that"): Malik's run found 25 xStocks with a LaunchLab config and 0
  Ondo stocks. xStocks are quotes too: `stocks --write` records every xStock with a constant-product config that passes
  the mint check, with Backed's mint authority (the one most xStocks share, printed by the run) and its decimals. Every
  xStock carries an issuer permanent delegate: Backed can move tokens out of any account, curve vaults and pools
  included. Malik accepted that risk (the launch form's warning boxes were removed on his ask, 18 December 2026). Prices come from Jupiter, like
  Ondo's (no EVM fallback). The stock region list applies; Backed's own country list has not been read.
- Safety: before a stock is offered, launched with or traded, its mint is read. The pair is refused if the mint is not
  Ondo's (mint authority, 9 decimals), Ondo has paused transfers, a transfer hook is on, new accounts start frozen, or
  it carries an extension we have not reviewed. Ondo also holds a freeze authority over every account, the pool's vault
  included; that cannot be checked in advance and is the main risk of a stock pair.
- Price (`apps/api/solana-stock-prices.mjs`, `/api/solana-stock-prices`): Jupiter's Price API v3 (18 December 2026,
  Malik: "Switch to Jupiter", because Pyth's Hermes needs a key from a paid plan). It is the token's last swapped price on
  Solana, after Jupiter's own checks, read with `JUPITER_API_KEY` once a minute for the record's stocks in one call.
  Elpida only uses it when the mint still passes the issuer check, the token has at least 25,000 USD of liquidity across
  its pools, and the last swap is no more than four days old (Jupiter's block id against the current slot). For an Ondo
  stock, Ondo's own EVM feed for the same token is the fallback, and wins when Jupiter's price is more than 2% away from
  it. Without a fresh price the launch form does not offer the stock; trading continues.
- Trading and launching use Token-2022 accounts for the stock; the $10 launch fee is still paid in SOL.
- Keeper: the stock's fee vault is swept like USDC's, and payouts use `TransferChecked` (Token-2022). Minimums: 0.005
  of a share per sweep, 0.001 per creator payout.

## Swap for Ondo stocks on Solana (18 December 2026)

While stock pairs wait on Raydium, the Swap page on Solana trades SOL, USDC and every Ondo stock in Jupiter's verified
list, both ways (Malik: "Build the swap").
- Server (`apps/api/solana-swap.mjs`): asks Jupiter's Swap API v2 for an order (`/swap/v2/order`, Metis router only,
  version 0 transactions) and relays the signed transaction to `/swap/v2/execute`. Needs `JUPITER_API_KEY`; without it
  the page says swap is not available. Only tokens whose mint Ondo minted are listed: on 18 December Malik's run of
  `launchlab-platform.mjs stocks` found 484 "ondo" tokens in Jupiter's verified list, 9 of them not minted by Ondo
  (BLKGRWon, MAG7Xon, YLD5on, BIG5on, BLKHIon, BLKDIGon, YLD8on, BRAINon, SPYSHIELDon). A stock's mint is read before each order and refused while Ondo has paused it
  or a transfer hook is on.
- xStocks (18 December 2026, Malik: "Add them to Swap", then "Add all to swap"): every xStock in Jupiter's verified
  list is listed, when its mint has Backed's mint authority (the record's, or `XSTOCKS_MINT_AUTHORITY`) and the decimals
  Jupiter lists. Backed's permanent delegate is allowed; a pause or a transfer hook is refused before each order.
- Notices (18 December 2026, Malik: "drop the notice totally"): the Swap page and the launch form's pair step carry no
  issuer or US-persons line; buying a stock still follows the stock region list.
- Page (`apps/web/solana-swap-view.mjs`): before the wallet signs, the transaction must be paid and signed only by the
  visitor and call only Jupiter, the token programs, compute budget and Lighthouse (`solana-swap-check.mjs`); the new
  order may not give less than the quote shown, beyond the chosen slippage.
- Region: buying a stock follows the stock region list; selling stays open.
- No Elpida fee yet: Jupiter's referral fee needs a referral account set up first.

## Paying or receiving SOL on a stock pair (19 December 2026)

Malik: "there should be a drawdown in first dev mandatory buy to pay in either native sol or the tokenized stock ... and
when selling be able to choose selling in native sol or tokenized stocks as it is on evm chains".
- Launch: on a stock pair on mainnet, the first buy can be paid in SOL. The SOL is swapped into the stock through
  Jupiter (the server's Solana swap, Metis router only) in its own wallet confirmation, then the launch buys with what
  the swap delivered. If the launch then stops, the converted amount is remembered in the browser and the next attempt
  uses it without converting again; it is cleared after a launch.
- Token page: the trade bar's currency picker offers SOL on any token paired with another asset (a stock or USDC). A
  buy swaps SOL into the pair asset through Jupiter, then buys on the curve (or the Raydium pool after graduation) with
  exactly what the swap delivered. A sell sells for the pair asset, then swaps exactly what the sale paid into SOL. Two
  wallet confirmations; if the second stops, the pair asset stays in the wallet. Jupiter's leg has 1% slippage, and
  the SOL floor on a sell is scaled to what the sale actually paid.
- Every Jupiter transaction is checked before and after the wallet signs (`solana-swap-check.mjs`). Not on devnet:
  Jupiter runs on mainnet only.

## After graduation (16 December 2026)

A graduated token trades in the app on its Raydium CPMM pool (`packages/solana/cpmm.mjs`). The pool sits at the CPMM
program's PDA over the platform's CPMM config (`cpConfigId`) and the two mints in byte order, which was checked
against Raydium's API for two graduated LaunchLab pools. The pool layout was checked field by field against one of them.

- Quotes follow raydium-cp-swap: the trade fee (and the creator fee when it is taken on the input) is rounded up, the
  output is rounded down, and the fees booked on the pool are left out of the reserves.
- A trade is one `swap_base_input`, with SOL wrapped for it and unwrapped after. Elpida takes no fee on it: Raydium's
  pool fee applies, and Elpida's share comes from its Fee Key LP fees (below).
- The token list and the index price a graduated token from its pool's reserves, not the closed curve. Trades on the
  pool are not indexed yet, so volume stops at graduation.
- When the pool cannot be read, the page links to Raydium, as before.

## LP fees through Squads (17 December 2026)

At graduation LaunchLab locks 10% of the pool's LP for Elpida, and Raydium's locking program mints a Fee Key NFT to the
platform's NFT wallet, the Squads vault. Only the vault can collect, so collection is a Squads proposal (Malik's
choice, 17 December; the alternative was to move the NFTs to the hot keeper wallet).

1. `node scripts/launchlab-lp-fees.mjs --cluster mainnet --rpc <your RPC>` (read only) finds the vault's Fee Keys for
   Elpida's graduated pools and prints base58 transactions. Each one collects for several pools
   (`packages/solana/launchlab-lp-fees.mjs`, `packages/solana/raydium-lock.mjs`).
2. In Squads: Developers → TX Builder → Create transaction → Add instruction → Import base58 encoded tx. Paste it,
   Add instruction, then Run Simulation, which must pass. Initiate; two members approve, then execute. The vault pays
   the network fee and the rent of any new token account.
3. The SOL (or USDC) side goes to the keeper's claim wallet. The keeper reads its account's new transactions hourly,
   credits each transfer from a graduated pool's quote vault to that token (`lp_income`), and splits it like a fee
   claim: 20% treasury at once, 30% to the token's creators (claimable on the token page, by its split), 50% to the
   airdrop. The token side stays in the vault.

Built from Raydium's published interface (raydium-io/raydium-cpi, locking-cpi). No Elpida token has graduated yet, so
it has not run on mainnet; Squads' simulation checks every transaction before anyone signs.

## Share fees with holders (21 December 2026)

Malik chose the rules on 17 and 21 December: the creator's whole 30% goes to holders, paid in **USDC (preselected) or
SOL**, pushed by the keeper; a holder who needs a USDC account opened pays its rent from their share; a share too small
to send waits for the token's next round. SOL and USDC pairs only for now (stock pairs and reward tokens come later).

- **Fixed at launch.** The launch form writes `holderRewards` `{ version: 1, asset, thresholdUsd, minimumHoldingUsd,
  minimumHolding }` into the token's metadata JSON instead of a `creatorSplit` (one or the other;
  `packages/core/creator-split-doc.mjs checkedHolderRewards`). Its IPFS address is in the token's on-chain metadata.
  Such a token has no claim rows, so nobody can claim its creator share.
- **Snapshots.** Every hourly tick the keeper takes the day's snapshot of the token's balances (its token accounts, one
  `getProgramAccounts` call), keeps four days, and counts a wallet only if it is in the last two daily snapshots, by the
  smaller balance. Program-owned accounts (the curve, pools, vaults: any off-curve owner), the creator, the claim wallet
  and the treasury never qualify; nor do wallets under the minimum holding (whole tokens, and the USD value at the
  token's price now: the larger applies; no price, the round waits). Up to 500 largest holders per round.
- **Rounds.** When the token's unspent creator share is worth the threshold (SOL at the reference price, USDC at $1),
  a round reserves it, swaps it into the payout asset if that is the other one (`apps/api/launchlab-holder-swap.mjs`,
  Jupiter, `JUPITER_API_KEY`), and pays holders by balance in journaled batches. Each step resumes after a restart; the
  swap is journaled by its signature.
- **The swap is checked on balances.** Before signing, Jupiter's transaction is simulated: the claim wallet may lose at
  most the round's amount of the input asset (plus 0.01 SOL for fees), must lose nothing else, must receive at least
  Jupiter's minimum, and the price must be within 3% of the reference. Only the programs a swap uses are allowed.
- **Where it shows.** The token page's Allocations card shows the payout asset, what has gathered toward the next
  round, the minimum holding and the latest rounds with their transactions.

## Not built yet

- Indexing trades on graduated tokens' CPMM pools (volume, charts after graduation).
