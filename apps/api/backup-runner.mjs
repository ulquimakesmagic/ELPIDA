import {mkdirSync,existsSync,readFileSync,writeFileSync,renameSync,readdirSync,lstatSync,rmSync,statSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {randomUUID,randomBytes} from 'node:crypto';
import {tmpdir} from 'node:os';
import {createPublicBackup} from './storage-operations.mjs';
import {encryptBackupFile,backupKey,fileHash} from './backup-encryption.mjs';
import {BackupStore} from './backup-store.mjs';
import {sealWalletBackup,uploadWalletBackup,WALLET_DB} from './wallet-backup.mjs';
import {retentionPlan} from './backup-retention.mjs';

const ownName=n=>/^ops-\d{13}-[a-f0-9-]{36}$/.test(n);
// A short description for the server log (never the status API): the error's class name, code, syscall and HTTP
// status only, never its message, which can hold private paths. A bare BACKUP_FAILED told nobody why (Malik, 30 Nov).
export const backupDetail=e=>[e?.name,e?.code,e?.syscall,e?.$metadata?.httpStatusCode??e?.status].filter(x=>x!==undefined&&x!==null&&x!=='').map(x=>String(x).replace(/[^A-Za-z0-9_.-]/g,'').slice(0,60)).join(' · ');
const safeError=e=>['ENOSPC','EACCES','ENOENT','AccessDenied','NoSuchBucket','InvalidAccessKeyId','SignatureDoesNotMatch','TimeoutError','AbortError'].find(c=>c===e.code||c===e.name)??'BACKUP_FAILED';
export class BackupRunner{
 /** `retention`: { daily, weekly, monthly } snapshots kept in each bucket (null: never delete). `chainIndexes`: include the rebuildable chain indexes. */
 constructor({dataDir,walletPath,statePath,workDir,store,mirror=null,mirrorConfigurationError=null,key,intervalMs=86400000,now=Date.now,log=console.log,configurationError=null,retention={daily:7,weekly:4,monthly:3},chainIndexes=false}={}){
  this.walletPath=walletPath??(dataDir&&existsSync(join(dataDir,WALLET_DB))?join(dataDir,WALLET_DB):null);
  this.retention=retention;this.chainIndexes=chainIndexes;
  // mirror: an optional second bucket at a different provider, so a hosting outage does not also take the backups.
  this.dataDir=dataDir;this.statePath=statePath;this.workDir=workDir?resolve(workDir):null;this.store=store;this.mirror=store?mirror:null;this.mirrorConfigurationError=store?mirrorConfigurationError:null;this.key=key;this.intervalMs=intervalMs;this.now=now;this.log=log;this.state={walletLastSuccess:null,lastAttempt:null,lastSuccess:null,lastError:configurationError,lastRemoteId:null,workIds:[],mirrorLastAttempt:null,mirrorLastSuccess:null,mirrorLastError:null,mirrorRemoteId:null,pruneLastRun:null,pruneLastError:null,prunedSnapshots:0};
  if(statePath&&existsSync(statePath))try{const saved=JSON.parse(readFileSync(statePath,'utf8'));for(const k of Object.keys(this.state))if(k in saved)this.state[k]=saved[k];if(this.state.mirrorRemoteId!==null&&!ownName(this.state.mirrorRemoteId))throw new Error('Invalid mirror state');if(!Array.isArray(this.state.workIds)||this.state.workIds.some(n=>!ownName(n)))throw new Error('Invalid work registry');if(configurationError)this.state.lastError=configurationError;}catch{this.store=null;this.state.lastError='BACKUP_STATE_INVALID';}
 }
 status(){return {enabled:!!this.store,walletProfiles:{included:!!this.walletPath,lastSuccess:this.state.walletLastSuccess},running:!!this.running,intervalMs:this.intervalMs,lastAttempt:this.state.lastAttempt,lastSuccess:this.state.lastSuccess,lastError:this.state.lastError,retention:{policy:this.retention,chainIndexes:this.chainIndexes,lastRun:this.state.pruneLastRun,lastError:this.state.pruneLastError,prunedSnapshots:this.state.prunedSnapshots},mirror:{enabled:!!this.mirror||!!this.mirrorConfigurationError,lastAttempt:this.state.mirrorLastAttempt,lastSuccess:this.state.mirrorLastSuccess,lastError:this.mirrorConfigurationError??this.state.mirrorLastError,current:!!this.state.lastRemoteId&&this.state.mirrorRemoteId===this.state.lastRemoteId,reachable:this.mirrorReachable??null,checkedAt:this.mirrorCheckedAt??null,
   // The local copy of the latest snapshot is gone (the work folder does not survive a redeploy): the mirror gets the next one.
   waitingForNextBackup:!!this.mirror&&!!this.state.lastRemoteId&&this.state.mirrorRemoteId!==this.state.lastRemoteId&&!this.snapshotReady(this.state.lastRemoteId)}};}
 save(){if(this.statePath){mkdirSync(dirname(this.statePath),{recursive:true});writeFileSync(this.statePath+'.tmp',JSON.stringify(this.state));renameSync(this.statePath+'.tmp',this.statePath);}}
 async tick(){if(this.stopped||!this.store||this.running||(this.canRun&&!this.canRun()))return;if(this.mirror&&this.mirrorReachable===undefined){this.running=this.checkMirror();try{await this.running;}finally{this.running=null;}}const last=Date.parse(this.state.lastAttempt);const firstWalletBackup=this.walletPath&&!this.state.walletLastSuccess&&!this.state.lastError;
  if(!firstWalletBackup&&Number.isFinite(last)&&this.now()-last<(this.state.lastError?3600000:this.intervalMs)){if(this.mirrorDue()){this.running=this.copyToMirror(this.state.lastRemoteId);try{await this.running;}finally{this.running=null;}}return;}this.running=this.run();try{await this.running;}finally{this.running=null;}}
 /** The latest verified snapshot is not on the mirror yet and the last mirror attempt was over an hour ago. */
 mirrorDue(){const s=this.state,last=Date.parse(s.mirrorLastAttempt);return !!this.mirror&&!!s.lastRemoteId&&s.mirrorRemoteId!==s.lastRemoteId&&s.workIds.includes(s.lastRemoteId)&&this.snapshotReady(s.lastRemoteId)&&(!Number.isFinite(last)||this.now()-last>=3600000);}
 /** The sealed local copy of a verified snapshot is still on disk (it is not after a redeploy: the work folder is temporary). */
 snapshotReady(id){return !!this.workDir&&ownName(id??'')&&existsSync(join(this.workDir,id,'snapshot','MANIFEST.json'))&&existsSync(join(this.workDir,id,'sealed','MANIFEST.json.enc'));}
 /**
  * Once per start: proves the mirror's endpoint, bucket and key work by writing a small random object and reading it
  * back, so a wrong key shows up within a minute instead of at the next daily backup. The object holds no data.
  */
 async checkMirror(){
  const probe=join(tmpdir(),'elpida-mirror-probe-'+randomUUID());this.mirrorCheckedAt=new Date(this.now()).toISOString();
  try{writeFileSync(probe,randomBytes(64),{flag:'wx'});await this.mirror.uploadVerified('elpida-mirror-check.bin',probe,await fileHash(probe));this.mirrorReachable=true;
   // An earlier attempt's error is superseded: the bucket and key work. Copying waits for a snapshot with local files.
   if(this.state.mirrorLastError){this.state.mirrorLastError=null;this.save();}this.log(JSON.stringify({event:'backup_mirror_reachable'}));}
  catch(error){this.mirrorReachable=false;this.state.mirrorLastError=safeError(error);try{this.save();}catch{/* reported through status */}this.log(JSON.stringify({event:'backup_mirror_unreachable',code:this.state.mirrorLastError}));}
  finally{rmSync(probe,{force:true});}
 }
 /** Copies one already-verified snapshot's sealed objects to the mirror, manifest last, each read back and hash-checked. A mirror failure is reported but never fails the primary backup. */
 async copyToMirror(id){
  this.state.mirrorLastAttempt=new Date(this.now()).toISOString();
  try{
   const sealedRoot=join(this.workDir,id,'sealed'),manifest=JSON.parse(readFileSync(join(this.workDir,id,'snapshot','MANIFEST.json'),'utf8'));
   if(this.state.walletLastSuccess && id===this.state.lastRemoteId && !manifest.walletProfiles)throw Error('Missing wallet backup record');
   if(manifest.walletProfiles)await uploadWalletBackup(this.mirror,sealedRoot,id,manifest.walletProfiles);
   for(const path of [...manifest.files.map(f=>f.path),'MANIFEST.json']){const objectKey='elpida-backups/'+id+'/'+path+'.enc',sealed=join(sealedRoot,path+'.enc');await this.mirror.uploadVerified(objectKey,sealed,await fileHash(sealed));}
   this.state.mirrorLastSuccess=new Date(this.now()).toISOString();this.state.mirrorLastError=null;this.state.mirrorRemoteId=id;this.save();this.log(JSON.stringify({event:'backup_mirror_verified',files:manifest.files.length+1+Number(!!manifest.walletProfiles)}));
  }catch(error){this.state.mirrorLastError=safeError(error);try{this.save();}catch{/* reported through status */}this.log(JSON.stringify({event:'backup_mirror_failed',code:this.state.mirrorLastError}));}
 }
 async run(){
  this.state.lastAttempt=new Date(this.now()).toISOString();
  try{
   this.save();
   mkdirSync(this.workDir,{recursive:true});if(lstatSync(this.workDir).isSymbolicLink())throw new Error('Unsafe backup work directory');if(readdirSync(this.workDir).filter(ownName).length>=3)throw new Error('Backup work directory needs review');const previous=[...this.state.workIds];
   const id='ops-'+String(this.now())+'-'+randomUUID(),job=join(this.workDir,id),snapshot=join(job,'snapshot');mkdirSync(job);this.state.workIds.push(id);this.save();const manifest=await createPublicBackup(this.dataDir,snapshot,{chainIndexes:this.chainIndexes});
   if(this.state.walletLastSuccess && !this.walletPath)throw Error('Previously backed up wallet database missing');
   if(this.walletPath){
    // Only the off-site manifest records the sealed object's digest. The public restore allowlist never changes.
    manifest.walletProfiles=await sealWalletBackup({source:this.walletPath,job,key:this.key,id});
    writeFileSync(join(snapshot,'MANIFEST.json'),JSON.stringify(manifest));
    await uploadWalletBackup(this.store,join(job,'sealed'),id,manifest.walletProfiles);
   }
   const entries=[...manifest.files.map(f=>f.path),'MANIFEST.json'];if(manifest.files.length>50000||statSync(join(snapshot,'MANIFEST.json')).size+32>16*1024*1024||entries.some(p=>statSync(join(snapshot,p)).size+32>2*1024*1024*1024))throw new Error('Snapshot exceeds verified restore capacity');
   for(const path of entries){const objectKey='elpida-backups/'+id+'/'+path+'.enc',sealed=join(job,'sealed',path+'.enc');mkdirSync(dirname(sealed),{recursive:true});await encryptBackupFile(join(snapshot,path),sealed,this.key,objectKey);await this.store.uploadVerified(objectKey,sealed,await fileHash(sealed));}
   // Manifest is uploaded last and read back; incomplete sets have no committed remote manifest.
   this.state.lastSuccess=new Date(this.now()).toISOString();this.state.walletLastSuccess=manifest.walletProfiles?this.state.lastSuccess:null;this.state.lastError=null;this.state.lastRemoteId=id;this.save();this.log(JSON.stringify({event:'backup_verified',files:entries.length+Number(!!manifest.walletProfiles),walletProfiles:!!manifest.walletProfiles}));
   if(this.mirror)await this.copyToMirror(id);
   // Old snapshots go only after this one is verified; on the mirror, only once it holds this one too.
   await this.prune(this.store,id);if(this.mirror&&this.state.mirrorRemoteId===id)await this.prune(this.mirror,id);
   // Only remove our own local work folders after a newer off-site copy is verified.
   for(const name of previous){const target=resolve(this.workDir,name);if(!ownName(name)||dirname(target)!==this.workDir)throw new Error('Unsafe backup cleanup target');if(existsSync(target)){if(lstatSync(target).isSymbolicLink())throw new Error('Unsafe backup cleanup target');rmSync(target,{recursive:true,force:false});}}this.state.workIds=[id];this.save();
  }catch(error){this.state.lastError=safeError(error);try{this.save();}catch{/* Full or inaccessible volumes still produce a visible incident. */}this.log(JSON.stringify({event:'backup_failed',code:this.state.lastError,detail:backupDetail(error)}));}
 }
 /** Deletes the snapshot sets the retention policy no longer keeps. Never the one just verified; a failure is reported, never fatal. */
 async prune(store,verifiedId){
  if(!this.retention||!store?.inventory||!store?.deleteKeys)return;
  this.state.pruneLastRun=new Date(this.now()).toISOString();
  try{
   const plan=retentionPlan(await store.inventory(),{now:this.now(),...this.retention}),drop=plan.delete.filter(g=>g.id!==verifiedId);
   for(const g of drop)await store.deleteKeys(g.keys);
   this.state.prunedSnapshots+=drop.length;this.state.pruneLastError=null;this.save();
   if(drop.length)this.log(JSON.stringify({event:'backup_pruned',snapshots:drop.length,bytes:drop.reduce((n,g)=>n+g.bytes,0)}));
  }catch(error){this.state.pruneLastError=safeError(error);try{this.save();}catch{/* reported through status */}this.log(JSON.stringify({event:'backup_prune_failed',code:this.state.pruneLastError}));}
 }
 start(){this.startTimer=setTimeout(()=>this.tick().catch(()=>{}),30000);this.startTimer.unref();this.timer=setInterval(()=>this.tick().catch(()=>{}),60000);this.timer.unref();return this;}
 async close(){this.stopped=true;clearTimeout(this.startTimer);clearInterval(this.timer);if(this.running)await this.running;this.store?.close?.();this.mirror?.close?.();}
}
const MIRROR='ELPIDA_BACKUP_MIRROR_S3_',REQUIRED=['ENDPOINT','BUCKET','ACCESS_KEY_ID','SECRET_ACCESS_KEY'];
export function storeFrom(env,prefix){return new BackupStore({endpoint:env[prefix+'ENDPOINT'],bucket:env[prefix+'BUCKET'],region:env[prefix+'REGION']??'auto',accessKeyId:env[prefix+'ACCESS_KEY_ID'],secretAccessKey:env[prefix+'SECRET_ACCESS_KEY'],pathStyle:env[prefix+'PATH_STYLE']==='true'});}
/** The optional mirror: all of its settings or none, and never the primary bucket again. Uses the same encryption key. */
export function mirrorFrom(env){
 const set=REQUIRED.filter(n=>env[MIRROR+n]);if(!set.length)return null;
 if(set.length<REQUIRED.length)throw new Error('Incomplete backup mirror configuration');
 if(new URL(env[MIRROR+'ENDPOINT']).host===new URL(env.ELPIDA_BACKUP_S3_ENDPOINT).host)throw new Error('The backup mirror must be at a different provider');
 return storeFrom(env,MIRROR);
}
export function configuredBackup({env=process.env,dataDir,walletPath,statePath,workDir,log}={}){
 if(env.ELPIDA_BACKUP_ENABLED!=='true')return new BackupRunner({dataDir,walletPath,statePath,workDir,log});
 try{
  for(const name of ['ELPIDA_BACKUP_S3_ENDPOINT','ELPIDA_BACKUP_S3_BUCKET','ELPIDA_BACKUP_S3_ACCESS_KEY_ID','ELPIDA_BACKUP_S3_SECRET_ACCESS_KEY'])if(!env[name])throw new Error('Missing backup configuration');
  const intervalMs=Number(env.ELPIDA_BACKUP_INTERVAL_HOURS??24)*3600000;if(!Number.isSafeInteger(intervalMs)||intervalMs<3600000||intervalMs>7*86400000)throw new Error('Invalid backup interval');
  const key=backupKey(env.ELPIDA_BACKUP_ENCRYPTION_KEY),store=storeFrom(env,'ELPIDA_BACKUP_S3_');
  let mirror=null,mirrorConfigurationError=null;try{mirror=mirrorFrom(env);}catch{mirrorConfigurationError='BACKUP_MIRROR_CONFIGURATION';}
  const count=(name,fallback)=>{const v=env[name]===undefined?fallback:Number(env[name]);if(!Number.isInteger(v)||v<0||v>3650)throw new Error('Invalid backup retention');return v;};
  const retention=env.ELPIDA_BACKUP_RETENTION==='off'?null:{daily:count('ELPIDA_BACKUP_KEEP_DAILY',7),weekly:count('ELPIDA_BACKUP_KEEP_WEEKLY',4),monthly:count('ELPIDA_BACKUP_KEEP_MONTHLY',3)};
  return new BackupRunner({dataDir,walletPath,statePath,workDir,log,key,store,mirror,mirrorConfigurationError,intervalMs,retention,chainIndexes:env.ELPIDA_BACKUP_CHAIN_INDEXES==='true'});
 }catch{return new BackupRunner({dataDir,walletPath,statePath,workDir,log,configurationError:'BACKUP_CONFIGURATION'});}
}
