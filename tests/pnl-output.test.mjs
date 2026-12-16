import test from 'node:test';
import assert from 'node:assert/strict';
import {dimensions,encode,filename,linkImage,maxCardChars,pixels} from '../apps/web/pnl-output.mjs';

test('all PnL aspect ratios default to a 3840 pixel long edge',()=>{
  for(const [ratio,width,height] of [['16:9',3840,2160],['4:5',3072,3840],['1:1',3840,3840],['9:16',2160,3840],['2:1',3840,1920]]){
    const size=dimensions(ratio);
    assert.deepEqual(size,{width,height});
    assert.equal(pixels(size),width+' × '+height);
    assert.equal(filename(size),'elpida-position-'+width+'x'+height+'.png');
  }
  assert.deepEqual(dimensions('16:9',2400),{width:2400,height:1350});
  assert.deepEqual(dimensions('9:16',1600),{width:900,height:1600});
});

test('card links keep the chosen pixel dimensions even when adjusting compression',async()=>{
  const calls=[];
  const canvas=Object.freeze({...dimensions('16:9'),toBlob(done,type,quality){
    calls.push([type,quality,this.width,this.height]);
    done({type,size:calls.length===1?maxCardChars:300000});
  }});
  const image=await linkImage(canvas);
  assert.equal(image.type,'image/webp');
  assert.equal(calls.length,2);
  assert.ok(calls.every(([,q,w,h])=>q>=.8&&w===3840&&h===2160));
  assert.equal((await encode(canvas)).type,'image/png');
});

test('the encoder handles unsupported WebP, oversized links and failed PNGs explicitly',async()=>{
  const jpeg=await linkImage({toBlob(done,type){done({type:type==='image/webp'?'image/png':type,size:10});}});
  assert.equal(jpeg.type,'image/jpeg');
  await assert.rejects(linkImage({toBlob(done,type){done({type,size:maxCardChars});}}),/Share the PNG/);
  await assert.rejects(encode({toBlob(done){done(null);}}),/Unable to encode/);
});

// 16 Dec 2026: Malik asked for 4K to 8K cards. 5K and 8K exports; 4K stays the default.
test('PnL cards export at 5K and 8K too, labelled', async () => {
  const { EXPORT_EDGES, edgeLabel, UHD } = await import('../apps/web/pnl-output.mjs');
  assert.deepEqual(EXPORT_EDGES, [1600, 2400, 3840, 5120, 7680]);
  assert.deepEqual(dimensions('16:9', 7680), { width: 7680, height: 4320 });
  assert.deepEqual(dimensions('16:9', 5120), { width: 5120, height: 2880 });
  assert.equal(edgeLabel(7680) + pixels(dimensions('16:9', 7680)), '8K · 7680 × 4320');
  assert.equal(edgeLabel(5120), '5K · ');
  assert.equal(edgeLabel(UHD), '4K · ');
  assert.equal(edgeLabel(2400), '');
});
