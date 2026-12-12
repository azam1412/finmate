// Pemetaan identitas kanal ke user Finmate (Stage 3B). HANYA MEMBACA: penautan dilakukan manual oleh
// pemilik lewat database (tidak ada registrasi otomatis atau self-linking).

export const TELEGRAM_PROVIDER = "TELEGRAM";

/**
 * @param db              PrismaClient
 * @param telegramUserId  String(ctx.from.id), bukan nilai dari teks pesan atau callback data
 * @returns Promise<bigint|null> userId, atau null bila belum tertaut
 */
export async function findUserIdByTelegramId(db, telegramUserId) {
    // Fail-closed: nilai kosong/undefined tidak boleh sampai ke query.
    if (typeof telegramUserId !== "string" || !/^[1-9]\d{0,15}$/.test(telegramUserId)) {
        return null;
    }

    const identity = await db.channelIdentity.findUnique({
        where: {
            provider_providerUserId: { provider: TELEGRAM_PROVIDER, providerUserId: telegramUserId },
        },
        select: { userId: true },
    });

    return identity?.userId ?? null;
}
