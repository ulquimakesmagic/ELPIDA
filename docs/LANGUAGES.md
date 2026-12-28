# Languages

Since 23 December 2026 the site can be shown in 11 languages: English, Simplified Chinese, Spanish, Portuguese,
Russian, Turkish, Korean, Japanese, Vietnamese, French and Indonesian.

## How a language is chosen

1. The visitor's own choice, from the picker in the footer (saved in the browser as `elpida:lang`).
2. Before they choose: the first language in their browser's list that Elpida offers. Every Chinese locale gets
   Simplified Chinese.
3. Otherwise English.

## How translation works

- `apps/web/i18n.mjs` loads `apps/web/assets/i18n/<code>.json` before the first render.
- Each dictionary maps an English interface string, exactly as it appears in the code, to its translation.
- `h()` in `ui.mjs` translates every text child and every `aria-label`, `placeholder` and `title`. The static page
  (`index.html`) is translated once at start-up (`translatePage`).
- A key with `{0}`, `{1}`… is a pattern: `"Page {0} of {1}"` translates "Page 2 of 5". A captured phrase is
  translated too, so `"Bought {0}"` with `"{0}d ago"` handles "Bought 5d ago".
- Anything not in the dictionary stays in English. Token names, tickers, addresses and numbers are never added.
- The Terms of Use stay in English word for word (`inEnglish`), and translated pages say that the English Terms
  apply. The Terms notice is translated and adds that the English version is binding.

## Adding strings

Add the English string and its translation to every file in `apps/web/assets/i18n/`. `tests/i18n.test.mjs` checks
that every file has the same strings and that each string is still used somewhere in `apps/web`.

## What is translated so far

Navigation, header and footer, Explore and its token cards, wallet connection, the Terms notice and the cookie
banner (first round, 23 December 2026). The token page, the five launch steps and Swap followed on 28 December 2026:
their headings, buttons, labels, hints, errors and the token safety checks.

Still in English: the price chart's own toolbar and legend, some long computed sentences (for example the bonding
curve progress line and the launch-fee summary under the launch preview), messages that come from the server, and
the other pages (Portfolio, Rewards, Analytics, Academy, docs). Text set with `textContent` must go through `tr()`
to be translated; text passed to `h()` is translated automatically.

The translations were written by Claude, not by native speakers, so a native speaker should check them.
