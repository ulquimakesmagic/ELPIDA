// Authenticator codes per user: set up once, then asked before a withdrawal, a send to an outside address or a key export.
// Five wrong codes lock the code check for 15 minutes.
import { seal, open } from './keystore.mjs';
import { newSecret, verifyCode, otpauthUri } from './totp.mjs';

const aad = userId => `elpida-bot-totp:${userId}`;
export const MAX_FAILURES = 5, LOCK_MS = 15 * 60_000;
/** Keys cannot be exported for this long after 2FA is turned on (Malik, 26 Dec 2026). */
export const EXPORT_WAIT_MS = 24 * 60 * 60_000;

export class CodeGuard {
  constructor({ store, masterKey, now = () => Date.now() }) { Object.assign(this, { store, key: masterKey, now }); }
  enabled(userId) { return !!this.store.user(userId)?.totp_enabled; }
  /**
   * Milliseconds until this user may export a key, 0 when they may. Counted from the last time the code went from off to
   * on, so turning it off and on again, or having support move it, starts the wait again.
   */
  exportWait(userId) {
    const since = this.store.user(userId)?.totp_since;
    return since == null ? 0 : Math.max(0, since + EXPORT_WAIT_MS - this.now());
  }
  /** Starts setup: a new secret kept pending until the first correct code. Returns { secret, uri }. */
  begin(userId, account) {
    const secret = newSecret();
    this.store.updateUser(userId, { totp_sealed: seal(this.key, secret, aad(userId)), totp_enabled: 0, totp_last_step: -1, totp_failures: 0 });
    return { secret, uri: otpauthUri(secret, account) };
  }
  /** Checks a code; turns the guard on when setup is pending. Returns true or throws a user-facing error. */
  check(userId, code) {
    const user = this.store.user(userId);
    if (!user?.totp_sealed) throw new Error('Set up an authenticator code first with /2fa.');
    if (user.totp_locked_until > this.now()) throw new Error('Too many wrong codes. Try again in 15 minutes.');
    const step = verifyCode(open(this.key, user.totp_sealed, aad(userId)), code, { now: this.now(), lastStep: user.totp_last_step });
    if (step === null) {
      const failures = user.totp_failures + 1;
      this.store.updateUser(userId, { totp_failures: failures >= MAX_FAILURES ? 0 : failures, totp_locked_until: failures >= MAX_FAILURES ? this.now() + LOCK_MS : 0 });
      throw new Error(failures >= MAX_FAILURES ? 'Too many wrong codes. Try again in 15 minutes.' : 'That code is not right. Check the time on your phone and try again.');
    }
    this.store.updateUser(userId, { totp_last_step: step, totp_failures: 0, totp_enabled: 1, totp_locked_until: 0, ...(user.totp_enabled ? {} : { totp_since: this.now() }) });
    return true;
  }
}
