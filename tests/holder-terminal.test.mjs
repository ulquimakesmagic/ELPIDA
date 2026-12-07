import test from 'node:test';
import assert from 'node:assert/strict';
import {Wallet} from 'ethers';
import {generateKeyPairSync,sign} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {positionSummary} from '../packages/core/position.mjs';
import {HolderTheses} from '../apps/api/holder-theses.mjs';
import {marketActivity, CLOCK_SKEW_SECONDS} from '../apps/api/market-activity.mjs';

test('market periods use execution prices at their boundaries and deduplicate indexed accounts', t => {
 const db = new DatabaseSync(':memory:'), now = 200000;
 t.after(() => db.close());
 db.exec('CREATE TABLE trades (address TEXT, height INTEGER, idx INTEGER, timestamp INTEGER, data TEXT)');
 const add = db.prepare('INSERT INTO trades VALUES (?, ?, ?, ?, ?)');
 const trades = [
  [90000, 'buy', '0xA0', 1], [21601, 'buy', '0xA0', 2], [900, 'sell', '0xB0', 4],
  [300, 'buy', '0xC0', 4], [10, 'sell', '0xA0', 6], [10, 'buy', '0xa0', 8], [9, 'sell', null, 8], [-1, 'sell', '0xDead', 99]
 ];
 for (const [idx, [age, side, account, priceQuote]] of trades.entries()) {
  add.run('token', idx, 0, now - age, JSON.stringify({ side, account, priceQuote, quoteAmount: '2' }));
 }
 const market = marketActivity(db, 'token', { now });
 assert.deepEqual(market['5m'], { change: 100, buys: 1, sells: 2, buyVolume: 2, sellVolume: 4, buyers: 1, sellers: 1, traders: 1 });
 assert.deepEqual(Object.values(market).map(window => [window.buys + window.sells, window.traders, window.change]),
  [[3, 1, 100], [5, 3, 300], [5, 3, 300], [6, 3, 700]]);
 assert.equal(marketActivity(db, 'missing', { now })['24h'].change, null);
});
test('a live read counts a trade stamped a little after the server clock (7 December 2026: CI dropped a fresh launch)', t => {
 const db = new DatabaseSync(':memory:'), now = Math.floor(Date.now() / 1000);
 t.after(() => db.close());
 db.exec('CREATE TABLE trades (address TEXT, height INTEGER, idx INTEGER, timestamp INTEGER, data TEXT)');
 const add = db.prepare('INSERT INTO trades VALUES (?, ?, ?, ?, ?)');
 add.run('token', 1, 0, now + 34, JSON.stringify({ side: 'buy', account: '0xA0', priceQuote: 1, quoteAmount: '0.025' }));
 add.run('token', 2, 0, now + CLOCK_SKEW_SECONDS + 60, JSON.stringify({ side: 'buy', account: '0xB0', priceQuote: 1, quoteAmount: '5' }));
 const live = marketActivity(db, 'token');
 for (const w of Object.values(live)) { assert.equal(w.buys, 1); assert.equal(w.buyVolume, 0.025); }
 assert.equal(marketActivity(db, 'token', { now })['24h'].buys, 0, 'a read at a fixed time stays strict');
});
test('weighted average cost keeps remaining basis and realized P&L across partial sells',()=>{
 const p=positionSummary({trades:[{side:'buy',tokenAmount:'100',quoteAmount:'10'},{side:'buy',tokenAmount:'100',quoteAmount:'30'},{side:'sell',tokenAmount:'50',quoteAmount:'15'}],balance:'150',price:'0.3',supply:'1000000000'});
 assert.equal(p.basisKnown,true);assert.equal(p.costQuote,'30.0');assert.equal(p.entryMarketCapQuote,'200000000.0');assert.equal(p.realizedQuote,'5.0');assert.equal(p.unrealizedQuote,'15.0');assert.equal(p.unrealizedPercent,'50.0');
});
test('transfers, missing buys and router attribution never fabricate an entry or P&L',()=>{
 const base={trades:[{side:'buy',tokenAmount:'1',quoteAmount:'0.000000000000000001'}],balance:'1',price:0.00000001,supply:'1000000000'};assert.equal(positionSummary(base).basisKnown,true);assert.equal(positionSummary({...base,untrackedTransfers:true}).entryMarketCapQuote,null);assert.equal(positionSummary({...base,balance:'2'}).unrealizedQuote,null);assert.equal(positionSummary({...base,trades:[{...base.trades[0],account:'a',sender:'router',accountBasis:'pool recipient'}]}).basisKnown,false);
});
test('wallet-signed theses reject tampering, spoofing, replay and lost holdings; revisions survive restart',async t=>{
 const root=mkdtempSync(join(tmpdir(),'elpida-theses-'));t.after(()=>rmSync(root,{recursive:true,force:true}));let now=2000000000000,holds=true;const path=join(root,'public-theses.sqlite'),wallet=Wallet.createRandom(),other=Wallet.createRandom(),token=Wallet.createRandom().address,body={network:'base-sepolia',token,author:wallet.address,text:'My initial view.'};
 let store=new HolderTheses({path,origin:'https://elpida.example',now:()=>now,holding:async()=>holds});const prepared=await store.prepare(body),signature=await wallet.signMessage(prepared.message);await assert.rejects(store.save({...body,text:'Changed',nonce:prepared.nonce,signature}),/changed/);await assert.rejects(store.save({...body,nonce:prepared.nonce,signature:await other.signMessage(prepared.message)}),/selected wallet/);await store.save({...body,nonce:prepared.nonce,signature});await assert.rejects(store.save({...body,nonce:prepared.nonce,signature}),/expired or changed/);await assert.rejects(store.prepare(body),/one minute/);
 now+=60001;const updated={...body,text:'Updated view with new risks.'},p2=await store.prepare(updated);holds=false;await assert.rejects(store.save({...updated,nonce:p2.nonce,signature:await wallet.signMessage(p2.message)}),/no longer hold/);holds=true;await store.save({...updated,nonce:p2.nonce,signature:await wallet.signMessage(p2.message)});store.close();store=new HolderTheses({path,holding:async()=>holds});const i={network:body.network,token:token.toLowerCase(),author:wallet.address.toLowerCase()};assert.equal(store.list(i.network,i.token).length,1);assert.equal(store.history(i).length,2);assert.equal(store.latest(i).text,updated.text);store.close();
});
test('Solana holder messages use verified Ed25519 signatures',async()=>{
 const {publicKey,privateKey}=generateKeyPairSync('ed25519'),author=new PublicKey(publicKey.export({format:'der',type:'spki'}).subarray(-32)).toBase58(),store=new HolderTheses({holding:async()=>true}),body={network:'solana-devnet',token:author,author,text:'A Solana thesis.'};const p=await store.prepare(body);await store.save({...body,nonce:p.nonce,signature:sign(null,Buffer.from(p.message),privateKey).toString('base64')});assert.equal(store.history(body).length,1);store.close();
});

test('V2 trades attributed by Elpida\'s factory or router keep a known cost basis; other routers do not', () => {
 const me='0xf5b0', router='0x7777', trade=(side,tokenAmount,quoteAmount,accountBasis)=>({side,tokenAmount,quoteAmount,account:me,sender:router,accountBasis});
 const p=positionSummary({trades:[trade('buy','100','10','launch first buy (factory buyer)'),trade('buy','100','30','Elpida router'),trade('sell','50','20','Elpida router')],balance:'150',price:0.5,supply:'1000'});
 assert.equal(p.basisKnown,true); assert.equal(p.costQuote,'30.0'); assert.equal(p.realizedQuote,'10.0');
 const other=positionSummary({trades:[trade('buy','100','10','transaction sender; trade went through another router')],balance:'100',price:0.5,supply:'1000'});
 assert.equal(other.basisKnown,false,'a trade through another router is not trusted for cost basis');
 assert.equal(positionSummary({trades:[trade('buy','100','10','Elpida router')],balance:'90',price:0.5,supply:'1000'}).basisKnown,false,'the balance must still match the trades');
});
