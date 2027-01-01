# X Layer deploy, step by step

Checked 1 January 2027. Every command below was run against a local copy of X Layer (anvil fork, block about 80,061,000) except the public broadcast and the Sourcify submission. Nothing was sent to X Layer.

**Deadline:** both launchpad approvals are dated 27 December 2026 and last 14 days. `deploy` refuses them after **10 January 2027, 00:00 UTC (01:00 in Lagos)**. The plan hashes still match the approvals. Do not edit the plan files: any change voids the approval. The approval check was run for a 5 January deploy and passes. No other plan value has a date in it, and the live checks run again at deploy time.

## Before you start

On 1 January the live `check` failed on two things only:

1. **The treasury Safe does not exist on X Layer yet.** In the Safe app, open the Elpida Treasury, choose "Add another network", pick X Layer, and activate it. The address must stay `0x8bB68257d69c717779B7f5c52DfEDDDb4c31Fd01`. The Safe 1.5.0 contracts it needs are already on X Layer.
2. **The deployer holds no OKB.** Send **0.06 OKB** (about $5.50 at $90 per OKB). The script insists on a balance of 0.05 at the start of each deploy, but this is a floor, not the cost: both deploys together use about 0.0004 OKB (about 4 cents) at 0.02 gwei, and the rest stays in the wallet.

The Safe owner who executes also needs a little OKB (0.001 is plenty). So do the guardian `0xfC08505EfEf934c3fF19d82D189f60f28a0255eB` (without it the emergency stop cannot be sent) and the keeper `0x10299c3Cff25C3e775e91463c5D9c8670483d39F` (it sends the payouts). Both hold none today.

## Order

Two post-quantum steps depend on this deploy, so the order matters:

1. Steps 1 to 3 below: both launchpads deployed, their Safe batches executed, and `verify` all `ok`.
2. Steps 4 and 5: source published and records saved.
3. Step 7: point each factory at the PQ Guardian. **Never before `verify`**, which expects the original guardian wallet.
4. Step 8: deploy `ElpidaPQFairLaunch`. **Never before both launchpads pass `verify`.** It stores both factory addresses for good and reads their OKB price.

The PQ core and the guardian contract themselves do not depend on the launchpads and can be deployed earlier, from the `pq-one` repository (`docs/DEPLOY.md` there). Step 6, the USDC payouts, can happen at any point after step 5.

## Commands (PowerShell, in the Elpida folder)

`0x9c99387c63A5d893D3bDe9c71CF2fe2b1191F08E` is the deployer used on most other chains. Replace it if you use another.

```powershell
git fetch origin; git checkout main; git pull; npm ci
$env:ELPIDA_MAINNET_RPC_URL = "https://rpc.xlayer.tech"
$deployer = "0x9c99387c63A5d893D3bDe9c71CF2fe2b1191F08E"
```

### 1. Check both plans. Every line must say `ok`.

```powershell
node scripts/v2-mainnet-deploy.mjs check --plan deployments/plans/xlayer-mainnet-v23.json --deployer $deployer
node scripts/lowcap-mainnet-deploy.mjs check --plan deployments/plans/xlayer-mainnet-lowcap.json --deployer $deployer
```

### 2. V2.3 launchpad ($20,000 start)

```powershell
node scripts/v2-mainnet-deploy.mjs deploy --plan deployments/plans/xlayer-mainnet-v23.json
```

It asks for the deployer key with a hidden prompt. If it stops partway, run the same command again: finished steps are reused.

In the Safe app on X Layer, open Transaction Builder, load `deployments/xlayer-mainnet-v23-safe-batch.json`, and check that it holds five calls: `setHook`, `configureUsdPricing`, `approveQuote`, `setGuardian`, `setDailyLaunchCap`. Sign with two owners and execute. Then:

```powershell
node scripts/v2-mainnet-deploy.mjs verify --plan deployments/plans/xlayer-mainnet-v23.json
```

### 3. $3K launchpad

```powershell
node scripts/lowcap-mainnet-deploy.mjs deploy --plan deployments/plans/xlayer-mainnet-lowcap.json
```

Load `deployments/xlayer-mainnet-lowcap-safe-batch.json` the same way. It has four calls (no daily cap). Execute, then:

```powershell
node scripts/lowcap-mainnet-deploy.mjs verify --plan deployments/plans/xlayer-mainnet-lowcap.json
```

### 4. Publish the source code

