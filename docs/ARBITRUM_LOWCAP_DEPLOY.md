# Arbitrum $3K launchpad, step by step

Prepared 2 January 2027. The $20K launchpad (V2.3) is already on Arbitrum One; this adds the $3K start beside it, on the
same terms as the other chains: $3,000 start, $30,000 graduation, 50% traders / 30% creator / 20% treasury, and a $10 launch
fee the treasury Safe can change or turn off later. **Nothing has been deployed and no approval file exists yet.**

Plan: `deployments/plans/arbitrum-mainnet-lowcap.json`, SHA-256
`28f5e5b2dbf3631aaea4fefd1268eed6f3c7fc9b20c13c6ac07c2acdefe5348d`. Any edit to that file changes the hash and needs a new approval.

## Before you start

1. **Approval.** `deploy` refuses to run without `deployments/approvals/arbitrum-mainnet-lowcap-28f5e5b2dbf3631a.json`. It lasts 14 days.
2. **A new deployer wallet with 0.004 ETH on Arbitrum One.** Do not reuse `0x9c99…F08E`. The script asks for at least 0.003 ETH
   to be held, which is a floor, not the cost: see [Cost](#cost). The wallet has no role in the contracts afterwards.
3. **Gas for the others, on Arbitrum One:** the Safe owner who executes, and the guardian `0xfC08505EfEf934c3fF19d82D189f60f28a0255eB`
   (it holds none, so it could not stop launches). 0.0005 ETH each is plenty. The keeper's 0.002 ETH is a step of the V2.3 return.

## Commands (PowerShell, in the Elpida folder)

```powershell
git fetch origin; git checkout main; git pull; npm ci
$env:ELPIDA_MAINNET_RPC_URL = "https://arb1.arbitrum.io/rpc"
$plan = "deployments/plans/arbitrum-mainnet-lowcap.json"
```

1. Check. Every line must say `ok`.

   ```powershell
   node scripts/lowcap-mainnet-deploy.mjs check --plan $plan --deployer <new deployer address>
   ```

2. Deploy. It asks for the deployer key with a hidden prompt. If it stops partway, run it again: finished steps are reused.

   ```powershell
   node scripts/lowcap-mainnet-deploy.mjs deploy --plan $plan
   ```

3. In the Safe app on Arbitrum One, load `deployments/arbitrum-mainnet-lowcap-safe-batch.json` in Transaction Builder. It must
   hold four calls: `setHook`, `configureUsdPricing`, `approveQuote`, `setGuardian`. Sign with two owners and execute.

4. Verify. Every line must say `ok`; the record becomes `ready`.

   ```powershell
   node scripts/lowcap-mainnet-deploy.mjs verify --plan $plan
   ```

5. Publish the source (needs `ETHERSCAN_API_KEY`): `node scripts/v2-explorer-verify.mjs --plan $plan`

6. Put `deployments/arbitrum-mainnet-lowcap.json` and its Safe batch in a pull request. The $3K start appears on Arbitrum once
   that is merged and the server restarted, and only if Arbitrum itself is switched on. Then launch, buy and sell one small
   token before announcing it.

The USDC trader-payout contract (`scripts/v2-usdc-airdrop.mjs`) is a separate, later deployment with its own approval. Until
then the traders' share waits in the launchpad's airdrop contract. Launches and trading do not need it.

## Cost

About 10.5 million gas in total: live estimates on 2 January 2027 of 0.17, 3.47, 1.53 and 1.07 million for four contracts, and
about 4.2 million for the hook (its V2.3 twin used 4.0 million). At Arbitrum's 0.02 gwei that is about **0.0002 ETH, or 35 cents**
at $1,562 per ETH. The five V2.3 contracts cost 0.0002 ETH on 27 November. The rest of the 0.004 ETH stays in the deployer wallet.

## What was checked

- `check` against live Arbitrum: everything passes except the deployer's balance, because no funded wallet was given.
- `node scripts/ink-fork.mjs arbitrum lowcap`, a full rehearsal on a local copy of Arbitrum: deploy, wiring, a launch at $3,002,
  a buy and a full sell (97.5% back after two 1.25% fees), the guardian stop, and one USDC payout. It used a test Safe and test
  wallets, so signing with the real Safe was not exercised.
- The Chainlink ETH/USD feed's longest gap in its last 301 updates (9 hours) was 22 minutes. Launches pause if it is over an hour old,
  as on the $20K launchpad.
