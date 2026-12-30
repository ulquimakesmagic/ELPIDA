// /guide (Ulquiorra, 29 Dec 2026: "a /guide command to guide user on every part of the bot and also showing that blue buy
// is usdc and green is native chain"). A list of topics, one short page each, with Previous and Next to read it through.
// - Amounts, limits, fees and tiers are read from the code that applies them, so a page cannot fall behind them.
// - The colour page shows example buttons in the real colours. A tap explains the button; it never trades.
// - Pages differ slightly on Discord, where cards have buttons instead of links and the bot cannot message first.
// - A change to a screen described here needs its page changed too.
import { chainIcon } from './icons.mjs';
import { defaultsOf, MAX_SLIPPAGE_BPS, MIN_SLIPPAGE_BPS, presetText } from './amounts.mjs';
import { ELPIDA_BOT_FEE_BPS, OUTSIDE_FEE_BPS } from './any-token.mjs';
import { SWAP_FEE_BPS } from './swap.mjs';
import { DEFAULT_SLIPPAGE_BPS } from './evm-trade.mjs';
import { MIN_CLAIM } from './rewards.mjs';
import { MAX_ALERTS_PER_USER } from './alerts.mjs';
import { MAX_ORDERS_PER_USER, ORDER_CHECK_MS } from './orders.mjs';
import { LIVE_EVERY_MS, LIVE_FOR_MS } from './position.mjs';
import { MAX_PROFILES } from './profiles.mjs';
import { MAX_WALLETS_PER_KIND } from './wallets.mjs';
import { MAX_BACKGROUND_BYTES } from './pnl-card.mjs';
import { SOL_SUGGESTED } from './cash.mjs';
import { V2 } from '../../../packages/core/v2-economics.mjs';
import { fmt } from './evm-launch.mjs';

