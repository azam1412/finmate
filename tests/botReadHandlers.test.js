// Stage 3C: handler baca-saja lewat server Telegram palsu lokal, dengan `reads` palsu (tanpa database).

import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { buildBot } from "../src/bot/createBot.js";
import { createRateLimiter } from "../src/bot/rateLimiter.js";
import { createLogger } from "../src/bot/safeLog.js";
import { READ_TEXTS } from "../src/bot/handlers/readHandlers.js";
import { TEXTS } from "../src/bot/handlers/staticHandlers.js";
import { NOT_LINKED_REPLY } from "../src/bot/middleware/identity.js";
import { FAKE_TOKEN, callbackUpdate, captureOut, privateMessage, startFakeTelegram } from "./helpers/fakeTelegram.js";

const OWNER = 111;
const USER_ID = 42n;
const decimal = (text) => ({ toFixed: (digits) => Number(text).toFixed(digits) });

const tx = (n, extra = {}) => ({
    id: BigInt(n),
    userId: USER_ID,
    walletId: 1n,
    destinationWalletId: null,
    categoryId: 5n,
    type: "EXPENSE",
    amount: decimal("25000"),
    description: `item ${n}`,
    transactionDate: new Date("2026-12-10T05:00:00Z"),
    status: "PENDING",
    ...extra,
});

