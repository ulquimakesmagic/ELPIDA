# Redeploys without a broken page

## What happens today
During a Railway redeploy there is a short window where nothing answers, and Railway shows its own
"Application failed to respond" page. The window is longest when the service has a **volume**: Railway stops the
old container before the new one can mount the same volume, so a volume-backed service always has a short gap.

## What is in the app (this repo)
- `/health` reports a `build` id (`RAILWAY_GIT_COMMIT_SHA`, first 12 characters; `dev` locally).
- `apps/web/resilience.mjs`: an open tab probes `/health` every 20 s while visible. Two failed probes show a small
  "Elpida is updating. Reconnecting…" strip, retried at 3, 6, 12 then 15 s. When the server returns:
  - same build: the strip disappears and the page carries on;
  - new build on Explore or Docs with nothing focused: the tab reloads itself;
  - new build anywhere else (launch, token trading, rewards): a **Refresh** button, never a forced reload,
    so a wallet flow or a half-filled form is not lost.
- Graceful shutdown on SIGTERM already existed.

This covers people who already have Elpida open. Someone who opens the site *during* the gap still reaches Railway's
page, because the app is not running to answer them. Hiding that page needs something in front of Railway.

## Hiding Railway's error page (live since 20 October 2026)
`ops/cloudflare/fallback-worker.js` is a Cloudflare Worker that passes every request through and only replaces a
Railway failure (502, 503, 504, 52x, or no answer) with Elpida's own page: it reloads itself every 10 s and returns
`503` + `Retry-After: 10`, the correct signal for search engines that the outage is temporary. API calls get a JSON 503.
Responses that came from Elpida itself (they carry `X-Request-Id`) are never replaced.

### What is configured (Cloudflare free plan)
- Registrar stays Vercel; only the nameservers moved to Cloudflare (`ada.ns.cloudflare.com`, `cullen.ns.cloudflare.com`).
  Undo: Vercel → Domains → elpida.fun → Nameservers → **Restore Original Nameservers**. DNSSEC is off.
