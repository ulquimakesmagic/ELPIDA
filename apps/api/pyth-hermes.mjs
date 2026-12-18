// Pyth's public Hermes API (pyth.dourolabs.app/hermes): the latest signed price updates for feed ids. The update data is
// signed by Pyth's publishers and verified by Pyth Core on chain, so relaying it through this server cannot alter it.
// Used by the launch page (push a fresh stock price just before a Pyth-priced launch) and scripts/ondo-pyth-feeds.mjs.
// Since Pyth's Core upgrade (26 August 2026) Hermes needs an API key, sent as `Authorization: Bearer` (docs.pyth.network,
// "Pyth Core Upgrade"): PYTH_API_KEY in Railway for the server, in the terminal for the script. Never sent to browsers.
// The upgraded Hermes from Pyth's upgrade guide (docs.pyth.network, "Pyth Core Upgrade"): the old hermes.pyth.network
// still lists feeds without a key but answered 403 to a valid key for prices (Malik, 21 Nov). PYTH_HERMES_URL overrides.
export const HERMES = (process.env.PYTH_HERMES_URL ?? 'https://pyth.dourolabs.app/hermes').replace(/\/+$/, '');
export const PYTH_ID = /^(0x)?[0-9a-fA-F]{64}$/;
export const pythHex = id => (String(id).startsWith('0x') ? String(id) : `0x${id}`).toLowerCase();

export async function hermesJson(fetchImpl, path, { apiKey = process.env.PYTH_API_KEY } = {}) {
  const headers = { accept: 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) };
  const r = await fetchImpl(`${HERMES}${path}`, { redirect: 'error', headers, signal: AbortSignal.timeout(30_000) });
  // 401: no key or an unknown one. 403: Pyth knows the key but refuses this request (18 December 2026: the feed list
  // answered with the server's key while prices answered 403), so the log carries Pyth's own reason, which holds no key.
  if (r.status === 401 || r.status === 403) {
    let reason = ''; try { reason = String(await r.text()).replace(/\s+/g, ' ').replace(/[^ -~]/g, '').slice(0, 160); } catch { reason = ''; }
    throw new Error(`Hermes ${path.split('?')[0]}: HTTP ${r.status}. ${apiKey ? 'Pyth refused the server\'s PYTH_API_KEY' : 'Pyth needs an API key: set PYTH_API_KEY'} (Pyth Terminal, docs.pyth.network).${reason ? ` Pyth says: ${reason}` : ''}`);
  }
  if (!r.ok) throw new Error(`Hermes ${path.split('?')[0]}: HTTP ${r.status}`);
  return r.json();
}

/** Hermes' latest signed update for 1 to 100 feed ids: { data: ['0x…'], parsed: Map(id → { price, conf, expo, publishTime }) }. */
export async function latestUpdate(ids, { fetchImpl = fetch, apiKey } = {}) {
  if (!ids.length || ids.length > 100 || !ids.every(i => PYTH_ID.test(String(i)))) throw new Error('1 to 100 Pyth feed ids');
  const j = await hermesJson(fetchImpl, `/v2/updates/price/latest?encoding=hex&parsed=true&${ids.map(i => `ids[]=${pythHex(i)}`).join('&')}`, apiKey ? { apiKey } : undefined);
  const data = (j?.binary?.data ?? []).map(d => `0x${String(d).replace(/^0x/, '')}`);
  if (!data.length || !data.every(d => /^0x[0-9a-fA-F]+$/.test(d) && d.length <= 200_000)) throw new Error('Hermes returned no update');
  const parsed = new Map((j.parsed ?? []).map(p => [pythHex(p.id), { price: BigInt(p.price.price), conf: BigInt(p.price.conf), expo: Number(p.price.expo), publishTime: Number(p.price.publish_time) }]));
  return { data, parsed };
}
