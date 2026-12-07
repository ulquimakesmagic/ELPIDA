# Elpida

A multichain token launchpad, built on BNB Smart Chain (BSC) and compatible with other EVM networks. Every token trades in one Uniswap v4 pool from its first trade, with the liquidity locked for good, and every trading fee is split 50% to traders (a monthly USDC airdrop), 30% to the creator and 20% to Elpida.

- App: https://elpida.fun (BNB Chain: https://elpida.fun/#/?chain=bnb-mainnet)
- X: https://x.com/elpidadotfun · Telegram: https://t.me/elpidadotfun
- Status: live on mainnet. The contracts are source-verified on the block explorers but have not been independently audited.

## Technology Stack
- **Blockchain:** BNB Smart Chain, plus Base, Ethereum, Robinhood Chain, HyperEVM and Elysium (all EVM)
- **Smart contracts:** Solidity 0.8.26 (Cancun), Uniswap v4 hooks
- **Frontend:** vanilla ES modules with ethers.js (no framework)
- **Backend:** Node.js API and per-chain indexers (SQLite)
- **Development tools:** Hardhat, solc, anvil (fork rehearsals), Node test runner

## Supported Networks
- BNB Smart Chain Mainnet (Chain ID 56)
- Base (Chain ID 8453)
- Ethereum Mainnet (Chain ID 1)
- Robinhood Chain (Chain ID 4663)
- HyperEVM (Chain ID 999)
- Elysium (Chain ID 99901)

## Contract Addresses

BNB Smart Chain Mainnet (56). The full list is in [`bsc.address`](bsc.address) and in `deployments/bnb-mainnet-*.json`.

| Contract | $20K start launchpad (V2.3) | $3K start launchpad |
|---|---|---|
| Factory | `0x30c8C1f345f68C3b48efEe450FA916F6CE6340a7` | `0x84B5af2d2fa874833838Ad0BF7bAEaDA075A129A` |
| Uniswap v4 hook | `0xC477cda5ca95D1Db781AdFa3bF6cE44D861128cC` | `0x27035B8a2b3B4Cb95b39f2fAcad69c894156a8CC` |
| Router | `0xDD7620485af435D6f276c99011D03309a04EC95B` | `0x6BcF848322FA77a37582283f48b09c2D06565Af9` |
| USDC trader airdrop | `0x63Cb3BCbDB6F00302EaD64Bd8D17A614FfBBD4B9` | `0x57ea1102545D4411214B21d8d6E8C952D7b11622` |

Other networks: `deployments/<network>-mainnet-v23.json` and `deployments/<network>-mainnet-lowcap.json`.

## Features
- **Locked liquidity from launch:** each token trades in a single Uniswap v4 pool behind Elpida's hook. There is no migration step and no liquidity anyone can withdraw.
- **Fees back to traders:** 50% of every trading fee funds a monthly USDC airdrop to traders, 30% goes to the creator and 20% to Elpida.
- **Two starting market caps:** $3K (graduating at $30K) or $20K (graduating at $100K), with a trading fee the creator fixes at launch.
- **Pairs:** the chain's native coin, USDC or approved tokenized stocks.
- **Launch protection:** an anti-snipe fee for the first minute, with the surplus added to the locked liquidity.

## Engineering notes

The sections below date from the V1 engineering starter and describe the repository's history and local development.

## Agreed product requirements
- Wallet connection and funds are **per chain**. A connected wallet signs each chain's launch and trade; no platform-wide USDC cash account or bridge is planned.
- $10 token creation fee to protocol, calculated from a verified native USD feed at execution; optional 10 USDC payment on configured EVM networks.
- Mandatory developer first buy of any **valid positive** amount, atomic with launch, at the 1.25% base fee and with no cap. The creator's launch buy and live holding are shown publicly.
- Virtual curve first, then locked liquidity funded by accumulated trades; no separate liquidity deposit.
- Native-asset pairing by default, or an approved paired token / tokenized stock; creation-fee payment is independent of the pair.
- 1.25% eligible trade fee; 50% protocol, 50% creator reward allocation. During the first 60 seconds the fee starts at 90% and decays to 1.25%; the surplus is locked into graduation liquidity.
- Curve from $5,000 to $50,000 FDV on every chain ($50 to $500 on testnets), then permanently locked DEX liquidity.
- Token metadata is fixed in the launch transaction and cannot be edited afterwards.
- Creator reward recipients: wallets, verified X/social identities and domains.
- Holder rewards: creator-configurable minimum holdings, automatic accumulation and automatic batch distribution.
- Optional reward conversion into supported tokens or eligible tokenized stocks at configured thresholds.
- Optional custom quote pairs including other launchpad tokens and permitted tokenized stocks.
- Solana-only branded vanity mint suffix (not chosen yet).

