import { JsonRpcProvider, Contract, verifyMessage, keccak256, toUtf8Bytes } from 'ethers';
import { join } from 'node:path';
import { readFileSync, existsSync, writeFileSync, renameSync } from 'node:fs';
import { EvmIndexer, mapLimit } from '../../packages/indexer/evm-indexer.mjs';
import { V4Indexer, verifyV4Deployment } from '../../packages/indexer/v4-indexer.mjs';
import { V4_MODEL } from '../../packages/core/v4-model.mjs';
import { V2Indexer, verifyV2Deployment } from '../../packages/indexer/v2-indexer.mjs';
import { V2_MODEL } from '../../packages/core/v2-economics.mjs';
import { normalizeMetadata } from '../web/metadata.mjs';
import { isDexModel, MODEL_VERSIONS } from '../../packages/core/curve-model.mjs';
import { testnetDexes } from '../../packages/core/uniswap.mjs';
import { configuredIndexRpcUrls, serverRpcUrls } from '../../packages/core/mainnets.mjs';
import { IndexReadPool } from './index-read-pool.mjs';
import { RotatingRpcProvider } from './rotating-provider.mjs';

// A read-only worker per configured deployment. Never accepts user RPCs or private keys.
// How often the public indexes poll, and how many networks sync at once. A trade is visible to the API once the
// network that carries it has been read, so the interval is the freshness of every trade endpoint.
// The EVM networks expose no WebSocket endpoint, so a block is seen no sooner than one poll. 3 s is the floor that
// stays inside the public RPCs' rate limits for four chains; ELPIDA_INDEX_INTERVAL_MS tunes it per deployment.
const TICK_MS=Math.max(1500,Math.min(60000,Number(process.env.ELPIDA_INDEX_INTERVAL_MS)||3000));
// Confirmation depth for the public EVM indexers. 0 reads the newest block, so a trade shows within a tick of being
// mined (one block on Sepolia was 12 s of the 17.5 s measured on 29 Oct 2026). Safe because every scan first re-checks
// the indexed tip's hash and rolls back replaced blocks, trades included. ELPIDA_EVM_CONFIRMATIONS raises it (max 64).
export function evmConfirmations(value=process.env.ELPIDA_EVM_CONFIRMATIONS){const n=Number(value);return Number.isInteger(n)&&n>=0?Math.min(n,64):0;}
const EVM_CONFIRMATIONS=evmConfirmations();
const TICK_CONCURRENCY=Math.max(1,Math.min(8,Number(process.env.ELPIDA_INDEX_CONCURRENCY)||3));

// Keep event logs and headers on the indexing RPC. The archive handles contract state reads.
class ArchiveIndexProvider extends JsonRpcProvider {
  constructor(rpc, chainId, archive, options) { super(rpc, chainId, options); this.archive = archive; }
  call(transaction) { return this.archive.call(transaction); }
  destroy() { this.archive.destroy(); super.destroy(); }
}

// The standby can share one rate-limited event provider across several chains.
// Keep headers on the chain-checked archive and space log RPC calls across deployments.
let nextLogRequest = 0;
export class StandbyLogProvider extends ArchiveIndexProvider {
  getBlock(...args) { return this.archive.getBlock(...args); }
  getCode(...args) { return this.archive.getCode(...args); }
  async _send(payload) {
    const now = Date.now(), start = Math.max(now, nextLogRequest);
    nextLogRequest = start + 450;
    if (start > now) await new Promise(resolve => setTimeout(resolve, start - now));
    if (this.destroyed) throw new Error('Index provider closed');
    return super._send(payload);
  }
}

