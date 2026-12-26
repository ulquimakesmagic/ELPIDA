// Pictures for the PnL cards from outside: a token's own image and the user's profile photo (Ulquiorra, 26 Dec 2026:
// "the token image/icon should be on the pnl in the circle just by the ticker"). A token's creator chooses where its
// image is hosted, so the address cannot be trusted: only plain https on port 443 is opened, every address a name
// resolves to must be public (checked at connection time, so a name cannot change between the check and the use), each
// redirect is checked again, and the size and time are capped.
import { request } from 'node:https';
import { lookup as dnsLookup } from 'node:dns';
import { BlockList, isIP } from 'node:net';

const blocked = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) blocked.addSubnet(net, bits, 'ipv4');
const global6 = new BlockList(); global6.addSubnet('2000::', 3, 'ipv6');
const special6 = new BlockList();
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) special6.addSubnet(net, bits, 'ipv6');
/** Whether an IP address is on the public internet. */
export function publicAddress(ip) {
  const v = isIP(ip);
  if (v === 4) return !blocked.check(ip, 'ipv4');
  return v === 6 && global6.check(ip, 'ipv6') && !special6.check(ip, 'ipv6');
}
/** dns.lookup that fails when a name has any address that is not public. */
export function publicLookup(host, options, callback, resolve = dnsLookup) {
  resolve(host, { ...options, all: true }, (error, list) => {
    if (error) return callback(error);
    if (!list.length || list.some(a => !publicAddress(a.address))) return callback(Object.assign(new Error('That address is not public.'), { code: 'EPRIVATE' }));
    return options.all ? callback(null, list) : callback(null, list[0].address, list[0].family);
  });
}
/** The https addresses to try for an image reference: ipfs:// and gateway links go to public gateways. */
export function pictureUrls(src, siteUrl = null) {
  const s = String(src ?? '').trim();
  if (!s || s.length > 500) return [];
  if (s.startsWith('/') && !s.startsWith('//')) return siteUrl?.startsWith('https://') ? [`${siteUrl}${s}`] : [];
  const ipfs = s.match(/^ipfs:\/\/(?:ipfs\/)?([A-Za-z0-9]{46,100}(?:\/[^\s?#]*)?)$/)?.[1];
  if (ipfs) return [`https://ipfs.io/ipfs/${ipfs}`, `https://dweb.link/ipfs/${ipfs}`];
  let u; try { u = new URL(s); } catch { return []; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port || isIP(u.hostname.replace(/^\[|\]$/g, ''))) return [];
  return [u.href];
}
/** The bytes at a public https address, or null. */
export function publicGet(href, { maxBytes = 5_000_000, timeoutMs = 7_000, redirects = 2, lookup = publicLookup, requestImpl = request } = {}) {
  const [url] = pictureUrls(href);
  if (!url) return Promise.resolve(null);
  return new Promise(resolve => {
    let done = false;
    const end = v => { if (done) return; done = true; clearTimeout(timer); resolve(v); };
    const req = requestImpl(url, { lookup, agent: false, headers: { accept: 'image/*' } }, res => {
      const code = res.statusCode ?? 0;
      if (code >= 300 && code < 400 && res.headers.location && redirects > 0) {
        res.destroy(); let next; try { next = new URL(res.headers.location, url).href; } catch { return end(null); }
        return end(publicGet(next, { maxBytes, timeoutMs, redirects: redirects - 1, lookup, requestImpl }));
      }
      if (code !== 200 || Number(res.headers['content-length'] ?? 0) > maxBytes) { res.destroy(); return end(null); }
      const chunks = []; let size = 0;
      res.on('data', c => { size += c.length; if (size > maxBytes) { res.destroy(); end(null); } else chunks.push(c); });
      res.on('end', () => end(Buffer.concat(chunks))); res.on('error', () => end(null));
    });
    const timer = setTimeout(() => { req.destroy(); end(null); }, timeoutMs);
    req.on('error', () => end(null)); req.end();
  });
}
