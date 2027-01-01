# Elpida's post-quantum layer on X Layer

What was added for the X Layer x Pump.fun Post-Quantum Ecosystem Hackathon, and what state each part is in. Last updated 1 January 2027. Update the tables as parts go live; claim only what has a transaction or address behind it.

## Why

An ordinary wallet signs with secp256k1, which a large enough quantum computer could break. A creator's fee vault can hold value for years, so it is worth protecting first. X Layer verifies ML-DSA-65 and SLH-DSA-128s signatures in native precompiles, on both mainnet and testnet, so a contract can require a post-quantum signature for about 157,000 gas a transaction.

## What existed before the event

- Elpida's launchpad on seven other chains, with its website and Telegram bot.
- The V2.3 and $3K launchpad contracts. They are reused unchanged on X Layer.
- X Layer deployment plans, staged on 27 December 2026 and not deployed.

Everything below is new work.

## What is new

| Part | What it does | State on 1 January 2027 |
| --- | --- | --- |
| `PQAccount`, `PQAccountFactory` | A smart account that only an ML-DSA-65 key can control, with an optional offline SLH-DSA recovery key | Live on testnet |
| `PQPassport` | A non-transferable badge minted to each new account | Live on testnet |
| `ElpidaPQGuardian` | An emergency stop for new launches, signed with an offline ML-DSA-65 key. An ordinary backup wallet may pause too | Live on testnet, against a demo factory |
| `ElpidaPQFairLaunch` | A pooled first buy at one price | Not built yet |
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
| PQAccountFactory | `0x248eaB786Ed85Ee8122cA350ea8Ea945dc817031` |
| PQPassport | `0xD286b906bb8903eac0d1Bb8ceF1C6806b8602fEE` |
| ElpidaPQGuardian | `0x31be0a38327A6b58910b6673d0271e38c997c960` |

After a mainnet deploy:

```
node scripts/pq-config.mjs sync --from <pq-one>/deployments --chain 196
node scripts/pq-config.mjs check --chain 196
```

## Evidence

[A guardian pause signed with ML-DSA-65](https://www.okx.com/web3/explorer/xlayer-test/tx/0x4977bbbc5c9e011b458133989cf3c5da24a71d2f4bd53224dc5afb6be3214ac1) on testnet used 154,870 gas. Mainnet transactions: none yet.

Anyone can repeat the address check with `node scripts/pq-config.mjs check --chain 1952`. It needs no key.

## Limits to state plainly

- Only the creator's account is post-quantum. Traders, the relayer and the treasury Safe still use secp256k1.
- The guardian stops new launches only. Its backup wallet is an ordinary one.
- Recovery helps with a lost key, not a stolen one.
- Accounts are free to create, so "one per account" does not mean one per person.
- Keys made in the Telegram bot are held by the bot. Keys made on the website stay with the user.

Contract limits in detail: [XLAYER_PQ_RULES.md](XLAYER_PQ_RULES.md). Deploying the launchpads: [XLAYER_DEPLOY.md](XLAYER_DEPLOY.md).
