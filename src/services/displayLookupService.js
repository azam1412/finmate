// Label tampilan untuk dompet dan kategori (Stage 3C). HANYA MEMBACA, tanpa aturan bisnis.
//
// Dipakai antarmuka (bot) untuk menampilkan nama dan tipe, karena service saldo dan service query
// transaksi hanya mengembalikan id. Setiap query WAJIB dibatasi userId; id milik user lain
// diperlakukan sama dengan id yang tidak ada (tidak muncul di hasil).

/**
 * @param db         PrismaClient
 * @param userId     BigInt (dari identitas terverifikasi)
 * @param walletIds  daftar id dompet (BigInt/string/number)
 * @returns Map<BigInt id, { name, type }>
 */
export async function getWalletLabels(db, userIdInput, walletIds) {
    const userId = BigInt(userIdInput);
    const ids = [...new Set(walletIds.map((id) => BigInt(id)))];

    if (ids.length === 0) {
        return new Map();
    }

    const rows = await db.wallet.findMany({
        where: { userId, id: { in: ids } },
        select: { id: true, name: true, type: true },
    });

    return new Map(rows.map((row) => [row.id, { name: row.name, type: row.type }]));
}

/**
 * Kategori bisa milik user atau bersama (userId null, hasil seed).
 * @returns Map<BigInt id, { name }>
 */
export async function getCategoryLabels(db, userIdInput, categoryIds) {
    const userId = BigInt(userIdInput);
    const ids = [...new Set(categoryIds.map((id) => BigInt(id)))];

    if (ids.length === 0) {
        return new Map();
    }

    const rows = await db.category.findMany({
        where: { id: { in: ids }, OR: [{ userId }, { userId: null }] },
        select: { id: true, name: true },
    });

    return new Map(rows.map((row) => [row.id, { name: row.name }]));
}
