import {test} from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import {Wallet} from 'ethers';
import {HolderChat} from '../apps/api/holder-chat.mjs';
import {repliesTo,sameAuthor} from '../apps/web/community.mjs';
import {launchTime,creatorTokens,pulseLanes} from '../apps/web/pulse.mjs';
import {practiceMarket,practiceTrade,marketValue} from '../apps/web/practice.mjs';
import {artworkRecord,graphicCache,tokenGraphic} from '../apps/api/token-graphic.mjs';
import {paidUsdc,lockedReserves} from '../apps/web/proof.mjs';
import {renderTokenPage} from '../packages/core/token-seo.mjs';

test('Pulse separates launch stages and excludes hidden tokens and unrelated creators',()=>{
  const common={creator:'0x'+'a'.repeat(40),network:'bnb-mainnet',saleCap:100};
  const tokens=[{...common,sold:79},{...common,sold:80},{...common,complete:true},{...common,graduated:true},{...common,hidden:true}];
  assert.deepEqual(pulseLanes(tokens),[[tokens[0]],[tokens[2],tokens[1]],[tokens[3]]]);
  assert.equal(creatorTokens(tokens,common.creator,common.network).length,4);
  assert.equal(creatorTokens(tokens,common.creator,'base-mainnet').length,0);
  assert.equal(launchTime({created:1796744071000}),launchTime({created:1796744071}));
  assert.equal(sameAuthor('SolAddress','solAddress'),false);
});

for (const start of [3000,20000]) test('practice curve · '+start+' has a reversible price, fees and capped graduation',()=>{
  const initial=practiceMarket('Test',start);
  const bought=practiceTrade(initial,'buy',100);
  assert.ok(marketValue(bought)>start);
  const sold=practiceTrade(bought,'sell',bought.tokens);
  assert.equal(sold.tokens,0);
  assert.ok(Math.abs(sold.cash+sold.fees-initial.cash)<1e-6);
  assert.ok(sold.cash<initial.cash);
  for (const amount of [0,-1,Infinity,NaN,initial.cash+1]) assert.throws(()=>practiceTrade(initial,'buy',amount));
  assert.throws(()=>practiceTrade(initial,'sell',10));
  const end=practiceTrade(initial,'buy',initial.cash);
  assert.ok(end.graduated && end.cash>0);
  assert.ok(Math.abs(marketValue(end)-end.target)<1e-5);
  assert.throws(()=>practiceTrade(end,'buy',1));
});

test('creator pins require the indexed author and respect signed updates, moderation and clearing',async t=>{
  let now=1900000000000;
  const db=new HolderChat({origin:'https://example.com',now:()=>now,holding:async()=>true});
  t.after(()=>db.close());
  const owner=Wallet.createRandom(), other=Wallet.createRandom(), token=Wallet.createRandom().address;
  const pins=()=>db.pins('base-mainnet',token,owner.address);
  async function post(wallet,text){
    now+=16000;
    const body={network:'base-mainnet',token,author:wallet.address,text};
    const request=await db.prepare(body);
    await db.save({...body,nonce:request.nonce,signature:await wallet.signMessage(request.message)});
  }
  await post(other,'Update: impersonation');
  assert.deepEqual(pins(),{});
  await post(owner,'Update: Alpha');
  assert.equal(pins().Update.text,'Update: Alpha');
  db.moderate(pins().Update.id,true,'Removed by moderator');
  assert.deepEqual(pins(),{});
  await post(owner,'Theme: Tide');
  await post(owner,'Theme: Clear');
  assert.deepEqual(pins(),{});
});

test('poll counts use visible replies, one latest vote and one reaction per address',()=>{
  const rows=['Yes','No','♥','♥','Yes'].map((text,i)=>({author:'abc',id:i+2,replyTo:1,text,hidden:i===4}));
  const count=repliesTo(rows.reverse(),1);
  assert.equal(count('Yes'),0);assert.equal(count('No'),1);assert.equal(count('♥'),1);
  assert.equal(repliesTo(rows,9)('No'),0);
});

test('transparent totals exclude unclaimed funds, non-USDC and unavailable prices',()=>{
  const data={deployed:true,chains:[{assets:{a:{symbol:'USDC',decimals:6},b:{symbol:'ETH',decimals:18}},airdrop:{rounds:[
    {asset:'a',claimed:'1200000',unclaimed:'1000000000'},{asset:'b',claimed:'9000000000000000000'}]}}]};
  assert.equal(paidUsdc(data),1.2);
  assert.equal(paidUsdc({}),null);
  const t={liquidityLocked:true,reserve:'3',usdReference:{status:'fresh',usd:2}};
  assert.equal(lockedReserves([t,{...t,hidden:true}]),6);
  assert.equal(lockedReserves([t,{...t,usdReference:null}]),null);
});

test('graphic is a 1200×630 PNG, graduation changes it and arbitrary URLs cannot supply images',async()=>{
  const token={address:'0x'+'1'.repeat(40),name:'<script> & Q',symbol:'A&B',quoteSymbol:'ETH'};
  const input={token,networkName:'Base',testnet:false};
  const png=await tokenGraphic(input);
  const meta=await sharp(png).metadata();
  assert.deepEqual([meta.width,meta.height,meta.format],[1200,630,'png']);
  assert.notDeepEqual(await tokenGraphic({...input,token:{...token,graduated:true}}),png);
  const origin='https://elpida.fun';
  assert.equal(artworkRecord('https://unrelated.test/api/content/bad',{getPublic:()=>assert.fail()},origin,()=>true),null);
  const page=renderTokenPage({...input,network:'base-mainnet',origin,graphic:true});
  assert.ok(page.includes(origin+'/token/base-mainnet/'+token.address+'/card.png'));
  assert.ok(page.includes('summary_large_image'));
  assert.ok(!page.includes('<script> & Q'));
  let calls=0;
  const render=graphicCache(async()=>{calls++;return png;});
  await Promise.all([render('a'),render('a')]);await render('a');assert.equal(calls,1);
});
