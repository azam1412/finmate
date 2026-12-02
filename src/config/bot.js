// Konfigurasi bot Telegram (Stage 3A). FUNGSI MURNI: tidak membaca .env, tidak membuka jaringan,
// tidak menyentuh database. Dipakai oleh src/bot.js.
//
// ATURAN KEAMANAN:
//  - Pesan error TIDAK PERNAH memuat nilai yang dibaca (token, atau isi daftar ID). Nilai itu bisa
//    berupa rahasia yang salah tempel, jadi hanya posisi/jenis kesalahannya yang disebut.
//  - Fail-closed: token kosong/rusak, atau TELEGRAM_ALLOWED_USER_IDS kosong/rusak, membuat konfigurasi
//    DITOLAK. Tidak ada keadaan "daftar kosong = semua orang boleh".

export class BotConfigError extends Error {
    constructor(message) {
        super(message);
        this.name = "BotConfigError";
    }
}

// Bentuk token BotFather: "<angka bot>:<karakter acak>". Hanya bentuknya yang diperiksa (bukan keasliannya).
const TOKEN_PATTERN = /^\d{6,12}:[A-Za-z0-9_-]{30,60}$/;

// ID pengguna Telegram: bilangan bulat positif (ID negatif = grup/channel, tidak diterima).
const USER_ID_PATTERN = /^[1-9]\d{0,14}$/;

export const MAX_ALLOWED_USERS = 50;

export function parseBotToken(raw) {
    const text = typeof raw === "string" ? raw.trim() : "";

    if (text === "") {
        throw new BotConfigError("TELEGRAM_BOT_TOKEN belum diisi.");
    }

    if (!TOKEN_PATTERN.test(text)) {
        throw new BotConfigError("TELEGRAM_BOT_TOKEN formatnya tidak valid (nilainya sengaja tidak ditampilkan).");
    }

    return text;
}

// Mengembalikan Set<string> berisi ID Telegram yang diizinkan. Melempar BotConfigError bila daftar
// kosong atau SATU PUN item tidak valid (tidak ada item yang diam-diam dibuang).
export function parseAllowedUserIds(raw) {
    const text = typeof raw === "string" ? raw.trim() : "";

    if (text === "") {
        throw new BotConfigError(
            "TELEGRAM_ALLOWED_USER_IDS belum diisi. Isi dengan ID Telegram pemilik (angka, dipisah koma). " +
                "Tanpa daftar ini bot tidak melayani siapa pun."
        );
    }

    const items = text.split(",").map((item) => item.trim());
    const ids = new Set();

    items.forEach((item, index) => {
        if (!USER_ID_PATTERN.test(item)) {
            // Isi item sengaja tidak ditampilkan; cukup posisinya.
            throw new BotConfigError(
                `TELEGRAM_ALLOWED_USER_IDS tidak valid: item ke-${index + 1} harus berupa ID Telegram berupa angka positif ` +
                    "(tanpa spasi di dalamnya, tanpa item kosong)."
            );
        }

        ids.add(item);
    });

    if (ids.size > MAX_ALLOWED_USERS) {
        throw new BotConfigError(`TELEGRAM_ALLOWED_USER_IDS berisi lebih dari ${MAX_ALLOWED_USERS} ID.`);
    }

    return ids;
}

// Mengembalikan { token, allowedUserIds } atau melempar BotConfigError.
export function resolveBotConfig(env) {
    return {
        token: parseBotToken(env.TELEGRAM_BOT_TOKEN),
        allowedUserIds: parseAllowedUserIds(env.TELEGRAM_ALLOWED_USER_IDS),
    };
}

// Pustaka "debug" (dipakai Telegraf) mencetak error lengkap beserta stack-nya bila DEBUG memuat telegraf.
// Stack error jaringan bisa memuat URL API yang berisi token. Karena itu mode tersebut ditolak.
// Mengembalikan teks alasan, atau null bila aman.
export function findUnsafeDebugSetting(env) {
    const items = String(env.DEBUG ?? "")
        .split(/[\s,]+/)
        .filter((item) => item !== "" && !item.startsWith("-"));

    if (items.some((item) => item === "*" || /telegraf/i.test(item))) {
        return "Variabel lingkungan DEBUG mengaktifkan log Telegraf, yang dapat mencetak token bot. Hapus DEBUG lalu jalankan ulang.";
    }

    return null;
}