- DNS records (nothing else; the scan's Vercel leftovers, CAA records and the fixed-IP apex record were removed):

  | Type | Name | Content | Proxy |
  |---|---|---|---|
  | CNAME | `elpida.fun` | the service's `*.up.railway.app` host (flattened at the apex) | Proxied |
  | TXT | `elpida.fun` | `google-site-verification=…` (Search Console) | DNS only |
  | TXT | `_railway-verify` | `railway-verify=…` (Railway custom domain) | DNS only |

  If the Railway service or its domain is recreated, update the CNAME target to the new `*.up.railway.app` host.
- SSL/TLS: Cloudflare **Automatic SSL/TLS** (it scans the origin and picks the mode). Never use Flexible: it loops with Railway.
- Worker `elpida-fallback`, code identical to `ops/cloudflare/fallback-worker.js` (pasted, not retyped).
  Attached as a **Route** `elpida.fun/*` (not a Custom Domain, which would replace Railway as the origin).
  Failure mode **Fail open**: past the free 100k requests/day, traffic bypasses the Worker straight to Railway.
- Checked after setup: `/`, `/learn`, `/learn/faq`, `/sitemap.xml`, `/robots.txt`, `/health`, `/api/config` return 200
  through Cloudflare with Elpida's `X-Request-Id`; HEAD on the sitemap returns 200.

### Changing the Worker
Oracle remains the primary origin. The optional Altare standby is controlled by the text
bindings `ELPIDA_STANDBY_ENABLED=1` and `ELPIDA_STANDBY_ORIGIN` (the verified HTTPS
production standby origin). Leave the bindings unset until mainnet data restoration,
index freshness across all deployments, and public read parity have been verified.
Never set the origin to the current testnet simulation.

With the bindings enabled, eligible public reads check Oracle's `/ready` before routing.
If Oracle is unavailable, the Worker checks that the standby reports mainnet mode,
readiness, and a disabled keeper before serving the read. Every subsequent eligible
request checks Oracle again, so recovery returns traffic to Oracle automatically.
Keep the standby's independent data directory, signer-free configuration and backups
isolated until there is a verified single-writer replication and promotion mechanism.
After production launch and swap drills pass, a separate text binding
`ELPIDA_STANDBY_WALLET_ACTIONS=1` enables launch metadata admission and staging,
wallet-signed swap preparation and submission, Solana RPC, index nudges, and
wallet holdings/activity reads on the standby. The server must accept the canonical
`https://elpida.fun` signing origin through its verified standby proxy configuration.
Public IPFS pinning, production RPCs, Jupiter and stock-pair settings must match the
live site. A request that was already submitted to Oracle is never replayed on Altare.
If the origin changes in the middle of a workflow, refresh and obtain fresh
CSRF credentials, upload admission, or a quote before signing again.

Authentication changes, profile writes, chat, administrative operations and
keeper payments remain on Oracle pending replication and fencing for off-chain
state and keepers. Automatic recovery must preserve every accepted write on either
host before enabling these operations. The existing encrypted backup restore is
the starting point for recovering the production state; a daily backup by itself
does not replicate subsequent writes for instantaneous failback.

Verify against a separate test route with production-like synthetic data before enabling
the live bindings. Simulate primary failure, standby failure, and primary recovery,
then check the origin marker `X-Elpida-Origin: standby` and the absence of that marker
after recovery. Remove `ELPIDA_STANDBY_ENABLED` to disable standby routing.
The Worker must remain within Cloudflare's free daily request limit.

Edit `ops/cloudflare/fallback-worker.js`, run `npm test` (the Worker has tests in `tests/resilience.test.mjs`), merge,
then in Cloudflare: Workers & Pages → `elpida-fallback` → Edit code → replace all → Deploy. Keep the two copies identical.

### Setting it up again from scratch
1. Cloudflare → Add a domain → `elpida.fun` → Free. Make the records match the table above exactly.
2. At the registrar, replace the nameservers with the two Cloudflare assigns; make sure DNSSEC is off first.
3. After the "active" email, check the site loads through Cloudflare.
4. Workers & Pages → Create → Start with Hello World → name it → Deploy → Edit code → paste the file → Deploy.
5. Worker → Domains → **Add Route** → zone `elpida.fun`, route `elpida.fun/*`, Fail open.
6. Check: during the next redeploy, elpida.fun shows "Elpida is updating" instead of Railway's page.

## Shortening the gap on Railway
- Keep `healthcheckPath: /health` (already in `railway.json`): Railway only routes to a new deployment once it is healthy.
- Without a volume, Railway overlaps old and new deployments, so there is no gap at all. With a volume there will
  always be a short gap; the strip and the Worker are what make it invisible.

### Standby browser origin

On the isolated mainnet standby set ELPIDA_PUBLIC_URL=https://elpida.fun and
ELPIDA_STANDBY_TRANSPORT_HOST to the exact Altare public hostname without a scheme.
Keep ELPIDA_STAGING_PROXY_HOST set to the assigned node hostname and port.
Only the canonical browser origin is accepted through that proxy. Check /ready
and a read-only quote with the canonical Origin header before enabling traffic.

### Opt-in mainnet indexing pool

Set ELPIDA_INDEX_POOL=1 on the standby to enable per-request read rotation.
ELPIDA_INDEX_ARCHIVE_<chainId> accepts comma-separated HTTPS endpoints. Archive
and server Alchemy paths use existing ALCHEMY_API_KEYS expansion. Historical
logs prefer separate ELPIDA_INDEX_RPC_<chainId> endpoints. BNB first tries
Thirdweb and Pocket with 1000 and 500 block windows respectively. Each endpoint
must report the expected chain. A failed subrange fails the whole read unless
a fallback supplies the full range. The BNB standby scans run outside the live
chain queue. No keeper or transaction submission uses this transport.

Check /api/public/status for read-pool, falling primary AND legacy lag, recent
indexedThrough and lastSuccess, and clear errors before enabling any chain.
Disable by removing ELPIDA_INDEX_POOL and restarting. Preserve all databases.

For short gaps up to 200 blocks, Alchemy log fallback uses at most twenty
10-block requests per endpoint. Configure ELPIDA_STAGING_LOG_RANGE_4663=200
to bound Robinhood catch-up. The last BNB log fallback uses 100-block Tatum
windows. lastRpcFailure is historical and reports only method and timestamp.

## Automatic failover between Oracle and Altare (21 December 2026)

Malik: "constantly check if the Oracle instance is down to automatically switch to Altare, and when Altare's down switch
to Oracle, without having both instances at the same time."

- **The lock.** One row in Cloudflare D1 (`LEASE_DB`, bound to the `elpida-fallback` Worker) names the active server,
  `oracle` or `altare`. Servers call `POST https://elpida.fun/__elpida/lease`, signed with `LEASE_SECRET` (the Worker)
  = `ELPIDA_FAILOVER_SECRET` (each server). The holder renews every 30 s; the lock lasts 180 s.
- **Only the holder acts.** Keepers sign only while it holds the lock (`KeeperLease.external`, the LaunchLab keeper's
  `canSign`, the Elysium relay), saving POSTs are refused on the standby, backups and data copies run only on it. A
  holder that cannot reach Cloudflare counts itself on standby 60 s before its lock could be taken.
- **The Worker sends everyone to the holder** (Oracle by its own route, Altare in full: every path, method and cookie).
  With no holder, it falls back to the earlier health-based routing (Oracle when ready, else Altare's partial service).
- **Takeover.** When the lock has expired (the active server silent for 3 minutes), the standby loads the latest data
  copy (`apps/api/failover-replica.mjs`: state databases, every minute, encrypted under `elpida-replica/` in the backup
  bucket), checks the Solana claim wallet's recent transactions against its ledger (any it does not know halt that
  keeper with `LAUNCHLAB_RECONCILE` until checked), then takes the lock.
- **Coming back.** A returning server finds the lock held and stays on standby. It takes over again only if the other
  goes silent. There is no automatic switch back while both are up.
- **Fail-closed.** On the mainnet site the lock is required: a server without `ELPIDA_FAILOVER_SECRET` is always on
  standby (it serves pages, signs nothing, saves nothing).

### Settings
| Where | Name | Value |
|---|---|---|
| Cloudflare Worker `elpida-fallback` | D1 binding `LEASE_DB` | database `elpida-lease` |
| Cloudflare Worker `elpida-fallback` | secret `LEASE_SECRET` | 32+ random characters |
| Each server | `ELPIDA_FAILOVER_SECRET` | the same value |
| Each server (optional) | `ELPIDA_FAILOVER_HOST` | `oracle` or `altare` (default: `altare` on a staging copy, else `oracle`) |
| Each server | `ELPIDA_BACKUP_S3_*`, `ELPIDA_BACKUP_ENCRYPTION_KEY` | the backup bucket: where data copies go |
| Each server that may become active | the keeper keys | as on Oracle |

### Checks
`GET /ready` → `failover: { host, active, holder, token, error, replica }`. `GET /health` → `active`. Responses served
from Altare in full carry `X-Elpida-Origin: standby-active`.

If the site answers `standby-partial` while Altare runs, Altare does not hold the lock. The console names the reason:
`failover_active` (it holds it) or `failover_blocked` with the step (`lock`: Cloudflare; `prepare`: the data copy or the
Solana wallet check) and a code. The last holder may retake the lock without the backup bucket (`failover_replica_skipped`).
Without a holder, the Worker serves Altare partially when `/ready` says the lock is required and not held.

### Rollback
Remove the `LEASE_DB` binding (or deploy the previous Worker version): routing returns to the health-based rules. Remove
`ELPIDA_FAILOVER_SECRET` from a server to keep it on standby for good.

## Altare updates itself on restart (22 December 2026)

Malik, with his PC down: "Just merged more again how do I get it updated". Altare has no shell, so each deploy was an
upload of the GitHub zip, a decompress, two edits in the startup command and a restart, all through Chrome on his PC.
`scripts/altare-update.mjs` now runs first in the startup command and picks the release itself, so a restart from any
device (the Altare console works on a phone) is the whole deploy.

- **What it runs.** The newest commit on `main`'s own line (merge commits and direct pushes, never a commit from inside
  a pull request), straight away. It does not wait for `main`'s checks (Malik, 22 Dec: "Can't it be without checks
  since it also goes through GitHub's CI": each PR's CI already tests the merged result), but a commit whose checks
  have failed is skipped for the one before it. The walk stops at the release already running, so it never goes back
  to an older one. The log says which commit it skipped and why.
