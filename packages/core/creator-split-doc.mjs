// A Raydium LaunchLab token's creator split (Malik, 16 December 2026: "allocation is only available on creator wallets
// and not the rest on sol"). The creator's 30% of Elpida's fee can go to up to 8 recipients: Solana wallets, X accounts,
// websites and GitHub accounts or repositories, in basis points that total 10,000.
//
// The split is written into the token's metadata JSON (`creatorSplit`) before the launch. The launch transaction stores
// that JSON's IPFS address (a hash of its bytes) in the token's metadata on chain, so the split is fixed for good at
// launch: the keeper reads it back, checks the bytes against the hash, and pays by it. A token without a split pays its
// creator wallet 100%, as before.
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const X_HANDLE = /^[a-z0-9_]{1,15}$/;
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const GITHUB_OWNER = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/, GITHUB_REPO = /^[a-z0-9._-]{1,100}$/;
export const SPLIT_VERSION = 1;
export const MAX_SPLIT_ROWS = 8;

const validTarget = (kind, t) => kind === 'wallet' ? BASE58.test(t)
  : kind === 'x' ? X_HANDLE.test(t)
    : kind === 'domain' ? DOMAIN.test(t)
      : kind === 'github' ? (() => { const [o, r, ...more] = t.split('/'); return !more.length && GITHUB_OWNER.test(o) && (r === undefined || (GITHUB_REPO.test(r) && !/^\.+$/.test(r))); })()
        : false;

/**
 * A creator split, checked: `{ version: 1, rows: [{ kind, target, bps }] }` with 1–8 rows of known kinds, valid
 * targets (lower case except wallets), no duplicates, each above zero and all totalling 10,000. Throws otherwise.
 */
export function checkedSplit(input) {
  if (!input || typeof input !== 'object' || input.version !== SPLIT_VERSION || !Array.isArray(input.rows)) throw new Error('Invalid creator split.');
  if (!input.rows.length || input.rows.length > MAX_SPLIT_ROWS) throw new Error(`A creator split has 1 to ${MAX_SPLIT_ROWS} recipients.`);
  const seen = new Set();
  const rows = input.rows.map(r => {
    const kind = String(r?.kind ?? ''), target = String(r?.target ?? '');
    const bps = Number(r?.bps);
    if (!['wallet', 'x', 'domain', 'github'].includes(kind) || !validTarget(kind, target)) throw new Error('A creator split recipient is not a valid wallet, X account, website or GitHub account.');
    if (!Number.isInteger(bps) || bps <= 0 || bps > 10_000) throw new Error('Each creator split share must be above zero.');
    const key = `${kind}:${kind === 'wallet' ? target : target.toLowerCase()}`;
    if (seen.has(key)) throw new Error('Each creator split recipient can appear only once.');
    seen.add(key);
    return { kind, target, bps };
  });
  if (rows.reduce((n, r) => n + r.bps, 0) !== 10_000) throw new Error('A creator split must total 100%.');
  return { version: SPLIT_VERSION, rows };
}

/** The launch form's recipients ({ kind, target, bps }, normalized) as a split; an empty first wallet is the creator. */
export function splitFromRecipients(recipients, creator) {
  return checkedSplit({ version: SPLIT_VERSION, rows: (recipients ?? []).map((r, i) => ({ kind: r.kind, target: r.kind === 'wallet' && !r.target && i === 0 ? String(creator ?? '') : r.target, bps: r.bps })) });
}

/** The split a token without one pays by: its creator wallet, 100%. */
export const creatorOnly = creator => ({ version: SPLIT_VERSION, rows: [{ kind: 'wallet', target: String(creator), bps: 10_000 }] });

/** True when a split is just one wallet (nothing to show beyond the creator card). */
export const singleWallet = split => split.rows.length === 1 && split.rows[0].kind === 'wallet';

// Share fees with holders on Solana (Malik, 17 and 21 December 2026): instead of a split, the creator's 30% goes to the
// token's holders, paid in USDC (preselected) or SOL. The settings sit in the same metadata JSON (`holderRewards`), so
// they are fixed at launch like a split; a token has one or the other.
export const HOLDER_REWARDS_VERSION = 1;
export const HOLDER_PAYOUT_ASSETS = Object.freeze(['USDC', 'SOL']);
/**
 * Holder rewards, checked: `{ version: 1, asset: 'USDC' | 'SOL', thresholdUsd, minimumHoldingUsd, minimumHolding }`.
 * `thresholdUsd` (0.01–1,000,000): creator fees, in dollars at the time, that gather before a round. `minimumHoldingUsd`
 * (0–100,000) and `minimumHolding` (whole tokens, 0–1e15): a wallet must hold both to be paid. Throws otherwise.
 */
export function checkedHolderRewards(input) {
  if (!input || typeof input !== 'object' || input.version !== HOLDER_REWARDS_VERSION) throw new Error('Invalid holder rewards.');
  const asset = String(input.asset ?? '');
  if (!HOLDER_PAYOUT_ASSETS.includes(asset)) throw new Error('Holders are paid in USDC or SOL.');
  const num = (v, min, max, what) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${what} must be between ${min} and ${max}.`);
    return Math.round(n * 1e6) / 1e6;
  };
  return { version: HOLDER_REWARDS_VERSION, asset, thresholdUsd: num(input.thresholdUsd, 0.01, 1_000_000, 'The distribution threshold'),
    minimumHoldingUsd: num(input.minimumHoldingUsd ?? 0, 0, 100_000, 'The minimum holding value'), minimumHolding: num(input.minimumHolding ?? 0, 0, 1e15, 'The minimum token holding') };
}
