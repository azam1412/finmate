// Log yang aman untuk bot (Stage 3A). Tujuan: token bot TIDAK PERNAH sampai ke keluaran mana pun.
//
// Sumber kebocoran yang diketahui pada Telegraf 4.16.3:
//  - Error jaringan (FetchError) berisi URL "https://api.telegram.org/bot<TOKEN>/metode". Telegraf hanya
//    menyunting `error.message`; `error.stack` dibuat saat error dibuat sehingga TETAP memuat token.
//  - Penanganan error bawaan Telegraf mencetak seluruh update (isi pesan pengguna) dan melempar ulang error.
// Karena itu: error TIDAK PERNAH dicetak sebagai objek (tanpa stack); hanya ringkasan teks yang sudah
// disunting. Semua teks log melewati redactSecrets().

const BOT_URL_PATTERN = /\/(bot|user)\d+:[^/\s"']+/g;
const TOKEN_LIKE_PATTERN = /\d{6,12}:[A-Za-z0-9_-]{30,}/g;
const MAX_SUMMARY_LENGTH = 300;

export function redactSecrets(input, secrets = []) {
    let text = String(input ?? "");

    for (const secret of secrets) {
        if (typeof secret === "string" && secret.length >= 8) {
            text = text.split(secret).join("[REDACTED]");
        }
    }

    return text.replace(BOT_URL_PATTERN, "/$1[REDACTED]").replace(TOKEN_LIKE_PATTERN, "[REDACTED]");
}

// Ringkasan satu baris untuk error apa pun: "Nama: pesan (kode)". Tanpa stack, tanpa payload, tanpa
// objek `on`/`response` milik TelegramError.
export function summarizeError(error, secrets = []) {
    let summary;

    if (error instanceof Error) {
        const code = error.code !== undefined && error.code !== null ? ` [${String(error.code)}]` : "";
        summary = `${error.name}: ${error.message}${code}`;
    } else {
        summary = `Non-Error: ${String(error)}`;
    }

    return redactSecrets(summary, secrets).slice(0, MAX_SUMMARY_LENGTH);
}

// out: objek dengan log/warn/error (default console). Semua method menerima teks, bukan objek.
export function createLogger({ secrets = [], out = console } = {}) {
    const clean = (message) => redactSecrets(message, secrets);

    return {
        info: (message) => out.log(clean(message)),
        warn: (message) => out.warn(clean(message)),
        error: (message, error) => {
            const suffix = error === undefined ? "" : ` -> ${summarizeError(error, secrets)}`;
            out.error(`${clean(message)}${suffix}`);
        },
    };
}