function indexProvider(rpc, net) {
  if(net?.mainnet && process.env.ELPIDA_INDEX_POOL==='1')return new IndexReadPool(net,process.env);
  const options = { cacheTimeout: -1, batchMaxCount: 1 };
  if (net?.key === 'elysium-mainnet' && process.env.ELPIDA_RPC_99901) {
    return new ArchiveIndexProvider(rpc, 99901, new RotatingRpcProvider(net, process.env, 99901, options), options);
  }
  const archiveUrl = net && process.env[`ELPIDA_INDEX_ARCHIVE_${net.chainId}`];
  if (archiveUrl) {
    if (new URL(archiveUrl).protocol !== 'https:') throw new Error('The index archive requires HTTPS.');
    const Provider = process.env.ELPIDA_STAGING === '1' && process.env.ELPIDA_MODE === 'mainnet' &&
      new URL(rpc).hostname.endsWith('.api.pocket.network') ? StandbyLogProvider : ArchiveIndexProvider;
    return new Provider(rpc, net.chainId, new JsonRpcProvider(archiveUrl, net.chainId, options), options);
  }
  return new JsonRpcProvider(rpc, undefined, options);
}
// One token's inline data: image made every listing 1.1 MB. A listing ships the URL instead; the bytes are
// served once by /api/wallet-logo and cached by the browser.
const INLINE_IMAGE=/^data:image\//i;
export const publicMetadata=(entry,token)=>{
  const metadata=entry.metadata.get(token.address)??{};
  const image=typeof metadata.image==='string'?metadata.image:'';
  return INLINE_IMAGE.test(image)?{...metadata,image:`/api/wallet-logo/${entry.net.key}/${token.address}`,imageInline:true}:metadata;
};
// Use the configured log endpoint's tested limit for cold standby scans only.
export function standbyRange(chainId, fallback, env=process.env) {
  const size=Number(env[`ELPIDA_STAGING_LOG_RANGE_${chainId}`]);
  return Number.isSafeInteger(size) && size>=1 && size<=50000 ? size : fallback;
}

