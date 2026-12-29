// Honeypot and burned/locked liquidity for the (i) info card (Malik, 28 Dec 2026: "look for other sources for data not
// available on codex"). Both only from sources Elpida may use in a product that charges a fee, checked 28 Dec 2026:
// - honeypot.is (docs.honeypot.is, no key): simulates a real buy and sell on Ethereum, BNB Chain and Base.
// - The chain itself: how much of the main pool's LP supply is burned, or locked in Raydium's locker.
// GoPlus and the free GeckoTerminal API carry these too, but their terms ask for written consent or a paid plan before
// commercial use, so they are not read here. GMGN's do too: it has its own switch, off by default (gmgn.mjs).
// People trade on these two, so null always means "not measured" and is never shown as a pass.
import { Contract, getAddress, isAddress } from 'ethers';

const SOLANA = 'solana';
const HONEYPOT_API = 'https://api.honeypot.is/v2/IsHoneypot', HONEYPOT_CHAINS = Object.freeze({ 'ethereum-mainnet': 1, 'bnb-mainnet': 56, 'base-mainnet': 8453 });
const percent = v => { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null; };

/**
 * A simulated buy and sell: { honeypot: true | false, reason, buyTax, sellTax }, or null when it was not measured (a
 * network honeypot.is does not cover, no answer, or a simulation that settled nothing). A failed simulation is never
 * read as safe: false needs a simulation that went through.
 */
export async function simulateSale(address, { chain, fetchImpl = fetch } = {}) {
  const id = HONEYPOT_CHAINS[chain]; if (!id || !isAddress(address)) return null;
  let j; try { const r = await fetchImpl(`${HONEYPOT_API}?address=${getAddress(address)}&chainID=${id}`, { redirect: 'error', signal: AbortSignal.timeout(8_000), headers: { accept: 'application/json' } }); j = r.ok ? await r.json() : null; } catch { return null; }
  const said = j?.honeypotResult?.isHoneypot, ran = j?.simulationSuccess === true;
  if (String(j?.token?.address ?? '').toLowerCase() !== address.toLowerCase()) return null;
  if (said === true) return { honeypot: true, reason: String(j.honeypotResult.honeypotReason ?? '').replace(/[^\p{L}\p{N} .,:%-]/gu, '').slice(0, 80) || null, buyTax: null, sellTax: null };
  return said === false && ran ? { honeypot: false, reason: null, buyTax: percent(j.simulationResult?.buyTax), sellTax: percent(j.simulationResult?.sellTax) } : null;
}

// Solana pools whose LP is a token: where the pool keeps its LP mint and the LP it has issued. A burn lowers the mint's
// supply and not the pool's own count, so the difference is what was burned.
const POOLS = Object.freeze({
  pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA: { mint: 107, issued: 203 },                    // PumpSwap
  CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C: { mint: 136, issued: 333, raydiumLock: true }, // Raydium CPMM
  '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8': { mint: 464, issued: 720 },                  // Raydium AMM v4
});
const POOL_ABI = ['function totalSupply() view returns (uint256)', 'function balanceOf(address) view returns (uint256)', 'function getReserves() view returns (uint112,uint112,uint32)'];
const DEAD = ['0x0000000000000000000000000000000000000000', '0x000000000000000000000000000000000000dEaD'];
const share = (part, whole) => Number(part * 10_000n / whole) / 100;

/**
 * How much of a pool's liquidity cannot be taken out: { burned, locked } in percent of its LP, or null when this kind of
 * pool has no LP token (concentrated liquidity, bonding curves) or the chain did not answer. `locked` is null where
 * lockers are not read (EVM), so a low `burned` there does not mean unlocked.
 */
export async function lpBurned({ chain, pool, connection = null, provider = null, timeoutMs = 6000 }) {
  const cap = p => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error('timeout')), timeoutMs); })]).finally(() => clearTimeout(t)); };
  try {
    if (chain === SOLANA) {
      if (!connection || !pool) return null;
      const { PublicKey } = await import('@solana/web3.js');
      const acc = await cap(connection.getAccountInfo(new PublicKey(pool))), at = POOLS[acc?.owner?.toBase58?.()];
      if (!at || acc.data.length < at.issued + 8) return null;
      const data = Buffer.from(acc.data), lpMint = new PublicKey(data.subarray(at.mint, at.mint + 32)), issued = data.readBigUInt64LE(at.issued);
      if (!issued) return null;
      const supply = BigInt((await cap(connection.getTokenSupply(lpMint))).value.amount);
      if (supply > issued) return null;
      let locked = null;
      if (at.raydiumLock) {
        const web3 = await import('@solana/web3.js'), { createRaydiumLock } = await import('../../../packages/solana/raydium-lock.mjs'), lock = createRaydiumLock(web3);
        const held = await cap(connection.getAccountInfo(lock.ata(lock.authority, lpMint)));
        locked = share(held ? Buffer.from(held.data).readBigUInt64LE(64) : 0n, issued);
      }
      return { burned: share(issued - supply, issued), locked };
    }
    if (!provider || !isAddress(pool)) return null;
    const c = new Contract(getAddress(pool), POOL_ABI, provider);
    // getReserves tells a V2 pair from anything else that happens to be a token.
    const [, total, ...dead] = await cap(Promise.all([c.getReserves(), c.totalSupply(), ...DEAD.map(a => c.balanceOf(a))]));
    return total > 0n ? { burned: share(dead.reduce((a, b) => a + b, 0n), total), locked: null } : null;
  } catch { return null; }
}

const pct = v => `${v >= 10 ? v.toFixed(1) : v.toFixed(2)}%`;
/** The card's honeypot line. `sale`: simulateSale's answer; `sellTax`: a measured or known sell tax in percent. */
export function honeypotLine({ chain, sale, sellTax = null, gmgn = null }) {
  const tax = sale?.sellTax ?? sellTax, taxed = tax != null ? ` · sell tax ${pct(tax)}` : '';
  if (sale?.honeypot) return `{e:warning} Honeypot: **Yes, a test sale failed**${sale.reason ? ` (${sale.reason})` : ''}`;
  // Either source saying honeypot is a warning; GMGN's "no" counts only when no test sale ran, and says whose it is.
  if (gmgn?.honeypot) return '{e:warning} Honeypot: **Yes, GMGN flags it**';
  if (tax != null && tax >= 50) return `{e:warning} Honeypot: **Likely**, selling takes ${pct(tax)}`;
  if (sale) return `{e:shield} Honeypot: **No**, a test sale went through${taxed}`;
  if (gmgn?.honeypot === false) return `{e:shield} Honeypot: **No**, says GMGN${taxed}`;
  return `{e:shield} Honeypot: not checked${HONEYPOT_CHAINS[chain] ? '' : ' on this network'}${taxed}`;
}
/** The card's burned and locked liquidity line. */
export function lpLine({ elpida = false, lp, gmgn = null }) {
  if (elpida) return '{e:lock} LP locked: **100%** (locked at launch)';
  if (!lp && gmgn?.lpBurned) return '{e:lock} LP burned: **Yes**, says GMGN';
  if (!lp) return '{e:lock} LP burned or locked: not available';
  return `{e:lock} LP burned: **${pct(lp.burned)}**${lp.locked != null ? ` · locked: **${pct(lp.locked)}**` : lp.burned < 95 ? ' · lockers not checked' : ''} (main pool)`;
}
