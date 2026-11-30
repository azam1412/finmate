// Aturan keselamatan database untuk pengujian (Stage 2.3d, temuan M2).
//
// File ini FUNGSI MURNI: tidak membaca .env, tidak terhubung ke database, tidak mengubah process.env.
// Efek sampingnya (memuat .env, mengganti DATABASE_URL, SELECT DATABASE()) ada di
// requireTestDatabase.js, yang memakai fungsi-fungsi di sini.
//
// Pesan error TIDAK PERNAH memuat URL, user, password, ataupun host. Paling banyak nama database.

// Identitas database development (host|port|nama, TANPA kredensial) disimpan di process.env
// oleh requireTestDatabase.js, supaya masih bisa dibandingkan setelah DATABASE_URL diganti.
// Nilainya divalidasi ketat saat dibaca (lihat deriveDevIdentity).
export const DEV_IDENTITY_ENV = "FINMATE_DEV_DB_IDENTITY";

export class TestDatabaseGuardError extends Error {
    constructor(reason) {
        super(formatGuardFailure(reason));
        this.name = "TestDatabaseGuardError";
        this.reason = reason;
    }
}

const TEST_NAME_PATTERN = /^[a-z0-9][a-z0-9_]*_test$/;

// Semua alamat ini menunjuk ke komputer yang sama, jadi dianggap satu host.
function isLocalHost(host) {
    return host === "localhost" || host === "::1" || host === "0.0.0.0" || /^127(\.\d{1,3}){3}$/.test(host);
}

export function normalizeHost(hostname) {
    let host = String(hostname ?? "").trim().toLowerCase();

    if (host.startsWith("[") && host.endsWith("]")) {
        host = host.slice(1, -1);
    }

    host = host.replace(/\.+$/, "");

    return isLocalHost(host) ? "local" : host;
}

// Mengembalikan { host, port, name, hasSocket } atau null bila bukan URL mysql yang valid.
// Sengaja tidak melempar error bawaan URL karena pesannya bisa memuat isi URL.
export function parseDatabaseUrl(raw) {
    if (typeof raw !== "string" || raw.trim() === "") {
        return null;
    }

    let url;

    try {
        url = new URL(raw.trim());
    } catch {
        return null;
    }

    if (url.protocol !== "mysql:" || url.hostname === "") {
        return null;
    }

    let name = "";

    try {
        name = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    } catch {
        return null;
    }

    return {
        host: normalizeHost(url.hostname),
        port: url.port === "" ? 3306 : Number(url.port),
        name: name.toLowerCase(),
        hasSocket: url.searchParams.has("socket"),
    };
}

// --- Identitas database development yang disimpan di lingkungan (FINMATE_DEV_DB_IDENTITY) ---
// Format ketat: "host|port|nama". Nilai ini diwariskan ke proses anak, jadi BUKAN sumber yang
// dipercaya begitu saja: formatnya divalidasi, dan DATABASE_URL yang asli lebih diutamakan.

// Penanda: guard sudah berjalan dan tidak ada database development yang diketahui.
export const NO_DEV_IDENTITY = "none";

const MAX_IDENTITY_LENGTH = 400;
const IDENTITY_HOST_PATTERN = /^(?:local|[a-z0-9._:\-[\]]{1,255})$/;
const IDENTITY_PORT_PATTERN = /^[1-9][0-9]{0,4}$/;
const IDENTITY_NAME_PATTERN = /^[^|\s\x00-\x1f\x7f]{1,64}$/;

function isValidIdentity(identity) {
    return (
        identity !== null &&
        typeof identity === "object" &&
        typeof identity.host === "string" &&
        IDENTITY_HOST_PATTERN.test(identity.host) &&
        Number.isInteger(identity.port) &&
        identity.port >= 1 &&
        identity.port <= 65535 &&
        typeof identity.name === "string" &&
        IDENTITY_NAME_PATTERN.test(identity.name)
    );
}

// Melempar bila identitas tidak dapat direkam dengan aman (supaya tidak pernah menulis nilai rusak).
export function serializeIdentity(identity) {
    if (!isValidIdentity(identity)) {
        throw new TestDatabaseGuardError(
            "Identitas database development tidak dapat direkam dengan aman (host, port, atau nama tidak valid)."
        );
    }

    return `${identity.host}|${identity.port}|${identity.name}`;
}

// Mengembalikan { host, port, name } atau null bila format TIDAK persis sesuai.
function parseIdentity(text) {
    if (typeof text !== "string" || text.length > MAX_IDENTITY_LENGTH) {
        return null;
    }

    const parts = text.split("|");

    if (parts.length !== 3 || !IDENTITY_PORT_PATTERN.test(parts[1])) {
        return null;
    }

    const identity = { host: parts[0], port: Number(parts[1]), name: parts[2] };

    return isValidIdentity(identity) ? identity : null;
}

