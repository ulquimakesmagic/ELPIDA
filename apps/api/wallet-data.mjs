import {PublicKey} from '@solana/web3.js';
import {formatUnits} from 'ethers';
import {TOKEN_PROGRAM,TOKEN_2022_PROGRAM} from '../../packages/solana/client.mjs';
import {isHiddenToken} from '../../packages/core/hidden-tokens.mjs';

async function solBalances(index,owner){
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

export async function walletData({op,network,owner,publicIndex,solanaIndex}){
  const sol=network.startsWith('solana-');
  const entries=sol?[]:publicIndex.all(network);
  const ready=entries.filter(e=>e.validated&&!e.error);
  const indexes=sol?[solanaIndex]:ready.map(e=>e.index);
  if(!indexes.length||!indexes[0])throw Error('Network index unavailable.');
  const partial=sol?!!solanaIndex.lastError:ready.length!==entries.length||
    ready.some(e=>!(Date.parse(e.lastSuccess)>=Date.now()-180000));
  try{
    if(op==='holdings'){
      const rows=sol?await solBalances(solanaIndex,owner):publicIndex.balancesOf(network,owner);
      return {partial,rows:rows.filter(t=>!isHiddenToken(network,t.address))};
    }
    const rows=indexes.flatMap(index=>index.walletTrades(owner))
      .filter(t=>!isHiddenToken(network,t.token))
      .sort((a,b)=>b.timestamp-a.timestamp).slice(0,100)
      .map(({token,side,timestamp,tokenAmount,hash})=>({token,side,timestamp,tokenAmount,hash}));
    return {partial,rows};
  }catch{throw Error('Wallet data unavailable. Try again later.');}
}
