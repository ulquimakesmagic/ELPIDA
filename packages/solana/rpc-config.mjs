// Public cluster identities, verified through each Solana public RPC's getGenesisHash.
export const SOLANA_GENESIS = Object.freeze({
  devnet: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
  mainnet: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
});

export function validateSolanaRpc(value) {
  const fail = () => { const e = new Error('SOLANA_RPC_URL must be one HTTPS endpoint, not a list.'); e.code = 'RPC_CONFIG_INVALID'; throw e; };
  if (typeof value !== 'string' || /\s|,/.test(value) || (value.match(/https?:\/\//g) ?? []).length !== 1) return fail();
  let url; try { url = new URL(value); } catch { return fail(); }
  const local = ['127.0.0.1', 'localhost'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) || url.username || url.password || url.hash) return fail();
  return url.href;
}

/**
 * The server's Solana RPCs in order of preference: SOLANA_RPC_URL first, then SOLANA_RPC_URLS (several endpoints,
 * separated by commas, spaces or new lines), so the server can move to the next one when an endpoint fails or runs
 * out of credits. Duplicates are dropped. Invalid entries are counted, never echoed: they may hold API keys.
 *
 * HELIUS_API_KEYS (comma-separated; Malik, 21 Dec 2026) adds a Helius URL per key for the cluster in
 * ELPIDA_SOLANA_CLUSTER (mainnet.helius-rpc.com or devnet.helius-rpc.com). A Helius URL already in the list is tried
 * with every key in its place; with none there, the key URLs go first. The server moves to the next one when a key is
 * rate limited or out of credits.
 */
export function solanaRpcList(env = process.env) {
  const raw = [env.SOLANA_RPC_URL, env.SOLANA_RPC_URLS].flatMap(v => String(v ?? '').split(/[\s,]+/)).filter(Boolean);
  const keys = [...new Set(String(env.HELIUS_API_KEYS ?? '').split(',').map(k => k.trim()).filter(k => /^[A-Za-z0-9_-]{8,128}$/.test(k)))];
  const cluster = env.ELPIDA_SOLANA_CLUSTER || 'devnet';
  const heliusHost = cluster.startsWith('mainnet') ? 'mainnet.helius-rpc.com' : cluster === 'devnet' ? 'devnet.helius-rpc.com' : null;
  const withKey = (url, key) => { const u = new URL(url); u.searchParams.set('api-key', key); return u.href; };
  const urls = [];
  let invalid = 0;
  const add = url => { if (!urls.includes(url)) urls.push(url); };
  const checked = [];
  for (const value of raw) { try { checked.push(validateSolanaRpc(value)); } catch { invalid++; } }
  const isHelius = url => /(^|\.)helius-rpc\.com$/.test(new URL(url).hostname);
  if (keys.length && heliusHost && !checked.some(isHelius)) for (const k of keys) add(withKey(`https://${heliusHost}/`, k));
  for (const url of checked) { add(url); if (isHelius(url)) for (const k of keys) add(withKey(url, k)); }
  return { urls, invalid };
}

/** The host of an RPC URL, the only part of it that is ever logged or shown (the path or query may hold a key). */
export function rpcHost(url) { try { return new URL(url).host; } catch { return null; } }

/**
 * Which RPC to use, by position in the list. Move to the next after `failuresToSwitch` failed passes in a row, or at
 * once when the endpoint refuses us (rate limit, out of credits, bad key); after `retryPreferredMs` away from the
 * first (preferred) endpoint, a successful pass goes back to it. `failed`/`succeeded` return the new position when
 * it changes, else null.
 */
export function rpcRotation(count, { failuresToSwitch = 3, retryPreferredMs = 30 * 60_000, now = () => Date.now() } = {}) {
  let at = 0, failures = 0, switchedAt = 0;
  const move = to => { at = to; failures = 0; switchedAt = now(); return at; };
  return {
    get at() { return at; },
    failed(code) {
      failures++;
      if (count < 2) return null;
      return failures >= failuresToSwitch || ['RPC_RATE_LIMITED', 'RPC_UNAUTHORIZED'].includes(code) ? move((at + 1) % count) : null;
    },
    succeeded() { failures = 0; return at !== 0 && now() - switchedAt > retryPreferredMs ? move(0) : null; },
  };
}
