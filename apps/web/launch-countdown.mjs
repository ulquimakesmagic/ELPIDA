// The pre-launch countdown (Malik, 1 December 2026). Before ELPIDA_LAUNCH_AT the home page shows a countdown and the
// launch form is locked for everyone except the team's wallets (apps/api/prelaunch.mjs). No inline styles (CSP).
import { h } from './ui.mjs';

/** Days, hours, minutes and seconds left until `launchAt`, or null once it has passed. */
export function countdownParts(launchAt, now) {
  const left = Math.floor(Number(launchAt) - Number(now));
  if (!Number.isFinite(left) || left <= 0) return null;
  return { days: Math.floor(left / 86_400), hours: Math.floor(left % 86_400 / 3600), minutes: Math.floor(left % 3600 / 60), seconds: left % 60 };
}

const two = n => String(n).padStart(2, '0');

/** "Friday 5 December, 15:00 UTC": the launch time in UTC, so every visitor reads the same thing. */
export function launchDateText(launchAt) {
  const d = new Date(launchAt * 1000);
  const day = d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  return `${day}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`;
}

/**
 * A live countdown: four cells that tick every second. `onDone` runs once when it reaches zero. The interval stops
 * when the element leaves the page, so a re-render never leaves timers behind.
 */
export function countdownClock(launchAt, { now, onDone = () => {} }) {
  const cell = label => { const value = h('span.countdown-value', '00'); return { value, el: h('span.countdown-cell', value, h('span.countdown-label', label)) }; };
  const cells = { days: cell('days'), hours: cell('hours'), minutes: cell('min'), seconds: cell('sec') };
  const el = h('div.countdown-clock', { role: 'timer', 'aria-live': 'off', 'aria-label': `Elpida opens ${launchDateText(launchAt)}` }, ...Object.values(cells).map(c => c.el));
  let done = false, seen = false;
  const paint = () => {
    const parts = countdownParts(launchAt, now());
    if (!parts) { clearInterval(timer); if (!done) { done = true; onDone(); } return; }
    for (const [k, c] of Object.entries(cells)) c.value.textContent = two(parts[k]);
  };
  const timer = setInterval(() => { if (el.isConnected) seen = true; else if (seen) { clearInterval(timer); return; } paint(); }, 1000);
  paint();
  return el;
}

/** The home-page banner. */
export function countdownBanner(launchAt, { now, onDone }) {
  return h('section.countdown-banner', { 'aria-label': 'Launch countdown' },
    h('div.countdown-copy', h('p.countdown-kicker', 'Public launch'), h('h2', 'Elpida opens ', h('span.countdown-date', launchDateText(launchAt))),
      h('p.muted', 'Half of every trading fee goes back to traders. Six chains, one launchpad.')),
    countdownClock(launchAt, { now, onDone }));
}

/** What the launch page shows before the launch to anyone not on the early list. */
export function lockedLaunchView(launchAt, { now, onDone, wallet, connect }) {
  return h('div.countdown-locked',
    h('div.page-head', h('div', h('h1', 'Launching opens soon'), h('p', `Anyone can create a token from ${launchDateText(launchAt)}. You can explore and trade the tokens already live in the meantime.`))),
    countdownClock(launchAt, { now, onDone }),
    wallet ? h('p.small.muted', 'This wallet is not on the early-access list.')
      : h('p.small.muted', 'On the Elpida team? ', h('button.btn.btn-secondary.btn-sm', { type: 'button', on: { click: connect } }, 'Connect your wallet')));
}
