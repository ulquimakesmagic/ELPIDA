import test from 'node:test';
import assert from 'node:assert/strict';
import {idea,parseDesign,requestModel,instructions,localModel} from '../apps/web/studio-models.mjs';

const input={key:'sk-or-onlyforlocaltest',prompt:'A tiny frog',model:'openrouter/free'};
test('local templates and design instructions have a closed vocabulary',()=>{
  const art=idea('green frog over a city');
  assert.deepEqual(art,{motif:'frog',scene:'city',palette:'mint'});
  assert.equal(idea('blue dog on a mountain').scene,'peaks');
  assert.deepEqual(parseDesign(JSON.stringify({...art,url:'https://invalid.example'})),art);
  for(const palette of ['__proto__','constructor','<svg>'])assert.throws(()=>parseDesign(JSON.stringify({...art,palette})));
  assert.match(instructions('banner','ocean',true),/3:1/);
  assert.match(instructions('description','ocean',false),/plain-text/);
});
test('custom models go only to fixed provider endpoints and reject arbitrary model URLs',async t=>{
  const requests=[];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    requests.push(url);
    assert.equal(opts.headers.Authorization,'Bearer '+input.key);
    assert.equal(opts.redirect,'error');
    assert.equal(opts.credentials,'omit');
    assert.equal(opts.referrerPolicy,'no-referrer');
    assert.ok(!opts.body.includes(input.key));
    return Response.json(url.endsWith('/images')?{data:[{b64_json:'iVBORw0KGgo='}]}:{choices:[{message:{content:'draft'}}]});
  });
  await assert.rejects(requestModel({...input,model:'https://invalid.example/'}),/config/);
  await assert.rejects(requestModel({...input,key:'invalid'}),/config/);
  assert.equal(await requestModel(input),'draft');
  assert.ok(await requestModel({...input,raster:true,model:'vendor/image'}) instanceof Blob);
  assert.deepEqual(requests,['https://openrouter.ai/api/v1/chat/completions','https://openrouter.ai/api/v1/images']);
});
test('provider failures do not expose response bodies or fetch untrusted images',async t=>{
  const responses=[new Response(input.key,{status:401}),Response.json({data:[{url:'https://invalid.example'}]}),
    Response.json({data:[{b64_json:btoa('<svg></svg>')}]}),new Response('0'.repeat(65537))];
  t.mock.method(globalThis,'fetch',async()=>responses.shift());
  await assert.rejects(requestModel(input),{message:'401'});
  await assert.rejects(requestModel({...input,raster:true}),/empty/);
  await assert.rejects(requestModel({...input,raster:true}),/format/);
  await assert.rejects(requestModel(input),/large/);
});
test('on-device sessions are destroyed even if generation fails',async t=>{
  let destroyed=false;
  const before=globalThis.LanguageModel;
  t.after(()=>{if(before)globalThis.LanguageModel=before;else delete globalThis.LanguageModel;});
  globalThis.LanguageModel={availability:async()=>'available',create:async()=>({
    prompt:async()=>{throw Error('interrupted');},destroy(){destroyed=true;}
  })};
  await assert.rejects(localModel('brief',new AbortController().signal),/interrupted/);
  assert.equal(destroyed,true);
});
