// Gerbang keamanan bot (Stage 3A). Dipasang PERTAMA; handler hanya berjalan untuk update yang lolos.
//
// Urutan (tidak boleh diubah; tiap langkah menolak lebih awal):
//   1. Hanya jenis update yang didukung (message, callback_query). Lainnya diabaikan diam-diam.
//   2. Update tanpa pengirim (ctx.from), pengirim bot, atau chat selain "private" diabaikan diam-diam.
//      Di chat privat, id chat harus sama dengan id pengirim; bila tidak, diabaikan.
//   3. ALLOWLIST. Pengguna di luar daftar mendapat satu balasan generik (dibatasi secara global dan
//      bermemori tetap, tanpa menyimpan data per pengguna) dan TIDAK PERNAH masuk ke rate limiter.
//   4. Rate limit per pengguna (hanya pengguna yang diizinkan).
//   5. ctx.state.telegramUserId diisi dari ctx.from.id (nilai dari Telegram, bukan dari teks pesan).
//
// Gerbang ini tidak mengakses database dan tidak memakai identitas Finmate (itu tahap 3B).

const SUPPORTED_UPDATE_TYPES = new Set(["message", "callback_query"]);

export const UNAUTHORIZED_REPLY = "Maaf, bot ini bersifat pribadi.";
export const RATE_LIMITED_REPLY = "Terlalu banyak permintaan. Coba lagi sebentar lagi.";

// Penghitung global bermemori tetap (O(1)) untuk membatasi balasan/log kepada orang asing.
function createGlobalBudget({ max, windowMs, now }) {
    let windowStart = now();
    let used = 0;

    return () => {
        const current = now();

        if (current - windowStart >= windowMs) {
            windowStart = current;
            used = 0;
        }

        if (used >= max) {
            return false;
        }

        used += 1;
        return true;
    };
}

async function bestEffort(action) {
    try {
        await action();
    } catch {
        // Gagal membalas (mis. pengguna memblokir bot) tidak boleh menjatuhkan pemrosesan.
    }
}

export function createGate({
    allowedUserIds,
    rateLimiter,
    logger,
    now = Date.now,
    strangerRepliesPerMinute = 5,
}) {
    if (!(allowedUserIds instanceof Set) || allowedUserIds.size === 0) {
        // Fail-closed: tanpa allowlist yang valid, gerbang tidak boleh dibuat.
        throw new TypeError("allowedUserIds harus berupa Set yang tidak kosong");
    }

    const mayReplyToStranger = createGlobalBudget({ max: strangerRepliesPerMinute, windowMs: 60_000, now });

    return async function gate(ctx, next) {
        // 1. Jenis update
        if (!SUPPORTED_UPDATE_TYPES.has(ctx.updateType)) {
            return;
        }

        // 2. Pengirim dan chat
        const from = ctx.from;
        const chat = ctx.chat;

        if (!from || typeof from.id !== "number" || from.is_bot === true) {
            return;
        }

        if (!chat || chat.type !== "private" || chat.id !== from.id) {
            return;
        }

        const telegramUserId = String(from.id);

        // 3. Allowlist (SEBELUM rate limiter)
        if (!allowedUserIds.has(telegramUserId)) {
            if (mayReplyToStranger()) {
                logger.warn("Akses ditolak: pengguna Telegram tidak ada dalam allowlist.");

                if (ctx.updateType === "callback_query") {
                    await bestEffort(() => ctx.answerCbQuery(UNAUTHORIZED_REPLY));
                } else {
                    await bestEffort(() => ctx.reply(UNAUTHORIZED_REPLY));
                }
            }

            return;
        }

        // 4. Rate limit
        const verdict = rateLimiter.check(telegramUserId);

        if (!verdict.allowed) {
            if (verdict.notify) {
                if (ctx.updateType === "callback_query") {
                    await bestEffort(() => ctx.answerCbQuery(RATE_LIMITED_REPLY));
                } else {
                    await bestEffort(() => ctx.reply(RATE_LIMITED_REPLY));
                }
            } else if (ctx.updateType === "callback_query") {
                await bestEffort(() => ctx.answerCbQuery());
            }

            return;
        }

        // 5. Identitas Telegram yang terverifikasi oleh Telegram
        ctx.state.telegramUserId = telegramUserId;

        return next();
    };
}
