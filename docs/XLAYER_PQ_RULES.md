# What Elpida's contracts allow the post-quantum layer to do

Read from the V2.3 and $3K launchpad contracts on 1 January 2027, then tested on a local fork of X Layer. No audited contract changes are needed for anything below.

## PQ Guardian: go

- `pauseLaunches()` accepts the treasury Safe or the one address stored as `guardian`. A contract works as guardian; this was tested on both factories.
- Pausing stops **new launches only**. Trading, fees and existing pools carry on. Only the Safe can resume.
- `setGuardian` is Safe-only, and there is **one guardian slot per factory**. Appointing the PQ contract removes Malik's guardian wallet. Let `ElpidaPQGuardian` accept either a valid ML-DSA signature or a call from that wallet, so no stop is lost.
- V2.3 and the $3K launchpad each need their own `setGuardian` call. One PQ contract can serve both, because the signed message names the factory.
- Appoint it after the deploy script's `verify`. That check expects the plan's guardian, so a later rerun will report a mismatch.

## Quantum Mode launches: go

- `launch` works when the caller is a contract. The caller receives the first-buy tokens and the refund of any excess OKB, so the account needs a payable `receive()`.
- `reward` becomes the creator vault for good. Fees are sent there as plain OKB (or the pair's token), and anyone may trigger the payout.

## Batch fair launch: go, with a small cap

The pooled buy has to be the launch's own first buy.

| | V2.3 ($20K start) | $3K launchpad |
| --- | --- | --- |
| Most a first buy may receive | 3% of supply | 3% of supply |
| What that costs at OKB = $90.59, 1.25% fee included | 6.88 OKB, about $623 | 1.03 OKB, about $94 |
| Anything over the limit | the whole launch reverts | the whole launch reverts |

- A second buy through the router in the launch transaction pays the **90% anti-snipe fee**. In the test it received about 10% of the tokens the same money bought a minute later. Splitting a larger pool this way is not viable.
- Buying the rest after 60 seconds avoids that fee, but other traders can buy in between, so "one price for everyone" would no longer be true.

Rules for `ElpidaPQFairLaunch`:

1. Work out the spend at `finalize()` from `quoteVirtual(address(0))`, since the cap in OKB moves with the price: net = vQ x 3% / (vT - 3%), with vT 1.25 (V2.3) or 1.1111 ($3K) of supply, then divide by (1 - fee). This lands just under the cap.
2. If deposits exceed that, fill everyone pro rata and refund the rest.
3. Fund the launch fee (about $10 in OKB) separately, and say who pays it.
4. `launch` reverts while paused, past the daily cap, or when the OKB price is over 24 hours old. Add a refund that opens if nobody can finalize by a deadline.
5. The factory records the round contract as the launcher. Pass the creator's account as `reward` so the fees reach it.

**Copy limit:** creating a PQ account is free, so "one allocation per PQ identity" does not stop one person from opening many accounts. Do not call it sybil-proof.
