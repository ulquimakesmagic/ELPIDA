// Bot wallets: every user gets one EVM and one Solana wallet on first use, can generate more and import their own
// (Malik, 21 December 2026). Keys are sealed with the master key (keystore.mjs) and opened only to sign or to export.
import { Wallet, HDNodeWallet, getAddress } from 'ethers';
import { Keypair } from '@solana/web3.js';
import { seal, open, walletAad } from './keystore.mjs';
import { base58Encode, base58Decode } from './base58.mjs';

export const MAX_WALLETS_PER_KIND = 25;
export const KINDS = Object.freeze({ evm: 'EVM', solana: 'Solana' });
const shortAddress = a => `${a.slice(0, 6)}…${a.slice(-4)}`;
export { shortAddress };

/**
 * Reads a pasted key. EVM: a 64-hex private key (0x optional) or a 12/24-word recovery phrase (first account).
 * Solana: a base58 secret key (64 bytes, as Phantom exports it) or a JSON array of 64 numbers (solana-keygen).
 * Returns { kind, address, secret } with `secret` in the form stored: hex for EVM, base58 for Solana.
 */
export function parseImport(text, kind) {
  const value = String(text ?? '').trim();
  if (!value) throw new Error('Paste a private key or recovery phrase.');
  if (kind === 'evm') {
    if (/^(0x)?[0-9a-fA-F]{64}$/.test(value)) {
      const w = new Wallet(value.startsWith('0x') ? value : `0x${value}`);
      return { kind, address: getAddress(w.address), secret: w.privateKey };
    }
    const words = value.toLowerCase().split(/\s+/);
    if ([12, 15, 18, 21, 24].includes(words.length)) {
      let w; try { w = HDNodeWallet.fromPhrase(words.join(' ')); } catch { throw new Error('That recovery phrase is not valid.'); }
      return { kind, address: getAddress(w.address), secret: w.privateKey };
    }
    throw new Error('That is not an EVM private key (64 hex characters) or a 12 or 24-word recovery phrase.');
  }
  if (kind === 'solana') {
    let bytes = null;
    if (/^\[[\d,\s]+\]$/.test(value)) { const arr = JSON.parse(value); if (arr.length === 64 && arr.every(n => Number.isInteger(n) && n >= 0 && n < 256)) bytes = Uint8Array.from(arr); }
    else { try { bytes = base58Decode(value); } catch { bytes = null; } }
    if (!bytes || bytes.length !== 64) throw new Error('That is not a Solana secret key (base58, as wallets export it, or a 64-number array).');
    let kp; try { kp = Keypair.fromSecretKey(bytes); } catch { throw new Error('That Solana secret key does not match its public key.'); }
    return { kind, address: kp.publicKey.toBase58(), secret: base58Encode(kp.secretKey) };
  }
  throw new Error('Choose EVM or Solana.');
}

export class WalletService {
  constructor({ store, masterKey }) {
    if (!masterKey) throw new Error('Bot wallets need ELPIDA_BOT_WALLET_KEY.');
    this.store = store; this.key = masterKey;
  }
  #save(userId, kind, address, secret, origin, label) {
    if (this.store.wallets(userId, kind).length >= MAX_WALLETS_PER_KIND) throw new Error(`You can keep up to ${MAX_WALLETS_PER_KIND} ${KINDS[kind]} wallets.`);
    const sealed = seal(this.key, secret, walletAad(userId, kind, address));
    const n = this.store.wallets(userId, kind).length + 1;
    return this.store.addWallet({ userId, kind, address, label: String(label || `${KINDS[kind]} ${n}`).slice(0, 24), sealed, origin });
  }
  /** A new random wallet. */
  generate(userId, kind, label) {
    if (kind === 'evm') { const w = Wallet.createRandom(); return this.#save(userId, kind, getAddress(w.address), w.privateKey, 'generated', label); }
    if (kind === 'solana') { const kp = Keypair.generate(); return this.#save(userId, kind, kp.publicKey.toBase58(), base58Encode(kp.secretKey), 'generated', label); }
    throw new Error('Choose EVM or Solana.');
  }
  import(userId, kind, text, label) {
    const parsed = parseImport(text, kind);
    return this.#save(userId, kind, parsed.address, parsed.secret, 'imported', label);
  }
  /** One EVM and one Solana wallet for a new user, set as defaults. Idempotent. */
  ensureDefaults(userId, platform) {
    const user = this.store.ensureUser(userId, platform);
    const fields = {};
    for (const [kind, column] of [['evm', 'default_evm'], ['solana', 'default_sol']]) {
      const current = user[column] ? this.store.wallet(userId, user[column]) : null;
      if (current) continue;
      const any = this.store.wallets(userId, kind)[0] ?? this.generate(userId, kind, `Main ${KINDS[kind]}`);
      fields[column] = any.id;
    }
    if (Object.keys(fields).length) this.store.updateUser(userId, fields);
    return this.store.user(userId);
  }
  defaultWallet(userId, kind) {
    const user = this.store.user(userId);
    const id = user?.[kind === 'evm' ? 'default_evm' : 'default_sol'];
    return (id && this.store.wallet(userId, id)) || this.store.wallets(userId, kind)[0] || null;
  }
  setDefault(userId, walletId) {
    const w = this.store.wallet(userId, walletId);
    if (!w) throw new Error('Wallet not found.');
    this.store.updateUser(userId, { [w.kind === 'evm' ? 'default_evm' : 'default_sol']: w.id });
    return w;
  }
  remove(userId, walletId) {
    const w = this.store.wallet(userId, walletId);
    if (!w) throw new Error('Wallet not found.');
    if (this.store.wallets(userId, w.kind).length <= 1) throw new Error(`Keep at least one ${KINDS[w.kind]} wallet.`);
    this.store.archiveWallet(userId, w.id);
    if (this.defaultWallet(userId, w.kind)?.id === w.id || this.store.user(userId)?.[w.kind === 'evm' ? 'default_evm' : 'default_sol'] === w.id) {
      this.store.updateUser(userId, { [w.kind === 'evm' ? 'default_evm' : 'default_sol']: this.store.wallets(userId, w.kind)[0].id });
    }
  }
  /** The plaintext secret, for signing or a confirmed export only. */
  secret(userId, walletId) {
    const w = this.store.wallet(userId, walletId);
    if (!w) throw new Error('Wallet not found.');
    return open(this.key, w.sealed, walletAad(userId, w.kind, w.address));
  }
  /** An ethers signer for an EVM wallet, connected to `provider`. */
  evmSigner(userId, walletId, provider) {
    const w = this.store.wallet(userId, walletId);
    if (w?.kind !== 'evm') throw new Error('Choose an EVM wallet.');
    return new Wallet(this.secret(userId, walletId), provider);
  }
  /** A Solana keypair. */
  solanaKeypair(userId, walletId) {
    const w = this.store.wallet(userId, walletId);
    if (w?.kind !== 'solana') throw new Error('Choose a Solana wallet.');
    return Keypair.fromSecretKey(base58Decode(this.secret(userId, walletId)));
  }
}
