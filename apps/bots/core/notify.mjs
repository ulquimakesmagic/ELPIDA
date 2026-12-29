// Message settings in /alerts (Malik, 28 Dec 2026: "a command called alerts for all alert bot sends for user to decide if
// they want it on, silent or mute"). Installed onto BotEngine.
// - Each kind of message the bot sends unasked is On (with sound), Silent (arrives without a sound) or Off.
// - Messages about something done in the user's name (a take profit or stop loss that sold), a new rewards tier and
//   Elpida's announcements can be made Silent but not Off, so a sale or a notice is never hidden.
// - /alerts shows these settings, with the token alerts the user set below them.

/** The kinds, in the order /alerts shows them. `admin`: shown to admins only. `modes`: what the user can choose. */
export const MESSAGE_KINDS = Object.freeze([
  Object.freeze({ key: 'payouts', label: 'Payouts', about: 'airdrops, holder rewards, creator fees', def: 'on', modes: ['on', 'silent', 'off'] }),
  Object.freeze({ key: 'received', label: 'Transfers to you', about: 'when someone sends you crypto', def: 'on', modes: ['on', 'silent', 'off'] }),
  Object.freeze({ key: 'price', label: 'Price alerts', about: 'market cap and price alerts you set', def: 'on', modes: ['on', 'silent', 'off'] }),
  // On tokens the user holds, without setting anything (Ulquiorra, 29 Dec 2026: "position milestones which are +25%,
  // +50%, 2x, 5x ... a user should be able to toggle on or off (dex paid, migration, position milestone)").
  Object.freeze({ key: 'milestones', label: 'Milestones', about: 'your position at +25%, +50%, 2x, 5x, 10x and up', def: 'on', modes: ['on', 'silent', 'off'] }),
  Object.freeze({ key: 'dexpaid', label: 'DEX paid', about: 'tokens you hold or watch', def: 'on', modes: ['on', 'silent', 'off'] }),
  Object.freeze({ key: 'migration', label: 'Migration', about: 'tokens you hold or watch leave their launchpad', def: 'on', modes: ['on', 'silent', 'off'] }),
  Object.freeze({ key: 'orders', label: 'Orders', about: 'take profit, stop loss and trailing stops', def: 'on', modes: ['on', 'silent'] }),
  Object.freeze({ key: 'tier', label: 'Rewards tier', about: 'when you move up a tier', def: 'on', modes: ['on', 'silent'] }),
  Object.freeze({ key: 'notices', label: 'Elpida announcements', about: 'news from the Elpida team', def: 'silent', modes: ['on', 'silent'] }),
  Object.freeze({ key: 'admin', label: 'New users', about: 'admins: each first visit', def: 'silent', modes: ['on', 'silent', 'off'], admin: true }),
]);
const MODE_NAMES = { on: 'On', silent: 'Silent', off: 'Off' };
const MODE_ICONS = { on: 'bell', silent: 'mute', off: 'no' };

export function installNotify(Engine) {
  const P = Engine.prototype;

  P.messageMode = function (userId, key) {
    const k = MESSAGE_KINDS.find(x => x.key === key); if (!k) return 'on';
    const v = this.store.settings(userId).messages?.[key];
    return k.modes.includes(v) ? v : k.def;
  };
  /**
   * Sends `m` to a user as a message of kind `key`, as they set it: Off sends nothing (returns 'off'), Silent sends it
   * without a sound. Throws what delivery throws.
   */
  P.deliverAs = async function (userId, key, m) {
    if (!this.deliver) throw Object.assign(new Error('Messages cannot be sent on this server.'), { code: 'unsupported' });
    const mode = this.messageMode(userId, key);
    if (mode === 'off') return 'off';
    return this.deliver(userId, mode === 'silent' ? { ...m, silent: true } : m);
  };

  /** /alerts: each kind with its setting, a button to change it, and the token alerts below. */
  P.showMessageSettings = async function (userId, io, { replace = false } = {}) {
    const admin = this.isAdmin(userId), kinds = MESSAGE_KINDS.filter(k => !k.admin || admin), price = this.store.alerts(userId);
    const lines = ['{e:bell} **Alerts**', '', 'Choose how each kind of message reaches you: **On** with a sound, **Silent** without one, or **Off**. Tap a kind to change it.', '',
      ...kinds.map(k => `{e:${MODE_ICONS[this.messageMode(userId, k.key)]}} **${k.label}:** ${MODE_NAMES[this.messageMode(userId, k.key)]} · ${k.about}`), '',
      'Orders, tier changes and announcements can be Silent but not Off, so a sale made for you is never hidden.', '',
      ...(price.length ? ['**Your token alerts**', ...price.slice(0, 10).map((a, i) => this.alertLine(a, i))] : ['No token alerts yet. Open any token and tap Alert to set one.'])];
    const rows = [];
    for (let i = 0; i < kinds.length; i += 2) rows.push(kinds.slice(i, i + 2).map(k => ({ label: `${k.label}: ${MODE_NAMES[this.messageMode(userId, k.key)]}`, data: `nt:${k.key}`, icon: MODE_ICONS[this.messageMode(userId, k.key)] })));
    rows.push([{ label: `Token alerts (${price.length})`, data: 'alerts', icon: 'bell' }, { label: 'Home', data: 'menu', icon: 'home' }]);
    return this.show(io, { text: lines.join('\n'), buttons: rows }, replace);
  };
  /** A tap on a kind moves it to its next setting: On → Silent → Off → On. */
  P.messageButton = async function (arg, event, io) {
    const { userId } = event, k = MESSAGE_KINDS.find(x => x.key === arg);
    if (!k || (k.admin && !this.isAdmin(userId))) return undefined;
    const now = this.messageMode(userId, k.key), next = k.modes[(k.modes.indexOf(now) + 1) % k.modes.length];
    this.store.setSetting(userId, 'messages', { ...(this.store.settings(userId).messages ?? {}), [k.key]: next });
    return this.showMessageSettings(userId, io, { replace: true });
  };
}
