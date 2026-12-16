// Elpida's own official tokens (Malik, 8 December 2026). Plain module: the browser loads it with the web app and the
// server (home page cards) imports it through discovery.mjs.
// They are pinned to the top of Explore and carry a verification checkmark on their cards and token page, so buyers can
// tell the real $ELPIDA from copies. Entries are `network:address`, address in lower case.
// 16 December 2026 (Malik): the 8 December $ELPIDA launch on Robinhood Chain is no longer official; Elpida relaunches
// properly once development is complete. No official token until then (it is hidden: packages/core/hidden-tokens.mjs).
export const OFFICIAL_TOKENS = new Set([]);
export const OFFICIAL_LABEL = 'Official Elpida token';

/** True when the token at `address` on `network` is an official Elpida token. */
export function isOfficialToken(network, address, official = OFFICIAL_TOKENS) {
  return !!network && !!address && official.has(`${network}:${String(address).toLowerCase()}`);
}
