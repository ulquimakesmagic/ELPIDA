# Creator and trader tools

This first pass uses the current market index and wallet flows. There are no new contracts or changes to launch pricing, signing permissions or reward distribution.

## Walkthrough

| Entry point | What to try | Limits |
| --- | --- | --- |
| Explore → Pulse (`#/pulse`) | Filter launches by chain, search, 24h activity, watchlist or followed creator. Switch on sound and leave the board open. | The columns use below 80%, at least 80% and graduated. Sound covers new listings while open. Preferences and follows are local to this browser. |
| Creator profile on a token | Compare launches, graduation count, 24h trades and the fee ledger on the same chain. | Public indexed launches only. Lifetime fees include all recipients and previous payouts. A wallet address does not verify personal identity or social accounts. |
| Trader rewards (`#/traders`) | Check a public wallet, estimated progress, eligibility, round timing and payout history. Recheck to update the wallet lookup. | Estimates can change. Missing index data is not proof of a zero balance. |
| Academy (`#/practice`) | Launch with virtual funds, buy, sell and reach a practice graduation. | Simplified constant product model. No signing, live orders, real rewards or price predictions. |
| Launch Studio (`#/studio`) | Design an icon and banner, preview both, download them or start a launch draft. | Quick design works locally. Optional browser AI and OpenRouter generate previews for review. Starting a draft does not submit a launch. |
| Transparency (`#/transparency`) | Compare indexed activity, reserve values, fee figures, USDC claims, network readiness and contract links. | Coverage depends on available prices and indexed rounds. Read the disclosures before interpreting totals. This is not an independent audit. |

## Token pages

- Holder chat remains public to read. Posting requires a valid signature and current holdings, including for creators. The indexed creator can publish an Update, Roadmap, Theme (Lime, Tide, Ember or Iris) or Live link (YouTube or Twitch). Use Clear for the selected type to remove the pin. Reload the token page to see a new pin. Streams open externally.
- Polls and hearts use signed chat replies. Counts reflect the latest visible vote and one heart per wallet within loaded history. They are informal feedback, not governance.
- Use the canonical path `/token/<network>/<address>` when sharing. The server includes a 1200 × 630 Open Graph and X image at the same path plus `/card.png`. Hash routes cannot provide token-specific crawler metadata. Graduation artwork uses indexed status. Unsupported external images fall back to initials.
- Phone shortcuts scroll to the chart or select a swap side. They do not submit orders. The chart can expand within the page. Supported browsers can offer installation. The service worker provides an offline navigation notice and does not store application code, balances, prices or signing requests.

## Review before rollout

Run `node --test --test-force-exit tests/creator-hub.test.mjs` for focused coverage. Check a graduated token and a new launch in the container build to verify fonts, imagery and crawler links. Exercise signed posts with separate test accounts. Verify install and offline behavior on physical devices and compare reward totals with indexed rounds before production rollout.

## Prompt generation in Launch Studio

1. Choose Icon, Banner or Description, then enter a brief. Each target keeps its own prompt until you leave Studio.
2. Quick design is a local template system. On-device AI needs a compatible browser with the LanguageModel API and may download a model. That model and OpenRouter's free text router can write descriptions or select a motif, palette and scene for the local renderer. They cannot produce arbitrary pixel artwork.
3. For custom generation, enter a limited OpenRouter key and the provider/model ID for a compatible image or text model. Each custom request requires confirmation and may incur provider charges. Only use a trusted device. Clear the key when finished. Never paste wallet credentials into Studio.
4. Review the preview before selecting Use. Images are decoded and redrawn onto the export canvas. Banners use a centered crop and icons fit inside a square. Use caption banner restores the editable template. Use in Create transfers only name, ticker, description and the two images.

Hosted requests send the current brief, instructions and model selection directly to OpenRouter. No provider key is saved by the app, included in a draft or submitted to an Elpida server. Provider retention rules apply. Cancelling stops the browser request but may not stop provider billing. No model is contacted automatically.
