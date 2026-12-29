// Back buttons on every screen (Malik, 24 Dec 2026: "checking that every procedure or command indepth has a back button
// to easily go back instead of just a cancel or home").
// - Each user has a short history of the screens they opened: the event that opened a screen (a command, a button or a
//   typed answer in a flow) and the flow as it stood just before. Back goes to the screen before the current one by
//   putting the flow back as it was then and running that event again, so a flow's Back is the step before, with what
//   was typed before it.
// - Only screens that are safe to open twice go into the history: nothing that sets something, makes wallets, sells,
//   alerts or changes a setting, no review (a Confirm card), no secret, no picture. Back from one of those goes to the
//   screen before it. A confirmed or cancelled review, Home and Cancel end the history. A typed command
//   adds to it (25 Dec 2026: "back buttons still not in some commands"), so Back from /wallets is the screen before it.
// - Secrets never go in: no private key, authenticator code or import typed in a flow, and no command with a key in it.

export const NAV_DEPTH = 15;
/**
 * How many characters a button can show on a phone (Malik, 21 Dec 2026: "all text properly fit into their buttons"), by
 * how many share its row; an icon takes about two. Telegram cuts longer labels with "…".
 */
export const BUTTON_CHARS = Object.freeze({ 1: 32, 2: 16, 3: 11, 4: 8 });
export const buttonWidth = b => [...String(b.label ?? '')].length + (b.icon ? 2 : 0);
export const fitsRow = row => row.every(b => buttonWidth(b) <= (BUTTON_CHARS[row.length] ?? 6));
/** Buttons that end a path: Home, Cancel, Confirm and the review's Cancel. */
const ROOT_BUTTONS = new Set(['menu', 'cancel', 'ok', 'no']);
/** Buttons whose screen is a result of a change or a picture: never opened again by Back. */
const SKIP_BUTTONS = new Set(['setdef', 'slip', 'pv', 'pf', 'pm', 'xp', 'stc', 'alx', 'ox']);
const ROOT_COMMANDS = new Set(['start', 'menu', 'home', 'cancel']);
/** Typed answers in these flows are secrets or change something by themselves. */
const SKIP_TEXT_FLOWS = new Set(['import', 'totp', 'code', 'alert', 'pset', 'slip', 'order', 'admin', 'pnlclip']);

/** 'root' ends the path, 'command' and 'screen' add to it, 'skip' leaves it as it is. */
export function navKind(event, before) {
  if (event.type === 'button') {
    const data = String(event.data ?? ''), [key, a, b] = data.split(':');
    if (ROOT_BUTTONS.has(key)) return 'root';
    if ((SKIP_BUTTONS.has(key) && data !== 'slip:x') || (key === 'pset' && data.split(':').length > 3)) return 'skip';
    if (key === 'gen' && b) return 'skip';                         // makes wallets
    if (key === 'al' && b !== 'x' && b !== undefined) return 'skip'; // sets or removes an alert
    if (key === 'rw' && a === 'c') return 'skip';                   // a claim review
    if (key === 'go') return ROOT_COMMANDS.has(a) ? 'root' : 'screen';
    return 'screen';
  }
  if (event.type === 'command') {
    const name = String(event.command ?? '').toLowerCase();
    if (ROOT_COMMANDS.has(name)) return 'root';
    if (name === 'import' && event.args?.length) return 'root';     // a key typed after /import
    if ((name === 'generate' || name === 'new') && event.args?.length) return 'root';
    return 'command';
  }
  if (event.type === 'text') return before?.flow && SKIP_TEXT_FLOWS.has(before.flow) ? 'skip' : 'screen';
  return 'skip';
}

const slim = e => Object.fromEntries(Object.entries({ type: e.type, data: e.data, command: e.command, args: e.args, text: e.text }).filter(([, v]) => v !== undefined));
/** Screens that only switch what one screen shows (a time window, a list), so they count as that one screen. */
const ONE_SCREEN = new Set(['stt', 'mk']);
const keyOf = e => (e.type === 'button' ? String(e.data ?? '').split(':')[0] : null);
const same = (x, y) => JSON.stringify(slim(x)) === JSON.stringify(slim(y)) || (ONE_SCREEN.has(keyOf(x)) && keyOf(x) === keyOf(y));

export function installNav(Engine) {
  const P = Engine.prototype;

  /** The flow as it stands, to put back later; null when it cannot be copied. */
  P.navState = function (userId) {
    const s = this.sessions.get(userId);
    if (!s || s.expires <= this.now()) return { flow: null, step: null, draft: {}, pending: null };
    try { return { flow: s.flow, step: s.step, draft: structuredClone(s.draft ?? {}), pending: s.pending?.id ?? null }; } catch { return null; }
  };
  /** The screen Back goes to from the one this event shows: none when nothing came before, never the same screen again. */
  P.navTarget = function (userId, event, before) {
    const kind = navKind(event, before);
    if (kind === 'root') return null;
    const list = this.navs?.get(userId) ?? [];
    const top = list.at(-1);
    return (top && same(top.event, event) ? list.at(-2) : top) ?? null;
  };
  /** Takes the history back to the screen with this number, puts its flow back and returns its event; null if gone. */
  P.navBack = function (userId, seq) {
    const list = this.navs?.get(userId) ?? [], i = list.findIndex(e => e.seq === seq);
    if (i < 0) return null;
    const target = list[i];
    this.navs.set(userId, list.slice(0, i));
    const s = this.session(userId);
    s.flow = target.pre.flow; s.step = target.pre.step; s.draft = structuredClone(target.pre.draft); s.pending = null;
    return target.event;
  };
  /** After an event: adds its screen, starts a new path or ends it (see navKind). */
  P.navRecord = function (userId, event, before, nav) {
    this.navs ??= new Map();
    const kind = navKind(event, before);
    if (kind === 'root') { this.navs.set(userId, []); return; }
    if (kind === 'skip' || !before || nav.sent === 0 || nav.secret || nav.failed) return;
    // A review (a new Confirm card) is never opened twice.
    const s = this.sessions.get(userId), pending = s?.pending?.id ?? null;
    if (pending && pending !== before.pending) return;
    const list = this.navs.get(userId) ?? [];
    this.navSeq = (this.navSeq ?? 0) + 1;
    const entry = { seq: this.navSeq, event: slim(event), pre: before };
    if (list.length && same(list.at(-1).event, event)) list[list.length - 1] = entry;   // Refresh: the same screen again
    else list.push(entry);
    this.navs.set(userId, list.slice(-NAV_DEPTH));
  };
}
