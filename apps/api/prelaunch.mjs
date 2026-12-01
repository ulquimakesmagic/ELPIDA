// Pre-launch mode (Malik, 1 December 2026): before the public launch the site shows a countdown and the launch form is
// locked, while the team's wallets can still launch tokens so the market is not empty on launch day.
// ELPIDA_LAUNCH_AT is the public launch time (ISO 8601 with a zone, e.g. 2026-12-05T15:00:00Z); unset or in the past
// means the site is fully open. ELPIDA_PRELAUNCH_WALLETS lists extra wallets allowed early, beside ELPIDA_ADMIN_ADDRESSES.
// This gates the website only: the factory contracts are permissionless, as they must be.
import { parseAdminAddresses } from './admin-auth.mjs';

/** The launch time in Unix seconds, or null when unset or unreadable. A time needs an explicit zone. */
export function parseLaunchAt(value) {
  const text = String(value ?? '').trim();
  if (!text || !/(Z|[+-]\d{2}:\d{2})$/.test(text)) return null;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

export function prelaunchPolicy(env = {}, now = () => Date.now() / 1000) {
  const launchAt = parseLaunchAt(env.ELPIDA_LAUNCH_AT);
  const early = new Set([...parseAdminAddresses(env.ELPIDA_ADMIN_ADDRESSES), ...parseAdminAddresses(env.ELPIDA_PRELAUNCH_WALLETS)]);
  const open = () => launchAt === null || now() >= launchAt;
  return {
    /** For /api/config: the launch time while it is still ahead, else null. */
    launchAt: () => (open() ? null : launchAt),
    /** Whether `address` may use the launch form now. Never reveals the list itself. */
    allowed: address => {
      if (open()) return true;
      const a = String(address ?? '').trim();
      return /^0x[0-9a-fA-F]{40}$/.test(a) ? early.has(a.toLowerCase()) : early.has(a);
    },
  };
}
