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
  header.append(identicon(wallet),h('div.wallet-title',h('small','Profile opened on '+net.name),name,counts,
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

  // The route chain remains the signing and explorer context. Browsing another
  // index must never switch the connected wallet or infer a Solana/EVM link.
  const networks=source.networks().filter(n=>(n.kind==='solana')===sol);
  if(!networks.length)networks.push(net);
  const tabs=h('div.wallet-tabs',{role:'group','aria-label':'Profile sections'});
  const filter=h('select.input',{'aria-label':'Filter profile by chain'},
    h('option',{value:''},'All chains'),networks.map(n=>h('option',{value:n.key},n.name)));
  const content=h('section.hub-box.wallet-history');
  const root=h('div.wallet-page',header,h('div.wallet-toolbar',tabs,networks.length>1?filter:null),content);
  const fees=feeCards(ctx,route), cache=new Map();
  const hint=text=>h('p.hint',text);
  const key=(chain,address)=>chain+':'+canonical(address);
  let tab='Holdings',limit=12;
  const selected=()=>networks.filter(n=>!filter.value||n.key===filter.value);
  const history=()=>tab==='Holdings'||tab==='Activity';

  function draw(){
    const chains=selected(),keys=new Set(chains.map(n=>n.key));
    const visible=source.tokens().filter(t=>keys.has(t.network)&&!t.hidden);
    const incomplete=new Set(chains.filter(n=>source.errors().includes(n.name)).map(n=>n.name));
    const scope=chains.length===1?chains[0].name:'all '+chains.length+(sol?' Solana networks':' EVM chains');
    const status=h('div',{role:'status'});
    const warn=()=>{if(incomplete.size)status.append(hint('Incomplete index or listings on '+[...incomplete].join(', ')+'.'));};
    if(!history()){
      const byCreator=chains.flatMap(n=>creatorTokens(visible,wallet,n.key)).sort((a,b)=>launchTime(b)-launchTime(a));
      const showFees=tab==='Creator fees';
      const grid=h('div.hub-columns',byCreator.slice(0,limit).map(t=>h('section.hub-box',listing(t,source),showFees?fees(t,true):null)));
      content.replaceChildren(h('h2',tab),hint(byCreator.length+' public '+(byCreator.length===1?'launch':'launches')+' on '+scope+'.'),status);
      warn();
      if(showFees)content.append(hint('Lifetime creator fees include all recipients and prior payouts. Claimable balances may differ.'));
      if(byCreator.length)content.append(grid);
      if(byCreator.length>limit)content.append(h('button.btn.btn-secondary',{on:{click:()=>{limit+=12;draw();}}},'Show more launches'));
      return;
    }
    const holdings=tab==='Holdings',listed=new Map(visible.map(t=>[key(t.network,t.address),t]));
    const rows=[],failed=[];
    let total=0,priced=0,pending=0;
    for(const n of chains){
      const entry=cache.get(tab+':'+n.key);
      if(!entry||entry.pending){pending++;continue;}
      if(entry.failed){failed.push(n);continue;}
      if(entry.partial)incomplete.add(n.name);
      for(const row of entry.rows){
        const t=listed.get(key(n.key,row.address??row.token));
        if(!t){incomplete.add(n.name);continue;}
        const amount=Number(holdings?row.balance:row.tokenAmount);
        const value=holdings?pricing(t).price*amount*usdRate(t):null;
        const pricedRow=Number.isFinite(value)&&value>0;
        if(pricedRow){total+=value;priced++;}
        rows.push({t,row,amount,value:pricedRow?value:null,chain:n.name,order:holdings?(pricedRow?value:-1):row.timestamp});
      }
    }
    rows.sort((a,b)=>b.order-a.order);
    content.replaceChildren(h('h2',holdings?'Estimated holdings':'Recent trades'),status);
    if(pending)status.append(hint('Loading '+pending+' of '+chains.length+' chain indexes…'));
    if(failed.length)status.append(hint('Unavailable on '+failed.map(n=>n.name).join(', ')+'.'),
      h('button.btn.btn-secondary',{on:{click:()=>load(true)}},'Retry unavailable chains'));
    warn();
    if(priced)content.append(h('strong.wallet-value',total<.01?'<$0.01':total.toLocaleString('en-US',{style:'currency',currency:'USD'})));
    content.append(hint(holdings?'Public Elpida tokens on '+scope+' · '+priced+' of '+rows.length+' priced.':'Up to 100 indexed trades per chain · '+scope+'.'));
    if(!rows.length&&!pending&&!failed.length&&!incomplete.size)content.append(hint('No matching records loaded.'));
    // Only build avatars and links for the visible page of the combined result.
    for(const {t,row,amount,value,chain} of rows.slice(0,limit)){
      const item=h('a.wallet-row-link',{href:source.tokenHref(t)},avatar(t),
        h('span.wallet-asset',h('strong',t.symbol),h('small',chain)));
      if(holdings){
        item.append(h('span',{title:String(row.balance)},compact(amount)),h('b',value==null?'—':value<.01?'<$0.01':'$'+compact(value)));
      }else{
        item.append(h('span',row.side==='buy'?'Buy ':'Sell ',compact(amount)),h('small',new Date(row.timestamp*1000).toLocaleString()));
      }
      content.append(item);
    }
    if(rows.length>limit)content.append(h('button.btn.btn-secondary',{on:{click:()=>{limit+=50;draw();}}},'Show more'));
  }

  function load(retry=false){
    const section=tab;
    if(history())for(const n of selected()){
      const id=section+':'+n.key,existing=cache.get(id);
      if(existing?.pending||existing&&Date.now()-existing.at<60000&&!(retry&&existing.failed))continue;
      cache.set(id,{pending:true});
      ctx.api('identity/'+section.toLowerCase(),{network:n.key,wallet}).then(result=>{
        if(!Array.isArray(result?.rows))throw Error('Missing index');
        cache.set(id,{rows:result.rows,partial:result.partial,at:Date.now()});
      }).catch(()=>cache.set(id,{failed:true,at:Date.now()})).then(()=>{
        if(!disposed&&tab===section&&(!filter.value||filter.value===n.key))draw();
      });
    }
    draw();
  }
  filter.addEventListener('change',()=>{limit=12;load();});
  for(const title of ['Holdings','Activity','Launches','Creator fees']){
    tabs.append(h('button',{'aria-pressed':String(title===tab),on:{click:()=>{
      if(tab===title)return;
      tab=title;limit=12;
      for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.textContent===title));
      load();
    }}},title));
  }
  function update(){
    if(!revision||viewer()!==lastViewer){lastViewer=viewer();identity();}
    load();
  }
  return {root,update,dispose(){disposed=true;}};
}
