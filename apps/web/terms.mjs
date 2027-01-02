// Elpida Terms of Use: the text the entry dialog asks every visitor to review, also shown at #/terms.
//
// A draft written for Elpida, to be reviewed by counsel before mainnet (docs/TERMS_AND_RISK_DRAFT.md). Places the
// operator has not decided yet (the operating entity, governing law, the dispute forum) say so plainly instead of
// naming something invented. Raise TERMS_VERSION and TERMS_UPDATED when the meaning changes: every visitor is asked to
// accept again. The restricted places come from ELPIDA_RESTRICTED_JURISDICTIONS via /api/config.
import { h } from './ui.mjs';
import { inEnglish, lang } from './i18n.mjs';

export const TERMS_VERSION = 9;
export const TERMS_UPDATED = '1 January 2027';
export const CONTACT = { x: '@elpidadotfun', xUrl: 'https://x.com/elpidadotfun', telegram: 't.me/elpidadotfun', telegramUrl: 'https://t.me/elpidadotfun' };
// Not decided yet (21 Dec 2026, the Telegram and Discord bots): shown as written until the operator fills them in. Nothing
// here is invented; docs/TERMS_AND_RISK_DRAFT.md lists them for counsel.
export const PLACEHOLDERS = Object.freeze({ entity: '[LEGAL ENTITY NAME]', country: '[COUNTRY OF REGISTRATION]', address: '[REGISTERED ADDRESS]', email: '[CONTACT EMAIL]' });

