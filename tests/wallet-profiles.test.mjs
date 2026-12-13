import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Wallet} from 'ethers';
import {PublicKey} from '@solana/web3.js';
import {WalletProfiles,normalizeName} from '../apps/api/wallet-profiles.mjs';
import {alias,canonical,walletHref} from '../apps/web/wallet-label.mjs';
import {XVerification} from '../apps/api/x-verification.mjs';
import {walletData,nativeBalanceReader} from '../apps/api/wallet-data.mjs';
import {EvmIndexer} from '../packages/indexer/evm-indexer.mjs';
import {SolanaIndexer} from '../packages/indexer/solana-indexer.mjs';
import {startServer} from '../apps/api/server.mjs';

const network='base-sepolia',origin='https://test.example';
const networks=[{key:network,chainId:84532},{key:'solana-devnet'}];
const a=Wallet.createRandom(),b=Wallet.createRandom();
const request=(db,op,w,body={})=>db.handle(op,{network,wallet:w.address,...body},origin);
const prepare=(db,w,action='agree',value='')=>request(db,'prepare',w,{action,value});
async function save(db,w,c){
  const signature=await w.signMessage(c.message);
  return request(db,'save',w,{nonce:c.nonce,signature});
}

test('wallet labels keep EVM case variants together and Solana case distinct',()=>{
  assert.equal(alias(a.address),alias(a.address.toLowerCase()));
  assert.match(alias(a.address),/^([A-Z][a-z]+){3}$/);
  assert.notEqual(canonical('A'.repeat(43)),canonical('a'.repeat(43)));
  assert.equal(walletHref(network,a.address),'#/profile?chain=base-sepolia&wallet='+a.address.toLowerCase());
  for(const invalid of ['elpida_team','1word','dev','hello world','x','abc\n','a'.repeat(19),null])
    assert.throws(()=>normalizeName(invalid));
});

test('receipts bind wallet, action, origin, chain and documents and survive restarts',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'elpida-identity-')),path=join(dir,'proofs.sqlite');
  let now=1000;
  let db=new WalletProfiles({networks,path,now:()=>now});
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  assert.throws(()=>prepare(db,a,'username','artist'),/documents/);
  const c=prepare(db,a);
  assert.match(c.message,/Terms of Use and Privacy Policy/);
  assert.match(c.message,/84532/);
  assert.ok(c.message.includes(c.digest));
  await assert.rejects(save(db,a,{...c,message:c.message+'!'}),/did not match/);
  await assert.rejects(save(db,b,c),/expired/);
  const proof={wallet:a.address,network,nonce:c.nonce,signature:await a.signMessage(c.message)};
  assert.throws(()=>db.handle('save',proof,'https://other.example'),/expired/);
  assert.throws(()=>db.handle('save',{...proof,network:'solana-devnet'},origin));
  db.handle('save',proof,origin);
  assert.throws(()=>db.handle('save',proof,origin),/already used/);
  const rename=prepare(db,a,'username','Alice_1');
  now=rename.expires;
  await assert.rejects(save(db,a,rename),/expired/);
  db.close();
  db=new WalletProfiles({networks,path});
  const state=request(db,'status',a);
  assert.equal(state.accepted,true);
  assert.equal(state.username,'');
  assert.equal('signature' in state,false);
  assert.equal(db.db.prepare('SELECT message FROM proofs').get().message,c.message);
  assert.equal(db.handle('status',proof,'https://other.example').accepted,false);
  db.close();
  db=new WalletProfiles({networks,path,restricted:['Example']});
  assert.equal(request(db,'status',a).accepted,false);
});