export class PublicIndexer {
  constructor({networks,contracts,dataDir,metadataStore,onTrades,providerFactory=indexProvider,log=console.log,staging=false}){
    this.staging=staging;
    this.entries=new Map();this.legacy=new Map();this.metadataStore=metadataStore;this.log=log;this.stopping=false;
    this.providerFactory=providerFactory;this.rpcs=new Map();this.onTrades=onTrades??null;
    // Set by the server (apps/api/stock-prices.mjs): marks real stock pairs 'xstock' with their dollar rate.
    this.decorate=(key,t)=>t;
    // A mainnet chain has only its ELPIDA V2 launchpad (no curve `shared`): the V2 index is then the network's main entry.
    for(const net of networks.filter(n=>n.shared?.factory||n.v2?.shared?.factory&&n.v4?.poolManager)){
      // ELPIDA_INDEX_RPC_<chainId> (comma-separated) is for the indexer alone: its log scans need wide block ranges,
      // which free plans such as Alchemy's (10 blocks per eth_getLogs) refuse, while the keeper and prices keep
      // ELPIDA_RPC_<chainId>. Otherwise an operator override is used alone, else the network's RPC and its fallbacks.
      const indexRpcs=configuredIndexRpcUrls(net,process.env);
      const override=process.env['ELPIDA_RPC_'+net.chainId],list=indexRpcs.length?indexRpcs:override?serverRpcUrls(net,process.env):[net.rpcUrl,...(net.rpcFallbacks??[])];
      this.rpcs.set(net.key,{list,index:0,failures:0});
      const provider=providerFactory(list[0],net);
      if(!net.shared?.factory){this.entries.set(net.key,openV2Entry({net,provider,dataDir}));
        // The low-cap launchpad (7 Dec 2026) is a second, current launchpad of the network: its own index and database, listed beside V2.3's, not legacy.
        this.legacy.set(net.key,[...(net.v2.lowcap?.factory?[openV2Entry({net,provider,dataDir,deployment:net.v2.lowcap})]:[]),...(net.v2.previous??[]).filter(d=>d?.factory).map(deployment=>openV2Entry({net,provider,dataDir,deployment,legacy:true}))]);
        if(staging)for(const entry of this.all(net.key))entry.index.batchSize=net.chainId===56 && provider instanceof IndexReadPool ? 1000 : standbyRange(net.chainId,entry.index.batchSize);
        continue;
      }
      this.entries.set(net.key,openEntry({net,deployment:net.shared,provider,contracts,dataDir}));
      // Earlier team factories on the same network stay indexed, so their tokens remain listed and tradable.
      // ELPIDA_INDEX_LEGACY=false (Malik, 19 Nov: trim the testnet) skips these retired factories: their databases are
      // most of the volume and, read on every listing, most of the memory Railway bills. The current curve, Model 11
      // and V2 launchpads below are unaffected. Their tokens come back when the setting is removed.
      const older=process.env.ELPIDA_INDEX_LEGACY==='false'?[]:(net.legacy??[]).filter(d=>d?.factory&&d.factory.toLowerCase()!==net.shared.factory.toLowerCase());
      this.legacy.set(net.key,older.map(deployment=>openEntry({net,deployment,provider,contracts,dataDir,legacy:true})));
      if(net.taxDeployment?.factory)this.legacy.get(net.key).push(openEntry({net,deployment:{...net.taxDeployment,model:'curve-tax-v10'},provider,contracts,dataDir}));
      // Model 11 (Uniswap v4 hook) test launchpad: its own index beside the curve launchpads, once pinned in networks.mjs.
      if(net.v4?.shared?.factory&&net.v4.poolManager)this.legacy.get(net.key).push(openV4Entry({net,provider,dataDir}));
      // ELPIDA V2.0 test launchpad (same pool design and router as Model 11), once pinned in networks.mjs (`v2.shared`).
      if(net.v2?.shared?.factory&&net.v4?.poolManager)this.legacy.get(net.key).push(openV2Entry({net,provider,dataDir}));
      // Choose a range supported by the staging log RPC. Archive calls still use each event's block.
      if(staging && ['base-sepolia','bnb-testnet','robinhood-testnet'].includes(net.key)){
        const range=standbyRange(net.chainId,2000);
        for(const entry of this.all(net.key))entry.index.batchSize=range;
      }
    }
  }
  /** The current deployment first, then any legacy deployments on the same network. */
  all(key){const e=this.entries.get(key);return e?[e,...(this.legacy?.get(key)??[])]:[];}
  /** The deployment entry that indexed `address` on network `key`, or null. */
  /** The stored image, including an inline data: URI, for the one route that serves it. */
  rawImage(key,address){const entry=this.entryFor(key,address);const image=entry?.metadata?.get(String(address).toLowerCase())?.image;return typeof image==='string'?image:null;}
  entryFor(key,address){const a=String(address).toLowerCase();return this.all(key).find(e=>Boolean(e.index.tokenAt(a)))??null;}
  /** Launch fees as paid, across the network's deployments that record them (V2), with whether the backfill is done. */
  launchFees(key){const entries=this.all(key).filter(e=>typeof e.index.launchFees==='function');return {complete:entries.every(e=>e.index.backfillComplete?.()!==false),rows:entries.flatMap(e=>e.index.launchFees())};}
  /** Fee shares paid out by the V2 hook(s) on the network. */
  feePayouts(key){return this.all(key).filter(e=>typeof e.index.feePayouts==='function').flatMap(e=>e.index.feePayouts());}
  /** Trade rows across every deployment on the network, in timestamp order. */
  tradeRows(key){
    const entries=this.all(key);if(entries.length<2)return entries[0]?.index.db.prepare('SELECT data FROM trades ORDER BY timestamp').iterate()??[];
    return entries.flatMap(e=>e.index.db.prepare('SELECT timestamp,data FROM trades').all()).sort((a,b)=>a.timestamp-b.timestamp);
  }
  /**
   * One pass over every deployment (or only network `only`). Each deployment has its own in-flight flag, so a slow or
   * failing network never holds the others back: the next pass starts whatever is idle.
   */
  async tick(only=null){
    if(this.stopping)return;
    const due=[...this.entries.keys()].filter(key=>!only||key===only).flatMap(key=>this.all(key)).filter(e=>!e.busy);
    if(!due.length)return;
    for(const e of due)e.busy=true;
    this.inFlight=(this.inFlight??0)+due.length;
    const scan=async e=>{
      try{
        if(this.stopping)return;
        if(!e.validated&&e.v4){const d=deploymentOf(e);if(Number((await e.provider.getNetwork()).chainId)!==e.net.chainId)throw new Error('Deployment identity mismatch');await (e.v2?verifyV2Deployment:verifyV4Deployment)(e.provider,{...d,poolManager:e.net.v4.poolManager});e.validated=true;}
        if(!e.validated){const d=deploymentOf(e),chain=Number((await e.provider.getNetwork()).chainId),v=Number(await new Contract(d.factory,['function MODEL_VERSION() view returns(uint256)'],e.provider).MODEL_VERSION());if(chain!==e.net.chainId||v!==MODEL_VERSIONS[d.model])throw new Error('Deployment identity mismatch');e.validated=true;}
        // A cold staging database can be millions of blocks behind. Yield between
        // committed ranges so one chain cannot occupy the worker pool for hours.
        const result=await e.index.sync(this.staging ? {maxBatches:4} : undefined);
        if(result?.catchingUp){
          e.error=null;e.errorCode=null;e.lastSuccess=null;
          return;
        }
        e.error=null;e.errorCode=null;e.lastSuccess=new Date().toISOString();
        this.publishFresh(e);
        if(this.entries.get(e.net.key)===e){const r=this.rpcs?.get(e.net.key);if(r)r.failures=0;}
        for(const t of e.index.tokens())if(t.metadataURI){
          // Only factory events synchronized by the validated chain index authorize retention.
          try{this.metadataStore.retainPublished(t.metadataURI);if(!e.metadata.has(t.address))e.metadata.set(t.address,normalizeMetadata(await this.metadataStore.resolve(t.metadataURI)));}catch{/* IPFS outage does not discard chain history. */}
        }
        // One line when something changed (tokens, recovery from an error) or every ten minutes, not every tick: 21
        // indexers at 3 s were thousands of identical lines an hour.
        {const st=e.index.status(),now=Date.now(),sig=`${st.tokens}|${e.loggedError?1:0}`;
         if(sig!==e.loggedSig||now-(e.loggedAt??0)>=600000){e.loggedSig=sig;e.loggedAt=now;e.loggedError=false;this.log(JSON.stringify({event:'public_indexer_synced',network:e.net.key,...(e.legacy?{factory:deploymentOf(e).factory}:{}),...st,error:null}));}}
      }catch(error){
        e.error='Indexing unavailable; retrying.';e.errorCode=errorCode(error);e.loggedError=true;e.loggedSig=null;
        if(e.provider instanceof IndexReadPool && error?.rpcFailures)
          this.log(JSON.stringify({event:'index_log_pool_exhausted',network:e.net.key,failures:error.rpcFailures}));
        this.log(JSON.stringify({event:'public_indexer_error',network:e.net.key,...(e.legacy?{factory:deploymentOf(e).factory}:{}),code:e.errorCode,rpc:e.provider instanceof IndexReadPool?'read-pool':rpcHost(this.rpcs?.get(e.net.key)),message:e.error,reason:errorReason(error)}));
        if(!(e.provider instanceof IndexReadPool)&&this.entries.get(e.net.key)===e)this.failover(e.net.key);
      }finally{e.busy=false;this.inFlight--;}
    };
    // Backfills must not queue live chains behind repeated attempts at historical RPCs.
    const cold=e=>this.staging && e.net.chainId===56 && e.provider instanceof IndexReadPool;
    await Promise.allSettled([mapLimit(due.filter(cold),2,scan),
      mapLimit(due.filter(e=>!cold(e)),TICK_CONCURRENCY,scan)]);

  }
  get running(){return (this.inFlight??0)>0;}
  /**
   * Hands the trades this pass added to the live feed. The first pass after a restart only records the tip, so a
   * deploy does not replay the whole history to every open stream.
   */
  publishFresh(e){
    if(!this.onTrades)return;
    const tip=e.index.tip()?.height;
    if(tip==null)return;
    if(e.pushedHeight==null||tip<e.pushedHeight){e.pushedHeight=tip;return;}
    if(tip===e.pushedHeight)return;
    const fresh=e.index.tradesSince(e.pushedHeight);
    e.pushedHeight=tip;
    if(fresh.length)this.onTrades(e.net.key,fresh);
  }
  /**
   * After repeated failures on one public RPC (a node that refuses the server's address, rate-limits it or has pruned
   * the state), move every deployment on that network to the next configured RPC. Reads only; nothing is signed.
   */
  failover(key){
    const r=this.rpcs?.get(key);if(!r)return;r.failures++;
    if(r.failures<PublicIndexer.FAILOVER_AFTER||r.list.length<2)return;
    const from=rpcHost(r);r.index=(r.index+1)%r.list.length;r.failures=0;
    const entries=this.all(key),provider=this.providerFactory(r.list[r.index],entries[0]?.net),old=new Set();
    for(const e of entries){old.add(e.provider);e.provider=provider;e.index.provider=provider;e.validated=false;}
    for(const p of old)p.destroy?.();
    this.log(JSON.stringify({event:'public_indexer_rpc_failover',network:key,from,to:rpcHost(r)}));
  }
  static FAILOVER_AFTER=3;
  start(){this.job=this.tick();this.timer=setInterval(()=>{this.job=this.tick();},TICK_MS);this.timer.unref();return this;}
  /** The V2 trading index of a network, for the V2 keeper (null until V2 is pinned and validated there). */
  /** The provider indexing a network (read-only), for the stock price reader. */
  providerFor(key){return this.entries.get(key)?.provider??null;}
  /** `factory`: one launchpad's index (the keeper runs one worker per launchpad); without it, the first validated V2. */
  v2Index(key,factory=null){const e=this.all(key).find(x=>x.v2&&x.validated&&(!factory||deploymentOf(x).factory.toLowerCase()===String(factory).toLowerCase()));return e?.index??null;}
  status(key){const e=this.entries.get(key);return e?{...e.index.status(),error:e.error,errorCode:e.errorCode??null,rpc:e.provider instanceof IndexReadPool?'read-pool':rpcHost(this.rpcs?.get(key)),...(e.provider?.lastFailure?{lastRpcFailure:e.provider.lastFailure}:{}),lastSuccess:e.lastSuccess,...indexFreshness(e),enabled:true,
    // Earlier launchpads on the same network have their own index; a stuck one must be visible too.
    legacy:(this.legacy?.get(key)??[]).map(l=>{const s=l.index.status();return {factory:deploymentOf(l).factory,model:deploymentOf(l).model??null,indexedBlock:s.indexedBlock,lag:s.lag,error:l.error??null,errorCode:l.errorCode??null,lastSuccess:l.lastSuccess??null,...indexFreshness(l)};})}: {enabled:false,network:key,reason:'No public factory is configured for this network.'};}
  quotes(key){const e=this.entries.get(key);if(!e)return null;const status=e.index.status();if(!e.validated||status.indexedBlock==null)return null;const factory=deploymentOf(e).factory;return {factory,chainId:e.net.chainId,indexedBlock:status.indexedBlock,assets:e.index.db.prepare("SELECT data FROM events WHERE json_extract(data,'$.name')='QuoteApproved' ORDER BY height,idx").all().map(r=>JSON.parse(r.data)).filter(r=>r.kind==='factory'&&r.address.toLowerCase()===factory.toLowerCase()).map(r=>r.args[0])};}
  /** Tokens from every deployment on the network. `extra(entry, token)` adds per-deployment fields. */
  /** The listing row for a single token; `listings(key)` exists for the market list, not for one page. */
  listing(key,address,extra){
    const e=this.entryFor(key,address),t=e?.index.tokenAt(address);if(!t)return null;
    const d=deploymentOf(e),s=e.index.snapshot(t.address)??{};
    return this.decorate(key,{...t,...s,metadata:publicMetadata(e,t),metadataStatus:t.metadataURI?'published':e.metadata.has(t.address)?'creator-signed':'browser-only',balance:'0',url:e.net.explorer+'/token/'+t.address,network:key,factory:d.factory,deploymentModel:d.model,...(e.v2?{launchpad:d.launchpad,router:d.router,feeSplit:d.split??null}:{}),legacyDeployment:!!e.legacy,...(extra?.(e,t)??{})});
  }
  listings(key,extra){return this.all(key).flatMap(e=>{const d=deploymentOf(e),freshness=indexFreshness(e);return e.index.listings().map(t=>this.decorate(key,{...t,...freshness,metadata:publicMetadata(e,t),metadataStatus:t.metadataURI?'published':e.metadata.has(t.address)?'creator-signed':'browser-only',balance:'0',url:e.net.explorer+'/token/'+t.address,network:key,factory:d.factory,deploymentModel:d.model,...(e.v2?{launchpad:d.launchpad,router:d.router,feeSplit:d.split??null}:{}),legacyDeployment:!!e.legacy,...(extra?.(e,t)??{})}));});}
  // No post-launch metadata path: details are published only in the launch transaction. Details a creator signed
  // before this rule (22-23 Oct 2026 testnet) are still loaded from metadata.json and shown as before.
  /** Latest trades on every indexed network, each with the token's public name, symbol and image. */
  /** A wallet's balances on one network, across every deployment indexed there. Skips entries that are not validated. */
  balancesOf(key,owner){return this.all(key).filter(e=>e.validated&&!e.error).flatMap(e=>e.index.balancesOf(owner).map(b=>({...b,network:key})));}
  recentTrades(limit=20){const out=[];for(const key of this.entries.keys()){const tokens=new Map(this.listings(key).map(t=>[t.address.toLowerCase(),t]));for(const e of this.all(key))for(const trade of e.index.recentTrades(limit)){const t=tokens.get(String(trade.token).toLowerCase());if(t)out.push(recentTrade(key,t,trade));}}return out.sort((a,b)=>b.timestamp-a.timestamp).slice(0,limit);}
  /** Freshness of the indexed chain data, including when the RPC keeps returning an old head. */
  freshness(key,address){
    const e=this.entryFor(key,address);
    return e ? indexFreshness(e) : null;
  }
  detail(key,address,kind,interval=60,limit=100,until,since){const e=this.entryFor(key,address),token=this.listing(key,address);if(!token)return null;return kind==='trades'?e.index.trades(address,limit):kind==='candles'?e.index.candles(address,interval,limit,until,since):kind==='holders'?e.index.holders(address):token;}
  async close(){this.stopping=true;clearInterval(this.timer);while(this.running)await new Promise(r=>setTimeout(r,100));const providers=new Set();for(const e of [...this.entries.keys()].flatMap(key=>this.all(key))){await e.index.close();providers.add(e.provider);}for(const p of providers)p.destroy();}
}

