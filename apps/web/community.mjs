import { h } from './ui.mjs';
import { creatorLink } from './pulse.mjs';

export const sameAuthor = (a,b) => !!a && !!b && (/^0x[0-9a-f]{40}$/i.test(a) ? a.toLowerCase()===b.toLowerCase() : a===b);
export function repliesTo(rows,id) {
  const votes = new Map();
  for(const m of rows) if(!m.hidden && m.replyTo===id && ['Yes','No','♥'].includes(m.text)) {
    const type=m.text==='♥'?'like':'vote';
    const key=type+m.author;
    if(!votes.has(key)||votes.get(key).id<m.id) votes.set(key,m);
  }
  return label=>[...votes.values()].filter(m=>m.text===label).length;
}

export function projectLinks(ctx,token,chain,summary) {
  const address=encodeURIComponent(token.address);
  const url='/token/'+encodeURIComponent(chain)+'/'+address;
  const news=h('section.hub-news',{hidden:true});
  const links=h('div.hub-token-links',
    token.creator?h('a.hub-link',{href:creatorLink({...token,network:chain})},'Creator profile →'):null,
    h('a.hub-link',{href:url+'/card.png',download:token.symbol+(token.graduated?'-graduation':'-profile')+'.png'},
      token.graduated?'Save graduation graphic ↓':'Save token graphic ↓'));
  const box=h('div',links,news);
  if(ctx.mode==='testnet' && token.creator) {
    const load=async()=>{
      try {
        const {pins}=await ctx.api('chat?network='+encodeURIComponent(chain)+'&token='+address+'&pins=1');
        if(!box.isConnected || !pins) return;
        const entries=[];
        for (const [tag,m] of Object.entries(pins)) {
          if(m.hidden || !sameAuthor(token.creator,m.author)) continue;
          const body=m.text.slice(tag.length+1).trim();
          if (tag==='Theme') {
            if(['Lime','Tide','Ember','Iris'].includes(body)) summary.dataset.palette=body;
          } else if(tag==='Live') {
            if (/^https:\/\/(www\.)?(youtube\.com\/watch\?v=|twitch\.tv\/)[\w-]+$/.test(body))
              entries.push(h('a.hub-link',{href:body,target:'_blank',rel:'noopener noreferrer nofollow'},'Creator stream ↗'));
          } else if(['Update','Roadmap'].includes(tag)) {
            entries.push(h('div',h('small','Creator · '+tag),h('p',body)));
          }
        }
        news.replaceChildren(...entries);news.hidden=!entries.length;
      } catch { /* Chat availability does not affect the trading page. */ }
    };
    queueMicrotask(load);
  }
  return box;
}

export function mobileTrade(trade,chart) {
  function move(target,side) {
    if (side) target.querySelector('[data-side="'+side+'"]')?.click();
    target.scrollIntoView({block:'start'});
    const focus=side?target.querySelector('[data-side="'+side+'"]'):chart.querySelector('button');
    focus?.focus({preventScroll:true});
  }
  return h('nav.hub-trade',{ 'aria-label':'Trading shortcuts' },
    h('button.btn.btn-secondary',{on:{click:()=>move(chart)}},'Chart'),
    ...['Buy','Sell'].map(label=>h('button.btn.btn-secondary',{on:{click:()=>move(trade,label.toLowerCase())}},label)));
}
