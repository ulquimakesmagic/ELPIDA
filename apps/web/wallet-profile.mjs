import {chainFilter,dollars,portfolioGraph,holdingLine} from './wallet-portfolio.mjs';
import {chainLabel,assetIcon} from './chain-ui.mjs';
import {h,icon,copyButton,compact,pricing,usdRate,avatar,short} from './ui.mjs';
import {alias,canonical,identicon,remember,walletHref} from './wallet-label.mjs';
import {signProfile} from './wallet-identity.mjs';
import {creatorTokens,launchTime,listing,feeCards} from './pulse.mjs';

export function walletProfile(ctx,source,route){
  const network=route.chain,net=ctx.networkByKey(network),wallet=canonical(route.address);
  if(route.personal&&!wallet){
    return {root:h('section.hub-box.profile-connect',icon('user-round'),h('h1','My profile'),
      h('p','Connect a wallet to view your holdings, activity, launches and creator fees.'),
      h('button.btn.btn-primary',{on:{click:()=>ctx.openWalletDialog(net??ctx.wallet.net)}},'Connect wallet'))};
  }
  const sol=net?.kind==='solana';
  if(!net||!(sol?/^[1-9A-HJ-NP-Za-km-z]{32,44}$/:/^0x[0-9a-f]{40}$/).test(wallet))
    return {root:h('p.hint','Invalid profile address or network.')};
  const header=h('section.hub-box.wallet-hero'),actions=h('div.wallet-actions');
  const name=h('h1',alias(wallet)),counts=h('div.wallet-counts'),error=h('div.error-text',{role:'alert'});
  const viewer=()=>ctx.mode==='testnet'&&(ctx.wallet.net.kind==='solana')===sol?canonical(ctx.wallet.address):null;
  const explorer=net.explorer?net.explorer+'/address/'+wallet+(sol&&net.cluster&&net.cluster!=='mainnet'?'?cluster='+net.cluster:''):null;
  const profileUrl=new URL(walletHref(network,wallet),globalThis.location?.href??'https://elpida.fun/');
  // Crawlers ignore the hash. Give shared profiles a fresh preview key without copying private query parameters.
  profileUrl.search=net.mainnet?'?v=20261213':'';
  const badge=h('small.profile-badge');
  const address=copyButton(wallet,short(wallet));
  address.title=wallet;
  header.append(identicon(wallet),h('div.wallet-title',badge,name,counts,
    h('div.wallet-links',address,explorer?h('a.hub-link',{href:explorer,target:'_blank',rel:'noopener noreferrer'},chainLabel(network,net.name),icon('arrow-up-right','icon-sm')):null,
      copyButton(profileUrl.href,'Share profile'))),actions,error);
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
  let xFailed=new URLSearchParams(globalThis.location?.hash?.split('?')[1]).get('x')==='failed';
  async function identity(){
    const who=viewer(),id=++revision;
    badge.textContent=who===wallet?'My profile':'Wallet profile';
    listRequest++;direction='';connections.hidden=true;
    actions.replaceChildren();counts.replaceChildren();error.textContent='';
    try{
      const profile=await ctx.api('identity/status',{network,wallet,viewer:who});
      if(disposed||id!==revision||viewer()!==who)return;
      remember(wallet,profile.username);
      name.textContent=profile.username?'@'+profile.username:alias(wallet);
      if(!profile.username)badge.textContent+=' · Generated name';
      counts.append(count('following','Following',profile.following),count('followers','Followers',profile.followers));
      if(profile.xHandle)counts.append(h('span.wallet-x',
        h('a.hub-link',{href:'https://x.com/'+profile.xHandle,target:'_blank',rel:'noopener noreferrer nofollow'},
          '𝕏  @'+profile.xHandle,icon('arrow-up-right','icon-sm')),
        h('small',profile.xVerified?'Confirmed via X':'Unverified link')));
      if(xFailed){error.textContent='X sign-in failed or expired. Try again with the matching account.';xFailed=false;}
      async function submit(action,value){
        if(viewer()!==who)return identity();
        const controls=actions.querySelectorAll('button,input');
        for(const el of controls)el.disabled=true;
        error.textContent='Confirm the message in your wallet…';
        try{
          const result=await signProfile(ctx,action,value);
          if(disposed||id!==revision||viewer()!==who)return;
          if(action==='x'&&result.url){
            const url=new URL(result.url);
            if(url.origin!=='https://x.com'||url.pathname!=='/i/oauth2/authorize')throw Error('Invalid X sign-in link.');
            location.assign(url.href);
            return;
          }
          if(!disposed&&id===revision)await identity();
        }catch(e){
          if(id===revision)error.textContent=e.message;
          for(const el of controls)el.disabled=false;
        }
      }
      if(!who)actions.append(h('button.btn.btn-primary',{on:{click:()=>ctx.openWalletDialog(net)}},'Connect wallet'));
      else if(who!==wallet)actions.append(h('button.btn.btn-secondary',{'aria-pressed':String(profile.followed),
        on:{click:()=>submit(profile.followed?'unfollow':'follow',wallet)}},profile.followed?'Unfollow':'Follow'));
      else{
        const input=h('input.input',{maxLength:18,placeholder:'username',required:true,pattern:'[A-Za-z][A-Za-z0-9_]{2,17}',value:profile.username});
        const xInput=h('input.input',{maxLength:80,placeholder:'@handle',required:true,autocomplete:'off',
          autocapitalize:'none',spellcheck:false,value:profile.xHandle??''});
        const linkX=e=>{
          e.preventDefault();
          const value=xInput.value.trim().replace(/^(?:https?:\/\/)?(?:www\.)?(?:x|twitter)\.com\//i,'').replace(/^@/,'').replace(/\/$/,'').toLowerCase();
          if(!/^[a-z0-9_]{1,15}$/.test(value)){error.textContent='Enter your @handle or X profile URL.';return;}
          submit('x',value);
        };
        actions.append(h('details',h('summary',profile.username?'Edit username':'Set username'),
          h('form',{on:{submit:e=>{e.preventDefault();submit('username',input.value.trim().toLowerCase());}}},
            h('label','Public username',input),h('small','3–18 letters, numbers or underscores. Start with a letter.'),
            h('button.btn.btn-primary',{type:'submit'},'Sign username'),
            profile.username?h('button.btn.btn-secondary',{type:'button',on:{click:()=>submit('username','')}},'Sign to remove'):null)));
        actions.append(h('details',h('summary',profile.xHandle?'Manage X':'Link X'),
          h('form',{on:{submit:linkX}},h('label','Public X profile',xInput),
            h('small',profile.xEnabled?'Sign with your wallet, then confirm on X to publish the link.':'Your wallet signature publishes this link. X ownership is unverified.'),
            h('button.btn.btn-primary',{type:'submit'},profile.xEnabled?'Sign and continue to X':'Sign to publish'),
            profile.xHandle?h('button.btn.btn-secondary',{type:'button',on:{click:()=>submit('x','')}},'Sign to unlink X'):null)));
      }
    }catch(e){if(id===revision){error.textContent=e.message;actions.append(h('button.btn.btn-secondary',{on:{click:identity}},'Retry'));}}
  }

  // Filtering never switches the connected wallet or links EVM and Solana accounts.
  const networks=source.networks().filter(n=>(n.kind==='solana')===sol);
  if(!networks.length)networks.push(net);
  let tab='Holdings',limit=12,scope='',days=7;
  const tabs=h('div.wallet-tabs',{role:'group','aria-label':'Profile sections'});
  const filter=chainFilter(networks,value=>{scope=value;limit=12;load();});
  const content=h('section.hub-box.wallet-history');
  const root=h('div.wallet-page',header,h('div.wallet-toolbar',tabs,networks.length>1?filter.root:null),content);
  const fees=feeCards(ctx,route),cache=new Map(),positions=new Map();
  const hint=text=>h('p.hint',text);
  const key=(chain,address)=>chain+':'+canonical(address);
  const selected=()=>networks.filter(n=>!scope||n.key===scope);
  const history=()=>tab==='Holdings'||tab==='Activity';
  const positionQueue=[];
  let reading=0;
  async function nextPosition(){
    if(disposed||reading>=3||!positionQueue.length)return;
    const {t,entry}=positionQueue.shift();
    reading++;
    try{
      const params=new URLSearchParams({network:t.network,token:t.address,author:wallet});
      const {position:p}=await ctx.api('terminal?'+params);
      if(p)entry.position=p;
    }catch{/* Unknown basis and unavailable positions never imply a gain. */}
    finally{entry.done=true;entry.resolve();entry.paint();reading--;nextPosition();}
  }
  function position(t,rate,amount){
    const id=key(t.network,t.address);
    let entry=positions.get(id);
    const cell=h('span.profile-pnl',{title:'Unrealized change based on indexed cost'});
    if(!entry||entry.done&&Date.now()-entry.at>60000){
      entry={at:Date.now()};
      entry.ready=new Promise(resolve=>{entry.resolve=resolve;});
      positions.set(id,entry);positionQueue.push({t,entry});
    }
    entry.paint=()=>{
      const basis=entry.position;
      const open=basis?.basisKnown?basis:basis?.tracked;
      const value=open?.unrealizedQuote!=null&&Number(basis.balance)===amount&&rate>0?Number(open.unrealizedQuote)*rate:null;
      cell.textContent=value==null?(entry.done?'—':'…'):(value>0?'+':value<0?'−':'')+dollars(Math.abs(value));
      if(value!=null&&basis.tracked){
        cell.append(h('small.muted',' · Partial'));
        cell.title='Cost tracked for '+compact(open.balance)+' of '+compact(amount)+' tokens. '+basis.reason;
      }
      if(value==null&&entry.done)cell.title=basis?.reason||'Position history unavailable';
      if(value)cell.classList.add(value>0?'gain':'loss');
    };
    entry.paint();nextPosition();
    return cell;
  }
  function nativeHoldings(chains){
    const tiles=[],retry=[];
    let total=0,partial=false;
    for(const n of chains){
      if(!n.nativeCurrency)continue;
      const entry=cache.get('Native:'+n.key),asset=entry?.native;
      const amount=asset?Number(asset.balance):null;
      const value=amount===0?0:asset?.usd>0?amount*asset.usd:null;
      if(entry?.failed)retry.push(n);
      if(value==null||entry?.failed||entry?.pending)partial=true;
      if(value!=null)total+=value;
      const symbol=n.nativeCurrency.symbol;
      tiles.push(h('div.native-tile',chainLabel(n.key,n.name),
        h('strong',{title:asset?asset.balance+' '+symbol:''},assetIcon(symbol),
          amount==null?(entry?.failed?'Unavailable':'Loading…'):amount.toLocaleString('en-US',{maximumSignificantDigits:8})+' '+symbol),
        h('small',entry?.failed&&asset?'Last known balance':asset&&value==null?'Price unavailable':dollars(value))));
    }
    if(!tiles.length)return null;
    return {partial,total,root:h('section.native-holdings',
      h('div.native-head',h('h3','Native assets'),h('small',partial?'Partial estimate':'Estimated value'),h('b',partial&&!total?'—':dollars(total))),
      h('div.native-grid',tiles),
      retry.length?h('button.btn.btn-secondary',{on:{click:()=>load('native')}},'Retry native balances'):null)};
  }
  function draw(){
    const chains=selected(),keys=new Set(chains.map(n=>n.key));
    const visible=source.tokens().filter(t=>keys.has(t.network)&&!t.hidden);
    const incomplete=new Set(chains.filter(n=>source.errors().includes(n.name)).map(n=>n.name));
    const status=h('div.profile-status',{role:'status'});
    function warn(){
      if(incomplete.size)status.append(hint('Some data may be delayed on '+[...incomplete].join(', ')+'.'));
    }
    const byCreator=chains.flatMap(n=>creatorTokens(visible,wallet,n.key)).sort((a,b)=>launchTime(b)-launchTime(a));
    if(!history()){
      const showFees=tab==='Creator fees';
      const grid=h('div.hub-columns',byCreator.slice(0,limit).map(t=>h('section.hub-box',listing(t,source),showFees?fees(t,true):null)));
      content.replaceChildren(h('h2',tab+' · '+byCreator.length),status);
      warn();
      if(showFees)content.append(hint('Lifetime fees for these launches include all recipients and past payouts.'));
      if(byCreator.length)content.append(grid);
      else if(!incomplete.size)content.append(hint('No public launches for this wallet on the selected chains.'));
      if(byCreator.length>limit)content.append(h('button.btn.btn-secondary',{on:{click:()=>{limit+=12;draw();}}},'Show more launches'));
      return;
    }
    const holdings=tab==='Holdings',listed=new Map(visible.map(t=>[key(t.network,t.address),t]));
    const rows=[],failed=[],delayed=[],series=[];
    let total=0,priced=0,pending=0,completeHistory=true;
    for(const n of chains){
      const entry=cache.get(tab+':'+n.key);
      if(!entry||entry.pending)pending++;
      if(!entry)continue;
      if(entry.failed)failed.push(n);
      if(entry.partial&&!entry.failed){incomplete.add(n.name);delayed.push(n);}
      if(!entry.rows)continue;
      if(holdings){
        if(!entry.history)completeHistory=false;
        for(const asset of entry.history??[]){
          const token=listed.get(key(n.key,asset.address));
          if(!token){completeHistory=false;continue;}
          series.push({points:asset.points,rate:usdRate(token)});
        }
      }
      for(const row of entry.rows){
        const t=listed.get(key(n.key,row.address??row.token));
        if(!t){incomplete.add(n.name);continue;}
        const amount=Number(holdings?row.balance:row.tokenAmount),rate=usdRate(t);
        const value=holdings?pricing(t).price*amount*rate:Number(row.quoteAmount)*rate;
        const ok=rate>0&&Number.isFinite(value)&&value>0;
        if(ok){total+=value;priced++;}
        rows.push({t,row,amount,rate,value:ok?value:null,network:n,order:holdings?(ok?value:-1):row.timestamp});
      }
    }
    rows.sort((a,b)=>b.order-a.order);
    content.replaceChildren(status);
    if(pending)status.append(hint('Updating '+pending+' of '+chains.length+' chains…'));
    if(failed.length)status.append(hint('Unavailable on '+failed.map(n=>n.name).join(', ')+'. Showing any saved results.'),
      h('button.btn.btn-secondary',{on:{click:()=>load('failed')}},'Retry unavailable chains'));
    warn();
    if(delayed.length&&!pending)status.append(h('button.btn.btn-secondary',{on:{click:()=>load('partial')}},'Retry delayed chains'));
    const partial=pending||failed.length||incomplete.size;
    if(holdings){
      const native=nativeHoldings(chains);
      const combined=total+(native?.total??0);
      const incompleteTotal=partial||native?.partial||priced<rows.length;
      const value=incompleteTotal&&!combined?'—':dollars(combined);
      content.append(h('div.profile-summary',
        h('div',h('small',incompleteTotal?'Estimated holdings · partial':'Estimated holdings'),h('strong.wallet-value',value)),
        h('div',h('small','Elpida tokens'),h('strong',rows.length|| (partial?'—':'0'))),
        h('div',h('small','Launches'),h('strong',incomplete.size&&!byCreator.length?'—':byCreator.length))));
      if(native)content.append(native.root);
      if(priced<rows.length)content.append(hint(priced+' of '+rows.length+' tokens priced. Unpriced tokens are excluded from the total.'));
      if(completeHistory&&!partial&&series.length&&priced===rows.length){
        // The latest point uses the same spot prices as the holdings table.
        const last=series.reduce((sum,s)=>sum+(s.points.at(-1)?.[1]??0)*s.rate,0);
        if(Number.isFinite(last))series.push({points:[[Math.floor(Date.now()/1000),total-last]],rate:1});
        const chart=portfolioGraph(series,days,d=>{days=d;draw();content.querySelector('.profile-periods button[aria-pressed="true"]')?.focus({preventScroll:true});},native?null:content.querySelector('.wallet-value'));
        if(chart)content.append(chart);
      }
      if(rows.length)content.append(h('div.profile-line.profile-columns',h('span','Token'),h('span','Balance'),h('span.profile-price','Price'),h('span','Value'),h('span','Unrealized P&L'),h('span','Share')));
    }else{
      content.append(h('h2','Recent trades'),hint('Up to 100 indexed trades per chain. USD estimates use current exchange rates.'));
    }
    if(!rows.length&&!partial)content.append(hint(holdings?'No Elpida tokens held on the selected chains.':'No recent trades on the selected chains.'),h('a.hub-link',{href:'#/'},'Explore tokens →'));
    for(const item of rows.slice(0,limit)){
      if(holdings){
        content.append(holdingLine(item,source,position,()=>{
          const {t,amount}=item,entry=positions.get(key(t.network,t.address));
          Promise.all([import('./pnl-share.mjs'),entry?.ready]).then(([{openShare:openStudio}])=>{
            if(disposed||document.querySelector('.pnl-studio'))return;
            openStudio({token:t,network:item.network,wallet,identity:name.textContent,ctx,
              position:Number(entry?.position?.balance)===amount?entry.position:null,
              balance:item.row.balance,href:source.tokenHref(t)});
          });
        }));
        continue;
      }
      const {t,row,amount,network:n,value}=item;
      content.append(h('a.wallet-row-link.profile-trade',{href:source.tokenHref(t)},avatar(t),
        h('span.wallet-asset',h('strong',t.symbol),chainLabel(n.key,n.name)),
        h('b.'+(row.side==='buy'?'gain':'loss'),row.side==='buy'?'Buy ':'Sell ',compact(amount)),
        h('span',dollars(value)),h('small',new Date(row.timestamp*1000).toLocaleString())));
    }
    if(rows.length>limit)content.append(h('button.btn.btn-secondary',{on:{click:()=>{limit+=50;draw();}}},'Show more'));
  }
  // A transient index error can clear well before the next full page refresh.
  // Retry only the affected read, keeping saved data labelled until it succeeds.
  const retryDelays=[6000,15000];
  async function readChain(section,network,attempt=0){
    const id=section+':'+network,existing=cache.get(id);
    const visible=()=>!disposed&&tab===(section==='Native'?'Holdings':section)&&(!scope||scope===network);
    clearTimeout(existing?.timer);
    cache.set(id,{...existing,pending:true,timer:null});
    let entry;
    try{
      const result=await ctx.api('identity/'+section.toLowerCase(),{network,wallet});
      if(section==='Native'){
        if(!result?.balance||!Number.isFinite(Number(result.balance)))throw Error('Missing native balance');
        entry={native:result,at:Date.now()};
      }else{
        if(!Array.isArray(result?.rows))throw Error('Missing index');
        entry={rows:result.rows,history:result.history,partial:result.partial,at:Date.now()};
      }
    }catch{
      entry={...existing,pending:false,timer:null,failed:true,at:Date.now()};
    }
    if(disposed)return;
    cache.set(id,entry);
    if(!visible())return;
    if((entry.failed||entry.partial)&&attempt<retryDelays.length){
      entry.timer=setTimeout(()=>{
        entry.timer=null;
        if(visible()&&!document.hidden&&cache.get(id)===entry)readChain(section,network,attempt+1);
      },retryDelays[attempt]);
      entry.timer.unref?.();
    }
    draw();
  }
  function load(retry){
    if(history())for(const n of selected()){
      if(tab==='Holdings'&&n.nativeCurrency){
        const current=cache.get('Native:'+n.key);
        const due=!current||Date.now()-current.at>=(current.failed?20000:60000);
        if(!current?.pending&&(retry?retry==='native'&&current?.failed:due))readChain('Native',n.key);
      }
      if(retry==='native')continue;
      const existing=cache.get(tab+':'+n.key);
      if(existing?.pending)continue;
      if(retry){
        if(!existing?.[retry]||retry==='partial'&&existing.failed)continue;
      }else if(existing&&Date.now()-existing.at<(existing.failed||existing.partial?20000:60000))continue;
      readChain(tab,n.key);
    }
    draw();
  }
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
  return {root,update,dispose(){
    disposed=true;filter.close();
    for(const entry of cache.values())clearTimeout(entry.timer);
  }};
}
