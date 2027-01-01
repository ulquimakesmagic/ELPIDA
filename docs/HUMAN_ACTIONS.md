# Actions that need Malik

> **Mainnet gate (Malik, 11 November 2026):** ELPIDA goes live on mainnet only after the audit and its fixes. Every
> agent: no mainnet deployment, funding or pinning before the audit report is in and its findings are fixed and merged.
>
> **Audit in, Option B chosen (Malik, 11 November 2026):** see `docs/AUDIT_TRIAGE_2026-11-11.md`. No external audit
> firm; Base mainnet first, creator rewards only (airdrop, holder and flywheel shares accrue unpaid), a daily launch cap
> and a launch stop, after the fix PRs listed there are merged. The deployment still needs Malik's go-ahead at the time.
>
> **Malik, now:** (1) fix GitHub Actions billing or the spending limit (CI has not run since 8 Nov), then require the
> `contracts, unit and full suite` and `solana program` checks on `main`; (2) create a Safe on Base for the treasury
> and pick a guardian wallet for the launch stop; (3) a fresh, separate Base keeper key.

## Arbitrum One is back (1 January 2027)

The V2.3 contracts of 27 November are reused; nothing is redeployed. Read on chain on 1 January 2027: the code of all six
contracts is the same as Ethereum's (only the addresses inside differ), `verify` passes, launches are open and no token
has launched yet. Only the $20K start is there: the $3K launchpad was never deployed on Arbitrum.
1. In the Alchemy dashboard, check that Arbitrum is switched on for the app behind `ALCHEMY_API_KEYS`. If it is not, the
   server falls back to the public RPC. With no Arbitrum connection set at all, the site starts with only Arbitrum off.
2. Send the keeper `0x10299c3Cff25C3e775e91463c5D9c8670483d39F` 0.002 ETH **on Arbitrum One**. It holds none there, and
   without it no fees are collected.
3. Restart. Leave `ELPIDA_V2_DISTRIBUTIONS` unset for now: the trader airdrop stays off on every EVM chain.
4. `/ready` lists `arbitrum-mainnet` with `fresh: true`.
5. Launch one token, buy and sell it, and check it on Explore, its token page and in the bot, before announcing.

To hide it again, put `retired: true` back on the Arbitrum entry in `packages/core/mainnets.mjs`.

## X Layer and Ink (staged 27 December 2026)

**X Layer: follow [the step-by-step deploy guide](XLAYER_DEPLOY.md), which has the exact commands. The approvals stop working on 10 January 2027 at 00:00 UTC.**

Both chains are staged and hidden: plans in `deployments/plans/{xlayer,ink}-mainnet-{v23,lowcap}.json` and no records.
X Layer's two plans carry Malik's approvals of 27 December 2026 (good for deploying until 10 January 2027); Ink has none. Nothing goes live until you approve and deploy. Per chain (X Layer gas is OKB, Ink gas is ETH):
1. Add the network to the Elpida Treasury Safe in the Safe app (same address as the other chains). X Layer is on Safe;
   check that Ink appears in the Safe app's network list. If it does not, Ink needs another treasury plan first.
2. `$env:ELPIDA_MAINNET_RPC_URL = "<chain RPC>"; node scripts/v2-mainnet-deploy.mjs check --plan deployments/plans/<chain>-mainnet-v23.json --deployer <deployer address>`
   (the address only). Public RPCs: X Layer `https://rpc.xlayer.tech`, Ink `https://rpc-gel.inkonchain.com`. It reads the
   PoolManager, the Chainlink feed and USDC on chain and prints the gas the deployer needs. Send Claude the plan sha for the
   approval file.
3. Rehearse on anvil, deploy, verify on the explorer, execute the Safe batch, then the USDC distributor (`v2-usdc-airdrop.mjs`,
   which needs a live v3 quote on X Layer or a v4 quote on Ink, see [fork checks](INK_FORK.md)), then `verify`, as for the other chains. Same for the `-lowcap` plan.
4. Set `ELPIDA_RPC_196` / `ELPIDA_RPC_57073` on both servers (Alchemy keys cover both chains), restart, and the chain appears.


To turn on the chat bot (docs/CHAT_BOTS.md): create a bot with @BotFather, make a master key with
`openssl rand -hex 32`, and set `TELEGRAM_BOT_TOKEN` and `ELPIDA_BOT_WALLET_KEY` on **both** servers (same values), then
restart. Keep a safe offline copy of the master key: losing it loses every bot wallet. For Discord, follow "Turning on
Discord" in docs/CHAT_BOTS.md (application ID, public key, bot token, then the interactions URL).

## Telegram custom emoji for the bot (21 December 2026)

Only when you want Elpida's own icons in the Telegram bot (it shows plain emoji until then). With Premium on the
account that owns the bot, send `/myid` to the bot, then on the server in the Elpida folder, with Elpida running:
1. `node --env-file=.env scripts/bot-icons-draw.mjs /tmp/elpida-icons --style elpida` (it reads the stocks' own token icons from the
   running server; add `--site <address>` if Elpida is not on port 3000 here). It names any stock with no icon.
2. `node --env-file=.env scripts/bot-emoji-pack.mjs --owner <your id> --dir /tmp/elpida-icons --preview` (it takes the
   bot token from `.env`, so you never paste it): the bot
   sends you the preview pages, stocks first. No pack is made yet.
3. If they look right, run the same command without `--preview` to make the packs (add `--replace` when they already
   exist). There are about 760 icons in five packs, so it takes a while; Telegram makes it wait at times. If it stops
   partway, run it again without `--replace` and it carries on. Commit the `config/bot-emoji.json`
   it writes on a branch (or paste it into `ELPIDA_BOT_EMOJI` on both servers) and restart.
