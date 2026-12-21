// Bot wallet keys at rest (Malik, 21 December 2026): users import a wallet or let Elpida generate one, so the bot holds
// their keys. Each secret is sealed with AES-256-GCM under ELPIDA_BOT_WALLET_KEY, a 32-byte master key that lives only in
// the server's environment. The record's owner and address are bound as associated data, so a sealed key copied onto
// another user's row does not open. Plaintext keys never reach the database, logs or error messages.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const VERSION = 'v1';

/** The master key from 64 hex characters or base64 of 32 bytes; null when unset; throws when set but malformed. */
export function parseMasterKey(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const bytes = /^[0-9a-fA-F]{64}$/.test(text) ? Buffer.from(text, 'hex') : /^[A-Za-z0-9+/_-]{43}=?$/.test(text) ? Buffer.from(text.replace(/-/g, '+').replace(/_/g, '/'), 'base64') : null;
  if (!bytes || bytes.length !== 32) throw new Error('ELPIDA_BOT_WALLET_KEY must be 32 bytes: 64 hex characters or base64.');
  return bytes;
}

/** Seals `plaintext` (string) for `aad` (string). Returns "v1:<base64 iv|tag|ciphertext>". */
export function seal(key, plaintext, aad) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('Bot wallet key unavailable.');
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(String(aad)));
  const body = Buffer.concat([cipher.update(Buffer.from(String(plaintext), 'utf8')), cipher.final()]);
  return `${VERSION}:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')}`;
}

/** Opens a sealed value; throws a generic error (never the contents) when the key, data or binding is wrong. */
export function open(key, sealed, aad) {
  const [version, data] = String(sealed ?? '').split(':');
  if (version !== VERSION || !data) throw new Error('This wallet key record is unreadable.');
  const raw = Buffer.from(data, 'base64');
  if (raw.length < 29) throw new Error('This wallet key record is unreadable.');
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    decipher.setAAD(Buffer.from(String(aad)));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  } catch { throw new Error('This wallet key record is unreadable.'); }
}

/** The associated data a wallet's key is bound to. */
export const walletAad = (userId, kind, address) => `elpida-bot-wallet:${userId}:${kind}:${address}`;