export function indexFreshness(entry) {
  const lastSuccess = Date.parse(entry.lastSuccess ?? '');
  const timestamp = entry.index.tip?.()?.timestamp;
  const indexedThrough = Number.isFinite(timestamp) ? new Date(timestamp * 1000).toISOString() : null;
  const now = Date.now(), maxAge = 180_000;
  const stale = Boolean(entry.error) || !Number.isFinite(lastSuccess) || now - lastSuccess > maxAge
    || !indexedThrough || now - timestamp * 1000 > maxAge;
  return { indexedAt: entry.lastSuccess ?? null, indexedThrough, stale };
}

const deploymentOf=e=>e.deployment??e.net.shared;
/** A short, safe error code for logs and the public status (letters, digits and _ only; never a message or URL). */
/** A short reason for the log: the RPC's own message, with URLs (which can carry an API key) and long hex removed. */
export const errorReason=error=>String(error?.info?.responseBody??error?.error?.message??error?.shortMessage??error?.message??'').replace(/https?:\/\/\S+/g,'<url>').replace(/0x[0-9a-fA-F]{40,}/g,'<hex>').replace(/[A-Za-z0-9_-]{24,}/g,'<redacted>').replace(/\s+/g,' ').slice(0,200);
const errorCode=error=>String(error?.code??error?.name??'INDEX_ERROR').replace(/[^a-zA-Z0-9_]/g,'').slice(0,64)||'INDEX_ERROR';
/** The RPC host in use, without path or query, so keys in operator-supplied URLs never leak. */
const rpcHost=r=>{try{return new URL(r.list[r.index]).host;}catch{return null;}};
/** A trade for public display: no amounts or accounts, only what the "Last sale" strip shows. */
export const recentTrade=(network,token,trade)=>({network,address:token.address,name:token.metadata?.name??token.name,symbol:token.metadata?.symbol??token.symbol,image:token.metadata?.image??null,...(token.metadata?.brandingVersion ? {brandingVersion:token.metadata.brandingVersion} : {}),side:trade.side,timestamp:Number(trade.timestamp),tx:trade.hash??trade.tx??null,height:Number(trade.blockNumber??trade.slot??trade.height??0)||null,index:Number(trade.index??trade.idx??0)});
/**
 * A trade row from either index (EVM: hash, index, blockNumber; Solana: hash, idx, slot) in the live feed's shape:
 * what the strip, the Explore feed and the token page's trades table render. Rows of unknown tokens are dropped.
 */