test('signed names remain unique on concurrent saves, can be removed, and follows are signed',async t=>{
  const db=new WalletProfiles({networks});t.after(()=>db.close());
  for(const w of [a,b])await save(db,w,prepare(db,w));
  const ca=prepare(db,a,'username','Lion_1'),cb=prepare(db,b,'username','lion_1');
  assert.match(ca.message,/@lion_1/);
  assert.equal((await save(db,a,ca)).username,'lion_1');
  await assert.rejects(save(db,b,cb),/taken/);
  assert.throws(()=>prepare(db,b,'username','LION_1'),/taken/);
  assert.equal(request(db,'names',a,{wallets:[a.address]}).names[canonical(a.address)],'lion_1');
  assert.throws(()=>prepare(db,a,'follow',a.address));
  await save(db,b,prepare(db,b,'follow',a.address));
  assert.equal(request(db,'status',a,{viewer:b.address}).followed,true);
  assert.equal(request(db,'status',b).following,1);
  assert.deepEqual(request(db,'connections',b,{direction:'following'}).rows,[{address:canonical(a.address),username:'lion_1'}]);
  assert.equal(request(db,'connections',a,{direction:'followers'}).rows[0].address,canonical(b.address));
  await save(db,b,prepare(db,b,'unfollow',a.address));
  assert.equal(request(db,'status',a).followers,0);
  await save(db,a,prepare(db,a,'username',''));
  assert.equal(request(db,'status',a).username,'');
});

test('Solana proofs require the matching Ed25519 signature',t=>{
  const db=new WalletProfiles({networks});t.after(()=>db.close());
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const wallet=new PublicKey(publicKey.export({format:'der',type:'spki'}).subarray(-32)).toBase58();
  const params={network:'solana-devnet',wallet};
  for(const [action,value] of [['agree',''],['username','lion']]){
    const c=db.handle('prepare',{...params,action,value},origin);
    assert.throws(()=>db.handle('save',{...params,nonce:c.nonce,signature:'no'},origin));
    const signature=sign(null,Buffer.from(c.message),privateKey).toString('base64');
    assert.equal(db.handle('save',{...params,nonce:c.nonce,signature},origin).username,value);
  }
});

test('activity reads only that wallet, orders by time, and caps results on both ledgers',async t=>{
  for(const [klass,key,owner] of [[EvmIndexer,network,canonical(a.address)],[SolanaIndexer,'solana-devnet','A'.repeat(43)]]){
    const db=new DatabaseSync(':memory:');t.after(()=>db.close());
    db.exec('CREATE TABLE trades(timestamp INTEGER, height INTEGER, slot INTEGER, idx INTEGER, data TEXT)');
    for(let i=0;i<105;i++)db.prepare('INSERT INTO trades VALUES(?,?,?,?,?)').run(i,i,i,i,JSON.stringify({
      account:i===104?b.address:klass===EvmIndexer?a.address:owner,token:b.address,tokenAmount:'22',side:'buy'}));
    const index={db,walletTrades:klass.prototype.walletTrades,tip:()=>({timestamp:Math.floor(Date.now()/1000)})};
    const publicIndex={all:()=>[{index,validated:true,lastSuccess:new Date().toISOString()}]};
    const {rows,partial}=await walletData({op:'activity',network:key,owner,publicIndex,solanaIndex:index});
    assert.equal(rows.length,100);
    assert.equal(rows[0].timestamp,103);
    assert.equal(partial,false);
  }
});

test('public profile endpoints reject missing CSRF and record a real off-chain test signature',async t=>{
  const app=await startServer({port:0,seed:false});t.after(()=>app.close());
  const config=await (await fetch(app.url+'/api/config')).json();
  const params={network:config.testnets[0].key,wallet:a.address};
  const post=(op,body,csrf=config.csrf)=>fetch(app.url+'/api/identity/'+op,{method:'POST',
    headers:{'Content-Type':'application/json',Origin:app.url,'X-Elpida-Token':csrf},body:JSON.stringify({...params,...body})});
  assert.equal((await post('prepare',{action:'agree'},'')).status,403);
  const c=await (await post('prepare',{action:'agree'})).json();
  const signature=await a.signMessage(c.message);
  assert.equal((await post('save',{nonce:c.nonce,signature})).status,200);
  assert.equal((await (await post('status')).json()).accepted,true);
  const all=app.publicIndex.all;
  try{
    app.publicIndex.all=()=>[{validated:true,provider:{getBalance:async()=>100000000000000000n}}];
    const native=await (await post('native')).json();
    assert.equal(native.balance,'0.1');
    assert.equal(native.symbol,config.testnets[0].nativeCurrency.symbol);
  }finally{app.publicIndex.all=all;}
});

