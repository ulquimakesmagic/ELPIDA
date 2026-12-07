# Elpida glass UI implementation report

The overhaul uses the existing Elpida shell and view modules. The branch builds on `096b3d3`, including the shared glass layer from PR #470 and the pairing icons and allocation restrictions from PR #467. The changes refine that shared layer, migrate older blur rules, and update the relevant regressions and documentation.

## Frontend inventory

| Area | Existing implementation | Visual change |
| --- | --- | --- |
| Navigation and shared shell | `index.html`, `app.mjs`, and `chain-ui.mjs` provide the dock, top bar, mobile tabs, network menus, and wallet entry points | Added edge highlights, calmer shadows, a stronger active chain indicator, and responsive glass surfaces |
| Explore | The discovery view renders Trending, searchable and sortable token cards, pair icons, market figures, and bonding progress | Applied translucent cards, tabular market figures, a clearer progress track, and a small pointer-hover lift |
| Token and Swap | `token-page.mjs` and `swap-view.mjs` provide the market panel, chart switching, records, trade controls, and standalone swap and bridge | Used solid chart and trade data surfaces, elevated the swap panel, clarified the focused amount field, and strengthened the sell label contrast |
| Create | `launch-flow.mjs` and `branding-editor.mjs` handle the five creation steps, icon and banner editing, preview, and validation | Refined the stepper, form panel, uploads, validation borders, asset selector, and preview |
| Portfolio, Rewards, and Analytics | The existing route modules provide holdings, allocations, rewards, market metrics, and indexed charts | Applied the shared card styles and tabular numerals. Metric panels use an elevated fill against a quieter surrounding surface. |
| Docs, Terms, and Operations | The existing docs and admin views and consent components share the same shell and dialog utilities | Applied shared styles to the shell, terms dialog, cookie controls, notifications, and other common surfaces |

## Surface tokens

- **Subtle** uses `--glass-fill-subtle` and `--glass-sheen` for cards and supporting panels. Two stationary gradients provide depth over the dark `#08090B` canvas. Geist and the lime `#ADFF45` accent stay in the existing theme.
- **Elevated** uses `--glass-fill-elevated`, `--glass-edge`, and `--glass-shadow-elevated` for the dock, trade modules, and launch form. `--glass-input` provides a solid fill for form controls and quoted values.
- **Liquid** uses `--glass-solid`, `--glass-fill-liquid`, and `--glass-shadow-liquid` for menus, dialogs, toasts, and mobile controls. At widths of at least 900 px with a fine pointer, browsers that support backdrop filters use a 12 px blur on the top bar and native dialogs. Menus that overlap content use an opaque fill. The dock itself uses a solid gradient so its fixed menu stays positioned relative to the viewport.

The existing light theme uses equivalent surfaces and darker positive and negative text. The rules remove blur from repeated card badges, full-screen dialog scrims, mobile navigation, and the mobile trading bar. Browsers without backdrop filtering get the solid surface. Reduced-transparency and higher-contrast preferences also get solid surfaces. Chart plotting surfaces and trade records remain opaque.

## Interaction and accessibility

- Control and dialog feedback takes 150–220 ms. Curve updates take 300 ms. Supporting browsers animate native dialog entry and exit. The app retains its existing dialog entry animation in other browsers.
- The existing layout breakpoints, native dialog focus behavior, keyboard navigation, image framing, and tab ordering are preserved. Reduced motion disables the skeleton shimmer and pointer lift. Forced colors supplies system border and focus colors on shared surfaces.
- Automated contrast checks verify at least 4.5:1 for muted text and 7:1 for primary text at the dialog edge in both themes. The lime action label measures 9.45:1 at the darker gradient endpoint, and the sell action label measures 5.14:1 at the lighter endpoint. Light-theme positive and negative text sampled on the elevated surface reaches 5.53:1 and 5.67:1 respectively. These samples cover core tokens and controls.
- The changes reuse the existing stylesheets and shared glass layer. They add zero dependencies, font requests, script requests, render calls, or animated background layers.

## Verification

| Check | Result |
| --- | --- |
| Automated frontend and integration tests | 72 tests passed covering the glass surface rules, the app shell, static delivery, discovery, token workspace and initial display, wallet discovery and signing flow, swap and bridge behavior, launch routing, and analytics. |
| Chromium layout | Explore, Create, Portfolio, Rewards, Swap, Analytics, and Docs fit at 1440, 768, 390, and 320 px. Token workspace checks passed at 1440, 1024, and 390 px. |
| Chromium workflows | Desktop and phone sessions searched Explore, opened and dismissed the wallet dialog, validated launch fields, uploaded an icon and banner, created a token, and bought and sold on the local simulation. |
| Wallet and network selection | An injected EIP-6963 wallet fixture rejected the first connection, succeeded on retry, and switched between Base Sepolia and Ethereum Sepolia fixtures. Both desktop and phone sessions passed. |
| Chart and token artwork | Chromium verified artwork and legacy icon fallback, responsive trading layout, activity tabs, and the GMGN iframe path using a fixture. Chart switching and fallback to Elpida candles passed. The allocation panel remained visible by default in the market column. |
| Accessibility settings | Chromium exercised reduced motion, forced colors, the light theme, and focus restoration when closing the wallet dialog. |
| WebKit | Explore, the token page, Create, Analytics, and wallet dialog opening and closing passed at 1440 and 390 px in Playwright WebKit. |
| Firefox | The local Playwright browser failed to launch. The installed Firefox also returned without a screenshot in headless mode, so Firefox verification remains open. |

The browser transactions ran on the local simulation. Wallet switching and the GMGN embed used fixtures. Live public-network transactions, real wallet extensions, and mobile wallet in-app browsers remain outside this run. The repository's full Linux test suite runs on the pull request.