const pct = bps => `${bps / 100}%`;
const list = a => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`);
const amounts = (side, coin) => list(defaultsOf(side, coin).map(v => presetText(v, coin)));

/**
 * The topics in reading order: { key, label, icon, lines(c), open(c) }. `c` is what this server and front-end offer
 * (guideContext). `open`: buttons to the screens a page is about.
 */
export const GUIDE = Object.freeze([
  { key: 'start', label: 'Get started', icon: 'sprout', lines: c => [
    'You already have two wallets: one for EVM networks and one for Solana.', '',
    '1. **Deposit.** Send coins to your wallet on the network you want to trade on.',
    '2. **Open a token.** Paste its address in this chat. Its trade card opens.',
    '3. **Tap an amount** to buy, read the review, then tap **Confirm**.', '',
    'Nothing is bought, sold or sent before you confirm. A review is valid for 2 minutes.', '',
    `{e:chains} **Networks:** ${list(c.networks)}`],
  open: () => [{ label: 'Deposit', data: 'go:deposit', icon: 'deposit' }, { label: 'Networks', data: 'go:chains', icon: 'chains' }] },

  { key: 'colours', label: 'Button colours', icon: 'eye', lines: c => [
    'The colour of a button on a trade card tells you what it spends or brings back.', '',
    '{e:buy} **Green buys with the network\'s own coin:**', ...c.coins.map(x => `${x.icons} ${x.symbol} on ${list(x.on)}`), '',
    ...(c.cash ? [`{e:usdc} **Blue buys with dollars:** your USDC cash${c.usdg ? `, or {e:usdg} USDG on ${c.usdg}` : ''}`, ''] : []),
    '{e:sell} **Red sells.** The first red row, starting with "Sell", brings back the network\'s coin.',
    ...(c.cash ? [`The red row with the {e:usdc}${c.usdg ? ' or {e:usdg}' : ''} icon brings back dollars.`] : []), '',
    'Tap an example to read more. These never trade.'],
  open: c => [{ label: `Buy with ${c.coin}`, data: 'gd:colours:buy', style: 'success' }, ...(c.cash ? [{ label: 'Buy with USDC', data: 'gd:colours:cashbuy', icon: 'usdc', style: 'primary' }] : []),
    { label: `Sell for ${c.coin}`, data: 'gd:colours:sell', style: 'danger' }, ...(c.cash ? [{ label: 'Sell for USDC', data: 'gd:colours:cashsell', icon: 'usdc', style: 'danger' }] : [])] },

  { key: 'card', label: 'Trade card', icon: 'swap', lines: c => [
    'Paste any token address, EVM or Solana, and its card opens.', '',
    '{e:mcap} **Top:** market cap, liquidity, price, how much one coin buys, and the price impact of that buy',
    '{e:positions} **Your position:** what you hold, your average entry and your PnL, once you have bought',
    `{e:wallets} **Balances:** your coin on that network${c.cash ? ', and your dollars' : ''}`, '',
    '**Active** and **Wallet** choose the profile and the wallets the card trades with. **Chart** opens the price chart.', '',
    c.tg ? 'Four links sit at the bottom of the card:' : 'More buttons on the card:',
    ...(c.tg ? ['{e:bell} **Alert:** get a message at a market cap or price move'] : []),
    '{e:link} **Share:** your referral link to this token',
    '{e:info} **Info:** holders, dev, honeypot check, burned liquidity, all-time high and more, where known',
    ...(c.tg ? ['{e:menu} **Menu:** back to Home', '', `A card updates itself every ${LIVE_EVERY_MS / 1000} seconds for ${LIVE_FOR_MS / 3_600_000} hours. After that, tap **Refresh**.`] : ['', 'Tap **Refresh** for the latest numbers.'])] },

  { key: 'trade', label: 'Buy and sell', icon: 'buy', lines: c => [
    `Tap an amount on the card, or **X ${c.coin}**${c.cash ? ' or **$X**' : ''} to type your own.`, '',
    '{e:edit} **You can type:**', `A percent: \`25%\``, `An amount: \`0.2 ${c.coin}\`${c.cash ? ' or `$30`' : ''}`, '',
    `{e:sell} **Selling:** "1 ${c.coin}" sells enough of the token to bring back about 1 ${c.coin}. To sell everything, type \`100%\`.`, '',
    `{e:chart} **Slippage** is how far the price may move before a trade stops. It is ${pct(DEFAULT_SLIPPAGE_BPS)} until you change it in Settings.`, '',
    `{e:wallets} **Several wallets:** tap **Wallet** on the card and tick the ones to use. A buy can split the amount between them or spend the same from each.${c.cash ? ' The dollar buttons always use your default wallet.' : ''}`, '',
    '{e:warning} Low liquidity means a trade can move the price a lot. The card warns you.'],
  open: () => [{ label: 'Buy', data: 'go:buy', icon: 'buy', style: 'success' }, { label: 'Sell', data: 'go:sell', icon: 'sell', style: 'danger' }] },

  { key: 'cash', label: 'Cash', icon: 'usdc', when: c => c.cash, lines: c => [
    'Cash is the USDC in your default Solana wallet. It buys tokens on other networks too, so you don\'t need each network\'s coin first.', '',
    '{e:deposit} **Add cash:** send USDC on Solana to your Solana address.',
    `{e:fuel} **Keep about ${fmt(SOL_SUGGESTED, 9)} SOL** there for network fees.`,
    '{e:usdc} **Spend it** with the blue buttons on a token card. The red dollar row sells back into it.',
    '{e:bridge} **Dollars on other networks** can be moved into cash from the Cash screen.',
    '{e:launch} **Launching?** If a wallet is short of the network\'s coin, the review can offer **Pay from cash**.', '',
    ...(c.usdg ? [`{e:usdg} On ${c.usdg} the blue buttons spend USDG from your EVM wallet instead.`] : []),
    'If cash can\'t reach a network, its cards have no dollar buttons.'],
  open: () => [{ label: 'Cash', data: 'cash', icon: 'usdc', style: 'primary' }] },

  { key: 'orders', label: 'TP / SL', icon: 'chart', lines: () => [
    'Orders sell for you when the price gets to your level. Tap **TP / SL** on the card of a token you hold.', '',
    '{e:up} **Take profit** sells when the price rises by your level.',
    '{e:down} **Stop loss** sells when it falls by your level.',
    '{e:chart} **Trailing stop** follows the highest price and sells when it falls by your level from there.', '',
    'Pick the level and how much to sell, then confirm once. The sale then runs without asking again.', '',
    `Prices are checked about every ${ORDER_CHECK_MS / 1000} seconds, so a fast move can sell below your level. Orders cover your default wallet and sell for the network's coin. You can have ${MAX_ORDERS_PER_USER} at a time.`],
  open: () => [{ label: 'My orders', data: 'orders', icon: 'history' }] },

  { key: 'alerts', label: 'Alerts', icon: 'bell', when: c => c.tg, lines: () => [
    'You\'ll be alerted here in Telegram. An alert never buys or sells.', '',
    '**Alerts you set:** tap **Alert** on any token card, even if you don\'t hold the token.',
    '{e:mcap} At a market cap, like `500k`', '{e:chart} At a price move, like `+30` or `-15`', '{e:verified} When its DEX is paid, or when it migrates from its launchpad', '',
    '**Automatic, for tokens you bought here and still hold:**',
    '{e:trophy} Milestones: +25%, +50%, 2x, 5x, 10x and up', '{e:verified} DEX paid and migration', '',
    `You can have ${MAX_ALERTS_PER_USER} alerts. In /alerts, set each kind of message to **On**, **Silent** or **Off**. Orders, tier changes and announcements can be Silent but not Off.`],
  open: () => [{ label: 'Alert settings', data: 'go:alerts', icon: 'bell' }] },

  { key: 'pnl', label: 'Positions, PnL', icon: 'pnl', lines: c => [
    '{e:positions} **Positions:** what you hold now, its value and its PnL. Tap a token to open its card.',
    `{e:history} **${c.tg ? '/trades' : 'Trades'}:** every position you took here, open and closed.`,
    '{e:volume} **/stats:** your volume, buys, sells and PnL for 24 hours, 7 days, 30 days and all time.', '',
    '{e:pnl} **PnL card:** a 4K picture to share. The button shows on a token\'s card once you have bought it, and the card comes by itself when you sell out.', '',
    'On the picture you can change the artwork, the shape and whether your name shows. Two videos are there too:',
    '{e:chart} **Trade replay** plays your trade on the token\'s real price.', '{e:live} **Video edit** cuts your result to artwork.',
    ...(c.tg ? [`{e:image} **Upload art** puts your own photo or clip behind them, up to ${MAX_BACKGROUND_BYTES / 1024 / 1024} MB.`] : []), '',
    'PnL counts trades made in this bot. Tokens sent in or out are not profit or loss.'],
  open: () => [{ label: 'Positions', data: 'go:positions', icon: 'positions' }, { label: 'Trades', data: 'go:trades', icon: 'history' }, { label: 'Stats', data: 'go:stats', icon: 'volume' }] },

  { key: 'find', label: 'Find tokens', icon: 'search', lines: c => [
    'These lists cover tokens launched on Elpida.', '',
    '{e:trending} **Trending:** the most traded', '{e:runners} **Runners:** the fastest rising',
    `{e:search} **Search:** by ticker, name or address${c.tg ? ', like `/s hope`' : ''}`, '',
    'Trending and Runners cover 5 minutes to 24 hours and can show one network. Tap a green ticker to buy it.', '',
    'For any other token, paste its address.'],
  open: () => [{ label: 'Trending', data: 'mk:t:1h:all', icon: 'trending' }, { label: 'Runners', data: 'mk:r:1h:all', icon: 'runners' }, { label: 'Search', data: 'go:search', icon: 'search' }] },

  { key: 'launch', label: 'Launch a token', icon: 'launch', lines: c => [
    'Launch your own token from this chat. You\'ll be asked for:', '',
    '{e:chains} The network and the starting market cap', '{e:edit} A name, a ticker and a logo', '{e:description} A description and links, if you want them',
    `{e:fee} The trading fee, from 1% to ${pct(V2.maxFeeBps)} (set for you on Solana)`,
    '{e:buy} Your first buy: optional on Solana, required elsewhere and at most 3% of the supply', '',
    'The review shows the launch fee and the full cost before you confirm. Token details can\'t be changed after launch.', '',
    '{e:gift} You earn a 30% creator share of the trading fee, claimed on the token\'s page.', '',
    `**${c.tg ? '/launches' : 'Launches'}** lists your tokens. For Elpida tokens on EVM networks, **/burn** destroys tokens for good and **/lock** locks them until a date.`],
  open: () => [{ label: 'Launch', data: 'go:launch', icon: 'launch', style: 'success' }, { label: 'My launches', data: 'go:launches', icon: 'history' }] },

  { key: 'move', label: 'Move funds', icon: 'send', lines: () => [
    '{e:deposit} **Deposit:** your addresses. The EVM one is the same on every EVM network.',
    '{e:withdraw} **Withdraw:** send a coin or token to an outside address.',
    '{e:send} **Send:** send a coin or token to someone by their Telegram @username. They must have opened this bot.',
    '{e:swap} **Swap:** change any coin or token into another, on the same network or a different one.',
    '{e:split} **Split:** send the same amount from one wallet to several of yours.',
    '{e:consolidate} **Consolidate:** gather a coin or token from your wallets into one.', '',
    'Network fees are paid in the network\'s own coin, so keep a little of it in each wallet you use.', '',
    '{e:warning} Check the address and the network before you confirm. A transfer can\'t be undone.'],
  open: () => [{ label: 'Withdraw', data: 'go:withdraw', icon: 'withdraw' }, { label: 'Send', data: 'go:send', icon: 'send' }, { label: 'Swap', data: 'go:swap', icon: 'swap' }] },

  { key: 'wallets', label: 'Wallets', icon: 'wallets', lines: c => [
    `You can keep ${MAX_WALLETS_PER_KIND} EVM and ${MAX_WALLETS_PER_KIND} Solana wallets. In **Wallets** you can:`, '',
    '{e:generate} Make new ones, up to 10 at a time', '{e:import} Import one you already have',
    '{e:star} Set the default, the one used unless you pick another', '{e:key} Export a private key (needs 2FA)', '{e:trash} Remove one from your list. Export its key first.', '',
    `{e:user} **Profiles** are named sets of wallets, like one for each strategy. Each has its own positions and PnL. Tap **Active** on a token card${c.tg ? ', or send /profiles,' : ''} to make or switch one. You can have ${MAX_PROFILES}.`],
  open: () => [{ label: 'Wallets', data: 'wal', icon: 'wallets' }, { label: 'Profiles', data: 'prf', icon: 'user' }] },

  { key: 'rewards', label: 'Rewards', icon: 'gem', lines: c => [
    'You earn part of Elpida\'s bot fee back on every trade.', '',
    '{e:gift} **Cashback:** from your own trades', '{e:link} **Referral:** from trades by people who joined with your link', '',
    ...c.tiers.map(t => `{e:tier${t.key}} **${t.name}**${t.minUsd ? ` from $${t.minUsd.toLocaleString('en-US')} traded` : ''}: ${pct(t.cashBps)} cashback, ${pct(t.refBps)} referral`), '',
    `Tap **Claim** in Rewards to send it to your wallet. Claims start at ${list(c.rewardCoins.map(s => (s === 'USDC' ? `$${MIN_CLAIM.USDC} of USDC` : `${MIN_CLAIM[s] ?? MIN_CLAIM.ETH} ${s}`)))}.`, '',
    'A referral counts for someone new to the bot. Your link is in Rewards, and **Share** on a token card makes one that opens that token.'],
  open: () => [{ label: 'Rewards', data: 'rw', icon: 'gem', style: 'primary' }, { label: 'Referred', data: 'rwl:0', icon: 'user' }] },

  { key: 'fees', label: 'Fees', icon: 'fee', lines: c => [
    `{e:swap} **Trades:** ${pct(OUTSIDE_FEE_BPS)}. ${ELPIDA_BOT_FEE_BPS === OUTSIDE_FEE_BPS ? 'It is the same on every token.' : `Tokens launched on Elpida: ${pct(ELPIDA_BOT_FEE_BPS)}.`}`,
    '{e:verified} **Tokens launched on Elpida** also have their own trading fee, set at launch.',
    `{e:bridge} **Swap:** ${pct(SWAP_FEE_BPS)}`,
    ...(c.cash ? [`{e:usdc} **Move rewards to cash:** ${pct(ELPIDA_BOT_FEE_BPS)}`] : []),
    '{e:launch} **Launch:** a launch fee, shown in the review',
    '{e:send} **Withdraw, Send, Split and Consolidate:** no Elpida fee', '',
    '{e:fuel} The network\'s own fee applies to every transaction. Trades between networks also carry the bridge\'s cost.', '',
    '{e:gift} Part of Elpida\'s trade fee comes back to you as cashback. See Rewards.'],
  open: () => [{ label: 'Rewards', data: 'rw', icon: 'gem' }] },

  { key: 'settings', label: 'Settings', icon: 'settings', lines: c => [
    'Open **Settings** from Home.', '',
    `{e:chart} **Slippage:** ${pct(DEFAULT_SLIPPAGE_BPS)} to start with, or your own from ${pct(MIN_SLIPPAGE_BPS)} to ${pct(MAX_SLIPPAGE_BPS)}. A high one can fill at a much worse price.`,
    `{e:edit} **Buy and sell buttons:** your own amounts for each coin. Buys start at ${amounts('buy', c.coin)}, sells at ${amounts('sell', c.coin)}${c.cash ? `, and cash at ${amounts('buy', 'USD')}` : ''}. You can use percents too, like \`25%\`.`,
    '{e:pnl} **PnL cards:** how your cards look', '{e:shield} **2FA:** a code from an authenticator app',
    ...(c.tg ? ['', '{e:bell} Message sounds are in /alerts.'] : [])],
  open: () => [{ label: 'Settings', data: 'go:settings', icon: 'settings' }] },

  { key: 'safety', label: 'Safety and 2FA', icon: 'shield', lines: () => [
    '{e:lock} **Elpida holds the keys to these wallets for you.** Keep only what you need here.', '',
    '{e:shield} **Turn on 2FA.** Withdrawals and sends then need a 6-digit code from your authenticator app.',
    '{e:key} **Exporting a key** always needs 2FA, and is locked for the first 24 hours after you turn it on.', '',
    '{e:warning} **Never share** a private key or a 2FA code. Elpida support will never ask for them.',
    '{e:warning} **Any token can lose its value.** A clean Info page is not a promise: an owner who keeps control can change a token later.', '',
    'If something looks wrong, contact Support from Home.'],
  open: () => [{ label: '2FA', data: 'go:2fa', icon: 'shield', style: 'primary' }] },
].map(Object.freeze));