test('holdings flag stale EVM data and sum multiple Solana accounts per listed mint',async()=>{
  const publicIndex={all:()=>[{index:{balancesOf:()=>[{address:b.address,balance:'1'}]},validated:true,lastSuccess:'2020-01-01'}]};
  const evm=await walletData({op:'holdings',network,owner:a.address,publicIndex});
  assert.equal(evm.partial,true);
  assert.equal(evm.rows[0].balance,'1');
  assert.equal(evm.rows[0].network,network);
  const mint=PublicKey.default.toBase58();
  const account=amount=>({account:{data:{parsed:{info:{mint,tokenAmount:{amount,decimals:6}}}}}});
  let read=false;
  const solanaIndex={listings:()=>[{address:mint}],connection:{getParsedTokenAccountsByOwner:async()=>{
    const value=read?[]:[account('500000'),account('750000')];read=true;return {value};
  }}};
  const sol=await walletData({op:'holdings',network:'solana-devnet',owner:mint,solanaIndex});
  assert.deepEqual(sol.rows,[{address:mint,balance:'1.25'}]);
  await assert.rejects(walletData({op:'holdings',network,publicIndex:{all:()=>[]}}),/unavailable/);
});

test('validated saved transfers survive a failed poll, while unvalidated indexes stay excluded',async()=>{
  const owner=a.address.toLowerCase();
  const index={balancesOf:()=>[{address:b.address,balance:'3'}],walletTrades:()=>[{token:b.address,side:'sell',timestamp:5,tokenAmount:'4'}]};
  const publicIndex={all:()=>[
    {index,validated:true,lastSuccess:new Date().toISOString(),error:'retrying'},
    {index,validated:false,lastSuccess:new Date().toISOString()},
    {index,validated:true,error:'failed at startup'},
    {index,validated:true}
  ]};
  for(const op of ['holdings','activity']){
    const data=await walletData({op,network,owner,publicIndex});
    assert.equal(data.partial,true);
    assert.equal(data.rows.length,1);
  }
});

test('EVM history follows actual transfers, reprices held balances and omits unpriced history',t=>{
  const db=new DatabaseSync(':memory:');t.after(()=>db.close());
  db.exec('CREATE TABLE events(sender TEXT,recipient TEXT,address TEXT,height INTEGER,data TEXT); CREATE TABLE blocks(height INTEGER,timestamp INTEGER); CREATE TABLE trades(address TEXT,height INTEGER,idx INTEGER,timestamp INTEGER,data TEXT)');
  const owner=a.address.toLowerCase(),address=b.address.toLowerCase();
  const index={db,tokens:()=>[{address}],walletHistory:EvmIndexer.prototype.walletHistory};
  const transfer=(height,from,to,n)=>{
    db.prepare('INSERT INTO blocks VALUES(?,?)').run(height,height*10);
    db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(from,to,address,height,JSON.stringify({kind:'token',name:'Transfer',args:[from,to,String(BigInt(n)*10n**18n)]}));
  };
  transfer(1,address,owner,4);
  transfer(2,owner,owner,20);
  transfer(3,owner,address,1);
  transfer(4,owner,address,3);
  assert.equal(index.walletHistory(owner),null);
  for(const [height,priceQuote] of [[1,2],[2,3],[5,10]])
    db.prepare('INSERT INTO trades VALUES(?,?,?,?,?)').run(address,height,0,height*10,JSON.stringify({priceQuote}));
  assert.deepEqual(index.walletHistory(owner),[{address,points:[[10,8],[20,12],[30,9],[40,0]]}]);
});

