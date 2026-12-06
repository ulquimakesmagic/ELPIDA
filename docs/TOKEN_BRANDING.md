# Token artwork and metadata

## Previous implementation

One logo field accepted inline raster files or a hosted HTTPS URL. Elpida pinned inline uploads as received and cached a small set of WebP thumbnails. The form checked the file signature and 5 MB limit. It had no crop editing, minimum dimensions, animation limits, banner field, or standardized master. Trending used one image's natural height for the row, which left a gap under other cards when the source shapes differed.

## Creator workflow and display

| Asset | Crop | Minimum crop | Master | Static variants |
| --- | --- | --- | --- | --- |
| Required icon | 1:1 | 256 × 256 | 1024 × 1024 | 32, 64, 128, 256, 512 and 1024 px |
| Optional banner | 3:1 | 600 × 200 | 1500 × 500 | 600 × 200, 900 × 300 and 1500 × 500 |

Each file can be up to 5 MiB. The editor accepts PNG, JPG/JPEG, WebP and GIF. Choose or drop a file, then drag the artwork or use the position and zoom sliders. Rotation is in 90-degree steps. Reset returns to a centered crop. The banner editor displays a central guide for text and faces. Animation plays inside the editor. The server checks the final crop against the minimum resolution. Assets below the recommended size are scaled once for the master, and derivatives are generated from that master. The current session keeps large uploads in memory. Reselect them after reloading.

Trending reserves the same 3:1 area for each card. Banners fill it. Cards without one center the entire icon on the card surface, with initials if the icon fails. The launch and token pages show the banner and icon separately. Other views use the shared thumbnail renderer. New icon requests use 32 px for recent trades and analytics, 64 px for discovery and compact lists, 128 px for trading, 256 px for wallet PNGs, and 512 px for the token profile. Banner images on the token page offer a responsive source set. The server preloads the first two available Trending images. Existing metadata documents and legacy image URLs remain readable.

## Processing, security and storage

1. The existing launch staging endpoint accepts the icon, optional banner and normalized crop coordinates. Its signed-request protection, upload proof and rate limit apply before staging. The request body is bounded to two 5 MiB files after Base64 encoding, plus metadata.
2. Elpida checks raster signatures and validates the decoder format. Sharp corrects EXIF orientation, applies the selected crop, and emits a metadata-free PNG master for static art. Animated GIF and WebP masters keep their frames, loop count and timing within the animation limits. The pipeline caps decoded artwork at 24 megapixels across all frames, 48 frames and 15 seconds. It bounds processing time and jobs in flight. Source art is never stretched.
3. The original files are kept privately on the Elpida data volume by SHA-256 content ID. Only the canonical masters and metadata JSON are pinned on public IPFS. The local pin ledger reuses successful pins for identical bytes, including after a restart. The on-chain launch reference promotes the document and its related files from pending to retained in the existing indexer flow. Back up the volume for original-file recovery. Public canonical availability depends on the configured pin retention.
4. The public image endpoint serves known content IDs only. It never downloads a caller-provided URL. Its fixed variant sizes, decoder timeouts and bounded in-flight work prevent arbitrary transformation costs. The derivative cache keeps up to 16 MiB in memory and 256 MiB on disk, where old derivatives can be regenerated. Files are installed via a temporary file and atomic rename. Responses expose immutable cache headers and byte-derived ETags. The resolver tries the configured HTTPS gateway and fixed public fallbacks for remote metadata, with size limits, timeouts, raw CID verification, and redirects disabled. Browser images can fall back to the original or a second fixed IPFS gateway.

## API

Launch clients post `image` and optional `banner` as validated raster data URIs to the existing `POST /api/metadata/stage` route. Send `brandingCrop.image` and, when applicable, `brandingCrop.banner`. A crop is `{"x":0.5,"y":0.5,"zoom":1,"rotation":0}`. Coordinates identify the center in the rotated, EXIF-corrected image. Zoom ranges from 1 to 4. Check both response status and the returned `ipfs://` URI before signing the launch. The existing EVM and Solana clients do this before conversions, approvals or creation.

The pinned document retains `schema: "elpida-token-v1"`, name, symbol, description and existing community links. The token page plays animated masters when motion is enabled, while Trending and compact views use stills.

| Field | Value |
| --- | --- |
| `brandingVersion` | `v1` after processing |
| `image` | Canonical icon IPFS URI |
| `banner` | Canonical banner IPFS URI, omitted when absent |
| `animatedImage`, `animatedBanner` | True for the corresponding animated master, otherwise omitted |
| `image_url`, `banner_url` | Public HTTPS equivalents for pinned assets, with the banner field omitted when absent |
| `external_url` | Creator's HTTPS website field, when supplied |
| `properties` | Image category and canonical file URIs with actual MIME types |

