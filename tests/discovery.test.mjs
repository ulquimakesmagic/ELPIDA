import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {discoveryTokens,indexedChange} from '../apps/web/discovery.mjs';
const now=2000000000,ref={status:'fresh',usd:2000,updatedAt:now};
const t=(address,price,extra={})=>({address,network:'base',name:address,symbol:address,spotPrice:price,supply:1e9,usdReference:ref,...extra});
test('discovery compares USD caps, puts tokens with no dollar reference last and orders ties deterministically',()=>{
 // 6 November 2026: values are only ever in dollars, so an old reference (d) still values its token; only a pair asset
 // that never had one (c) sorts last.
 const a=t('a',2,{usdReference:{...ref,usd:1}}),b=t('b',1),c=t('c',100,{usdReference:null}),d=t('d',100,{usdReference:{...ref,status:'stale',updatedAt:now-86400}});
 assert.deepEqual(discoveryTokens([d,c,a,b],{},now).map(t=>t.address),['d','b','a','c']);
 assert.deepEqual(discoveryTokens([a,b],{category:'new'},now).map(t=>t.address),['a','b']);
});
test('migration and graduation filters use confirmed lifecycle states',()=>{
 const all=[t('curve',1),t('pending',1,{complete:true}),t('dex',1,{complete:true,graduated:true})];
 assert.deepEqual(discoveryTokens(all,{category:'migrating'},now).map(t=>t.address),['pending']);assert.deepEqual(discoveryTokens(all,{category:'graduated'},now).map(t=>t.address),['dex']);
});
test('price change: the latest trade against the last one at least 24h old, else against the first trade',()=>{
 const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE trades(address TEXT,timestamp INTEGER,data TEXT,height INTEGER,idx INTEGER)');const insert=db.prepare('INSERT INTO trades(address,timestamp,data) VALUES(?,?,?)');
 assert.equal(indexedChange(db,{address:'a'},now),null,'never traded: no change');
 for(const [timestamp,priceQuote] of [[now-86400,2],[now-20,3]])insert.run('a',timestamp,JSON.stringify({timestamp,priceQuote}));
 const day=indexedChange(db,{address:'a'},now);assert.equal(day.percent,50);assert.equal(day.interval,'24h');
 // Quiet for a while: the latest trade is still the current price.
 assert.equal(indexedChange(db,{address:'a'},now+4000).percent,50);
 // Younger than a day: compared with the first trade.
 for(const [timestamp,priceQuote] of [[now-600,4],[now-60,5]])insert.run('b',timestamp,JSON.stringify({timestamp,priceQuote}));
 const young=indexedChange(db,{address:'b'},now);assert.equal(young.percent,25);assert.equal(young.interval,'since launch');
 // A single trade: no movement yet.
 insert.run('c',now-30,JSON.stringify({timestamp:now-30,priceQuote:7}));assert.equal(indexedChange(db,{address:'c'},now).percent,0);
 db.close();
});

test('same-timestamp executions use indexed order and future executions stay out of price changes', () => {
 for (const [column, block] of [['address', 'height'], ['mint', 'slot']]) {
  const db = new DatabaseSync(':memory:');
  try {
   db.exec(`CREATE TABLE trades(${column} TEXT, timestamp INTEGER, data TEXT, ${block} INTEGER, idx INTEGER)`);
   const add = db.prepare('INSERT INTO trades VALUES (?,?,?,?,?)');
   const address = column === 'mint' ? 'MintCase' : '0xabc';
   for (const [timestamp, height, idx, priceQuote] of [
    [now - 86400, 9, 3, 4], [now - 86400, 9, 1, 2],
    [now - 5, 13, 2, 8], [now - 5, 12, 5, 6], [now + 1, 15, 3, 99]
   ]) add.run(address, timestamp, JSON.stringify({ priceQuote, timestamp }), height, idx);
   assert.equal(indexedChange(db, { address: column === 'mint' ? address : '0xABC' }, now).percent, 100);
   add.run('future', now + 1, JSON.stringify({ priceQuote: 5, timestamp: now + 1 }), 15, 4);
   assert.equal(indexedChange(db, { address: 'future' }, now), null);
  } finally { db.close(); }
 }
});
