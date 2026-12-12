export function setupInstall() {
  if (!isSecureContext || !('serviceWorker' in navigator)) return;
  const install = document.querySelector('#install-app');
  if (!install) return;
  let prompt;
  window.addEventListener('beforeinstallprompt',event=>{
    event.preventDefault(); prompt=event; install.hidden=false;
  });
  install.onclick=async()=>{
    if (!prompt) return;
    const current=prompt;prompt=null;install.hidden=true;
    await current.prompt();
  };
  window.addEventListener('appinstalled',()=>{install.hidden=true;prompt=null;});
  navigator.serviceWorker.register('/sw.js',{updateViaCache:'none'}).catch(()=>{});
}
