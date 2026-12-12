// Identitas Finmate (Stage 3B). Dipasang SETELAH gate, jadi hanya pengguna yang lolos allowlist dan
// rate limiter yang memicu pembacaan database.
//
// - Tanpa cache: mencabut tautan di database langsung berlaku pada pesan berikutnya.
// - Belum tertaut: satu balasan generik, handler tidak dijalankan.
// - Database gagal: handler tidak dijalankan. Detail error Prisma (bisa memuat argumen query atau alamat
//   server) sengaja dibuang; hanya kodenya yang diteruskan ke bot.catch.

export const NOT_LINKED_REPLY = "Akun Telegram ini belum tertaut ke Finmate.";

export class IdentityLookupError extends Error {
    constructor(code) {
        super("Gagal memeriksa identitas pengguna");
        this.name = "IdentityLookupError";
        this.code = code;
    }
}

export function createIdentity({ resolveUserId, logger }) {
    if (typeof resolveUserId !== "function") {
        // Fail-closed: bot tidak boleh dibuat tanpa pemeriksaan identitas.
        throw new TypeError("resolveUserId harus berupa fungsi");
    }

    return async function identity(ctx, next) {
        let userId;

        try {
            userId = await resolveUserId(ctx.state.telegramUserId);
        } catch (error) {
            throw new IdentityLookupError(error?.code ?? error?.errorCode);
        }

        if (userId === null || userId === undefined) {
            logger.warn("Akses ditolak: pengguna Telegram belum tertaut.");

            try {
                if (ctx.updateType === "callback_query") {
                    await ctx.answerCbQuery(NOT_LINKED_REPLY);
                } else {
                    await ctx.reply(NOT_LINKED_REPLY);
                }
            } catch {
                // Gagal membalas tidak boleh menjatuhkan pemrosesan.
            }

            return;
        }

        // Dipakai tahap berikutnya sebagai satu-satunya sumber userId.
        ctx.state.userId = userId;

        return next();
    };
}
