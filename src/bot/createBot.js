// Pabrik bot Telegram (Stage 3A). Mengimpor file ini TIDAK membuka koneksi, tidak memanggil launch(),
// dan tidak membuka koneksi database (pembaca identitas disuntikkan). Satu-satunya tempat launch() dipanggil adalah src/bot.js (lewat runBot).

import { Telegraf } from "telegraf";
import { createGate } from "./middleware/gate.js";
import { createIdentity } from "./middleware/identity.js";
import { createRateLimiter } from "./rateLimiter.js";
import { registerStaticHandlers } from "./handlers/staticHandlers.js";

// Hanya jenis update ini yang diminta dari Telegram.
export const ALLOWED_UPDATES = Object.freeze(["message", "callback_query"]);

export const GENERIC_ERROR_REPLY = "Terjadi kesalahan. Silakan coba lagi.";

/**
 * @param token            token bot (sudah divalidasi oleh config/bot.js)
 * @param allowedUserIds   Set<string> tidak kosong
 * @param resolveUserId    (telegramUserId) => Promise<userId|null>, wajib (Stage 3B)
 * @param logger           dari createLogger (aman terhadap token)
 * @param rateLimiter      opsional (untuk pengujian)
 * @param telegramOptions  opsional, HANYA untuk pengujian (mis. apiRoot server palsu lokal)
 */
export function buildBot({ token, allowedUserIds, resolveUserId, logger, rateLimiter, telegramOptions, now }) {
    const bot = new Telegraf(token, {
        handlerTimeout: 30_000,
        ...(telegramOptions ? { telegram: telegramOptions } : {}),
    });

    // Pengganti penanganan error bawaan Telegraf, yang (a) mencetak SELURUH update (isi pesan pengguna)
    // dan (b) melempar ulang error sehingga polling berhenti. Di sini: hanya ringkasan tersunting,
    // dan tidak pernah melempar.
    bot.catch(async (error, ctx) => {
        logger.error("Gagal memproses update", error);

        if (ctx?.state?.telegramUserId) {
            try {
                await ctx.reply(GENERIC_ERROR_REPLY);
            } catch {
                // abaikan
            }
        }
    });

    bot.use(
        createGate({
            allowedUserIds,
            rateLimiter: rateLimiter ?? createRateLimiter(),
            logger,
            ...(now ? { now } : {}),
        })
    );

    bot.use(createIdentity({ resolveUserId, logger }));

    registerStaticHandlers(bot);

    return bot;
}
