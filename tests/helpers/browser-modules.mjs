// Lets Node tests import browser modules from apps/web. The browser loads a few modules from absolute paths that the
// server maps (see `vendorFiles` in apps/api/server.mjs); this resolve hook maps the same paths for Node.
import { register } from 'node:module';

const hooks = `
const map = {
  '/vendor/ethers.js': 'ethers',
  '/pairs.mjs': ${JSON.stringify(new URL('../../packages/core/pairs.mjs', import.meta.url).href)},
  '/stock-catalog.mjs': ${JSON.stringify(new URL('../../packages/core/stock-catalog.mjs', import.meta.url).href)},
  '/curve-model.mjs': ${JSON.stringify(new URL('../../packages/core/curve-model.mjs', import.meta.url).href)},
  '/v4-model.mjs': ${JSON.stringify(new URL('../../packages/core/v4-model.mjs', import.meta.url).href)},
  '/v2-economics.mjs': ${JSON.stringify(new URL('../../packages/core/v2-economics.mjs', import.meta.url).href)},
  '/stock-list.mjs': ${JSON.stringify(new URL('../../packages/core/stock-list.mjs', import.meta.url).href)},
  '/payout-stable.mjs': ${JSON.stringify(new URL('../../packages/core/payout-stable.mjs', import.meta.url).href)},
  '/chain-brands.mjs': ${JSON.stringify(new URL('../../packages/core/chain-brands.mjs', import.meta.url).href)},
  '/dex-router.mjs': ${JSON.stringify(new URL('../../packages/core/dex-router.mjs', import.meta.url).href)},
  '/elpida-solana.mjs': ${JSON.stringify(new URL('../../packages/solana/client.mjs', import.meta.url).href)},
  '/launchlab.mjs': ${JSON.stringify(new URL('../../packages/solana/launchlab.mjs', import.meta.url).href)},
  '/stock-quotes.mjs': ${JSON.stringify(new URL('../../packages/solana/stock-quotes.mjs', import.meta.url).href)},
  '/creator-split-doc.mjs': ${JSON.stringify(new URL('../../packages/core/creator-split-doc.mjs', import.meta.url).href)},
  '/cpmm.mjs': ${JSON.stringify(new URL('../../packages/solana/cpmm.mjs', import.meta.url).href)},
  '/paced-rpc.mjs': ${JSON.stringify(new URL('../../apps/web/paced-rpc.mjs', import.meta.url).href)},
  '/vendor/pumpswap.mjs': ${JSON.stringify(new URL('../../apps/web/vendor/pumpswap.mjs', import.meta.url).href)},
};
export async function resolve(specifier, context, next) {
  return map[specifier] ? next(map[specifier], context) : next(specifier, context);
}`;
register('data:text/javascript,' + encodeURIComponent(hooks), import.meta.url);
