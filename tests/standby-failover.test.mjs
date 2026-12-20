import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../ops/cloudflare/fallback-worker.js';

test('public reads fail over to a ready mainnet standby and return to Oracle on recovery', async () => {
  const realFetch = globalThis.fetch;
  const env = { ELPIDA_STANDBY_ENABLED: '1', ELPIDA_STANDBY_ORIGIN: 'https://standby.example' };
  let oracleReady = false, standbyMode = 'mainnet', standbyReady = true, keeperEnabled = false;
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(input.url ?? input);
    calls.push({ url, method: init?.method ?? input.method });
    if (url.pathname === '/ready') return Response.json(url.host === 'elpida.fun'
      ? { ready: oracleReady } : { ready: standbyReady, keeper: { enabled: keeperEnabled } });
    if (url.pathname === '/health') return Response.json({ status: 'ok', mode: standbyMode });
    if (url.host === 'elpida.fun' && !oracleReady) return new Response('offline', { status: 502 });
    return new Response(url.host, { headers: { 'Set-Cookie': 'sid=foo' } });
  };
  try {
    const url = 'https://elpida.fun/api/public/tokens?network=base-mainnet';
    let response = await worker.fetch(new Request(url), env);
    assert.equal(await response.text(), 'standby.example');
    assert.equal(response.headers.get('X-Elpida-Origin'), 'standby');
    assert.equal(response.headers.get('Set-Cookie'), null);
    assert.equal(calls.at(-1).url.search, '?network=base-mainnet');
    calls.length = 0;
    response = await worker.fetch(new Request(url, { method: 'POST', body: '{}' }), env);
    assert.equal(response.status, 503);
    assert.ok(calls.every(c => c.url.host === 'elpida.fun'));
    for (const path of ['/api/admin/session', '/api/rewards/x/callback']) {
      calls.length = 0;
      assert.equal((await worker.fetch(new Request('https://elpida.fun' + path), env)).status, 503);
      assert.ok(calls.every(c => c.url.host === 'elpida.fun'));
    }
    standbyMode = 'simulation';
    assert.equal((await worker.fetch(new Request(url), env)).status, 503);
    standbyMode = 'mainnet';
    standbyReady = false;
    assert.equal((await worker.fetch(new Request(url), env)).status, 503);
    standbyReady = true;
    keeperEnabled = true;
    assert.equal((await worker.fetch(new Request(url), env)).status, 503);
    oracleReady = true;
    calls.length = 0;
    assert.equal(await (await worker.fetch(new Request(url), env)).text(), 'elpida.fun');
    assert.ok(calls.every(c => c.url.host === 'elpida.fun'));
  } finally {
    globalThis.fetch = realFetch;
  }
});
