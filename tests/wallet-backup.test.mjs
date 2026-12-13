import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,readdirSync,existsSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {Wallet} from 'ethers';
import {WalletProfiles} from '../apps/api/wallet-profiles.mjs';
import {BackupRunner} from '../apps/api/backup-runner.mjs';
import {restoreOffsite} from '../apps/api/offsite-restore.mjs';
import {createPublicBackup,allowedBackupPath} from '../apps/api/storage-operations.mjs';
import {WALLET_DB} from '../apps/api/wallet-backup.mjs';
import {decryptBackupFile} from '../apps/api/backup-encryption.mjs';

function bucket(){
  const files=new Map();
  return {files,async uploadVerified(name,path,hash){
    const b=readFileSync(path);
    assert.equal(createHash('sha256').update(b).digest('hex'),hash);
    if(this.fail&&name.endsWith(WALLET_DB+'.enc'))throw Error('private upload failed');
    files.set(name,b);
  },async download(name,path,limit){
    const b=files.get(name);
    if(!b)throw Error('Missing object');
    assert.ok(b.length<=limit);
    writeFileSync(path,b,{flag:'wx'});
  }};
}
async function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'elpida-private-test-'));

  const dataDir=join(dir,'data'),workDir=join(dir,'work'),statePath=join(dataDir,'ops-backup-state.json');
  mkdirSync(dataDir);
  const walletPath=join(dataDir,WALLET_DB),store=bucket(),mirror=bucket(),key=randomBytes(32),logs=[];
  const params={dataDir,workDir,statePath,store,mirror,key,walletPath,log:x=>logs.push(x)};
  const network='base-sepolia',origin='https://test.example';
  const db=new WalletProfiles({path:walletPath,networks:[{key:network,chainId:84532}]});
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true,maxRetries:3});});
  const a=Wallet.createRandom(),wallet=a.address;
  for(const [action,value] of [['agree',''],['username','backup_test'],['follow',Wallet.createRandom().address]]){
    const c=db.handle('prepare',{network,wallet,action,value},origin);
    db.handle('save',{network,wallet,nonce:c.nonce,signature:await a.signMessage(c.message)},origin);
  }
  const runner=new BackupRunner(params);
  const restore=(name,options={})=>restoreOffsite({store,key,snapshotId:runner.state.lastRemoteId,
    destination:join(dir,name),workRoot:join(dir,'restore'),withWalletProfiles:true,...options});
  return {dir,runner,restore,params,logs,db};
}
function noStagedProfiles(root){
  assert.equal(readdirSync(root,{recursive:true}).filter(p=>p.endsWith(WALLET_DB)||p.endsWith('-wal')||p.endsWith('-shm')).length,0);
}

