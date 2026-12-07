# Elpida design system (v2)

Status: Phases 1–2 of the UI rebuild (`claude/ELPIDA-brew-style-rebuild-prompt.md`) — tokens, recipes, the app shell, and Home / Explore. The token page, launch, portfolio, analytics and docs are rebuilt in later phases; until then they render inside the new shell with the new palette applied to their existing components.

Files: `apps/web/theme.css` (tokens, recipes, shell; loaded after `styles.css`), `apps/web/explore.css` + `apps/web/explore-view.mjs` (Home / Explore), `apps/web/odometer.mjs` (rolling numbers), `apps/web/shell.mjs` (dock, theme, search, Last sale strip), `apps/web/theme-boot.js` (applies the saved theme before first paint; same-origin script, so the CSP still forbids inline scripts).

## Look
- Near-black canvas. Every surface is a floating rounded panel: a hairline border (0.67px, about one device pixel), a soft diagonal gradient and a faint inset top highlight.
- One accent family, used sparingly: the primary button, active states (accent-tinted gradient plus an inner glow), key numbers, one highlighted word per heading.
- Pills for every control (buttons, chips, search, tabs). Cards 20–26px radius, inner tiles 14–18px.
- Small muted labels over large tight numbers. Geist for text, Geist Mono for addresses, ages and contract fields.
- Honest figures: estimates and partial totals say so.

## Fonts
Geist and Geist Mono variable fonts (SIL OFL 1.1, `apps/web/assets/fonts/GEIST-OFL.txt`), self-hosted. Bricolage Grotesque and IBM Plex Sans remain only as fallbacks.

## Tokens
| Token | Dark | Light | Use |
|---|---|---|---|
| `--bg` | `#08090b` | `#f7f8f3` | Page |
| `--panel` / `--panel-2` / `--panel-3` | `#151517` / `#1e1e21` / `#2a2a2e` | `#fff` / `#f1f3eb` / `#e5e9dd` | Cards, inner tiles, tracks |
| `--panel-hi` → `--panel-lo` | `#1d1d1f` → `#0e0f11` | `#fff` → `#f7f8f2` | Card gradient (145°) |
| `--ink` / `--ink-2` / `--muted` | `#f2f1ed` / `#c9c8c2` / `#929298` | `#1d271a` / `#3c4736` / `#626d59` | Text |
| `--line` / `--line-soft` / `--line-faint` | white at 13% / 8.6% / 6% | ink at 12% / 9% / 6% | Card borders / inputs / table rows |
| `--up` / `--down` | `#76ed9a` / `#ffa1a1` | `#18884a` / `#c2413b` | Gains, losses |
| `--accent`, `--accent-hi`, `--accent-lo` | `#adff45`, `#d4ff8a`, `#7fcc1f` | same | Button gradient, fills |
| `--accent-ink` | `#0b1406` | same | Text on accent |
| `--accent-text` | `#b8ff5c` | `#3d7a08` | Accent-coloured text and icons |
| `--accent-tint` / `--accent-glow` | accent at 10% / 9% | darker green at 13% / 14% | Active fills, focus rings, glows |

Changing the accent family retints the whole app. The legacy names (`--paper`, `--surface*`, `--primary*`, `--ink-3`, `--positive`, `--negative`…) are mapped onto these tokens in `theme.css`.

## Recipes
| Class | Recipe |
|---|---|
| `.btn-accent`, `.btn-primary` | Vertical gradient `--accent-hi → --accent (60%) → --accent-lo`, accent hairline, `--accent-ink` text, pill, inset top highlight, soft accent glow. Sizes 38 / 44 / 48px. |
| `.btn-secondary` | Pill, near-transparent fill, `--line` hairline; brighter border on hover. |
| `.is-active`, `[aria-current]` nav, pressed segmented buttons | `linear-gradient(rgba(255,255,255,.043) 50%, var(--accent-tint))`, white 15.7% hairline, `inset 0 -3px 7px var(--accent-glow)`, accent icon. |
| `.card`, `.panel` and existing cards | 145° panel gradient, `--line` hairline, 20–24px radius. |
| `.chip` | Pill, 4% white fill, `--line-soft` hairline, 11px. Positive / negative / simulation variants. |
| `.input`, `.select`, `.textarea` | 46px, page-colour fill, `--line-soft`, 12px radius; focus = accent border + 3px accent ring. |
| `.icon-tile` | 44px rounded square, accent tint, accent icon. |
| `.round-button` | 36px circle, hairline, muted icon. |
| `.label-xs` | 9px uppercase, 0.5px tracking, muted. |

