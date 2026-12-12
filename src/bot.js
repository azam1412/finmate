// Titik masuk untuk MENJALANKAN bot Telegram (npm run bot). Berjalan sebagai proses terpisah dari
// server Express (src/server.js). Satu-satunya file yang memicu launch() (lewat runBot).
//
// Stage 3B/3C: database hanya DIBACA (identitas Telegram, saldo, transaksi). Belum ada penulisan.

import "dotenv/config";
import { BotConfigError, findUnsafeDebugSetting, resolveBotConfig } from "./config/bot.js";
import { createLogger } from "./bot/safeLog.js";
import { buildBot } from "./bot/createBot.js";
import { runBot } from "./bot/runBot.js";

// Logger sementara (tanpa rahasia yang diketahui) untuk kegagalan sebelum token tervalidasi.
// Pesan BotConfigError tidak pernah memuat nilai konfigurasi.
const earlyLogger = createLogger();

const debugProblem = findUnsafeDebugSetting(process.env);

if (debugProblem) {
    earlyLogger.error(`Bot tidak dijalankan: ${debugProblem}`);
    process.exit(1);
}

let config;

try {
    config = resolveBotConfig(process.env);
} catch (error) {
    if (error instanceof BotConfigError) {
        earlyLogger.error(`Bot tidak dijalankan: ${error.message}`);
    } else {
        earlyLogger.error("Bot tidak dijalankan: konfigurasi gagal dibaca", error);
    }

    process.exit(1);
}

const logger = createLogger({ secrets: [config.token] });

// Jaring pengaman terakhir: jangan biarkan Node mencetak error mentah (stack dapat memuat token).
process.on("uncaughtException", (error) => {
    logger.error("Kesalahan tak tertangani", error);
    process.exit(1);
});

process.on("unhandledRejection", (reason) => {
    logger.error("Penolakan promise tak tertangani", reason);
    process.exit(1);
});

// Diimpor SETELAH konfigurasi tervalidasi: memuat Prisma Client dapat ikut memuat .env.
let prisma;

try {
    ({ default: prisma } = await import("./config/database.js"));
    await prisma.$connect();
} catch (error) {
    // Hanya kode error: pesan Prisma dapat memuat alamat server database.
    logger.error(`Bot tidak dijalankan: database tidak dapat dihubungi (${error?.errorCode ?? error?.name})`);
    process.exit(1);
}

const { findUserIdByTelegramId } = await import("./services/identityService.js");
const { getWalletBalances } = await import("./services/balanceService.js");
const { listTransactions } = await import("./services/transactionQueryService.js");
const { getWalletLabels, getCategoryLabels } = await import("./services/displayLookupService.js");

const bot = buildBot({
    token: config.token,
    allowedUserIds: config.allowedUserIds,
    resolveUserId: (telegramUserId) => findUserIdByTelegramId(prisma, telegramUserId),
    // Stage 3C: hanya fungsi BACA. Semua menerima userId internal dari middleware identitas.
    reads: {
        getWalletBalances: (userId) => getWalletBalances(prisma, userId),
        listTransactions: (userId, query) => listTransactions(userId, query),
        getWalletLabels: (userId, ids) => getWalletLabels(prisma, userId, ids),
        getCategoryLabels: (userId, ids) => getCategoryLabels(prisma, userId, ids),
    },
    timeZone: config.timeZone,
    logger,
});

const code = await runBot({ bot, logger });

await prisma.$disconnect();

process.exit(code);
