export const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
export function bounds(l){
  l.w=clamp(l.w,.035,1);l.h=clamp(l.h,.03,1);
  l.x=clamp(l.x,0,1-l.w);l.y=clamp(l.y,0,1-l.h);
  return l;
}
export const hit=(layers,x,y)=>[...layers].reverse().find(l=>l.show&&x>=l.x&&y>=l.y&&x<=l.x+l.w&&y<=l.y+l.h);
export function reorder(layers,id,direction){
  const i=layers.findIndex(l=>l.id===id);
  if(i<0)return;
  layers.splice(clamp(i+direction,0,layers.length-1),0,...layers.splice(i,1));
}
export function history(initial){
  const states=[structuredClone(initial)];
  let i=0;
  return {
    push(model){
      if(JSON.stringify(model)===JSON.stringify(states[i]))return;
      states.splice(++i,Infinity,structuredClone(model));
      if(states.length>45){states.shift();i--;}
    },
    move(delta){i=clamp(i+delta,0,states.length-1);return structuredClone(states[i]);},
    get canUndo(){return i>0;},get canRedo(){return i<states.length-1;}
  };
}
export const imageSettings=()=>({zoom:1,panX:0,panY:0,rotation:0,blur:0,brightness:100,contrast:100,opacity:100});
