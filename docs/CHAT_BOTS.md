# Chat bots: launch and manage tokens from Telegram (Discord next)

Malik, 21 December 2026: people launch Elpida tokens from chat. Each user gets an EVM and a Solana wallet on first use,
can generate more and import their own; the bot holds the keys. Built in four PRs:

1. **This PR: shared core and Telegram.** Wallets (default EVM + Solana, generate, import, export, default, remove),
   authenticator codes, launching on every EVM chain with a V2 launchpad ($3K and $20K starts), withdraw, split and
   consolidate (native coins: ETH, BNB, HYPE, … and SOL).
2. **Discord** on the same core (PR 2): slash commands, private replies only, Discord forms for typed steps, `/logo`
   with an attached picture. Same users' flows, wallets and checks as Telegram; a Discord user is `dc:<id>`.
3. **Trading and token tools** (PR 3): `/buy` and `/sell` Elpida V2 tokens paired with the native coin through the
   launchpad's own router (one wallet per trade, 3% price protection), `/send` (since 26 Dec 2026 any coin, see below), `/burn` (to the dead address), `/lock`
   (the chain's Elpida token-lock contract) and `/tokens` (holdings, value and profit or loss from trades made here).
   A send outside the user's own wallets asks for the authenticator code when it is on.
4. **Solana launches** (PR 4) through Raydium LaunchLab with Elpida as the platform, using the launch page's own
   LaunchLab code (`apps/bots/solana/launch.mjs`): SOL pair, $3K or $20K start, the $10 launch fee in SOL, optional first
   buy. Offered wherever the server's Solana network has a LaunchLab record; on mainnet that is
   `deployments/solana-mainnet-launchlab.json` (platform `FZ6Zi…M5QB`, created 15 Dec 2026), the same record the site uses.
   On the mainnet site, a devnet record is never offered.

Left out on purpose (Malik confirmed, 21 Dec): coordinated buying from several wallets right after a launch, and anything
meant to fake volume or hide one holder behind many wallets.

## How it is built

- `apps/bots/core/engine.mjs`: the conversation engine every front-end shares. Front-ends turn updates into events and
  render its messages (`**bold**`, `` `code` ``, rows of buttons).
- `apps/bots/core/keystore.mjs`: AES-256-GCM, master key `ELPIDA_BOT_WALLET_KEY` (server environment only), each key
  bound to its user and address. `wallets.mjs` opens a key only to sign or for a confirmed export.
- `apps/bots/core/auth.mjs` + `totp.mjs`: authenticator codes (RFC 6238). Always required for a key export. Otherwise optional and advised; once on, required before a withdrawal;
  one code cannot be used twice; five wrong codes lock the check for 15 minutes.
- `apps/bots/core/evm-launch.mjs`: the launch page's V2 factory call (same checks, fee, 3% first-buy cap, slippage),
  native pair. Token details are pinned by the server's own metadata store and their IPFS URI goes into the launch.
- `apps/bots/core/transfers.mjs`: split and consolidate plans (fees and Solana's rent minimum checked first).
- Any token (Malik, 21 Dec 2026: "buy any token too", with "an extra 1percent trade fee" on tokens Elpida did not
  launch): `apps/bots/core/any-token.mjs` and `any-token-flow.mjs`. Paste a contract address anywhere: 0x is EVM
  (DexScreener's pairs say which network, and a contract check covers networks it does not list; the bot asks when the
  token is on several), base58 is Solana. The card shows market cap, liquidity (a warning under $10K, a stronger one
  under $1K), price and the default wallet's balances, with quick buys in the native coin, sells of 25/50/100%, refresh
  and a chart link. Elpida's own EVM tokens keep the launchpad router and its fees. Other tokens trade through KyberSwap
  (EVM; the router address is checked, as on the site's Swap) and Jupiter's Metis router (Solana; the site's
  transaction check, and JUPITER_API_KEY). The 1% goes to the launchpad's treasury (`v2.shared.treasury` on EVM, taken
  by Kyber in the native coin; the LaunchLab launch-fee treasury on Solana, sent in SOL after the swap). With no
  treasury for a network, the bot refuses the trade. The review shows the fee before Confirm. Buy lists every network
  and Solana; a Solana address pasted in an EVM step (or the reverse) opens its card.
- Admin (Malik, 21 Dec 2026): `ELPIDA_BOT_ADMINS` (Telegram ids, or `tg:`/`dc:` ids) set who may use `/admin`:
  stats, broadcast to every Telegram user (preview, Confirm, 20 a second, waits on Telegram's 429s, skips users who
  blocked the bot, reports the counts), a message to one user, ban and unban. Admins cannot be banned; a banned user
  gets one line and nothing else. Admin rights never come from the database.
- `apps/bots/core/token-movers.mjs` (Malik, 21 Dec 2026: "any asset the chain supports"): split and consolidate any
  token, not only the native coin. ERC-20s on EVM, SPL and Token-2022 on Solana (xStocks are Token-2022). After the
  network (and, for a split, the source wallet) the bot asks what to move: the native coin, the tokens the wallets hold
  (Solana: every token account; EVM: tokens launched or traded here and the chain's tokenized stocks), or any token
  address pasted. Fees are paid in the native coin: a split checks the source holds enough for every transfer
  (on Solana, plus the rent of each receiver's new token account); a consolidation skips, and names, wallets with no
  coin for the fee.
- Wallets: up to 10 made in one tap (`/generate sol 5`), 25 of each kind; `/export` also offers every key of one kind
  at once, behind the authenticator code, deleted after a minute and sent in parts that fit Discord.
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

## Home, markets and icons (21 December 2026)

Malik, after looking at Cove's bot: "Add these to the bot". Both bots now have:

- **Home card** (/start, /home): both default addresses, non-zero balances of the default wallets on every network,
  how many tokens were launched or traded here, the authenticator status, and Docs, X and Support links.
- **Deposit** (/deposit): the default EVM and Solana addresses, the networks each covers, and copy buttons (Telegram).
- **Withdraw**: 25%, 50% and 100% buttons, or a typed amount.
- **Trending and runners** (/trending, /runners): Elpida's own tokens ranked from the server's indexed trades over
  5m, 1h, 6h or 24h, with a chain filter and Buy buttons (EVM chains; buying on Solana from chat is not built yet).
  Trending ranks by traders, then trades, then volume; runners by price rise. Volume and market cap are in each
  token's quote coin, not dollars.
- **Search** (/s on Telegram, /search on Discord): by ticker, name or contract address.
- **Settings** (/settings): trade slippage 1%, 3% (default), 5%, 10% or Custom (0.1% to 20%), used by every buy and sell
  review, and the buy and sell buttons.
- **/chains, /docs, /support, /positions** (same as /tokens), and **/myid** (shows the user's own Telegram or Discord id).
- **Buttons that fit**: every label fits its row on a phone (a test checks every screen), and Telegram splits any row
  that would not fit. The starting market cap buttons read "$3K → $30K" with the detail in the message.
- **Icons and colours**: every message and button has an icon; Launch and Buy are green, Sell red, Confirm green and
  Cancel red. Discord shows plain emoji. Telegram shows Elpida's own custom emoji once the pack exists (below), and
  plain emoji until then.
- **Fixes**: a card's buttons go away once one is pressed, and an old card's button no longer runs its step again
  (the market-cap question was asked twice). Launch checks that a wallet can pay the launch fee and network fees
  right after the network is picked, before any token details are typed.

Left out on purpose: **/alerts** (needs a watcher that messages people unasked, and a decision on limits) and
**/refer** (needs a referral reward Elpida has decided on; none exists yet).

### Elpida's custom emoji pack (Telegram)

Telegram shows a bot's custom emoji only while the bot's owner (the account that created it in @BotFather) has
Telegram Premium, or the bot has a username bought on Fragment. If Premium lapses, Telegram refuses the message, the
bot sends it again with plain emoji and keeps plain emoji for an hour before trying again.

1. Draw the icons: `node --env-file=.env scripts/bot-icons-draw.mjs <folder> --style elpida` makes the chosen set (Malik, 21 Dec
   2026: "Set a as glass but more icons needed", then "icons for our tokenized stocks, usdc and other pairs"): 189
   icons, lime on dark glass: actions, states (on/off, yes/no, pending, failed), ranks 1 to 25 (gold, silver, bronze
   for the top three), scores 0/10 to 10/10, 99% and 100%, bar pieces for a bonding curve, Elpida's wordmark across
   three tiles, each network's and USDC/USDG's logo, and every tokenized stock in config/stocks.
   Tokenized stocks (Malik, 21 Dec 2026: "use the actual token icons in the case of tokenized stocks") use the token
   icon Elpida's site shows for that company, read from the running Elpida server
   (`apps/bots/telegram/stock-icons.mjs`): Ondo's icon for the company first, then Coinbase's or Robinhood's own for
   their tokens, the same order as the site. AAPLon, AAPLc and AAPL share one emoji. A logo in
   `apps/bots/telegram/stock-logos/` comes first (`README.md` there). A stock with no icon keeps
   Elpida's ticker badge; the script names those, and `stock-icons.json` and the `preview-stocks` pages in the folder show
   where each icon came from. Run it with Elpida running (`--site <address>` if it is not on port 3000).
   Telegram allows 200 emoji in one pack. `--list` on the pack script prints the names; your own 100×100 PNGs
   (under 64 KB) with those names work too, and any icon without a file keeps its plain emoji.
2. Send `/myid` to the bot to see your numeric Telegram id.
3. On a machine with the bot token, in the repository folder:
   `node --env-file=.env scripts/bot-emoji-pack.mjs --owner <your id> --dir <folder> --preview` first (the token comes
   from `.env`): the bot
   sends you the preview pages (stocks first) and makes no pack. Then the same command without `--preview` (add
   `--replace` to remake the pack later). The bot makes the pack `elpida_icons_by_<bot username>` and writes the emoji ids to
   `config/bot-emoji.json`.
4. Commit `config/bot-emoji.json` on a branch (the ids are public), or paste its contents into `ELPIDA_BOT_EMOJI` on
   both servers, then restart.

## Cash (21 December 2026)

One dollar balance for every chain: USDC in the user's default Solana wallet (Malik: "I thought sol was the base
chain?", then "Users keep SOL"). `/cash` (and the Cash button) shows it, the SOL kept for fees and USDC sitting on other
networks, with a button to move each into cash. Token cards get $10/$25/$50/$100/$X buttons that buy with cash and
one row of Cash 25%/50%/100%/X% buttons that sell into it.
- Solana tokens: Jupiter, USDC in or out; Elpida's 1% on outside tokens goes in USDC to the Solana treasury.
- EVM tokens and USDC on EVM networks: Relay (`apps/bots/core/relay.mjs`), with Elpida's 1% as a Relay app fee paid
  to `ELPIDA_RELAY_FEE_ADDRESS`. Buys go to the user's own EVM wallet, with a gas top-up from Relay when that wallet
  has none there and the buy is $10 or more. - Launching from cash: a launch review that is short of the network's coin offers "Pay from cash". Cash buys exactly
  the missing amount (plus 5%) into the launch wallet, through Relay on EVM networks (an exact-output quote, never more
  cash than quoted plus slippage) or Jupiter on Solana (cash wallet only), and the launch review comes back to confirm.
- Elpida's own EVM tokens: the dollar buttons buy the network's coin with cash first, then the usual curve buy is
  reviewed with 97% of the guaranteed amount (the rest stays for gas). Selling them into cash is not offered yet.
- Networks: all eight are on Relay (Arbitrum One checked 1 January 2027). Robinhood Chain's dollar is USDG, which cash also takes in. Relay carries only HYPE
  on Elysium, so cash can fund launches and Elpida token buys there but cannot take Elysium's USDC in.
- Tokenized stocks: bought and sold with cash like any token. Malik turned on tokenized stocks for his Relay key and
  chose no region question in the bot (21 Dec 2026: "let it without a gate"), which keeps that responsibility with him.
- Relay quotes come from `/quote/v3`, which needs the key (`docs/SOLANA_USDC_CASH.md`, "Relay's key and its deadline").
- Relay keys: `RELAY_API_KEY`, and `RELAY_API_KEY_BACKUP` used only when Relay refuses the main key (401 or 403); the
  admins are messaged. A 429 waits and retries on the same key.
- Checks (`apps/bots/core/cash.mjs`): EVM transactions only to addresses in Relay's own chain config, approvals
  rewritten to the exact amount; Solana transactions signed only by the user, only known or Relay-listed programs, no
  more USDC than chosen or 0.02 SOL, then a simulation that checks the same before sending. Every Relay quote is taken
  again at Confirm and refused if it gives less than the review's minimum. Relay's status is followed for 10 minutes
  and the user is told when it lands or is refunded.

## Fees, orders and token data (21 December 2026)

- **Bot fee:** Elpida's own tokens carry a 1% bot fee on every trade in the bot (0.45% until 28 Dec 2026), on top of the
  token's own trading fee (which the launchpad contract charges and the bot cannot change). Tokens Elpida did not launch
  carry 1% too. Both go to the network's treasury, taken from what is spent on a buy and from what comes back on a sale.
- **Orders (`apps/bots/core/orders.mjs`):** TP / SL on a token card sets a take profit, stop loss or trailing stop that
  sells 50% or 100% for the network's coin. The price is what the wallet's holding would sell for now; trailing stops
  follow the highest price since they were set. The server holding the failover lock checks every 30 seconds and sells
  through the same code as a confirmed sale (fees and slippage apply), then messages the user. Selling everything
  cancels the other orders on that token. `/orders` lists and cancels them; at most 20 per user.
- **Refresh** on a token card, /cash and the trending and runners tabs edits the message in place.
- **Token data:** a pool DexScreener lists without a liquidity figure now shows as unknown, not $0 (that was the cause
  of "$0 liquidity" on cards). With `CODEX_API_KEY` set, Codex's price and market cap are used where it has them, with
  DexScreener for the rest and for the chart link. Liquidity is the deepest pool's, both sides, from DexScreener (since 29
  Dec 2026; it was a sum over pools, one side only from Codex); Codex's is used only when DexScreener has none.

## PnL cards, videos and sell buttons (22 December 2026)

- **One design for the bot and the site (`apps/web/pnl-scene.mjs`):** eight original Elpida backgrounds drawn from code
  (Lanterns, Aurora, Dawn, Nebula, Tide, Neon city, Bloom, Crystal), the figure in Elpida's own line numerals with a
  neon glow, and PnL, return, bought, sold, holding and the user's name. Switches: artwork, landscape or portrait, name
  on or off (and on the site, glow and dark shade). Pictures are 3840 × 2160 (or 2160 × 3840).
- **Bot (`apps/bots/core/pnl-card.mjs`):** PnL card on any token card. Figures are in dollars from the bot's own trades:
  each trade records its dollar value (cash trades exactly, coin trades at the coin's price then; older trades are
  valued at today's coin price). Holdings across all the user's wallets are valued at the market price. Tokens
  received or sent by transfer are left out: only what is held of the tokens bought here counts, against their cost,
  and the caption says so. It covers every trade of the token; the token card starts again after a sell-out. The switches
  swap the picture in place and are saved per user.
- **Reworked on 26 December 2026** (Ulquiorra's list before the Telegram ads):
  - The card has Elpida's icon at the top left, the token's image and the user's Telegram profile photo in the circles
    (initials when there is none, or when the photo is hidden from bots), the return in plain bold text, and no date. Glow and
    shade are always on in the bot.
  - Every card is drawn at 4K. Telegram makes all photos smaller, whatever a bot sends, so the same card also arrives as
    a file under the picture. That file is replaced when the card changes (after 2.5 seconds without another tap).
  - **Trade replay** (`price-history.mjs`, `pnl-video-scenes.mjs`): the token's real price from the first buy to the
    last sale, or to now while something is held, with each of the user's trades, the running PnL and the high since
    they bought. Prices come from Codex's `getBars`, then GeckoTerminal's public API (about 5 calls a minute, credited
    in the caption). With neither, the bot says so and makes no replay.
  - **Video edit:** nine seconds of cuts between Elpida's artworks: ticker, bought, holding or sold, return, the card.
    Over the user's own clip there are no cuts: it is the picture card's exact layout while their clip plays, for the
    clip's own length up to 30 seconds.
  - **Upload art:** the user's own photo or clip, up to 15 MB (`MAX_BACKGROUND_BYTES`; a bot can download at most 20 MB
    from Telegram), behind the card and both videos. The card uses a clip's first frame; a clip keeps its sound, and loops behind a replay.
    It is kept as Telegram's file id. ffmpeg only opens local files for it.
  - Videos are 1080p MP4, one at a time on the server and one per user every 30 seconds, with ffmpeg at low priority on
    two threads. They need `ffmpeg` on the server (`ELPIDA_FFMPEG_PATH` if it is not on the PATH).
  - Token images come from DexScreener and Codex, Elpida's own listing, then Jupiter. `pictures.mjs` opens public
    https addresses only, because a token's creator chooses where its image is hosted.
- **Site clips:** "My clip or photo" does the same in the browser (up to 50 MB); the page's policy allows `blob:` for
  media so a picked clip can play.
- **Networks** show as their icons on the card (from `apps/web/assets/chains`), with a TEST tag on test networks.
- **Site (`apps/web/pnl-share.mjs`):** "Share PnL" opens the same card with the same switches, saves a 4K PNG, copies
  it, and records the video in the browser (MP4 where the browser can, otherwise WebM). "Design my own" opens the
  layered PnL Studio as before.
- **Sell buttons** (on the bot, replaced on 29 December 2026 by the fixed amounts below): each user sets three sell shares (25%, 50% and 100% until changed) in /settings; token cards show
  them with Sell X% for any other share. On the site the token page shows the person's own shares, X% and a pencil to
  change them (saved in the browser), and Swap uses them too.
- **Token cards are saved** in the bot's database (the last 2,000 per user), so their buttons keep working after the
  chat session ends or the server restarts, and Refresh reads the market again.

## Night fixes (22 December 2026)

- **Refresh** reads the market and the balances at the same time, waits at most 2.5 seconds for the market (a later
  answer is kept for the next refresh, shared for 10 seconds), gives up on a balance after 4 seconds (shown as ?), and
  stamps the card with the time so every refresh visibly changes it.
- **Sell buttons** sit on one row: Sell 25%, 50%, 100% (or the user's own three) and X%.
- **Any wallet with the balance:** a card trade runs from the default wallet when it holds enough, otherwise from the
  first of the user's other wallets that does (a buy needs the amount plus a little of the coin for network fees). A
  sale by share uses the default wallet if it holds the token, otherwise the wallet that holds the most. The review
  always names the wallet.
- **Site:** the bot is a Telegram icon beside Connect wallet (and the footer link); the notes on Explore and Launch are gone.

## One screen per chat (22 December 2026)

Malik: "the commands send new messages instead of it being relative and navigational with each other". The Telegram bot
now keeps one screen per chat (`TelegramBot.show` in `apps/bots/telegram/bot.mjs`):

- A button edits the message it was pressed on. Every later message of the same turn edits that screen again, so a
  trade's progress and its result share one message. Messages of a turn are sent in order, one at a time.
- A typed command or answer opens the screen at the bottom of the chat and removes the old screen and what was typed.
- Kept apart, and never edited over: receipts with a transaction link, secrets and messages that delete themselves,
  pictures and videos. An error under a button is its own message and goes after a minute.
- A message that comes after the turn ended (Relay saying cash arrived) lands below and removes nothing.
- Every screen has a way on (`BotEngine.withNav`): Home, or Cancel while a flow is open. Screens opened from another
  screen get a Back button to it (wallet screens go back to Wallets).
- Typed amounts read a lone comma as a decimal point: `0,5` is 0.5, `1,000` is a thousand.

## Referral and cashback (22 December 2026)

Malik: tiers by trading volume, with the rates he chose, cashback/referral: "Let's make it 30/30, 40/40 and 55/45";
"for partners admin should be able to help them jumpstart to gold or platinum"; "Paid inside each trade but claimed
later, balance should be visible and available to claim". Code: `apps/bots/core/rewards.mjs`.

| Tier | From (own lifetime trading volume) | Cashback | Referral |
| --- | --- | --- | --- |
| Standard | $0 | 30% | 30% |
| Gold | $500K | 40% | 40% |
| Platinum | $1M | 55% | 45% |

- Shares are of Elpida's bot fee only (1% on every token). A token's own trading fee, and
  with it the creators' and the monthly airdrop's shares, is untouched.
- The trader's tier sets their cashback; the referrer's tier sets the referral share (one level). A tier comes from the
  user's own trading volume in dollars, or from the tier an admin started them at if that is higher. Admin: /admin → Rewards → Set partner (gold, platinum or off), Change rates (`gold 40 40`).
- Together the two stop at the cap (100% unless an admin changes it); above it both shrink in proportion. A Platinum
  trader referred by a Platinum user takes the whole fee (55% + 45%), so Elpida keeps nothing on those trades.
- A promoted user counts on from the promoted tier (Ulquiorra, 29 Dec 2026: "the remainder volume to be traded to get to
  next level that remains and not volume from beginning"): someone started at Gold reaches Platinum after $500K more,
  counted from the promotion. Setting the same tier again does not restart the count. The bar runs from the user's tier
  to the next one, for everyone.
- Moving up a tier, by a trade or by an admin, sends the user one message ("Rewards tier" in /alerts: On or Silent).
  Discord cannot message first, so Discord users only see it in /rewards.
- `/rewards` shows the tier, a progress bar to the next one, the link and the balances to claim; Cashback and Referral
  open their own screens with every tier's rate and what was earned of that kind. `/cashback` and `/referral` open them
  straight away.
- Inside each trade the reward share goes to Elpida's **rewards wallet** instead of the treasury, so every balance is
  funded: Kyber splits the fee between the two in the same swap (outside EVM tokens); on Solana both payments go in one
  transaction; on Elpida's EVM tokens the reward part is a second small transfer after the treasury's.
- The rewards wallet is made by the bot the first time it is needed, or when an admin opens /admin → Rewards (one EVM address for every EVM network, one Solana
  address), sealed like users' wallets. `/admin` → Rewards shows its addresses, what is owed and the partners.
- Send the Solana rewards wallet about 0.01 SOL and 1 USDC once: the SOL opens it (Solana's rent minimum) and pays the
  network fee on cash claims; the USDC opens its USDC account. Until then Solana rewards go to the treasury and nothing
  is booked, so no user ever pays to open them.
- A referral link counts only for a user who has not traded yet, never for yourself or someone you referred.
- The Claim button always shows, green once the balance can be claimed. Pressed earlier it says the minimum, the balance
  and what is missing.
- Claims: from 0.01 SOL, 0.005 BNB, 0.002 ETH or 0.1 HYPE. The rewards wallet sends the balance to the user's default
  wallet; the transfer's network fee comes out of the claim. Claims from one rewards wallet go one at a time, and a
  claim the wallet cannot cover is refused with the balance left as it was.
- Cash trades (Malik: "Yes, add it") earn rewards in USDC, kept as two balances:
  - **Cash on Solana** (Jupiter cash trades): the USDC fee is split between the treasury and the rewards wallet in one
    transaction. Claimed as USDC to the user's cash wallet; Elpida pays the network fee.
  - **Cash via Relay** (cross-chain cash trades): the rewards wallet is a second Relay app fee. Relay holds app fees as
    USDC and pays them out on a claim the owner signs (EIP-712 `AppFeeClaim`), so a claim has Relay pay the user's EVM
    wallet from the rewards wallet's balance, less Relay's network fee. The bot checks the staged claim (wallet,
    recipient, currency, chain, at most the amount) before signing. Booked only once Relay reports the trade done.
  - USDC claims start at $1.

## Stats and the people you referred (22 December 2026)

Malik: "referral link should be with usernames and you should be able to see list of people you referred with their
volume stats ... paginated and each user should also be able to see stats like total volume and 24hr, 7d, 30d or
lifetime pnl/volume with amount of buys and sells txn ... like the pnl card but as a stats card". Code:
`apps/bots/core/stats.mjs`, the card in `statsOps` (`apps/web/pnl-scene.mjs`).

- A referral link is `t.me/<bot>?start=ref_<username>` for a user with a Telegram @username (first come, first served;
  someone who takes the same username later does not get the link). The older random code keeps working.
- `/referrals` (or Referred in /rewards): the people you referred, ten to a page, with their lifetime and 30-day volume.
- `/stats`: volume, buys, sells and realized PnL for 24 hours, 7 days, 30 days and all time. Volume is each trade's
  dollar value when it ran. PnL is realized: each sale against the average cost of the buys before it, so tokens still
  held count for nothing yet. Trades with no dollar price are counted as buys or sells and named on the screen.
- Stats card: a 4K picture in the user's PnL card look (theme, portrait or landscape, name on or off).

## Alerts on any token (29 December 2026)

Ulquiorra: "traders can set alert for a token e.g either for their position or even without having a position and want to
be notified when it gets to a certain mc, also alerts for dex paid of a token or migration and also alerts for position
milestones which are +25%, +50%, 2x, 5x, 10x, 20x, and so on but these alerts a user should be able to toggle on or off".
Code: `core/alerts.mjs` (what a user sets) and `core/token-watch.mjs` (the checks).

- **Alert on a token card** (button data `xa:<card>`, `showAlertMenu`) works on any token, held or not: round market caps
  above and below today's, a move from now (+25% to -50%), and Custom, which takes a market cap (500k, 2m), a percent
  (+30, -15) or a multiple (3x). A bare number under 1,000 is a percent, from 1,000 up a market cap. 50 per user.
- **Market cap** is counted as on the card: the price times the supply behind the card's figure (Codex's). DexScreener, which
  the pass reads, can count another supply: on 30 December 2026 it had 1B STONK where the chain has 747.7M, so alerts ran
  about a third over the card. The supply is asked for tokens with a market cap or price alert, 5 a pass and once an hour each
  (`checkSupply`), and before any alert goes out. Alerts saved before this keep the level the user chose; the market cap they
  were set at is counted again once (`bot_alerts.counted`), so the level can turn out to be on the other side of it.
- **DEX paid** and **Migration** can be switched on there for a token the user does not hold, while they can still happen.
- **Automatic for tokens bought here and still held:** milestones (+25%, +50%, 2x, 5x, 10x, 20x, 50x, 100x and on), DEX
  paid and migration. Each has its own On, Silent or Off in `/alerts` (default On).
- **A milestone** is the price over the average entry in dollars, the "Avg entry MC" on the card. A jump over several tells
  the highest only. The highest one told is kept per position, so it never repeats; buying again after selling out starts
  over. Positions opened before this release start at the level they are on, without a message.
- **Once each:** what was already true when the bot first saw a token is not sent. A holder hears of a payment or migration
  only if they bought before it, or within 15 minutes of the last check that said not yet.
- **Migration** is read from the pool DexScreener shows: a known launchpad curve (`CURVES`), then that launchpad's own
  DEX. With `CODEX_API_KEY` Codex confirms it, and covers launchpads DexScreener does not name. A pool on any other DEX
  can be opened by anyone, so it does not count by itself. Elpida's own tokens use Elpida's index.
- **Request budget** (every 30 seconds, on the server holding the lock): prices take one DexScreener request per 30
  different tokens, 40 at most a pass (300 a minute allowed). DEX paid takes one request per token (60 a minute allowed,
  shared with the cards), 12 a pass and never more than every 2 minutes for a token, so with 240 unpaid tokens each is
  checked about every 10 minutes. Codex: 2 a pass at most. Users and alerts add no requests, only tokens do.
- Wallets are read just before a message goes out. If one does not answer, the milestone waits for the next pass.
- A message that Telegram refuses is not sent again. Discord bots cannot message first, so alerts are refused there.
- Not tested against the live APIs: DexScreener's ids for each launchpad's curve, and Codex's migration answer.

## Position alerts (22 December 2026)

Since 29 December 2026 only for tokens no source has a price for; see the section above.


Malik: "alert when a trade hits +25%, +50% or custom percentage either in profit or loss". Code:
`apps/bots/core/alerts.mjs`.

- Alert on a token card: +25%, +50%, +100%, -25%, -50% or a custom move (+30, -15). The move is in what the holding
  would sell for, from the moment it is set. Nothing is sold or spent, so a tap sets it with no review.
- Checked with the orders (about every 30 seconds, on the server holding the lock). An alert fires once, by message.
  It is dropped with a note if the wallet no longer holds the token. `/alerts` lists and removes them; 20 per user.

## Back on every screen (24 December 2026)

Malik: "every procedure or command indepth has a back button to easily go back instead of just a cancel or home".
Code: `apps/bots/core/nav.mjs`.

- Every screen opened from another one has **Back**, next to Cancel or Home, which stay. In a flow (launch, withdraw,
  split, consolidate, buy, sell, send, burn, lock, cash, orders, alerts, admin steps) Back is the step before, with the
  earlier answers kept. On a flow's first step, Back goes Home and closes the flow.
- Each user has a short history (15 screens) of what opened each screen and how the flow stood just before. Back puts
  the flow back and opens that screen again. A typed command adds to it (25 Dec 2026); Home, Cancel and a confirmed or
  cancelled review end it.
- Never opened again by Back: anything that changes something (slippage, default wallet, new wallets, alerts, orders
  removed, sell buttons reset), a review with Confirm, a secret, a picture or video. Back from such a screen goes to the
  screen before it. Typed keys, authenticator codes and imports never go into the history.
- Switching a stats window or a market list counts as one screen, and so does a refresh.
- 25 Dec 2026: a first screen whose only way out was Cancel (the key picker from /export, the wallet-count picker from
  /generate, a review reached straight from a command) also gets Back, which goes Home.

## Links and wallet safety (25 December 2026)

- Transaction links are named links ("View on Solscan", "View on Basescan"), written `[text](https://…)` and drawn as
  links by Telegram (`toHtml`, https only) and Discord. A launch links its token page the same way.
- Wallets belong to one Telegram or Discord account. The account comes from the update itself (Telegram's long polling
  from its own servers; Discord's signed interactions), never from a button. Every wallet lookup, signer, key export,
  default and removal is by owner and id together (`store.wallet(userId, id)`), so a button or review naming another
  user's wallet id finds nothing. Each key is also sealed with its owner, kind and address as associated data, so a
  sealed key copied to another user's row cannot be opened. Exports need the authenticator code every time. Keys show once
  with Telegram's content protection and delete themselves after a minute. The bot answers in private chats only.

## Withdrawals and optional 2FA (26 December 2026)

Malik: withdrawals should show the SOL and USDC balances to pick from, take any percent or amount, and 2FA "should always be
advised" but not stop anything when the user leaves it off.

- `/withdraw`: network, wallet, then the coin, the network's dollar (USDC on Solana; `payoutStable` on an EVM
  network) or any token the wallet holds (listed, or pasted under Other token), then 25%, 50%, 100%, X% or an exact amount (typed directly, or after X), the address and
  the review. `BotEngine.withdrawPlan` checks the balance, the fee (with the rent of a new token account on Solana) and
  Solana's 0.00089 SOL minimum on both sides. A wallet's own address, the token contract and burn addresses are refused.
- `ask({ guarded: true })` marks withdrawals. With 2FA on, Confirm asks for the code, read again at
  Confirm so a code turned on after the review counts. With it off, the review advises 2FA with a button and goes ahead.
- Key exports always need 2FA (Malik, 26 Dec 2026). Without it the bot offers to turn it on and shows no key.
- Keys stay locked for 24 hours after 2FA is turned on (Malik, 26 Dec 2026), in case an intruder in the chat account turned
  it on with their own phone. `CodeGuard.exportWait` counts from `bot_users.totp_since`, set each time the code goes from
  off to on, so turning it off and on, or moving it, starts the wait again. Users who had 2FA on before this have no date
  and no wait. It is checked at the picker, at the review and again before a key is read (`exportRefused`).
- `securityAlert` messages the user when 2FA is turned on and at each export refused during the wait. On Discord, where the bot
  cannot message first, the alert follows as a reply. **Moving 2FA for a user:** always through `CodeGuard.begin` (or set
  `totp_enabled` to 0) so the new code starts the wait; never edit `totp_since`.
- A transfer that went out but was not confirmed says so, links the transaction when its hash is known, and tells the
  user to check before sending again. It never says "try again", which could pay twice.
- `txLink` starts with the receipt icon; `txLinks` numbers several transactions (split, consolidate) on one line.

## Position, live PnL and market details on the token card (26 December 2026)

Code: `apps/bots/core/position.mjs`; data in `any-token.mjs` (`tokenDetails`, `codexDetails`, `dexPaid`).

- While a token bought here is held, its card shows the position however often the address is pasted: size and worth, average
  entry market cap and the current one, and PnL in the network's coin and in dollars. A new position starts after a
  sell-out. Tokens that arrived or left by transfer are not counted as profit or loss. Wallets that do not answer show
  "could not be read", never a vanished position.
- Average entry market cap is the average price paid times today's supply. Buys with cash have no amount in the coin, so
  their coin PnL is the dollar PnL at today's coin price.
- On Telegram every card updates itself every 15 seconds for 2 hours after it was opened (a user's last 5 cards, at most
  300 at once per server, about 20 edits a second, under Telegram's limit). A pass reads the price from DexScreener only,
  so it uses no Codex requests, and reads the wallets again only after a trade in that token. Discord has Refresh.
- Buys and sells of any token, Elpida's own included, end with the same receipt: what was traded, the transaction link, then
  Token, Positions and Home. `/positions` shows live PnL and a button per token that opens its card.
- Details: DEX paid or not (DexScreener orders: an approved profile or community takeover) beside fees paid since launch,
  24h volume and pool tax, then top 10 holders. Anything a source does not know is left out, never shown as zero. Kept for
  two minutes per token.
- Fees paid: what the token's traders paid to land their trades since its first one: network and priority fees, tips to
  block builders and a rollup's data fees, summed from Codex's daily `getTokenBars` (`feeBreakdown`, or `totalFees` less
  `poolFees`, up to 1,500 days). The pool's own fee is left out since 29 Dec 2026: it follows volume, and made STONK read
  94,752 SOL. App, router and token tax fees are left out too. Shown in dollars with the network's coin in brackets, like $50 (0.5 SOL): each day's fees at that day's coin price (the day's volume in dollars
  over its volume in the coin); dollars alone when a day cannot be priced. When the bars do not answer, the 24-hour figure
  from `filterTokens` is shown and labelled 24h.
- Pool tax: what a trade actually pays, measured on the last 24 hours of hourly bars: the pool's fee (`feeBreakdown.pool`,
  bonding curves included) over the volume it was taken on, plus the token's own tax (Codex's measured buy and sell tax,
  else `feeBreakdown.tokenTax`). Under $50 of volume measures nothing. Without a measured pool fee the card says "Token
  tax", never "Pool tax: 0%". An Elpida token's own curve fee is known exactly and used as is.
- If a Codex plan refuses one part, the others still show and the log has `bot_codex_details_missing` with the part's name.
  Codex's docs say holder data needs a Growth plan.
- Average entry and current market cap are on lines of their own, on the card and on `/positions`.
- Sell to cash: one row, like the sells above it (amounts: see 29 December 2026).
- `/positions` names each token by its ticker (from the market's data when the chain has no metadata, as on many Solana
  tokens) and shows its worth, average entry and current market cap, and PnL.
- Share: every token card's Share (a message with post buttons since 29 December 2026) opens Telegram's share sheet with
  `t.me/<bot>?start=ref_<code>-<token>`. It opens that token's card for whoever taps it and links a new user to the sharer
  as a referral. The token is a 10-character code kept in `bot_settings` under `sys:shares` (Telegram allows 64 characters
  there, too few for an address).
- Trade replay: the chart's title shows the market cap at that moment of the replay, and each grid line its value.
- Send: the amount step has a Custom button beside 25%, 50% and 100%.

### Second round from live testing (26 December 2026)

- Fees paid, pool tax and top 10 come from Codex and need `CODEX_API_KEY` on the server. `/admin` → Data sources asks Codex
  each part with the server's key and shows which answer, with Codex's own reason for any that do not.
- Tickers and names in another script get their English beside them: `$我要一杯 (I want a cup)`, on the card, `/positions`
  and `/trades`. From MyMemory's public API (`apps/bots/core/translate.mjs`), the language read from the script; asked once
  per text per server. With no answer the original shows alone.
- The card quotes what one coin buys at the market price: `1 SOL ≈ 300K $PEPE` (before fees and price impact).
- A sale that closes a position (1% or less left, as on the card) brings that position's PnL card by itself. A partial
  sale does not. Card sales, cash sales and Elpida token sales all do this.
- `/positions` shows only what is still held. `/trades` (`apps/bots/core/trades.mjs`) lists every position taken here,
  newest first, six to a page: bought, sold, and for closed ones the PnL in the coin and in dollars. A closed one opens
  its PnL card, an open one its token card.
- Trade replay: 14 seconds of trade instead of 8, then 4 seconds on the result (about 19 seconds in all).

### Third round from live testing (26 December 2026)

- Every field after the quote is on its own line: DEX, Fees paid, 24h vol, Pool tax, Top 10.
- Fees paid: when the whole-history bars come back empty or refused, each Codex part is asked again alone (the history
  with 15 seconds), then the last three years of daily bars without `countback`. Codex's own error is logged as
  `bot_codex_details_error` with the part. The 24-hour fallback also shows the coin in brackets.
- Translation: MyMemory and Google's public endpoint (`translate.googleapis.com`, `client=gtx`, no key) are asked side by
  side; the first English wins. A card drawn before the English arrives gets it on its next update.
- Balance line: `{wallets}(N)` when the user has more than one wallet on that network, then the network's coin summed
  across those wallets, then cash (USDC in the default Solana wallet). No wallet name.
- Cards stay in the chat (Telegram): a card is only ever edited into a card (its Refresh). Anything else its buttons open
  comes below it, and opening another screen never removes a card. A button on a card is known from the card's own
  Refresh button, so this holds for cards sent before a restart. Cards are kept in `bot_cards`, the last 2,000 per user;
  until this round the oldest were counted across all users, so cards a few days old could stop working.
- The "updated HH:MM:SS UTC" line shows only on the edit a Refresh makes; the 15-second updates leave it out.
- Trade replay: the grid's market caps sit in a gutter left of the chart, so the line never runs over them.
- `/stats` shows one window at a time with one figure to a line and a button per window. The stats card carries the
  user's Telegram profile photo beside their @username, uses their own background when it is on, has 24H, 7D, 30D and All
  buttons that redraw it in place, and draws a window with no trades with its zeros.

### Wallets and profiles (26 December 2026)

Malik: "token/trade card should have profile/wallet button for user to be able to choose one wallet or multi wallet to
trade ... lets work on profiles aswell as shown in cove", and on several wallets: "we do both but make it an option in
multi wallet for user to choose either split amidst or same amount on each". Code: `apps/bots/core/profiles.mjs`.

- The card has a row with the active profile (opens `/profiles`) and its wallets (opens the wallet screen).
- Wallet screen: tick the wallets the card trades with, Primary wallet only, All wallets, and the spend type: Split the
  total (a 1 SOL buy on 4 wallets spends 0.25 SOL from each) or Same amount each (1 SOL from each, 4 SOL in all). It shows
  how many are picked and what they hold. Picks are per profile and per kind (Solana, EVM).
- With nothing picked in Main, a trade runs as before (the default wallet, or the first with enough). One picked wallet
  trades alone. Several: one review lists each wallet and its amount, leaves out a wallet without enough (or, for a sale,
  holding none) and says why; Confirm runs one transaction per wallet, one after the other. One that fails is listed and
  the others still run. A sale sells the same share from each picked wallet that holds the token.
- Elpida's own EVM tokens keep their launchpad review and trade from the first picked wallet. Cash buys and sells use the
  default Solana wallet's USDC as before.
- `/profiles`: Main holds every wallet and cannot be removed. New profile asks for a name (up to 20 characters, 10
  profiles at most), then wallets are ticked in or out. Use makes it active; Remove deletes the profile only, never a
  wallet. A profile with no wallet on a network trades there from the default wallet. The card's balance line counts the
  active profile's wallets.
- Positions are separate per profile (Malik: "Separate per profile"): the card's position, `/positions`, `/trades` and
  the PnL card count only trades made from the active profile's wallets and what those wallets hold. Main holds every
  wallet, so it shows every position. Stats, rewards and referrals cover the whole account.
- Stored in `bot_settings` under `profiles`.

## Admin: new users and stats (26 December 2026)

Malik, as the Telegram ad went live: "i want admin users to be notified of every sign up or new user ... and also admin
user shouls be able to see stats of daily active users, total users and many more related data". Code: `admin.mjs`,
`store.mjs` (`touch`, `adminStats`, `newestUsers`), `sourceOf` in `engine.mjs`.

- Every first visit sends each Telegram admin a message: the user's @username and id, where they came from, and the user
  count. An admin's own first visit is not announced. Sent in the background, so a slow admin chat never holds up the user.
  `/admin` → New user alerts turns them off or on for that admin.
- Where a user came from is kept on their first visit (`bot_users.source`): a referral link, a token share link, a link
  with any other `start=` code (put one in each ad's link, like `t.me/ElpidaLaunchBot?start=ad_dec26`, to compare ads),
  or opening the bot directly. Users from before this change show as unknown.
- `/admin` → Stats: total users, new and active users over 24 hours, 7 and 30 days, how many have traded or joined
  through a referral, wallets, banned, trades, traders, volume and launches, then new and active users for each of the
  last 7 UTC days and where the last week's new users came from. Active means the user did anything in the bot; it is
  counted per UTC day in `bot_activity` from this release on.
- `/admin` → New users: the latest 15 with when they joined, where from and their trade count.

## Cash on every Elpida network (28 December 2026)

Malik: "Yes, add to bot" (a Solana USDC cash balance to launch and trade on any Elpida chain), and "also make fees of
elpida's token as 1% aswell". Cash itself (USDC in the default Solana wallet, Jupiter on Solana, Relay elsewhere, launch
top-ups, moving USDC in) has been in the bot since 21 December; this round fills the gaps.

- Networks Relay cannot route lose their cash buttons (and the launch's Pay from cash): the bot reads Relay's network
  list every 10 minutes and hides cash where a network is missing or switched off. Unknown yet counts as available; the
  trade checks again. Solana cash always works.
- `/admin` → Cash routes asks Relay, on each EVM network, for a $5 quote from cash into the network's coin and back,
  with the admin's own wallets. Nothing is sent. A network that fails loses its cash buttons for 6 hours.
- Elpida's own EVM tokens now sell into cash: the sale runs on the token's curve (with the bot's fee, and its own
  receipt), then the coin it brought goes into cash through Relay, held to the review's price for the amount that
  actually came in. 0.0003 of the coin stays for gas. If Relay cannot take it, the coin stays in the wallet and the user
  is told.
- A quote that starts from the network's coin is checked before signing: only deposits to Relay's own contracts, no
  approvals, and the coin sent adds up to no more than the amount chosen (`checkRelayQuote`).
- The bot's fee on Elpida's own tokens is 1%, like every other token (it was 0.45%). The token's own trading fee, which
  the launchpad contract charges, is unchanged and still comes on top.

## Payout messages and moving rewards into cash (28 December 2026)

Malik: "add a button and also for every payout round user gets notifed even for send aswell", and "fees paid value in
sol shouldn't be decimated e.g 500 sol instead of 500.234".

- **Payout messages** (`core/payouts.mjs`): every keeper calls `onPaid` after each send that went through: the EVM
  keeper per pushed batch (trader airdrop, holder rewards, a token's creator-vault rewards), the Solana V2 keeper per
  claim (airdrop, holder, creator vault), and the LaunchLab keeper per airdrop batch, holder batch and creator payout.
  `server.mjs` passes these to `engine.notifyPayout`, which finds the bot users whose wallets were paid and sends each
  one message: what was paid, how much, on which network, into which wallet, with the transaction. System wallets are
  never told, and each payment is told once (`bot_payouts_told`), so a resumed round does not repeat. The keepers never
  wait for the bots and a failing bot never fails a payout.
- **Move rewards to cash**: rewards paid in a network's dollar (USDC, or USDG on Robinhood Chain) land in the user's
  EVM wallet. The button (on payout messages for dollars, on Rewards, on Relay cash claims, and as Move all on /cash
  when two or more networks hold dollars) quotes every network at once into Solana cash through Relay. Networks with
  no coin for the network fee, not carried by Relay, or whose quote failed are listed with the reason. Each move is
  quoted again and held to its review when it runs, exactly as a single move from /cash. No Elpida fee.
- **Fees paid in whole coins**: the card shows `$90,000 (500 SOL)`, not `500.234 SOL`; below one coin it keeps two
  digits that count (`0.42 SOL`).
- **Payout stats** (Malik: "payout stats should also show in stats"): each payout a user received is kept in
  `bot_payouts` with its dollar value ($1 a dollar, today's price for a network's coin, none for other tokens). /stats
  shows the window's count, dollar total, count by kind and the last payout; /admin → Stats shows payouts to bot users,
  users paid and dollars in 7 days and all time.
- Sends between users already message the receiver (`notifyReceived` in `core/send-user.mjs`); withdrawals report in
  the sender's chat when they confirm.

## Swap, stock payouts and message settings (28 December 2026)

Malik: "a swap for bridging across chains and that tokenized stocks is also seen in cases of tokens that pay users out
in the stock pair so users should get that alert and also be able to swap stocks to native token/usdc and also capable
of swapping to all supported asset/chain and also a command called alerts for all alert bot sends for user to decide if
they want it on, silent or mute".

- **/swap** (`core/swap.mjs`, also a Home button): from network → coin or token → amount → to network → coin or token →
  review. It uses the default wallet of each kind, and Elpida's 1% is charged once:
  - From an EVM network: one Relay quote straight to the coin or token asked for, on any network (Solana included),
    checked like a cash sale (`checkRelayQuote`). The 1% is a Relay app fee.
  - From Solana USDC to another network: one Relay quote, checked like a cash buy (`checkSolanaRelayQuote`).
  - From another Solana coin or token to another network: Jupiter into USDC, then Relay. The second step is quoted
    again with what the first step gave and held to the review. If it no longer holds, the USDC stays in cash and the
    user is told.
  - Solana to Solana: Jupiter, through USDC unless one side is USDC. The 1% is taken in USDC as the cash fee (cashback
    and referral shares apply as on any Solana cash trade).
  - A network's coin keeps its network fee behind (0.01 SOL, or 0.0003 of an EVM coin). Elpida's own EVM tokens trade
    on their curves, which no aggregator routes, so those are traded from their token card.
- **Stock payouts**: a payout in a token or tokenized stock (`config/stocks/<network>.json`, or a LaunchLab stock quote)
  says it is a stock and carries a Swap button. The button opens /swap with that asset picked, at the amount step.
- **/alerts** (`core/notify.mjs`): each kind of message is On (with sound), Silent (no sound, Telegram's
  `disable_notification`) or Off. The kinds are payouts, transfers to you, price alerts, orders, Elpida announcements,
  and new users (admins only). Orders and announcements can be Silent but not Off, so a sale made for the user is never
  hidden. Defaults: Silent for announcements and new users, On for the rest. The price alerts the user set are listed
  below, and "Price alerts" opens the list to remove them. Payouts that are Off still count in /stats.

## Token header, price impact and the (i) info card (28 December 2026)

Malik: "add price impact under quote", the header "ticker, token name and launchpad the coin was launched on ... should
also change when migrated", "when a token is paired to a stock emoji of both should show", and "an info (i) button on
every token card" with dev, dev hold, holders, top 10, bundles, snipers, burn, renounced, freeze revoked, honeypot, dex
paid, age, 24h volume, buyers/sellers for 1h and 5m, fees paid, ATH, links, image, description and a Bubblemaps link.

- **Header:** `$TICKER · Name · {chain} Network · {launchpad} Launchpad → {dex} DEX`, then the address. The launchpad
  comes from Codex (`token.launchpad`, with `migrated`/`completed`) and the DEX from DexScreener's pool (`dexId`).
  Migrated tokens show both, e.g. "Pump.fun → PumpSwap". Elpida's own tokens show Elpida. Each launchpad and DEX has an
  icon (`VENUE_ICONS`, a third emoji pack). A token paired with a tokenized stock shows the chain's icon and the stock's.
- **Price impact** (until 29 December 2026): under the quote, a constant-product estimate for one coin against the pool's liquidity (half of it
  on the coin's side). The review still quotes the real route before anything is sent.
- **(i) Info** (`core/token-info.mjs`), from the card's Info button, with Refresh and the banner shown above. Where each
  field comes from (a field no source answered is left off):

  | Field | Source |
  |---|---|
  | Dev wallet, age, description, image, banner, website/X/GitHub/Telegram | Codex `token` (links and pictures fall back to DexScreener) |
  | Launchpad and migration | Codex `token.launchpad`, DexScreener `dexId` |
  | Holders, 24h change, buyers/sellers 1h | Codex `filterTokens`; without it, DexScreener's 1h and 5m trade counts, shown as "Buys/sells" |
  | Buyers/sellers 5m | Codex `filterTokens` (`uniqueBuys5m`, asked alone) |
  | Bundles, snipers, insiders, dev hold | Codex `tokenWalletStats` amounts over the supply, when it covers the token; then `filterTokens` percentages of 0 or above 1 (Codex does not say whether they run to 1 or 100). Dev hold falls back to the chain's balance |
  | Top 10 and each wallet's share | Codex `holders` without pools, over the chain's supply; then the chain's largest accounts (Solana, addresses no key can sign for left out); then GMGN |
  | Renounced, freeze revoked | The chain: Solana mint and freeze authority; EVM `owner()`. For a contract without `owner()`, GMGN's reading, or no line |
  | Honeypot | See "The honeypot check" below |
  | DEX paid, 24h volume, fees paid | The card's existing details (DexScreener, Codex) |
  | All-time high | Codex daily bars' highs, as a market cap at today's supply, with how far the price is from it; GMGN's when Codex has none |
  | LP burned or locked | The main pool (DexScreener's deepest) on the chain: V2 pairs' LP at the dead addresses; PumpSwap, Raydium AMM and CPMM LP issued less LP left, plus Raydium's locker for CPMM. Yes from 95%. V3/V4 pools, Meteora and bonding curves have no LP token, so no line. Elpida's own EVM tokens are locked at launch |
  | Bubblemaps | A link for Solana, BNB, Base, Ethereum and Arbitrum |

  Each Codex part is asked alone, so one a plan does not carry leaves the rest. `/admin → Data sources` lists the
  info parts as "Info: …" with whether each answers.

- **Layout** (Ulquiorra, 29 Dec 2026): one field to a line, each with its own icon; yes/no fields say only Yes or No; DEX
  paid is a tick or a cross; `ATH: $1.20M (-58.3%)`; the top 10 shares on the line under Top 10, each linked to its wallet;
  "Paired Stock" with the stock's icon, for the main pool or one beside it with at least 5% of its liquidity and $1,000. The
  card also holds all the trade card's market details. A field nothing measured has no line, so it is never shown as a pass.
  Description falls back to GMGN's, and reads None when a source answered without one.
- **The honeypot check** (`core/sell-check.mjs`, `core/token-safety.mjs`). Any proof of a trap reads Yes; No needs a sale
  that went through:
  - EVM, Elpida's own test: `SellCheck.sol` is lent to an empty address inside one `eth_call` (state overrides; nothing is
    signed, sent or deployed). It buys from the token's main pool and sells back the way a router does. Pools paired with
    something other than the network's coin lend the tokens for the test. V2 and V3 pools and forks; for v4 the token is
    tested without its hook, so real sellers are needed beside it. `node scripts/build-sell-check.mjs` compiles it again.
  - honeypot.is (Ethereum, BNB, Base), Codex's contract analysis (`token.risk`) and GMGN's flag.
  - Solana: a mint with no freeze authority, pause, hook or delegate cannot stop a sale: No. Non-transferable, frozen by
    default, paused, or a transfer fee of 50% or more: Yes. With a live freeze authority: Yes when three of the 20 largest
    accounts are frozen, No when many wallets are selling.
  - A sell tax of 50% or more: Yes. At least 20 different wallets selling in 24 hours, and one for every five buyers: No.
  - Otherwise the line is left off. It says what is true now: an owner who keeps control can change a token later.
- **Sources looked at and not used** (28 Dec 2026, after Malik asked for "other sources for data not available on codex prolly
  gmgn"). Each has the data, but not on free terms a bot that charges a fee may use:
  - GMGN's OpenAPI (free key, 5 requests a second): its terms, section 13.2, ask for GMGN's prior written consent for
    commercial use or redistribution of its data.
    Ulquiorra says GMGN allowed it for their projects (28 Dec 2026). Built in `core/gmgn.mjs` and off until the server has
    `GMGN_API_KEY`. It keeps to 4 requests a second. It fills what the sources above leave empty, without naming GMGN (yes/no fields carry no other text): description, all-time high, renounced, honeypot (Ethereum and other EVM
    networks), burned LP, top 10, sell tax, bundled volume, sniper wallets and insiders. A 0 is left out, as GMGN does not
    say whether it means none or not measured. After a rate limit it asks nothing until the limit ends.
  - GoPlus (free, 30 calls a minute): its API licence, section 6, asks for written permission for commercial use. It also flags
    clean Uniswap UERC20 tokens on Robinhood Chain as honeypots (Uniswap/uerc20-factory issue 69).
  - GeckoTerminal: CoinGecko says its free and keyless APIs need a paid plan in a commercial product. **The trade replay
    already falls back to it** (`core/price-history.mjs`), so that needs a paid plan, or to be removed.

## Chains and protocols emoji, Rewards tiers (28 December 2026)

Malik: "make sure the elpida emoji packs cover as much as possible and the rewards menu can also be made better with
emoji's in terms of indicating tier and progress to next tier", and "add emojis for all related trading chains and
protocols as possible expansion/inclusion could still happen".

- A third Telegram pack, **Elpida chains and protocols** (`VENUE_ICONS` in `core/icons.mjs`), next to the icons and
  stocks packs, so neither goes past Telegram's 200 per pack. It covers:
  - Launchpads and DEXes: Pump.fun, PumpSwap, LaunchLab, LetsBonk, Raydium, Meteora, Moonshot, Believe, Boop, Heaven,
    Bags, Orca, Jupiter, Four.meme, PancakeSwap, Uniswap, Aerodrome, Clanker, Zora, Virtuals, SushiSwap, Curve,
    HyperSwap, KittenSwap, Velodrome, Trader Joe and Elpida.
  - Chains Elpida may add: Optimism, Polygon, Avalanche, Sui, Aptos, TON, Tron, Sonic, Blast, Linea, Scroll, zkSync,
    Mantle, Sei, Monad, Berachain, Unichain, Abstract, MegaETH, Bitcoin, NEAR, Starknet, Celo, Gnosis, Cronos, Plasma,
    Story and Hyperliquid. A network key starting with one of these names gets its icon.
  - Bridges, aggregators and sites: Relay, Wormhole, deBridge, Across, LayerZero, Mayan, Stargate, LI.FI, KyberSwap,
    1inch, Odos, OKX DEX, 0x, CoW Swap, ParaSwap, DexScreener, Birdeye, Bubblemaps, GMGN and Codex.
- `scripts/bot-icons-draw.mjs --style elpida` draws each one from its own logo (Ulquiorra, 28 Dec 2026: "use the actual
  icons of the stocks/protocols and not just text in a square"). The logos and where each came from are in
  `apps/web/assets/venues/` (`README.md` there). Story has no confirmed logo, so it shows a plain emoji until
  one is added. 118 more launchpads and DEXes were added on 29 Dec 2026 (Pons, Flap, Brew, StonkFun, FloatLaunch, NOXA, Bankr …). The `preview-protocols` and `preview-stocks` pages show them on Telegram's dark theme, and the `-light`
  ones on its light theme. Then make the pack again with `scripts/bot-emoji-pack.mjs` (needs the bot token, on Malik's machine) and
  commit the new `config/bot-emoji.json`.
- **More stocks** (Ulquiorra, 28 Dec 2026: "more stock icons, as much as possible or check stonkfun and other stock
  launchpads for top 100 stock launches"): `config/bot-stock-icons.json` lists 533 stocks with an emoji, whether or not
  Elpida pairs with them. No launchpad publishes a top 100, so the list takes the stocks named with launch or pool counts
  for [StonkFun](https://bitquery.io/investigations/stonkfun-launchpad), [After Hours](https://after-hour.net/curves) and
  [Robinhood Chain's launchpads](https://defiprime.com/stock-paired-memecoins), pump.fun's stock pairs, most of Robinhood
  Chain's stock tokens, and every stock Ondo lists. They fill three packs (Telegram allows 200 in one): `stocks`,
  `stocksb` and `stocksc`. A ticker without an issuer's ending (RUN, not RUNon) gets the icon only on a chain that lists
  that stock, so a coin with the same name isn't shown as the company.
- **Rewards:** each tier has its icon (Standard, Gold, Platinum). Progress to the next tier is a bar in the pack's own
  pieces, from the tier you're in to the one you're reaching. In the tier lists, tiers you passed are checked, yours is in
  bold and the ones above are locked.

## Trade card, amounts and Settings (29 December 2026)

Ulquiorra's list, with Cove's bot as the reference for the card.

- **Card:** name, address, market cap, liquidity, price, quote, `Price Impact: 0.132%`, position, balances. The DEX fields
  (volume, holders, fees, DEX paid) are on the Info card only. Alert, Share, Info and Menu are links in the text:
  `t.me/<bot>?start=t_a_<card>`, which arrive as `/start` and run as the buttons they replace (`cardLinkEvent`). Discord keeps
  them as buttons. PnL card shows once the user has bought the token.
- **Price impact** is measured for a buy of one coin: Jupiter's own figure on Solana; on EVM networks the rate for one coin
  against the rate for a hundredth of one, from the route a buy takes. No answer, no line. Kept for a minute, five on live cards.
- **Buttons** (`core/amounts.mjs`): fixed amounts on both sides. SOL 0.5, 1, 5 and dollars 50, 100, 500 are Ulquiorra's; ETH 0.02,
  0.05, 0.2, BNB 0.1, 0.2, 0.5, HYPE and OKB 0.5, 1, 5 are ours. A sale of "1 SOL" sells what brings about 1 SOL after the
  fee; a holding worth less is not sold, and the user is offered Sell 100%.
- **Custom** takes a percent (25%) or an amount (0.2, 0.2 SOL, $30). A unit that is not the button's is refused. On a sale a
  bare number from 1 to 100 asks which was meant. Also on first buy, swap, split, TP / SL level and share, and slippage.
- **Green buy buttons** (30 December 2026, Ulquiorra: five, "3 up and 2 down", "start from 0.5"): four amounts and X. SOL 0.5, 1, 2, 5;
  ETH 0.02, 0.05, 0.1, 0.2; BNB 0.1, 0.2, 0.5, 1; HYPE and OKB as SOL (`DEFAULT_BUYS`). A user who had saved three keeps those
  three on top and X below until they set four. Sells and dollars keep three and X in one row.
- **Settings:** four values for a buy in the network's coin, three for the rest (`bot_settings.tradePresets`), amounts or percents. Sell percents a user had
  chosen before stay. Buttons on older cards keep their meaning (`readAmountData`).
- **Slippage:** a setting above 5% acted as 5% on KyberSwap trades until now. It is used as set, up to 20%. The site keeps 5%.
- **Robinhood Chain:** the dollar buttons spend and return USDG in the default EVM wallet, through Relay on that network
  (`cardDollar`). Short of USDG, the bot offers the same buy from USDC cash as a separate button and never swaps unasked.
- Not tested live: Relay's same-network USDG routes, Jupiter, KyberSwap and Telegram's link taps.

**Second round (29 December 2026, after Ulquiorra tried it live):** Alert moved to the last line with Share, Info and Menu, and
the price has a line and icon of its own. The Custom button reads "X SOL" (or the network's coin) and "$X"; the alert screen's
reads "X%" and still takes a market cap. "Sell" is on the first native sell button only, and the USDC/USDG sell row has the
dollar's icon and no word. A ticker in an alert (messages, the lists, the alert screen) links to `t.me/<bot>?start=t_o_<code>`,
which opens that token's card; the code is the share link's token code, so old messages keep working (`tickerLink`). The bot never
speaks as "I", on any screen ("You'll be alerted", "you will be asked for your code"); a test checks the text in the code.

## Risks to keep in mind

- The bot holds users' keys. Anyone with both the database and `ELPIDA_BOT_WALLET_KEY` can take every bot wallet's
  funds. Keep the key out of the repository, logs, screenshots and chat; rotate the server's access if it may have
  leaked. The bot tells users to keep only what they need in these wallets.
- Not audited. Start with small amounts.

## Guide (29 December 2026)

Ulquiorra: "there should also be a /guide command to guide user on every part of the bot and also showing that blue buy is usdc and
green is native chain". Code: `core/guide.mjs`.

- `/guide` (also on Home and `/help`) lists the topics; each is one short page with Previous, Next and buttons to the screens it
  describes. `/guide cash` opens one page.
- **Button colours** has example buttons in the card's own colours: green buys with the network's coin, blue with USDC (USDG on
  Robinhood Chain), red sells. A tap explains the button and never trades.
- Limits, fees, tiers, default amounts and networks are read from the code. Cash is left out where it is off, alerts on Discord.
- When a screen changes, change its page too.

## Send to a username (26 December 2026)

Ulquiorra: "a feature called send in which you can transfer native chain token, usdc, or any token on any chain in holding
to another user from just knowing their username". `/send` (`apps/bots/core/send-user.mjs`) asks network → coin or token →
wallet → amount (a share or a typed amount) → who → review → Confirm. "Who" is a Telegram @username or
a recent recipient, never an address: "preferably hide it, should be purely username to username". `/send @name` and `/send <token address>` skip a question.

- **Who holds the name now.** Usernames change hands. The name the bot last saw only finds a candidate; Telegram's `getChat`
  must then say that this user id still holds it, on the review and again on Confirm. If Telegram does not answer, nothing
  is sent. Money goes to the receiver's default wallet of that kind.
- **No wallet addresses** on any Send screen, receipt, alert or error, for either side. The review shows the receiver's
  display name and @username. The transaction link still opens a block explorer, which shows both wallets.
- **Not a bot user yet:** the sender gets an invite (their referral link). Nothing is held for anyone. Only Telegram users
  can receive by username; Discord users can send to them.
- **2FA** works as for withdrawals: asked for when it is on, advised when it is off.
- **Receipts:** the sender's has the transaction link; the receiver gets a message with the amount, sender and link. A token
  Elpida does not know is shown with its address and a warning, since anyone can name a token USDC.
- **Unclear results:** when the network goes quiet after a transfer went out (2 minutes), the bot links the transaction and
  says not to send again until it is checked.
- `bot_transfers` records sends between users. Tokens Elpida knows join the receiver's positions, without a profit figure.

## When a pool has a wrong price

DexScreener can list a pool with a wrong price and a huge claimed liquidity (29 Dec 2026: a STONK pool at $1,264 with
$22M, against $0.063 elsewhere). The bot takes the price that the pools paired with a known coin or dollar agree on, by
address, and leaves out any pool more than 1.5 times away from it (`dexRows` in `core/any-token.mjs`). When Codex
disagrees that far, the agreed pools win. A live card update that jumps, and any market cap alert or milestone about to
be sent, is checked against all sources first. TP/SL do not use these prices: they compare real sell quotes.
