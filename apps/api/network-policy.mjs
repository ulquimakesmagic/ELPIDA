// The canonical origin is configuration only, never a request header.
export function publicOrigin(env = process.env) {
  const value = env.ELPIDA_PUBLIC_URL || (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : '');
  if (!value) return null;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('ELPIDA_PUBLIC_URL must be an HTTPS origin without credentials, a path, query or fragment.');
  }
  return url.origin;
}

export function acceptsRequest({ host, origin, method, path, port, publicUrl, stagingProxyHost, standbyTransportHost, forwardedHost }) {
  const hosts = [`localhost:${port}`, `127.0.0.1:${port}`];
  const origins = hosts.map(value => `http://${value}`);
  if (publicUrl) { hosts.push(new URL(publicUrl).host); origins.push(publicUrl); }
  // Altare replaces Host with the exact allocation (including port). Require both
  // configured names and the canonical browser origin. Don't parse proxy chains.
  if (stagingProxyHost && host === stagingProxyHost) {
    return Boolean(publicUrl && forwardedHost === (standbyTransportHost || new URL(publicUrl).host) &&
      (origin === undefined || origin === publicUrl));
  }
  // Railway's special hostname is admitted only to the readiness endpoint.
  const healthcheck = method === 'GET' && path === '/health' && host === 'healthcheck.railway.app';
  return (hosts.includes(host) || healthcheck) && (!origin || origins.includes(origin));
}