## Shell
- **Dock (desktop, > 780px).** Floating sidebar 8px from the viewport edges. Collapsed it is 80px of icons: Explore, Create, Portfolio, Rewards, Analytics, How it works; then the accent Launch button, the chain menu (all networks plus the simulation), theme, help and pin. It widens to 232px on hover or keyboard focus and the page reflows, not overlays. The pin keeps it open (remembered per browser). The tools stay in one column, so nothing moves under the pointer while it widens.
- **Top bar.** Sticky floating pill: search (Ctrl/⌘ K, filters Explore in place, kept in step with the Explore field), the Last sale strip, and the wallet button (accent when disconnected, quiet when connected, monospace for an address).
- **Last sale strip.** Newest buys across every indexed network from `GET /api/public/recent-trades` (token identity, side and time only; no accounts or amounts). It scrolls only when it overflows, pauses on hover, refreshes every 30 seconds while the tab is visible and hides when empty or in the simulation.
- **Mobile (≤ 780px).** Logo, chain menu, search and wallet in the header; theme moves to the footer. A floating bottom tab bar: Explore, Portfolio, a raised accent Create, Rewards, Analytics; the active tab gets accent text, a tinted tile and a glowing dot.
- **Footer.** Rounded card with a soft accent glow, links, a faint "elpida." watermark and a strip with the network note and the theme switch.
- **Wallet dialog.** Icon tile, title, "Available in this browser" with a re-scan button, one row per detected wallet (last used first), and the reassurance line. Uses the existing EIP-6963 and Wallet Standard discovery.
- **404.** Unknown routes show "Page not found." with a link to Explore.
- **Themes.** Dark by default, light on request; saved in `localStorage` (`elpida:theme`) and applied before first paint.