/** What each example button on the colour page does. */
const EXAMPLES = {
  buy: c => [`{e:buy} **Green: buy with ${c.coin}**`, '', `This spends ${c.coin} from your wallet. On another network it spends that network's own coin.`, '', `The amounts start at ${amounts('buy', c.coin)}. **X ${c.coin}** takes any amount.`],
  cashbuy: c => ['{e:usdc} **Blue: buy with USDC**', '', 'This spends your cash: the USDC in your default Solana wallet, whichever network the token is on.', ...(c.usdg ? ['', `{e:usdg} On ${c.usdg} it spends USDG from your EVM wallet there.`] : []), '', `The amounts start at ${amounts('buy', 'USD')}. **$X** takes any amount.`],
  sell: c => [`{e:sell} **Red: sell for ${c.coin}**`, '', `This sells the token and brings back ${c.coin}, or the network's own coin elsewhere.`, '', `"1 ${c.coin}" sells enough to bring back about 1 ${c.coin}. **X ${c.coin}** also takes a percent, like \`50%\`.`],
  cashsell: c => ['{e:usdc} **Red with the dollar icon: sell for USDC**', '', 'This sells the token into your cash.', ...(c.usdg ? ['', `{e:usdg} On ${c.usdg} it brings back USDG.`] : []), '', '"$50" sells enough to bring back about $50. **$X** also takes a percent, like `50%`.'],
};
const HOME = Object.freeze({ label: 'Home', data: 'menu', icon: 'home' });
const TOPICS = Object.freeze({ label: 'Topics', data: 'gd', icon: 'docs' });
/** The button that opens the guide, for Home and /help. */
export const GUIDE_BUTTON = Object.freeze({ label: 'Guide', data: 'gd', icon: 'help' });
const pairs = items => items.reduce((rows, x, i) => (i % 2 ? rows.at(-1).push(x) : rows.push([x]), rows), []);

