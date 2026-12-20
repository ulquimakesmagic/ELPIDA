// Cloudflare Worker in front of elpida.fun. Oracle is the primary origin.
// An explicitly configured production standby may serve public reads during an outage.
// The page refreshes itself, and crawlers get 503 + Retry-After, which tells search engines the outage is temporary.
const RETRYABLE = new Set([502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 527, 530]);
const RETRY_SECONDS = 10;
const WALLET_POSTS = new Set([
  '/api/metadata/stage', '/api/swap/build', '/api/solana-swap/execute',
  '/api/solana-rpc', '/api/index-now',
  '/api/identity/names', '/api/identity/status', '/api/identity/native',
  '/api/identity/activity', '/api/identity/holdings',
]);

const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="${RETRY_SECONDS}"><meta name="robots" content="noindex"><title>Elpida · Back in a moment</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#08090b;color:#e9ecef;font:16px/1.6 system-ui,sans-serif;text-align:center;padding:16px}
main{max-width:420px}h1{font-size:1.6rem;margin:16px 0 8px}p{color:#a3a9b1;margin:0 0 8px}.dot{width:10px;height:10px;border-radius:50%;background:#c8f560;margin:0 auto;animation:p 1.2s ease-in-out infinite}
@keyframes p{50%{opacity:.25}}@media (prefers-reduced-motion:reduce){.dot{animation:none}}a{color:#c8f560}</style></head>
<body><main><div class="dot" aria-hidden="true"></div><h1>Elpida is updating</h1><p>We are shipping an improvement. This page will reload by itself in a few seconds.</p><p><a href="">Reload now</a></p></main></body></html>`;

function fallback(request) {
  const api = new URL(request.url).pathname.startsWith('/api/');
  const headers = { 'Retry-After': String(RETRY_SECONDS), 'Cache-Control': 'no-store' };
  return api
    ? new Response(JSON.stringify({ error: 'Elpida is updating. Retry shortly.' }), { status: 503, headers: { ...headers, 'Content-Type': 'application/json' } })
    : new Response(page, { status: 503, headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } });
}

function uncertainSubmission() {
  return Response.json({ error: 'The connection to Elpida was interrupted. Check your wallet and transaction status before trying again.' }, {
    status: 503, headers: { 'Cache-Control': 'no-store' },
  });
}

function standbyOrigin(value, primary) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password &&
      url.pathname === '/' && !url.search && !url.hash && url.origin !== primary ? url.origin : null;
  } catch { return null; }
}

function publicRead(request) {
  if (!['GET', 'HEAD'].includes(request.method) || request.headers.has('Authorization')) return false;
  const path = new URL(request.url).pathname;
  return !path.startsWith('/api/') || path === '/api/config' ||
    path.startsWith('/api/public/') || path.startsWith('/api/content/') ||
    path.startsWith('/api/wallet-logo/') || path === '/api/wallet-tokenlist.json';
}

async function probe(origin, path) {
  const response = await fetch(origin + path, {
    cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) return null;
  return response.json();
}

function walletAction(request) {
  const path = new URL(request.url).pathname;
  return !request.headers.has('Authorization') &&
    ((request.method === 'POST' && WALLET_POSTS.has(path)) ||
      (request.method === 'GET' && path === '/api/metadata/challenge'));
}

async function standbyRequest(request, origin, wallet = false) {
  try {
    const [health, ready] = await Promise.all([probe(origin, '/health'), probe(origin, '/ready')]);
    if (health?.mode !== 'mainnet' || health.status !== 'ok' || ready?.ready !== true ||
        ready.keeper?.enabled !== false) return fallback(request);
    const url = new URL(request.url);
    const target = new URL(origin);
    target.pathname = url.pathname;
    target.search = url.search;
    const headers = new Headers();
    for (const name of ['Accept', 'Accept-Language', 'Range']) {
      if (request.headers.has(name)) headers.set(name, request.headers.get(name));
    }
    if (wallet) {
      for (const name of ['Content-Type', 'Origin', 'X-Elpida-Token', 'X-Elpida-Upload-Id', 'X-Elpida-Upload-Nonce']) {
        if (request.headers.has(name)) headers.set(name, request.headers.get(name));
      }
      // Only the upload admission cookie is required for launch preparation.
      const upload = request.headers.get('Cookie')?.split(';').map(v => v.trim())
        .find(v => /^elpida_upload=[a-f0-9]{64}$/.test(v));
      if (upload) headers.set('Cookie', upload);
    }
    const response = await fetch(target, {
      method: request.method, headers, ...(request.method === 'POST' ? { body: request.body, duplex: 'half' } : {}),
      redirect: 'manual', cache: 'no-store',
    });
    if (RETRYABLE.has(response.status) || (response.status >= 300 && response.status < 400)) {
      return request.method === 'POST' ? uncertainSubmission() : fallback(request);
    }
    const result = new Response(response.body, response);
    // Only the launch admission endpoint may set its narrowly scoped cookie.
    if (!(wallet && url.pathname === '/api/metadata/challenge')) result.headers.delete('Set-Cookie');
    result.headers.set('Cache-Control', 'no-store');
    result.headers.set('X-Elpida-Origin', 'standby');
    return result;
  } catch { return request.method === 'POST' ? uncertainSubmission() : fallback(request); }
}

export default {
  async fetch(request, env = {}) {
    const primary = new URL(request.url).origin;
    const wallet = env.ELPIDA_STANDBY_WALLET_ACTIONS === '1' && walletAction(request);
    const standby = env.ELPIDA_STANDBY_ENABLED === '1' && (publicRead(request) || wallet)
      ? standbyOrigin(env.ELPIDA_STANDBY_ORIGIN, primary) : null;
    if (standby) {
      // Check the primary on every request so recovery needs no DNS change or stale global state.
      try {
        const ready = await probe(primary, '/ready');
        if (ready?.ready !== true) return standbyRequest(request, standby, wallet);
      } catch { return standbyRequest(request, standby, wallet); }
    }
    try {
      const response = await fetch(request);
      return RETRYABLE.has(response.status) && !response.headers.get('X-Request-Id')
        ? (request.method === 'POST' && wallet ? uncertainSubmission() :
          standby && request.method !== 'POST' ? standbyRequest(request, standby, wallet) : fallback(request)) : response;
    } catch {
      // Once a POST was handed to the primary, its outcome may be unknown. Never replay it.
      return request.method === 'POST' && wallet ? uncertainSubmission() :
        standby && request.method !== 'POST' ? standbyRequest(request, standby, wallet) : fallback(request);
    }
  },
};
