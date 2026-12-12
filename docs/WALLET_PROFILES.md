# Wallet profiles and agreement records

## Before enabling a release

- Review the Terms of Use, Privacy Policy, restricted locations, operator access and retention period with the owner and counsel. The initial browsing notice and optional analytics choice remain separate. The signed record is the wallet agreement. A public status lookup can show whether an address has agreed.
- Use a single API process per site with a persistent private data directory. The production file is `wallet-profiles.sqlite` in the configured data directory. Local previews can have a port prefix. Port zero uses memory for tests. Never expose the directory through a web server.
- Include the file in a **private encrypted backup**, separate from the public data export. Use the SQLite online backup API for a consistent snapshot including committed WAL data. Restrict access to operators handling agreement records. Restore into an isolated directory and run `PRAGMA integrity_check` before relying on the backup. Check counts of policies, proofs, names and follows without printing signatures. A missing database starts empty and would lose usernames and agreement history.
- Allow time and disk space for the initial wallet activity indexes on each EVM and Solana trade database. Verify a representative copy before rollout. Check wallet reads with stale and missing indexes and confirm browsing still works when a profile lookup fails.
- Verify the canonical HTTPS origin, including reverse proxy settings. Status, name lookups, each agreement and each profile change use same-origin JSON requests with the site's CSRF header. Pending requests expire after five minutes and are lost on restart. Rolling deployments with multiple API processes need shared challenge storage and a common database before scaling.

## Behavior to verify on staging

1. Open a token in a fresh browser. Review the browsing notice, decline optional analytics and browse disconnected. Expand Locked supply on a supported network and collapse it again.
2. Connect a test wallet. Review both documents. Decline the signature and confirm the wallet stays disconnected. Retry and sign a message, then skip the optional username. Reconnect and verify that the same documents require no repeat signature.
3. Use My wallet profile to set, edit and remove a username. Try a second wallet and a case variant of an existing name. Follow and unfollow a test profile, then check the respective lists. These signed public connections are separate from Pulse's device-only watchlist.
4. Verify a trade link, the full address and the chain explorer. Compare token holdings and recent activity with test data. Holdings use visible Elpida listings, indexed EVM transfers and confirmed Solana token accounts. Creator fees are lifetime launch totals across recipients. Activity shows up to 100 recent indexed trades per wallet on the selected chain.
5. Test a document change on staging. Update the terms or privacy version with its text. Both sides hash the rendered document data, including the restricted jurisdictions. Previously accepted wallets must sign at their next connection when the digest changes.

## Scope

Names are public labels. They never select a payment recipient or prove a person's identity. The same address shares a name across networks. Agreements are keyed by wallet, site origin and document digest. Each proof includes the signing network, action, server time, exact signed message and signature. The policies table retains the corresponding document text. Verification supports EVM personal message signatures from externally owned accounts and Solana Ed25519 message signatures. Contract wallet validation is not included. The connection gate applies to Elpida's browser interface. This release makes no changes to contracts or on-chain permissions.
