import {nativeRouterAccount,NATIVE_TRADE_TOPIC} from './native-router-attribution.mjs';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { Contract, Interface, ZeroAddress, formatUnits, parseUnits } from 'ethers';
import { supplyPercent } from '../core/curve-model.mjs';
import { normalFeeRaw } from '../core/ewpr.mjs';
import {creatorRecipients} from '../../apps/web/tax-allocation.mjs';

const dead = '0x000000000000000000000000000000000000dead';
const json = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? v.toString() : v);
const decode = value => value ? JSON.parse(value) : null;
// Exact decimal display arithmetic; never convert balances to JS Number.
/** Runs `fn` over `items` with at most `limit` in flight. */
export async function mapLimit(items, limit, fn) {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift());
  });
  await Promise.all(workers);
}
export function ratio(numerator, denominator, digits = 24) {
  if (denominator === 0n) return null;
  return formatUnits(numerator * 10n ** BigInt(digits) / denominator, digits);
}

/** Durable Elpida EVM indexer. Protocol adapters currently cover curves and custom test pools only. */
/** Candle sizes in seconds: 1s, 15s, 1m, 5m, 15m, 1h, 4h, 1D. */
export const CANDLE_INTERVALS=[1,15,60,300,900,1800,3600,14400,86400,604800,2592000];
// Early-partner tiers (docs/DESIGN_PARTNER_TIERS.md): read with minimal ABIs so curves and splitters that predate them
// simply report no tier.
const PARTNER_ABI=['function buybackBps() view returns(uint256)','function buybackBurned() view returns(uint256)'];
// Testnet Ondo-style stocks (contracts/evm/testnet/ElpidaTestOndoStock.sol) expose their issuer controls and feed.
const TEST_STOCK_ABI=['function stockProvider() view returns(string)','function paused() view returns(bool)','function referenceFeed() view returns(address)'];
const TEST_STOCK_FEED_ABI=['function latestRoundData() view returns(uint80,int256,uint256,uint256,uint80)','function marketStatus() view returns(uint8)','function decimals() view returns(uint8)','function description() view returns(string)'];
const SPLITTER_PARTNER_ABI=['function burned() view returns(uint256)','function pendingBuyback(address) view returns(uint256)'];
export class EvmIndexer {
  constructor({provider, factory, contracts, path = ':memory:', chainId = 31337, fromBlock = 0, confirmations = 0, nativeSymbol = 'ETH', batchSize = 1, dexName = 'Uniswap v3', fullRefreshMs = 0}) {
    if (path !== ':memory:') mkdirSync(dirname(path), {recursive:true});
    this.db = new DatabaseSync(path); this.provider = provider; this.factory = factory.toLowerCase();
    this.chainId = chainId; this.fromBlock = fromBlock; this.confirmations = confirmations; this.nativeSymbol = nativeSymbol; this.dexName = dexName;
    this.contracts = contracts; this.interfaces = Object.fromEntries(['factory','curve','pool','token',...(contracts.dexPool?['dexPool']:[])].map(k=>[k,new Interface(contracts[k].abi)]));
    this.batchSize = Math.max(1, Math.min(2000, batchSize));
    // Market snapshots are re-read for the tokens a block touched; every token is re-read at the end of a scan at most
    // once per `fullRefreshMs` (0: at the end of every scan). Reading every token at every scanned block made a busy
    // network lag by seconds per trade.
    this.fullRefreshMs = fullRefreshMs; this.lastFull = 0;
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS identity (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS blocks (height INTEGER PRIMARY KEY, hash TEXT NOT NULL, parent TEXT NOT NULL, timestamp INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS tokens (address TEXT PRIMARY KEY, height INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (tx TEXT NOT NULL, idx INTEGER NOT NULL, height INTEGER NOT NULL, data TEXT NOT NULL, address TEXT, sender TEXT, recipient TEXT, PRIMARY KEY(tx,idx));
      CREATE TABLE IF NOT EXISTS snapshots (address TEXT NOT NULL, height INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(address,height));
      CREATE TABLE IF NOT EXISTS trades (tx TEXT NOT NULL, idx INTEGER NOT NULL, address TEXT NOT NULL, height INTEGER NOT NULL, timestamp INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(tx,idx));`);
    this.migrate();
    const identity = json({chainId,factory:this.factory,fromBlock});
    const prior = this.db.prepare('SELECT value FROM identity WHERE id=1').get();
    if (prior && prior.value !== identity) { this.db.close(); throw new Error('Indexer database belongs to a different deployment.'); }
    this.db.prepare('INSERT OR IGNORE INTO identity VALUES(1,?)').run(identity);
    this.queue = Promise.resolve(); this.lastError = null; this.cache = new Map();
  }
  /**
   * Every token page used to scan a whole table. These indexes are created on open and are cheap to verify
   * (IF NOT EXISTS); a database written by an older build gains them on the next start, with no data rewrite.
   */
  migrate() {
    // Databases written before these columns existed get them here, filled from the JSON they already hold.
    if(!this.db.prepare("SELECT 1 FROM pragma_table_info('events') WHERE name='address'").get()) {
      this.db.exec('ALTER TABLE events ADD COLUMN address TEXT');
      this.db.exec("UPDATE events SET address=lower(json_extract(data,'$.address')) WHERE address IS NULL");
    }
    // The wallet sides of a transfer, so a portfolio does not decode every event on the network.
    if(!this.db.prepare("SELECT 1 FROM pragma_table_info('events') WHERE name='sender'").get()) {
      this.db.exec('ALTER TABLE events ADD COLUMN sender TEXT');
      this.db.exec('ALTER TABLE events ADD COLUMN recipient TEXT');
      this.db.exec("UPDATE events SET sender=lower(json_extract(data,'$.args[0]')),recipient=lower(json_extract(data,'$.args[1]'))"
        +" WHERE sender IS NULL AND json_extract(data,'$.name')='Transfer'");
    }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS trades_address ON trades(address,height DESC,idx DESC);
      CREATE INDEX IF NOT EXISTS trades_address_time ON trades(address,timestamp,height,idx);
      CREATE INDEX IF NOT EXISTS trades_wallet_time ON trades(lower(json_extract(data,'$.account')),timestamp,height,idx);
      CREATE INDEX IF NOT EXISTS trades_recent ON trades(timestamp DESC,height DESC,idx DESC);
      CREATE INDEX IF NOT EXISTS trades_height ON trades(height,idx);
      CREATE INDEX IF NOT EXISTS events_address ON events(address,height,idx);
      CREATE INDEX IF NOT EXISTS events_sender ON events(sender,height,idx);
      CREATE INDEX IF NOT EXISTS events_recipient ON events(recipient,height,idx);
      CREATE INDEX IF NOT EXISTS snapshots_latest ON snapshots(address,height DESC);`);
  }
  /**
   * A cheap fingerprint of the stored history. Holders and candles are recomputed from the full trade log, so
   * they are worth keeping until the log changes; counting rows detects a sync, a rollback and a test fixture.
   */
  revision() {return `${this.db.prepare('SELECT COUNT(*) n FROM trades').get().n}:${this.db.prepare('SELECT COUNT(*) n FROM events').get().n}`;}
  cached(key, build) {
    const revision = this.revision(), hit = this.cache.get(key);
    if (hit && hit.revision === revision) return hit.value;
    const value = build();
    if (this.cache.size >= 256) this.cache.clear();
    this.cache.set(key, { revision, value });
    return value;
  }
  tip() {return this.db.prepare('SELECT * FROM blocks ORDER BY height DESC LIMIT 1').get();}
  tokens() {return this.db.prepare('SELECT data FROM tokens ORDER BY height DESC,address').all().map(r=>decode(r.data));}
  /** One token row by address; `tokens()` decodes every launch to answer the same question. */
  tokenAt(address) {
    const a=String(address).toLowerCase(),exact=this.db.prepare('SELECT data FROM tokens WHERE address=?').get(a);
    // Rows written by an older build can carry a checksummed address, and a listing then hands that casing back to
    // a page that looks the token up in lowercase. Fall back to a case-insensitive match instead of 404ing the page.
    const row=exact??this.db.prepare("SELECT data FROM tokens WHERE lower(address)=? LIMIT 1").get(a);
    return decode(row?.data);
  }
  snapshot(address) {return decode(this.db.prepare('SELECT data FROM snapshots WHERE address=? ORDER BY height DESC LIMIT 1').get(address.toLowerCase())?.data);}
  /** Stored events of one contract kind and name, oldest first, with their block time. */
  eventsNamed(kind, name) {
    return this.db.prepare("SELECT e.tx, e.idx, e.height, e.data, b.timestamp FROM events e LEFT JOIN blocks b ON b.height = e.height WHERE json_extract(e.data,'$.kind') = ? AND json_extract(e.data,'$.name') = ? ORDER BY e.height, e.idx")
      .all(kind, name).map(r => ({ tx: r.tx, idx: r.idx, height: r.height, timestamp: r.timestamp ?? null, ...(d => ({ address: String(d.address).toLowerCase(), args: d.args }))(JSON.parse(r.data)) }));
  }
  /**
   * Model 10 curve fee payouts (14 Nov 2026, analytics): the curve's FeesWithdrawn / FeePayoutFailed, as
   * [{ token, recipient (0 creator, 4 treasury), to, amountRaw, failed, timestamp, tx }]. A payout to the creator reward
   * vault is the creator's; any other recipient is the protocol treasury (the curve pays only these two).
   */
  feePayouts() {
    const byCurve = new Map(this.tokens().map(t => [t.curve, t]));
    const rows = name => this.eventsNamed('curve', name).flatMap(e => {
      const t = byCurve.get(e.address); if (!t) return [];
      const to = String(e.args[0]);
      return [{ token: t.address, recipient: to.toLowerCase() === String(t.reward ?? '').toLowerCase() ? 0 : 4, to, amountRaw: String(e.args[1]), failed: name === 'FeePayoutFailed', timestamp: e.timestamp, tx: e.tx }];
    });
    return [...rows('FeesWithdrawn'), ...rows('FeePayoutFailed')];
  }
  listings() {
    const latest=new Map(this.db.prepare('SELECT address,data FROM snapshots WHERE height=(SELECT MAX(height) FROM snapshots WHERE address=snapshots.address)').all().map(r=>[r.address,decode(r.data)]));
    return this.tokens().map(t=>({...t,...latest.get(t.address)}));
  }
  rollback(height) {
    this.db.exec('BEGIN IMMEDIATE');
    try {for(const table of ['blocks','tokens','events','snapshots','trades']) this.db.prepare(`DELETE FROM ${table} WHERE height>?`).run(height);this.db.exec('COMMIT');}
    catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  sync(options) {
    const pending = this.queue.then(()=>this.scan(options));
    this.queue = pending.catch(e=>{this.lastError=String(e.message);});
    return pending;
  }
  async scan({maxBatches=Infinity}={}) {
    const head = Number(await this.provider.send('eth_blockNumber',[])), target = head - this.confirmations;
    this.head=head;
    let tip = this.tip();
    while(tip) {
      // Local evm_revert removes blocks above the new head. Never infer this from a lagging public RPC.
      if (this.chainId === 31337 && tip.height > head) {
        this.rollback(head);
        tip = this.tip();
        continue;
      }
      const current = await this.provider.getBlock(tip.height);
      if (!current?.hash) throw new Error('Block unavailable; retry indexing.');
      if (current.hash === tip.hash && tip.height <= target) break;
      this.rollback(tip.height-1);tip=this.tip();
    }
    const full=this.fullRefreshMs===0||Date.now()-this.lastFull>=this.fullRefreshMs;
    for(let height = tip ? tip.height+1 : this.fromBlock; height<=target; height+=this.batchSize) {
      if(maxBatches-- <= 0)return {...this.status(),catchingUp:true};
      const end=Math.min(target,height+this.batchSize-1);
      if(this.batchSize===1){await this.scanBlock(height,{refreshAll:full&&height===target});continue;}
      // Watch creation, transfers, curve trades and pool swaps in bounded ranges.
      // Fetch new markets too: a token may launch and trade several times in one range.
      const known=this.tokens(), watched=new Set([this.factory,...known.flatMap(t=>[t.address,t.curve,...(this.snapshot(t.address)?.graduated?[this.snapshot(t.address).pool]:[])])]);
      const logs=await this.provider.getLogs({address:[...watched],fromBlock:height,toBlock:end});
      const fresh=[];
      for(const l of logs){const e=this.parse('factory',l);if(l.address.toLowerCase()===this.factory&&e?.name==='Launched')fresh.push(e.args.token,e.args.curve);}
      if(fresh.length)logs.push(...await this.provider.getLogs({address:[...new Set(fresh)],fromBlock:height,toBlock:end}));
      const pools=[];
      for(const l of logs){const e=this.parse('curve',l);if(e?.name==='Graduated'&&!watched.has(e.args.pool.toLowerCase()))pools.push(e.args.pool);}
      if(pools.length)logs.push(...await this.provider.getLogs({address:[...new Set(pools)],fromBlock:height,toBlock:end}));
      // The same transaction can appear in more than one of the three fetches above.
      const unique=[...new Map(logs.map(l=>[`${l.transactionHash}:${l.index}`,l])).values()];
      const heights=[...new Set([...unique.map(l=>l.blockNumber),end])].sort((a,b)=>a-b);
      // Headers in parallel: the blocks are contiguous, so their linkage is verified locally below.
      const blocks=new Map();
      await mapLimit(heights,8,async h=>{blocks.set(h,await this.provider.getBlock(h));});
      for(const h of heights)await this.scanBlock(h,{block:blocks.get(h),batch:unique,verified:true,refreshAll:full&&h===target});
    }
    if(full&&(tip?tip.height:this.fromBlock-1)<target)this.lastFull=Date.now();
    this.head=head;this.lastError=null;
    return this.status();
  }
  async scanBlock(height,{block:given,batch,verified,refreshAll=true}={}) {
    const block = given ?? await this.provider.getBlock(height);
    if(!block) throw new Error('Block unavailable; retry indexing.');
    if(!verified){const tip=this.tip(); if(tip && (height===tip.height+1?block.parentHash!==tip.hash:(await this.provider.getBlock(tip.height))?.hash!==tip.hash)) throw new Error('Chain changed during indexing; retry.');}
    const call={blockTag:height};
    const launches=batch?batch.filter(l=>l.blockNumber===height&&l.address.toLowerCase()===this.factory.toLowerCase()):await this.provider.getLogs({address:this.factory,fromBlock:height,toBlock:height});
    const metadataURIs=new Map(launches.map(log=>this.parse('factory',log)).filter(e=>e?.name==='MetadataPublished').map(e=>[e.args.token.toLowerCase(),e.args.uri]));
    const known=this.tokens(), fresh=[];
    for(const log of launches) {
      const e=this.parse('factory',log);if(e?.name!=='Launched')continue;
      const token=new Contract(e.args.token,this.contracts.token.abi,this.provider);
      const curve=new Contract(e.args.curve,this.contracts.curve.abi,this.provider);
      const native=e.args.nativePair;
      const custom=launches.some(l=>{const parsed=this.parse('factory',l);return parsed?.name==='CustomPair'&&parsed.args.token.toLowerCase()===e.args.token.toLowerCase();});
      const quote = await curve.quote(call);
      const d=native?18:Number(await new Contract(quote,['function decimals() view returns(uint8)'],this.provider).decimals(call));
      const [name,symbol,reward,virtualQuote,virtualToken,saleCap] = await Promise.all([token.name(call),token.symbol(call),curve.creatorRewardVault(call),curve.virtualQuote(call),curve.virtualToken(call),curve.SALE_CAP(call)]);
      // Model 10 curves expose their launch time and anti-snipe schedule; legacy curves do not.
      let schedule=null;
      try{const [launchedAt,base,start,window,grace]=await Promise.all([curve.launchedAt(call),curve.FEE_BPS(call),curve.SNIPE_START_BPS(call),curve.SNIPE_WINDOW(call),curve.graduationGrace(call)]);schedule={launchedAt:Number(launchedAt),feeSchedule:{base:Number(base),start:Number(start),window:Number(window)},graduationGrace:Number(grace)};}catch{/* Legacy model 9 or earlier. */}
      let kind=native?'native':'token';
      if(custom){try{kind=await new Contract(quote,['function pairKind() view returns(string)'],this.provider).pairKind(call)==='xstock'?'xstock':'token';}catch{kind='token';}}
      if(!native){try{if((await new Contract(this.factory,['function feeUsdc() view returns(address)'],this.provider).feeUsdc(call)).toLowerCase()===quote.toLowerCase())kind='usdc';}catch{/* Older deployments lack independent USDC payment. */}}
      fresh.push({address:e.args.token.toLowerCase(),metadataURI:metadataURIs.get(e.args.token.toLowerCase())??'',curve:e.args.curve.toLowerCase(),creator:e.args.creator,reward,name,symbol,pair:kind,quoteAddress:quote,quoteDecimals:d,quoteSymbol:native?this.nativeSymbol:await new Contract(quote,['function symbol() view returns(string)'],this.provider).symbol(call),virtualQuote:virtualQuote.toString(),virtualToken:virtualToken.toString(),saleCapRaw:saleCap.toString(),created:block.timestamp*1000,creationBlock:height,hash:log.transactionHash,curveModel:schedule?10:null,partialFill:!!schedule,...(schedule??{})});
    }
    if(this.contracts.tax)for(const r of fresh)r.creatorRecipients=await creatorRecipients(Contract,this.provider,r.reward,{blockTag:height});
    const records=[...known,...fresh], addressMap=new Map();
    for(const r of records) {
      addressMap.set(r.curve,{r,kind:'curve'});addressMap.set(r.address,{r,kind:'token'});
      const old=this.snapshot(r.address);if(old?.graduated)addressMap.set(old.pool.toLowerCase(),{r,kind:this.contracts.dexPool?'dexPool':'pool'});
    }
    // New curve first buys occur BEFORE Launched; scan the entire creation block.
    let logs=addressMap.size?(batch?batch.filter(l=>l.blockNumber===height&&addressMap.has(l.address.toLowerCase())):await this.provider.getLogs({address:[...addressMap.keys()],fromBlock:height,toBlock:height})):[];
    const newPools=[];
    for(const l of logs) {
      const info=addressMap.get(l.address.toLowerCase());
      const e=this.parse(info.kind,l);
      if(e?.name==='Graduated' && !addressMap.has(e.args.pool.toLowerCase())) {addressMap.set(e.args.pool.toLowerCase(),{r:info.r,kind:this.contracts.dexPool?'dexPool':'pool'});newPools.push(e.args.pool);}
    }
    if(newPools.length) logs.push(...await this.provider.getLogs({address:newPools,fromBlock:height,toBlock:height}));
    if ([...launches, ...logs].some(log => log.blockHash && log.blockHash !== block.hash)) {
      throw new Error('Event block changed during indexing; retry.');
    }
    // Creator transparency: the atomic first buy is the curve's Bought event inside the launch transaction.
    for(const r of fresh){
      const first=logs.filter(l=>l.address.toLowerCase()===r.curve&&l.transactionHash===r.hash).map(l=>this.parse('curve',l)).find(e=>e?.name==='Bought');
      r.devBoughtRaw=(first?.args.tokensOut??0n).toString();r.devBoughtPct=supplyPercent(r.devBoughtRaw);
    }
    // Snapshot the tokens this block touched (and new ones); every token when a full refresh is due.
    const touched=new Set(fresh.map(r=>r.address));
    for(const l of logs){const info=addressMap.get(l.address.toLowerCase());if(info)touched.add(info.r.address);}
    const snapshots=[];
    for(const r of records) if(refreshAll||touched.has(r.address)||!this.snapshot(r.address)) snapshots.push([r,await this.readSnapshot(r,height,block)]);
    // Refuse to commit an inconsistent history if the block was replaced mid-read.
    if((await this.provider.getBlock(height))?.hash!==block.hash)throw new Error('Chain changed during indexing; retry.');
    logs.push(...launches);logs.sort((a,b)=>a.transactionIndex-b.transactionIndex || a.index-b.index);
    const hasMarketTrades=logs.some(l=>{const info=addressMap.get(l.address.toLowerCase());return info&&['Bought','Sold','Swap'].includes(this.parse(info.kind,l)?.name);});
    const nativeLogs=hasMarketTrades?await this.provider.getLogs({fromBlock:height,toBlock:height,topics:[NATIVE_TRADE_TOPIC]}):[];
    if(nativeLogs.some(l=>l.blockHash&&l.blockHash!==block.hash))throw Error('Chain changed during native attribution; retry.');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO blocks VALUES(?,?,?,?)').run(height,block.hash,block.parentHash,block.timestamp);
      for(const r of fresh)this.db.prepare('INSERT INTO tokens VALUES(?,?,?)').run(r.address,height,json(r));
      for(const l of logs) {
        const info=addressMap.get(l.address.toLowerCase()),kind=info?.kind??'factory',e=this.parse(kind,l);
        if(!e)continue;
        this.db.prepare('INSERT OR IGNORE INTO events(tx,idx,height,data,address,sender,recipient) VALUES(?,?,?,?,?,?,?)').run(l.transactionHash,l.index,height,json({address:l.address,kind,name:e.name,args:e.args.toArray(),blockHash:block.hash}),l.address.toLowerCase(),e.name==='Transfer'?String(e.args[0]).toLowerCase():null,e.name==='Transfer'?String(e.args[1]).toLowerCase():null);
        if(info && (['Bought','Sold'].includes(e.name)||e.name==='Swap')) {
          const dex=e.name==='Swap',first=this.snapshot(info.r.address)?.tokenFirst??snapshots.find(([r])=>r.address===info.r.address)?.[1].tokenFirst;
          const tokenDelta=dex?(this.contracts.tax?(first?e.args.amount0In-e.args.amount0Out:e.args.amount1In-e.args.amount1Out):(first?e.args.amount0:e.args.amount1)):0n,quoteDelta=dex?(this.contracts.tax?(first?e.args.amount1In-e.args.amount1Out:e.args.amount0In-e.args.amount0Out):(first?e.args.amount1:e.args.amount0)):0n;
          const buy=dex?quoteDelta>0n:e.name==='Bought',q=dex?(quoteDelta<0n?-quoteDelta:quoteDelta):buy?e.args.quoteIn:e.args.quoteOut,t=dex?(tokenDelta<0n?-tokenDelta:tokenDelta):buy?e.args.tokensOut:e.args.tokensIn,d=info.r.quoteDecimals;
          if(q===0n||t===0n)continue;
          const trade={hash:l.transactionHash,index:l.index,token:info.r.address,market:l.address,venue:kind,side:buy?'buy':'sell',account:dex?(e.args.recipient??e.args.to):buy?e.args.recipient:e.args.seller,sender:dex?e.args.sender:null,accountBasis:dex?'pool recipient; payer may be a router':null,quoteRaw:q.toString(),tokenRaw:t.toString(),quoteAmount:formatUnits(q,d),tokenAmount:formatUnits(t,18),quoteSymbol:info.r.quoteSymbol,priceQuote:ratio(q*10n**18n,t*10n**BigInt(d)),priceBasis:'execution, including trader fees',timestamp:block.timestamp,blockNumber:height};
          const routedAccount=nativeRouterAccount({trade,curve:info.r.curve,logs,nativeLogs});if(routedAccount){trade.account=routedAccount;trade.accountBasis='router settlement matched to token transfer';trade.priceBasis='underlying pair execution; native conversion fee excluded';}
          this.db.prepare('INSERT OR IGNORE INTO trades VALUES(?,?,?,?,?,?)').run(l.transactionHash,l.index,info.r.address,height,block.timestamp,json(trade));
        }
      }
      for(const [r,s]of snapshots)this.db.prepare('INSERT INTO snapshots VALUES(?,?,?)').run(r.address,height,json(s));
      this.db.exec('COMMIT');
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  parse(kind,log){try{return this.interfaces[kind].parseLog(log);}catch{return null;}}
  /** A partner curve's burn share (immutable, read once per curve): 1000 or 2000, else 0 (also for curves that predate tiers). */
  async buybackBpsOf(r,call){
    this.partnerBps??=new Map();
    if(r.buybackBps!==undefined)return r.buybackBps;
    if(!this.partnerBps.has(r.curve)){let bps=0;try{bps=Number(await new Contract(r.curve,PARTNER_ABI,this.provider).buybackBps(call));}catch(e){if(!['CALL_EXCEPTION','BAD_DATA'].includes(e.code))throw e;/* the curve predates partner tiers */}this.partnerBps.set(r.curve,bps===1000||bps===2000?bps:0);}
    return this.partnerBps.get(r.curve);
  }
  /** Tokens a partner token's buybacks burned: on the curve, plus LP fees after graduation (token share burned, queue bought). */
  /** A test Ondo-style stock's pause state and total-return feed, or null for any other quote asset. */
  async stockSnapshot(quote,call){
    if(!quote)return null;
    this.stockProviders??=new Map();const key=quote.toLowerCase();
    if(!this.stockProviders.has(key)){let provider=null;try{provider=await new Contract(quote,TEST_STOCK_ABI,this.provider).stockProvider(call);}catch(e){if(!['CALL_EXCEPTION','BAD_DATA'].includes(e.code))throw e;/* not a test stock */}this.stockProviders.set(key,provider);}
    if(this.stockProviders.get(key)!=='ondo-test')return null;
    const stock=new Contract(quote,TEST_STOCK_ABI,this.provider),[paused,feedAddress]=await Promise.all([stock.paused(call),stock.referenceFeed(call)]);
    const feed=new Contract(feedAddress,TEST_STOCK_FEED_ABI,this.provider),[round,status,decimals,description]=await Promise.all([feed.latestRoundData(call),feed.marketStatus(call),feed.decimals(call),feed.description(call)]);
    return {provider:'ondo-test',paused,feed:feedAddress.toLowerCase(),description,price:formatUnits(round[1],decimals),updatedAt:Number(round[3]),marketStatus:['open','closed','corporate-action'][Number(status)]??'unknown'};
  }
  async partnerSnapshot(r,call,{graduated,splitter,quoteAsset}={}){
    const buybackBps=await this.buybackBpsOf(r,call);
    if(!buybackBps)return {buybackBps:0};
    const curveBurned=await new Contract(r.curve,PARTNER_ABI,this.provider).buybackBurned(call);
    let lpBurned=0n,pending=0n;
    if(graduated&&splitter){const fees=new Contract(splitter,SPLITTER_PARTNER_ABI,this.provider);try{lpBurned=await fees.burned(call);if(quoteAsset)pending=await fees.pendingBuyback(quoteAsset,call);}catch(e){if(!['CALL_EXCEPTION','BAD_DATA'].includes(e.code))throw e;/* the splitter predates partner tiers */}}
    return {buybackBps,burned:formatUnits(curveBurned+lpBurned,18),...(graduated?{pendingBuyback:formatUnits(pending,r.quoteDecimals)}:{})};
  }
  async readSnapshot(r,height,block) {
    const call={blockTag:height},c=new Contract(r.curve,this.contracts.curve.abi,this.provider),t=new Contract(r.address,this.contracts.token.abi,this.provider);
    const [pool,sold,complete,supply,deadBalance,devHolding] = await Promise.all([c.pool(call),c.sold(call),c.complete(call),t.totalSupply(call),t.balanceOf(dead,call),t.balanceOf(r.creator,call)]);
    // Live creator holding and, for model 10, the locked anti-snipe bonus and graduation escape-hatch timing.
    const dev={devHoldingRaw:devHolding.toString(),devHoldingPct:supplyPercent(devHolding,supply)};
    if(r.pair==='xstock'){const stock=await this.stockSnapshot(r.quoteAddress,call);if(stock)dev.stock=stock;}
    if(this.contracts.tax){const [buy,sell]=await Promise.all([t.buyTaxBps(call),t.sellTaxBps(call)]);dev.tax={buyBps:Number(buy),sellBps:Number(sell),protocolBps:3000,creatorBps:7000};dev.factory=this.factory;}
    if(r.curveModel===10){const [bonus,completedAt]=await Promise.all([c.liquidityBonus(call),c.completedAt(call)]);Object.assign(dev,{liquidityBonus:formatUnits(bonus,r.quoteDecimals),completedAt:Number(completedAt),reopenableAt:complete&&pool===ZeroAddress&&completedAt>0n?Number(completedAt)+r.graduationGrace:null});}
    const graduated=pool!==ZeroAddress,m=graduated?new Contract(pool,this.contracts.pool.abi,this.provider):c;
    // A curve reopened after its graduation grace is fully sold but no longer complete. Its completion quote then
    // reverts (nothing is left to buy until a holder sells), so it must not be called: that would stop the index.
    const soldOut=!complete&&!graduated&&r.saleCapRaw!=null&&sold>=BigInt(r.saleCapRaw);
    dev.soldOut=soldOut;
    if(graduated && this.contracts.tax)return {...await this.readV2Snapshot(r,height,block,{c,t,pool,sold,complete,supply,deadBalance}),...dev};
    if(graduated && this.contracts.dexPool){const snap=await this.readDexSnapshot(r,height,block,{c,t,pool,sold,complete,supply,deadBalance});return {...snap,...dev,...await this.partnerSnapshot(r,call,{graduated:true,splitter:snap.feeSplitter,quoteAsset:snap.quoteAsset})};}
    if(!graduated)Object.assign(dev,await this.partnerSnapshot(r,call));
    const [reserve,cp,cc] = await Promise.all([m.realReserve(call),c.protocolFees(call),c.creatorFees(call)]);
    const poolTokens=graduated?await m.tokenReserve(call):0n;
    const q=graduated?reserve:BigInt(r.virtualQuote)+reserve,base=graduated?poolTokens:BigInt(r.virtualToken)-sold,d=r.quoteDecimals;
    const price=ratio(q*10n**18n,base*10n**BigInt(d));
    // Free circulating estimate excludes curve/pool inventory and the known dead address.
    const inventory=await t.balanceOf(r.curve,call)+(graduated?await t.balanceOf(pool,call):0n),circulating=supply-deadBalance-inventory;
    const marketCap=ratio(q*circulating,base*10n**BigInt(d)),fdv=ratio(q*supply,base*10n**BigInt(d));
    const pf=graduated?await m.protocolFees(call):0n,cf=graduated?await m.creatorFees(call):0n;
    return {pool,graduated,complete,liquidityLocked:graduated,reserve:formatUnits(reserve,d),sold:formatUnits(sold,18),supply:formatUnits(supply,18),circulatingSupply:formatUnits(circulating,18),deadSupply:formatUnits(deadBalance,18),saleCap:formatUnits(BigInt(r.saleCapRaw),18),spotPrice:price,fdvQuote:fdv,circulatingMarketCapQuote:marketCap,supplyPolicy:'exclude curve/pool inventory and known dead address v1',priceUsd:null,usdBasis:null,protocolFees:formatUnits(cp+pf,d),creatorFees:formatUnits(cc+cf,d),remainingBuy:complete||soldOut?'0':formatUnits(await c.completionQuote(call),d),...(r.curveModel===10?{remainingBase:complete||soldOut?'0':formatUnits(await c.remainingAtBaseFee(call),d)}:{}),indexedBlock:height,indexedBlockHash:block.hash,priceTimestamp:block.timestamp,...dev};
  }
  async readDexSnapshot(r,height,block,{c,t,pool,sold,complete,supply,deadBalance}) {
    const call={blockTag:height},m=new Contract(pool,this.contracts.dexPool.abi,this.provider),[slot,asset0,asset1,liquidity,fee,lockerAddress,splitterAddress,positionId,cp,cc]=await Promise.all([m.slot0(call),m.token0(call),m.token1(call),m.liquidity(call),m.fee(call),c.locker(call),c.feeSplitter(call),c.positionId(call),c.protocolFees(call),c.creatorFees(call)]);
    const tokenFirst=asset0.toLowerCase()===r.address,quoteAsset=tokenFirst?asset1:asset0,d=r.quoteDecimals;
    const square=slot[0]*slot[0],Q=2n**192n,n=tokenFirst?square:Q,den=tokenFirst?Q:square;
    const inventory=await t.balanceOf(r.curve,call)+await t.balanceOf(pool,call),circulating=supply-deadBalance-inventory;
    const price=ratio(n*10n**18n,den*10n**BigInt(d)),reserve=await new Contract(quoteAsset,['function balanceOf(address) view returns(uint256)'],this.provider).balanceOf(pool,call);
    const locker=new Contract(lockerAddress,this.contracts.locker.abi,this.provider),manager=new Contract(await locker.manager(call),['function ownerOf(uint256) view returns(address)'],this.provider);
    const locked=await locker.locked(call)&&(await manager.ownerOf(positionId,call)).toLowerCase()===lockerAddress.toLowerCase();
    const splitter=new Contract(splitterAddress,this.contracts.splitter.abi,this.provider),rewards=[];
    for(const asset of [asset0,asset1]){const tokenAsset=asset.toLowerCase()===r.address;rewards.push({asset,symbol:tokenAsset?r.symbol:r.pair==='native'?'WETH':r.quoteSymbol,decimals:tokenAsset?18:d,creator:formatUnits(await splitter.claimable(asset,r.reward,call),tokenAsset?18:d)});}
    return {pool,graduated:true,complete,liquidityLocked:locked,locker:lockerAddress,feeSplitter:splitterAddress,positionId:positionId.toString(),venue:this.dexName,feeBps:Number(fee)/100,tokenFirst,quoteAsset,liquidity:liquidity.toString(),reserve:formatUnits(reserve,d),reserveBasis:'actual DEX quote balance, including uncollected fees',sold:formatUnits(sold,18),supply:formatUnits(supply,18),circulatingSupply:formatUnits(circulating,18),deadSupply:formatUnits(deadBalance,18),saleCap:formatUnits(BigInt(r.saleCapRaw),18),spotPrice:price,fdvQuote:ratio(n*supply,den*10n**BigInt(d)),circulatingMarketCapQuote:ratio(n*circulating,den*10n**BigInt(d)),supplyPolicy:'exclude curve/pool inventory and known dead address v1',priceUsd:null,usdBasis:null,protocolFees:formatUnits(cp,d),creatorFees:formatUnits(cc,d),dexRewards:rewards,rewardsBasis:'collected fees available to claim; collect the position to settle more',remainingBuy:'0',indexedBlock:height,indexedBlockHash:block.hash,priceTimestamp:block.timestamp};
  }
  async readV2Snapshot(r,height,block,{c,t,pool,sold,complete,supply,deadBalance}){
    const call={blockTag:height},m=new Contract(pool,this.contracts.dexPool.abi,this.provider);
    const [asset0,asset1,reserves,lp,locked,cp,cc,allocation]=await Promise.all([m.token0(call),m.token1(call),m.getReserves(call),m.totalSupply(call),m.balanceOf(dead,call),c.protocolFees(call),c.creatorFees(call),c.creatorRewardVault(call)]);
    const first=asset0.toLowerCase()===r.address,rt=first?reserves[0]:reserves[1],rq=first?reserves[1]:reserves[0],d=r.quoteDecimals;
    const circulating=supply-deadBalance-await t.balanceOf(r.curve,call)-await t.balanceOf(pool,call);
    return {pool,graduated:true,complete,liquidityLocked:locked>0n,locker:dead,feeSplitter:allocation,positionId:'0',venue:'Uniswap v2',feeBps:30,tokenFirst:first,quoteAsset:first?asset1:asset0,liquidity:String(lp),reserve:formatUnits(rq,d),reserveBasis:'V2 reserves',sold:formatUnits(sold,18),supply:formatUnits(supply,18),circulatingSupply:formatUnits(circulating,18),deadSupply:formatUnits(deadBalance,18),saleCap:formatUnits(BigInt(r.saleCapRaw),18),spotPrice:ratio(rq*10n**18n,rt*10n**BigInt(d)),fdvQuote:ratio(rq*supply,rt*10n**BigInt(d)),circulatingMarketCapQuote:ratio(rq*circulating,rt*10n**BigInt(d)),priceUsd:null,usdBasis:null,protocolFees:formatUnits(cp,d),creatorFees:formatUnits(cc,d),dexRewards:[{asset:r.address,symbol:r.symbol,decimals:18,creator:formatUnits(await t.balanceOf(allocation,call),18)}],rewardsBasis:'creator token-tax allocation; V2 LP fees compound in permanently locked liquidity',remainingBuy:'0',indexedBlock:height,indexedBlockHash:block.hash,priceTimestamp:block.timestamp};
  }
  /** Latest trades across every token of this index, newest first (the "Last sale" strip). */
  walletTrades(wallet) {
    return this.db.prepare("SELECT timestamp,data FROM trades WHERE lower(json_extract(data,'$.account'))=? ORDER BY timestamp DESC,height DESC,idx DESC LIMIT 100")
      .all(wallet).map(row=>({...JSON.parse(row.data),timestamp:row.timestamp}));
  }
  recentTrades(limit=20){return this.db.prepare('SELECT timestamp,data FROM trades ORDER BY timestamp DESC,height DESC,idx DESC LIMIT ?').all(Math.max(1,Math.min(100,limit))).map(r=>({...decode(r.data),timestamp:r.timestamp}));}
  /** Trades above a height, oldest first: what a live feed needs to publish exactly the new ones. */
  tradesSince(height,limit=200){return this.db.prepare('SELECT data FROM trades WHERE height>? ORDER BY height,idx LIMIT ?').all(Number(height)||0,Math.max(1,Math.min(500,limit))).map(r=>decode(r.data));}
  trades(address,limit=100){return this.db.prepare('SELECT data FROM trades WHERE address=? ORDER BY height DESC,idx DESC LIMIT ?').all(address.toLowerCase(),Math.max(1,Math.min(500,limit))).map(r=>decode(r.data));}
  /**
   * Every trade in [from, to) (seconds) across listed tokens, oldest first, with its token and quote asset (keepers).
   * `scoreFeeRaw`: its fee without the launch-protection extra.
   */
  tradesBetween(from,to){
    const records=new Map(this.tokens().map(t=>[t.address,t]));
    return this.db.prepare('SELECT address,timestamp,data FROM trades WHERE timestamp>=? AND timestamp<? ORDER BY height,idx').all(Math.floor(from),Math.floor(to)).map(r=>{const t=decode(r.data),k=records.get(r.address);return {...t,token:r.address,timestamp:r.timestamp,asset:(k?.quoteAddress??k?.quote??ZeroAddress).toLowerCase(),quoteDecimals:k?.quoteDecimals??18,creator:k?.creator?.toLowerCase()??null,pair:k?.pair,scoreFeeRaw:normalFeeRaw(t.feeRaw,t.feeBps,k?.feeSchedule?.base).toString()};});
  }
  /**
   * Time-weighted average spot price (quote per token, display units) over the `seconds` before `now`, from the stored
   * snapshots: each price holds until the next one. Null without a snapshot.
   */
  twap(address,now,seconds=3600){
    const rows=this.db.prepare('SELECT s.data,b.timestamp FROM snapshots s JOIN blocks b ON b.height=s.height WHERE s.address=? ORDER BY s.height').all(String(address).toLowerCase()).map(r=>({p:Number(decode(r.data).spotPrice),t:r.timestamp})).filter(x=>Number.isFinite(x.p)&&x.p>0&&x.t<=now);
    if(!rows.length)return null;
    const from=now-seconds;let total=0,weight=0;
    for(let i=0;i<rows.length;i++){const a=Math.max(rows[i].t,from),b=i+1<rows.length?Math.min(rows[i+1].t,now):now;if(b>a){total+=rows[i].p*(b-a);weight+=b-a;}}
    return weight?total/weight:rows.at(-1).p;
  }
  /** A token's Transfer events with block times, oldest first (keepers: holder balances over time, creator transfers). */
  transfersOf(address){
    const token=this.tokenAt(address);if(!token)return [];
    return this.db.prepare('SELECT e.data,b.timestamp FROM events e LEFT JOIN blocks b ON b.height=e.height WHERE e.address=? ORDER BY e.height,e.idx').all(token.address).map(r=>({e:decode(r.data),timestamp:r.timestamp})).filter(x=>x.e.kind==='token'&&x.e.name==='Transfer').map(x=>({from:String(x.e.args[0]).toLowerCase(),to:String(x.e.args[1]).toLowerCase(),amount:BigInt(x.e.args[2]),timestamp:x.timestamp}));
  }
  holders(address,limit=50){return this.cached(`holders:${String(address).toLowerCase()}:${limit}`,()=>this.computeHolders(address,limit));}
  computeHolders(address,limit=50){
    const balances=new Map(),token=this.tokenAt(address);if(!token)return [];
    const transfers=this.db.prepare("SELECT data FROM events WHERE address=? ORDER BY height,idx").all(token.address);
    for(const row of transfers){
      const e=decode(row.data);if(e.kind!=='token'||e.name!=='Transfer')continue;
      const [from,to,value]=e.args,n=BigInt(value);for(const [a,delta]of [[from,-n],[to,n]]){const key=a.toLowerCase();balances.set(key,(balances.get(key)??0n)+delta);}
    }
    const excluded=new Set([ZeroAddress,dead,token.curve,this.snapshot(token.address)?.pool].filter(Boolean).map(a=>a.toLowerCase()));
    const supply=parseUnits(this.snapshot(token.address)?.supply??'0',18);
    return [...balances].filter(([a,n])=>n>0n&&!excluded.has(a)).sort((a,b)=>a[1]>b[1]?-1:a[1]<b[1]?1:0).slice(0,limit).map(([address,n])=>({address,balance:formatUnits(n,18),supplyShare:ratio(n,supply,12)}));
  }

  /** Changes in indexed holdings, marked at the latest execution in the pair currency.
   * Keep this optional and bounded. Large wallets still get their exact current balances. */
  walletHistory(owner){
    const who=String(owner).toLowerCase();
    const listed=new Set(this.tokens().map(t=>t.address.toLowerCase()));
    const changes=new Map();
    const transfers=this.db.prepare(`SELECT e.address,e.sender,e.recipient,e.data,b.timestamp
      FROM events e LEFT JOIN blocks b ON b.height=e.height
      WHERE e.sender=? OR e.recipient=? LIMIT 4097`).all(who,who);
    if(transfers.length>4096)return null;
    for(const transfer of transfers){
      const {address,sender,recipient,timestamp}=transfer;
      if(!listed.has(address)||sender===recipient)continue;
      const event=decode(transfer.data);
      if(event.kind!=='token'||event.name!=='Transfer')continue;
      if(!timestamp)return null;
      if(!changes.has(address))changes.set(address,new Map());
      const ticks=changes.get(address);
      const delta=BigInt(event.args[2])*(sender===who?-1n:1n);
      ticks.set(timestamp,{delta:(ticks.get(timestamp)?.delta??0n)+delta});
    }
    if(changes.size>40)return null;
    const prices=this.db.prepare(`SELECT timestamp,json_extract(data,'$.priceQuote') AS price
      FROM trades WHERE address=? ORDER BY timestamp,height,idx LIMIT ?`);
    const history=[];
    let budget=6000;
    for(const [address,ticks] of changes){
      for(const {timestamp,price} of prices.iterate(address,budget+1)){
        if(--budget<0)return null;
        ticks.set(timestamp,{...ticks.get(timestamp),price:Number(price)});
      }
      const points=[];
      let balance=0n,lastPrice;
      for(const [time,tick] of [...ticks].sort(([a],[b])=>a-b)){
        balance+=tick.delta??0n;
        if(balance<0n)return null;
        if(tick.price!=null)lastPrice=tick.price;
        if(!balance&&!points.length)continue;
        if(balance&&!(Number.isFinite(lastPrice)&&lastPrice>0))return null;
        const value=balance?Number(formatUnits(balance,18))*lastPrice:0;
        if(points.at(-1)?.[1]!==value)points.push([time,value]);
      }
      if(points.length)history.push({address,points});
    }
    return history;
  }

  /** One wallet's balance in every listed token, from a single pass over Transfer events (the same source as holders()). */
  balancesOf(owner){
    const who=String(owner??'').toLowerCase();if(!/^0x[0-9a-f]{40}$/.test(who))throw new Error('Invalid owner address.');
    const listed=new Set(this.tokens().map(t=>t.address)),balances=new Map();
    // Outgoing and incoming transfers only; a transfer to oneself cancels out because it appears in both.
    for(const [sql,side]of [['SELECT address,data FROM events WHERE sender=? ORDER BY height,idx',-1n],['SELECT address,data FROM events WHERE recipient=? ORDER BY height,idx',1n]]){
      for(const row of this.db.prepare(sql).all(who)){
        const e=decode(row.data);if(e.kind!=='token'||e.name!=='Transfer')continue;
        const token=e.address.toLowerCase();if(!listed.has(token))continue;
        const n=BigInt(e.args[2]);
        balances.set(token,(balances.get(token)??0n)+side*n);
      }
    }
    return [...balances].filter(([,n])=>n>0n).map(([address,n])=>({address,balance:formatUnits(n,18)}));
  }

  candles(address,interval=60,limit=100,until,since) {if(until||since)return this.computeCandles(address,interval,limit,until,since);return this.cached(`candles:${String(address).toLowerCase()}:${interval}:${limit}`,()=>this.computeCandles(address,interval,limit));}
  computeCandles(address,interval=60,limit=100,until,since) {
    if(!CANDLE_INTERVALS.includes(interval))throw new Error('Unsupported candle interval.');
    const span=Math.max(1,Math.min(500,limit))*interval;
    // The answer is the last `limit` buckets, so history older than that cannot change it.
    const latest=this.db.prepare('SELECT MAX(timestamp) t FROM trades WHERE address=?').get(address.toLowerCase())?.t;
    if(latest==null)return [];
    const rows=this.db.prepare('SELECT data FROM trades WHERE address=? AND timestamp BETWEEN ? AND ? ORDER BY height,idx').iterate(address.toLowerCase(),Math.max(since??0,(until??latest)-span*2),until??latest),buckets=new Map();
    const compare=(a,b)=>{const scale=s=>BigInt(s.split('.')[0]+(s.split('.')[1]??'').padEnd(24,'0'));return scale(a)<scale(b);};
    for(const row of rows){const t=decode(row.data),time=Math.floor(t.timestamp/interval)*interval,p=t.priceQuote;if(p===null)continue;
      let c=buckets.get(time);if(!c){c={timestamp:time,open:p,high:p,low:p,close:p,quoteVolumeRaw:0n,buyQuoteRaw:0n,sellQuoteRaw:0n,tokenVolumeRaw:0n,trades:0,priceBasis:t.priceBasis};buckets.set(time,c);}
      if(compare(c.high,p))c.high=p;if(compare(p,c.low))c.low=p;c.close=p;c.quoteVolumeRaw+=BigInt(t.quoteRaw);if(t.side==='buy'||t.side==='sell')c[t.side+'QuoteRaw']+=BigInt(t.quoteRaw);c.tokenVolumeRaw+=BigInt(t.tokenRaw);c.trades++;
    }
    return [...buckets.values()].slice(-Math.max(1,Math.min(500,limit))).map(c=>({...c,buyQuoteRaw:String(c.buyQuoteRaw),sellQuoteRaw:String(c.sellQuoteRaw),quoteVolumeRaw:c.quoteVolumeRaw.toString(),tokenVolumeRaw:c.tokenVolumeRaw.toString()}));
  }
  status(){const tip=this.tip();return {chainId:this.chainId,factory:this.factory,indexedBlock:tip?.height??null,headBlock:this.head??null,lag:tip && this.head!==undefined?this.head-tip.height:null,confirmations:this.confirmations,finality:this.confirmations?'confirmation depth':'local provisional',error:this.lastError,backend:'SQLite WAL',adapters:['Elpida curve',this.contracts.dexPool?'Uniswap v3':'Elpida custom test pool'],tokens:this.db.prepare('SELECT COUNT(*) n FROM tokens').get().n};}
  async close(){await this.queue;this.db.close();}
}