// Hasil: { kind: "absent" | "none" | "identity" | "malformed", identity? }
function readStoredIdentity(raw) {
    if (raw === undefined || raw === "") {
        return { kind: "absent" };
    }

    if (raw === NO_DEV_IDENTITY) {
        return { kind: "none" };
    }

    const identity = parseIdentity(raw);

    return identity ? { kind: "identity", identity } : { kind: "malformed" };
}

// Identitas database development, atau null bila tidak diketahui. Urutan kepercayaan:
//   1. DATABASE_URL yang masih asli (bukan hasil penggantian oleh guard). Ini sumber terpercaya;
//      nilai FINMATE_DEV_DB_IDENTITY (palsu atau tidak) diabaikan.
//   2. Identitas tersimpan yang formatnya valid (dipakai proses anak, yang DATABASE_URL-nya sudah
//      diganti guard ke URL test), atau penanda "none" -> null.
//   3. Nilai tersimpan rusak/tidak ada: fallback ke DATABASE_URL. Bila DATABASE_URL itu sudah hasil
//      penggantian guard, hasilnya identitas database TEST sehingga database test ditolak (gagal
//      ke arah aman), bukan proteksi yang diam-diam mati.
export function deriveDevIdentity(env) {
    const stored = readStoredIdentity(env[DEV_IDENTITY_ENV]);
    const parsedUrl = parseDatabaseUrl(env.DATABASE_URL);
    const fromUrl = parsedUrl ? { host: parsedUrl.host, port: parsedUrl.port, name: parsedUrl.name } : null;

    // DATABASE_URL yang persis sama dengan TEST_DATABASE_URL adalah hasil penggantian oleh guard.
    const urlSwappedByGuard =
        typeof env.TEST_DATABASE_URL === "string" &&
        env.TEST_DATABASE_URL !== "" &&
        env.TEST_DATABASE_URL === env.DATABASE_URL;

    if (fromUrl && !urlSwappedByGuard) {
        return fromUrl;
    }

    if (stored.kind === "identity") {
        return stored.identity;
    }

    if (stored.kind === "none") {
        return null;
    }

    return fromUrl;
}

// Memeriksa satu URL database. Mengembalikan { host, port, name } bila AMAN dipakai untuk test,
// atau melempar TestDatabaseGuardError. `label` hanya untuk pesan (nama variabel / konteks).
export function assertSafeTestDatabaseUrl(rawUrl, devIdentity, label = "TEST_DATABASE_URL") {
    if (typeof rawUrl !== "string" || rawUrl.trim() === "") {
        throw new TestDatabaseGuardError(`${label} belum diisi.`);
    }

    const parsed = parseDatabaseUrl(rawUrl);

    if (!parsed) {
        throw new TestDatabaseGuardError(`${label} bukan URL mysql:// yang valid.`);
    }

    if (parsed.hasSocket) {
        throw new TestDatabaseGuardError(`${label} memakai parameter "socket", yang tidak didukung untuk test.`);
    }

    if (!Number.isInteger(parsed.port) || parsed.port < 1 || parsed.port > 65535) {
        throw new TestDatabaseGuardError(`${label} memiliki port yang tidak valid.`);
    }

    if (!TEST_NAME_PATTERN.test(parsed.name)) {
        throw new TestDatabaseGuardError(
            `Nama database "${parsed.name}" pada ${label} tidak berakhiran "_test" ` +
                "(hanya boleh berisi huruf, angka, dan _; huruf besar-kecil tidak dibedakan)."
        );
    }

    // Aturan ketat: nama yang sama dengan database development ditolak di host dan port mana pun.
    // Ini mencakup kasus (host, port, nama) yang sama persis.
    if (devIdentity && parsed.name === devIdentity.name) {
        throw new TestDatabaseGuardError(
            `Nama database "${parsed.name}" pada ${label} sama dengan database development. ` +
                "Database test harus punya nama berbeda, di host mana pun. " +
                `(Jika Anda tidak menyamakannya, periksa atau hapus variabel lingkungan ${DEV_IDENTITY_ENV}.)`
        );
    }

    return { host: parsed.host, port: parsed.port, name: parsed.name };
}

export function formatGuardFailure(reason) {
    return [
        "PENGUJIAN DIBATALKAN: database test belum aman/siap. Tidak ada data yang disentuh.",
        `Alasan: ${reason}`,
        "",
        "Cara menyiapkan database test:",
        '  1. Buat database KOSONG khusus test. Namanya WAJIB berakhiran "_test", contoh: finmate_test.',
        "  2. Terapkan migration ke database itu: arahkan DATABASE_URL SEMENTARA (hanya di terminal itu) ke finmate_test,",
        "     lalu jalankan: npx prisma migrate deploy",
        '  3. Tambahkan ke file .env: TEST_DATABASE_URL="mysql://USER:PASSWORD@localhost:3306/finmate_test"',
        "     (ganti USER dan PASSWORD; jangan menyalin nilai DATABASE_URL development).",
        "Test tidak membuat atau menghapus database, dan hanya menghapus data yang dibuatnya sendiri.",
    ].join("\n");
}
