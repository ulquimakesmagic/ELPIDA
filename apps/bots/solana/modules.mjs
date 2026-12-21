// The launch page's Raydium LaunchLab code (apps/web/launchlab-wallet.mjs) imports a few modules by the absolute paths
// the server serves them at. This resolve hook maps exactly those paths to their files, so the bots run the same launch
// code in Node instead of a second copy (the same map as tests/helpers/browser-modules.mjs). Nothing else is affected.
import { register } from 'node:module';

const file = path => new URL(path, import.meta.url).href;
const map = {
  '/launchlab.mjs': file('../../../packages/solana/launchlab.mjs'),
  '/stock-quotes.mjs': file('../../../packages/solana/stock-quotes.mjs'),
  '/creator-split-doc.mjs': file('../../../packages/core/creator-split-doc.mjs'),
  '/cpmm.mjs': file('../../../packages/solana/cpmm.mjs'),
  '/elpida-solana.mjs': file('../../../packages/solana/client.mjs'),
};
let done = false;
export function registerBrowserModules() {
  if (done) return; done = true;
  const hooks = `const map = ${JSON.stringify(map)};
export async function resolve(specifier, context, next) { return Object.hasOwn(map, specifier) ? next(map[specifier], context) : next(specifier, context); }`;
  register('data:text/javascript,' + encodeURIComponent(hooks), import.meta.url);
}
