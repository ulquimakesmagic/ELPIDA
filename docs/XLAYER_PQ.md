# Elpida's post-quantum layer on X Layer

What was added for the X Layer x Pump.fun Post-Quantum Ecosystem Hackathon, and what state each part is in. Last updated 2 January 2027. Update the tables as parts go live; claim only what has a transaction or address behind it.

## Why

An ordinary wallet signs with secp256k1, which a large enough quantum computer could break. A creator's fee vault can hold value for years, so it is worth protecting first. X Layer verifies ML-DSA-65 and SLH-DSA-128s signatures in native precompiles, on both mainnet and testnet, so a contract can require a post-quantum signature for about 157,000 gas a transaction.

## What existed before the event

- Elpida's launchpad on seven other chains, with its website and Telegram bot.
- The V2.3 and $3K launchpad contracts. They are reused unchanged on X Layer.
- X Layer deployment plans, staged on 27 December 2026 and not deployed.

Everything below is new work.

## What is new

| Part | What it does | State on 2 January 2027 |
| --- | --- | --- |
| `PQAccount`, `PQAccountFactory` | A smart account that only an ML-DSA-65 key can control, with an optional offline SLH-DSA recovery key. The owner can also grant a bot a limited, expiring session | Live on testnet |
| `PQPassport` | A non-transferable badge minted to each new account | Live on testnet |
| `ElpidaPQGuardian` | An emergency stop for new launches, signed with an offline ML-DSA-65 key. An ordinary backup wallet may pause too | Live on testnet, against a demo factory |
| `ElpidaPQFairLaunch` | A pooled first buy at one price. Each deposit carries an ML-DSA-signed intent | Live on testnet, against a demo launchpad whose tokens cannot be traded |
| Quantum Mode in the site and bot | Launch from a PQAccount and collect creator fees in it | In progress |
| Elpida launchpads on X Layer | V2.3 and $3K, unchanged contracts | Rehearsed on a mainnet fork, not deployed |

The contracts live in the separate `pq-one` repository. Nothing here has been audited.

## How a launch is protected

1. The creator makes an ML-DSA-65 key. The factory creates their PQAccount after checking a signature from that key.
2. The account calls the launchpad's `launch` and names itself as `reward`, which the contracts call the creator vault. That address cannot be changed later.
3. Creator fees, 30% of every trading fee, can only be paid to that account.
4. Moving them out takes an ML-DSA-65 signature, checked by X Layer's precompile.

An ordinary relayer wallet pays the gas. It cannot move the account's funds.

## Addresses

`config/pq/xlayer-196.json` (mainnet) and `config/pq/xlayer-1952.json` (testnet), with ABIs in `config/pq/abi/`. `null` means not deployed, and the site and bot must hide the feature.

| Testnet contract | Address |
| --- | --- |
| PQAccountFactory | `0xCf1f20460637Afff7063c442497767d5a7d742dB` |
| PQPassport | `0x0aC7faA0Bdc9D7398A0419159c6cA672F90F976D` |
| ElpidaPQGuardian | `0x4c5645D001194960879f091007B01691Ea6A5fbf` |
| ElpidaPQFairLaunch | `0x45718af74e7996728A7a5905eeDB0Ce0Ba742Af3` |

These are version 2, deployed on 1 January 2027. Accounts made on version 1 stay on the old factory.

After a mainnet deploy:

```
node scripts/pq-config.mjs sync --from <pq-one>/deployments --chain 196
node scripts/pq-config.mjs check --chain 196
```

## Evidence

Mainnet transactions: none yet. On testnet:

| Action | Gas used |
| --- | --- |
| [Guardian pause, ML-DSA-65](https://www.okx.com/web3/explorer/xlayer-test/tx/0x81102604b110632af117c4ccf332df9d663f2334eb70aaecd5e949acbcfe8ffb) | 155,080 |
| [Open a fair-launch round](https://www.okx.com/web3/explorer/xlayer-test/tx/0xcaa54c7a5a1755b191eac2e655c1d9ae296ad1ddee7f098ce5f726b506b3add0) | 550,676 |
| [Deposit with a signed intent](https://www.okx.com/web3/explorer/xlayer-test/tx/0xbc75d9c095b0d234e0a005c0fc137b4a67e5c356a3f66f4a656b1ee926fd8b3c) | 294,826 |
| [Finalize: launch and buy for everyone](https://www.okx.com/web3/explorer/xlayer-test/tx/0x8c012f89e567f63b9a3cae096af2391350ce5bc9f2b14659e3732f57c67d7309) | 665,493 |

The demo launchpad makes `finalize` cheaper than it will be: pq-one measured about 1.4 million gas with Elpida's real launchpad on a mainnet fork.

Anyone can repeat the address check with `node scripts/pq-config.mjs check --chain 1952`. It needs no key.

## Tests in this repository

`tests/pq-*.test.mjs` runs pq-one's account, passport and guardian against Elpida's own V2.3 contracts on a local chain. `scripts/pq-test-contracts.mjs` rebuilds that code and refuses it if it differs from the testnet contracts. A local chain has no ML-DSA precompile, so a stand-in checks that each signature fits one key and one message. pq-one tests the signature maths itself, and its testnet runs use the real precompile.

The tests cover launching, the first buy, USDC launches, withdrawing creator fees, replays, wrong chains and accounts, and the guardian. `tests/fixtures/pq/digests.json` holds the exact messages that the site, relayer and bot must sign.

## The creator badge

- Use the tag `Elpida creator`. The passport takes only letters, digits, spaces, dots and hyphens, so the planned `ELPIDA_CREATOR` is refused with `BadTag()`.
- The tag must be plain text padded to 32 bytes (`encodeBytes32String`), not a hash.
- The wallet that adds tags must be listed first: the passport admin calls `setTagWriter(wallet, true)`. On testnet nobody has been listed for Elpida yet.
- Anyone can name someone else's account as `reward`. Before showing the badge, check that the `creator` in the factory's `Launched` event is the same account as the creator vault.

## Limits to state plainly

- Only the creator's account is post-quantum. Traders, the relayer and the treasury Safe still use secp256k1.
- The guardian stops new launches only. Its backup wallet is an ordinary one.
- Recovery helps with a lost key, not a stolen one.
- A fair-launch round can spend only what the 3% first-buy limit allows: about $623 on the $20K launchpad and $94 on the $3K one, at $90.59 per OKB. The rest is returned.
- A session bot can lose up to its session limits if its own key is stolen.
- Accounts are free to create, so "one per account" does not mean one per person.
- Keys made in the Telegram bot are held by the bot. Keys made on the website stay with the user.

Contract limits in detail: [XLAYER_PQ_RULES.md](XLAYER_PQ_RULES.md). Deploying the launchpads: [XLAYER_DEPLOY.md](XLAYER_DEPLOY.md).
