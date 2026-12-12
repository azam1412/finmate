// Stage 3C: format tampilan bot (fungsi murni, tanpa database dan tanpa jaringan).

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { formatBalances, formatDate, formatRupiah, formatTransaction, formatTransactionPage } from "../src/bot/format.js";

// Meniru Prisma.Decimal: objek dengan toFixed (tanpa mengimpor Prisma di tes tanpa database).
const decimal = (text) => ({ toFixed: (digits) => Number(text).toFixed(digits) });

describe("formatRupiah", () => {
    test("string dan Decimal; pemisah ribuan titik; sen hanya bila ada", () => {
        assert.equal(formatRupiah("0.00"), "Rp 0");
        assert.equal(formatRupiah("25000.00"), "Rp 25.000");
        assert.equal(formatRupiah("1250000.00"), "Rp 1.250.000");
        assert.equal(formatRupiah("1250000.5"), "Rp 1.250.000,50");
        assert.equal(formatRupiah("999999999999.99"), "Rp 999.999.999.999,99");
        assert.equal(formatRupiah(decimal("150000.5")), "Rp 150.000,50");
        assert.equal(formatRupiah("-5000.00"), "-Rp 5.000");
        assert.equal(formatRupiah("-0.00"), "Rp 0");
    });

    test("nilai tidak dikenal tidak pernah tampil mentah (BigInt, Number, objek, teks acak)", () => {
        for (const value of [10n, 25000, null, undefined, {}, "abc", "1e5", "1,5", "12.345"]) {
            assert.equal(formatRupiah(value), "Rp -");
        }
    });
});

describe("formatDate", () => {
    test("memakai zona waktu tampilan (batas hari berbeda antar zona)", () => {
        const instant = new Date("2026-12-12T20:00:00.000Z"); // 13 Des 03:00 WIB, 12 Des 20:00 UTC
        assert.equal(formatDate(instant, "Asia/Jakarta"), "13 Des 2026");
        assert.equal(formatDate(instant, "UTC"), "12 Des 2026");
    });

    test("tanggal tidak valid -> '-'", () => {
        assert.equal(formatDate(new Date("x"), "UTC"), "-");
        assert.equal(formatDate("2026-12-12", "UTC"), "-");
    });
});

describe("formatBalances", () => {
    test("daftar dompet; tanpa dompet -> pesan informatif", () => {
        const text = formatBalances([
            { name: "Tunai", type: "CASH", balance: "100000.00" },
            { name: "Bank", type: "BANK", balance: decimal("2500000") },
        ]);
        assert.match(text, /Tunai \(Tunai\)\n {2}Rp 100\.000/);
        assert.match(text, /Bank \(Bank\)\n {2}Rp 2\.500\.000/);
        assert.match(formatBalances([]), /Belum ada dompet aktif/);
    });
});

describe("formatTransaction", () => {
    const base = { transactionDate: new Date("2026-12-10T05:00:00Z"), status: "CONFIRMED" };
    const names = { walletName: (id) => ({ 1n: "Tunai", 2n: "Bank" })[id], categoryName: (id) => ({ 5n: "Makan" })[id], timeZone: "Asia/Jakarta" };

    test("pengeluaran: tanggal, jenis, nominal, kategori, dompet, deskripsi dipendekkan", () => {
        const text = formatTransaction(
            { ...base, type: "EXPENSE", amount: "25000.00", walletId: 1n, categoryId: 5n, description: `  makan\n siang ${"x".repeat(80)}` },
            { ...names, number: 3, showStatus: false }
        );
        const [head, amount, detail, desc] = text.split("\n");
        assert.equal(head, "3. 10 Des 2026 · Pengeluaran");
        assert.equal(amount.trim(), "Rp 25.000");
        assert.equal(detail.trim(), "Makan · Tunai");
        assert.ok(desc.includes("makan siang") && desc.includes("…") && desc.length < 60);
    });

    test("transfer: dompet asal → tujuan, tanpa kategori; status ditampilkan bila diminta", () => {
        const text = formatTransaction(
            { ...base, type: "TRANSFER", amount: "1000.00", walletId: 1n, destinationWalletId: 2n, categoryId: null, status: "PENDING" },
            { ...names, number: 1, showStatus: true }
        );
        assert.match(text, /Transfer · ⏳ Menunggu/);
        assert.match(text, /Tunai → Bank/);
        assert.ok(!text.includes("kategori"));
    });

    test("label tidak ditemukan: teks netral, tidak pernah menampilkan id mentah", () => {
        const text = formatTransaction(
            { ...base, type: "INCOME", amount: "1.00", walletId: 99n, categoryId: 98n },
            { ...names, number: 1, showStatus: false }
        );
        assert.match(text, /Kategori tidak diketahui · Dompet tidak diketahui/);
        assert.ok(!/\b9[89]\b/.test(text));
    });

    test("halaman kosong -> teks kosong yang diberikan; halaman berisi memuat judul dan penomoran lanjutan", () => {
        const options = { ...names, title: "Riwayat", emptyText: "Kosong", showStatus: true };
        assert.equal(formatTransactionPage({ ...options, transactions: [], pagination: { page: 1, limit: 5, total: 0, totalPages: 0 } }), "Kosong");

        const text = formatTransactionPage({
            ...options,
            transactions: [{ ...base, type: "INCOME", amount: "1.00", walletId: 1n, categoryId: 5n }],
            pagination: { page: 2, limit: 5, total: 6, totalPages: 2 },
        });
        assert.match(text, /^Riwayat \(halaman 2\/2, total 6\)/);
        assert.match(text, /\n6\. /);
    });
});