To keep the packs there are and only make more (Ulquiorra, 29 December 2026: "not replacing the packs, just making
more"), use `--new` in step 3 instead of `--replace`. It deletes nothing, makes packs with only the icons no pack
has yet, and adds their ids to `config/bot-emoji-more.json`, which the bot reads beside the ids it already has, so
`ELPIDA_BOT_EMOJI` stays as it is. If it stops partway, run the same command again.
The 118 launchpads and DEXes added on 29 December 2026 are in their own pack, "Elpida chains and protocols 2", made that day.
Details: docs/CHAT_BOTS.md, "Elpida's custom emoji pack".

## Bot admin and trading any token (21 December 2026)

1. Add `ELPIDA_BOT_ADMINS=6744346194,7487712982` to `.env` on both servers and restart. Then `/admin` in the bot
   opens stats, broadcast, message a user, ban and unban (only for those two accounts).
2. Trading Solana tokens Elpida did not launch needs `JUPITER_API_KEY` (the site's Solana swap already uses it).
3. The 1% fee on outside tokens goes to the treasury each network already uses for launch fees. A network with no
   treasury set refuses outside trades rather than trading without the fee.

## Bot PnL videos: install ffmpeg (22 December 2026)

PnL pictures work with nothing new. PnL videos need ffmpeg on each server that runs the bot:
`sudo apt-get install -y ffmpeg` on Oracle and on Altare (the Docker image installs it already), then restart. Until
then the Video button says videos are not switched on yet. If ffmpeg lives outside the PATH, set
`ELPIDA_FFMPEG_PATH=` in `.env`. A video takes about half a minute of one CPU core; the bot makes one at a time.

## Bot token data: Codex (21 December 2026, optional)

For more reliable market cap and liquidity on the bot's token cards, get an API key at codex.io and add
`CODEX_API_KEY=` to `.env` on both servers, then restart. Without it the bot uses DexScreener, as before.
Since 26 December 2026 the same key also fills top 10 holders, fees paid and EVM pool tax on the token card. Without it those
lines are left out. Codex's docs say holder data needs its Growth plan; check the log for `bot_codex_details_missing`.
To see what your key gets, open `/admin` → Data sources in the bot: each part shows whether Codex answers, and why not.

## Bot token data: GMGN (28 December 2026, optional, off until the key is set)

GMGN fills the token card's gaps: honeypot and burned LP where nothing else can tell, snipers, insiders and bundled
volume. Its terms (section 13.2) ask for its written consent for commercial use, so keep GMGN's reply somewhere safe.
1. Use a GMGN API key you already have, or make one at https://gmgn.ai/ai with reading only (leave swap off). A key of its
   own is better: GMGN counts its request limit by key. The private key GMGN pairs with it stays with you; Elpida never needs it.
2. In the Altare console, open Files, then `elpida-prod-standby.env`, and add a line: `GMGN_API_KEY=` with the key
   straight after it. Do the same on any other server that runs the bot. Never paste the key in chat.
3. Restart, then open `/admin` → Data sources in the bot. The GMGN line shows whether it answers. If it says refused,
   check the key first, then whether the server reaches the internet over IPv6, which GMGN does not accept.
To turn it off, remove the line and restart.

## Bot cash: one USDC balance on Solana (21 December 2026)

Cash is USDC in each user's own default Solana wallet. Users keep a little SOL there for fees (your choice, 21 Dec);
the bot shows it and warns under 0.005 SOL. Cash buys any token on any network and takes sales back in.
1. Get a Relay API key at relay.link and add `RELAY_API_KEY=` to `.env`. Never paste it into chat. Optionally add a
   second key as `RELAY_API_KEY_BACKUP=`: the bot uses it only if Relay refuses the main key, and messages both admin
   accounts when that happens. It never switches keys to get past Relay's rate limits; if volume grows, ask Relay to
   raise your key's limit.
2. Add `ELPIDA_RELAY_FEE_ADDRESS=0x77cc0d45ad157411daac79dbff2b34809ffe4790` (Elpida's Relay fee wallet, chosen by Malik on
   28 December 2026; the website's cash panel and the bot both read it, and the site hides the panel without it).
   Relay only pays app fees to an EVM address, even
   for Solana trades; Elpida's 1% builds up there as USDC and you claim it from Relay with that wallet. Without it, the
   bot refuses outside EVM tokens with cash rather than trade without the fee. Solana tokens bought with cash send the
   1% in USDC to the Solana launch-fee treasury instead (the first such trade creates its USDC account).
3. `JUPITER_API_KEY` must be set for Solana tokens bought or sold with cash.
4. Relay does not document how it builds Solana transactions; the bot checks each one (only your wallet signs, known
   or Relay-listed programs only, no more USDC or SOL than shown) and simulates it before sending. After deploying,
   test once with $5 of cash: buy an outside token on BNB or Base from a token card, then sell it back with
   "Cash 100%". Then start a small launch with an empty wallet and tap "Pay from cash" on its review. If anything is
   refused, send me the bot's message.

## Bot balances: "networks did not answer" (21 December 2026)

The bot's home card names any network whose RPC did not answer. To see why, on the server in the Elpida folder run
`node --env-file=.env scripts/bot-rpc-check.mjs`. It prints each network's result (OK and how fast, or timeout, HTTP
403, rate limited, plan limit reached …) and whether it uses a private RPC or the public fallback, showing only the
host. For each failed network, set a working private RPC as `ELPIDA_RPC_<chain id>` in `.env` (Base 8453, BNB 56,
Robinhood 4663, Ethereum 1, HyperEVM 999, Elysium 99901; Solana uses `SOLANA_RPC_URL`), restart Elpida and run the
check again. An Alchemy key that reached its monthly limit fails every chain that uses it; `ALCHEMY_API_KEYS` adds
spare keys the server moves to.

## Solana: share fees with holders (21 December 2026)

Nothing to set up beyond what runs today, once Oracle (the keeper) is back:
- **USDC payouts from a SOL pair (and SOL payouts from a USDC pair)** swap through Jupiter, so `JUPITER_API_KEY` must be
  set on the server running the keeper. Without it the form offers only the pair's own asset.
- **Keep SOL in the claim wallet** (`9Axyn…6FSu`): opening holders' USDC accounts costs about 0.002 SOL each (holders
  repay it from their share in USDC), on top of the usual 0.05 SOL gas reserve.

## Solana LP fees after graduation, through Squads (17 December 2026)

Only once an Elpida token has graduated (none yet). Every few weeks, or whenever you like:

1. On the server or your PC: `node scripts/launchlab-lp-fees.mjs --cluster mainnet --rpc <your Helius URL>`. It only
   reads, and prints one or more base58 transactions.
2. In the Squads app, for each: Developers → TX Builder → Create transaction → Add instruction → Import base58 encoded
   tx → paste → Add instruction → Run Simulation (must pass) → Initiate. Two members approve, then execute.
3. Nothing else: within an hour the keeper credits the SOL to the tokens and splits it 50/30/20. Keep a little SOL in
   the vault for the network fee and new token accounts.

## USDC trader airdrop on HyperEVM and Elysium, 1 December 2026

Until now these two chains had no USDC distributor, so their traders' 50% built up in the airdrop contract with no
way to pay it (the keeper logged "waiting"). Approved in chat on 1 Dec: deploy one on each, like the other chains.
HyperEVM converts on HyperSwap v3; Elysium on Uniswap v3 (WHYPE/USDC 0.05% pool, thin: fine for small monthly sums).

Per chain, in your ELPIDA folder after `git pull` (PowerShell). HyperEVM RPC: `https://rpc.hyperliquid.xyz/evm`.
Elysium RPC: `https://elysium-rpc.publicnode.com`.
1. Rehearse on a fork. Window 1: `& "$HOME\.foundry\bin\anvil.exe" --fork-url <chain RPC>`.
   Window 2: `node scripts/v2-usdc-airdrop.mjs rehearse --plan deployments/plans/hyperevm-mainnet-v23.json --node http://127.0.0.1:8545`
   (Elysium: `elysium-mainnet-v23.json`). It must end "Rehearsal passed".
2. `$env:ELPIDA_MAINNET_RPC_URL = "<chain RPC>"; node scripts/v2-usdc-airdrop.mjs check --plan deployments/plans/<plan>.json`: all ok.
3. `node scripts/v2-usdc-airdrop.mjs deploy --plan deployments/plans/<plan>.json`: deployer key in the hidden prompt,
   then type DEPLOY. The deployer needs a little HYPE for gas on that chain. It adds `usdcAirdrop` to
   `deployments/<plan>.json`: send that file (and the rehearsal file) back and it goes in a PR. After the deploy
   reaches the server, the keeper stops "waiting" and pays these chains with the others each month.

## Alchemy keys that rotate (25 November 2026)

Alchemy's free plan stops every request once the month's compute is used up (it happened on 25 Nov). The server now
rotates: when a URL or key answers "used up" (HTTP 401/402/403/429, "capacity", "rate limit"), the keeper, prices and
rewards all move to the next one. **Malik:** make free Alchemy accounts (up to 6), then on the mainnet service set
`ALCHEMY_API_KEYS=key1,key2,key3,...` (comma-separated, no spaces needed). Each `ELPIDA_RPC_<chainId>` that is an
Alchemy URL is then also tried with every listed key, so the four `ELPIDA_RPC_*` lines stay as they are. Non-Alchemy
backups can be added to a line too: `ELPIDA_RPC_8453=https://base-mainnet.g.alchemy.com/v2/<key>,https://<other>`.
The logs say `server_rpc_rotated` with a position (2 of 6), never a key. After a restart the server starts from the
first key again and moves on at the first refusal.

## Mainnet: the V2.3 launchpad (50% traders / 30% creators / 20% Elpida), 23 November 2026

**Decided (Malik, 23 Nov):** no flywheel and no holder rewards; every fee of a new launch is split 50% traders (the
monthly EWPR airdrop in USDC), 30% creator, 20% Elpida. The deployed V2.0 hooks cannot change, so V2.3 is a new hook
(contracts/evm/v2/ElpidaV23Hook.sol: the V2.0 hook with only the split changed) and a new factory, airdrop distributor
and router on each chain. Once a chain's V2.3 record is ready, new launches go to V2.3; tokens of the V2.0 launchpad keep
trading, charting and earning on it with their own split. Robinhood Chain starts on V2.3 directly.

Per chain (Base, BNB Chain, Robinhood Chain), in your ELPIDA folder after `git pull`, with `$env:ELPIDA_MAINNET_RPC_URL` set:
1. `node scripts/v2-mainnet-deploy.mjs check --plan deployments/plans/base-mainnet-v23.json`: all ok; note the plan sha256.
2. Send Claude the sha256: the approval file (deployments/approvals/base-mainnet-v23-<sha>.json) is added in a PR.
3. Rehearse on anvil (as for V2.0): `node scripts/v2-mainnet-deploy.mjs rehearse --plan deployments/plans/base-mainnet-v23.json --node http://127.0.0.1:8545`.
4. `node scripts/v2-mainnet-deploy.mjs deploy --plan deployments/plans/base-mainnet-v23.json`, execute the Safe batch
   (deployments/base-mainnet-v23-safe-batch.json), then `verify`. Commit deployments/base-mainnet-v23*.json in a PR.
5. Its USDC airdrop distributor: `node scripts/v2-usdc-airdrop.mjs rehearse|check|deploy --plan deployments/plans/base-mainnet-v23.json`
   (needs deployments/approvals/base-mainnet-v23-usdc-airdrop.json, added with the plan approval).
6. Approve the chain's stock list from the Safe for the new factory, as for V2.0.

## Mainnet: EWPR trader airdrop in USDC, and per-token explorer verification, 22 November 2026

**Decided (Malik, 22 Nov):** the monthly trader airdrop is scored by EWPR (packages/core/ewpr.mjs: S = F^0.8 × C,
C = 0.8 + 0.2 × min(D, 12) / 12; $100 volume, 8 trades, 4 days, 2 weeks, $1 fees) and paid in USDC, on mainnet now.
Existing launchpads keep their fixed split (30% creator, 30% airdrop, 10% flywheel, 10% holders, 20% treasury); the
50 / 30 / 20 split needs a new V2.3 hook and factory (a separate PR). Holder rewards and the flywheel keep accruing.

Per chain (Base, then BNB Chain), in your ELPIDA folder after `git pull`:
1. Rehearse on a fork. Window 1: `& "$HOME\.foundry\bin\anvil.exe" --fork-url <chain RPC>` (Base: add `--hardfork base:Cobalt`).
   Window 2: `node scripts/v2-usdc-airdrop.mjs rehearse --plan deployments/plans/base-mainnet.json --node http://127.0.0.1:8545`.
   It must end "Rehearsal passed" (it deploys, moves native coin in, converts it to USDC and pays a wallet, on the fork only).
2. `$env:ELPIDA_MAINNET_RPC_URL = "<chain RPC>"; node scripts/v2-usdc-airdrop.mjs check --plan deployments/plans/base-mainnet.json`: all ok.
3. `node scripts/v2-usdc-airdrop.mjs deploy --plan deployments/plans/base-mainnet.json` (deployer key in the hidden prompt,
   then type DEPLOY; a few cents of gas). It adds `usdcAirdrop` to deployments/base-mainnet.json: commit that and the
   rehearsal file on a branch and open a PR.
4. On the mainnet Railway service: `ELPIDA_V2_DISTRIBUTIONS=airdrop` (only the airdrop), and `ELPIDA_EXPLORER_API_KEY`
   (Etherscan API V2) if it is not set: the keeper then verifies every launched token on BaseScan and BscScan, a few an
   hour. The first airdrop (November) is scored and paid in the first days of December.

## Base mainnet: Coinbase stocks as pairs, 16 November 2026

Neither Ondo (docs.ondo.finance/addresses: Ethereum, BNB Chain, HyperEVM, Robinhood Chain, Solana) nor xStocks issues
stocks on Base. Base stock pairs were switched off (`STOCK_PAIRS_OFF` in packages/core/pairs.mjs) until the Coinbase
stocks passed the fork rehearsal below; Base is now off that list. A stock is still only a pair once its registry
capabilities are switched on and the Base Safe has approved it.

**Decided (Malik, 16 Nov): Base uses Coinbase Tokenized Stocks** (10 B20 tokens with Chainlink total-return feeds; no
adapter needed, `approvePricedQuote` takes them directly).
1. Done (16 Nov): the fork rehearsal on Foundry's anvil (the stocks are B20 precompiles, which a Hardhat fork cannot
   run). All ten launched at $20,000, returned 97.51% on a buy and full sell, graduated at ×5 (about $30,930 raised
   each, some bought in chunks) and traded after. Evidence: docs/evidence/base-coinbase-stock-rehearsal-2026-11-16.json.
   To repeat it: in one PowerShell window
   `$key = ((Get-Content .env | Select-String '^ALCHEMY_API_KEY=').Line -split '=', 2)[1].Trim().Trim('"')`
   `$block = [Convert]::ToInt64((Invoke-RestMethod -Method Post -Uri "https://base-mainnet.g.alchemy.com/v2/$key" -ContentType 'application/json' -Body '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}').result, 16) - 5`
   `& "$HOME\.foundry\bin\anvil.exe" --fork-url "https://base-mainnet.g.alchemy.com/v2/$key" --fork-block-number $block --hardfork base:Cobalt --compute-units-per-second 100 --retries 10 --fork-retry-backoff 2000`
   and in another
   `node scripts/v2-mainnet-deploy.mjs rehearse --plan deployments/plans/base-mainnet.json --node http://127.0.0.1:8545 --stocks config/stocks/candidates/base-coinbase.json`
   (add `--only NVDAc,TSLAc` to re-run some; a full run can exhaust Alchemy's free tier).
2. Done (16 Nov): the registry records launch quote and graduated pool for the ten (fork evidence, no written
   confirmation from Coinbase), and Base is out of `STOCK_PAIRS_OFF`.
3. You, after the Base mainnet deploy: `STOCK_LIST_RPC_URL=<rpc> node scripts/stock-list.mjs base config/stocks/candidates/base-coinbase.json`
   (it checks each feed's description), then approve the list from the Base Safe.
4. You, when stock pairs should go live: set `ELPIDA_TOKENIZED_EQUITY=1`, `ELPIDA_TOKENIZED_EQUITY_COINBASE_LAUNCH_QUOTE=1`
   and `ELPIDA_TOKENIZED_EQUITY_COINBASE_GRADUATED_POOL=1` on the mainnet service. The production guard allows them
   since 18 November (it notes them in the deploy log).

## Solana devnet: creator vaults (splits, X and website allocations, holder strategies), 16 November 2026

A program upgrade. A V2 launch can now send the creator's 30% to a creator vault fixed at launch: split between up to 8
wallets, X accounts and websites (X and website shares held until their owners verify), shared with holders, or
swapped into a reward asset for holders (SOL, USDC or tTSLAon on devnet). The Elpida Solana keeper posts and pays the
holder rounds and binds verified X and website wallets; it cannot send the vault's money anywhere else.

| Build | Size | SHA256 (Solana CLI 2.3.13) |
|---|---|---|
| test (`--features testnet`, devnet) | 1,316,736 bytes | `df0347abb6013b213be9ccfe56d3978c789756e655be8a0b42e2132a79181f7d` |

In your ELPIDA folder (PowerShell), after `git pull`:

1. `certutil -hashfile contracts\solana\build\elpida_launchpad.so SHA256` must print the hash above.
2. `npm.cmd run solana:deploy -- --upgrade --keypair "C:\Users\HomePC\Desktop\OneForAll\ELPIDA\elpida-v1\local-data\solana-deployer.json"`
   (about 10 devnet SOL while the buffer is written; most comes back). It records `creatorVaults: true` in
   `deployments/solana-devnet.json`; commit that on a branch and open a PR so the launch form offers the options.
## Solana devnet: USDC and TEST-MEME as ELPIDA V2 pairs, 16 November 2026

No program upgrade. After this PR is merged and `git pull`, in your ELPIDA folder (PowerShell):

`npm.cmd run solana:deploy -- --v2-pairs --keypair "C:\Users\HomePC\Desktop\OneForAll\ELPIDA\elpida-v1\local-data\solana-deployer.json"`

It ends with `ELPIDA V2 USDC pair ready: …` and `ELPIDA V2 TEST-MEME pair ready: …` and rewrites
`deployments/solana-devnet.json`; commit that on a branch and open a PR. Both curves run $50 → $250 in the pair asset
(TEST-MEME at $50 per 500,000); the $10 fee stays in SOL.

## Solana devnet: tTSLAon as an ELPIDA V2 pair (test price), 15 November 2026

Pyth publishes no TSLA price on Solana devnet (only crypto, forex and metals), so the devnet V2 stock pair runs on a
**round test price**, like the EVM test stocks: the test build gains `set_test_stock_price` (upgrade authority only,
PDA `["test-price", mint]`) and `read_price` accepts that account in the test build only. The mainnet build has neither.
tTSLAon is priced at $410; each launch starts at $50 of market cap, like the SOL pair; the $10 fee stays in SOL.

| Build | Size | SHA256 (Solana CLI 2.3.13) |
|---|---|---|
| test (`--features testnet`, devnet) | 1,177,704 bytes | `2153ae3b5d6c482c67e4b6fb63283cab92cda5668fc9d4d943d4d6e78cb37418` |

In your ELPIDA folder (PowerShell), after `git pull`:

1. `certutil -hashfile contracts\solana\build\elpida_launchpad.so SHA256` must print the hash above.
2. Upgrade the program and set up the pair in one run (the deployer wallet needs about 10 devnet SOL while the
   upgrade buffer is written; most of it comes back):
   `npm.cmd run solana:deploy -- --upgrade --stock-pairs --v2-stocks --keypair "C:\Users\HomePC\Desktop\OneForAll\ELPIDA\elpida-v1\local-data\solana-deployer.json"`
   It ends with `ELPIDA V2 tTSLAon pair ready: … (test price $410).` and rewrites `deployments/solana-devnet.json`.
3. Commit and push `deployments/solana-devnet.json` on a branch and open a PR, so the site offers the pair.

Then on elpida.fun (Solana Devnet): Create → Tokenized stock → tTSLAon, pay the first buy in tTSLAon (Operator panel →
Test funds → Get 25 tTSLAon). Not yet for stock-pair tokens: the keeper's trader airdrop and holder rounds (their
shares accrue in tTSLAon in the reward vaults) and the flywheel.

## Move hosting to a friend's Oracle server, 24 November 2026

Railway billed $55 last cycle and is at $25.82 of a $30 cap (services stop at the cap). A friend gave SSH
access to his Oracle VM, which already runs his own apps. Runbook: `docs/ORACLE_HOSTING.md` → "Shared server".

1. **Now:** Railway → Usage → open each project; delete the ones not in use (all but Elpida's `proud-illumination`
   cost about $10 this cycle). Keep the $30 cap.
2. **Now:** Cloudflare Zero Trust → Tunnels → create `elpida-oracle`, hostname `staging.elpida.fun` → HTTP
   `127.0.0.1:3000`. Keep the token for the server; never paste it into chat.
3. **After this PR is merged:** on the server (`ssh -i <your key file> <user>@<server address>`; the address and key file name are kept out of this public repo):
   `git clone https://github.com/ulquimakesmagic/ELPIDA.git ~/elpida-setup && sudo bash ~/elpida-setup/deploy/oracle/setup-shared.sh`,
   paste the tunnel token when asked, then steps 4–5 of the runbook (variables, restore, `doctor.sh`, staging check).
4. Ask the server's owner to add Malik as an Oracle administrator before the cut-over (step 7).

## Move hosting from Railway to Oracle Cloud (free), 13 November 2026

Full runbook: `docs/ORACLE_HOSTING.md`. Railway stays live until the cut-over, and can be brought back in minutes.

1. **Now:** create the Oracle Cloud account (pick the home region carefully; it cannot change) and the VM: Ubuntu 24.04,
   VM.Standard.A1.Flex, 2 OCPU / 12 GB (all of the free A1 allowance), 100 GB boot volume, your SSH public key.
   Optional but recommended: upgrade to Pay As You Go with a $1 budget alert (free resources stay free).
2. **Now:** Cloudflare Zero Trust → Tunnels → create `elpida-oracle`; public hostname `staging.elpida.fun` →
   `127.0.0.1:3000`. Keep the token for the VM; never paste it into chat.
3. **After this PR is merged:** on the VM, run `deploy/oracle/setup.sh` (step 3), paste Railway's variables into
   `/etc/elpida/elpida.env`, run `doctor.sh` and send Claude its output (names only), then restore the newest backup.
4. Check https://staging.elpida.fun together (staging mode: no keepers, no backups, no launches).
5. Cut-over together (step 7), then within a week move backups to R2 + Oracle Object Storage (step 6) and delete the
   Railway service, volume and bucket (step 8).

## Solana USDC pool and testnet setup fixes, 11 November 2026

- The Solana payout pool is pinned (`deployments/solana-devnet.json` → `v2.usdc`, pool `5QYRTeS…iwo`). It opened at
  0.05 SOL : 2 USDC, about $40 per SOL against ~$83. The keeper now converts only when the pool pays at least 95% of
  SOL/USD, and at most 2% of the pool's SOL per conversion. **Done 11 Nov:** Malik rebalanced it with 0.877 USDC
  (tx `5GkvvTF8…7UP3`); it now prices SOL at about $82. Run `--rebalance` again whenever it drifts.
- Conversion liquidity takes missing test stock from the stock's faucet; errors name what is short.
- `solana-upgrade.cmd` keeps the recorded test stock pairs (the 11 Nov upgrade had dropped tTSLAon from the record).

## Holder sharing in dollars, and conversion pools on every test network, 11 November 2026

- **Wallet + X + website allocations** no longer fail with "Every allocation share must be above zero": the shares were read from a field the form no longer fills. Nothing to do.
- **Share fees with holders** now asks for dollars: a distribution threshold (default $20) and a minimum holding value (default $20), both editable. The threshold is converted to the pair asset at the launch-time price and fixed in the vault; the vault also records both dollar figures (ElpidaV2CreatorRewards version 2). The keeper applies the minimum holding value at the token's last trade price each round, and waits rather than guess when there is no fresh price. Earlier vaults keep working.
- **Conversion pools** (native coin ↔ test stock) can now be funded on Ethereum Sepolia, Base Sepolia, BNB testnet and Robinhood testnet: Operator panel → Pairs → "conversion liquidity", with the stock's controller wallet (at most 0.1 test coin per setup; PancakeSwap uses its 1% tier). Do this on Robinhood for tTSLAon (0xc6df…af87) so the token page can take ETH.
## Solana: V2 stock pairs (Ondo), 13 November 2026

V2 now takes issuer-controlled stocks (Ondo's Token-2022 mints) as pairs that graduate into the program's own locked
pool. Each launch starts at the stock's dollar value: Pyth's share price (bound per pair with `set_quote_pricing`)
times the mint's ScaledUiAmount multiplier; a paused mint cannot launch. The $10 fee stays priced in SOL. Checked on
13 November: Solana mainnet TSLAon is Token-2022, 9 decimals, multiplier 1, Pausable, a freeze authority, and a
TransferHook with no program set, which the program accepts.

| Build | Size | Rent at deploy | SHA256 (Solana CLI 2.3.13) |
|---|---|---|---|
| test (`--features testnet`, devnet) | 1,159,416 bytes | — | `8856e1702e3f6d70401e07a559a027665e1b68929fb95c5cd4da4ae180e90a7b` |
| mainnet (`--features no-idl`) | 856,528 bytes (+27 KB for stock pricing) | about 5.97 SOL | `b517c41f915376c5516319bfe6eab1e81db1e7b6032bb1057616aa755aa40e69` |

Not yet: the site's Solana stock launch (posting a fresh Pyth price first) and the Solana mainnet deploy path. If Ondo
ever sets a transfer-hook program on its mints, stock transfers through the program stop until it passes that hook's
accounts.

## Ondo stocks per EVM chain: status, 18 November 2026

Malik, 18 Nov: Ondo stocks on the other EVM chains go ahead without a partnership (Ondo support answered on 18 Nov
that Partnerships will reach out "if there's a fit"; nothing in it blocks the integration). Chainlink's Ondo page says
that once the tokens are on chain anyone can hold them. Evidence: `docs/sources/ondo-address-check-2026-11-18.json`.

| Chain | Ondo stocks | Price source | Status |
|---|---|---|---|
| Base | none (Ondo is not on Base) | — | Coinbase stocks instead (above) |
| Ethereum | 10 candidates, addresses match Ondo's list | 8 direct Chainlink feeds, 2 adapters | ready for the steps below after the Ethereum deploy |
| BNB Chain | 13 candidates, addresses match Ondo's list | 13 adapters (Chainlink share price x Ondo sValue) | ready for the adapter steps below after the BNB deploy |
| Robinhood Chain | 15 tokens (`config/stocks/candidates/robinhood-ondo-unpriced.json`) | none yet | no stock pairs; tiny supplies and no Ondo feed or sValue oracle on that chain |
| Robinhood Chain (Robinhood's own stock tokens, 24 Nov) | 32 tokens (`config/stocks/candidates/robinhood-chainlink.json`): addresses from api.robinhood.com/rhj/assets, feeds from Chainlink's Robinhood Chain list | one Chainlink feed per token (price × Robinhood's multiplier) | ready: run stock-list, then approve in the operator panel |

Robinhood Chain gets Ondo pairs once Chainlink lists an Ondo feed there or Ondo deploys its SyntheticSharesOracle
there (then the BNB adapter path works unchanged). Every Ondo token has a `compliance` contract, so the fork rehearsal
(launch, buy, sell, graduate through our router) is what proves a pool can hold it; run it before approving a list.

Mainnet stock pairs also stay behind the production guard (`tokenized_equity_on`) until you lift the beta rule, on
every chain including Base.

## Ethereum mainnet on V2.3 (prepared 24 November 2026)

`deployments/plans/ethereum-mainnet-v23.json` (50/30/20, same Safe, keeper and guardian) and the USDC payout route
(Uniswap v3 SwapRouter02 and QuoterV2 on Ethereum) are in place. The deploy is about 12.5M gas plus about 3.5M for the
USDC distributor and Safe batches: do it on a low-gas day (under 1 gwei is about $15–20 in total). Railway needs
`ELPIDA_RPC_1` (a private Ethereum RPC) and `ELPIDA_INDEX_RPC_1` (a public one, for the indexer's wide log scans).

1. Add Ethereum to the Elpida Treasury Safe in the Safe app; send the deployer gas: about 0.005–0.01 ETH when the base fee is under 0.5 gwei. `check` prints the exact amount needed at that moment (15M gas × base fee + 25% + tip, never under 0.003 ETH).
2. `node scripts/v2-mainnet-deploy.mjs check --plan deployments/plans/ethereum-mainnet-v23.json --deployer <deployer address>`
   (the address only, never the key; the "deployer holds gas" row shows what is needed right now), then send Claude the sha
   for the launchpad approval file.
3. The USDC distributor needs `deployments/approvals/ethereum-mainnet-v23-usdc-airdrop.json`, written from Malik's own
   approval (same shape as the Base one).
4. rehearse → deploy → explorer verify → Safe batch → USDC distributor rehearse/deploy → `verify` → record PR, as for
   the other chains; then the Ondo stock list (`config/stocks/candidates/ethereum-ondo.json`) and its approval.

## More Ethereum stocks: MSTRon, 24 November 2026

Malik, 24 Nov: more stocks on Ethereum, Chainlink only (no Pyth without a paid plan). Chainlink's Ethereum directory has
a direct MSTRon feed ("MSTRon / USD (Calculated)"); MSTRon is in `ethereum-ondo.json`. GOOGLon and NVDAon cannot be
adapted on Ethereum: Ondo's SyntheticSharesOracle there (0x9BC39DB6…1bE6, the right address) answers `AssetNotFound`
for NVDAon (checked 24 Nov), so it only carries the tokens Chainlink already prices. No Chainlink feed exists on
Ethereum for AAPL, MSFT, AMZN, META, COIN, NFLX, HOOD, MRK, AZN or MCD (checked 24 Nov).

```
$env:STOCK_LIST_RPC_URL = "https://ethereum-rpc.publicnode.com"
node scripts/stock-list.mjs ethereum config/stocks/candidates/ethereum-ondo.json
```
Expect 8 of 9 (SPYon stays out). Push the list on a branch; then the operator panel approves MSTRon (one Safe batch).

## Robinhood stock tokens on Robinhood Chain, 24 November 2026

Robinhood issues its own stock tokens on Robinhood Chain, and Chainlink publishes one USD feed per token there (the
token price, already multiplied by Robinhood's corporate-action multiplier), the same shape as the Coinbase stocks on
Base. `config/stocks/candidates/robinhood-chainlink.json` pairs the 32 tokens that have a feed (the 24/5 feed where
Chainlink also lists a 24/7 one). Swap on Robinhood Chain goes through KyberSwap like the other chains.

```powershell
git pull
$env:STOCK_LIST_RPC_URL = "<your Robinhood Chain RPC>"
node scripts/stock-list.mjs robinhood config/stocks/candidates/robinhood-chainlink.json
```
Commit `config/stocks/robinhood-mainnet.json` on a branch, then Operator panel → Robinhood Chain → Launchpads →
Approve, and sign the batch in the Robinhood Chain Safe.

## Ondo stocks on Ethereum mainnet, 13 November 2026

Malik, 13 November: Ondo stocks go live without waiting for Ondo's reply, with neutral wording (no "powered by"), and
the US restriction in the Terms. Chainlink publishes feeds for **9** Ondo tokens, all on Ethereum (none yet on BNB
Chain, Solana or Base; Ondo is not on Base). `config/stocks/candidates/ethereum-ondo.json` lists **8** of them:
addresses from Ondo's own asset pages (app.ondo.finance), Chainlink's "calculated" feed for each (equity price × Ondo's
multiplier), 4-day staleness for weekends. FLHYon is left out: Chainlink lists two different calculated feeds for it.

1. Once the Ethereum Safe exists and `ethereum-mainnet.json` has its wallets, run the free fork test (an Ethereum RPC,
   e.g. Alchemy's free tier; nothing is sent):
   ```
   node scripts/v2-mainnet-deploy.mjs rehearse --plan deployments/plans/ethereum-mainnet.json --fork <ETH RPC> --stocks config/stocks/candidates/ethereum-ondo.json
   ```
   Each stock is approved, launched against at $20,000, bought and sold back through our router on the fork. The result
   is saved to `deployments/ethereum-mainnet-stock-rehearsal.json`; push it on a branch for review.
2. Build the verified list (reads only):
   ```
   $env:STOCK_LIST_RPC_URL="<ETH RPC>"
   node scripts/stock-list.mjs ethereum config/stocks/candidates/ethereum-ondo.json --source "app.ondo.finance asset pages and Chainlink's feed directory, 13 November 2026"
   ```
   Push `config/stocks/ethereum-mainnet.json` on a branch.
3. After the Ethereum deploy: operator panel → Pairs → V2 card → approve the stock list. With a Safe treasury it
   downloads Transaction Builder files (25 stocks each) for the Safe to sign.

## Ondo stocks on BNB Chain (and 2 more on Ethereum): price adapters, 13 November 2026

Chainlink has no feed for Ondo's tokens on BNB Chain, but it has feeds for **14 underlying shares** there, and Ondo
publishes each token's shares multiplier on chain (`SyntheticSharesOracle.getSValue`, read on 13 November: TSLAon
1.000000, NVDAon 1.001715 on BNB; SPYon 1.009473 on Ethereum). `ElpidaOndoStockFeed` answers price × multiplier like
a Chainlink feed and refuses while Ondo pauses a token for a corporate action, so the V2 factory and the stock list use
it unchanged. One small contract per stock; nothing in it can change after deployment.

- BNB: `config/stocks/candidates/bnb-ondo-underlying.json`, 13 stocks (AAPL, AMZN, COIN, GME, GOOGL, JPM, META, MRNA,
  MSFT, NFLX, NVDA, PFE, TSLA). Morgan Stanley has a Chainlink feed but no Ondo token page under that name.
- Ethereum: `config/stocks/candidates/ethereum-ondo-underlying.json`, GOOGLon and NVDAon (Chainlink's 24/5 feeds), on
  top of the 8 with direct feeds.

1. Check (reads only), with a BNB RPC:
   ```
   $env:ELPIDA_MAINNET_RPC_URL="<BNB RPC>"
   node scripts/ondo-stock-feeds.mjs check --network bnb --list config/stocks/candidates/bnb-ondo-underlying.json
   ```
2. With your go-ahead at the time: `deploy` instead of `check` (13 contracts, a few cents each on BNB). It asks for the
   deployer key with the hidden prompt and a typed DEPLOY, then writes `deployments/bnb-ondo-feeds.json` and
   `config/stocks/candidates/bnb-ondo-adapted.json`.
3. `node scripts/stock-list.mjs bnb config/stocks/candidates/bnb-ondo-adapted.json` (with `STOCK_LIST_RPC_URL`), push
   the results on a branch, then approve the list from the operator panel after the BNB deploy (Safe batches).

Pyth (for stocks Chainlink does not cover) is a later step; it needs a price update in the launch transaction.
## Solana: V2-only mainnet build, 13 November 2026

Mainnet is V2-only on every chain (Malik, 13 November), and the $200 test budget cannot cover the old program's rent.
The mainnet build now leaves out the test instructions and the Model 10 launch, partner tiers, PumpSwap migration and
Raydium buybacks; the test build keeps them, so devnet and the tests are unchanged. Both builds use `opt-level = "z"`.
The mainnet build also leaves out Anchor's on-chain IDL instructions (`--features no-idl`).

| Build | Size | Rent at deploy | SHA256 (Solana CLI 2.3.13) |
|---|---|---|---|
| test (`--features testnet`, devnet) | 1,132,064 bytes | — | `3c3a5b1518590d6a90660c1c85e24a9801241260feb67a32b9e86448e0a346e0` |
| mainnet (`--features no-idl`) | 829,312 bytes (was 1,229,872) | about 5.78 SOL (was 8.56) | `f8d9f33f005eced0c184f57997566167c50de2019f35c384cb2885fe7276213d` |

1. Upgrade the devnet program with the test build as before (`solana-upgrade.cmd`). Nothing changes for devnet users.
2. Solana mainnet is not deployed yet: `scripts/solana-deploy.mjs --cluster mainnet` refuses until its V2-only setup
   lands with the Solana mainnet release (with the SOL audit fixes and Squads). Plan the rent from Base launch fees.

## Solana devnet: USDC payouts (program upgrade), 11 November 2026

After the Solana USDC payouts PR is merged:
1. Upgrade the devnet program as before (`solana-upgrade.cmd`, which uses `contracts/solana/build/elpida_launchpad.so`).
   SHA256 (Solana CLI 2.3.13): test build
   `2855f86096ddca5b495f8ec0dcb7b5d3e28fcfc9add024a6d2f6e5238511b875`. (Mainnet build, not deployed:
   `059be4a6c727f277704a41975d66c245e08c9941331f67a855cdc8f9a47bdf03`.)
2. Get devnet USDC for the deployer `FeUWFps7…KaH8` at https://faucet.circle.com (Solana Devnet), at least 7.5.
3. `node scripts/solana-usdc-payouts.mjs` (defaults: 0.05 SOL + 7.5 USDC, plus ~0.25 SOL for Raydium's fee and
   rent). It prints a `usdc` block: send it to me to pin. From then on the Solana keeper pays rewards in USDC.

## Stock list for mainnet (100+ stocks), 10 November 2026 — when Ondo and Chainlink answer

1. Collect, per chain, each stock's token address (Ondo's addresses page / GM API) and its Chainlink Ondo GM feed
   proxy (docs.chain.link → Tokenized equity feeds → Ondo) into a `candidates.json` like
   `[{"symbol":"TSLAon","name":"Tesla","address":"0x…","feed":"0x…"}]`. Send it to me if you prefer; I format it.
2. Run `STOCK_LIST_RPC_URL=<your RPC> node scripts/stock-list.mjs ethereum candidates.json` (likewise `bnb`). It checks
   every stock on chain and writes `config/stocks/<chain>-mainnet.json`; rejects are listed with the reason. Commit it in a PR.
3. After the mainnet V2 launchpad exists: operator panel → Launchpads → V2 card → **Approve N more stocks**. With a Safe
   treasury this downloads one file per 25 stocks; drag each into Safe{Wallet} → Transaction Builder and sign.
Details: `docs/V2_0_STOCKS.md`.

## Backups clean themselves up, 10 November 2026 — nothing to do

On 10 November the 27 oldest backup folders were deleted by hand (27 GB → 3 kept). After this change is merged, each
daily backup deletes the ones its policy no longer keeps (7 daily, 4 weekly, 3 monthly) and leaves out the chain
indexes, so a copy is a few MB instead of ~1 GB. Optional Railway variables are in `docs/RAILWAY_BACKUPS_AND_MONITORING.md`.

## Stablecoin payouts on BNB Chain testnet (tUSDC) and Robinhood Chain testnet (tUSDG), 11 November 2026

After this change is merged and Railway has redeployed, on each of the two networks (keep ~0.02 test BNB / ETH free):
1. Operator panel → Launchpads → V2 card → **Set up tUSDC for payouts** (BNB) / **Set up tUSDG for payouts**
   (Robinhood): 4 confirmations. It deploys Elpida's labelled, no-value test dollar and opens a small pool for it.
2. Same card → **Deploy tUSDx payout distributors** (2 confirmations).
3. Send me the JSON the card shows (`payoutStable`, `usdcAirdrop`, `usdcHolder`) to pin.

## USDC payouts for the trader airdrop and holder rewards (EVM test networks), 10 November 2026

After the USDC payouts PR is merged and Railway has redeployed, on each EVM test network (Base Sepolia, Ethereum
Sepolia, Robinhood Chain testnet; BNB Chain testnet has no SwapRouter02, so it keeps paying in kind for now):
1. Operator panel → Launchpads → switch to the network → V2 card → **Deploy USDC payout distributors** (2 confirmations).
2. Send me the two addresses it shows (`usdcAirdrop`, `usdcHolder`) to pin in `networks.mjs`.
3. For assets you want converted, make sure a Uniswap v3 pool to USDC (or to WETH) has liquidity, e.g. the test stock
   tNVDAon. Without one, that asset stays in its vault and the keeper card says so; nothing is lost.
**Ethereum Sepolia: done** (deployed by Malik 11 November: airdrop `0x86E79d3f…D3b`, holders `0x572D4044…1e75`; checked on chain: sources are the pinned distributors, operator the V2 keeper, Sepolia USDC, Uniswap SwapRouter02; pinned). **Base Sepolia: done** (11 November: airdrop `0xC745acDA…D31f`, holders `0xa0545230…3781`; same checks: pinned sources, keeper operator, Base Sepolia USDC, Uniswap SwapRouter02; pinned). BNB Chain testnet (no Circle USDC; PancakeSwap router) and Robinhood Chain testnet (pays in USDG, no official test USDG) need their own payout stablecoin first: in progress.
Rounds already posted keep paying as before. The flywheel is unchanged. The keeper refills its own gas from each
round's native coin (up to 0.05, at most 10% of it); optional Railway overrides: `ELPIDA_V2_KEEPER_GAS_TARGET` (e.g.
`0.1`) and `ELPIDA_V2_KEEPER_GAS_SHARE_BPS` (e.g. `500` for 5%). Keep some native coin in the keeper wallet anyway.

## Optional: X sign-in for X allocations (V2 test networks)

Website allocations verify with a DNS record and need nothing from you. To let X account owners claim their share:
1. Create an app at developer.x.com with OAuth 2.0 (read-only scopes: tweet.read, users.read).
2. Set its callback URL to `https://elpida.fun/api/rewards/x/callback`.
3. In Railway add `ELPIDA_X_CLIENT_ID`, `ELPIDA_X_CLIENT_SECRET` and `ELPIDA_X_REDIRECT_URI=https://elpida.fun/api/rewards/x/callback`.
Until then X shares stay held in their allocation contract (nobody can take them).

## ELPIDA V2 on Solana devnet: upgrade and set up, after step 4a is merged

The program in `contracts/solana/build` carries ELPIDA V2 steps 1 to 3 (V2 pairs, `launch_v2`, the five-way fee ledger,
graduated-pool harvests, reward rounds and the flywheel; docs/V2_0_SOLANA.md). Existing Solana tokens keep trading as
before. The deployer wallet `FeUWFps7CYtrXNXosirwJCfFQM5Na6PamEV6hpFcKaH8` already holds the 10 devnet SOL it needs
(most of it comes back after the upgrade; about 2 SOL stays as rent for the larger program). In your ELPIDA folder
(PowerShell), after `git pull`:

1. Check the build: `certutil -hashfile contracts\solana\build\elpida_launchpad.so SHA256` must print
   `54b53d5411cbf3373d6dcadf25855317ef256e37a6597d62233cf2fd3238e8ce`. (Mainnet build, not deployed:
   `3e0977f6ccaccdbc9a2f2a40e754fb157d10f355f2c2dc1c7884f78445473838`.)
2. Create the keeper's Solana key: `node scripts/solana-keeper-key.mjs`. It prints the keeper address and where the key
   file is (`local-data\solana-v2-keeper.json`). Never send the file to anyone.
3. Send that keeper address about 1 devnet SOL (it pays network fees and round accounts; reward funds never pass
   through it).
4. Upgrade and set up V2 in one run:
   `npm.cmd run solana:deploy -- --upgrade --v2 --keeper <keeper address> --keypair "C:\Users\HomePC\Desktop\OneForAll\ELPIDA\elpida-v1\local-data\solana-deployer.json"`
   It upgrades the program, creates the V2 SOL pair (1.00% minimum fee, $50 → $250 test curve) with USD pricing, and
   the monthly airdrop and weekly holder distributors run by the keeper. It writes `deployments/solana-devnet.json`.
5. Commit and push `deployments/solana-devnet.json` (or send it to Claude to commit), so the site offers V2 on Solana.
6. In Railway, add `ELPIDA_V2_KEEPER_SOLANA_KEY`: open `local-data\solana-v2-keeper.json` and paste its whole content
   (a list of numbers) as the value. Step 4b's keeper uses it for payouts, rounds and the flywheel.

## ELPIDA V2 on Robinhood Chain testnet, 9 November 2026

Robinhood Chain testnet has no Uniswap v4, so V2 there runs on a labelled test copy of Uniswap's own PoolManager (the
published v4-core 1.0.2 contract, unchanged), exactly as on BNB Chain testnet. USD pricing comes from the relay feed
the server already keeps (Chainlink ETH/USD copied from Base Sepolia). Tokens on it trade through Elpida's router only;
Uniswap's site and aggregators do not route to a test copy. Mainnet needs Uniswap's own v4 deployment on that chain.

After this PR is merged and Railway has redeployed:

1. Operator panel (`elpida.fun/#/monkey`), **Launchpads** tab, switch to Robinhood Chain Testnet and connect the
   deployer wallet (it needs some test ETH; the faucet is in the **Test funds** tab).
2. Press **Deploy test PoolManager (1 confirmation)**.
3. Then **Deploy ELPIDA V2 test launchpad** (10 steps, resumable), as on the other chains.
4. Optional: **Approve test stocks as V2 pairs**.
5. Send Claude the test PoolManager address and the V2 deployment JSON the page shows, to be pinned.
6. Send the keeper wallet (`0x95d3…5124`) a little Robinhood testnet ETH for gas.

## Model 11 retired for new launches, 9 November 2026 — nothing to do

Malik decided Model 11 is no longer needed: ELPIDA V2 is built on the same Uniswap v4 design (one pool, liquidity locked
from the first trade) and replaces it. The operator panel no longer offers the Model 11 card (deploy, test-stock
approvals), and the launch form no longer offers Model 11. Its pinned launchpads on Base Sepolia, Ethereum Sepolia
and BNB testnet stay indexed, so tokens already launched on them keep trading, charting and paying fees. The
sections below about Model 11 are history. The BNB testnet test PoolManager stays: V2 needs it there.

## Model 11 stock pairs on BNB Chain testnet, 6 November 2026

After this PR is merged and Railway has redeployed:
1. Open the operator panel, **Launchpads** tab, on BNB Chain testnet, with the treasury wallet (`0xf5B0…639D`).
2. Under **Test stock pairs** in the Model 11 card, press **Approve tNVDAon for Model 11** (one confirmation each;
   the other test stocks the same way). It starts at the same price as on Model 10.
3. Launch with **Launch model: Model 11 test** and the tNVDAon pair, with a small first buy in tNVDAon (get some from
   the **Test funds** tab). Then buy and sell it.
4. Optional: pause tNVDAon in the Pairs tab. Trades should stop with the reason and fees stay held. Unpause it, and
   trades and fee payouts resume.

## Model 11 on BNB Chain testnet, and test funds moved to the operator panel, 6 November 2026

**Done, 6 November 12:15.** Pinned in `networks.mjs`: test PoolManager `0x251E30304241c21d76219e56f3611d8b53F03a13`
(block 141138906), factory `0xA05eEe6f4443707EF6a88D4aE478c297342C0fd2`, hook `0x11C491F546491259f6B017E95fd918bBA7dC28CC`,
router `0xA2DC3f5Ae12811404a4667C147c60D46748865fB`, from block 141139092. Once Railway has redeployed, launch a small
Model 11 token on BNB Chain testnet and buy and sell it.

BNB Chain testnet has no Uniswap v4 (Uniswap deployed it on BNB mainnet only), so Model 11 there runs on a labelled
test copy of Uniswap's own PoolManager (the published v4-core 1.0.2 contract, unchanged). After this PR is merged and
Railway has redeployed:

1. Operator panel (`elpida.fun/#/monkey`), **Launchpads** tab, switch to BNB Chain testnet and connect the deployer
   wallet (it needs some tBNB; the faucet is now in the **Test funds** tab).
2. Press **Deploy test PoolManager (1 confirmation)**.
3. Then **Deploy Model 11 test launchpad (about 7 confirmations)**.
4. Send Claude what the page shows (PoolManager, factory, hook, router, block) to be pinned.

Test funds (the gas faucet, the test pair assets and Circle's test USDC) are now only in the operator panel's
**Test funds** tab. The public Network and wallet dialog keeps the network choice and the wallet connection.

## Model 11 test launchpad (Uniswap v4) on Base Sepolia and Ethereum Sepolia, 6 November 2026

**Done, 6 November 11:09.** Both test launchpads are deployed and pinned in `networks.mjs`:
- Ethereum Sepolia: factory `0x1136B6D2410b1B32Ec6039aD92a0B110A934aCE9`, hook `0xbe3C898140D32DFcAa1DeE5B1BaDE36BCe4B68cC`, router
  `0xC5FA99cFd6c752199BCb37f9dEF3fb94279b7B3c`, from block 12075675;
- Base Sepolia: factory `0x70e5E07a4EBBCcE5144DEd022a1ADE2019538Da3`, hook `0x8D4342B2fB2E52822CD6c4ceECb4628b1B90e8cC`, router
  `0x1136B6D2410b1B32Ec6039aD92a0B110A934aCE9`, from block 55188766.

The Ethereum Sepolia run stopped twice on lagging RPC nodes (after the hook, and at the third signature with "replacement
transaction underpriced"); both are handled now. Once Railway has redeployed, try step 4 below.

Model 11 keeps the launch curve inside one Uniswap v4 pool, with its liquidity locked from the first trade. It is not
audited: test networks only, and every Model 11 token is labelled as a test. Nothing here touches mainnet or the
Model 10 launchpads, which keep working as before. After this PR is merged and Railway has redeployed, on each of
Base Sepolia and Ethereum Sepolia:

1. Open the operator panel (`elpida.fun/#/monkey`), sign in, and open the **Launchpads** tab (6 November: every
   launchpad deployment moved there; visitors no longer see setup buttons). Switch to the network and connect the
   deployer wallet: it becomes this launchpad's treasury and needs a little test ETH for gas (about 0.05).
2. Press **Deploy Model 11 test launchpad (about 7 confirmations)**: the CREATE2 deployer, the factory ($50 starting
   FDV, token details required), the hook, connecting the hook, USD pricing, the USDC pair, then the router. The page
   first spends a few seconds finding the hook's address (its last bits are its Uniswap v4 permissions). If a step is
   rejected or fails, press the button again: finished steps are kept.
3. Send Claude the addresses the page shows (factory, hook, router, block). Claude pins them in
   `packages/core/networks.mjs` (`v4.shared`), so the site lists Model 11 tokens for every visitor.
4. Then try it: on the launch form, under **Launch model**, choose **Model 11 test · Uniswap v4**, launch with a small
   first buy, then buy and sell on the token page.

Uniswap's own v4 PoolManager is used on each network (Base Sepolia `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408`,
Ethereum Sepolia `0xE03A1074c86CFeDd5C142C4F04F1a1536e203543`); the page checks it has code before deploying.

## Pay in SOL for Solana stock pairs on devnet, 5 November 2026

**Status, 5 November 22:40:** the devnet program is upgraded (step 2 done). That run created a second tTSLAon
(`EmRwecYo…AxwpS`) because the local deploy state had lost the first one; the scripts now always reuse the published
mint. The tTSLAon to use stays `HE4LBuPDgFQCHT88Z4UMh62xKoJaTAQuzNHjAvCkHjYd` (ISSHIKI is paired with it); the second
one is an unused test token. For step 3, in PowerShell type the price itself, without `<` `>`:
`git checkout -- deployments/solana-devnet.json`, `git pull`, then
`node scripts/seed-solana-conversion.mjs --stock-usd 440 --mint HE4LBuPDgFQCHT88Z4UMh62xKoJaTAQuzNHjAvCkHjYd --dry-run --keypair <deploy key path>`
(440 is only an example: use Tesla's share price now), and the same without `--dry-run`.


No devnet DEX accepts Ondo-shaped mints, and Jupiter does not run on devnet, so the program's test build now has its
own small SOL/stock conversion pool. The mainnet build refuses it; on mainnet the same payments will go through
Jupiter. Two steps, both with the deploy key, after this PR is merged:

1. `git pull`, then check the build: `certutil -hashfile contracts\solana\build\elpida_launchpad.so SHA256` must print
   `469fe201f86f9297f9431cd7d912d018d034f909395645536742b348d6100f78`. (Mainnet build, not deployed:
   `cc522b88b97554235b3412d5bca8f40ee6513b735a12414d2c850b688739b0de`.)
2. Upgrade the devnet program (about 6.5 devnet SOL, mostly refunded):
   `node scripts/solana-deploy.mjs --upgrade --keypair "C:\Users\HomePC\Desktop\OneForAll\ELPIDA\elpida-v1\local-data\solana-deployer.json"`
3. Seed the pool at Tesla's current share price (look it up; nothing is assumed), with 1 SOL by default:
   `node scripts/seed-solana-conversion.mjs --stock-usd <TSLA price> --keypair "C:\Users\HomePC\Desktop\OneForAll\ELPIDA\elpida-v1\local-data\solana-deployer.json"`
   Add `--dry-run` first to see the amounts. The script mints the tTSLAon it needs from the faucet.
4. Send Claude the output. Then on a tTSLAon-paired token page, choose SOL in the swap card's currency menu; on the
   launch form, choose "SOL, converted to tTSLAon first" for the first purchase.

## Solana stock pairing: devnet program upgrade, 4 November 2026

**Done, 5 November 2026.** Malik ran the upgrade with `--stock-pairs`. Checked on chain:
- The program data (`EoihUf…PpcV`, upgraded at slot 518968205) hashes to
  `788f760314f4f3b1b55d69651e901d3bf42595d8b73aa17728f72d8a88821a05`, the reviewed test build.
- The tTSLAon stand-in `HE4LBuPDgFQCHT88Z4UMh62xKoJaTAQuzNHjAvCkHjYd`: Token-2022, 9 decimals, ConfidentialTransferMint,
  DefaultAccountState, TransferHook (no program), MetadataPointer, ScaledUiAmount and Pausable. The deploy key holds the
  freeze and pause authority; the test faucet holds the mint authority.
- Its pair config `4SwHxekNysG2gwy97tFz1rMuTSrY3aVqsdNe2bXpna33` exists, with USD pricing on. The pair was added to
  `deployments/solana-devnet.json` in the launch-picker PR.

The steps below are kept for reference:

The program now lets a curve paired with an issuer-controlled stock (Ondo's TSLAon, SPYon, NVDAon on Solana) complete
into Elpida's own locked pool, because no Solana DEX accepts those mints today (`docs/SOLANA_STOCK_PAIRING.md`).
Devnet only; nothing changes for SOL pairs. Launches stay SOL-only on the site until this upgrade is in.

New SHA256 (Solana CLI 2.3.13): test build `788f760314f4f3b1b55d69651e901d3bf42595d8b73aa17728f72d8a88821a05`,
mainnet build `36f672d31b5677b992ab4d12566fc3832752e2bbbedab0b9a66af807fd9bbaaf`.

1. After the PR is merged, in `elpida-fork`: `git pull`, then check the build:
   `certutil -hashfile contracts\solana\build\elpida_launchpad.so SHA256` must print
   `788f760314f4f3b1b55d69651e901d3bf42595d8b73aa17728f72d8a88821a05`.
2. Make sure the deployer `FeUWF…KaH8` holds about **6.5 devnet SOL** (most of it is an upload buffer, refunded).
3. Run `node scripts/solana-deploy.mjs --upgrade --stock-pairs --keypair "C:\Users\HomePC\Desktop\OneForAll\ELPIDA\elpida-v1\local-data\solana-deployer.json"`.
   `--stock-pairs` creates the **tTSLAon** stand-in (Token-2022, 9 decimals, pause, freeze, transfer-hook authority,
   confidential transfers, scaled UI amount, exactly like Ondo's mint; no value) and its pair config.
4. Send Claude the output. If the script rewrites `deployments/solana-devnet.json`, do not commit it; Claude adds the
   stand-in pair to the launch picker and the operator panel in the next PR.

## Mainnet preview on forks: Model 10 and the stock pairs on every chain, 3 November 2026

One command previews Elpida on local copies of real mainnet state: Ethereum, BNB Chain, Robinhood Chain and Base.
Nothing is signed with your keys, nothing is sent and no funds are used.

1. In `elpida-fork`, add archive RPCs to `.env.ondo.local` (free tiers work: Alchemy, QuickNode or dRPC):
   `ELPIDA_EQUITY_FORK_RPC_ETHEREUM=...`, `ELPIDA_EQUITY_FORK_RPC_BNB=...`, `ELPIDA_EQUITY_FORK_RPC_ROBINHOOD=...`.
   Without one, that chain's stock steps are reported as SKIPPED.
2. Run `node --env-file=.env.ondo.local scripts/mainnet-preview.mjs` (or name chains: `... mainnet-preview.mjs ethereum bnb`).
   Per chain: Model 10 with the native coin on the real DEX and Chainlink feed, then each stock as the pair
   (TSLAon, SPYon and NVDAon on Ethereum and BNB; Robinhood's own TSLA, SPY, NVDA and AAPL on Robinhood Chain).
3. Send Claude `backups/mainnet-preview/summary.md` and the reports it lists. Model 11 joins the preview when its
   phase 4 lands.
## Pay a stock-paired first purchase in ETH: seed the conversion pools, 3 November 2026

A creator can now pay the first purchase of a stock- or token-paired launch in the native coin. The launch form
converts it into the pair asset on the network's DEX first (one extra confirmation), then launches with what it
received. It needs a funded native/stock pool on each testnet; none exists yet. Test assets only; no mainnet.

1. In `elpida-fork`: `node scripts/seed-conversion-pools.mjs`. The first run creates `local-data\test-liquidity-evm.key`
   and prints only its public address. It sends nothing.
2. Send that address test coin on each testnet: about 0.15 ETH on Ethereum Sepolia, Base Sepolia and Robinhood,
   and 0.15 tBNB on BNB Testnet (0.02 per pool for five stocks, plus gas).
3. Preview with `node scripts/seed-conversion-pools.mjs --dry-run`, then run it without `--dry-run`. It mints each test
   stock from its faucet and adds full-range liquidity to the 1% pool, priced at the stock's test feed against the
   launchpad's native/USD feed. Pools that already hold liquidity are skipped, so rerunning is safe.
   - One network only: `node scripts/seed-conversion-pools.mjs bnb-testnet`. Deeper pools: `--native 0.05`.
   - To use a wallet that already has test coin instead: `--key local-data/flywheel-keeper-evm.key`.
4. Send Claude the output. The launch form then offers **Pay first purchase with: ETH, converted to tNVDAon first**.

## Tokenized stocks: TSLAon and SPYon first, 2 November 2026

1. **Fork rehearsal:**
   - In `elpida-fork` (with the archive RPC in `.env.ondo.local`), run
     `node --env-file=.env.ondo.local scripts/equity-lifecycle-fork.mjs ethereum TSLAon ondo`. Run it again with
     `SPYon`.
   - It runs only on a local fork: nothing is sent to Ethereum, and no wallet or key is used.
   - Send Claude the two reports from `backups/equity-fork/`. They include the candidate Chainlink feeds at that block.
   - Optional: repeat with `$env:ELPIDA_EQUITY_RESTRICTIONS='1'` for the issuer pause and blocklist checks.
2. **Questions:** send the questions in `ONDO_PROVIDER_QUESTIONS.md` to Ondo and Chainlink. The priority is which
   TSLAon/SPYon feed variant to use and where the corporate-action status is published.
3. **Legal:** start the review of eligibility (who may hold and trade the stocks, and whether our contracts may hold them).
4. **Test pairs:** on the reviewed launchpads (Ethereum Sepolia and BNB Testnet), press **Add test pairs**.
   - It now deploys five Ondo-style stand-ins: tNVDAon, tTSLAon, tSPYon, tQQQon and tAAPLon.
   - Each one needs four confirmations (feed, stock, adapter, approval), all test gas.
   - It resumes where it stopped if you close the page.
5. **Icons:** stock icons are Ondo's own token icons, fetched by the server. Their use is covered by Ondo's terms for
   integrators, so check those before mainnet.

## Revenue flywheel wallet (testnets), 1 November 2026

The flywheel keeper buys the top ten tokens by market cap on each testnet and sends them to the dead address, from a
wallet you top up with 10% of the protocol fees the treasury received (`REVENUE_FLYWHEEL.md`).

1. In `elpida-fork`: `node scripts/flywheel-keeper-key.mjs`. It writes `local-data\flywheel-keeper-evm.key` and prints
   only the wallet's public address. Never paste the key anywhere but Railway.
2. In Railway, add the variable `ELPIDA_FLYWHEEL_EVM_KEY` with the file's contents. Railway redeploys.
3. Send that address test ETH / tBNB on each testnet: about 10% of what the treasury received there, plus 0.005 for
   gas. The first cycle runs within a minute of the redeploy, then every 24 hours.
4. Optional variables: `ELPIDA_FLYWHEEL_EVERY_HOURS` (24), `ELPIDA_FLYWHEEL_MAX_PER_CYCLE_ETH` (0.05),
   `ELPIDA_FLYWHEEL_GAS_RESERVE_ETH` (0.005).
## Security review fixes: redeploy the EVM launchpads and upgrade devnet, 1 November 2026

The independent review's fixes (E-1, E-2, E-3, S-1, S-2; details in `AUDIT_SCOPE.md` section 5) are in the source.
The app-side fix (E-2) works as soon as this is merged. The contract fixes only apply to launches on new launchpads,
so tokens already launched keep their current contracts and stay listed and tradable. Testnets only; nothing on
mainnet.

**EVM: done on all four testnets, 2 November 2026.** Malik deployed them, and each factory and adapter was checked on-chain:
it reports `REVIEW_FIXES_VERSION` 1, the treasury `0xf5B0…639D`, a $50 start and automatic graduation. Each one is now
pinned in `packages/core/networks.mjs`, and the previous factories stay indexed as legacy.

| Network | Factory | Pricing turned on (block) |
|---|---|---|
| Base Sepolia | `0x381c26893322cbadFbf83D0f2de69f52aA9Ab94c` | 53536219 |
| Ethereum Sepolia | `0x37Ca07Eb2A14E30051DbF78e4adCc7fBc1430477` | 12048655 |
| BNB Testnet | `0x4CabA05067171DbA4B840aDae1e652B8279dE499` | 140398704 |
| Robinhood Testnet | `0xEC353bfBCb22424aF0fA5E93dFA1728bfE702Ea8` | 147096680 |

Still open on the new launchpads:
- **Test pairs:** press **Add test pairs** again where you use them.
- **Ethereum Sepolia native router:**
  - The ordinary-wallet native router is bound to one factory, so the 1 November router (`0xDDCc…fd41`) serves only the now-legacy factory and is no longer pinned.
  - Until a new one is deployed, native-coin trades of USDC- or stock-paired tokens on the new launchpad need a wallet that can batch.
  - To fix it, after **Add test pairs**, open **Network and test funds → Deploy ordinary-wallet native router**. Then send Claude its address and creation hash to pin.

The steps below are kept for reference:

1. On elpida.fun, open **Network and test funds** on that network and connect the **treasury wallet**.
2. Press **Deploy reviewed launchpad**. It deploys a new graduation adapter, then the factory, then turns on USD
   pricing. Test gas only, no deposit.
3. If you use test pairs there, press **Add test pairs** again: the new launchpad gets its own tNVDAon and adapters.
4. Send Claude the factory address and its deployment block for each network, so they can be pinned for every
   visitor.

**Solana devnet program upgrade: done, 2 November 2026.**
- Malik ran the upgrade; the program data was extended by 10,240 bytes.
- The on-chain program data (`EoihUf…PpcV`, last deployed at slot 517891944) hashes to
  `3caabce1b7019f99244fd8cac4b845edd1b5e8001e0791eef6efcc369927e1c9`. That is exactly the reviewed test build.
- The pair configs and USD pricing were already up to date.

The steps below are kept for reference:

New SHA256 (Solana CLI 2.3.13, reproduced byte for byte from a fresh target): test build
`3caabce1b7019f99244fd8cac4b845edd1b5e8001e0791eef6efcc369927e1c9`, mainnet build
`b3e254cbafdd3d88a634c8989a7c57caa1da6e1ccd6d7d03f04b9c94c9afda7f`.

1. From `elpida-fork`, `git pull`, then check the build:
   `certutil -hashfile contracts\solana\build\elpida_launchpad.so SHA256` must print
   `3caabce1b7019f99244fd8cac4b845edd1b5e8001e0791eef6efcc369927e1c9`.
2. Make sure the deployer `FeUWF…KaH8` holds about **6.5 devnet SOL**. The program grows by about 5 KB (about
   0.04 SOL of rent, kept); the rest is an upload buffer refunded after the upgrade.
3. Run `node scripts/solana-deploy.mjs --upgrade --keypair "C:\Users\HomePC\Desktop\OneForAll\ELPIDA\elpida-v1\local-data\solana-deployer.json"`.
4. Send Claude the output. If the script rewrites `deployments/solana-devnet.json`, do not commit it
   (`git checkout -- deployments/solana-devnet.json`).

## Operator panel (`elpida.fun/#/monkey`), 26 October 2026

A read-only operations view: health and incidents, each factory's treasury balance (native and USDC), launches and
volume, indexers, the price relay, graduation and backups. It cannot send transactions.

- **Sign in** with your wallet on an EVM network: open `elpida.fun/#/monkey`, connect, then "Sign in with this
  wallet" and sign the message (free, no transaction). The server lets in the treasury of any configured factory,
  read from the contract, so on testnets your treasury wallet works with no setup.
- **Optional:** to let in other wallets, add the Railway variable `ELPIDA_ADMIN_ADDRESSES` (comma-separated
  addresses). This is needed on mainnet: the treasury there is a Safe, which cannot sign a message, so list the
  owners' own wallets. Addresses are public; this variable holds no secret. Solana wallets can be listed too (as
  written, case matters); they sign in with "Sign in with a Solana wallet" (Phantom, Solflare or Backpack).
- Sessions last eight hours and end on every redeploy.
- The page lives at `#/monkey`, not `#/admin`, so it is not the first thing a scanner finds. That only hides the
  door: the lock is the wallet signature, checked by the server on every request. `#/admin` shows "Page not found".

### Visitors tab (`#/monkey?tab=visitors`), 30 October 2026

Opt-in site analytics: visitors, page views, pages, tokens viewed, sources, countries, devices and networks, plus how
many visitors allowed or declined analytics. Only visitors who press "Allow analytics" on the cookie banner are counted.
Details and what is stored: [SITE_ANALYTICS.md](SITE_ANALYTICS.md). Nothing to set up.

- **Terms of Use:** every visitor reads and accepts the Terms (`apps/web/terms.mjs`, also at `#/terms`) before using
  the app. It is a draft written for Elpida: have a lawyer review it before mainnet. It leaves the operating entity,
  governing law and dispute forum to be filled in once decided.
- **Optional, decide with a lawyer before mainnet:** to name places in section 4 (Restricted Persons), add the Railway
  variable `ELPIDA_RESTRICTED_JURISDICTIONS`, comma separated (for example `United States, Canada, United Kingdom`).
  Empty by default; sanctioned places are always listed. It holds no secret.
- Changing the Terms in a way that matters: raise `TERMS_VERSION` and `TERMS_UPDATED` in `apps/web/terms.mjs` so every
  visitor accepts them again.

### Partner programme: retired, 9 November 2026

Malik retired the partner programme. The "Partner with Elpida" form, its page (`#/partners`), the admin Partners tab
and the partner tags on Explore and token pages are gone, along with the application endpoints. Tokens launched with a
tier keep it on chain (their contracts are immutable) and the buyback keeper still burns their share; the site no longer
labels them. `partner-applications.sqlite` stays in the data volume untouched; delete it there if no longer wanted.

In their place, Explore cards and token pages tag any token the flywheels have bought and burned with the share of its
1B supply burned so far (V2 flywheel vault burns plus the Model 10 flywheel keeper's).

- Launchpads deployed by Malik on 26 October 2026 and pinned for every visitor; the earlier ones stay
  indexed, so their tokens (VEGETA, MIDORIYA and the rest) stay listed and tradable:

  | Network | Factory | Block | Graduation adapter |
  |---|---|---|---|
  | Base Sepolia | `0xb5dAE15BCCe080a49e8b776E59B3d982269aC74C` | 50624512 | `0xe8280f27…5659` |
  | Ethereum Sepolia | `0x5aA283B8B12786314e76ac4E977B1E9275b407f6` | 12000324 | `0x2a0f0804…b79a` |
  | BNB testnet | `0x5795b25C7fA37638eEacd29848522f8Cd48a1156` | 139102664 | `0x33cef203…b9a6` |
  | Robinhood testnet | `0x4CabA05067171DbA4B840aDae1e652B8279dE499` | 143196574 | `0x8a9f579b…c031` |

  Each was checked on chain: `PARTNER_TIERS_VERSION` 1 on the factory and its adapter, automatic graduation on,
  treasury `0xf5B0…639D`. Solana registration arrives with the program upgrade.

## Cloudflare in front of elpida.fun, 20 October 2026

Nameservers moved from Vercel to Cloudflare; DNS, SSL and the `elpida-fallback` Worker are configured as recorded in
`DEPLOY_RESILIENCE.md`. Redeploys now show Elpida's own "updating" page. Still open for Malik: check the Railway
deploy logs for `backup_disabled`; if present, production has no off-site backups and that must be fixed before mainnet.
Search Console sitemap: Google's live test fetches it; the "Couldn't fetch" row is waiting on Google's refresh.

## Solana SOL pairs graduate to Raydium: devnet program upgrade, 28 October 2026

SOL pairs now graduate into a Raydium CPMM pool on the 1% fee tier; USDC and token pairs keep PumpSwap. Raydium's
pool-creation fee and rent (0.192 SOL) come out of the raised SOL. Tokens already on PumpSwap stay there. Tested on the
local validator against Raydium's real devnet program (`fixtures/raydium_cpmm.so`, sha256 `30a9273d…d8d1`, dumped by
Malik on 27 October). Devnet only; nothing on mainnet.

New SHA256 (Solana CLI 2.3.13, reproduced byte for byte from a fresh target): test build
`5134736605be538111c05991af495028debcc77f2ed536b33ef869c768a45a0d`, mainnet build
`363e69c68ca88466ae09acd37a33ca50eccc925840470d0f7dbdeed8eeb8c7f4`.

1. From `elpida-fork`, `git pull`, then check the build:
   `certutil -hashfile contracts\solana\build\elpida_launchpad.so SHA256` must print
   `5134736605be538111c05991af495028debcc77f2ed536b33ef869c768a45a0d`.
2. Make sure the deployer `FeUWF…KaH8` holds about **7.5 devnet SOL** (faucet.solana.com; it may take more than one
   request). The program grows by about 123 KB, so the upgrade extends it (about 0.86 SOL of rent, kept); about 6 SOL
   is an upload buffer refunded after the upgrade.
3. Run `npm.cmd run solana:deploy -- --upgrade --keypair "C:\Users\HomePC\Desktop\OneForAll\ELPIDA\elpida-v1\local-data\solana-deployer.json"`.
4. Send Claude the output. Do not commit `deployments/solana-devnet.json` if the script rewrites it
   (`git checkout -- deployments/solana-devnet.json`).
5. A first devnet graduation on Raydium: the SOL pair is priced from $5,000 starting FDV, so completing a curve takes
   roughly 60–70 devnet SOL of buys at today's price. Spread over a few wallets, or ask Claude to size a cheaper test.

## Solana partner tiers: devnet program upgrade, 26 October 2026

`contracts/solana/build/*.so` were rebuilt with early-partner tiers (Solana CLI 2.3.13, reproduced byte for byte).
New SHA256: test build `331765ca50908c188126cd167ec7b3a1f93c5c0dd046bc22dc0cf041c0471b4e`, mainnet build
`f469dde710b5d1d6c303cf88af3cdbe4735b8e17471948f1b0325ca7ea5bca1e`. Devnet only; nothing on mainnet.

1. From `elpida-fork`, `git pull`, then check the build:
   `certutil -hashfile contracts\solana\build\elpida_launchpad.so SHA256` must print
   `331765ca50908c188126cd167ec7b3a1f93c5c0dd046bc22dc0cf041c0471b4e`.
2. Make sure the deployer `FeUWF…KaH8` holds about **6 devnet SOL** (faucet.solana.com). The program grows by about
   41 KB, so the upgrade extends it (about 0.3 SOL of rent, kept); the rest is a buffer refunded after the upgrade.
3. Run `npm.cmd run solana:deploy -- --upgrade --keypair "C:\Users\HomePC\Desktop\OneForAll\ELPIDA\elpida-v1\local-data\solana-deployer.json"`.
   It stops before uploading anything if the key is not the upgrade authority.
4. Send Claude the output. The site detects the new program by itself (`partner_tiers_version`): launches then pass the
   creator's partner record, and the Partners tab shows Solana as available.
5. Registering a Solana partner needs the SOL pair's treasury, which on devnet is that same deploy key. Either connect
   it in Phantom (import the key) and press "Register with treasury" in the Partners tab, or run the command the tab
   shows, for example:
   `npm.cmd run solana:partner -- --creator <wallet> --bps 2000 --days 60 --keypair "<path to solana-deployer.json>"`
   (`--status` reads a wallet's tier; `--bps 0 --expires 0` ends one).

Not in this upgrade: spending the quote side of a partner pool's LP-fee share on a PumpSwap buyback. Harvests already
burn the token side and keep the quote side with the pool's LP authority, recorded as `pending_buyback`; the capped
buyback instruction comes next and is checked on devnet, because the local validator lacks pump's fee program.

## Solana binaries rebuilt, 19 October 2026

`contracts/solana/build/*.so` were rebuilt from current source (optional creator buy) with Solana CLI 2.3.13. New SHA256: test build `89d96d53856ba206a8a3a96b0b971d503d6fcfb0dd028587cf654fbc5f6d0b88`, mainnet build `1a1db96d0654a10ffc321e01cd055bd4c807d5ff1ad243bdabe04e02a25f865a`. The hash quoted in item 3 below (`4e96…9623`) belongs to the earlier build. The devnet program has not been upgraded from these yet; that is the next Solana step. See `MAINNET_CHECKLIST_2026-10-19.md`.

## Resuming work — updated 23 October 2026

Read `CODEBASE_CATCHUP_2026-10-23.md` and the latest entries in
`MAINNET_CHECKLIST_2026-10-19.md`. SONGOKU graduation, DEX trades and claims are
recorded complete on 21 October; Ethereum Sepolia is now enabled and pinned.
Next public lifecycle gap is the Base Sepolia USDC pair (A4). Solana binaries
have been rebuilt but still require the devnet upgrade and verification. Tax
launches remain gated. `AGENTS.md` requires fetching and reviewing new work
before continuing a resumed chat.

## Previous test-funds plan (18 October; SONGOKU steps now complete)

SONGOKU's zero-buy launch, buys, sell and shared-wallet fee claim were verified
in this chat. The later A2/A3/A5 evidence closes graduation and post-migration
trading/claims; do not repeat the earlier outstanding-work assumption. See
`BASE_SEPOLIA_TAX_REHEARSAL.md` for the snapshot, acceptance checks and separate
V2 deployment order; `config/base-sepolia-tax-plan.json` is an inert plan, not
an active registry entry. No official Base Sepolia V2 factory was found in the
Uniswap registry; the planned test deployment must be labelled accordingly.

## Atomic Base Sepolia deployment — verified 18 October 2026

Factory `0x98a0E75dbBe9EdA5D228319C72D496b814bA7145`, creation block
48289973, transaction `0x553fbbddcab2b001b27a7e5bc2ba6cff5240a7af9d7e12721f474de3ac1c48bb`.
Creation input exactly matches the compiled `ElpidaAtomicDexFactory` and its
constructor arguments. Model 10, optional-buy version 1, fee-accounting version
1 and automatic graduation are confirmed on chain. Treasury remains the
connected Zerion `0xf5B0…639D`; starting FDV $50, grace 86400 seconds, expected
Chainlink feed and Circle USDC. Native and USDC adapters use the registered
Uniswap V3 manager and 1% pool tier. User transaction
`0x6714859d6eded425199bf51d1fb5580487bbee6c9ce870066e9055f98110bebe`
successfully enabled USDC at block 48289999.

The registry selects this factory for new launches and keeps all earlier
factories indexed. Next: a fresh zero-creator-buy test token, curve trades,
final-buy atomic graduation and claims. This standard factory does not enable
configurable taxes; a verified V2 tax deployment remains a separate gate.

## Launch changes in source — 18 October 2026

See `IMPLEMENTATION_SCOPE_2026-10-18.md` and `DEX_DESTINATIONS_AND_FEES.md`.
Optional creator buys and atomic final-buy migration require a new standard EVM
factory; old deployed contracts retain their behavior. The wallet tools expose
the automatic-graduation factory upgrade when the old capability probe fails.
Only testnet funds are authorized. Keep old factories indexed.

The tax factory, V2 adapter/router and creator allocation flow are implemented
and rehearsed with local native/USDC pairs. A public tax deployment must be
verified and added as `network.taxDeployment` before its inputs are enabled.
Do not label a local V2 factory as an official Uniswap deployment. Solana
optional buys require a fresh program build and devnet upgrade; its binary has
not been rebuilt on this Windows host.

Updated 16 October 2026, after the model 10 Base Sepolia deployment. Items are in the order they unblock work.

## 1. Phase 1 merged; model 10 deployed on Base Sepolia (done, 16 October 2026)

- Factory `0xD64119914DDA7b206d01Fb2B334A630Ca94fD6d2`, block 48209837, treasury Zerion `0xf5B0…639D`. Pinned in `packages/core/networks.mjs`; the old model 9 factory is listed under `legacy` and stays indexed.
- Test funds came from the Circle helper wallet (`0xab0c…bd79`, wallet ID in the funding panel). It still holds some test ETH and 40 test USDC. Phantom's EVM address also holds 0.02 Base Sepolia ETH, but Phantom cannot use Base Sepolia.

## 2. Merge the pinning pull request

Merging redeploys Railway. The public indexer then indexes the new factory from block 48209837 (a few minutes) and keeps the model 9 database for JOSH, JUICEWRLD and ELTEST. Afterwards, launch one test token on Base Sepolia to exercise model 10 end to end. A full lifecycle at the $50 size needs about $120 of test funds (about 0.05 test ETH for a native curve, or 120 test USDC for a USDC curve), plus gas.

## 3. Upgrade the Solana devnet program (Phase 2) — done, 17 October 2026

Done from `elpida-v1` on the PC. The re-run printed `Program already deployed and up to date` (on-chain bytes equal build `4e96…9623`), and the run created the devnet USDC pair config `CGuXRR8e…EHBQ`. First launch on the upgraded program: P2HOPE `56frUGGQ…4zYd` (transaction `5Qg4cPba…98VQ`). Its Metaplex metadata has `is_mutable = false`, the curve PDA as update authority, an `ipfs://` URI pinned on Pinata, no mint or freeze authority, and a 1B supply. The steps are kept below for the mainnet upgrade.

Phase 2 adds the 24 h reopen escape hatch, immutable Metaplex metadata at launch and vanity mint addresses. The site keeps working before the upgrade: browsers detect the older program and launch with the earlier layout (token details stay in the browser, as today).

1. Merge the Phase 2 pull request, then on the PC run `git pull` in `elpida-v1`.
2. Check the new build: `certutil -hashfile contracts\solana\build\elpida_launchpad.so SHA256` must print `4e96db5726f91b9c5e0d7b8b9dafd779c6848307ea3350edbc10eda049199623`.
3. Make sure the devnet deployer `FeUWF…KaH8` (`local-data/solana-deployer.json`) holds about **5 devnet SOL**: about 4.8 SOL pays the temporary upload buffer and comes back after the upgrade; about 0.12 SOL stays, for the program growing by about 16 KB. Top up at faucet.solana.com if needed.
4. Double-click `solana-upgrade.cmd` in the ELPIDA folder (or `npm.cmd run solana:deploy -- --upgrade`). The upload resumes if interrupted.
5. Tell Claude when it finishes. The next Solana launch from the site then writes immutable metadata (visible in Phantom and Solscan), and the token page offers *Reopen curve trading* for a curve stuck 24 h after completion.

## 3b. Upgrade the Solana devnet program to the 19 Oct build (checklist B1) — done, 23 October 2026

Done from `elpida-fork` with the original deployer passed directly:
`npm.cmd run solana:deploy -- --upgrade --keypair "C:\Users\HomePC\Desktop\OneForAll\ELPIDA\elpida-v1\local-data\solana-deployer.json"`.
The program printed `Program upgraded.` Then run `git checkout -- deployments/solana-devnet.json` so the record keeps the
published TEST-MEME mint (that run created a duplicate test mint; scripts now reuse the published ones). The steps below
are kept for the next upgrade.


The 23 Oct attempt from `elpida-fork` stopped because the program's keys live in `elpida-v1`. Two private files matter;
never paste, commit or share either:

- `local-data/solana-deployer.json` is the deployer `FeUWF…KaH8`, the program's **upgrade authority**. Only it can upgrade.
- `contracts/solana/keys/elpida_launchpad-keypair.json` is the program keypair. It is only needed for a brand-new
  deployment; upgrades now use the program address from the source.

1. **Pull first** (`git pull` in `elpida-fork`). The 23 Oct second attempt still ran the old script (its error points
   at line 64), so the fix in #74 was not on the PC yet.
2. **Find the original deployer.** It is not at `..\elpida-v1`. Search the Desktop for every copy:
   `Get-ChildItem $HOME\Desktop -Recurse -Filter solana-deployer.json -ErrorAction SilentlyContinue | Select-Object FullName`
   Then print only the public address of each one (this never shows the secret):
   `node -e "const w=require('@solana/web3.js');console.log(w.Keypair.fromSecretKey(Uint8Array.from(require(process.argv[1]))).publicKey.toBase58())" "<full path>"`
   The one that prints `FeUWF…KaH8` is the upgrade authority. Ignore `elpida-fork\local-data\solana-deployer.json`:
   it is the empty keypair the first attempt created.
3. Copy it over the empty one: `Copy-Item "<full path>" .\local-data\solana-deployer.json -Force`. If none prints
   `FeUWF…KaH8`, stop and tell Claude: the program cannot be upgraded without it (a fresh program would be deployed
   instead, about 5.8 devnet SOL).
4. Check the build: `certutil -hashfile contracts\solana\build\elpida_launchpad.so SHA256` must print
   `89d96d53856ba206a8a3a96b0b971d503d6fcfb0dd028587cf654fbc5f6d0b88`.
5. Make sure `FeUWF…KaH8` holds about **5 devnet SOL** (faucet.solana.com); most of it is a temporary buffer refunded
   after the upgrade.
6. Run `npm.cmd run solana:deploy -- --upgrade`. It prints the deployer and program first. If the deployer is not the
   upgrade authority, it stops before uploading anything and says which address is.
7. Send Claude the output.

## 3c. Squads multisig rehearsal on devnet (checklist C3) — done, 24 October 2026

Run by Malik and read back from devnet: every step passed (transactions in the checklist, C3). Kept below for a rerun.

Proves, before mainnet, that a 2-of-2 Squads vault controls program upgrades. It uses a **throwaway copy** of the
program; the live devnet program (`ANkA5…`) is never touched. Devnet SOL only, and all of it except fees comes back.

1. Top up the devnet deployer `FeUWF…KaH8` to about **7.5 devnet SOL** at faucet.solana.com (it had 6.59 on 24 Oct).
2. From `elpida-fork`, after `git pull`:
   `node scripts/squads-devnet-trial.mjs --keypair "C:\Users\HomePC\Desktop\OneForAll\ELPIDA\elpida-v1\local-data\solana-deployer.json"`
3. It installs Squads' SDK once into a temporary folder, then:
   - deploys the throwaway program;
   - creates a 2-of-2 multisig (the deployer plus a second key it saves in `local-data/squads-trial`);
   - hands the upgrade authority to the vault and checks the deployer alone is refused;
   - proposes an upgrade, checks one approval is not enough, approves with both and executes;
   - hands authority back through Squads, then closes the throwaway program to return its rent.

   An interrupted run resumes where it stopped.
4. Send Claude `local-data/squads-trial/state.json` (addresses and signatures only). Never send the other files in that
   folder: they are keys.

## 3d. Robinhood Chain testnet: test DEX, relayed price, then a launch — open

Robinhood's testnet has no Uniswap v3 and no Chainlink feed, so the site deploys labelled test copies
(`MULTICHAIN_TESTNETS.md`, "Robinhood Chain testnet"). Test ETH only.

1. **Relay key (testnet only).** In PowerShell:
   `node -e "console.log('0x'+require('crypto').randomBytes(32).toString('hex'))"`
   Add it on Railway as the variable `ELPIDA_TESTNET_RELAY_KEY`. Never paste it anywhere else, and never use it for
   anything but this relay. Railway redeploys; the relay's address then shows on
   `https://elpida.fun/api/public/status` under `relay.address` (an address, safe to share).
2. **Test ETH.** At `faucet.testnet.chain.robinhood.com`, send 0.01 test ETH to your wallet (`0xf5B0…639D`). For the
   relay wallet, use the faucet again the next day, or send it 0.002 test ETH from your wallet (enough for years of
   price posts at 0.01 gwei).
3. **Deploy the test DEX and price feed.** On elpida.fun: Network and funds → Robinhood Chain Testnet → connect your
   wallet → **Set up test DEX and price feed** (6 confirmations). An interrupted setup resumes. Send Claude the
   addresses it shows. **Done 24 Oct**; registered (addresses in `MULTICHAIN_TESTNETS.md`). Fund the relay
   `0x3d060E857f39665D672472A8F82e18FdfAF994FC` with about 0.002 test ETH so it can post prices.
4. Claude registers them (a PR). After it deploys: **Set up launchpad**, then launch a test token as on the other
   testnets. Completing a curve takes about $130 of test ETH in total (about 4 to 5 days of faucet); launching and
   trading need far less.

## 3e. ELPIDA V2 on a test network (keeper, deploy, pin) — open

1. In Railway, set `ELPIDA_V2_KEEPER_KEY` to a **new** test-network key used for nothing else. Do not reuse the treasury
   or relay key, and never paste it into chat. Optionally set `ELPIDA_EXPLORER_API_KEY` (an Etherscan API key) so
   linked wallets are found by their funder. Redeploy.
2. Send test gas to the keeper address. The operator panel shows it in the V2 card once step 1 is done.
3. Operator panel → Launchpads → the network → **Deploy V2 test launchpad**. Keep the minimum fee at 1.00% unless you
   decide otherwise.
4. Send the JSON the card shows (factory, hook, router, airdrop, holder, flywheel, keeper, block, minFeeBps). It is
   pinned in `networks.mjs` as `v2.shared`. V2 then lists, trades and shows Rewards for everyone, and the keeper starts.
5. Still to decide: the holder payout threshold ($0.25 on test networks for now), the mainnet minimum fee, and
   confirming the assumed holder blend and linking rule (docs/V2_0_KEEPERS.md).

## 4. Turn on `hope` mint addresses (optional)

Add a Railway variable `ELPIDA_VANITY_KEY` with 32 random bytes as 64 hex characters (in PowerShell: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`). Keep a copy only if you want existing pre-ground keys to survive a key change; losing it just means they are ground again. After the redeploy the server grinds about one `hope` address every 9 minutes per CPU core in the background (three are kept ready; `ELPIDA_VANITY_TARGET` and `ELPIDA_VANITY_WORKERS` change that). Until one is ready, launches use a random address and say so.

## Not needed for Phase 1

No API keys, Railway variables or Solana actions are needed for Phase 1. Solana items arrive with Phase 2.

## Testnet trim, 19 November 2026

Railway bills the testnet for about 3.3 GB of memory, but the server itself uses about 0.7 GB. The rest (about 2.1 GB)
is Linux file cache from the volume, which is 3.2 GB and mostly databases of retired Model 10 factories that hold 0–3
old test tokens each. Railway's file system does not let the service hand that cache back, so the fix is to stop
keeping those databases.

1. Set `ELPIDA_INDEX_LEGACY=false` on the **testnet** service only. The server then skips every `legacy` factory in
   `packages/core/networks.mjs`; the current curve, Model 11 and V2 launchpads stay. The old test tokens leave the
   testnet listings. Remove the setting to bring them back (they re-index from the chain).
2. After it redeploys, delete the skipped databases on the testnet volume (permanent; they can be rebuilt from the
   chain by removing the setting). Ask Claude for the exact file list.
3. Indexer logs now print a line per factory only when its token count changes, after an error, or every ten minutes.

## Stock pairs: region block (19 November 2026)

Ondo asked us to geofence prohibited regions such as the US. Visitors from the US and its territories, Canada,
Cuba, Iran, North Korea, Syria, Russia, Belarus and Tor exits (Cloudflare `CF-IPCountry`) cannot open a stock pair
or buy into a stock-paired token. Selling stays open. Optional Railway variable to replace the list:
`ELPIDA_STOCK_BLOCKED_COUNTRIES=US,PR,GU,VI,AS,MP,UM,CA,CU,IR,KP,SY,RU,BY,T1`. Check it against Ondo's eligibility page.

## Ondo API key (19 November 2026)

`ONDO_API_KEY` is set on the mainnet service (read-only key from Ondo; never commit or paste it). With it the server
reads https://api.gm.ondo.finance/v1/status/assets every 15 minutes, and token pages paired with an Ondo stock show any
upcoming or active pause and whether the sValue changes. Ondo: these pauses stop minting and redemption through Ondo
only; onchain transfers continue. Leave it off the testnet service.

## Mainnet: holder strategies, X/website allocations and distributions on (20 November 2026)

Malik reversed Option B. The launch page offers every creator reward strategy on mainnet (they need the V2 keeper,
`ELPIDA_V2_KEEPER_KEY`, which the mainnet service already has). To pay the trader airdrop, holder rewards and flywheel
as well, set on the **mainnet** service: `ELPIDA_V2_DISTRIBUTIONS=on`. Keep the keeper funded (about 0.005 ETH on Base)
and its daily gas budget small (`ELPIDA_V2_KEEPER_DAILY_GAS`, default 0.25). The production guard logs a warning, not an
error. "Buy a reward token" swaps through Uniswap v3 on Base (pinned in packages/core/mainnets.mjs).

## Swap page (20 November 2026)

Sidebar → Swap: native coin, USDC and the network's verified stocks (Coinbase on Base; Ondo elsewhere, once
`config/stocks/<network>.json` exists), both ways. Routes and calldata come from the KyberSwap aggregator via the
server (`/api/public/swap/quote`, `swap/build`; client id `elpida`, no key). The visitor's wallet approves the exact input
and sends to Kyber's MetaAggregationRouterV2 `0x6131B5fae19EA4f9D964eAc0408E4408b66337b5` only. Stocks follow the
region block. Base, BNB Chain and Ethereum; Robinhood Chain once its Kyber slug is confirmed. If Kyber rate-limits us,
ask KyberSwap for an API key.

Swap fee: KyberSwap charges integrators nothing. Elpida adds 0.5% (`ELPIDA_SWAP_FEE_BPS`, default 50, max 100, `0` turns it
off) through Kyber's `extraFee`, paid to that network's treasury Safe (`plan.treasury`). It is taken from the native/USDC
side of a swap where there is one, so the treasury collects ETH/BNB/USDC. The page shows "Elpida fee 0.5%"; the build is
refused if a route comes back without the fee. On the first stock → ETH swap, check the received amount matches the
quote (the fee is taken from the output there).

## Every Ondo stock and ETF in Swap on Ethereum (24 November 2026)

Malik, 24 Nov: Ethereum Swap gets every Ondo token too. `config/stocks/candidates/ethereum-ondo-all.json` holds Ondo's
474 stocks and ETFs from the GM token CSV (docs.ondo.finance/addresses, read 24 Nov; the USDon dollar and the portfolio
baskets left out). Swap-only: launch pairs still need a price feed.

```
$env:STOCK_LIST_RPC_URL = "https://ethereum-rpc.publicnode.com"
node scripts/swap-list.mjs ethereum config/stocks/candidates/ethereum-ondo-all.json --source "Ondo GM token CSV (docs.ondo.finance/addresses), 24 November 2026"
```
Push `config/swap/ethereum-mainnet.json` on a branch. Each entry is checked on chain (symbol, decimals); a mismatch is
printed and left out.

## Every Ondo stock and ETF in Swap on BNB Chain (20 November 2026)

Swap needs no price feed (Kyber prices each swap from DEX pools), so Swap can offer all of Ondo's BNB Chain tokens, not
only the 13 that launches can price. `config/stocks/candidates/bnb-ondo-all.json` holds Ondo's 344 stocks and 130 ETFs
from Ondo's GM token CSV (docs.ondo.finance/addresses, downloaded 20 Nov); the 13 launch candidates match it.

1. Check them on chain and write the list (reads only; about a minute):
   ```
   $env:STOCK_LIST_RPC_URL="<BNB RPC>"
   node scripts/swap-list.mjs bnb config/stocks/candidates/bnb-ondo-all.json --source "Ondo GM token CSV (docs.ondo.finance/addresses), 20 November 2026"
   ```
2. Commit `config/swap/bnb-mainnet.json` on a branch and push. Once merged, Swap on BNB lists them all. A swap goes
   through only where a DEX pool exists for that token; otherwise the page says there is no route.

These tokens are swap-only. Launch pairs still need an on-chain price (the 13 adapters, later Pyth).
## Ondo stocks priced by Pyth on BNB Chain (20 November 2026)

Malik, 20 Nov: as many Ondo stocks as possible for launches, not only the 13 Chainlink prices on BNB Chain. Pyth
publishes US equity prices; `ElpidaPythOndoStockFeed` answers Pyth's share price × Ondo's sValue like a Chainlink feed
(8 decimals, Pyth's publish time as the round), refuses while Ondo pauses the token or when Pyth's confidence interval
is wider than 2% of the price, and cannot be changed after deployment. The V2 factory takes it unchanged. Pyth only
stores a price when someone pushes a signed update, so the launch page pushes the latest one (via
`/api/public/pyth-update`, a tiny Pyth fee) just before a launch on such a stock. Pyth Core on BNB Chain:
`0x4D7E825f80bDf85e913E0DD2A2D54927e9dE1594` (docs.pyth.network contract addresses). This contract is new and not
externally audited; tested on a local chain with the real V2 factory.

Pyth API key (21 Nov): since Pyth's Core upgrade on 26 August 2026, Hermes answers 401 without a key. Get one at Pyth
Terminal (free trial, then a paid plan), then set `PYTH_API_KEY` in Railway (mainnet service: the launch page's price
push) and in the terminal for `check` and `push` (`$env:PYTH_API_KEY="…"`). Never commit it.

After the Chainlink adapters (the 13) are deployed:
1. `node scripts/ondo-pyth-feeds.mjs map --network bnb` (Hermes only, no key, no RPC). Writes
   `config/stocks/candidates/bnb-ondo-pyth.json` and lists the Ondo tokens Pyth has no feed for.
2. `node scripts/ondo-pyth-feeds.mjs check --network bnb` (reads; needs `ELPIDA_MAINNET_RPC_URL`). Send me the output.
3. `node scripts/ondo-pyth-feeds.mjs deploy --network bnb` (one adapter per passing stock, a cent or two each; hidden
   key prompt, typed DEPLOY). Writes `deployments/bnb-ondo-pyth-feeds.json` and
   `config/stocks/candidates/bnb-ondo-feeds-all.json` (the 13 Chainlink adapters plus these).
4. `node scripts/ondo-pyth-feeds.mjs push --network bnb` (stores the latest Pyth prices on chain; typed PUSH).
5. `node scripts/stock-list.mjs bnb config/stocks/candidates/bnb-ondo-feeds-all.json` (with `STOCK_LIST_RPC_URL`),
   push everything on a branch.
6. Operator panel → Launchpads → V2 card → Approve N more stocks → Safe batches. Each approval reads the stored price,
   so execute them within 4 days of step 4 (or push again first).

## Altare deploys itself on restart (22 December 2026)

One-time setup, from any device: see "Altare updates itself on restart" in `docs/DEPLOY_RESILIENCE.md` (upload one file,
change two parts of the startup command, restart; done on 22 Dec). A deploy is: merge, press Restart. Merge only PRs
whose checks passed: the server no longer waits for `main`'s checks, it only skips a commit whose checks failed. Roll
back by putting a commit sha, or `hold`, in `elpida-pin.txt`.

## Buying with cash on the site (29 December 2026)

1. The site now uses the bot's `RELAY_API_KEY` for its quotes too. Nothing to add if the bot's cash already works.
2. After the deploy, buy about $5 of a Base token with **Cash (USDC)** from a real wallet. Only a real payment proves the
   last step; the rest was checked against Relay's live quotes. See `docs/SOLANA_USDC_CASH.md`.

## Relay's new quote endpoint (30 December 2026)

1. Make sure `RELAY_API_KEY` is set on the live server. From 23 February 2027 all cash stops without it.
2. After the deploy, make one small cash trade in the bot and one on the site: this code was tested without a key, so no
   live answer from the new endpoint has been seen yet.
3. If cash fails right after the deploy, set `RELAY_QUOTE_VERSION=v2` and restart. Tell Claude: it works only until
   23 February 2027.