export function feedTrades(network,rows,listings){
  const tokens=new Map((listings??[]).map(t=>[String(t.address).toLowerCase(),t]));
  return (rows??[]).flatMap(row=>{
    const token=tokens.get(String(row?.token??'').toLowerCase());
    if(!token||!(row.hash??row.tx))return [];
    return [{...recentTrade(network,token,row),priceQuote:Number(row.priceQuote)||null,quoteSymbol:token.quoteSymbol??row.quoteSymbol??null,quoteAmount:row.quoteAmount??null,tokenAmount:row.tokenAmount??null,account:row.account??null,venue:row.venue??null,launch:Boolean(row.launch)}];
  });
}
/** A Model 11 launchpad: factory, hook and router from networks.mjs `v4.shared`, Uniswap's PoolManager from `v4`. */
function openV4Entry({net,provider,dataDir}){
  const deployment={...net.v4.shared,model:V4_MODEL},factory=deployment.factory.toLowerCase();
  const index=new V4Indexer({provider,factory:deployment.factory,hook:deployment.hook,poolManager:net.v4.poolManager,router:deployment.router??null,path:join(dataDir,`public-v4-${net.chainId}-${factory}.sqlite`),chainId:net.chainId,fromBlock:deployment.block,confirmations:EVM_CONFIRMATIONS,nativeSymbol:net.nativeCurrency.symbol,batchSize:100,fullRefreshMs:60000});
  const metadataPath=join(dataDir,`public-metadata-${net.chainId}-${factory}.json`);
  const metadata=new Map(existsSync(metadataPath)?Object.entries(JSON.parse(readFileSync(metadataPath,'utf8'))):[]);
  return {net,deployment,legacy:false,v4:true,index,provider,metadata,metadataPath,validated:false,error:null,lastSuccess:null};
}
// Chains whose public log RPC takes wide ranges and whose blocks come fast (Arbitrum: about 300,000 a day).
const WIDE_SCAN=new Set(['elysium-mainnet','arbitrum-mainnet']);
/** An ELPIDA V2 launchpad: factory, hook and router from networks.mjs `v2.shared`, Uniswap's PoolManager from `v4`. */
// `deployment`: a V2 launchpad of this network; the current one (`v2.shared`) unless an earlier one (`v2.previous`, 23 Nov
// 2026: the V2.0 launchpad once V2.3 takes new launches). `launchpad` keeps its own model ('v2-hook' or 'v2.3-hook').
function openV2Entry({net,provider,dataDir,deployment:d=net.v2.shared,legacy=false}){
  const deployment={...d,model:V2_MODEL,launchpad:d.model??'v2-hook'},factory=deployment.factory.toLowerCase();
  const index=new V2Indexer({provider,launchpad:deployment.launchpad,factory:deployment.factory,hook:deployment.hook,poolManager:net.v4.poolManager,router:deployment.router??null,path:join(dataDir,`public-v2-${net.chainId}-${factory}.sqlite`),chainId:net.chainId,fromBlock:deployment.block,confirmations:EVM_CONFIRMATIONS,nativeSymbol:net.nativeCurrency.symbol,batchSize:WIDE_SCAN.has(net.key)?2000:100,fullRefreshMs:60000});
  const metadataPath=join(dataDir,`public-metadata-${net.chainId}-${factory}.json`);
  const metadata=new Map(existsSync(metadataPath)?Object.entries(JSON.parse(readFileSync(metadataPath,'utf8'))):[]);
  return {net,deployment,legacy,v4:true,v2:true,index,provider,metadata,metadataPath,validated:false,error:null,lastSuccess:null};
}
function openEntry({net,deployment,provider,contracts,dataDir,legacy=false}){
  const tax=deployment.model==='curve-tax-v10',dex=isDexModel(deployment.model)||tax,factory=deployment.factory.toLowerCase();
  const taxPair={abi:['function token0() view returns(address)','function token1() view returns(address)','function getReserves() view returns(uint112,uint112,uint32)','function totalSupply() view returns(uint256)','function balanceOf(address) view returns(uint256)','event Swap(address indexed sender,uint256 amount0In,uint256 amount1In,uint256 amount0Out,uint256 amount1Out,address indexed to)']};
  const index=new EvmIndexer({provider,factory:deployment.factory,contracts:{...contracts,factory:tax?contracts.taxFactory:dex?contracts.dexFactory:contracts.legacyFactory,curve:tax?contracts.taxCurve:dex?contracts.dexCurve:contracts.legacyCurve,...(!dex?{dexPool:undefined}:{}),...(tax?{tax:true,token:contracts.taxToken,dexPool:taxPair,pool:taxPair}:{})},path:join(dataDir,`public-${net.chainId}-${factory}.sqlite`),chainId:net.chainId,fromBlock:deployment.block,confirmations:EVM_CONFIRMATIONS,nativeSymbol:net.nativeCurrency.symbol,batchSize:100,dexName:testnetDexes[net.key]?.name??'Uniswap v3',fullRefreshMs:60000});
  const metadataPath=join(dataDir,`public-metadata-${net.chainId}-${factory}.json`);
  const metadata=new Map(existsSync(metadataPath)?Object.entries(JSON.parse(readFileSync(metadataPath,'utf8'))):[]);
  return {net,deployment,legacy,index,provider,metadata,metadataPath,validated:false,error:null,lastSuccess:null};
}