export function installGuide(Engine) {
  const P = Engine.prototype;

  /** What the guide describes here: this server's networks and coins, whether cash is on, and the front-end. */
  P.guideContext = function (userId) {
    const evm = this.networks.filter(n => n.kind !== 'solana'), solana = !!this.solanaConnection(), cash = !!this.cashOn?.(), bySymbol = new Map();
    const add = (symbol, name, icon) => { const x = bySymbol.get(symbol) ?? { symbol, on: [], icons: '' }; x.on.push(name); x.icons += `{e:${icon}}`; bySymbol.set(symbol, x); };
    if (solana) add('SOL', 'Solana', 'solana');
    for (const n of evm) add(n.nativeCurrency.symbol, n.name, chainIcon(n.key));
    const coins = [...bySymbol.values()];
    return { tg: !String(userId).startsWith('dc:'), cash, coins, coin: coins[0]?.symbol ?? 'SOL', networks: [...evm.map(n => n.name), ...(solana ? ['Solana'] : [])],
      usdg: cash ? evm.find(n => this.cardDollar?.(n.key))?.name ?? null : null, tiers: this.tierLevels(), rewardCoins: [...bySymbol.keys(), ...(cash ? ['USDC'] : [])] };
  };

  /** /guide: the topics, or the page named after the command (/guide cash). */
  P.showGuide = async function (userId, io, arg = '') {
    const c = this.guideContext(userId), topics = GUIDE.filter(t => !t.when || t.when(c)), [key, example] = String(arg ?? '').toLowerCase().split(':');
    const i = topics.findIndex(t => t.key === key);
    if (i < 0) return io.send({ text: ['{e:docs} **Guide**', '', 'Every part of the bot, one short page at a time. Pick a topic, or start with the first and tap **Next**.'].join('\n'),
      buttons: [...pairs(topics.map(t => ({ label: t.label, data: `gd:${t.key}`, icon: t.icon }))), [HOME]] });
    const t = topics[i];
    if (key === 'colours' && Object.hasOwn(EXAMPLES, example ?? '') && (c.cash || !example.startsWith('cash')))
      return io.send({ text: [...EXAMPLES[example](c), '', 'This was an example. Nothing was traded.'].join('\n'), buttons: [[{ label: 'Colours', data: 'gd:colours', icon: 'eye' }, HOME]] });
    const open = t.open?.(c) ?? [], step = [...(i > 0 ? [{ label: 'Previous', data: `gd:${topics[i - 1].key}`, icon: 'back' }] : []), ...(i < topics.length - 1 ? [{ label: 'Next', data: `gd:${topics[i + 1].key}`, icon: 'next' }] : [])];
    return io.send({ text: [`{e:${t.icon}} **${t.label}** · ${i + 1} of ${topics.length}`, '', ...t.lines(c)].join('\n'), buttons: [...pairs(open), step, [TOPICS, HOME]] });
  };
}
