import {h,short,icon} from './ui.mjs';

const words=[
  'Amber Aqua Ash Bold Bright Calm Coral Cosmic Dawn Deep Dusk Echo Ember Fair Frost Gentle Gold Grand Green Happy Jade Keen Light Lucky Lunar Merry Mist Moss Neon Noble Pale Pearl Pink Polar Pure Quiet Rapid Red Royal Sage Silver Sky Soft Solar Still Sunny Sweet Swift Tiny True Velvet Vivid Warm Wild Wise Blue Brisk Cool Crystal Clear Fresh Night Rare Young',
  'Acorn Apple Basil Beacon Birch Bloom Blueberry Breeze Cedar Cherry Cloud Clover Coast Comet Copper Dawn Delta Drift Fern Field Flame Flint Fog Forest Frost Garden Glacier Gold Harbor Hazel Hill Honey Indigo Ink Iron Jade Lake Leaf Lime Maple Marble Mint Mist Moon Ocean Olive Opal Orbit Pine Plum Rain Reef River Rose Ruby Sand Silk Snow Spring Stone Sun Tide Violet Willow Wind',
  'Ant Badger Bear Bee Bison Bird Bunny Cat Cobra Crab Crane Crow Deer Dog Dove Drake Duck Eagle Elk Falcon Finch Fish Fox Frog Gecko Goat Hawk Heron Horse Koala Lamb Lark Lion Lynx Mole Mouse Orca Otter Owl Panda Parrot Penguin Puma Quail Rabbit Raven Robin Seal Shark Sheep Sloth Snail Swan Tiger Toad Trout Turtle Viper Whale Wolf Wren Yak Zebra'
].map(list=>list.split(' '));
export const canonical=a=>/^0x[0-9a-f]{40}$/i.test(a)?a.toLowerCase():a;
function hash(address){
  let n=2166136261;
  for(const c of canonical(address))n=Math.imul(n^c.charCodeAt(0),16777619);
  return n>>>0;
}
export function alias(address){
  let n=hash(address);
  return words.map(list=>{const word=list[n%list.length];n=Math.floor(n/list.length);return word;}).join('');
}
export function identicon(address){
  let n=hash(address);
  const color=['#b7fa54','#73dbff','#ffb768','#a38afa','#fc86af','#52e6bc'][n%6];
  let dots='';
  for(let y=0;y<5;y++)for(let x=0;x<3;x++){
    n=(Math.imul(n,1664525)+1013904223)>>>0;
    if(n>0x7fffffff||y===2&&x===2)for(const col of x===2?[2]:[x,4-x])
      dots+='<rect x="'+(3+col*5)+'" y="'+(3+y*5)+'" width="4" height="4" rx="1.4"/>';
  }
  const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 30" fill="'+color+'">'+dots+'</svg>';
  return h('img.wallet-glyph',{alt:'',width:22,height:22,src:'data:image/svg+xml,'+encodeURIComponent(svg)});
}
export const walletHref=(network,wallet)=>'#/profile?'+new URLSearchParams({chain:network,wallet:canonical(wallet)});
const names=new Map(),queue=new Map();
export function remember(wallet,name){
  if(names.size>=1000)names.delete(names.keys().next().value);
  names.set(canonical(wallet),{name,until:Date.now()+60000});
}
function lookup(ctx,network,address,label){
  const key=canonical(address);
  const cached=names.get(key);
  if(cached?.until>Date.now()){
    if(cached.name)label.textContent='@'+cached.name;
    return;
  }
  if(!queue.has(network)){
    queue.set(network,new Map());
    queueMicrotask(async()=>{
      const batch=queue.get(network);queue.delete(network);
      const entries=[...batch.keys()];
      for(let i=0;i<entries.length;i+=100){
        const wallets=entries.slice(i,i+100);
        try{
          const result=await ctx.api('identity/names',{network,wallets});
          for(const wallet of wallets){
            const name=result.names[wallet];
            remember(wallet,name);
            if(name)for(const el of batch.get(wallet))el.textContent='@'+name;
          }
        }catch{ /* Keep generated labels if the profile service is unavailable. */ }
      }
    });
  }
  const batch=queue.get(network);
  if(!batch.has(key))batch.set(key,[]);
  batch.get(key).push(label);
}
export function traderLink(ctx,network,wallet,explorer){
  if(!wallet)return h('span.muted','—');
  if(ctx.mode==='local'||!/^0x[a-f0-9]{40}$|^[1-9A-HJ-NP-Za-km-z]{32,44}$/i.test(wallet))return h('span.mono',short(wallet));
  const label=h('span.wallet-word',alias(wallet));
  lookup(ctx,network,wallet,label);
  return h('span.wallet-trader',h('a.tk-trader',{href:walletHref(network,wallet),title:wallet},identicon(wallet),label),
    explorer?h('a.wallet-explorer',{href:explorer,target:'_blank',rel:'noopener noreferrer',title:wallet,'aria-label':'Explorer for '+wallet},icon('arrow-up-right','icon-xs')):null);
}
