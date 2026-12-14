# Wallet profiles and agreement records

## Before enabling a release

- Review the Terms of Use, Privacy Policy, restricted locations, operator access and retention period with the owner and counsel. The initial browsing notice and optional analytics choice remain separate. The signed record is the wallet agreement. A public status lookup can show whether an address has agreed.
- Use a single API process per site with a persistent private data directory. The production file is `wallet-profiles.sqlite` in the configured data directory. Local previews can have a port prefix. Port zero uses memory for tests. Never expose the directory through a web server.
- Confirm private backup coverage after deployment using the [off-site restore drill](RAILWAY_BACKUPS_AND_MONITORING.md#wallet-agreement-recovery). The scheduler seals the SQLite database separately, including committed WAL data. Public exports omit it. Restrict access to authorized operators and retain the encryption key independently. A missing file starts empty and loses usernames and agreement history.
- Allow time and disk space for the initial wallet activity indexes on each EVM and Solana trade database. Verify a representative copy before rollout. Check wallet reads with stale and missing indexes and confirm browsing still works when a profile lookup fails.
- Verify the canonical HTTPS origin, including reverse proxy settings. Status, name lookups, each agreement and each profile change use same-origin JSON requests with the site's CSRF header. Pending requests expire after five minutes and are lost on restart. Rolling deployments with multiple API processes need shared challenge storage and a common database before scaling.

## Behavior to verify on staging

1. Open a token in a fresh browser. Review the browsing notice, decline optional analytics and browse disconnected. Expand Locked supply on a supported network and collapse it again.
2. Connect a test wallet. Review both documents. Decline the signature and confirm the wallet stays disconnected. Retry and sign a message, then skip the optional username. Reconnect and verify that the same documents require no repeat signature.
3. Use My profile to set, edit and remove a username. Try a second wallet and a case variant of an existing name. Follow and unfollow a test profile, then check the respective lists. These signed public connections are separate from Pulse's device-only watchlist.
4. Verify a trade link, the full address and the chain explorer. Compare token holdings and recent activity with test data. Holdings use visible Elpida listings, indexed EVM transfers and confirmed Solana token accounts. Creator fees are lifetime launch totals across recipients. Activity shows up to 100 recent indexed trades per wallet on the selected chain.
5. Test a document change on staging. Update the terms or privacy version with its text. Both sides hash the rendered document data, including the restricted jurisdictions. Previously accepted wallets must sign at their next connection when the digest changes.

## Profile dashboard checks

- Open `#/profile` from the navigation or account menu. Switch test accounts and disconnect. The shortcut should follow the current wallet. A copied public profile URL should keep its original address.
- Use the chain icons and names to filter Holdings, Activity, Launches and Creator fees. Check keyboard navigation and Escape. The profile filter leaves the signing network alone. Solana accounts stay separate.
- Compare balances with indexed transfers. Interrupt one RPC on staging after a successful sync and check that saved results are marked delayed. A missing index should offer a retry. Other networks should stay visible.
- Compare 7D, 30D, 90D and All with indexed EVM transfers and execution prices. The chart uses current USD rates and the latest spot estimate at the endpoint. Deposits and withdrawals change the total. It does not measure investment returns. Missing prices, incomplete indexes and histories over the query limits suppress the chart.
- Check unrealized P&L against the indexed position with a known cost basis. Unknown cost or mismatched balances should leave it blank. Save a position image with the default settings and confirm the name and absolute amounts are hidden. The token link should contain no wallet address.

## PnL studio checks

- Open Share PnL from a profile holding and from Your position on the same token. Compare the wallet, network, token, balance and cost basis. Total P&L combines realized gains and losses with the open position. Total return divides this by the cost of all indexed buys, including tokens since sold. USD figures use the current quote rate and exclude gas.
- Verify the default 3840 × 2160 landscape preview, downloaded PNG dimensions, copied image and shared file. Story should produce 2160 × 3840. Other formats use the same 3840 px long edge. The return and P&L should be larger than the current price. Enable the name and amounts to check their placement.
- Test a transfer-only holding. Returns should stay unavailable until an average cost is supplied. For mixed purchases and deposits, verify that the profile labels the partial result, the card covers only the tracked amount, and the footer keeps the scope visible. A manual average cost replaces this with an estimate for the entire balance. A manual cost must only produce a labeled open estimate, with no realized figures. Hide the wallet and amounts, export the image and scan the QR to check the token and chain.
- Test portrait and landscape artwork. Automatic layout estimates quiet space and can miss subjects. Adjust the layers before exporting. Saved templates keep artwork and captions in this browser. Reopen a template on a different token and verify the new position supplies its figures.
- Open a copied card link in a private window. Its fragment contains a compressed, flattened image of all visible content at the chosen dimensions. Check the pixel dimensions shown below the image. The editor should report an oversized link instead of silently shrinking the image. Anyone with the link can read it. Use PNG sharing if a destination truncates the link. A shared card is a user-created snapshot, never proof of a balance.

## Scope

Names are public labels. They never select a payment recipient or prove a person's identity. The same address shares a name across networks. Agreements are keyed by wallet, site origin and document digest. Each proof includes the signing network, action, server time, exact signed message and signature. The policies table retains the corresponding document text. Verification supports EVM personal message signatures from externally owned accounts and Solana Ed25519 message signatures. Contract wallet validation is not included. The connection gate applies to Elpida's browser interface. This release makes no changes to contracts or on-chain permissions.

## Native assets and X links

- Holdings adds the current native balance on each selected chain to the estimated total. ETH on Base and ETH on Ethereum are separate balances. The chart covers Elpida token history only. Native assets have no inferred trades, cost basis or historical prices.
- Native reads use validated EVM providers or the confirmed Solana connection. A missing balance or a missing fresh USD rate makes the estimate partial. Check Retry native balances after interrupting a staging RPC.
- Link X and Manage X require the owner's wallet signature. The current public handle changes only after signature verification and, when configured, a matching X login. Removing a link hides it from the profile. The private signed action remains in the agreement database.
- The existing X OAuth client uses ELPIDA_X_CLIENT_ID and ELPIDA_X_REDIRECT_URI with the registered /api/rewards/x/callback endpoint. Confidential clients also use ELPIDA_X_CLIENT_SECRET. The profile flow has separate state and a short-lived browser cookie. It requests read access and saves the confirmed X account ID and handle without storing access tokens. Without OAuth, the public link is marked unverified. Profile links grant no payout rights.
- On staging, test cancellation, a mismatched handle, a successful login and signed removal. Check that a different visitor sees the current link and cannot edit it. Check the homepage, a guide, a token fallback and a newly copied profile URL for the correct deployment's social preview.
