# Elpida stock pair approvals | 13 December 2026

Four unsigned [Safe Transaction Builder](https://help.safe.global/articles/4180673514-transaction-builder) batches cover the standard ($20K) and low-cap ($3K) launchpads. Use each file separately on its named network. The treasuries have the same address on both chains and independent state and nonces. Each currently requires 2 of 3 owners.

## Before signing

1. Check the network and treasury below. Review the deployed factory address against its deployment record and compare the token and feed addresses with the provider and Chainlink. Approval is permanent under the current factories. A token cannot be approved twice or switched to another feed.
2. Confirm the price feeds have resumed during the next US trading session. The Sunday sample was within the four-day limit but older than the directory heartbeat of 24 hours. Check that neither a fixed approval nor a feed is already set and no duplicate proposal is pending.
3. Import one JSON into Transaction Builder. Check the file hash, chain, target, count, selector and arguments. Each inner call is approvePricedQuote(address,address,uint256), selector 0x1e3e1511, with the listed token and proxy in order, maxAge 345600 seconds, and value 0. There are no token allowances or transfers. Execution uses network gas.
4. Simulate again before signing. Stop for a changed checksum, unexpected call, stale feed or failed simulation. If a pair has since been approved, regenerate the batch from the updated operator panel. An already-approved entry can revert the whole batch.
5. Collect the second confirmation and execute. After execution confirm quoteFeeds(asset) matches the table and quoteVirtual(asset) is positive on that factory. Wait for the stock list release and its five-minute API cache, then refresh Launch Studio on each network and tier. Signing alone does not execute the approvals.

## What was checked

On local forks each new stock passed launch, buy, full sale, graduation and post-graduation trades on both tiers. The rehearsal borrowed tokens locally and did not test obtaining the stock through a live swap. The complete batches were simulated by read-only Safe simulateAndRevert calls using the [canonical MultiSendCallOnly deployment](https://github.com/safe-global/safe-deployments/blob/main/src/assets/v1.4.1/multi_send_call_only.json). These checks do not constitute issuer permission, a market liquidity guarantee or a live transaction. See docs/evidence/stock-approvals-2026-12-13.json in the repository.

## Base · chain 8453

Treasury `0x8bB68257d69c717779B7f5c52DfEDDDb4c31Fd01`. [Issuer listing](https://www.base.org/markets/stocks) and [Chainlink directory](https://reference-data-directory.vercel.app/feeds-ethereum-mainnet-base-1.json).

| File | Factory | Inner calls | Simulation block |
|---|---|---:|---:|
| base-v23.json | `0xF8E6aF46a5c602F74B90f5977D7587Ce827e1B70` | 8 | 69792081 |
| base-lowcap.json | `0x694631dE465d25A8e7934A030529Dd66f90E5B60` | 8 | 69792081 |

| Order | Asset | Token | Chainlink proxy |
|---:|---|---|---|
| 1 | [AMDc](https://www.base.org/markets/stocks/amdc) | `0xB2000000000000000000000d8Ce462E99ee7A47B` | `0xCF5fc199F6Fd382c06268Eb68205C134E533baF1` |
| 2 | [ANTc](https://www.base.org/markets/stocks/antc) | `0xb20000000000000000000016e38FD364d271Ba28` | `0xeEDc7412E991a3F2BD693eb2aC7fB0F27d4660dA` |
| 3 | [CRCLc](https://www.base.org/markets/stocks/crclc) | `0xB20000000000000000000019f6E7C675b73C2e4D` | `0x0231cF2635D1E17bB5c2462cc7504Ba1fBd61f33` |
| 4 | [INTCc](https://www.base.org/markets/stocks/intcc) | `0xB2000000000000000000004AFF16039bA04bdFBc` | `0xAB657C39bac0D5886250D70849e2E3E008F2EECB` |
| 5 | [NFLXc](https://www.base.org/markets/stocks/nflxc) | `0xb20000000000000000000058B8c947e44011dFE6` | `0x47B87f45bD4b579c39384BfDEc9B22aF43946E23` |
| 6 | [NOWc](https://www.base.org/markets/stocks/nowc) | `0xB20000000000000000000082Cd2C7801305808Df` | `0x5DC18AD2c67B136f56B17352fFEC2B7685691269` |
| 7 | [ORCLc](https://www.base.org/markets/stocks/orclc) | `0xb200000000000000000000347AFbA223D7B6b63C` | `0xA38eE6B67F266FdAcAcf7555226C792c75104687` |
| 8 | [PLTRc](https://www.base.org/markets/stocks/pltrc) | `0xb2000000000000000000007d16372840dF4dAbbe` | `0xe4A7ae370fbaed5B05F9bA1af56D2B5E10c8A0a5` |

### SHA-256

- base-v23.json `1308cddf9afc369a7dcc70d1a0e1821feab113ca3fe389452dc2eec4cf6b4a6d`
- base-lowcap.json `abdd1783fe73563d90ee42dc35a0c45d56f639483c665d67b69e3fe261edc847`

## Robinhood Chain · chain 4663

Treasury `0x8bB68257d69c717779B7f5c52DfEDDDb4c31Fd01`. [Issuer listing](https://api.robinhood.com/rhj/assets) and [Chainlink directory](https://reference-data-directory.vercel.app/feeds-robinhood-mainnet.json).

| File | Factory | Inner calls | Simulation block |
|---|---|---:|---:|
| robinhood-v23.json | `0x29f0D2A8F2DD5B2dF872222f10bE35D6B27aFD71` | 3 | 136934071 |
| robinhood-lowcap.json | `0x84B5af2d2fa874833838Ad0BF7bAEaDA075A129A` | 3 | 136934071 |

| Order | Asset | Token | Chainlink proxy |
|---:|---|---|---|
| 1 | [DELL](https://api.robinhood.com/rhj/assets) | `0x941AE714EC6D8130c7B75d67160Ca08f1e7d11Dd` | `0x1C6c8cADBe02E19129c39dDB92281cE4c0bf206b` |
| 2 | [SGOV](https://api.robinhood.com/rhj/assets) | `0x92FD66527192E3e61d4DDd13322Aa222DE86F9B5` | `0xa0DF4ee0fFf975306345875E3548Fcc519577A11` |
| 3 | [USAR](https://api.robinhood.com/rhj/assets) | `0xd917B029C761D264c6A312BBbcDA868658eF86a6` | `0xA994d3684e8400A6c8078226925779FdeE682DD9` |

### SHA-256

- robinhood-v23.json `b6c839c07955ffaec4a37b7d7cd43174c0a92175fb08bf3da9eaace8869011d6`
- robinhood-lowcap.json `a48a9364d6090c31d002be8c093da9a2c61ec54d7abcde0b9cfe607aa5201bf9`