test('scheduled snapshot keeps WAL records private, verifies both stores and restores by explicit opt-in',async t=>{
  const {dir,runner,restore,params,logs,db}=await fixture(t);
  const {store,mirror,key,dataDir,workDir,walletPath}=params;
  assert.ok(statSync(walletPath+'-wal').size>0);
  assert.equal(allowedBackupPath(WALLET_DB),false);
  const local=await createPublicBackup(dataDir,join(dir,'public'));
  assert.equal(local.files.length,0);
  await runner.tick();
  assert.equal(runner.status().lastError,null);
  assert.ok(runner.status().walletProfiles.lastSuccess);
  const id=runner.state.lastRemoteId;
  const name='elpida-backups/'+id+'/'+WALLET_DB+'.enc';
  for(const b of [store,mirror]){
    assert.ok([...b.files.keys()].at(-1).endsWith('MANIFEST.json.enc'));
    assert.equal(b.files.get(name).includes('backup_test'),false);
  }
  noStagedProfiles(workDir);
  assert.doesNotMatch(JSON.stringify([logs,runner.status()]),/backup_test|signature|nonce/);
  await assert.rejects(decryptBackupFile(join(workDir,id,'sealed',WALLET_DB+'.enc'),join(dir,'bad'),key,name));
  await restore('default',{withWalletProfiles:false});
  assert.equal(existsSync(join(dir,'default',WALLET_DB)),false);
  const result=await restore('recovered',{store:mirror});
  assert.equal(result.walletProfiles,'restored');
  const path=join(dir,'recovered',WALLET_DB);
  if(process.platform!=='win32')assert.equal(statSync(path).mode&0o777,0o600);
  const recovered=new DatabaseSync(path,{readOnly:true});
  try{
    for(const table of ['policies','proofs','names','follows']){
      const sql='SELECT COUNT(*) AS n FROM '+table;
      assert.equal(recovered.prepare(sql).get().n,db.db.prepare(sql).get().n);
    }
    assert.equal(recovered.prepare('SELECT count(*) AS n FROM proofs').get().n,3);
    assert.equal(recovered.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  }finally{recovered.close();}
  await assert.rejects(restore('recovered'),/exists/);
  noStagedProfiles(join(dir,'restore'));
});

test('failed private upload prevents commit, retries and never advances the previous success',async t=>{
  const {runner,params}=await fixture(t);
  let now=Date.now();
  runner.now=()=>now;
  await runner.tick();
  const id=runner.state.lastRemoteId,success=runner.status().walletProfiles.lastSuccess;
  params.store.fail=true;now+=86400000;
  await runner.tick();
  assert.ok(runner.status().lastError);
  assert.equal(runner.state.lastRemoteId,id);
  assert.equal(runner.status().walletProfiles.lastSuccess,success);
  assert.equal([...params.store.files.keys()].filter(k=>k.endsWith('MANIFEST.json.enc')).length,1);
  noStagedProfiles(params.workDir);
  params.store.fail=false;now+=3600001;
  await runner.tick();
  assert.equal(runner.status().lastError,null);
  assert.notEqual(runner.state.lastRemoteId,id);
});

test('mirror retries the same sealed wallet before committing the manifest',async t=>{
  const {dir,params,runner,restore}=await fixture(t);
  let now=Date.now();
  runner.now=()=>now;
  params.mirror.fail=true;
  await runner.tick();
  const id=runner.state.lastRemoteId;
  assert.ok(runner.status().mirror.lastError);
  assert.equal(runner.status().lastError,null);
  assert.deepEqual([...params.mirror.files.keys()],['elpida-mirror-check.bin']);
  params.mirror.fail=false;
  now+=3600001;
  await runner.tick();
  assert.equal(runner.state.lastRemoteId,id);
  assert.ok(runner.status().mirror.current);
  const key='elpida-backups/'+id+'/'+WALLET_DB+'.enc';
  assert.deepEqual(params.mirror.files.get(key),params.store.files.get(key));
  await restore('retry',{store:params.mirror});
  assert.ok(existsSync(join(dir,'retry',WALLET_DB)));
});

test('missing or corrupted private objects never create the private restore destination',async t=>{
  const {dir,runner,restore,params}=await fixture(t);
  await runner.tick();
  const files=params.store.files,name=[...files.keys()].find(k=>k.endsWith(WALLET_DB+'.enc'));
  const saved=files.get(name);
  files.delete(name);
  await assert.rejects(restore('missing'),/Missing object/);
  files.set(name,Buffer.from(saved));files.get(name)[35]^=1;
  await assert.rejects(restore('bad'),/integrity/);
  await assert.rejects(restore('wrong',{key:randomBytes(32)}));
  for(const n of ['missing','bad','wrong'])assert.equal(existsSync(join(dir,n)),false);
  noStagedProfiles(join(dir,'restore'));
});

test('upgrade makes a new private snapshot even with a recent legacy success and keeps old restores readable',async t=>{
  const {dir,params,restore}=await fixture(t);
  const legacyDir=join(dir,'legacy');mkdirSync(legacyDir);
  const old=new BackupRunner({...params,walletPath:undefined,dataDir:legacyDir});
  await old.tick();
  const snapshotId=old.state.lastRemoteId;
  await restore('old-public',{snapshotId,withWalletProfiles:false});
  await assert.rejects(restore('old-private',{snapshotId}),/no supported wallet backup/);
  const upgraded=new BackupRunner(params);
  await upgraded.tick();
  assert.notEqual(upgraded.state.lastRemoteId,snapshotId);
  const restarted=new BackupRunner(params);await restarted.tick();
  assert.equal(restarted.state.lastRemoteId,upgraded.state.lastRemoteId);
  assert.ok(restarted.status().walletProfiles.lastSuccess);
});

test('a later CLI run cannot silently downgrade wallet coverage when the file disappears',async t=>{
  const {dir,params,runner}=await fixture(t);
  await runner.tick();
  const dataDir=join(dir,'empty');mkdirSync(dataDir);
  const later=new BackupRunner({...params,dataDir,walletPath:undefined,now:()=>Date.now()+86400001});
  await later.tick();
  assert.ok(later.status().lastError);
  assert.equal(later.state.lastRemoteId,runner.state.lastRemoteId);
  assert.equal([...params.store.files.keys()].filter(k=>k.endsWith('MANIFEST.json.enc')).length,1);
});

test('wallet database missing or invalid fails closed and never appears in public backups',async t=>{
  const {dir,params}=await fixture(t);
  const walletPath=join(dir,'missing.sqlite');
  for(const invalid of [false,true]){
    if(invalid)writeFileSync(walletPath,'not a database');
    const runner=new BackupRunner({...params,walletPath,statePath:null});
    await runner.tick();
    assert.ok(runner.status().lastError);
    assert.equal(runner.state.lastRemoteId,null);
    assert.equal(params.store.files.size,0);
    noStagedProfiles(params.workDir);
  }
});
