// Pembatas laju (Stage 3A): jendela tetap per kunci, di memori, dengan penyimpanan BERBATAS.
//
// - Tidak memakai timer (tidak menahan proses tetap hidup); entri kedaluwarsa dibersihkan secara lazy
//   setiap pemanggilan check().
// - Jumlah kunci dibatasi maxKeys. Bila penuh dan tidak ada entri kedaluwarsa, kunci BARU ditolak
//   (gagal ke arah aman) alih-alih memori bertambah tanpa batas.
// - Dipakai HANYA untuk pengguna yang sudah lolos allowlist, sehingga jumlah kuncinya sudah dibatasi
//   oleh ukuran allowlist; batas ini adalah lapis kedua.
//
// check(key) -> { allowed, notify }
//   allowed: boleh diproses.
//   notify : true tepat SEKALI per jendela, saat batas pertama kali terlewati (untuk satu peringatan).

export function createRateLimiter({ limit = 20, windowMs = 60_000, maxKeys = 1000, now = Date.now } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || !Number.isInteger(windowMs) || windowMs < 1 || !Number.isInteger(maxKeys) || maxKeys < 1) {
        throw new TypeError("limit, windowMs, dan maxKeys harus bilangan bulat positif");
    }

    const entries = new Map(); // key -> { windowStart, count, notified }

    function purgeExpired(current) {
        for (const [key, entry] of entries) {
            if (current - entry.windowStart >= windowMs) {
                entries.delete(key);
            }
        }
    }

    return {
        check(key) {
            const current = now();

            // Pembersihan hanya saat penyimpanan hampir penuh, supaya biaya per pemanggilan kecil.
            if (entries.size >= maxKeys) {
                purgeExpired(current);
            }

            let entry = entries.get(key);

            if (entry && current - entry.windowStart >= windowMs) {
                entries.delete(key);
                entry = undefined;
            }

            if (!entry) {
                if (entries.size >= maxKeys) {
                    return { allowed: false, notify: false };
                }

                entry = { windowStart: current, count: 0, notified: false };
                entries.set(key, entry);
            }

            entry.count += 1;

            if (entry.count <= limit) {
                return { allowed: true, notify: false };
            }

            const notify = !entry.notified;
            entry.notified = true;

            return { allowed: false, notify };
        },

        // Hanya untuk pengujian/diagnostik.
        size() {
            return entries.size;
        },
    };
}