- **Pin and rollback.** In the file manager, create `elpida-pin.txt` in the home folder holding a full commit sha (runs
  that commit) or the word `hold` (keeps the last release), then restart. Delete the file to go back to automatic
  updates.
- **If GitHub's API refuses** (26 Dec: `403`, most likely its hourly limit on anonymous calls from Altare's shared
  address, and the restart came back on the old release) it reads `main`'s newest commit from github.com, as `git`
  does, and runs it. That commit's checks cannot be read then; one this server already saw fail
  (`elpida-failed.json`) is not run. The console says `reading main from github.com instead`.
- **If GitHub is down** it starts the release that ran last (`elpida-release.json`), else the newest `ELPIDA-<sha>`
  folder. The server always starts.
- **Downloads** are GitHub's public tarball for that commit, unpacked into a scratch folder and moved into place only
  when complete (`ELPIDA-<sha>`, the same name a manual deploy uses). The first start of a new release still runs
  `npm ci`. No keys, no GitHub token: only public data is read.
- **Housekeeping.** It keeps `elpida-update.mjs` in the home folder equal to the running release's copy, and removes
  releases it unpacked itself beyond the newest three (never the running or the previous one). Folders unpacked by hand
  are never removed.

### One-time setup in the Altare console
1. Files → Upload from URL: `https://raw.githubusercontent.com/ulquimakesmagic/ELPIDA/main/scripts/altare-update.mjs`,
   file name `elpida-update.mjs` (saved in the home folder, `/home/container`).
