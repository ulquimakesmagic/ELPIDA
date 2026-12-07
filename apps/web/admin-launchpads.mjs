import { h, short, errorText } from './ui.mjs';
import { chainIcon } from './chain-ui.mjs';
import { downloadSafeBatch } from './admin-pairs.mjs';
import { v4Available, v4Deployment, v4PoolManager, savedTestPoolManager, v4StockPairs, v2Deployment, v2LaunchDeployment } from './v4-launchpad.mjs';
import { v2Available, v2StockPairs, v2StockListState, v2UsdcDistributors, payoutStableFor } from './v2-launchpad.mjs';
import { payoutTicker } from '/payout-stable.mjs';

// Operator panel, Launchpads tab (#/monkey?tab=launchpads, 6 November 2026). Setting up a network is an operator job,
// so every deployment lives here and only here (Malik, 6 November 2026: "limited to admin panel only and not everyone"):
// the Model 10 launchpad and its upgrades, the USD price feed activation, the test DEX and relayed price feed on a
// test chain without them, and the Model 11 test launchpad. The public account panel and the launch form only say
// whether a network is set up. The contracts themselves are permissionless, so this hides the controls; what visitors
// use is decided by the deployments pinned in networks.mjs.

export function renderLaunchpads(ctx, { connect }) {
  const root = h('div.op-dash.pr');
  const error = h('p.error-text', { role: 'alert' });
  const fail = e => { error.textContent = errorText(e); };
  // One live status line for a multi-step deployment, instead of a notification per step.
  const status = h('p.small.op-status', { role: 'status', 'aria-live': 'polite' });
  const run = async (action, body = {}) => {
    error.textContent = ''; status.textContent = '';
    try { const r = downloadSafeBatch(await ctx.run(action, body, { onProgress: message => { status.textContent = message; } })); status.textContent = ''; draw(); return r; }
    catch (e) { status.textContent = ''; throw e; }
  };
  const card = (title, ...content) => h('section.tk-card.op-card', h('h2.tk-h', title), ...content.filter(Boolean));
  const button = (label, action, body) => h('button.btn.btn-secondary', { type: 'button', 'data-busy-disable': '', on: { click: () => run(action, typeof body === 'function' ? body() : body).catch(fail) } }, label);

  function curveCard(w, net) {
    const deployed = !!w.deployment, state = ctx.state;
    const upgrade = w.launchUpgradeAvailable ? 'Deploy automatic-graduation launchpad' : w.partnerUpgradeAvailable ? 'Deploy buyback-burn launchpad' : w.reviewUpgradeAvailable ? 'Deploy reviewed launchpad'
      : w.feeFixUpgradeAvailable ? 'Deploy corrected Base Sepolia launchpad' : w.modelUpgradeAvailable || w.needsMetadataUpgrade ? 'Set up the newer launchpad' : deployed ? null : 'Set up launchpad';
    // The treasury is immutable: on mainnet it must be a Safe; on testnet it defaults to this wallet.
    const treasury = !deployed && w.dex ? h('input.input', { placeholder: net.mainnet ? '0x… Safe address (required)' : '0x… Safe address (optional; empty = this wallet)', spellcheck: false, autocomplete: 'off', 'aria-label': 'Treasury Safe address' }) : null;
    const why = w.reviewUpgradeAvailable ? 'This launchpad predates the 1 November security fixes: buybacks that cannot be sandwiched, and graduation leftovers paid to the fee splitter.'
      : w.partnerUpgradeAvailable ? 'This launchpad predates the buyback-and-burn update.'
      : w.feeFixUpgradeAvailable ? 'The current Model 10 factory predates the shared-recipient fee fix.'
      : w.modelUpgradeAvailable ? 'This is the older model 9 launchpad. Model 10 adds launch protection, the 10x curve and the graduation escape hatch.'
      : w.needsMetadataUpgrade ? 'A newer version with shared token metadata is available.' : null;
    const external = w.deployment?.treasury && w.deployment.treasury.toLowerCase() !== String(w.address).toLowerCase();
    return card('Model 10 launchpad',
      h('p.small.muted', deployed ? [`${w.deployment.shared ? 'Shared team' : 'This browser’s'} launchpad: `, h('span.mono', short(w.deployment.factory)), '.'] : `${net.name} has no launchpad yet.`),
      why ? h('p.small.muted', why, ' Test gas only. Existing tokens keep their contracts and stay listed. After deployment, send the factory address so it can be pinned for all visitors.') : null,
      treasury ? h('label.field', h('span.small.muted', 'Treasury: receives launch fees and alone can finish the setup. It can never be changed. Use a Safe multisig for anything beyond testing.'), treasury) : null,
      upgrade ? button(upgrade, 'deploy', () => ({ treasury: treasury?.value ?? '' })) : null,
      deployed ? h('p.small.muted', state?.pricing?.verified ? `$10 launch fee, converted by the on-chain price feed at execution. Starting FDV: $${Number(w.startFdvUsd ?? 5000).toLocaleString()} before the first purchase.` : state ? 'USD pricing must be activated before launching.' : 'Checking this launchpad’s USD pricing…') : null,
      deployed && state && !state.pricing?.verified ? button(external ? 'Download the Safe setup file' : 'Activate price feed', 'apply-pricing', {}) : null);
  }

  function testDexCard(w, net) {
    if (!net.testDex || w.dex) return null;
    const saved = w.savedTestDex?.(), done = !!saved?.feed, relay = ctx.config.relay;
    return card('Test DEX and price feed',
      h('p.small.muted', `${net.name} has no Uniswap v3 and no Chainlink price feed yet. Tokens here graduate into an Elpida test deployment of Uniswap v3 (Uniswap's own published contracts, with a test WETH), and launches are priced by Chainlink ETH / USD relayed from ${relay?.networks?.[net.key]?.source?.network ?? 'another test network'} by the Elpida server, with Chainlink's own timestamps. Testnet only.`),
      done ? h('div.stack', h('p.small', 'Deployed from this browser. Send these addresses to be registered, then set up the launchpad:'), h('pre.small.selectable', JSON.stringify(saved, null, 2))) : null,
      !done ? (relay?.address ? button(saved ? 'Finish the test DEX setup' : 'Set up test DEX and price feed (6 confirmations)', 'deploy-test-dex', {}) : h('p.small.muted', 'The server price relay is not configured yet, so the price feed cannot be deployed.')) : null);
  }

  // Test networks without Uniswap v4 (BNB Chain and Robinhood Chain testnets): a labelled test copy of Uniswap's own
  // PoolManager comes first.
  function poolManagerCard(net) {
    if (!v4Available(net) || net.v4.poolManager) return null;
    const saved = savedTestPoolManager(net);
    return card('Test Uniswap v4 PoolManager',
      h('p.small.muted', `${net.name} has no Uniswap v4. ELPIDA V2 here runs on a test copy of Uniswap's own PoolManager: the published v4-core 1.0.2 contract, unchanged, owned by this wallet (which can only set protocol fees; they stay 0). Testnet only.`),
      saved?.address ? h('div.stack', h('p.small', 'Deployed from this browser. Send it to be pinned with the launchpad below:'), h('pre.small.selectable', JSON.stringify({ poolManager: saved.address, block: saved.block }, null, 2)))
        : button('Deploy test PoolManager (1 confirmation)', 'deploy-v4-pool-manager', {}));
  }

  // Model 11 is retired for new launches (Malik, 9 November 2026): ELPIDA V2 is built on the same Uniswap v4 design and
  // replaces it. Its pinned launchpads stay indexed, so tokens already launched on them keep trading and stay listed;
  // nothing here deploys or approves anything for Model 11 any more.

  /** V2 test stock pairs: each test stock (Pairs tab) is approved once for V2, at its Model 10 starting market cap. */
  function v2StockList() {
    const box = h('div.stack', h('h3.small', 'V2 test stock pairs'), h('p.small.muted', 'Loading the test stocks on this network…'));
    v2StockPairs(ctx.wallet).then(list => {
      if (!list.length) { box.replaceChildren(h('h3.small', 'V2 test stock pairs'), h('p.small.muted', 'No test stock exists on this network yet. Deploy and approve one on Model 10 in the Pairs tab, then approve it here for V2.')); return; }
      box.replaceChildren(h('h3.small', 'V2 test stock pairs'),
        h('p.small.muted', 'Same starting market cap as on Model 10. Holders of a stock-paired V2 token are paid in that stock. If the issuer pauses it, its pools stop trading and payouts wait until it resumes.'),
        h('ul.plain', list.map(s => h('li', h('strong', s.symbol), ' ', h('span.mono.small.muted', short(s.address)), ' · ', s.approved ? h('span.small', 'V2 pair') : button(`Approve ${s.symbol} for V2`, 'approve-v2-stock', { asset: s.address })))));
    }).catch(e => { box.replaceChildren(h('h3.small', 'V2 test stock pairs'), h('p.small.muted', errorText(e))); });
    return box;
  }

  /** The verified stock list (config/stocks/<network>.json): how many are approved, and the approvals still to sign. */
  function v2VerifiedStocks(tier = 'standard') {
    const title = tier === 'lowcap' ? 'Verified stock list · $3K launchpad' : 'Verified stock list';
    const box = h('div.stack', h('p.small.muted', 'Checking the verified stock list…'));
    v2StockListState(ctx.wallet, tier).then(s => {
      if (!s?.listed) { box.replaceChildren(h('h3.small', title), h('p.small.muted', 'No verified stock list for this network yet. It is built from the issuer\'s and the oracle\'s published lists with scripts/stock-list.mjs, which checks every stock on chain.')); return; }
      const left = s.groups.flat().length;
      box.replaceChildren(h('h3.small', title),
        h('p.small.muted', `${s.listed} stocks checked on chain (${new Date(s.checkedAt).toLocaleDateString()}); ${s.approved} approved on this launchpad.`),
        !s.feeds ? h('p.small.muted', 'This launchpad was deployed before stocks were priced at launch from their feeds; a new V2 deployment can take the list.')
          : left ? button(`Approve ${left} more ${left === 1 ? 'stock' : 'stocks'} (${s.groups.length} ${s.groups.length === 1 ? 'batch' : 'batches'} of up to 25)`, 'approve-v2-stock-list', { tier }) : h('p.small.muted', 'Every listed stock is approved.'));
    }).catch(e => { box.replaceChildren(h('h3.small', title), h('p.small.muted', errorText(e))); });
    return box;
  }

  /** USDC payouts: the trader airdrop and holder rewards convert to USDC and pay only USDC once these are pinned. */
  function v2UsdcBlock(net) {
    const u = v2UsdcDistributors(net), stable = ctx.wallet?.net?.key === net.key ? payoutStableFor(ctx.wallet) : null, ticker = stable?.symbol ?? payoutTicker(net);
    const box = h('div.stack', h('h3.small', `${ticker} payouts`));
    if (u?.pinned) box.append(h('p.small.muted', `Trader airdrop and holder rewards pay in ${ticker}: airdrop `, h('span.mono', short(u.airdrop)), ', holders ', h('span.mono', short(u.holder)), '.'));
    else if (u) box.append(h('p.small', 'Deployed from this browser. Send these to be pinned in networks.mjs (v2.shared); until then rewards pay in the pair asset:'), h('pre.small.selectable', JSON.stringify({ usdcAirdrop: u.airdrop, usdcHolder: u.holder }, null, 2)));
    else if (!stable) box.append(h('p.small.muted', `${net.name} has no official test ${payoutTicker(net)}. Deploy Elpida's labelled, no-value test ${payoutTicker(net)} (t${payoutTicker(net)}) and open a small ${net.nativeCurrency.symbol} pool for it (4 confirmations, 0.01 ${net.nativeCurrency.symbol}), then deploy the payout distributors.`),
      button(`Set up t${payoutTicker(net)} for payouts`, 'setup-test-payout-stable', { nativeAmount: '0.01' }));
    else box.append(h('p.small.muted', `Rewards pay in each pair asset. Deploy two ${ticker} distributors (2 confirmations) to convert each finished round to ${ticker} on the chain's DEX and pay only ${ticker}. The flywheel is unchanged.`),
      button(`Deploy ${ticker} payout distributors`, 'deploy-v2-usdc', {}));
    if (stable && !stable.pinned) box.append(h('p.small', `Also send this to be pinned as the network's payoutStable in networks.mjs:`), h('pre.small.selectable', JSON.stringify({ payoutStable: { address: stable.address, symbol: stable.symbol, decimals: stable.decimals, test: true } }, null, 2)));
    return box;
  }

  /** ELPIDA V2 test launchpad: the factory, the hook, the router and the three reward contracts the hook pays. */
  // Mainnet: the launchpad comes from the approved deploy (deployments/<plan>.json), never from this page. Only the
  // verified stock list is approved here; with the Safe as treasury that downloads Transaction Builder files.
  function mainnetV2Card(net) {
    const v2 = v2Deployment(net);
    if (!v2) return card('ELPIDA V2', h('p.small.muted', `${net.name} has no ready V2 deployment record.`));
    return card(`ELPIDA V2 · ${net.name}`,
      h('p.small.muted', 'Deployed from the approved plan: factory ', h('a.mono', { href: `${net.explorer}/address/${v2.factory}`, target: '_blank', rel: 'noopener noreferrer' }, short(v2.factory)), ', router ', h('span.mono', short(v2.router)), ', treasury ', h('span.mono', short(v2.treasury ?? '')), '.'),
      v2VerifiedStocks(),
      v2LaunchDeployment(net, 'lowcap') ? v2VerifiedStocks('lowcap') : null);
  }

  function v2Card(net) {
    if (!v2Available(net) || net.mainnet) return null;
    if (!v4PoolManager(net)) return card('ELPIDA V2 test launchpad', h('p.small.muted', 'Deploy the test PoolManager first; V2 is deployed on top of it.'));
    const v2 = v2Deployment(net);
    const minFee = !v2 ? h('input.input', { type: 'number', min: '0.01', max: '1.25', step: '0.01', value: '1.00', inputmode: 'decimal', 'aria-label': 'Minimum trading fee, percent' }) : null;
    return card('ELPIDA V2 test launchpad',
      h('p.small.muted', 'V2: $50 test starting market cap, graduation at ×5, each creator picks a fee from the minimum to 4% (1.25% default) for good, and every fee splits 30% creator / 30% trader airdrop / 10% flywheel / 10% holder rewards / 20% treasury, paid straight to their contracts. First buys are capped at 3% of supply. Not audited: test networks only.'),
      v2?.pinned ? h('p.small.muted', 'Shared team launchpad: factory ', h('span.mono', short(v2.factory)), ', router ', h('span.mono', short(v2.router)), '.') : null,
      v2 ? v2StockList() : null,
      v2 ? v2VerifiedStocks() : null,
      v2?.pinned ? v2UsdcBlock(net) : null,
      v2 && !v2.pinned ? h('div.stack', h('p.small', 'Deployed from this browser. Send these addresses to be pinned in networks.mjs (v2.shared) so the site lists its tokens and shows its Rewards analytics:'),
        h('pre.small.selectable', JSON.stringify({ factory: v2.factory, hook: v2.hook, router: v2.router, airdrop: v2.airdrop, holder: v2.holder, flywheel: v2.flywheel, keeper: v2.keeper, block: v2.block, minFeeBps: v2.minFeeBps }, null, 2))) : null,
      minFee ? h('label.field', h('span.small.muted', 'Minimum trading fee a creator may choose (percent). Fixed for this launchpad; 1.00% is the recommendation until a mainnet value is approved.'), minFee) : null,
      !v2 ? button('Deploy V2 test launchpad (about 12 confirmations)', 'deploy-v2', () => ({ minFeeBps: Math.round(Number(minFee.value) * 100), keeper: ctx.config.v2Keeper?.address ?? '' })) : null,
      !v2 ? h('p.small.muted', ctx.config.v2Keeper?.address ? ['This wallet becomes the treasury. The Elpida server keeper ', h('span.mono', short(ctx.config.v2Keeper.address)), ' runs the reward contracts: it pays fees in daily, posts airdrop and holder payouts and runs the flywheel. It can never take their funds. A step that fails or is rejected resumes where it stopped.'] : 'This wallet becomes the treasury and, because the server keeper is not configured, also the keeper of the reward contracts (posting payouts and running the flywheel by hand). It can never take their funds. A step that fails or is rejected resumes where it stopped.') : null);
  }

  function draw() {
    const w = ctx.wallet, net = w?.net;
    if (ctx.mode === 'testnet' && net?.kind === 'solana') {
      root.replaceChildren(card('Launchpads', h('p.small.muted', w.deployment ? ['Solana program ', h('span.mono', short(w.deployment.programId)), '. It is deployed and upgraded from the command line with the deploy key: ', h('code', 'node scripts/solana-deploy.mjs --upgrade --keypair <deploy key>'), '.'] : 'The Solana program is not deployed. Deploy it from the command line: npm run solana:deploy.')));
      return;
    }
    if (ctx.mode !== 'testnet' || !net) { root.replaceChildren(card('Launchpads', h('p.small.muted', 'Launchpads are per network. Switch to Base, Ethereum, BNB Chain or Robinhood Chain in Network and funds, then come back here.'))); return; }
    if (!w.address) { root.replaceChildren(card('Launchpads', h('p.small.muted', `Connect the operator wallet on ${net.name} to set up its launchpads.`), h('button.btn.btn-secondary', { type: 'button', on: { click: connect } }, 'Connect wallet'))); return; }
    const head = h('header.op-head', h('div', h('h1', h('span.op-net', chainIcon(net.key), `Launchpads · ${net.name}`)), h('p.small.muted', 'Deployments send from the connected wallet. Each one is pinned in networks.mjs before visitors use it.')));
    if (net.mainnet) { root.replaceChildren(h('header.op-head', h('div', h('h1', h('span.op-net', chainIcon(net.key), `Launchpads · ${net.name}`)), h('p.small.muted', 'Mainnet launchpads are deployed with scripts/v2-mainnet-deploy.mjs from an approved plan, not from this page.'))), status, error, h('div.op-grid', mainnetV2Card(net))); return; }
    root.replaceChildren(head, status, error, h('div.op-grid', ...[testDexCard(w, net), curveCard(w, net), poolManagerCard(net), v2Card(net)].filter(Boolean)));
  }
  queueMicrotask(draw);
  return { root, update: draw };
}
