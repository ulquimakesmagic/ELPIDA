// Tokens kept off the public lists (Malik, 7 December 2026: "we haven't launched any token officially and don't want to
// mislead"). A test launch named after Elpida itself would read as an official token on the home page. Hidden tokens
// stay on chain, tradable and reachable at their own token page; they are only left out of the home page, Explore,
// trending and the "Last sale" strip. Entries are `network:address`, address in lower case.
export const HIDDEN_TOKENS = new Set([
  'bnb-mainnet:0x77e9383d14be1ac77298ac2051c9ddf33322ad66', // "Elpida" (ELPIDA), a test launch, not an official token
  'robinhood-mainnet:0x19c335c4ddefa2e7a6a85ced0093d1a71307b80d', // $ELPIDA of 8 Dec 2026, no longer official (16 Dec): relaunch later
]);

/** True when the token at `address` on `network` is kept off the public lists. */
export function isHiddenToken(network, address, hidden = HIDDEN_TOKENS) {
  return !!network && !!address && hidden.has(`${network}:${String(address).toLowerCase()}`);
}
