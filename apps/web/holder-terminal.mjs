import {h,number,compact,fmtValue,fmtMarketCap,usdRate} from './ui.mjs';
export function holderTerminal(ctx,token,{onMarket}={}){
 const network=ctx.currentChain(),author=ctx.mode==='testnet'?ctx.wallet.address:ctx.state.wallet;
 const positionBody=h('div',h('p.small.muted','Loading your position…')),position=h('section.panel.position-panel',{'aria-labelledby':'position-title'},h('h2#position-title','Your position'),positionBody);
 async function load(){try{const data=await ctx.api(`terminal?network=${encodeURIComponent(network)}&token=${token.address}${author?`&author=${encodeURIComponent(author)}`:''}`);if(!position.isConnected)return;if(data.market)onMarket?.(data.market);
   // The position comes from the server's index, so it needs only the wallet address. A wallet whose own chain read
   // failed (state.walletReadError, e.g. a busy RPC) still has an address: show its position, not 'Connect a wallet'
   // (Malik's Ethereum Sepolia test, 15 Nov).
   if(!author||(ctx.state.disconnected&&!ctx.state.walletReadError)){positionBody.replaceChildren(h('p.muted','Connect a wallet to see your holdings, entry market cap and P&L.'));}
   else {const p=data.position,field=(label,value)=>h('div.position-stat',h('span.meta',label),h('strong',value));
    const open=p?.basisKnown?p:p?.tracked;
    const coverage=p?.tracked?'Cost tracked for '+compact(open.balance)+' of '+compact(p.balance)+' tokens. ':'';
    const sign=Number(open?.unrealizedQuote)>=0?'+':'',pnlValue=value=>{const rate=usdRate(token),v=Math.abs(Number(value));return rate!==null&&v*rate>0&&v*rate<0.01?'$'+number(v*rate,6):fmtValue(v,token);};
    positionBody.replaceChildren(
      h('div.position-grid',field('Tokens held',compact(p?.balance??0)+' '+token.symbol),
        field('Share of total supply',number(Number(p?.supplyShare??0)*100,4)+'%'),
        field('Position value',fmtValue(p?.valueQuote??0,token)),
        field(p?.tracked?'Tracked entry MC':'Average entry MC',open?.entryMarketCapQuote==null?'—':fmtMarketCap(token,open.entryMarketCapQuote))),
      h('div.position-pnl',{'data-dir':open?(sign?'up':'down'):'unknown'},
        h('span',p?.tracked?'Tracked open P&L':'Unrealized P&L'),
        h('strong',open?`${sign||'-'}${pnlValue(open.unrealizedQuote)} (${sign}${number(open.unrealizedPercent,2)}%)`:
          Number(p?.balance)===0?'No open position':'Unknown cost basis')),
      h('p.small.muted',coverage+(p?.reason??'Position data unavailable.')),
      ...(open?[h('p.hint',(p.realizedQuote==null?'':`Realized P&L: ${fmtValue(p.realizedQuote,token)}. `)+
        (usdRate(token)===null?'Values use the trading-pair asset.':'USD values use the current conversion rate.'))]:[]));
    if(p&&(Number(p.balance)>0||Number(p.investedQuote)>0)){
      positionBody.append(h('button.btn.btn-secondary.pnl-launch',{type:'button',on:{click:async()=>{
        const {openShare:openStudio}=await import('./pnl-share.mjs');
        if(!position.isConnected)return;
        openStudio({ctx,token,wallet:author,position:p,network:ctx.networkByKey?.(network)??{key:network,name:network},
          href:'#/token/'+token.address+(network==='local'?'':'?network='+encodeURIComponent(network))});
      }}},'Share PnL ↗'));
    }
   }
  }catch(e){positionBody.replaceChildren(h('p.small.muted','Position data is temporarily unavailable.'),h('button.btn.btn-secondary.btn-sm',{type:'button',on:{click:load}},'Retry'));}}
 load();return {position};
}
