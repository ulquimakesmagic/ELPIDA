import { inEnglish } from './i18n.mjs';
import {h,short} from './ui.mjs';
import {termsDocument,renderTermsBody} from './terms.mjs';
import {privacySections,policyText,signingText} from './wallet-policy.mjs';
import {signChatText} from './chat-signature.mjs';
import {withWalletTimeout} from './wallet.mjs';
import {canonical,alias,identicon,remember} from './wallet-label.mjs';

const mainnet=config=>config.siteMode==='mainnet'||!!config.solana?.mainnet;
async function digest(config){
  const text=policyText(mainnet(config),config.consent?.restricted??[]);
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return [...new Uint8Array(hash)].map(x=>x.toString(16).padStart(2,'0')).join('');
}
export async function signProfile(ctx,action,value=''){
  const w=ctx.wallet,network=w.net.key,wallet=canonical(w.address);
  const body={network,wallet,action,value};
  const c=await ctx.api('identity/prepare',body);
  const expected=await digest(ctx.config);
  const check=()=>{
    if(ctx.wallet!==w||w.net.key!==network||canonical(w.address)!==wallet)throw Error('The connected wallet changed. Try again.');
  };
  check();
  if(!Number.isSafeInteger(c.issued)||c.expires-c.issued!==300000||c.origin!==location.origin||c.network!==network||c.wallet!==wallet||c.digest!==expected||
    c.action!==action||c.value!==value||String(c.chainId??'')!==String(w.net.chainId??'')||
    !/^[a-f0-9]{48}$/.test(c.nonce)||c.message!==signingText(c))throw Error('The signing request changed. Reload Elpida.');
  let signature;
  try{
    signature=w!==ctx.solWallet&&w.signText?await withWalletTimeout(w.signText(c.message),w.walletName):await signChatText(ctx,c.message,withWalletTimeout);
    if(w!==ctx.solWallet)await w.checkNetwork();
    else if(w.provider?.publicKey&&String(w.provider.publicKey)!==wallet)throw Error();
  }catch{throw Error('Signature cancelled or unavailable. Check your wallet and try again.');}
  check();
  const result=await ctx.api('identity/save',{network,wallet,nonce:c.nonce,signature});
  if(!result.saved)throw Error('The signed request could not be saved.');
  remember(wallet,result.username);
  return result;
}

function dialogStep(ctx,username,code){
  const agreeing=code==='agree';
  const address=ctx.wallet.address;
  const error=h('p.error-text',{role:'alert'});
  const accept=h('button.btn-accent',{type:'button'},agreeing?'Sign agreement':'Sign username');
  const back=h('button.btn.btn-secondary',{type:'button'},agreeing?'Back to wallet selection':'Skip for now');
  const input=h('input.input',{type:'text',maxLength:18,autoComplete:'off',spellcheck:false,placeholder:'Choose a public name',value:username});
  const content=h('div',h('div.identity-header',identicon(address),h('span',alias(address),h('small',short(address)+' · '+ctx.wallet.net.name))),
    h('h2',agreeing?'Review and sign':'Choose a username'),
    h('p.hint',agreeing?'Review both documents. Elpida records your signed agreement for this wallet.':'Optional. Your public @username replaces the generated name across Elpida. You can change it on your profile.'));
  if(agreeing){
    const doc=termsDocument({mainnet:mainnet(ctx.config),restricted:ctx.config.consent?.restricted});
    content.append(h('details',h('summary','Terms of Use'),h('div.identity-doc',inEnglish(()=>renderTermsBody(doc)))),
      h('details',h('summary','Privacy Policy'),h('div.identity-doc',privacySections.map(([title,body])=>h('p',h('strong',title+' · '),body)))),
      h('p.small','By signing I agree to both documents and confirm I am not a Restricted Person under section 4.'));
  }else content.append(h('label.hub-field','Username',input),h('p.hint','3–18 letters, numbers or underscores. Start with a letter.'));
  const modal=h('dialog.wallet-identity',{'aria-label':agreeing?'Wallet agreement':'Set username'},content,
    h('p.hint','Message signature only. No gas or token approvals.'),error,h('div.identity-actions',accept,back));
  return new Promise((resolve,reject)=>{
    function stop(){
      modal.close();modal.remove();
      if(agreeing)reject(Error('Connect again to sign the wallet agreement.'));
      else resolve();
    }
    modal.addEventListener('cancel',e=>{e.preventDefault();if(!accept.disabled)stop();});
    back.onclick=stop;
    accept.onclick=async()=>{
      const value=agreeing?'':input.value.trim().toLowerCase();
      if(!agreeing&&!value){error.textContent='Choose a username or skip for now.';return;}
      accept.disabled=back.disabled=input.disabled=true;
      error.textContent='';accept.textContent='Waiting for wallet…';
      try{
        await signProfile(ctx,code,value);
        modal.close();modal.remove();resolve();
      }catch(e){
        error.textContent=e.message;accept.textContent='Retry signature';
        accept.disabled=back.disabled=input.disabled=false;
      }
    };
    document.body.append(modal);modal.showModal();
  });
}

export async function authorizeWallet(ctx,silent){
  const wallet=ctx.wallet.address,network=ctx.wallet.net.key;
  const profile=await ctx.api('identity/status',{network,wallet});
  if(profile.digest!==await digest(ctx.config))throw Error('The documents changed. Refresh Elpida to continue.');
  remember(wallet,profile.username);
  if(profile.accepted)return;
  if(silent)throw Error('Connect your wallet to sign the current documents.');
  await dialogStep(ctx,profile.username,'agree');
  if(!profile.username)await dialogStep(ctx,'','username');
}
