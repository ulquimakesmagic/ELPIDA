#!/usr/bin/env node
// Checks each network's RPC the way the chat bots read it (Malik, 21 Dec 2026: the bot's home card said "6 networks did
// not answer"). Run on the server, in the Elpida folder, with the server's settings:
//
//   node --env-file=.env scripts/bot-rpc-check.mjs
//
// For every network the server serves it prints whether the RPC answered, how fast, and whether it is a private RPC
// (ELPIDA_RPC_<chain id>, or SOLANA_RPC_URL for Solana) or the public fallback. Only the RPC's host is printed, never
// its path or query, which can hold an API key. Reads one block number per network; sends nothing.
import { Network } from 'ethers';
import { Connection } from '@solana/web3.js';
import { evm, evmNetworks } from '../apps/api/evm-networks.mjs';
import { RotatingRpcProvider } from '../apps/api/rotating-provider.mjs';
import { hasPrivateRpc, serverRpcUrl, serverRpcUrls } from '../packages/core/mainnets.mjs';
import { solanaRpcList, rpcHost } from '../packages/solana/rpc-config.mjs';
import { rpcErrorKind } from '../apps/bots/core/engine.mjs';

const TIMEOUT_MS = 10_000;
const timed = async read => {
  const t = Date.now();
  try { await Promise.race([read(), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS).unref())]); return { ok: true, ms: Date.now() - t }; }
  catch (e) { return { ok: false, ms: Date.now() - t, kind: rpcErrorKind(e) }; }
};

console.log(`Mode: ${evm.mode} (ELPIDA_MODE=${process.env.ELPIDA_MODE ?? 'not set'}), ${evmNetworks.length} EVM networks.`);
let bad = 0;
const lines = await Promise.all(evmNetworks.map(async net => {
  const own = hasPrivateRpc(net, process.env);
  const provider = new RotatingRpcProvider(net, process.env, Network.from(net.chainId), { staticNetwork: Network.from(net.chainId), batchMaxCount: 1 });
  const r = await timed(() => provider.getBlockNumber());
  provider.destroy();
  if (!r.ok) bad++;
  const where = `${rpcHost(serverRpcUrl(net, process.env)) ?? 'no RPC'}${own ? `, private (${serverRpcUrls(net, process.env).length} URL(s) from ELPIDA_RPC_${net.chainId} and ALCHEMY_API_KEYS, public last)` : `, public fallback (set ALCHEMY_API_KEYS or ELPIDA_RPC_${net.chainId} for a private one)`}`;
  return `${r.ok ? 'OK    ' : 'FAILED'} ${net.name} (${net.chainId}): ${r.ok ? `${r.ms} ms` : r.kind} via ${where}`;
}));
for (const l of lines) console.log(l);

const { urls, invalid } = solanaRpcList(process.env);
if (urls.length) {
  const r = await timed(() => new Connection(urls[0], 'confirmed').getSlot());
  if (!r.ok) bad++;
  console.log(`${r.ok ? 'OK    ' : 'FAILED'} Solana: ${r.ok ? `${r.ms} ms` : r.kind} via ${rpcHost(urls[0])} (SOLANA_RPC_URL, ${urls.length} URL(s)${invalid ? `, ${invalid} refused as invalid` : ''})`);
} else console.log(`Solana: no SOLANA_RPC_URL set${invalid ? ` (${invalid} refused as invalid)` : ''}; the bot uses the server's Solana connection, if any.`);
console.log(bad ? `${bad} network(s) failed. Set a working private RPC for each (see .env.example), restart Elpida, and run this again.` : 'Every RPC answered.');
process.exit(bad ? 1 : 0);