describe("Cek Saldo, Cek Transaksi, Riwayat", () => {
    let fake;
    let bot;
    let log;
    let calls;
    let state;

    before(async () => {
        fake = await startFakeTelegram();
        log = captureOut();
        bot = buildBot({
            token: FAKE_TOKEN,
            allowedUserIds: new Set([String(OWNER)]),
            resolveUserId: async (id) => (id === String(OWNER) ? USER_ID : null),
            reads: {
                getWalletBalances: async (userId) => (calls.push(["balances", userId]), state.balances()),
                listTransactions: async (userId, query) => (calls.push(["list", userId, { ...query }]), state.list(query)),
                getWalletLabels: async (userId, ids) => (calls.push(["wallets", userId]), new Map([[1n, { name: "Tunai", type: "CASH" }], [2n, { name: "Bank", type: "BANK" }]])),
                getCategoryLabels: async (userId) => (calls.push(["categories", userId]), new Map([[5n, { name: "Makan" }]])),
            },
            rateLimiter: createRateLimiter({ limit: 1000 }),
            logger: createLogger({ secrets: [FAKE_TOKEN], out: log.out }),
            telegramOptions: { apiRoot: fake.apiRoot },
        });
    });

    after(() => fake.close());

    beforeEach(() => {
        fake.calls.length = 0;
        log.lines.length = 0;
        calls = [];
        state = {
            balances: () =>
                new Map([
                    [1n, { walletId: 1n, name: "Tunai", isActive: true, balance: decimal("150000") }],
                    [2n, { walletId: 2n, name: "Bank", isActive: true, balance: decimal("2500000.5") }],
                    [3n, { walletId: 3n, name: "Lama", isActive: false, balance: decimal("1") }],
                ]),
            list: () => ({ transactions: [tx(1), tx(2, { type: "TRANSFER", walletId: 1n, destinationWalletId: 2n, categoryId: null })], pagination: { page: 1, limit: 5, total: 2, totalPages: 1 } }),
        };
    });

    const sent = () => fake.sent().map((c) => c.body);
    const edited = () => fake.calls.filter((c) => c.method === "editMessageText").map((c) => c.body);
    const callbackData = (body) => (body.reply_markup ? (typeof body.reply_markup === "string" ? JSON.parse(body.reply_markup) : body.reply_markup).inline_keyboard.flat().map((b) => b.callback_data) : []);

    test("saldo (tombol): semua dompet aktif, Rupiah, userId dari identitas; dompet nonaktif disembunyikan", async () => {
        await bot.handleUpdate(callbackUpdate({ id: OWNER, data: "menu:saldo" }));
        assert.equal(sent().length, 1);
        assert.match(sent()[0].text, /Tunai \(Tunai\)\n {2}Rp 150\.000\n/);
        assert.match(sent()[0].text, /Bank \(Bank\)\n {2}Rp 2\.500\.000,50/);
        assert.ok(!sent()[0].text.includes("Lama"));
        assert.equal(sent()[0].parse_mode, undefined);
        assert.deepEqual(calls.filter(([name]) => name === "balances"), [["balances", USER_ID]]);
        assert.equal(fake.answered().length, 1, "spinner tombol dihentikan");
    });

    test("saldo tanpa dompet aktif: pesan informatif", async () => {
        state.balances = () => new Map([[3n, { walletId: 3n, name: "Lama", isActive: false, balance: decimal("1") }]]);
        await bot.handleUpdate(privateMessage({ id: OWNER, text: "/saldo" }));
        assert.match(sent()[0].text, /Belum ada dompet aktif/);
    });

    test("cek transaksi: hanya PENDING diminta ke service, tanpa status di tiap baris, tanpa tombol aksi", async () => {
        await bot.handleUpdate(callbackUpdate({ id: OWNER, data: "menu:pending" }));
        assert.deepEqual(calls.find(([name]) => name === "list"), ["list", USER_ID, { page: "1", limit: "5", status: "PENDING" }]);
        const text = sent()[0].text;
        assert.match(text, /^Transaksi menunggu konfirmasi \(halaman 1\/1, total 2\)/);
        assert.match(text, /1\. 10 Des 2026 · Pengeluaran\n {3}Rp 25\.000\n {3}Makan · Tunai/);
        assert.match(text, /2\. 10 Des 2026 · Transfer\n {3}Rp 25\.000\n {3}Tunai → Bank/);
        assert.ok(!text.includes("Menunggu"), "status tidak diulang di daftar PENDING");
        assert.deepEqual(callbackData(sent()[0]), []);
    });

    test("cek transaksi kosong", async () => {
        state.list = () => ({ transactions: [], pagination: { page: 1, limit: 5, total: 0, totalPages: 0 } });
        await bot.handleUpdate(privateMessage({ id: OWNER, text: "/transaksi" }));
        assert.equal(sent()[0].text, READ_TEXTS.pendingEmpty);
    });

    test("riwayat: semua status (tanpa filter status), label status, tombol pagination hanya nomor halaman", async () => {
        state.list = (query) => ({ transactions: [tx(9, { status: "CONFIRMED" })], pagination: { page: Number(query.page), limit: 5, total: 12, totalPages: 3 } });
        await bot.handleUpdate(callbackUpdate({ id: OWNER, data: "menu:riwayat" }));
        assert.deepEqual(calls.find(([name]) => name === "list")[2], { page: "1", limit: "5" });
        assert.match(sent()[0].text, /Pengeluaran · ✅ Terkonfirmasi/);
        assert.deepEqual(callbackData(sent()[0]), ["hist:2"]);
    });

    test("pagination lewat tombol: mengedit pesan, halaman tengah punya dua tombol", async () => {
        state.list = (query) => ({ transactions: [tx(1)], pagination: { page: Number(query.page), limit: 5, total: 12, totalPages: 3 } });
        await bot.handleUpdate(callbackUpdate({ id: OWNER, data: "hist:2" }));
        assert.deepEqual(calls.find(([name]) => name === "list")[2].page, "2");
        assert.equal(sent().length, 0);
        assert.equal(edited().length, 1);
        assert.match(edited()[0].text, /halaman 2\/3/);
        assert.deepEqual(callbackData(edited()[0]), ["hist:1", "hist:3"]);
    });

    test("tombol lama ke halaman yang sudah tidak ada: ditampilkan halaman terakhir", async () => {
        state.list = (query) =>
            Number(query.page) > 2
                ? { transactions: [], pagination: { page: Number(query.page), limit: 5, total: 7, totalPages: 2 } }
                : { transactions: [tx(1)], pagination: { page: Number(query.page), limit: 5, total: 7, totalPages: 2 } };
        await bot.handleUpdate(callbackUpdate({ id: OWNER, data: "pend:9" }));
        assert.match(edited()[0].text, /halaman 2\/2/);
    });

    test("callback dimanipulasi: userId, halaman tidak valid, atau kind asing tidak pernah sampai ke service", async () => {
        for (const data of ["hist:2;userId=999", "hist:0", "hist:-1", "hist:99999", "hist:1:7", "hist:", "pend:abc", "x:1", "hist:2 ", "menu:saldo:999"]) {
            await bot.handleUpdate(callbackUpdate({ id: OWNER, data }));
        }
        assert.deepEqual(calls, []);
        assert.equal(sent().length, 0);
        assert.equal(edited().length, 0);
    });

    test("teks pesan tidak memengaruhi userId: selalu dari identitas terverifikasi", async () => {
        await bot.handleUpdate(privateMessage({ id: OWNER, text: "/saldo userId=999 id=1" }));
        assert.deepEqual(calls.map(([, userId]) => userId), [USER_ID, USER_ID]);
    });

    test("database error: balasan generik, log hanya berisi kode, tanpa detail internal", async () => {
        state.balances = () => {
            throw Object.assign(new Error("Can't reach database server at `db.rahasia:3306` SELECT secret"), { code: "P1001" });
        };
        await bot.handleUpdate(privateMessage({ id: OWNER, text: "/saldo" }));
        assert.deepEqual(sent().map((b) => b.text), [READ_TEXTS.error]);
        assert.match(log.text(), /Gagal membaca data keuangan \[P1001\]/);
        assert.ok(!/rahasia|SELECT|3306/.test(log.text() + JSON.stringify(sent())));

        state.list = () => {
            throw new Error("boom: password=hunter2");
        };
        await bot.handleUpdate(callbackUpdate({ id: OWNER, data: "hist:2" }));
        assert.ok(!log.text().includes("hunter2"));
        assert.equal(edited()[0].text, READ_TEXTS.error);
    });

    test("pengguna belum tertaut: identity middleware menolak, service baca tidak dipanggil", async () => {
        const stranger = buildBot({
            token: FAKE_TOKEN,
            allowedUserIds: new Set(["333"]),
            resolveUserId: async () => null,
            reads: { getWalletBalances: async () => (calls.push(["balances"]), new Map()), listTransactions: async () => calls.push(["list"]), getWalletLabels: async () => new Map(), getCategoryLabels: async () => new Map() },
            logger: createLogger({ out: log.out }),
            telegramOptions: { apiRoot: fake.apiRoot },
        });
        await stranger.handleUpdate(privateMessage({ id: 333, text: "/saldo" }));
        await stranger.handleUpdate(callbackUpdate({ id: 333, data: "hist:2" }));
        assert.deepEqual(calls, []);
        assert.deepEqual(sent().map((b) => b.text), [NOT_LINKED_REPLY]);
    });

    test("perilaku lama tetap: /start, /menu, /bantuan, tombol catat 'Segera hadir', teks bebas", async () => {
        await bot.handleUpdate(privateMessage({ id: OWNER, text: "/start" }));
        await bot.handleUpdate(privateMessage({ id: OWNER, text: "/bantuan" }));
        await bot.handleUpdate(privateMessage({ id: OWNER, text: "catat makan 25rb" }));
        await bot.handleUpdate(callbackUpdate({ id: OWNER, data: "menu:catat" }));
        assert.deepEqual(sent().map((b) => b.text), [TEXTS.start, TEXTS.help, TEXTS.freeText]);
        assert.deepEqual(fake.answered().map((c) => c.body.text), [TEXTS.comingSoon]);
        assert.deepEqual(calls, []);
    });
});

test("tanpa reads, tombol saldo tetap 'Segera hadir' (perilaku 3A)", async () => {
    const fake = await startFakeTelegram();
    try {
        const bot = buildBot({
            token: FAKE_TOKEN,
            allowedUserIds: new Set([String(OWNER)]),
            resolveUserId: async () => USER_ID,
            logger: createLogger({ out: captureOut().out }),
            telegramOptions: { apiRoot: fake.apiRoot },
        });
        await bot.handleUpdate(callbackUpdate({ id: OWNER, data: "menu:saldo" }));
        await bot.handleUpdate(callbackUpdate({ id: OWNER, data: "menu:pending" }));
        assert.deepEqual(fake.answered().map((c) => c.body.text), [TEXTS.comingSoon, TEXTS.comingSoon]);
    } finally {
        await fake.close();
    }
});
