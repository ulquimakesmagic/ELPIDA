#!/usr/bin/env node
// Which of Elpida's EVM mainnets can be paid from Solana USDC through Relay right now (apps/web/solana-cash.mjs).
// Read-only: it asks Relay for its chain list and one quote per chain, and signs and sends nothing.
//
//   node scripts/check-solana-cash.mjs [solanaAddress] [evmAddress] [amount]
//
// The addresses only shape the quote (Relay may refuse a wallet without USDC; that still proves the route exists).
// `amount` is the coin to receive on each chain, default 0.002.
// With RELAY_API_KEY set (node --env-file=.env …) the quotes come from Relay's new endpoint, as on the live site, and each
// is run through the site's own checks. The key is never printed.
import { parseEther, formatEther } from 'ethers';
import { EVM_MAINNETS } from '../packages/core/mainnets.mjs';
import { relayJson, relayChain, relayAddresses, cashInRequest, checkCashIn, SOLANA_RELAY_ID } from '../apps/web/solana-cash.mjs';
import { RelayClient } from '../apps/bots/core/relay.mjs';

const [solana = 'DRpbCBMxVnDK7maPM5tGv6MvB3v1sRMC86PZ8okm21hy', evm = '0x000000000000000000000000000000000000dEaD', amountText = '0.002'] = process.argv.slice(2);
const amount = parseEther(amountText);
// Elpida's 1% app fee, as the site sends it, when the fee address is set (ELPIDA_RELAY_FEE_ADDRESS).
const feeAddress = String(process.env.ELPIDA_RELAY_FEE_ADDRESS ?? '').trim();
const fee = /^0x[0-9a-fA-F]{40}$/.test(feeAddress) ? { address: feeAddress, bps: 100 } : null;
const chains = await relayJson(fetch, '/chains');
const sol = relayChain(chains, SOLANA_RELAY_ID);
console.log(`Relay lists Solana: ${sol ? 'yes' : 'NO'}; Solana programs named: ${relayAddresses(sol, { svm: true }).size}`);
const relay = new RelayClient({ apiKey: process.env.RELAY_API_KEY?.trim() || null });
console.log(`Quotes from ${relay.apiKey && relay.quoteVersion !== 'v2' ? '/quote/v3 with the key' : '/quote/v2 (no RELAY_API_KEY, or RELAY_QUOTE_VERSION=v2)'}`);
const rows = [];
for (const net of EVM_MAINNETS) {
  const listed = relayChain(chains, net.chainId);
  let result = listed ? '' : 'not listed by Relay';
  if (listed) {
    try {
      const q = await relay.quote(cashInRequest({ solana, evm, chainId: net.chainId, amount, fee }));
      checkCashIn(q, { solana, evm, chainId: net.chainId, amount, maxUsdc: 10n ** 12n });
      const usdc = Number(q?.details?.currencyIn?.amount ?? 0) / 1e6;
      result = `ok: ${formatEther(amount)} ${net.nativeCurrency.symbol} for about ${usdc.toFixed(2)} USDC, ~${q?.details?.timeEstimate ?? '?'} s`;
    } catch (e) { result = `quote refused: ${e.message}`; }
  }
  rows.push({ chain: net.name, id: net.chainId, result });
}
console.table(rows);
