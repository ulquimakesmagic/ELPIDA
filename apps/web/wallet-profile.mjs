import {h,copyButton,compact,pricing,usdRate,avatar,short} from './ui.mjs';
import {alias,canonical,identicon,remember,walletHref} from './wallet-label.mjs';
import {signProfile} from './wallet-identity.mjs';
import {creatorTokens,launchTime,listing,feeCards} from './pulse.mjs';

export function walletProfile(ctx,source,route){
  const network=route.chain,net=ctx.networkByKey(network),wallet=canonical(route.address);
  const sol=net?.kind==='solana';
  if(!net||!(sol?/^[1-9A-HJ-NP-Za-km-z]{32,44}$/:/^0x[0-9a-f]{40}$/).test(wallet))
    return {root:h('p.hint','Invalid profile address or network.')};
  const header=h('section.hub-box.wallet-hero'),actions=h('div.wallet-actions');
  const name=h('h2',alias(wallet)),counts=h('div.wallet-counts'),error=h('div.error-text',{role:'alert'});
  const viewer=()=>ctx.mode==='testnet'&&ctx.wallet.net.key===network?canonical(ctx.wallet.address):null;
  const explorer=net.explorer?net.explorer+'/address/'+wallet+(sol&&net.cluster&&net.cluster!=='mainnet'?'?cluster='+net.cluster:''):null;
  header.append(identicon(wallet),h('div.wallet-title',h('small',net.name),name,counts,
    h('div.wallet-links',copyButton(wallet,wallet),explorer?h('a.hub-link',{href:explorer,target:'_blank',rel:'noopener noreferrer'},'Explorer ↗'):null)),actions,error);
  const connections=h('div.wallet-connections',{hidden:true});
  header.append(connections);
  let revision=0,lastViewer,disposed=false,listRequest=0,direction='';
  async function showConnections(kind,after=''){
    const id=++listRequest;
    if(!after&&direction===kind){connections.hidden=true;direction='';return;}
    direction=kind;
    connections.hidden=false;
    if(!after)connections.replaceChildren(h('strong',kind==='following'?'Following':'Followers'));
    const progress=h('p.hint',{role:'status'},'Loading wallets…');
    connections.append(progress);
    try{
      const result=await ctx.api('identity/connections',{network,wallet,direction:kind,after});
      if(disposed||id!==listRequest)return;
      progress.remove();
      for(const {address,username} of result.rows){
        connections.append(h('a',{href:walletHref(network,address)},identicon(address),
          username?'@'+username:alias(address),h('small',{title:address},short(address))));
      }
      if(result.more)connections.append(h('button.btn.btn-secondary',{on:{click:e=>{
        e.currentTarget.remove();showConnections(kind,result.rows.at(-1).address);
      }}},'More wallets'));
    }catch{if(id===listRequest)progress.textContent='Could not load profiles. Close and retry.';}
  }
  function count(kind,text,n){
    return n?h('button',{on:{click:()=>showConnections(kind)}},h('b',n),' '+text):h('span',h('b','0'),' '+text);
  }
  async function identity(){
    const who=viewer(),id=++revision;
    listRequest++;direction='';connections.hidden=true;
    actions.replaceChildren();counts.replaceChildren();error.textContent='';
    try{
      const profile=await ctx.api('identity/status',{network,wallet,viewer:who});
      if(disposed||id!==revision||viewer()!==who)return;
      remember(wallet,profile.username);
      name.textContent=profile.username?'@'+profile.username:alias(wallet);
      counts.append(count('following','Following',profile.following),count('followers','Followers',profile.followers));
      async function submit(action,value){
        if(viewer()!==who)return identity();
        const controls=actions.querySelectorAll('button,input');
        for(const el of controls)el.disabled=true;
        error.textContent='Confirm the message in your wallet…';
        try{
          await signProfile(ctx,action,value);
          if(!disposed&&id===revision)await identity();
        }catch(e){
          if(id===revision)error.textContent=e.message;
          for(const el of controls)el.disabled=false;
        }
      }
      if(!who)actions.append(h('button.btn.btn-primary',{on:{click:()=>ctx.openWalletDialog(net)}},'Connect on '+net.name));
      else if(who!==wallet)actions.append(h('button.btn.btn-secondary',{'aria-pressed':String(profile.followed),
        on:{click:()=>submit(profile.followed?'unfollow':'follow',wallet)}},profile.followed?'Unfollow':'Follow'));
      else{
        const input=h('input.input',{maxLength:18,placeholder:'username',required:true,pattern:'[A-Za-z][A-Za-z0-9_]{2,17}',value:profile.username});
        actions.append(h('details',h('summary',profile.username?'Edit username':'Set username'),
          h('form',{on:{submit:e=>{e.preventDefault();submit('username',input.value.trim().toLowerCase());}}},
            h('label','Public username',input),h('small','3–18 letters, numbers or underscores. Start with a letter.'),
            h('button.btn.btn-primary',{type:'submit'},'Sign username'),
            profile.username?h('button.btn.btn-secondary',{type:'button',on:{click:()=>submit('username','')}},'Sign to remove'):null)));
      }
    }catch(e){if(id===revision){error.textContent=e.message;actions.append(h('button.btn.btn-secondary',{on:{click:identity}},'Retry'));}}
  }

  const fees=feeCards(ctx,route);
  const tabs=h('div.wallet-tabs',{role:'group','aria-label':'Profile sections'}),content=h('section.hub-box.wallet-history');
  const root=h('div.wallet-page',header,tabs,content);
  let tab='Holdings',data=null,request=0,failed=false,loadedAt=0;
  const tokens=()=>source.tokens().filter(t=>t.network===network&&!t.hidden);
  const hint=text=>h('p.hint',text);
  function draw(){
    const visible=tokens();
    if(tab==='Launches'||tab==='Creator fees'){
      const byCreator=creatorTokens(visible,wallet,network).sort((a,b)=>launchTime(b)-launchTime(a));
      const showFees=tab==='Creator fees';
      const grid=h('div.hub-columns',byCreator.map(t=>h('section.hub-box',listing(t,source),showFees?fees(t):null)));
      content.replaceChildren(h('h2',tab),showFees?hint('Lifetime fees for these launches include all recipients and payouts. These totals are not a claimable balance.'):null,
        byCreator.length?grid:hint('No public launches loaded for this wallet on '+net.name+'.'));
      return;
    }
    if(!data){
      content.replaceChildren(hint(failed?'Wallet data unavailable.':'Reading the '+net.name+' index…'));
      if(failed)content.append(h('button.btn.btn-secondary',{on:{click:load}},'Retry'));
      return;
    }
    const holdings=tab==='Holdings',listed=new Map(visible.map(t=>[canonical(t.address),t]));
    let total=0,priced=0;
    const rows=[];
    for(const row of data.rows){
      const t=listed.get(canonical(row.address??row.token));
      if(!t)continue;
      const amount=Number(holdings?row.balance:row.tokenAmount);
      const item=h('a.wallet-row-link',{href:source.tokenHref(t)},avatar(t),h('strong',t.symbol));
      if(holdings){
        const rate=usdRate(t),value=pricing(t).price*amount*rate,ok=rate>0&&Number.isFinite(value)&&value>0;
        if(ok){total+=value;priced++;}
        item.append(h('span',{title:String(row.balance)},compact(amount)),h('b',ok?value<.01?'<$0.01':'$'+compact(value):'—'));
      }else item.append(h('span',row.side==='buy'?'Buy ':'Sell ',compact(amount)),h('small',new Date(row.timestamp*1000).toLocaleString()));
      rows.push(item);
    }
    content.replaceChildren(h('h2',holdings?'Estimated holdings':'Recent trades'));
    if(priced)content.append(h('strong.wallet-value',total<.01?'<$0.01':total.toLocaleString('en-US',{style:'currency',currency:'USD'})));
    content.append(hint(holdings?'Public Elpida tokens on '+net.name+' · '+priced+' of '+rows.length+' priced.':'Up to 100 indexed trades on '+net.name+'.'));
    if(data.partial||rows.length!==data.rows.length)content.append(hint('Some listings or index updates are missing. Results may be incomplete.'));
    content.append(...(rows.length?rows:[hint('No matching records loaded.')]));
  }
  async function load(){
    const id=++request;
    failed=false;loadedAt=Date.now();draw();
    if(tab!=='Holdings'&&tab!=='Activity')return;
    try{
      const result=await ctx.api('identity/'+tab.toLowerCase(),{network,wallet});
      if(disposed||request!==id)return;
      data=result;
    }catch{if(disposed||request!==id)return;failed=true;data=null;}
    draw();
  }
  for(const title of ['Holdings','Activity','Launches','Creator fees']){
    tabs.append(h('button',{'aria-pressed':String(title===tab),on:{click:()=>{
      if(tab===title)return;
      tab=title;data=null;
      for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.textContent===title));
      load();
    }}},title));
  }
  function update(){
    if(!revision||viewer()!==lastViewer){lastViewer=viewer();identity();}
    if(Date.now()-loadedAt>60000)load();else draw();
  }
  return {root,update,dispose(){disposed=true;}};
}
