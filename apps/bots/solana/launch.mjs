// Solana launches from bot wallets (chat bots PR 4; Malik, 21 December 2026: "build on mainnet at once"): Raydium
// LaunchLab with Elpida as the platform, through the launch page's own code (launchlabSetup, launchlabTiers,
// launchlabLaunch in apps/web/launchlab-wallet.mjs). SOL pair, $3K or $20K start, the $10 launch fee in SOL, an optional
// first buy, in one transaction signed by the user's bot wallet. Works wherever the server's Solana network has a
// LaunchLab record (deployments/solana-<cluster>-launchlab.json), the same record the site launches with.
import * as web3 from '@solana/web3.js';
import { registerBrowserModules } from './modules.mjs';

let modulePromise = null;
async function launchlabCode() {
  registerBrowserModules();
  modulePromise ??= import('../../web/launchlab-wallet.mjs');
  return modulePromise;
}

/**
 * The launch code's wallet interface for a bot keypair: net, connection, publicKey and sendInstructions, which
 * simulates, signs with the keypair (and any extra signers, like the new mint) and waits for confirmation.
 */
export function botSolanaWallet({ net, connection, keypair, progress = () => {} }) {
  return {
    net, connection, publicKey: keypair.publicKey, address: keypair.publicKey.toBase58(), onProgress: progress,
    checkWallet() {},
    async sendInstructions(instructions, extraSigners = [], message = 'Sending…') {
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
      const tx = new web3.Transaction({ feePayer: keypair.publicKey, blockhash, lastValidBlockHeight }).add(...instructions);
      const size = tx.serializeMessage().length + 1 + 64 * tx.compileMessage().header.numRequiredSignatures;
      if (size > 1232) throw new Error(`This transaction is too large for Solana (${size} of 1,232 bytes). Shorten the token name and try again. Nothing was sent.`);
      tx.sign(keypair, ...extraSigners);
      const simulated = await connection.simulateTransaction(tx);
      if (simulated.value?.err) throw new Error('The network rejected this launch in a test run, so nothing was sent. Check the wallet\'s SOL balance and try again.');
      progress(message.replace(/ in your wallet/i, '').replace(/^Confirm /, 'Sending '));
      const signature = await connection.sendRawTransaction(tx.serialize(), { preflightCommitment: 'confirmed' });
      progress('Submitted. Waiting for the network to confirm…');
      for (;;) {
        const { value: [status] } = await connection.getSignatureStatuses([signature]);
        if (status?.err) throw Object.assign(new Error('The launch transaction failed on chain.'), { hash: signature });
        if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') return signature;
        if (await connection.getBlockHeight('confirmed') > lastValidBlockHeight) throw new Error('The transaction expired before it was confirmed. Nothing was spent; try again.');
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    },
  };
}

/** Whether this server can launch on Solana: a LaunchLab record and a connection. */
export const solanaLaunchReady = (net, connection) => !!(net?.launchlab?.platformId && connection);

/**
 * The tiers on offer now: [{ id, label, startUsd, graduationUsd, feeLamports, feeUsd }], sized at the current SOL
 * price. Throws a plain error when the price or the platform cannot be read.
 */
export async function solanaLaunchTiers({ net, connection }) {
  const code = await launchlabCode();
  const w = { net, connection };
  const s = await code.launchlabSetup(w, web3);
  if (!s) throw new Error(`Solana launches are not set up on ${net.name} yet.`);
  const price = await code.launchlabPrice(w, web3);
  if (price.status !== 'fresh') throw new Error('There is no fresh SOL price right now. Try again in a minute. Nothing was sent.');
  // The trading fee as the platform and Raydium's config set it (not a fixed number), for the review.
  const tradeFeeBps = code.feeBpsOf(s.rates), raydiumBps = code.feeBpsOf({ protocolFeeRate: s.rates.protocolFeeRate, platformFeeRate: 0n, creatorFeeRate: 0n });
  return code.launchlabTiers(s, price.usd).filter(t => !t.problems?.length).map(t => ({ id: t.id, label: t.label, startUsd: t.startUsd, graduationUsd: t.graduationUsd, feeLamports: t.launchFeeLamports ?? 0n, feeUsd: t.launchFeeUsd, tradeFeeBps, raydiumBps }));
}

/**
 * Launches with the launch page's code. `body`: { name, symbol, tier, firstBuy (SOL, decimal string) }.
 * `publishMetadata(details)` stages the token details and returns { uri, storage }. Returns { hash, token }.
 */
export async function executeSolanaLaunch({ net, connection, keypair, body, publishMetadata, progress = () => {} }) {
  const code = await launchlabCode();
  const w = botSolanaWallet({ net, connection, keypair, progress });
  const result = await code.launchlabLaunch(w, web3, { name: body.name, symbol: body.symbol, tier: body.tier, pair: 'native', firstBuy: body.firstBuy }, { publishMetadata });
  return { hash: result.hash, token: result.token };
}
