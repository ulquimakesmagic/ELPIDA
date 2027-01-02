# Discord App Directory listing and bot profiles (21 December 2026)

Copy for Malik to paste into the Discord Developer Portal (application 1584560479274274920) and Telegram's BotFather. It
describes only what the bots do (`apps/bots`). Icons: `apps/bots/assets/elpida-discord-icon-1024.png` (Discord, 1024x1024)
and `apps/bots/assets/elpida-telegram-icon-640.png` (Telegram, 640x640), rendered full-bleed from
`apps/web/assets/brand/elpida-app-icon.svg` so a circular crop shows no transparent corners.

Links for the portal:
- Terms of Service: https://elpida.fun/#/terms
- Privacy Policy: https://elpida.fun/#/docs/privacy

## Eligibility notes (from Discord's own pages, checked 21 December 2026)

- App Verification (portal checklist for this app): missing a Team, a Terms of Service link and a Privacy Policy link.
  Already met: no harmful language, an install link, verified email and 2FA. The team owner verifies their identity
  through Stripe. Verification is required to grow past 100 servers and before Discovery can be enabled.
- Discovery Status (visible only after verification): a support server that is a Community server, an app description,
  1 to 5 tags, an install link, a Privacy Policy and Terms of Service.
- Content: discoverable apps should suit all ages 13+, and "gambling-adjacent or addictive behavior" counts as adult
  content and is not allowed. Discord does not define "gambling-adjacent". Meeting the checklist does not guarantee a
  listing.

## Discord App Directory

### Summary (200 characters max)

```
Launch and trade tokens on Elpida from Discord. A default EVM and Solana wallet per user; every action is shown for review before it is sent.
```

### Expanded description

```
Elpida's bot lets you use the Elpida launchpad without leaving Discord.

Launch tokens on Elpida on Base, BNB Chain, Ethereum, Robinhood Chain, Arbitrum One, HyperEVM, Elysium and Solana.

Wallets
- A default EVM wallet and a default Solana wallet are created for you.
- Generate more wallets, or import one you already have through a private form.
- Export any wallet's private key with 2FA on, from 24 hours after you turn it on.

Actions
- Buy and sell tokens.
- Split funds across your wallets, or consolidate them into one.
- Send, burn and lock tokens.
- See your balances, your tokens and the tokens you launched.

Every launch, trade and transfer is shown for review, and is sent only after you confirm it. Replies are private to you.

Elpida holds the bot wallets and stores their keys encrypted on its servers. Trading tokens is high risk and you can lose what you put in. Nothing the bot shows is investment advice. Read the Terms and Privacy Policy before you start.
```

### Tags (up to 5)

```
crypto
blockchain
wallet
token launch
trading
```

## Discord bot profile

### General Information → Description (400 characters max)

```
Launch and trade tokens on Elpida from Discord: Base, BNB Chain, Ethereum, Robinhood Chain, Arbitrum One, HyperEVM, Elysium and Solana. You get a default EVM and Solana wallet, can generate or import more, and can split, consolidate, buy, sell, send, burn and lock. Every action is shown for review before it is sent. Elpida holds bot wallet keys, encrypted. High risk; not advice.
```

### Bot → Username

```
Elpida
```

### Bot → About Me (190 characters max)

```
Launch and trade tokens on Elpida from Discord. Default EVM and Solana wallets; every action reviewed before it is sent. Start with /menu. Terms: elpida.fun/#/terms
```

## Telegram (BotFather)

The live bot is @ElpidaLaunchBot. Username ideas, not checked for availability:

```
ElpidaLaunchpadBot
ElpidaFunBot
ElpidaTradeBot
```

### /setname

```
Elpida
```

### /setdescription (shown before Start, 512 characters max)

```
Launch and trade tokens on Elpida from Telegram: Base, BNB Chain, Ethereum, Robinhood Chain, Arbitrum One, HyperEVM, Elysium and Solana.

You get a default EVM and Solana wallet, can generate or import more, and can split, consolidate, buy, sell, send, burn and lock. Every action is shown for review before it is sent.

Elpida holds bot wallet keys, encrypted on its servers; you can export them, from 24 hours after turning on 2FA. Trading tokens is high risk. Not investment advice.
```

### /setabouttext (120 characters max)

```
Launch and trade tokens on Elpida. EVM and Solana wallets; every action reviewed first. Terms: elpida.fun/#/terms
```

### /setcommands

The bot also sets these itself when it starts (`setMyCommands` in `apps/bots/telegram/bot.mjs`).

```
launch - Launch a token
buy - Buy a token
sell - Sell a token
tokens - Your tokens and profit
wallets - Your wallets
balance - Balances on every network
split - Split funds across your wallets
consolidate - Gather funds into one wallet
withdraw - Send coins out
import - Import a wallet
export - Show a private key
send - Send a token
burn - Burn a token
lock - Lock a token
2fa - Set up your authenticator code
launches - Tokens you launched
help - What I can do
cancel - Stop what you are doing
```