test('public X links require agreement and an exact wallet signature, and can be removed',async()=>{
  const db=new WalletProfiles({networks,x:new XVerification({clientId:''})});
  try{
    assert.throws(()=>prepare(db,a,'x','example'),/documents/);
    await save(db,a,prepare(db,a));
    for(const bad of ['intent','name/path','https://example.com','a'.repeat(16),'@test','a?b'])
      assert.throws(()=>prepare(db,a,'x',bad),/valid X/);
    const c=prepare(db,a,'x','Example');
    assert.match(c.message,/https:\/\/x.com\/example/);
    await assert.rejects(save(db,b,c),/expired/);
    await save(db,a,c);
    await assert.rejects(save(db,a,c),/already used/);
    const status=request(db,'status',a);
    assert.equal(status.xHandle,'example');
    assert.equal(status.xVerified,false);
    assert.equal(request(db,'status',b).xHandle,'');
    await save(db,a,prepare(db,a,'x',''));
    assert.equal(request(db,'status',a).xHandle,'');
  }finally{db.close();}
});

test('profile OAuth requires matching X, state, browser and latest signed intent',async()=>{
  let username='different';
  const x=new XVerification({clientId:'test',clientSecret:'',redirectUri:origin+'/api/rewards/x/callback',
    fetcher:async url=>Response.json(url.endsWith('/token')?{access_token:'mock'}:{data:{id:'123',username}})});
  const db=new WalletProfiles({networks,x});
  try{
    await save(db,a,prepare(db,a));
    const start=async()=>{
      const {url,cookie}=await save(db,a,prepare(db,a,'x','example'));
      return {state:new URL(url).searchParams.get('state'),cookie,code:'mock'};
    };
    const first=await start();
    await assert.rejects(db.finishX({...first,cookie:'wrong'}),/session/);
    await assert.rejects(db.finishX(first),/Sign in/);
    assert.equal(request(db,'status',a).xHandle,'');
    username='Example';
    const good=await start();
    await db.finishX(good);
    assert.equal(request(db,'status',a).xVerified,true);
    assert.equal(request(db,'status',a).xHandle,'example');
    await assert.rejects(db.finishX(good),/session/);
    const old=await start();
    await save(db,a,prepare(db,a,'x',''));
    await assert.rejects(db.finishX(old),/superseded/);
    assert.equal(request(db,'status',a).xHandle,'');
  }finally{db.close();}
});

test('native balances preserve units and chain boundaries, coalesce reads and exclude stale prices',async()=>{
  const net={key:'base-mainnet',nativeCurrency:{symbol:'ETH',decimals:18}};
  const bnb={key:'bnb-mainnet',nativeCurrency:{symbol:'BNB',decimals:18}};
  const sol={key:'solana-mainnet',kind:'solana',nativeCurrency:{symbol:'SOL',decimals:9}};
  let calls=0;
  const read=nativeBalanceReader({
    publicIndex:{all:key=>[{validated:key!=='unknown',provider:{getBalance:async owner=>{
      assert.equal(owner,a.address);calls++;return key===net.key?1250000000000000001n:0n;
    }}}]},
    solanaIndex:{network:sol,connection:{getBalance:async key=>{assert.ok(key instanceof PublicKey);return 123456789;}}},
    priceSnapshot:()=>({[net.key]:{usd:2500,status:'fresh'},[bnb.key]:{usd:600,status:'stale'}})
  });
  const [balance]=await Promise.all([read(net,a.address),read(net,a.address)]);
  assert.equal(calls,1);
  assert.deepEqual(balance,{symbol:'ETH',balance:'1.250000000000000001',usd:2500});
  assert.deepEqual(await read(bnb,a.address),{symbol:'BNB',balance:'0.0',usd:null});
  assert.deepEqual(await read(sol,PublicKey.default.toString()),{symbol:'SOL',balance:'0.123456789',usd:null});
  await assert.rejects(read({...net,key:'unknown'},a.address),/unavailable/);
});
