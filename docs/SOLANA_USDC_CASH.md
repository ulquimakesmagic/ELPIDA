# Solana USDC as a cash balance

Malik, 28 December 2026: "integrate launching and trading on any chain with a sol usdc as cash balance to launch and
trade". Circle Gateway was turned down because its deposits wait 13 to 19 minutes on Ethereum, Base and Arbitrum and
users still need gas; Relay was chosen instead.

## What the visitor sees

On an EVM mainnet, beside a launch's first purchase (native-coin pairs) and the token page's Buy tab (native-coin
pairs), **Pay from Solana USDC** opens:

1. Connect a Solana wallet (Phantom, Solflare, Backpack); the panel shows its USDC.
2. The amount of the chain's coin to receive is prefilled from the purchase typed above.
3. **Get quote** asks Relay for exactly that amount, paid in Solana USDC (Relay's fee included).
4. **Confirm in your Solana wallet** signs one Solana transaction. Relay's solver delivers the coin to the EVM
   wallet, usually in seconds, and the panel says when it has arrived.
5. The visitor then launches or buys as usual: the EVM wallet signs that step.

On the Sell tab, **Send to Solana USDC** does the reverse: the EVM wallet sends the chain's coin to Relay and USDC
arrives in the Solana wallet.

The launch or buy itself still needs the EVM wallet, because Elpida's factories and curves make the sender the
creator and buyer (`ElpidaV2Factory.launch`, the curves' `buy`). One signature in total would need "launch for" and
"buy for" in a future contract version; no contract changes here.

## Safety checks (apps/web/solana-cash.mjs)

- A quote must be for this Solana wallet's USDC, this EVM wallet, this chain, the native coin and at least the
  amount asked; at most the USDC the wallet holds; and its output must be worth at least 90% of its input by Relay's
  own dollar figures.
- A Solana deposit may call only the system, compute-budget, SPL Token, Token-2022, associated-token and memo programs
  and the programs Relay's chain list names for Solana; only the visitor signs; it may not approve or hand over token
  authority, move more USDC than quoted by plain transfers, or move more than 0.01 SOL by plain transfers. The same
  check runs again on the bytes the wallet returns after signing.
- A sell's EVM transaction must go to an address Relay's chain list names for that chain, from this wallet, with
  exactly the amount typed.
- A fresh quote is fetched and checked right before signing.

## Which chains

The panel appears on an EVM mainnet only while Relay's chain list includes that chain and Solana. A chain whose quote
Relay refuses shows Relay's reason and sends nothing. To see which chains quote today:

```
node scripts/check-solana-cash.mjs [solanaAddress] [evmAddress] [amount]
```

The site's CSP allows `https://api.relay.link` when an EVM mainnet and Solana mainnet are both configured.
