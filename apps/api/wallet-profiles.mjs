import {DatabaseSync} from 'node:sqlite';
import {randomBytes,createHash,createPublicKey,verify} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {verifyMessage} from 'ethers';
import {PublicKey} from '@solana/web3.js';
import {thesisIdentity} from './holder-theses.mjs';
import {signingText,policyText} from '../web/wallet-policy.mjs';

function address(network,value){
  if(typeof value!=='string'||value.length>48)throw Error('Invalid wallet.');
  try{return thesisIdentity(network,value,value).author;}
  catch{throw Error('Invalid wallet.');}
}
function verifyProof(c,signature){
  if(typeof signature!=='string'||signature.length>180)return false;
  try{
    if(!c.network.startsWith('solana-'))return verifyMessage(c.message,signature).toLowerCase()===c.wallet;
    const raw=new PublicKey(c.wallet).toBuffer();
    const key=createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),raw]),format:'der',type:'spki'});
    const bytes=Buffer.from(signature,'base64');
    return bytes.length===64&&verify(null,Buffer.from(c.message),key,bytes);
  }catch{return false;}
}
export function normalizeName(raw){
  if(raw==='')return '';
  if(typeof raw!=='string'||!/^[a-z][a-z0-9_]{2,17}$/i.test(raw)||/elpida|support|moderator|official|admin|^you$|^dev$|^verified$/i.test(raw))
    throw Error('Use 3–18 letters, numbers or underscores. Begin with a letter and avoid reserved names.');
  return raw.toLowerCase();
}
export class WalletProfiles{
  constructor({path=':memory:',networks,mainnet=false,restricted=[],now=Date.now}){
    if(path!==':memory:')mkdirSync(dirname(path),{recursive:true});
    this.now=now;
    this.networks=new Map(networks.map(n=>[n.key,n]));
    this.pending=new Map();
    const docs=policyText(mainnet,restricted);
    this.digest=createHash('sha256').update(docs).digest('hex');
    this.db=new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS policies(digest TEXT PRIMARY KEY,content TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS proofs(nonce TEXT PRIMARY KEY,wallet TEXT,network TEXT,origin TEXT,action TEXT,digest TEXT,message TEXT,signature TEXT,created INTEGER);
      CREATE INDEX IF NOT EXISTS proof_lookup ON proofs(wallet,origin,digest,action);
      CREATE TABLE IF NOT EXISTS names(wallet TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE);
      CREATE TABLE IF NOT EXISTS follows(wallet TEXT,target TEXT,PRIMARY KEY(wallet,target));
      CREATE INDEX IF NOT EXISTS followers ON follows(target);
    `);
    this.db.prepare('INSERT OR IGNORE INTO policies VALUES(?,?)').run(this.digest,docs);
  }
  accepted(wallet,origin){
    return !!this.db.prepare("SELECT 1 FROM proofs WHERE wallet=? AND origin=? AND digest=? AND action='agree'").get(wallet,origin,this.digest);
  }
  name(wallet){return this.db.prepare('SELECT name FROM names WHERE wallet=?').get(wallet)?.name??'';}
  checkName(wallet,value){
    const name=normalizeName(value);
    if(name&&this.db.prepare('SELECT 1 FROM names WHERE name=? AND wallet<>?').get(name,wallet))throw Error('That username is taken.');
    return name;
  }
  handle(op,body,origin){
    const {network}=body,net=this.networks.get(network);
    if(!net)throw Error('Unsupported network.');
    const normalize=v=>address(network,v);
    if(op==='names'){
      if(!Array.isArray(body.wallets)||body.wallets.length>100)throw Error('Invalid lookup.');
      return {names:Object.fromEntries([...new Set(body.wallets.map(normalize))].map(w=>[w,this.name(w)]))};
    }
    const wallet=normalize(body.wallet);
    if(op==='connections'){
      const following=body.direction==='following';
      if(!following&&body.direction!=='followers')throw Error('Choose followers or following.');
      const after=body.after?normalize(body.after):'';
      const rows=this.db.prepare(following
        ? 'SELECT target AS address FROM follows WHERE wallet=? AND target>? ORDER BY target LIMIT 21'
        : 'SELECT wallet AS address FROM follows WHERE target=? AND wallet>? ORDER BY wallet LIMIT 21').all(wallet,after);
      return {more:rows.length>20,rows:rows.slice(0,20).map(({address})=>({address,username:this.name(address)}))};
    }
    if(op==='status'){
      const viewer=body.viewer?normalize(body.viewer):null;
      return {username:this.name(wallet),accepted:this.accepted(wallet,origin),digest:this.digest,
        following:this.db.prepare('SELECT count(*) n FROM follows WHERE wallet=?').get(wallet).n,
        followers:this.db.prepare('SELECT count(*) n FROM follows WHERE target=?').get(wallet).n,
        followed:!!viewer&&!!this.db.prepare('SELECT 1 FROM follows WHERE wallet=? AND target=?').get(viewer,wallet)};
    }
    if(op==='save')return this.save(body,wallet,origin);
    if(op!=='prepare')throw Error('Unknown profile request.');
    const action=body.action;
    if(!['agree','username','follow','unfollow'].includes(action))throw Error('Unknown profile action.');
    const accepted=this.accepted(wallet,origin);
    if(action!=='agree'&&!accepted)throw Error('Sign the current documents first.');
    if(action==='agree'&&accepted)throw Error('This wallet already signed. Reconnect to continue.');
    const value=action==='agree'?'':action==='username'?this.checkName(wallet,body.value):normalize(body.value);
    if(value===wallet)throw Error('Choose another wallet.');
    const issued=this.now();
    for(const [k,c] of this.pending)if(c.expires<=issued)this.pending.delete(k);
    if(this.pending.size>=1200)throw Error('Signing is busy. Retry shortly.');
    const c={network,chainId:net.chainId??null,wallet,origin,action,value,digest:this.digest,
      nonce:randomBytes(24).toString('hex'),issued,expires:issued+300000};
    c.message=signingText(c);
    this.pending.set(c.nonce,c);
    return {...c};
  }
  save({network,nonce,signature},wallet,origin){
    const c=this.pending.get(nonce);
    if(!c||c.network!==network||c.wallet!==wallet||c.origin!==origin||c.expires<=this.now())throw Error('Request expired or already used. Retry.');
    if(!verifyProof(c,signature))throw Error('Wallet signature did not match.');
    this.pending.delete(nonce);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const {value,action}=c;
      if(action==='username'){
        this.checkName(wallet,value);
        if(value)this.db.prepare('INSERT INTO names VALUES(?,?) ON CONFLICT(wallet) DO UPDATE SET name=excluded.name').run(wallet,value);
        else this.db.prepare('DELETE FROM names WHERE wallet=?').run(wallet);
      }
      if(action==='follow')this.db.prepare('INSERT OR IGNORE INTO follows VALUES(?,?)').run(wallet,value);
      if(action==='unfollow')this.db.prepare('DELETE FROM follows WHERE wallet=? AND target=?').run(wallet,value);
      this.db.prepare('INSERT INTO proofs VALUES(?,?,?,?,?,?,?,?,?)').run(nonce,wallet,network,origin,action,c.digest,c.message,signature,this.now());
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
    return {saved:true,username:this.name(wallet)};
  }
  close(){this.pending.clear();this.db.close();}
}
