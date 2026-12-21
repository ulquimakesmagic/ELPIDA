// Starts the chat bots inside the Elpida server (Malik, 21 December 2026). Off unless both TELEGRAM_BOT_TOKEN and
// ELPIDA_BOT_WALLET_KEY are set. Their data lives in chat-bots.sqlite, copied to the standby server with the other state
// databases (apps/api/failover-replica.mjs); wallet keys inside it are sealed with ELPIDA_BOT_WALLET_KEY, which must be
// the same on both servers and is never stored with the data.
import { BotStore } from './core/store.mjs';
import { parseMasterKey } from './core/keystore.mjs';
import { WalletService } from './core/wallets.mjs';
import { CodeGuard } from './core/auth.mjs';
import { BotEngine } from './core/engine.mjs';
import { TelegramApi, TelegramBot } from './telegram/bot.mjs';

export const BOT_DB = 'chat-bots.sqlite';

/** What the bots need from the environment, or why they stay off. Never returns or logs a secret. */
export function botConfig(env = process.env) {
  if (!env.TELEGRAM_BOT_TOKEN) return { enabled: false, reason: 'TELEGRAM_BOT_TOKEN is not set.' };
  let key;
  try { key = parseMasterKey(env.ELPIDA_BOT_WALLET_KEY); } catch (error) { return { enabled: false, reason: error.message }; }
  if (!key) return { enabled: false, reason: 'ELPIDA_BOT_WALLET_KEY is not set.' };
  return { enabled: true, key, telegramToken: env.TELEGRAM_BOT_TOKEN };
}

/**
 * dbPath: the SQLite file. networks: EVM networks. providerFor(net), solanaConnection(), publishMetadata(net, body),
 * canRun(): see BotEngine and TelegramBot. Returns { engine, telegram, close() } or null when off.
 */
export async function startBots({ env = process.env, dbPath, networks, providerFor, solanaConnection, publishMetadata, siteUrl, canRun, log = () => {}, fetchImpl }) {
  const config = botConfig(env);
  if (!config.enabled) { log({ event: 'chat_bots_off', reason: config.reason }); return null; }
  const store = new BotStore(dbPath);
  const wallets = new WalletService({ store, masterKey: config.key });
  const codes = new CodeGuard({ store, masterKey: config.key });
  const engine = new BotEngine({ store, wallets, codes, networks, providerFor, solanaConnection, publishMetadata, siteUrl, log });
  const telegram = await new TelegramBot({ api: new TelegramApi(config.telegramToken, { fetchImpl }), engine, canRun, log }).start();
  return { engine, telegram, store, async close() { await telegram.stop(); store.close(); } };
}