## Compile and test locally
```bash
npm ci --ignore-scripts
npm run compile
npm test
```
`npm run test:gate` is the result a reviewer can trust: it reads the TAP stream and fails on any skip that is not a missing toolchain, so a run where the Solana validator is absent cannot report success. Compilation is cached in `cache/solc` (content-addressed; `ELPIDA_SOLC_CACHE=0` forces a clean build), and `tests/claims.test.mjs` asserts the documented line counts, curve constants, registry entries and the CSP promise. See [assurance gates](docs/ASSURANCE_GATES.md).

`npm run compile` uses pinned Solidity 0.8.24 with optimization and the Shanghai EVM target, writing ABI and bytecode artifacts under `artifacts/`.
The compiler's `tmp` helper is overridden to version 0.2.7 to address temporary-file path vulnerabilities without changing the compiler version.

`npm test` runs the reference economics tests and deploys the EVM contracts to an in-memory Hardhat chain. Contract tests cover atomic launch and rollback, trade quotes and slippage, fee allocation and withdrawals, failed quote transfers, invalid trades, and reserve/inventory invariants across mixed trades. No wallet, RPC endpoint, or real funds are needed. Hardhat and the test quote token are development tools only. Use Node.js 22.13 or later on a supported even-numbered release (this setup was tested on Node.js 24).

Solana program tests (`npm run test:solana`) start a throwaway `solana-test-validator`, deploy the compiled program with the same code as `npm run solana:deploy`, and check launch, trading, fee payout and invariants. They are skipped when the Solana CLI is not installed (for example on plain Windows).

For the dependency-free reference-math checks alone, run `npm run test:math`. For contract tests alone, run `npm run test:evm`. These checks are not an audit, fuzz campaign, or verification of any target chain's deployed assets.

## Layout
- `apps/web`: responsive launchpad UI with local demo accounts and browser-wallet testnet mode (Base Sepolia, Ethereum Sepolia, BNB Chain Testnet, Robinhood Chain Testnet with MetaMask-style wallets; Solana Devnet with Phantom, Solflare or Backpack). Create a token lets you pick the chain.
- `apps/api`: loopback-only development server and isolated local chain
- `contracts/evm/src`: experimental Solidity token, native-priced factories (`ElpidaBetaFactory`, `ElpidaDexFactory`) and curves; earlier USDC-priced prototypes are kept for reference only
- `contracts/evm/testnet`: labelled test assets; local mock USDC enables fee-payment tests, with official test USDC addresses used for public previews
- `config/native-pricing.json`: legacy pricing only; new EVM fees use `packages/core/usd-oracles.mjs` and on-chain validation
- `contracts/solana`: Anchor locked-pool program, its compiled `build/elpida_launchpad.so` and build notes
- `packages/core`: BigInt reference economics and the testnet registry (`networks.mjs`)
- `packages/solana`: shared Solana client (instructions, account layouts, quote math) and RPC deploy helpers
- `tests`: Node unit tests
- `scripts`: Solidity compilation tooling, `solana-deploy.mjs` (`npm run solana:deploy`) and `native-pricing.mjs` (apply the pricing file)
- `db`: draft PostgreSQL schema
- `docs`: network matrix and security blockers

## Next engineering steps
1. Extend EVM tests with adversarial tokens, reentrancy and fuzz/property coverage; add Foundry tooling for deeper invariant campaigns.
2. Add Solana token metadata (Metaplex/Token-2022) and the branded mint suffix generator; harden the program (fuzzing, audit) and plan its upgrade authority.
3. Implement reward allocation, holder epoch and auto-distribution contracts.
4. Implement verified identity attestations and recovery.
5. Integrate direct DEX pools and reviewed permanent lockers on each supported chain.
6. Extend the localhost UI and testnet flows with persistent indexing, chain deployments, audits and staged rollout.

## Try the launchpad

Run `npm run dev` from this repository (in Windows PowerShell use `npm.cmd run dev`, or double-click `start-elpida.cmd` in the ELPIDA folder) and open http://localhost:3000. Local demo accounts can launch, buy, sell and distribute creator fees without a wallet. The network menu also connects your browser wallet to Base Sepolia, Ethereum Sepolia, BNB Chain Testnet or Robinhood Chain Testnet to deploy and use a testnet launchpad, or Phantom/Solflare to Solana Devnet after a one-time `npm run solana:deploy`. See [localhost and testnet instructions](docs/LOCALHOST_AND_TESTNET.md) for faucets and setup.

Do not use real assets with this code.

For official test USDC and a protected Circle test-wallet helper that supplies test ETH and USDC to your browser wallet, see [Circle test funding setup](docs/CIRCLE_TEST_FUNDING.md).
