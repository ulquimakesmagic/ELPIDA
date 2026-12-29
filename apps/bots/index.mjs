// Starts the chat bots inside the Elpida server (Malik, 21 December 2026): Telegram when TELEGRAM_BOT_TOKEN is set,
// Discord when DISCORD_APPLICATION_ID and DISCORD_PUBLIC_KEY are set, both on the same engine and wallets. Nothing
// starts without ELPIDA_BOT_WALLET_KEY. Their data lives in chat-bots.sqlite, copied to the standby server with the other state
// databases (apps/api/failover-replica.mjs); wallet keys inside it are sealed with ELPIDA_BOT_WALLET_KEY, which must be
// the same on both servers and is never stored with the data.
import { BotStore } from './core/store.mjs';
import { parseMasterKey } from './core/keystore.mjs';
import { WalletService } from './core/wallets.mjs';
import { CodeGuard } from './core/auth.mjs';
import { BotEngine } from './core/engine.mjs';
import { TelegramApi, TelegramBot } from './telegram/bot.mjs';
import { DiscordApi, DiscordBot } from './discord/bot.mjs';
import { parseAdmins } from './core/admin.mjs';

export const BOT_DB = 'chat-bots.sqlite';

/** What the bots need from the environment, or why they stay off. Never returns or logs a secret. */
export function botConfig(env = process.env) {
  const telegramToken = env.TELEGRAM_BOT_TOKEN || null;
  const discordSet = !!(env.DISCORD_APPLICATION_ID || env.DISCORD_PUBLIC_KEY);
  if (!telegramToken && !discordSet) return { enabled: false, reason: 'Neither TELEGRAM_BOT_TOKEN nor DISCORD_APPLICATION_ID is set.' };
  let key;
  try { key = parseMasterKey(env.ELPIDA_BOT_WALLET_KEY); } catch (error) { return { enabled: false, reason: error.message }; }
  if (!key) return { enabled: false, reason: 'ELPIDA_BOT_WALLET_KEY is not set.' };
  let discord = null;
  if (discordSet) {
    if (!/^\d{15,25}$/.test(String(env.DISCORD_APPLICATION_ID ?? '')) || !/^[0-9a-f]{64}$/i.test(String(env.DISCORD_PUBLIC_KEY ?? ''))) return { enabled: false, reason: 'DISCORD_APPLICATION_ID and DISCORD_PUBLIC_KEY must both be set (the application ID and the hex public key from the Discord developer portal).' };
    discord = { applicationId: env.DISCORD_APPLICATION_ID, publicKey: env.DISCORD_PUBLIC_KEY, botToken: env.DISCORD_BOT_TOKEN || null };
  }
  return { enabled: true, key, telegramToken, discord, admins: parseAdmins(env.ELPIDA_BOT_ADMINS), jupiterKey: env.JUPITER_API_KEY || null, relayKey: env.RELAY_API_KEY || null, codexKey: env.CODEX_API_KEY || null, gmgnKey: env.GMGN_API_KEY?.trim() || null, ffmpegPath: env.ELPIDA_FFMPEG_PATH || 'ffmpeg', relayBackupKey: env.RELAY_API_KEY_BACKUP || null, relayFeeAddress: env.ELPIDA_RELAY_FEE_ADDRESS || null };
}

/**
 * dbPath: the SQLite file. networks: EVM networks. providerFor(net), solanaConnection(), publishMetadata(net, body),
 * solanaLauncher ({ net, connection(), tiers, execute }: apps/bots/solana/launch.mjs, or null),
 * canRun(): see BotEngine and the front-ends. Returns { engine, telegram, discord, close() } or null when off.
 */
export async function startBots({ env = process.env, dbPath, networks, providerFor, solanaConnection, solanaLauncher = null, publishMetadata, siteUrl, canRun, log = () => {}, fetchImpl, market = null, links = {} }) {
  const config = botConfig(env);
  if (!config.enabled) { log({ event: 'chat_bots_off', reason: config.reason }); return null; }
  const store = new BotStore(dbPath);
  const wallets = new WalletService({ store, masterKey: config.key });
  const codes = new CodeGuard({ store, masterKey: config.key });
  const engine = new BotEngine({ store, wallets, codes, networks, providerFor, solanaConnection, solanaLauncher, publishMetadata, siteUrl, log, market, links, admins: config.admins, jupiterKey: config.jupiterKey, relayKey: config.relayKey, codexKey: config.codexKey, gmgnKey: config.gmgnKey, ffmpegPath: config.ffmpegPath, relayBackupKey: config.relayBackupKey, relayFeeAddress: config.relayFeeAddress, ...(fetchImpl ? { fetchImpl } : {}) });
  const telegram = config.telegramToken ? await new TelegramBot({ api: new TelegramApi(config.telegramToken, { fetchImpl }), engine, canRun, log }).start() : null;
  // Admin broadcasts and messages reach Telegram users through the Telegram bot (Discord bots cannot message a user first).
  engine.deliver = async (userId, message) => {
    if (!telegram || !String(userId).startsWith('tg:')) throw Object.assign(new Error('Only Telegram users can be messaged.'), { code: 'unsupported' });
    const chatId = String(userId).slice(3), sent = await telegram.sendMessage(chatId, message);
    // A receipt (a transfer someone sent them) stays in the chat: its buttons open a new screen below it.
    if (TelegramBot.isReceipt(message.text)) telegram.remember(telegram.kept, chatId, sent?.message_id);
    return sent;
  };
  // Who a Telegram user is now, asked before a send to a username (core/send-user.mjs).
  if (telegram) engine.telegramProfile = id => telegram.api.call('getChat', { chat_id: id }, { timeoutMs: 8000 });
  const discord = config.discord ? await new DiscordBot({ api: new DiscordApi({ ...config.discord, fetchImpl }), engine, publicKey: config.discord.publicKey, canRun, log }).start() : null;
  // Take profit, stop loss and trailing stops: checked only on the server holding the failover lock.
  const stopOrders = engine.startOrders({ canRun });
  return { engine, telegram, discord, store, async close() { stopOrders(); await telegram?.stop(); store.close(); } };
}
