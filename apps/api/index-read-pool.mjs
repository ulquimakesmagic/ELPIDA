// Private, read-only RPC transport. A failing legacy scan never destroys a sibling's provider.
import { JsonRpcProvider } from 'ethers';
import { configuredIndexRpcUrls, serverRpcUrls } from '../../packages/core/mainnets.mjs';

const unique = urls => [...new Set(urls.filter(Boolean))];
const bnbLogs = ['https://56.rpc.thirdweb.com','https://bsc.api.pocket.network','https://bsc-mainnet.gateway.tatum.io'];
const methods = new Set(['eth_chainId','eth_blockNumber','eth_getBlockByNumber','eth_getBlockByHash',
  'eth_getLogs','eth_call','eth_getCode','eth_getBalance','eth_getTransactionReceipt','eth_getTransactionByHash']);
const hex = n => '0x'+n.toString(16);
const quantity = s => /^0x[0-9a-f]+$/i.test(s) ? Number(s) : NaN;
const exhausted = () => Object.assign(new Error('No healthy indexing RPC for this read.'),{code:'SERVER_ERROR'});
// A call the contract itself refused (21 Dec 2026). The indexer expects some (pairKind() on a plain token, feeUsdc() on
// an older factory) and catches them. Counting one as an RPC failure put every state RPC on cooldown, so the next call
// in the same block found none: BNB's index stopped at block 137,406,025, a launch paired with a token.
class Reverted extends Error { constructor(error){ super('execution reverted'); this.rpcError=error; } }
const isRevert = e => e && (e.code===3 || /revert/i.test(String(e.message??'')));

export function indexPools(net, env) {
  const id = net.chainId;
  const archive = String(env['ELPIDA_INDEX_ARCHIVE_'+id] ?? '').split(',').map(s=>s.trim()).filter(Boolean);
  const state = serverRpcUrls(net,{...env,['ELPIDA_RPC_'+id]:unique([...archive,...serverRpcUrls(net,env)]).join(',')});
  const scan = configuredIndexRpcUrls(net,env);
  const logs = unique([...(id===56 ? bnbLogs : []),...scan,...state,net.rpcUrl,...(net.rpcFallbacks??[])]);
  const headers = unique([...(id===56 ? [net.rpcUrl] : []),...state,...scan]);
  for(const url of unique([...logs,...headers])){
    let parsed;
    try { parsed=new URL(url); } catch { throw new Error('Invalid index endpoint'); }
    if(parsed.protocol!=='https:' || parsed.username || parsed.password || parsed.hash) throw new Error('Unsafe index endpoint');
  }
  return {logs,headers,state:unique([...state,...scan])};
}

