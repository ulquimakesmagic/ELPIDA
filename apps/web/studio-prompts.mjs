import {h} from './ui.mjs';
import {idea,paintDesign,instructions,parseDesign,localModel,requestModel} from './studio-models.mjs';

export function promptPanel(apply) {
  const choice=(value,title)=>h('option',{value},title);
  const provider=h('select.input',choice('quick','Quick design · free templates'),
    choice('device','On-device AI · free'),choice('free','OpenRouter · free text models'),
    choice('custom','OpenRouter · custom models'));
  const target=h('select.input',choice('icon','Icon'),choice('banner','Banner'),choice('description','Description'));
  const field=(title,input)=>h('label.hub-field',title,input);
  const prompt=h('textarea.input',{rows:3,maxLength:800,placeholder:'A mint green frog over a neon city at night'});
  const key=h('input.input',{type:'password',autoComplete:'off',spellcheck:false,maxLength:262,placeholder:'sk-or-…'});
  const model=h('input.input',{autoComplete:'off',spellcheck:false,maxLength:150});
  const clear=h('button.btn.btn-secondary',{type:'button',on:{click:()=>{key.value='';key.focus();}}},'Clear key');
  const config=h('div',field('OpenRouter API key',key),clear,
    h('p.hint','Use a limited key. It goes directly to OpenRouter with the prompt. Elpida does not store it. Never enter a wallet key.'),
    h('a.hub-link',{href:'https://openrouter.ai/settings/keys',target:'_blank',rel:'noopener noreferrer'},'Manage keys ↗'));
  const custom=field('Model ID',model);
  const info=h('p.hint'),status=h('p.hint',{role:'status'});
  const result=h('div.studio-result',{hidden:true});
  const generate=h('button.btn.btn-accent',{type:'button',on:{click:run}},'Generate preview');
  const cancel=h('button.btn.btn-secondary',{type:'button',hidden:true,on:{click:stop}},'Cancel');
  const settings=h('div.studio-settings',field('Create',target),field('Generator',provider));
  const modelNames={text:'openrouter/free',image:'bytedance-seed/seedream-4.5'};
  let active,preview,previous='icon',attempt=0;
  const briefs={icon:'',banner:'',description:''};
  function discard(){result.replaceChildren();result.hidden=true;preview=null;}
  function stop(){
    active?.abort();active=null;
    generate.disabled=false;cancel.hidden=true;
    status.textContent='';
  }
  function refresh(){
    stop();discard();
    briefs[previous]=prompt.value;
    prompt.value=briefs[target.value];
    previous=target.value;
    const writing=target.value==='description';
    model.value=modelNames[writing?'text':'image'];
    config.hidden=!['custom','free'].includes(provider.value);
    if(config.hidden)key.value='';
    custom.hidden=provider.value!=='custom';
    prompt.placeholder=writing?'A playful club for fans of space exploration':'A mint green frog over a neon city at night';
    info.textContent={
      quick:writing?'A local starter template based on your brief.':'Try frog, cat, dog, moon, bolt, flower, star or rocket with a color and city, peaks or orbit. Works offline in this tab.',
      device:'Uses the browser’s built-in language model for descriptions and art direction. The first use may download a model. Artwork uses the local shapes.',
      free:'openrouter/free writes descriptions or selects colors, scenes and motifs for the local renderer. A provider account and quota are required.',
      custom:writing?'Enter an OpenRouter text model ID. Your provider may charge per request.':'Enter an OpenRouter image model ID. Your provider may charge per image. Review the final framing below.'
    }[provider.value];
  }
  target.onchange=provider.onchange=refresh;
  model.oninput=()=>{modelNames[target.value==='description'?'text':'image']=model.value;stop();discard();};
  prompt.oninput=()=>{stop();discard();};
  function review(kind,value){
    preview=value;
    const accept=h('button.btn.btn-accent',{type:'button',on:{click:()=>{
      apply(kind,preview);discard();status.textContent='Applied to your draft.';
    }}},'Use '+kind);
    result.replaceChildren(typeof value==='string'?h('p',value):value,
      h('div.hub-filters',accept,h('button.btn.btn-secondary',{type:'button',on:{click:discard}},'Discard')));
    result.hidden=false;
  }
  async function run(){
    const kind=target.value,source=provider.value,brief=prompt.value.trim();
    const writing=kind==='description',raster=source==='custom'&&!writing;
    const id=source==='free'?'openrouter/free':model.value.trim();
    if(!brief){status.textContent='Write a creative brief first.';return;}
    if(source==='custom'&&!confirm('Send this prompt to '+id+' via OpenRouter? Provider charges may apply.'))return;
    discard();
    const job=active=new AbortController();
    const signal=job.signal;
    generate.disabled=true;cancel.hidden=false;status.textContent='Creating a preview…';
    const timeout=setTimeout(()=>job.abort(),source==='device'?600000:120000);
    try{
      const task=instructions(kind,brief,raster);
      const value=source==='quick'?brief:source==='device'?await localModel(task,signal):
        await requestModel({key:key.value.trim(),model:id,prompt:task,raster,signal});
      signal.throwIfAborted();
      if(writing){
        const text=source==='quick'?brief.replace(/[.\s]+$/,'')+'. Join the community and help shape what comes next.':value.trim();
        if(!text||text.length>1000)throw Error('length');
        review(kind,text);
      }else{
        const canvas=h('canvas',{width:kind==='icon'?1024:1500,height:kind==='icon'?1024:500,'aria-label':'Generated '+kind+' preview'});
        if(raster){
          const img=await createImageBitmap(value);
          try{
            signal.throwIfAborted();
            const scale=(kind==='icon'?Math.min:Math.max)(canvas.width/img.width,canvas.height/img.height);
            const w=img.width*scale,h=img.height*scale;
            canvas.getContext('2d').drawImage(img,(canvas.width-w)/2,(canvas.height-h)/2,w,h);
          }finally{img.close();}
        }else paintDesign(canvas,source==='quick'?idea(brief):parseDesign(value),++attempt);
        review(kind,canvas);
      }
      status.textContent='Review before replacing your '+kind+'.';
    }catch(error){
      if(active!==job)return;
      const messages={unsupported:'This browser cannot run the local model. Try Quick design or OpenRouter.',
        config:'Enter an OpenRouter key and a provider/model ID.',401:'Check your OpenRouter key.',402:'The provider requires more credit.',
        429:'The model is busy or rate-limited. Try again later.',length:'The response must be 1–1,000 characters. Try a shorter brief.'};
      status.textContent=signal.aborted?'Request timed out.':Object.hasOwn(messages,error.message)?messages[error.message]:
        'No usable result. Check model support and connection, or try Quick design.';
    }finally{
      clearTimeout(timeout);
      if(active===job){active=null;generate.disabled=false;cancel.hidden=true;}
    }
  }
  refresh();
  return {root:h('section.hub-box.studio-generator',h('h2','Create from a prompt'),settings,info,config,custom,
    field('Creative brief',prompt),h('div.hub-filters',generate,cancel),status,result),
    dispose(){stop();discard();key.value='';}};
}