const list = names => names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`;

/**
 * The Terms as data: `notice` paragraphs (shown in capitals at the top) and numbered `sections`, each a list of
 * blocks: a string is a paragraph, { items } a bulleted list, { sub } a subheading.
 */
export function termsDocument({ mainnet = false, restricted = [] } = {}) {
  const places = (restricted ?? []).filter(Boolean);
  const contact = `by email (${PLACEHOLDERS.email}), on X (${CONTACT.x}) or Telegram (${CONTACT.telegram})`;
  // Section numbers are looked up by title, so a reference cannot point at the wrong section after an edit.
  const n = title => { const i = sections.findIndex(([t]) => t === title); if (i < 0) throw new Error(`No section ${title}`); return i + 1; };
  const sections = [
    ['About these Terms', [
      `These Terms of Use (the “Terms”) are an agreement between you and the operators of Elpida (“Elpida”, “we”, “us”). They govern your use of the website at elpida.fun, its pages, documentation, interfaces and public API, and of Elpida’s Telegram and Discord bots (the “Bots”) (together, the “Services”). Elpida is operated by ${PLACEHOLDERS.entity}, ${PLACEHOLDERS.country}, ${PLACEHOLDERS.address}. You can reach the operators ${contact}.`,
      'By choosing “Continue browsing” you confirm you have read the risk notice and these Terms. To connect a wallet, sign a message agreeing to these Terms and the Privacy Policy. By using the Bots, you agree to these Terms and the Privacy Policy. If you do not agree, do not use the Services.',
    ]],
    ['Changes to these Terms', [
      'We may change these Terms. The date at the top shows when they last changed. When a change matters, the website asks you to read and accept the Terms again before you continue. If you do not accept a change, stop using the Services.',
    ]],
    ['Not advice, not an offer', [
      'Everything on the Services, including token pages, charts, rankings, analytics, “trending” lists, creator content and our documentation, is general information only. It is not a recommendation to buy, sell or hold any token, and it is not investment, financial, legal, tax or accounting advice.',
      'Elpida is not registered, licensed or approved by any securities, commodities or financial regulator in any country. Nothing on the Services is an offer, or a solicitation of an offer, to buy or sell any security, derivative, collective investment or other financial product, and no product described on the Services is promised to be available to you or in your country. Statements about our plans may change and may never happen.',
      'You alone decide what to do with the information on the Services. Consider getting independent professional advice before you act on it.',
    ]],
    ['Who may use Elpida', [
      'You must be at least 18 years old, and old enough to enter a binding contract where you live. If you use the Services for a company or other organisation, you confirm you may bind it to these Terms. The Services are not meant for children.',
      'You may not use the Services if you are a “Restricted Person”, meaning anyone who:',
      { items: [
        ...(places.length ? [`is a citizen or resident of, located in, or using the Services from ${list(places)};`] : []),
        'is located in, resident in, or organised under the laws of a country or region subject to comprehensive sanctions or embargoes by the United Nations, the United States, the United Kingdom or the European Union, including Cuba, Iran, North Korea, and the Crimea, Donetsk and Luhansk regions of Ukraine;',
        'is named on, or owned or controlled by someone named on, a sanctions list kept by the United Nations Security Council, the United States Treasury’s Office of Foreign Assets Control, the United Kingdom, the European Union or Nigeria;',
        'is located in, or resident in, any place where using the Services would be against the law; or',
        'is otherwise barred from using the Services by any law on sanctions, export controls, anti-money laundering or counter-terrorist financing.',
      ] },
      'You confirm you are not a Restricted Person and that you will not use a VPN or any other method to hide where you are in order to use the Services.',
    ]],
    ['What Elpida is', [
      'Elpida is a website and software interface for public blockchains. It lets you browse tokens and market data, connect a wallet you control, launch a token on a bonding curve, trade tokens on their curves, follow a token as it graduates to a decentralised exchange pool whose liquidity is locked permanently, and claim creator fees that the contracts have assigned to your wallet.',
      'On the website, Elpida has no user accounts and never holds your keys, your recovery phrase or your funds: every transaction is prepared in your browser and signed by you in your own wallet. The Bots work differently. Elpida generates and holds the wallets you use in the Bots, and stores their keys encrypted on its servers; the section “Telegram and Discord bots” explains what that means for you. Once a transaction is confirmed on a blockchain, nobody, including Elpida, can reverse or change it. Smart contracts run as they are written; once deployed, Elpida cannot change how a token’s contracts behave or recover assets sent to them. The only controls Elpida keeps over the contracts are described in the next paragraph.',
      'Elpida keeps a small set of administrative controls over the launch factory only. Elpida’s treasury (a multi-signature wallet) can pause or resume new launches, limit how many launches happen per day, and decide which assets a new token may be paired with and which price feeds price them; a separate guardian wallet can pause new launches in an emergency. These controls cannot change, pause or take any token, pool, trade or balance that already exists. On Solana, Elpida’s program can be upgraded by Elpida’s upgrade authority; we publish the fingerprint (hash) of every build we deploy.',
      'Elpida publishes a read-only public API, described in Docs. You may use it under these Terms, within the rate limits we set, and you must not hide which application is using it. We may change or withdraw it at any time.',
      'We may change, add or remove any part of the Services at any time, without notice.',
    ]],
    ['Test networks and the mainnet beta', [
      (mainnet ? 'Elpida also runs on public test networks, on a separate site. ' : 'Most networks on Elpida are public test networks. ') + 'Test coins come from free faucets, and tokens on test networks, including test stablecoins and test tokenized stocks such as “tNVDAon”, have no monetary value, cannot be exchanged for money and are not real shares or securities. Test assets are not issued, endorsed or backed by any company whose name or ticker they resemble.',
      mainnet ? 'Networks marked “mainnet” use real funds. Their contracts are new, and some features (for example the trader airdrop) may stay switched off at first. Use only amounts you can afford to lose completely.' : 'No network on Elpida currently uses real funds. If a mainnet opens, these Terms will be updated and you will be asked to accept them again.',
    ]],
    ['Tokens and what you submit', [
      'Anyone can launch a token on Elpida. We do not review, approve, endorse or guarantee any token, creator, name, image, link or claim, and a token appearing on the Services is not a recommendation. Token names and images may imitate other projects, brands or people; that does not mean those parties are involved.',
      'When you launch a token, you provide its name, symbol, image, description and links (your “Submission”). You confirm that your Submission is accurate, is yours to use, does not infringe anyone’s copyright, trademark, privacy or other rights, does not impersonate anyone, and is not unlawful, hateful, sexually explicit, harassing or misleading.',
      'A Submission is written into the launch transaction and stored on a blockchain and in public storage such as IPFS. It is permanent and public: nobody, including Elpida, can edit or delete it there. We may hide any token or Submission from the Services at any time, for any reason.',
      'A creator may send the creator’s share of fees to one wallet, split it between several wallets, or reserve parts of it for an X account or a website. These choices are fixed in contracts at launch and nobody, including Elpida and the creator, can change them afterwards. A share reserved for an X account or a website is paid only to a wallet whose owner has proved control of that account or website through the Services; until then it stays in its contract under the contract’s rules. Elpida does not decide who owns an account or website beyond those checks.',
      'You allow Elpida to display, copy and process your Submission, without payment, to run, show and improve the Services.',
    ]],
    ['Fees', [
      'Launching a token costs a launch fee, and trades on a bonding curve pay a trading fee, at the rates shown on the Services when you act. Creators may also set a token tax at launch where a network supports it. Part of these fees goes to Elpida and part to the wallets the creator chose. The split for each token is fixed in its contracts at launch.',
      'The contracts split each trading fee into fixed shares: 50% to a traders’ airdrop pool, 30% to the creator’s wallet or wallets and 20% to Elpida’s treasury. The creator’s share can be collected by anyone and is only ever paid to the creator’s chosen wallets.',
      'Paying with USDC from a Solana wallet, or turning tokens or a network’s coin back into that USDC (“Cash Trades”), on the website or through the Bots, costs an Elpida fee of 1% of the trade, in addition to the fees above. Relay and Jupiter, third-party services, carry out Cash Trades between networks and on Solana and charge their own fees. Both are included in the amount shown before you confirm.',
      { sub: 'Platform mechanisms' },
      'Trader airdrops, payouts in stablecoins and any similar distribution (“Platform Mechanisms”) are carried out by services Elpida runs, on a schedule and under rules we describe on the Services, using Elpida’s own wallets to pay network fees. We may pause, delay, change or end any Platform Mechanism at any time and for any reason, including when network fees or price data make it uneconomic or unsafe, and a distribution may wait until those services have the funds for network fees. Platform Mechanisms are not promises, not a return on any investment and not an obligation Elpida owes you; they create no account, balance or claim in your favour, and they may produce nothing. An amount is yours only once it reaches your wallet on chain.',
      'Network fees (gas) go to the blockchain, not to Elpida. Fees are not refundable once a transaction is submitted, even if it fails. You are responsible for any taxes on your activity.',
    ]],
    ['Tokenized stock pairs', [
      'On some networks a token can be paired with a tokenized stock or exchange-traded fund instead of the network’s coin or a stablecoin, for example a token issued by Ondo Global Markets (a “Tokenized Stock”). This section applies whenever you launch, buy, sell or hold a token paired with a Tokenized Stock, or acquire or use a Tokenized Stock through the Services.',
      { sub: 'Not for US persons' },
      'Tokenized Stock pairs are not offered to, and may not be used by, US Persons. A “US Person” is anyone who is a citizen or resident of the United States, is located in the United States, or acts for or on behalf of such a person, and any company, partnership, trust or other entity organised, incorporated or established in the United States. They are also not available to Restricted Persons (section 4), to anyone the issuer’s own eligibility rules exclude, or to anyone in a place where the issuer does not offer the Tokenized Stock or where holding it would be unlawful. For Ondo Global Markets those rules currently exclude, among others, persons in Canada and in several sanctioned countries, and allow persons in the United Kingdom, the European Economic Area, Switzerland, Brazil, Hong Kong, Malaysia and Singapore only if they qualify as professional or qualified investors; the issuer’s published rules prevail and may change. By using a Tokenized Stock pair you confirm that none of this applies to you and that you are allowed to hold that Tokenized Stock under the issuer’s terms and the law that applies to you.',
      { sub: 'No affiliation' },
      'Elpida is independent. It is not affiliated with, endorsed, sponsored or approved by Ondo Global Markets, Ondo Finance or any other issuer of a Tokenized Stock, or by any company, fund or index whose shares or name a Tokenized Stock refers to. Their names and tickers appear on the Services only to identify the assets. Elpida does not issue, sell, redeem or custody Tokenized Stocks and is not a broker, dealer or investment adviser. You get Tokenized Stocks from third parties, on their terms and at your own responsibility.',
      { sub: 'What a Tokenized Stock is not' },
      'A Tokenized Stock is a token issued by a third party under its own terms. Holding one, or a token paired with one, does not make you a shareholder of the underlying company or fund and does not by itself give you voting rights, dividends or any claim against that company or fund. Read the issuer’s terms and disclosures before you acquire a Tokenized Stock; they, not Elpida, set what the token represents and who may hold it.',
      { sub: 'Risks particular to Tokenized Stocks' },
      { items: [
        'The issuer can pause, freeze, block or reverse transfers, change or end the token, redeem it, or take tokens back, including tokens held in a token’s curve, its locked pool or any other contract. If that happens, a pool may become impossible to trade or to graduate, and you may lose what you put in.',
        'Corporate actions such as splits, dividends and mergers can change how many tokens represent one share. Price feeds may pause during such events and while markets are closed.',
        'Tokenized Stock prices come from third-party price feeds (for example Chainlink or Pyth) and follow markets that trade only part of the week. A price can be out of date, paused or wrong; launches paired with a Tokenized Stock may be refused while its price is unavailable.',
        'The issuer’s solvency, custody of the underlying assets, regulatory status and ability to redeem are outside Elpida’s control and are not reflected in any price shown on the Services.',
        'On Solana, a token paired with a Tokenized Stock graduates into a pool run by Elpida’s program rather than a third-party exchange, because those exchanges do not accept such tokens. Its liquidity is locked there permanently and it can be traded only through that pool.',
      ] },
    ]],
    ['Telegram and Discord bots', [
      'The Bots let you use Elpida from Telegram or Discord: launch tokens on Elpida on Base, BNB Chain, Ethereum, Robinhood Chain, Arbitrum One, HyperEVM, Elysium and Solana, and buy, sell, send, burn and lock tokens, and split funds across your wallets or gather them into one, using wallets the Bots manage for you (“Bot Wallets”).',
      { sub: 'Elpida holds your Bot Wallets' },
      { items: [
        'When you start, Elpida generates a default EVM wallet and a default Solana wallet for you. You can generate more, or import a wallet by sending its private key.',
        'Elpida stores the private key of every Bot Wallet on its servers, encrypted with a separate key that is not stored with the data, and uses it to sign the transactions you confirm. A Bot Wallet is therefore not a wallet only you control: anyone who obtained both the encrypted keys and that separate key, for example through a breach of our servers or service providers, could take what it holds.',
        'Only import a key you are happy for Elpida to hold. Importing a key does not remove it from anywhere else it is kept.',
        'Bot Wallets are not bank accounts or deposits. They are not insured, earn no interest, and are not covered by any deposit or investor protection scheme. Elpida is not a bank, broker, exchange or payment service.',
        'Keep in your Bot Wallets only what you need for what you are doing, and move the rest to a wallet you control.',
      ] },
      { sub: 'Every action is shown before it is sent' },
      'The Bots show each launch, trade, transfer, burn and lock for review, and send it only after you confirm. Read the review before you confirm: once a transaction is sent, nobody, including Elpida, can cancel or reverse it. Launches and trades through the Bots pay the same fees as on the website (see “Fees”), and network fees are paid from your Bot Wallet.',
      { sub: 'Exporting your keys' },
      'You can show the private key of any of your Bot Wallets with the export command, after turning on an authenticator code (2FA) and entering it, and use it in another wallet. For safety, exports start 24 hours after 2FA is turned on, and that wait starts again each time it is turned on or moved. Anyone who sees an exported key can take everything in that wallet, so keep it private.',
      { sub: 'Lost access cannot be recovered' },
      'Your Bot Wallets are tied to your Telegram or Discord account. Exporting a key always needs an authenticator code (2FA). For everything else 2FA is optional and strongly recommended: while it is on, withdrawals need it; while it is off, anyone who can use your account there can withdraw what your Bot Wallets hold, or turn on 2FA themselves and, 24 hours later, export the keys. If you lose access to that account or to your authenticator, Elpida does not restore your access and does not move funds for you or to anyone else. Export your keys and keep them safe while you still have access.',
      { sub: 'High risk, no advice, your responsibility' },
      'Trading memecoins is extremely risky: most lose most or all of their value, and you can lose everything you put in. Nothing the Bots show, including prices, balances, profit figures and token lists, is investment, financial, legal or tax advice. You alone decide what to launch, buy, sell, send, burn or lock, and you are responsible for those actions, for the tokens you launch and for complying with the law that applies to you. The sections “Who may use Elpida”, “Tokens and what you submit” and “What you must not do” apply to the Bots as they do to the website.',
      { sub: 'Changes and availability' },
      'We may change, pause or end the Bots, or any of their features, at any time. If we end the Bots, or your access to them, we will tell you how to export the keys of your Bot Wallets where the law and the safety of other users allow. Telegram and Discord are run by other companies under their own terms; if either is unavailable, or ends your account there, the Bots may not work for you.',
    ]],
    ['Risks you accept', [
      'Using Elpida carries serious risks, including these:',
      { items: [
        'Token prices are extremely volatile. Most tokens lose most or all of their value, and liquidity can disappear.',
        'Smart contracts, including Elpida’s, can contain bugs or be exploited.',
        'Other people can trade ahead of you or around your transaction (front-running, sandwiching and other forms of MEV), and prices can move between the moment you see a quote and the moment your transaction confirms.',
        'A curve may complete without graduating straight away, and graduation can be delayed or blocked by other traders or by network conditions.',
        'Price feeds, RPC providers, indexers, wallets, bridges and exchanges can fail, lag or show wrong data. The blockchain is the record; what the Services display may be out of date or incorrect.',
        'If someone gets your recovery phrase, keys or device, they can take your assets. Elpida cannot recover them.',
        'Bot Wallets are held by Elpida (see “Telegram and Discord bots”). A breach of Elpida’s servers or providers, a fault in the Bots, or someone taking over your Telegram or Discord account (and your authenticator, if you turned one on) could lead to the loss of what they hold.',
        'Laws and regulations on digital assets change and may restrict or end your ability to use the Services or hold certain tokens.',
      ] },
      'You use the Services entirely at your own risk and are responsible for checking every transaction your wallet asks you to sign.',
    ]],
    ['Services run by others', [
      'The Services depend on products run by other people, including blockchains and their validators, wallets, RPC providers, decentralised exchanges (such as Uniswap, Raydium and PumpSwap), price oracles, IPFS pinning, hosting, content delivery and security providers. They have their own terms and privacy policies, and we do not control them or answer for them. Links to other websites are for convenience only.',
    ]],
    ['What you must not do', [
      'You agree not to use the Services, or try to:',
      { items: [
        'break any law, or defraud, deceive or harm anyone;',
        'manipulate markets, including wash trading, spoofing, coordinated pump-and-dump schemes, or launching a token to mislead buyers;',
        'impersonate any person, project or company, or publish content you do not have the right to use;',
        'scrape, crawl or overload the Services other than through the public endpoints we document, or interfere with, attack or disrupt the Services, their servers or networks;',
        'exploit a bug or vulnerability instead of reporting it to us;',
        'get around any restriction we place on access, including a block on where you are.',
      ] },
      `If you find a security problem, please tell us privately ${contact} and give us reasonable time to fix it before making it public.`,
    ]],
    ['Ending or limiting access', [
      'We may restrict, suspend or end your access to all or part of the Services, hide tokens or Submissions, or block network addresses, at any time and for any reason, including a suspected breach of these Terms or a legal risk. This only affects the website, Bots and interfaces we run; it cannot change the contracts on chain. For the Bots, the section “Telegram and Discord bots” says how you can export your keys. Everything in these Terms that by its nature should outlast your access, including the sections on advice, Submissions, fees, risks, warranties, liability and disputes, continues to apply after your access ends.',
    ]],
    ['No warranties', [
      'THE SERVICES ARE PROVIDED “AS IS” AND “AS AVAILABLE”. TO THE FULLEST EXTENT THE LAW ALLOWS, ELPIDA AND ITS OPERATORS, CONTRIBUTORS AND SERVICE PROVIDERS GIVE NO WARRANTIES OF ANY KIND, WHETHER EXPRESS, IMPLIED OR STATUTORY, INCLUDING WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, TITLE AND NON-INFRINGEMENT. WE DO NOT WARRANT THAT THE SERVICES OR ANY SMART CONTRACT WILL BE AVAILABLE, SECURE, ACCURATE, FREE OF ERRORS OR HARMFUL CODE, OR THAT ANY DEFECT WILL BE FIXED.',
      'We are not responsible for loss caused by attacks on your device, browser, wallet or connection, such as malware, phishing, fake websites imitating Elpida or interception of your traffic. Always check that you are on elpida.fun and read what your wallet asks you to sign.',
      'Nothing in these Terms removes any right that the law where you live does not allow to be removed.',
    ]],
    ['Limits on our liability', [
      'TO THE FULLEST EXTENT THE LAW ALLOWS, ELPIDA AND ITS OPERATORS, CONTRIBUTORS AND SERVICE PROVIDERS ARE NOT LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL OR PUNITIVE DAMAGES, OR FOR ANY LOSS OF PROFITS, REVENUE, DATA, DIGITAL ASSETS OR GOODWILL, ARISING FROM OR RELATED TO THE SERVICES, ANY SMART CONTRACT, ANY TOKEN OR ANY THIRD PARTY, HOWEVER CAUSED, EVEN IF FORESEEABLE.',
      'TO THE FULLEST EXTENT THE LAW ALLOWS, OUR TOTAL LIABILITY TO YOU FOR ALL CLAIMS IS LIMITED TO THE GREATER OF ONE HUNDRED US DOLLARS (US$100) OR THE FEES YOU PAID TO ELPIDA IN THE SIX MONTHS BEFORE THE EVENT GIVING RISE TO THE CLAIM.',
      'These limits do not apply to liability that cannot be limited by law, such as liability for fraud.',
    ]],
    ['Your responsibility to us', [
      'You agree to compensate Elpida and its operators for any claim, loss or cost (including reasonable legal fees) that arises from your breach of these Terms, your Submissions, your misuse of the Services or your breach of any law or anyone else’s rights.',
    ]],
    ['Disputes', [
      `Before starting any formal claim, you agree to contact us ${contact} with a description of the problem and any wallet address or transaction involved, and to give us 60 days to try to resolve it.`,
      'To the fullest extent the law allows, any claim must be brought by you individually and not as a plaintiff or member of a class, group or representative action, and you give up any right to a jury trial.',
      'If we make a material change to this section, the website will show you the new Terms to accept before you continue to use the Services.',
      'The forum and rules for resolving disputes that cannot be settled informally will be stated here once Elpida’s operating entity is formed. Any claim must be started within one year after you knew, or should have known, of the facts behind it, unless the law requires a longer period.',
    ]],
    ['Governing law', [
      'The law governing these Terms will be stated here once Elpida’s operating entity is formed. Until then, these Terms apply as written, subject to any rights the law of your country gives you that cannot be waived.',
    ]],
    ['Our name and content', [
      'The Elpida name, logo, design and website content belong to Elpida. You may view and share pages of the Services for your own non-commercial use. You may not use our name or logo in a way that suggests we endorse you or your token. Tokens, images and other Submissions belong to the people who made them.',
    ]],
    ['Privacy', [
      'The Privacy Policy in Docs explains what we collect. We record signed wallet agreements and profile changes separately from optional analytics. Wallet addresses, usernames, follows and on-chain activity are public. For the Bots we also store your Telegram or Discord user ID, your Bot Wallets’ addresses and encrypted keys, and the history of what you did through the Bots; the Privacy Policy explains how long, and how to ask for deletion.',
    ]],
    ['General', [
      'If any part of these Terms cannot be enforced, the rest still applies. If we do not enforce a right, we have not given it up. You may not transfer your rights under these Terms; we may transfer ours, for example to the entity that will operate Elpida. These Terms are the whole agreement between you and Elpida about the Services. They are written in English, and the English text prevails over any translation. We are not responsible for delays or failures caused by events outside our reasonable control.',
    ]],
    ['Contact', [
      `Questions about these Terms or the Services: ${contact}.`,
    ]],
  ];
  const notice = [
    `Elpida is experimental software. ${mainnet ? 'Networks marked mainnet use real funds; every other network is a test network whose tokens have no monetary value.' : 'Elpida runs on public test networks and a local simulation, where tokens have no monetary value.'}${mainnet ? ' You can lose everything you put in.' : ''} Please read sections ${n('Test networks and the mainnet beta')} and ${n('Risks you accept')} carefully.`,
    `Elpida is not registered, licensed or approved by any financial regulator. Nothing on the website is an offer to sell or a solicitation to buy any security, derivative or other financial product, and nothing on it is investment, financial, legal or tax advice. Please read section ${n('Not advice, not an offer')} carefully.`,
    `In the Telegram and Discord bots, Elpida holds your wallets’ keys (encrypted on its servers). You can export them, starting 24 hours after you turn on 2FA, but lost access to your account or authenticator cannot be recovered. Please read section ${n('Telegram and Discord bots')} before using the Bots.`,
    `Tokenized stock pairs are not available to US Persons, and Elpida is not affiliated with Ondo or any other issuer. Please read section ${n('Tokenized stock pairs')} before using them.`,
    `These Terms limit Elpida’s liability and require disputes to be raised individually, not as a class or group. Please read sections ${n('No warranties')} to ${n('Disputes')} carefully.`,
  ];
  return { title: 'Elpida Terms of Use', updated: TERMS_UPDATED, version: TERMS_VERSION, notice, sections };
}

/** The Terms as DOM, for the entry dialog and the #/terms page. */
export function renderTermsBody(doc) {
  return [
    ...doc.notice.map(text => h('p.tm-notice', text)),
    ...doc.sections.map(([title, blocks], i) => h('section.tm-section', { id: `terms-${i + 1}` },
      h('h3', `${i + 1}. ${title}`),
      blocks.map(block => typeof block === 'string' ? h('p', block) : block.items ? h('ul', block.items.map(item => h('li', item))) : h('h4', block.sub)))),
  ];
}

/** The #/terms page. */
export function renderTermsPage(ctx) {
  const doc = termsDocument({ mainnet: ctx.config?.siteMode === 'mainnet' || !!ctx.config?.solana?.mainnet, restricted: ctx.config?.consent?.restricted });
  return h('article.tm-page.tk-card',
    h('header.tm-page-head', h('h1', doc.title), h('p.muted', `Last updated: ${doc.updated}`),
      // The Terms stay in English in every language (23 December 2026).
      lang !== 'en' ? h('p.tm-notice', 'The Terms of Use are in English, and the English version is the one that applies.') : null),
    h('div.tm-body', inEnglish(() => renderTermsBody(doc))),
    h('p.tm-page-foot.muted', 'Also see ', h('a', { href: '#/docs/risk' }, 'Risk disclaimer'), ' and ', h('a', { href: '#/docs/privacy' }, 'Privacy and cookies'), '.'));
}
