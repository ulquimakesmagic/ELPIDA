# Chat bots: launch and manage tokens from Telegram (Discord next)

Malik, 21 December 2026: people launch Elpida tokens from chat. Each user gets an EVM and a Solana wallet on first use,
can generate more and import their own; the bot holds the keys. Built in four PRs:

1. **This PR: shared core and Telegram.** Wallets (default EVM + Solana, generate, import, export, default, remove),
   authenticator codes, launching on every EVM chain with a V2 launchpad ($3K and $20K starts), withdraw, split and
   consolidate (native coins: ETH, BNB, HYPE, … and SOL).
2. **Discord** on the same core (PR 2): slash commands, private replies only, Discord forms for typed steps, `/logo`
   with an attached picture. Same users' flows, wallets and checks as Telegram; a Discord user is `dc:<id>`.
3. **Trading and token tools** (PR 3): `/buy` and `/sell` Elpida V2 tokens paired with the native coin through the
   launchpad's own router (one wallet per trade, 3% price protection), `/send`, `/burn` (to the dead address), `/lock`
   (the chain's Elpida token-lock contract) and `/tokens` (holdings, value and profit or loss from trades made here).
   A send outside the user's own wallets needs the authenticator code.
4. **Solana launches** (PR 4) through Raydium LaunchLab with Elpida as the platform, using the launch page's own
   LaunchLab code (`apps/bots/solana/launch.mjs`): SOL pair, $3K or $20K start, the $10 launch fee in SOL, optional first
   buy. Offered as soon as the server's Solana network has a LaunchLab record. **On mainnet that record does not exist
   yet**: it is written when Malik creates Elpida's mainnet platform (docs/SOLANA_LAUNCHLAB.md, Mainnet runbook). Until
   then the bot offers only the EVM chains. On the mainnet site, a devnet record is never offered.

Left out on purpose (Malik confirmed, 21 Dec): coordinated buying from several wallets right after a launch, and anything
meant to fake volume or hide one holder behind many wallets.

## How it is built

- `apps/bots/core/engine.mjs`: the conversation engine every front-end shares. Front-ends turn updates into events and
  render its messages (`**bold**`, `` `code` ``, rows of buttons).
- `apps/bots/core/keystore.mjs`: AES-256-GCM, master key `ELPIDA_BOT_WALLET_KEY` (server environment only), each key
  bound to its user and address. `wallets.mjs` opens a key only to sign or for a confirmed export.
- `apps/bots/core/auth.mjs` + `totp.mjs`: authenticator codes (RFC 6238). Required before a withdrawal or key export;
  one code cannot be used twice; five wrong codes lock the check for 15 minutes.
- `apps/bots/core/evm-launch.mjs`: the launch page's V2 factory call (same checks, fee, 3% first-buy cap, slippage),
  native pair. Token details are pinned by the server's own metadata store and their IPFS URI goes into the launch.
- `apps/bots/core/transfers.mjs`: split and consolidate plans (fees and Solana's rent minimum checked first).
- `apps/bots/discord/bot.mjs`: Discord's HTTP interactions at `POST /api/discord/interactions`, verified with the
  application's Ed25519 public key (no gateway connection). Every reply is ephemeral. Answers only while this server
  holds the failover lock; while Elpida is in partial service (Cloudflare's standby), Discord shows the command as failed.
- `apps/bots/telegram/bot.mjs`: Bot API over fetch, long polling, private chats only. **Polls only on the server that
  holds the failover lock** (`apps/api/active-lease.mjs`), so Oracle and Altare never both answer.
- Data: `chat-bots.sqlite` in the data directory, copied to the standby with the other state databases
  (`apps/api/failover-replica.mjs`). It holds sealed keys only; without the master key they cannot be opened.

Every launch, withdrawal, split, consolidation, removal and export shows a review card and needs Confirm (single use,
2 minutes). Messages holding a key or a code are deleted as soon as they are read; an exported key is sent with
Telegram's content protection and deleted after a minute. At most 5 launches per user per hour from chat.

## Turning it on (Malik)

1. In Telegram, open **@BotFather**, send `/newbot`, choose a name and a username ending in `bot`. Copy the token it
   gives you. Never paste it into a chat with anyone, Claude included.
2. Make the master key on the server: `openssl rand -hex 32`. Keep a copy somewhere safe and offline (a password
   manager). **If it is lost, every bot wallet is lost**, unless the user exported their key.
3. In the server's environment (`/etc/elpida/elpida.env` on Oracle, the Altare panel's variables on Altare), add:
   - `TELEGRAM_BOT_TOKEN=<token from BotFather>`
   - `ELPIDA_BOT_WALLET_KEY=<the 64 hex characters>`
   Use **the same two values on both servers**, so whichever holds the lock can open the same wallets.
4. Restart Elpida. The log shows `telegram_bot_started` (or `chat_bots_off` with the reason).
5. `PINATA_JWT` must be set (it already is for the site): mainnet launches need public IPFS pinning.

## Turning on Discord (Malik)

1. Open https://discord.com/developers/applications, press **New Application**, name it (for example Elpida).
2. On **General Information**, copy the **Application ID** and the **Public Key**.
3. On **Bot**, press **Reset Token** and copy the token. Never paste it into a chat with anyone, Claude included.
4. On the server (both servers, same values), add:
   - `DISCORD_APPLICATION_ID=<application id>`
   - `DISCORD_PUBLIC_KEY=<public key>`
   - `DISCORD_BOT_TOKEN=<bot token>` (only used to register the slash commands at start-up)
   `ELPIDA_BOT_WALLET_KEY` must already be set (the same key Telegram uses: one wallet store for both bots).
5. Restart Elpida. The log shows `discord_bot_started`.
6. Back on **General Information**, set **Interactions Endpoint URL** to `https://elpida.fun/api/discord/interactions`
   and press **Save**. Discord checks it straight away; the save fails if the server is not answering yet.
7. On **Installation**, tick **Guild Install** and **User Install**, add the `applications.commands` scope (and `bot`
   for servers), and share the install link it shows.

## Risks to keep in mind

- The bot holds users' keys. Anyone with both the database and `ELPIDA_BOT_WALLET_KEY` can take every bot wallet's
  funds. Keep the key out of the repository, logs, screenshots and chat; rotate the server's access if it may have
  leaked. The bot tells users to keep only what they need in these wallets.
- Not audited. Start with small amounts.
