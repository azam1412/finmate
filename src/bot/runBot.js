// Menjalankan bot dan menangani shutdown (Stage 3A). Dipisahkan dari src/bot.js supaya bisa diuji
// dengan bot palsu tanpa jaringan.
//
// Perilaku Telegraf 4.16.3 (diperiksa pada kode terpasang): launch() baru selesai SETELAH polling
// berhenti; stop() melempar "Bot is not running!" bila dipanggil sebelum polling dimulai.

import { ALLOWED_UPDATES } from "./createBot.js";

/**
 * @returns Promise<number> kode keluar yang disarankan (0 = berhenti normal, 1 = gagal)
 */
export async function runBot({
    bot,
    logger,
    signalSource = process,
    exit = process.exit,
    forceExitMs = 10_000,
}) {
    let stopping = false;
    let forceTimer;

    const onSignal = (signal) => {
        if (stopping) {
            return;
        }

        stopping = true;
        logger.info(`Menerima ${signal}, menghentikan bot...`);

        try {
            bot.stop(signal);
        } catch {
            // Polling belum dimulai (mis. masih menghubungi Telegram): tidak ada pekerjaan yang berjalan.
            exit(0);
            return;
        }

        // Pengaman bila polling tidak berhenti: keluar paksa (timer tidak menahan proses).
        forceTimer = setTimeout(() => exit(0), forceExitMs);
        forceTimer.unref?.();
    };

    const onSigint = () => onSignal("SIGINT");
    const onSigterm = () => onSignal("SIGTERM");

    signalSource.on("SIGINT", onSigint);
    signalSource.on("SIGTERM", onSigterm);

    try {
        logger.info("Menghubungkan bot ke Telegram (long polling)...");
        await bot.launch({ allowedUpdates: [...ALLOWED_UPDATES] });

        // launch() selesai = polling berhenti.
        logger.info("Bot berhenti.");
        return 0;
    } catch (error) {
        if (stopping) {
            return 0;
        }

        logger.error("Bot gagal dijalankan", error);
        return 1;
    } finally {
        clearTimeout(forceTimer);
        signalSource.off("SIGINT", onSigint);
        signalSource.off("SIGTERM", onSigterm);
    }
}