```powershell
node scripts/v2-explorer-verify.mjs --plan deployments/plans/xlayer-mainnet-v23.json
node scripts/v2-explorer-verify.mjs --plan deployments/plans/xlayer-mainnet-lowcap.json
```

X Layer goes through Sourcify, so no API key is needed. Run it from the commit you deployed from. This does not publish on OKX's own explorer; that needs its verification form, by hand.

### 5. Save the records

```powershell
git checkout -b xlayer-records
git add deployments/xlayer-mainnet-v23.json deployments/xlayer-mainnet-v23-safe-batch.json deployments/xlayer-mainnet-lowcap.json deployments/xlayer-mainnet-lowcap-safe-batch.json
git commit -m "X Layer: V2.3 and low-cap launchpads live"
git push -u origin xlayer-records
```

`tests/xlayer-ink-staged.test.mjs` asserts that X Layer is hidden, so it must be updated in the same pull request. Once the records are merged and both servers are updated and restarted, X Layer appears. Alchemy keys already cover it; otherwise set `ELPIDA_RPC_196`.

### 6. USDC trader payouts (not needed for launches)

Until these are deployed, the traders' 50% share waits in the launchpad contracts. Malik approved both on 1 January 2027 (`deployments/approvals/xlayer-mainnet-{v23,lowcap}-usdc-airdrop.json`). Each still needs a passing fork rehearsal against the real record from step 5.

In one terminal: `anvil --fork-url https://rpc.xlayer.tech`. In another:

```powershell
node scripts/v2-usdc-airdrop.mjs rehearse --plan deployments/plans/xlayer-mainnet-v23.json --node http://127.0.0.1:8545
```

Restart anvil (the rehearsal moves its clock to the month's end), then:

```powershell
node scripts/v2-usdc-airdrop.mjs rehearse --plan deployments/plans/xlayer-mainnet-lowcap.json --node http://127.0.0.1:8545
```

Then, with `ELPIDA_MAINNET_RPC_URL` still on X Layer:

```powershell
node scripts/v2-usdc-airdrop.mjs check --plan deployments/plans/xlayer-mainnet-v23.json
node scripts/v2-usdc-airdrop.mjs deploy --plan deployments/plans/xlayer-mainnet-v23.json
node scripts/v2-usdc-airdrop.mjs check --plan deployments/plans/xlayer-mainnet-lowcap.json
node scripts/v2-usdc-airdrop.mjs deploy --plan deployments/plans/xlayer-mainnet-lowcap.json
```

`deploy` asks for the key and for the word `DEPLOY`. It adds the address to the record, so commit the record again. Rerun step 4 to publish the new contracts.

### 7. Hand the emergency stop to the PQ Guardian (optional for the demo)

Only after both `verify` commands passed, and only if `ElpidaPQGuardian` was deployed with `GUARDIAN_BACKUP` set to the current guardian `0xfC08505EfEf934c3fF19d82D189f60f28a0255eB`. Without the backup, that wallet loses its stop button. Its stop is then `pauseAsBackup(factory)` on the guardian contract, no longer `pauseLaunches()` on the factory.

In the Safe's Transaction Builder, add one call per factory (`contracts.factory` in each record), using this ABI and the mainnet `ElpidaPQGuardian` address:

```json
[{"type":"function","name":"setGuardian","inputs":[{"name":"guardian_","type":"address"}],"outputs":[],"stateMutability":"nonpayable"}]
```

It takes effect at once. Running `verify` again afterwards will show `FAIL guardian`; that is expected. To undo it, call `setGuardian` with the old wallet.

### 8. Batch fair launch

Only after both `verify` commands passed. In `pq-one`, follow "Fair launch" in `docs/DEPLOY.md` with `LAUNCHPADS` set to the two factory addresses, V2.3 first. Then, back in this repository:

```powershell
node scripts/pq-config.mjs sync --from <pq-one folder>/deployments --chain 196
node scripts/pq-config.mjs check --chain 196
```

## What the rehearsal covered

- `node scripts/ink-fork.mjs xlayer v23` and `node scripts/ink-fork.mjs xlayer lowcap`: launch, buy, full sell, guardian stop and one USDC payout passed. Starting market caps were $20,017 and $3,000.
- The commands in steps 1 to 3, and the step 6 check and rehearsal, passed with the unedited plans. The Treasury Safe was copied onto the fork from Ethereum and its batch sent by impersonation, so Safe signing itself was not exercised. A test key deployed.
- The step 6 deploy was not run past its approval check, which stopped it while the approval files did not exist yet.
- Step 4 was tested against simulated Sourcify answers only.
