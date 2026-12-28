# Terms of use and risk disclosures: DRAFT for legal review (checklist D5, 24 October 2026)

**Status: draft written by Claude for a lawyer to edit. Not legal advice, not reviewed, not published.** Facts about how
Elpida works are from the code and docs as of this date. Bracketed items need decisions.

---

## Terms of use (outline)

1. **Who we are.** Elpida ("we") provides a website, elpida.fun, that lets you interact with smart contracts on public
   blockchains. [Legal entity, address and governing law: to be decided with counsel.]
2. **Eligibility.** You must be [18] or older and not be in, or a resident of, a restricted jurisdiction [list] or
   on a sanctions list. You are responsible for following the laws that apply to you.
3. **Custody.** On the website, we never hold your funds or keys: every action is a transaction your own wallet signs.
   The Telegram and Discord bots are different (21 December 2026): Elpida generates and holds the bot wallets and stores
   their keys, and imported keys, encrypted on its servers. See "Telegram and Discord bots" below. Nobody can reverse,
   cancel or refund a confirmed transaction.
4. **User-created tokens.** Anyone can create a token. We do not create, review, endorse or vouch for any token, its
   creator, its name, image or description. Nothing on the site is investment, financial, legal or tax advice.
5. **Fees.** Launches cost a $10 fee, priced by an on-chain oracle in the network's coin, or 10 USDC where offered.
   - Curve trades pay 1.25%, split 50/50 between Elpida and the creator's reward wallet.
   - During a token's first 60 seconds a higher launch-protection fee applies. It falls from 90% to 1.25%, and the
     amount above 1.25% is added to the token's locked liquidity.
   - After graduation the DEX's pool fee applies, and the locked position's fees are split 50/50 between Elpida and
     the creator.
   - Cash trades (28 December 2026): paying with USDC from a Solana wallet, or turning tokens or a network's coin
     back into it, on the website or through the bots, cost an Elpida fee of 1% of the trade on top of the fees above.
     Relay and Jupiter carry them out and charge their own fees; the amount shown before confirming includes both.
   - Network fees (gas) are separate.
   - [Exact current figures per network to be confirmed at launch.]
6. **Prohibited use.** No market manipulation, wash trading, scams, impersonation, infringing names or images,
   illegal content, sanctions evasion or attacks on the service. We may hide content or tokens from the website.
   We cannot change or remove anything on-chain.
7. **No warranty; limitation of liability.** The service is provided "as is". [Standard limitation clauses, as
   permitted by the governing law.]
8. **Changes.** We may update these terms. [Notice mechanism.]

## Telegram and Discord bots (added 21 December 2026)

Live text: the "Telegram and Discord bots" section of `apps/web/terms.mjs` and the "Telegram and Discord bots" tiles of
the Privacy Policy (`apps/web/wallet-policy.mjs`, shown at `#/docs/privacy`). Terms version 6, Privacy version 2.

- Elpida generates a default EVM and Solana wallet per user, can generate more, and accepts imported keys.
- Keys are sealed with `ELPIDA_BOT_WALLET_KEY` (AES-256-GCM, `apps/bots/core/keystore.mjs`), which is never stored with
  the data. The bot database is copied to the standby server and to encrypted backups (7 daily, 4 weekly, 3 monthly).
- Every action is previewed and confirmed. Key exports always need the authenticator code (2FA), from 24 hours after it is turned on. It is otherwise optional and
  advised; while it is on, withdrawals need it (26 Dec 2026).
- Users can export keys. Lost access to the Telegram or Discord account, or to the authenticator, is not recovered.
- Removing a wallet in the bot hides it and keeps its sealed key; deletion is by request.
- Stored: platform user ID, wallet addresses and labels, sealed keys, sealed authenticator secret, settings, and the
  history of launches, trades and transfers. Not stored: usernames, profiles or other messages.

## Placeholders to fill in before publishing

These appear on the live pages as written, in brackets, until replaced (`PLACEHOLDERS` in `apps/web/terms.mjs`):

| Placeholder | Where it shows |
|---|---|
| `[LEGAL ENTITY NAME]` | Terms "About these Terms"; Privacy "Records and requests" |
| `[COUNTRY OF REGISTRATION]` | Terms "About these Terms"; Privacy "Records and requests" |
| `[REGISTERED ADDRESS]` | Terms "About these Terms" |
| `[CONTACT EMAIL]` | Terms contact lines (security reports, disputes, Contact); Privacy "Records and requests" and "deletion" |

Governing law and the dispute forum are still described as "to be stated once the operating entity is formed".

**These changes must be reviewed by someone qualified before they go live.**

## Risk disclosures (plain language, shown before the first launch or trade)

- **You can lose everything you put in.** Memecoins usually have no intrinsic value, and most go to zero.
- **Prices move fast and can be manipulated.** Early buyers, bots and the creator may sell at any time.
- **Transactions are final.** A wrong address, amount or token cannot be undone.
- **Smart contract risk.** The contracts are new.
  - [Before the audit: they have not been independently audited.] [After: audited by X on date; an audit lowers risk
    but does not remove it.]
  - Bugs, oracle failures or problems in the DEXs and blockchains they rely on (Uniswap, PancakeSwap, PumpSwap,
    Chainlink, Pyth, the networks themselves) could cause losses.
- **Liquidity is locked forever.** At graduation the pool position is locked permanently. Nobody can withdraw it,
  including the creator and Elpida. That protects buyers from a rug pull of the pool, but it does not stop holders
  from selling.
- **Token details cannot be changed.** A token's name, symbol, image and links are fixed in its launch transaction.
- **Testnet is not real.** Test networks are labelled as such, and their tokens have no value.
- **Regulation may change** and may restrict access in your country.

## Questions for counsel

1. In Nigeria, under the Investments and Securities Act 2025 and SEC rules, does Elpida need registration (for example
   as a digital asset offering platform), and is the SEC's ARIP pathway appropriate?
2. Which jurisdictions to block at launch, and how (geo-blocking, attestation).
3. Entity, governing law and dispute resolution.
4. Whether the creator fee share or fee splitting creates any obligation (for example tax reporting).
5. Content moderation duties for user-uploaded names and images.
6. Review the live Terms of Use (`apps/web/terms.mjs`, shown at `#/terms` and in the entry dialog): the liability cap,
   class-action waiver, dispute forum and governing law, which places to name as restricted
   (`ELPIDA_RESTRICTED_JURISDICTIONS`), and whether click-through attestation is enough or a geo-block is needed.
7. Privacy: whether the opt-in analytics and the Docs privacy notice meet the NDPA 2023 (Nigeria), the GDPR for EU and
   UK visitors, and what a full privacy policy must add (controller identity, contact, retention, visitor rights).
8. Custody: holding users' keys in the bots may make Elpida a custodian or virtual asset service provider (for example
   under Nigeria's Investments and Securities Act 2025 and SEC digital asset rules, and elsewhere). Does it need a
   licence or registration, KYC/AML checks, or limits on who may use the bots?
9. Bots: whether "lost access cannot be recovered" and the export-on-closure wording are enforceable and fair; liability
   for a breach of the servers holding sealed keys; whether the bots should ask users to accept the Terms in the chat.
10. Discord's App Directory asks that discoverable apps suit ages 13+ and excludes "gambling-adjacent or addictive"
   content; the Terms require users to be 18+. Is a directory listing compatible with the Terms and with Discord's rules?
