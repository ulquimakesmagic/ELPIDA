import { h } from './ui.mjs';
import { walletProfile } from './wallet-profile.mjs';
import { pulse, profile } from './pulse.mjs';
import { academy } from './practice.mjs';
import { studio } from './studio.mjs';
import { transparency } from './proof.mjs';
import { rewardsSection } from './v2-rewards-view.mjs';

const pages = {
  profile: ['Wallet profile', 'Generated names can repeat. Check the address to identify a wallet.'],
  pulse: ['Pulse', 'Find new launches, follow the curve and watch your favorites.'],
  traders: ['Trader rewards', 'Check eligibility, monthly estimates and payments to a public wallet.'],
  studio: ['Launch Studio', 'Design a matching icon, banner and description. Preview every change before using it in Create.'],
  practice: ['Academy', 'Practice launching and trading with virtual dollars. No wallet, real tokens or rewards.'],
  transparency: ['Transparency', 'Inspect indexed activity, service health and the contracts behind each market.'],
  creator: ['Creator profile', 'Public launches by wallet. A shared address does not verify a real-world identity.'],
};

function traderHub(ctx) {
  const status = h('p.hint', { role:'status' }, 'Loading the rewards index…');
  const section = rewardsSection({ api:ctx.api, walletLookup:true, mainnetSite:ctx.config.siteMode === 'mainnet',
    onData:data => { status.hidden = !!data; status.textContent = data ? '' : 'The rewards index is unavailable for this environment.'; } });
  return { root:h('div.analytics', h('a.btn.btn-secondary', {href:'#/rewards'}, 'Creator claims'), status, section.root), dispose:section.dispose };
}

export function renderHub(route, ctx, source) {
  const [title, lead] = pages[route.name];
  const panel = { pulse, profile:walletProfile, creator:profile, studio, practice:academy, traders:traderHub, transparency }[route.name](ctx,source,route);
  if (route.name === 'profile') return { ...panel, root:h('div.hub.profile-view',panel.root) };
  const nav = h('nav.hub-nav', { 'aria-label':'Elpida tools' }, h('a',{href:'#/'},'Explore'),
    ...Object.entries(pages).filter(([key])=>key!=='creator').map(([key,[label]]) =>
      h('a',{ href:'#/'+key,'aria-current':route.name===key?'page':null },key==='profile'?'My profile':label)));
  return { ...panel, root:h('div.hub', nav, h('header.hub-heading', h('h1',title),h('p.muted',lead)),panel.root) };
}
