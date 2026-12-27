// Chains Hardhat does not know (7 December 2026): without a hardfork history a fork of them refuses every contract call
// ("No known hardfork for execution on historical block"), so the USDC distributor's fork rehearsal
// (scripts/v2-usdc-airdrop.mjs rehearse) failed on BNB and Robinhood. Elpida's contracts target cancun, which these
// chains run, so a fork executes every historical block with cancun rules. Only `hardhat node --fork` of these chain ids
// uses this; the local test networks below are unchanged.
const cancunFork = name => ({ name, chainType: 'generic', hardforkHistory: { cancun: { blockNumber: 0 } } });

export default {
  chainDescriptors: {
    56: cancunFork('BNB Chain'),
    999: cancunFork('HyperEVM'),
    4663: cancunFork('Robinhood Chain'),
    99901: cancunFork('Elysium'),
    // X Layer and Ink (27 Dec 2026): OP Stack chains, staged for V2.3 and the low-cap launchpad.
    196: cancunFork('X Layer'),
    57073: cancunFork('Ink'),
  },
  networks: {
    localTest: {
      type: 'edr-simulated',
      chainType: 'l1',
      hardfork: 'shanghai',
      throwOnTransactionFailures: false,
    },
    // Model 11 prototype only: Uniswap v4 needs cancun (transient storage). Everything deployed today stays on shanghai.
    localCancun: {
      type: 'edr-simulated',
      chainType: 'l1',
      hardfork: 'cancun',
      throwOnTransactionFailures: false,
    },
  },
};
