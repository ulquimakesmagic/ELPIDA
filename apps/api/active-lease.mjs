// Which server is active (Malik, 21 December 2026): Oracle and Altare run the same code; only the one holding the lock
// in Cloudflare (ops/cloudflare/partial-service.js, /__elpida/lease) runs keepers and saves data. The other is on standby.
//
// The holder renews every 30 seconds and counts itself active only until 60 seconds before the lock would expire, so a
// server that can no longer reach Cloudflare stops signing a full minute before the other may take over. A standby
// takes the lock once it has expired (the holder silent for 3 minutes), after `prepare` (load the latest data copy,
// check the keeper wallets on chain) succeeds.
//
// On the mainnet site the lock is required: a server without ELPIDA_FAILOVER_SECRET can never become active, so a copy
// that comes back with an old configuration stays on standby instead of paying anyone twice.
import { createHmac } from 'node:crypto';

export const RENEW_SECONDS = 30, SAFETY_SECONDS = 60;
export const LEASE_URL = 'https://elpida.fun/__elpida/lease';

export class ActiveLease {
  /**
   * `host`: 'oracle' or 'altare'. `secret`: shared with the Worker (null: never active). `required`: false off the
   * mainnet site, where everything runs as before. `prepare()`: before taking the lock; throwing postpones the takeover.
   */
  constructor({ host, secret = null, url = LEASE_URL, required = true, fetchImpl = globalThis.fetch, now = () => Date.now(), log = () => {}, prepare = async () => {} }) {
    Object.assign(this, { host, secret, url, required, fetchImpl, now, log, prepare });
    this.state = { holder: null, token: 0, active: false, until: 0, error: null, checkedAt: null };
  }

  /** True while this server may sign and save: always off the mainnet site; on it, only while holding a fresh lock. */
  isActive() { return !this.required || (this.state.active && this.now() < this.state.until); }
  /** Throws (code lease_lost) unless active; keepers call this before every signature. */
  assertActive() { if (!this.isActive()) throw Object.assign(new Error('lease_lost: this server is on standby'), { code: 'lease_lost' }); }

  async #call(action) {
    const ts = Math.floor(this.now() / 1000), body = JSON.stringify({ host: this.host, action, ts });
    const sig = createHmac('sha256', this.secret).update(`${ts}.${body}`).digest('hex');
    const r = await this.fetchImpl(this.url, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-elpida-lease': sig }, signal: AbortSignal.timeout(10_000) });
    const data = await r.json().catch(() => null);
    if (!r.ok || !data) throw Object.assign(new Error(`lock ${action}: HTTP ${r.status}`), { code: 'lease_unreachable' });
    return data;
  }
  #record(data, sentAt) {
    const held = data.granted || (data.holder === this.host && data.active);
    // Our deadline: the lock's remaining time, measured from when we asked (not our clock vs Cloudflare's), minus the safety margin.
    const until = held ? sentAt + (Number(data.expires) - Number(data.now) - SAFETY_SECONDS) * 1000 : 0;
    const was = this.state.active;
    this.state = { holder: data.active ? data.holder : null, token: Number(data.token ?? 0), active: held && until > this.now(), until, error: null, checkedAt: new Date(this.now()).toISOString() };
    if (this.state.active) this.blocked = null;
    if (was !== this.state.active) this.log({ event: this.state.active ? 'failover_active' : 'failover_standby', host: this.host, holder: this.state.holder, token: this.state.token });
  }

  /** Every 30 seconds: renew while active; otherwise read the lock and take it if it is free. */
  async tick() {
    if (!this.required) return;
    if (!this.secret) { if (this.state.error !== 'no_secret') { this.state.error = 'no_secret'; this.log({ event: 'failover_no_secret', host: this.host }); } return; }
    const sentAt = this.now();
    let step = 'lock';
    try {
      if (this.state.active) {
        const data = await this.#call('renew');
        this.#record(data, sentAt);
        return;
      }
      const status = await this.#call('status');
      this.#record(status, sentAt);
      if (status.active) return; // someone holds it (maybe us after a restart: then acquire below on the next tick is not needed)
      // The lock keeps its last holder after it expires: if that is this server, no other one has been active since.
      step = 'prepare';
      await this.prepare({ lastHolder: status.holder === this.host });
      step = 'lock';
      const at = this.now();
      this.#record(await this.#call('acquire'), at);
    } catch (error) {
      const code = String(error.code ?? 'lease_error');
      this.state.error = code;
      // Said once per reason: without the lock the site is down, and the console is where that is looked up (26 Dec 2026).
      if (this.blocked !== step + code) this.log({ event: 'failover_blocked', host: this.host, step, code: code.slice(0, 40), name: String(error.name ?? 'Error').slice(0, 40), ...(step === 'lock' && error.code === 'lease_unreachable' ? { message: String(error.message).slice(0, 80) } : {}) });
      this.blocked = step + code;
      if (this.state.active && this.now() >= this.state.until) { this.state.active = false; this.log({ event: 'failover_standby', host: this.host, reason: this.state.error }); }
    }
  }
  start() { if (!this.required) return; this.tick(); this.timer = setInterval(() => this.tick(), RENEW_SECONDS * 1000); this.timer.unref?.(); }
  async stop() {
    clearInterval(this.timer);
    if (this.state.active && this.secret) { try { await this.#call('release'); } catch { /* it expires on its own */ } this.state.active = false; }
  }
  status() { return { required: this.required, host: this.host, active: this.isActive(), holder: this.state.holder, token: this.state.token, error: this.state.error, checkedAt: this.state.checkedAt }; }
}

/** The lock from the environment: required on the mainnet site (ELPIDA_MODE=mainnet), host Oracle unless set or staging. */
export function configuredLease({ env, log, fetchImpl, prepare }) {
  const required = env.ELPIDA_MODE === 'mainnet' && env.ELPIDA_FAILOVER !== 'off';
  const host = ['oracle', 'altare'].includes(env.ELPIDA_FAILOVER_HOST) ? env.ELPIDA_FAILOVER_HOST : env.ELPIDA_STAGING === '1' ? 'altare' : 'oracle';
  const secret = /^.{32,200}$/.test(String(env.ELPIDA_FAILOVER_SECRET ?? '')) ? env.ELPIDA_FAILOVER_SECRET : null;
  return new ActiveLease({ host, secret, url: env.ELPIDA_FAILOVER_URL || LEASE_URL, required, fetchImpl, log, prepare });
}
