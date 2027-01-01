# ELPIDA V2.0 — Rewards analytics (roadmap step 5, first part)

8 November 2026, branch `v2-analytics` (on top of `v2-vaults`). The analytics page gains a **Rewards** section,
built from the V2 contracts' events only:

- **Countdowns** to the end of the current trader-airdrop round (calendar month, UTC) and holder-reward round
  (fixed period). The end time is the one the distributor contract fixed. The page ticks every second and reloads when
  a round ends.
- **Vault sizes:** the trader airdrop, holder rewards and flywheel, in dollars when the chain's price is fresh (with
  the asset amount beside), plus the 7-day change and a daily chart of all three. A vault's size is its exact share of
  every token's running fee total (`splitAccrued`, as the hook computes it) less what it has paid out or spent. So it
  grows with every trade, whether or not the hook has paid it over yet.
- **Airdrop distribution:** for the latest round, how many traders were paid, the median, smallest and largest
  payouts, the top 1%'s share, and payouts by size band. Below that, every round with its pool, recipients, paid,
  unclaimed and posting transaction.
- **Check your payouts:** any wallet's airdrop and holder-reward payouts, with transaction links.
- **Flywheel:** cycles run, amount spent, tokens burned, and each buy-and-burn with the supply after it.

Server: `apps/api/v2-rewards-service.mjs` keeps one read-only `V2RewardsIndexer`
(`packages/indexer/v2-rewards.mjs`) per network with a pinned V2 deployment
(`networks.mjs` → `v2.shared`: hook, airdrop, holder, flywheel, block). It serves `/api/public/v2-rewards` and
`/api/public/v2-rewards/payouts?wallet=`. Mainnet entries are ignored. With no deployment pinned (today), the API
returns `{deployed: false}` and the page hides the section rather than showing invented figures.

UI: `apps/web/v2-rewards-view.mjs` and `.rw-*` styles in `docs.css` (CSP-safe: widths are set through CSSOM). Checked
in Chromium at desktop (dark) and phone (light) widths with figures from a local-chain run: two tokens, 24 days of
trading, a posted and paid round of 240 traders, and two flywheel burns.

Tests: `tests/v2-rewards-indexer.test.mjs` checks:
- vault sizes against the hook and vault balances, and the daily series;
- rounds, statistics and countdowns against the contracts;
- flywheel burns, wallet lookups, and that syncing again changes nothing;
- the service: hidden without a deployment, never on mainnet, no stale dollar figures.

`tests/api.test.mjs` covers the new routes.

Still to do in step 5: the V2 trading indexer, so V2 tokens list and trade on the site; the launch form's fee selector
and split preview; operator-panel deployment of V2 and its vaults; and the keepers that post rounds and run the
flywheel.

## Headline (Malik, 10 November)

The top of the analytics page now leads with where the fees go (`apps/web/analytics-headline.mjs`): **Paid to holders**
(holder rounds paid, plus what is waiting in the holder vault), **Earned by creators** (the creators' 30% of every V2
fee, from the hook's fee ledger on EVM and each pool's ledger on Solana), **Flywheel buybacks** (spent, and how many
coins were bought and burned, with a link to every burn) and the **Airdrop vault** (with a link to every airdrop round);
then V2 fees collected, coins launched, graduated and stock pairs in use. Sources: `/api/public/v2-rewards` (each chain
now carries `fees: [{asset, total, creator}]`) and `/api/public/analytics` (all chains). Tiles whose source is not
deployed are left out, never shown as zero; dollars only with a fresh price. Fees for Model 10 tokens are not in the
fee tile: their trades carry no fee field, so they would have to be estimated. Tests: `tests/analytics-headline.test.mjs`
and the creator-share check in `tests/v2-rewards-indexer.test.mjs`.

## Airdrop payouts page (1 January 2027)

`#/payouts` lists every payment of the monthly trader airdrop with its explorer link; `/payouts/<YYYY-MM>` is the same page at an address whose link preview is that month's picture (`/payouts/<YYYY-MM>/card.png`, 2400 × 1260). The Analytics page's Trader airdrop card links to it and downloads every payment as a spreadsheet (`/api/public/airdrop-payouts.csv`, `?month=` for one month).

- Sources: the distributors' `Claimed` events on EVM chains (moves into a USDC distributor and keeper gas are not payments) and, on Solana, the sends in the LaunchLab keeper's ledger that have a signature. Nothing is entered by hand, so a month appears once its first payment lands (reports are kept 30 seconds).
- A chain with nothing paid for the month says "No payout". A posted round whose payments have not gone out says how many are waiting. A chain whose index is failing, or Solana on a server without its keeper, says its records can't be read.
- Dollar values use the hourly price at the payout (`price-history.mjs`), so a shared figure does not move later. Without one, today's price is used and the spreadsheet says so; without either there is no dollar value.
- Code: `apps/api/airdrop-payouts.mjs`, `apps/api/payout-graphic.mjs`, `apps/web/payouts-view.mjs`; tests: `tests/airdrop-payouts.test.mjs`.
