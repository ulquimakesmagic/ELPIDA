// The off-site scheduler is the only writer. Never add this file to the public export allowlist.
import { DatabaseSync, backup } from 'node:sqlite';
import { hkdfSync } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { encryptBackupFile, decryptBackupFile, fileHash } from './backup-encryption.mjs';

export const WALLET_DB = 'wallet-profiles.sqlite';
const LIMIT = 2 * 1024 ** 3;
const subkey = (key, id) => Buffer.from(hkdfSync('sha256', key, id, 'elpida/wallet-profiles/v1', 32));
const remote = id => 'elpida-backups/' + id + '/' + WALLET_DB + '.enc';

function inspect(path) {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const result = db.prepare('PRAGMA integrity_check').all();
    if (result.length !== 1 || result[0].integrity_check !== 'ok') throw Error('Invalid wallet database');
    // Check that this is the expected schema, even when the tables contain no rows.
    for (const sql of [
      'SELECT digest,content FROM policies LIMIT 0',
      'SELECT nonce,wallet,network,origin,action,digest,message,signature,created FROM proofs LIMIT 0',
      'SELECT wallet,name FROM names LIMIT 0',
      'SELECT wallet,target FROM follows LIMIT 0'
    ]) db.prepare(sql);
    if (!db.prepare('SELECT 1 FROM policies LIMIT 1').get() ||
        db.prepare('SELECT 1 FROM proofs p LEFT JOIN policies d ON p.digest=d.digest WHERE d.digest IS NULL LIMIT 1').get())
      throw Error('Incomplete agreement records');
  } finally { db.close(); }
}

export async function sealWalletBackup({ source, job, key, id }) {
  if (!lstatSync(source).isFile()) throw Error('Expected a regular wallet database');
  const scratch = mkdtempSync(join(job, 'private-'));
  const plain = join(scratch, WALLET_DB);
  try {
    const db = new DatabaseSync(source, { readOnly: true });
    try { await backup(db, plain); } finally { db.close(); }
    if (statSync(plain).size + 32 > LIMIT) throw Error('Wallet snapshot exceeds the restore limit');
    inspect(plain);
    const sealed = join(job, 'sealed', WALLET_DB + '.enc');
    mkdirSync(join(job, 'sealed'), { recursive: true });
    await encryptBackupFile(plain, sealed, subkey(key, id), remote(id));
    return { version: 1, sha256: await fileHash(sealed) };
  } finally {
    // Also removes any SQLite WAL/SHM files created while checking the snapshot.
    rmSync(scratch, { recursive: true, force: true });
  }
}

export async function uploadWalletBackup(store, sealedRoot, id, record) {
  const file = join(sealedRoot, WALLET_DB + '.enc');
  if (record.version !== 1 || await fileHash(file) !== record.sha256) throw Error('Changed wallet snapshot');
  await store.uploadVerified(remote(id), file, record.sha256);
}

// The caller must supply a fresh owner-only directory and clean it up on every exit.
export async function recoverWalletBackup({store, key, id, record, scratch}) {
  if (record?.version !== 1 || !/^[a-f0-9]{64}$/.test(record.sha256))
    throw Error('This snapshot has no supported wallet backup.');
  const file = join(scratch, 'wallet.enc'), plain = join(scratch, WALLET_DB);
  await store.download(remote(id), file, LIMIT);
  if (await fileHash(file) !== record.sha256) throw Error('Wallet backup integrity check failed.');
  await decryptBackupFile(file, plain, subkey(key, id), remote(id));
  inspect(plain);
  return plain;
}