export class IndexReadPool extends JsonRpcProvider {
  constructor(net, env, request=fetch) {
    super('https://index.invalid',net.chainId,{batchMaxCount:1,cacheTimeout:-1,staticNetwork:true});
    this.idExpected=net.chainId;
    this.pools=indexPools(net,env);
    this.requestRpc=request;
    this.heads=new Map();
    this.lastFailure=null;
    this.validUntil=new Map();
    this.cooldown=new Map();
    this.preferred=new Map();
    this.abortPool=new AbortController();
  }
  destroy(){ this.abortPool.abort(); super.destroy(); }
  async rpc(url,payload){
    const res=await this.requestRpc(url,{method:'POST',redirect:'error',
      headers:{'content-type':'application/json'},body:JSON.stringify(payload),
      signal:AbortSignal.any([this.abortPool.signal,AbortSignal.timeout(6500)])});
    if(!res.ok) throw exhausted();
    const data=await res.json();
    if(data.id===payload.id && payload.method==='eth_call' && isRevert(data.error)) throw new Reverted(data.error);
    if(data.id!==payload.id || data.error || data.result==null) throw exhausted();
    return data.result;
  }
  async checked(url,payload){
    if(!(this.validUntil.get(url)>Date.now())){
      const chain=await this.rpc(url,{jsonrpc:'2.0',method:'eth_chainId',params:[],id:0});
      if(quantity(chain)!==this.idExpected)throw exhausted();
      this.validUntil.set(url,Date.now()+60000);
    }
    const {method,params}=payload;
    // A lagging replica can return an empty success for a range above its own tip.
    if(method==='eth_getLogs' && quantity(params[0].toBlock)>(this.heads.get(url)??-1)){
      const current=async()=>quantity(await this.rpc(url,{jsonrpc:'2.0',id:0,method:'eth_blockNumber',params:[]}));
      let height=await current();
      const gap=quantity(params[0].toBlock)-height;
      if(gap>0 && gap<=8){
        await new Promise(resolve=>setTimeout(resolve,750));
        height=await current();
      }
      if(!(height>=quantity(params[0].toBlock)))throw exhausted();
      this.heads.set(url,height);
    }
    // A call at a block: the endpoint must have reached it, so that a revert there is the contract's answer.
    if(method==='eth_call' && Number.isFinite(quantity(params[1])) && quantity(params[1])>(this.heads.get(url)??-1)){
      const height=quantity(await this.rpc(url,{jsonrpc:'2.0',id:0,method:'eth_blockNumber',params:[]}));
      if(!(height>=quantity(params[1])))throw exhausted();
      this.heads.set(url,height);
    }
    const result=await this.rpc(url,payload);
    if(method==='eth_getLogs'){
      const {fromBlock,toBlock}=params[0];
      if(!Array.isArray(result)||result.some(l=>!l.blockHash||!l.transactionHash||l.removed||
        !Number.isSafeInteger(quantity(l.blockNumber))||quantity(l.blockNumber)<quantity(fromBlock)||
        quantity(l.blockNumber)>quantity(toBlock))) throw exhausted();
    }
    if(method==='eth_getBlockByNumber' && (!result.hash || (params[0].startsWith('0x') &&
      quantity(result.number)!==quantity(params[0])))) throw exhausted();
    if(method==='eth_blockNumber'){
      if(!Number.isSafeInteger(quantity(result)))throw exhausted();
      this.heads.set(url,quantity(result));
    }
    if(method==='eth_chainId'&&quantity(result)!==this.idExpected)throw exhausted();
    if(method==='eth_call'&&result==='0x')throw exhausted();
    return result;
  }
  async read(payload){
    const {method,params}=payload;
    if(!methods.has(method))throw new Error('Index transport only supports reads');
    const group=method==='eth_getLogs'?'logs':method==='eth_call'||method==='eth_getCode'?'state':'headers';
    const filter=group==='logs'?params[0]:null;
    const from=quantity(filter?.fromBlock), to=quantity(filter?.toBlock);
    const size=to-from+1;
    const pool=this.pools[group];
    const candidates=unique([this.preferred.get(group),...pool]);
    for(const url of candidates){
      const key=group+':'+url;
      if(this.cooldown.get(key)>Date.now())continue;
      const alchemy=new URL(url).hostname.endsWith('.g.alchemy.com');
      // Bound the number of free-tier calls. Never fan a BNB archive scan into hundreds of requests.
      if(alchemy && size>200)continue;
      let step=alchemy ? 10 : Infinity;
      if(this.idExpected===56 && url===bnbLogs[1])step=500;
      if(this.idExpected===56 && url===bnbLogs[2])step=100;
      try{
        let result;
        // Some public providers have different limits even behind the same load balancer.
        if(size>step){
          result=[];
          for(let i=from;i<=to;i+=step){
            const range={...filter,fromBlock:hex(i),toBlock:hex(Math.min(i+step-1,to))};
            result.push(...await this.checked(url,{...payload,params:[range]}));
          }
        }else result=await this.checked(url,payload);
        // Retry the wider log endpoints first once their cooldown expires.
        if(!(size>step))this.preferred.set(group,url);
        return result;
      }catch(error){
        if(this.destroyed)throw exhausted();
        // A revert is the contract's answer, unless this endpoint is behind the block asked about.
        if(error instanceof Reverted && this.reachedTag(url,params[1]))throw error;
        this.cooldown.set(key,Date.now()+6000);
      }
    }
    this.lastFailure={method,at:new Date().toISOString()};
    throw exhausted();
  }
  /** Whether `url` has served a head at or past `tag` (a block number); 'latest' and other names always count. */
  reachedTag(url,tag){
    const n=typeof tag==='string'?quantity(tag):NaN;
    return !Number.isFinite(n) || (this.heads.get(url)??-1)>=n;
  }
  async _send(payload){
    return Promise.all([payload].flat().map(async p=>{
      try { return {id:p.id,jsonrpc:'2.0',result:await this.read(p)}; }
      catch(error){ if(error instanceof Reverted)return {id:p.id,jsonrpc:'2.0',error:error.rpcError}; throw error; }
    }));
  }
}
