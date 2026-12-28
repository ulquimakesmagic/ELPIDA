import {indexFreshness} from './public-indexer.mjs';
import {PublicKey} from '@solana/web3.js';
import {formatUnits} from 'ethers';
import {TOKEN_PROGRAM,TOKEN_2022_PROGRAM} from '../../packages/solana/client.mjs';
import {isHiddenToken} from '../../packages/core/hidden-tokens.mjs';

export async function solBalances(index,owner){
  const listed=new Set(index.listings().map(t=>t.address));
  const accounts=await Promise.all([TOKEN_PROGRAM,TOKEN_2022_PROGRAM].map(program=>
    index.connection.getParsedTokenAccountsByOwner(new PublicKey(owner),{programId:new PublicKey(program)},'confirmed')));
  const sums=new Map();
  for(const result of accounts)for(const {account} of result.value){
    const {mint,tokenAmount}=account.data.parsed.info;
    if(!listed.has(mint))continue;
    sums.set(mint,{amount:(sums.get(mint)?.amount??0n)+BigInt(tokenAmount.amount),decimals:tokenAmount.decimals});
  }
  return [...sums].filter(([,v])=>v.amount>0n).map(([address,v])=>({address,balance:formatUnits(v.amount,v.decimals)}));
}

const SOLANA_USDC='EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
/** A Solana wallet's USDC (its cash balance on the site and the bot), as decimal text. */
export async function solanaUsdc(index,owner){
  const r=await index.connection.getParsedTokenAccountsByOwner(new PublicKey(owner),{mint:new PublicKey(SOLANA_USDC)},'confirmed');
  return formatUnits(r.value.reduce((sum,{account})=>sum+BigInt(account.data.parsed.info.tokenAmount.amount),0n),6);
}

export async function walletData({op,network,owner,publicIndex,solanaIndex}){
  const sol=network.startsWith('solana-');
  const entries=sol?[]:publicIndex.all(network);
  // A failed RPC poll doesn't erase the last committed transfers or trades.
  // A deployment must still have passed validation and a successful sync.
  const ready=entries.filter(e=>e.validated&&Number.isFinite(Date.parse(e.lastSuccess)));
  const indexes=sol?[solanaIndex]:ready.map(e=>e.index);
  if(!indexes.length||!indexes[0])throw Error('Network index unavailable.');
  const partial=sol?!!solanaIndex.lastError:ready.length!==entries.length||
    ready.some(e=>indexFreshness(e).stale);
  try{
    if(op==='holdings'){
      if(sol)return {partial,rows:(await solBalances(solanaIndex,owner)).filter(t=>!isHiddenToken(network,t.address))};
      const rows=indexes.flatMap(index=>index.balancesOf(owner)).filter(t=>!isHiddenToken(network,t.address))
        .map(row=>({...row,network}));
      const history=[];
      // Never turn incomplete price history into a zero balance.
      for(const index of indexes){
        let series;
        try{series=index.walletHistory?.(owner);}catch{return {partial,rows};}
        if(!series)return {partial,rows};
        history.push(...series.filter(t=>!isHiddenToken(network,t.address)));
      }
      return {partial,rows,history};
    }
    const rows=indexes.flatMap(index=>index.walletTrades(owner))
      .filter(t=>!isHiddenToken(network,t.token))
      .sort((a,b)=>b.timestamp-a.timestamp).slice(0,100)
      .map(({token,side,timestamp,tokenAmount,quoteAmount,quoteSymbol,hash})=>({token,side,timestamp,tokenAmount,quoteAmount,quoteSymbol,hash}));
    return {partial,rows};
  }catch{throw Error('Wallet data unavailable. Try again later.');}
}

// Spot balances are independent of indexed launch tokens and their historical series.
export function nativeBalanceReader({publicIndex,solanaIndex,priceSnapshot,timeout=5000}){
  const cache=new Map();
  async function read(net,owner){
    if(net.kind==='solana'){
      if(solanaIndex?.network.key!==net.key)throw Error('Solana unavailable.');
      const amount=await solanaIndex.connection.getBalance(new PublicKey(owner),'confirmed');
      if(!Number.isSafeInteger(amount)||amount<0)throw Error('Invalid lamport balance.');
      return BigInt(amount);
    }
    const provider=publicIndex.all(net.key).find(e=>e.validated)?.provider;
    if(!provider)throw Error('Network unavailable.');
    return provider.getBalance(owner);
  }
  return async function native(net,owner){
    const {symbol,decimals}=net.nativeCurrency;
    const key=net.key+':'+owner;
    let entry=cache.get(key);
    if(!entry||Date.now()>=entry.until){
      if(cache.size>=1024)cache.delete(cache.keys().next().value);
      let timer;
      const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Timeout')),timeout);});
      const balance=Promise.race([read(net,owner),deadline]).then(raw=>{
        if(typeof raw!=='bigint'||raw<0n)throw Error('Invalid balance.');
        return formatUnits(raw,decimals);
      }).catch(()=>{
        if(cache.get(key)===entry)cache.delete(key);
        throw Error('Native balance unavailable.');
      }).finally(()=>clearTimeout(timer));
      entry={until:Date.now()+20000,balance};
      cache.set(key,entry);
    }
    const balance=await entry.balance;
    const price=priceSnapshot()[net.key];
    const usd=price?.status==='fresh'&&Number.isFinite(price.usd)&&price.usd>0?price.usd:null;
    return {symbol,balance,usd};
  };
}
