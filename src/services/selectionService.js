// Daftar pilihan untuk pencatatan transaksi (Stage 3D). HANYA MEMBACA.
//
// Aturan ownership sama dengan service pembuatan transaksi:
//  - dompet: milik user DAN aktif (lockWallets);
//  - kategori: milik user ATAU bersama (userId null), dengan tipe yang sama dengan transaksi
//    (assertCategoryUsable).
// Daftar ini hanya untuk tampilan. Validasi yang menentukan tetap di service pembuatan.

const CATEGORY_TYPES = ["INCOME", "EXPENSE"];

/**
 * @param db      PrismaClient
 * @param userId  BigInt (dari identitas terverifikasi)
 * @returns Array<{ id: BigInt, name, type }> terurut menurut id
 */
export async function listActiveWallets(db, userIdInput) {
    const userId = BigInt(userIdInput);

    return db.wallet.findMany({
        where: { userId, isActive: true },
        select: { id: true, name: true, type: true },
        orderBy: { id: "asc" },
    });
}

/**
 * @param type  "INCOME" | "EXPENSE"
 * @returns Array<{ id: BigInt, name }> terurut menurut id
 */
export async function listUsableCategories(db, userIdInput, type) {
    const userId = BigInt(userIdInput);

    // Fail-closed: tanpa tipe yang dikenal, Prisma akan mengabaikan filter (undefined).
    if (!CATEGORY_TYPES.includes(type)) {
        throw new TypeError("type harus INCOME atau EXPENSE");
    }

    return db.category.findMany({
        where: { type, OR: [{ userId }, { userId: null }] },
        select: { id: true, name: true },
        orderBy: { id: "asc" },
    });
}