2. Startup: replace the opening `cd /home/container/ELPIDA-<sha>` with
   `eval "$(node /home/container/elpida-update.mjs)" && cd "${ELPIDA_REL:?elpida-update failed}"`, and replace
   `ELPIDA_BUILD=<12 characters>` with `ELPIDA_BUILD=$ELPIDA_BUILD`. Leave the rest of the command as it is. Save.
3. Restart. The console shows `elpida-update: starting <sha>`; `/health` reports that build.

## Weekly copy to download (26 December 2026)

Every Monday at 04:00 UTC (05:00 in Lagos) the active server at Altare copies its data to
`elpida-weekly-copies/elpida-copy-<date>T<time>Z/`, beside the data folder, while the site stays up
(`apps/api/weekly-copy.mjs`). If the server was down at that hour, it makes the copy about five minutes after it starts.
The newest three are kept. The console logs `weekly_copy_made` or `weekly_copy_failed` (it tries again after an hour).

- **Download:** Altare console, Files, `elpida-weekly-copies`, the menu of the newest folder, Download as .zip. The
  copies share the server's disk, so they only survive the loss of the server once downloaded. Keep them private.
- **Left out:** chain indexes and thumbnails (they rebuild), the Circle test wallets and the pool of unused vanity mint
  keys (plain keys), and the settings file. Restoring bot wallets also needs `ELPIDA_BOT_WALLET_KEY` from that file.
- **Restore:** stop the server, replace the files in the data folder with those of the copy, delete any `-wal` and
  `-shm` files of the replaced databases, then start it.
- This does not replace the automatic off-site backup: the failover lock reads that one.
