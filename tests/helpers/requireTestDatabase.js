// Pengaman database untuk test (Stage 2.3d, temuan M2).
//
// WAJIB menjadi import PERTAMA di setiap file test yang memakai database:
//     import "./helpers/requireTestDatabase.js";
//
// Urutan kerja (semua terjadi sebelum satu pun test berjalan):
//   1. Memuat .env (dotenv tidak menimpa variabel yang sudah ada di lingkungan).
//   2. SINKRON: memvalidasi TEST_DATABASE_URL (nama berakhiran _test, bukan database development),
//      menyimpan identitas database development (tanpa kredensial), lalu mengganti
//      process.env.DATABASE_URL dengan TEST_DATABASE_URL. Server anak mewarisi nilai ini.
//   3. Baru setelah itu src/config/database.js dimuat (dynamic import), jadi PrismaClient
//      hanya pernah melihat URL test.
//   4. SELECT DATABASE() memastikan koneksi benar-benar ke database test sebelum ada operasi tulis.
// Modul ini tidak membuat, menghapus, atau mengosongkan database.

import "dotenv/config";
import {
    DEV_IDENTITY_ENV,
    NO_DEV_IDENTITY,
    TestDatabaseGuardError,
    assertSafeTestDatabaseUrl,
    deriveDevIdentity,
    serializeIdentity,
} from "./testDatabaseGuard.js";

// --- Bagian sinkron: harus selesai sebelum `await` pertama ---
const devIdentity = deriveDevIdentity(process.env);
const testIdentity = assertSafeTestDatabaseUrl(process.env.TEST_DATABASE_URL, devIdentity);

// SELALU ditulis ulang dari hasil derivasi yang sudah divalidasi: nilai yang sudah ada di lingkungan
// (bisa palsu atau rusak) tidak dibiarkan apa adanya. "none" = tidak ada database development yang
// diketahui, supaya proses anak tidak salah menurunkan identitas development dari URL test.
process.env[DEV_IDENTITY_ENV] = devIdentity ? serializeIdentity(devIdentity) : NO_DEV_IDENTITY;

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

// --- Bagian async: verifikasi koneksi nyata sebelum test mana pun berjalan ---
const { default: prisma } = await import("../../src/config/database.js");

let connectedName;

try {
    const rows = await prisma.$queryRaw`SELECT DATABASE() AS db`;
    connectedName = String(rows?.[0]?.db ?? "").toLowerCase();
} catch {
    // Pesan error asli sengaja dibuang: bisa memuat host dan kredensial.
    throw new TestDatabaseGuardError(
        "Tidak dapat terhubung ke database test. Pastikan database ada, server MySQL/MariaDB berjalan, " +
            "dan TEST_DATABASE_URL benar."
    );
}

if (connectedName !== testIdentity.name || !connectedName.endsWith("_test")) {
    throw new TestDatabaseGuardError(
        `Koneksi aktif menunjuk ke database "${connectedName || "(tidak diketahui)"}", bukan database test yang diharapkan.`
    );
}

if (devIdentity && connectedName === devIdentity.name) {
    throw new TestDatabaseGuardError(`Koneksi aktif menunjuk ke database development "${connectedName}".`);
}