## Home / Explore (phase 2)
Data: every listing (`/api/public/tokens`, the simulation's `/api/state`) carries 24-hour activity from the indexers: `volume24h` (pair asset, including trader fees), `trades24h`, `buys24h`, `sells24h`, `lastTradeAt`, `lastBuyAt` (`indexedActivity` in `discovery.mjs`). Dollar figures use the existing references (native oracle; USDC at $1); pairs without one stay in their own asset. Ordering, filters, pages and URL state are pure functions in `discovery.mjs` (`exploreModel`, `trendingTokens`, `topCreators`, `feedRows`, `pageOf`, `exploreHash`), tested in `tests/explore-model.test.mjs`.

| Module | Behaviour |
|---|---|
| **Trending** | Tokens that traded in the last 24 hours, by dollar volume (unpriced pairs follow by trade count). Snap carousel: 4 / 3 / 2.2 / 1.4 cards per view by width (container query), prev/next buttons, edge fades only while there is more to scroll. Card: image area (or accent initials), rank chip, 24h change pill when known, name, ticker with pair + chain icons, curve bar or "Graduated", MARKET CAP / 24H VOLUME, address and age. Hidden when nothing traded. No "Pinned / Official" chip until a protocol pin list exists. |
| **Top creators** | Creators ranked by the 24h dollar volume of the tokens they launched (`+` marks a partial total). Clicking a pill filters Explore to their launches. Hidden when empty. *Deviation from the prompt:* it asked for creator fees earned over 7 days; the indexers hold only current unclaimed fees, not an earnings history, so volume is the honest available measure. |
| **Explore** | Sort tabs Trending · Market cap · New pairs · Last sale · Graduating (closest to completion, waiting migrations first). Filter field (name, ticker, address prefix of 4+ characters, or a full creator address), kept in step with the top bar search. "Paired with" chips with counts (All, Native, USDC, xStocks, Tokens; unavailable kinds disabled with the reason). Chain chips on public networks only. 8 list cards per page, 2 columns (1 below ~620px of list width). |
| **List card** | Image 82px (64px on small phones), NEW chip under 24h, name with ↗, `$TICKER · pair+chain icons · age · Dev x%` (amber above 10%), market cap (odometer, 19px) and 24h volume (odometer), curve bar, "Bought 4m ago" and copyable short address. The whole card is a link (stretched name link); the copy button sits above it. |
| **Live feed** | Sticky 340px column (drops below the list when the Explore column is under ~980px). Latest buys from `/api/public/recent-trades` (public networks) or `/api/recent-trades` (simulation); rows: avatar, name, `$TICKER · QUOTE`, "Bought 33s ago", market cap. New rows slide in. "Live" shows only while there are buys. Toggle remembered per browser (`elpida:feed`). A Notes tab (holder theses) is deferred: theses are per token and need holder checks, so there is no cross-token feed yet. |
| **Pagination** | "Showing 1–8 of N tokens · 8 per page", square page buttons with gaps, prev/next. |
| **URL** | `#/?tab=new&pair=usdc&chain=solana-devnet&q=…&page=2` (defaults omitted) via `history.replaceState`; pasted links restore the view. |
| **Dollar note** | One line under the list: the native references in use, with sources in a disclosure. |

Live updates: one Explore controller per visit; refreshes update cards in place (keyed by network and address), so values roll and flash only on real changes. Relative times tick every 15 seconds.

### Odometer (`odometer.mjs`)
`odometer(text, class)` renders one span per character plus a visually hidden copy for screen readers. `setOdometer(el, text, direction)`: when the value keeps its shape, changed digits roll up (rose) or down (fell) in 280ms; the value tints `--up` / `--down` for 1.2s and eases back. Unit changes (dollars ↔ pair asset) swap without rolling. Reduced motion keeps the tint, drops the roll.

## Glass (7 Dec 2026)
`apps/web/glass.css` is loaded last and only changes how surfaces are filled, edged and lit. It adds no layout, markup or behaviour, so every route and feature is unchanged. The page stays dark first (#08090B canvas, #ADFF45 accent) and the light theme has its own tokens.

Three intensities, used by how much a surface floats:
- **Subtle**: cards, token cards, stats, tiles, rows. Translucent fill, hairline edge, inner top highlight, soft shadow. No backdrop blur, because there can be dozens on a page.
- **Elevated**: top bar, tab bar, toasts, cookie banner (14px blur, 10px on screens up to 780px), plus the dock, the trading panel (`.tk-trade`) and dropdowns (no blur, a firmer fill; a dropdown that overlaps text is opaque).
- **Liquid**: dialogs (wallet, Terms). Brighter specular edge and sheen over a near-opaque fill. The scrim behind already blurs the page once, so the dialog adds no second blur.

Rules: blur is 8 to 24px and only inside `@supports`; never nest blurs; never blur repeated surfaces; the canvas glow is a static fixed gradient; motion is 150, 220 or 300ms and is off for reduced motion; reduced transparency and more-contrast swap every translucent fill for a solid one. Interactions: token cards lift 2px with an accent edge, buttons press to 0.98, the bonding bar eases over 300ms, dialogs and toasts fade and rise. `tests/glass-css.test.mjs` enforces the blur range, `@supports` gating, the no-nested-blur set, fallbacks, motion timings, token parity between themes, contrast and that the file sets no layout properties.

## Motion
Dock width 220ms; label fades 120ms; marquee about 40px per second. Cards enter with a 260ms fade-up, staggered 30ms (first 12); hover lifts cards 2px and scales images to 1.03; feed rows arrive in 300ms. `prefers-reduced-motion` turns off the dock transition, the marquee, rolls, lifts and slides, keeping opacity fades and colour flashes.

## Checks
- `tests/web-shell.test.mjs`: every element the scripts look up exists in `index.html`; every local file the page references is served; no inline scripts; every sprite icon used exists; the recent-trades endpoint answers.
- `tests/explore-model.test.mjs`: 24h activity (EVM and Solana tables), trending, tabs, filters, chip counts, search, pages, creators, live feed join, URL round-trip. `tests/api.test.mjs` checks listing activity and the simulation's recent trades.
- No horizontal overflow at 320, 390, 768, 1280 and 1440px on Explore (including a paged view), Create, Portfolio, Analytics and the 404 page, in both themes.

## Token page (Phase 3a)

`apps/web/token.css` styles the token page: header (breadcrumb, 56px logo, tag row, link pills, three-line description with "more", lock note only when the token has an on-chain metadata reference), a price card (odometer price, 24h change pill or "No 24h change", buys/sells, Market cap / 24h volume / Holders / 24h trades) containing the chart, and a records card with Activity, Holders and Chat tabs. The chart reads `--up`, `--down`, `--muted` and `--line-*` at draw time, so it follows the theme. Holder chat replaces the old theses panel (PR #13/#14). Hidden when data is missing: no "Official" chip, no pinned note. The trade panel, curve card, creator fees and dev cards are unchanged until Phase 3b. The vendored chart library still logs one CSP inline-style warning.

### Token page right rail (Phase 3b)

Order: trade panel (accent-tinted border; Minimum received row; slippage in a collapsible settings drawer with 0.1/0.5/1/3/5%), your position, curve progress, creator fees (lifetime total and a Claim link to Rewards), dev transparency (bars, shown only when dev data exists). Trade, quote, anti-snipe, graduate and reopen logic are unchanged. No "launch transaction" link: the indexer does not store the launch hash.

## Launch page (Phase 4)

`apps/web/launch.css` restyles the five-step launch flow without changing its logic: headline with an accent phrase, a progress card (numbered circles, connectors; labels hide below 640px), a section card per step with an icon tile, and a sticky token preview (image well with glow and sparkle placeholder until an image is chosen, name, ticker, "Paired with", network, status, starting market cap from the selected pair's curve, labelled simulation or test size). Drafts already autosave in the browser; the nav shows "Draft saved in this browser". Kept as a step-by-step flow, not one scrolling page, so each step still validates before the next. "How it works" opens the existing dialog until the Docs route exists (Phase 5).

## Portfolio and Docs (Phase 5a)

`apps/web/docs.css` and `docs-view.mjs`. Portfolio (`#/portfolio?tab=launched|holdings|drafts`): header, segmented tabs with counts, empty-state card with a connect button, and a Drafts tab that shows the one launch draft kept in this browser session (Continue or Discard; nothing is uploaded). Docs (`#/docs`, `#/docs/<section>`): sticky sidebar with scroll-spy table of contents and seven numbered sections. Fees, the launch-protection window, the grace period and supply come from `curve-model.mjs`; the contract list is generated from the network registry, so it cannot drift. "How it works" now opens Docs. Also fixed: chain menu logos sit in a uniform 28px round slot; the light-theme footer watermark is readable.

### Analytics (Phase 5b)

Header "Explore the numbers", period segmented pill, chain select and a round refresh button that spins while loading. KPI tiles sit in one container card with Trading volume highlighted in the accent; the chart line is the accent with an area fill. Data and endpoints are unchanged (`public/analytics`); no figure was added that the indexer does not provide, so there is no graduations table or fees-by-currency card yet. Docs were also updated for optional creator buys, atomic graduation and the optional token tax (scope 18 Oct).

## Phase 6a: light accent and chain badges

- Light theme now uses an indigo accent (`--accent` #5b5bd6, `--accent-text` #4338ca, white `--accent-ink`) on cool neutral surfaces. Dark theme keeps the lime accent. Only tokens changed, so every component follows.
- Ethereum (tall PNG) and Solana (wide SVG) glyphs sit centred in a round badge (`padding` + `object-fit: contain`) in the chain menu, the collapsed dock and the mobile chain button. Base, Robinhood and BNB are unchanged.

## Phase 6b: motion and accessibility pass

- Route changes fade/rise the view (`.view-enter`, 240ms, set in `app.mjs` on `rerender('route')` only, so live data updates never replay it). `prefers-reduced-motion` turns it off; the global reduced-motion rule already zeroes the other durations.
- Light-theme skeletons use `--panel-2`/`--panel-3` shimmer and stop under reduced motion.
- Audit (Playwright, 7 routes x 5 widths x 2 themes): no page-level horizontal overflow at 320/390/768/1280/1440. Wide sort tabs, filter chips and the analytics table scroll inside their own containers. Every route has one `h1`, no unnamed buttons/links/inputs, no images without `alt`. Plain-text contrast has no failures; gradient buttons were checked visually (lime on near-black ink, white on indigo ~5.6:1).
- Not covered: the token page route (the local simulation has no indexed tokens to open).

## Brand mark (19 Oct 2026)

- New mark (an open spiral/leaf circle) replaces the sprout-over-dome. Light theme uses indigo `#4434d4` (`elpida-mark.svg`, `elpida-wordmark.svg`); dark theme uses lime `#adff45` (`elpida-mark-dark.svg`, `elpida-wordmark-dark.svg`). `elpida-mark-mono.svg` uses `currentColor`. Same filenames as before, so only the cache-bust string changed (`?v=mark-20261019`).
- The mark was traced from the supplied raster into a single SVG path (about 2 KB). Favicon, app icon, apple-touch icon and the 192/512 PNGs are regenerated from it on the near-black tile.
- Mobile chain button: chain icons are 28px circles (Base/Robinhood cropped, ETH/SOL/BNB padded in a tile). The mobile chain menu is `position: fixed` with 12px side insets so it can no longer slide off the left edge.

## Solana test binaries

`contracts/solana/build/*.so` were built on 17 Oct, before the 18 Oct program change that allows a zero first buy. The test "Solana launch rejects bad input" therefore saw the old `FirstBuyRequired` (0x1775) instead of `Slippage` (0x1777). Rebuilt both binaries from current source with Solana CLI 2.3.13 (commands in `contracts/solana/README.md`); the Solana suite passes 26/26. Nothing was deployed. Upgrading devnet from these binaries is a separate step for the owner.

## Token chart (Phase 7, 19 Oct 2026)

- Chart rebuilt around Lightweight Charts: one chart instance updated with `setData`, 20 s quiet refresh that skips unchanged data, horizontal grid only, dashed crosshair with theme label colours, volume histogram under the price pane, OHLC + change % + volume legend that follows the crosshair.
- Intervals 1m, 5m, 15m, 1h, 4h, 1D (indexers now accept 4h and 1D, still capped at 100 buckets). Market cap or price, candles or area, and a Fit button; choices are remembered per token in the session.
- Empty state, loading shimmer and an error state with Retry; the status line says data is executed trades only and USD uses the current reference rate.
- Not covered: a real indexed token on the live site (verified with mocked candles locally).
