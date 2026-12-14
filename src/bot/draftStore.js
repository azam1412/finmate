// Penyimpanan draft pencatatan (Stage 3D): di memori, satu draft per pengguna, BERBATAS dan
// KEDALUWARSA. Tanpa timer; entri lama dibersihkan secara lazy. Restart bot menghapus semua draft
// (tidak ada data yang sudah tersimpan yang hilang: transaksi PENDING ada di database).

import { randomBytes } from "node:crypto";

export const DRAFT_TTL_MS = 15 * 60_000;

export function createDraftStore({ ttlMs = DRAFT_TTL_MS, maxDrafts = 1000, now = Date.now } = {}) {
    const drafts = new Map(); // key pemilik -> draft

    function purgeExpired() {
        const current = now();

        for (const [key, draft] of drafts) {
            if (current >= draft.expiresAt) {
                drafts.delete(key);
            }
        }
    }

    return {
        // Draft baru selalu mengganti draft lama milik pengguna yang sama.
        start(key, data) {
            drafts.delete(key);
            purgeExpired();

            // Penuh: buang yang paling lama (urutan sisip Map).
            while (drafts.size >= maxDrafts) {
                drafts.delete(drafts.keys().next().value);
            }

            const draft = { ...data, id: randomBytes(8).toString("hex"), expiresAt: now() + ttlMs };
            drafts.set(key, draft);

            return draft;
        },

        // userId wajib cocok: bila tautan Telegram dipindah ke user lain, draft lama tidak boleh dipakai.
        get(key, userId) {
            const draft = drafts.get(key);

            if (!draft) {
                return undefined;
            }

            if (now() >= draft.expiresAt || draft.userId !== userId) {
                drafts.delete(key);
                return undefined;
            }

            return draft;
        },

        // Memperpanjang masa berlaku setelah langkah yang sah.
        touch(draft) {
            draft.expiresAt = now() + ttlMs;
        },

        delete(key) {
            return drafts.delete(key);
        },

        size() {
            return drafts.size;
        },
    };
}