`GET /api/metadata/resolve?uri=ipfs://<cid>` resolves the display fields. `GET` and `HEAD /api/content/<cid>` serve the canonical bytes without authentication. Legacy `?w=…&fit=inside` remains supported. For exact preset variants use `?asset=image&w=256&format=png` or `?asset=banner&w=900&format=webp`. WebP is the default. The 200 px icon PNG is available for third-party submissions. Transformed images are static even when the master animates. Failed derivative requests can be retried or fall back to the query-free URL. Content changes produce a new CID across the CDN.

## External services

| Service | Verified submission or rendering path |
| --- | --- |
| Pump.fun and Solana wallets | Pump.fun publishes IPFS metadata guidance. Elpida writes its own Metaplex-compatible icon URI on Solana. [Pump.fun metadata guidance](https://github.com/pump-fun/pump-fun-skills/blob/main/create-coin/references/METADATA.md) · [Metaplex token standard](https://www.metaplex.com/docs/smart-contracts/token-metadata/token-standard) |
| DEX Screener and DEXTools | Both have project-managed token info flows. Use the public artwork links when submitting. [DEX Screener](https://marketplace.dexscreener.com/product/token-info) · [DEXTools](https://info.dextools.io/how-to-update-token-info-on-dextools-first-steps-guide/) |
| CoinGecko and GeckoTerminal | CoinGecko prefers 200 × 200. GeckoTerminal can sync CoinGecko listings, and has a token-info workflow for other assets. [CoinGecko logo guidelines](https://support.coingecko.com/articles/7992544912-how-do-i-update-my-token-logo-on-Coingecko) · [GeckoTerminal logo sourcing](https://support.coingecko.com/hc/en-us/articles/22613463275161-Why-do-some-tokens-have-logos-but-some-do-not) |
| CoinMarketCap and Trust Wallet | CoinMarketCap asks for a transparent square 200 px PNG. Trust Wallet documents a 256 px PNG. Upload artwork with transparency if required by the destination. [CoinMarketCap submission](https://support.coinmarketcap.com/hc/en-us/requests/new) · [Trust Wallet asset requirements](https://github.com/trustwallet/developer/blob/master/assets/requirements.md) |
| MetaMask | The existing add-to-wallet request includes the 256 px icon PNG URL for standardized assets. |
| Axiom, GMGN, Photon and BullX | Public artwork and canonical metadata are available for integration. Automatic pickup of the banner field is unverified. |

## Release and verification

The server uses the existing `PINATA_JWT`, `ELPIDA_PUBLIC_URL`, optional `ELPIDA_IPFS_GATEWAY`, and persistent Elpida volume. Review the existing `ELPIDA_METADATA_MAX_BYTES` and `ELPIDA_METADATA_MAX_PENDING_BYTES` against the expected volume of two-asset uploads. No additional account or processing service is required.

Use the [Oracle deployment runbook](ORACLE_HOSTING.md) for staging and promotion. Verify that a staging launch with both assets returns a pinned URI, the JSON contains two MIME-typed entries, and both URLs return images with no login. Check the same URL through the public gateway and Cloudflare, then open Trending and the token page on a phone. Keep the release unmerged while these checks are pending if the production auto-update timer is active. Rollback uses the existing Oracle update command with the prior commit. Published metadata and content IDs remain on IPFS.

`tests/token-artwork.test.mjs` covers all four accepted formats, EXIF orientation, transparency, animation, invalid data, crop and decode limits, derivatives, concurrent uploads, duplicate pinning after restart, provider failures, fallback gateways, and local launch through the public image API with cache revalidation. The browser checks use the real app at desktop and phone widths. A public testnet launch with the configured Pinata account and third-party import checks are separate release checks.

### Source map

- Crop editor and validation live in `apps/web/branding-editor.mjs`, `branding-spec.mjs`, `metadata.mjs`, `launch-flow.mjs`, and `launch.css`.
- Processing, publishing and serving live in `apps/api/token-artwork.mjs`, `metadata-store.mjs`, `thumbnails.mjs`, `server.mjs`, and `curve-runtime.mjs`. Wallet staging order is in `apps/web/v2-launchpad.mjs`, `v4-launchpad.mjs`, and `solana-wallet.mjs`.
- Rendering and metadata links live in `apps/web/ui.mjs`, `explore-view.mjs`, `explore.css`, `token-page.mjs`, `shell.mjs`, `wallet-token.mjs`, `apps/api/home-preload.mjs`, `public-indexer.mjs`, and `packages/core/token-seo.mjs`.
- Regression coverage lives in `tests/token-artwork.test.mjs` and `tests/v2-browser.test.mjs`.
