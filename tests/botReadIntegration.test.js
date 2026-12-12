// Stage 3C: Cek Saldo, Cek Transaksi, dan Riwayat dengan service backend ASLI dan database test.
// Telegram tetap server palsu lokal. Dua pengguna dibuat untuk membuktikan isolasi data.

import "./helpers/requireTestDatabase.js";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import prisma from "../src/config/database.js";
import { buildBot } from "../src/bot/createBot.js";
import { createRateLimiter } from "../src/bot/rateLimiter.js";
import { createLogger } from "../src/bot/safeLog.js";
import { getWalletBalances } from "../src/services/balanceService.js";
import { getCategoryLabels, getWalletLabels } from "../src/services/displayLookupService.js";
import { findUserIdByTelegramId } from "../src/services/identityService.js";
import { listTransactions } from "../src/services/transactionQueryService.js";
import { confirmTransaction } from "../src/services/confirmationService.js";
import { createExpense, createIncome, createTransfer } from "../src/services/transactionService.js";
import { FAKE_TOKEN, callbackUpdate, captureOut, privateMessage, startFakeTelegram } from "./helpers/fakeTelegram.js";

const base = 8_100_000_000_000 + Math.floor(Math.random() * 100_000_000);
const TG_A = base;
const TG_B = base + 1;

let fake;
let bot;
let log;
let userA;
let userB;

before(async () => {
    userA = await prisma.user.create({
        data: { name: "__test_read_a__", identities: { create: { provider: "TELEGRAM", providerUserId: String(TG_A) } } },
    });
    userB = await prisma.user.create({
        data: { name: "__test_read_b__", identities: { create: { provider: "TELEGRAM", providerUserId: String(TG_B) } } },
    });

    const cash = await prisma.wallet.create({ data: { userId: userA.id, name: "Tunai A", type: "CASH", initialBalance: 100000 } });
    const bank = await prisma.wallet.create({ data: { userId: userA.id, name: "Bank A", type: "BANK", initialBalance: 50000 } });
    await prisma.wallet.create({ data: { userId: userA.id, name: "Dompet Lama A", type: "OTHER", initialBalance: 7, isActive: false } });
    const categoryA = await prisma.category.create({ data: { userId: userA.id, name: "Makan A", type: "EXPENSE" } });
    const incomeCategoryA = await prisma.category.create({ data: { userId: userA.id, name: "Gaji A", type: "INCOME" } });

    const walletB = await prisma.wallet.create({ data: { userId: userB.id, name: "Dompet B", type: "EWALLET", initialBalance: 999 } });
    const categoryB = await prisma.category.create({ data: { userId: userB.id, name: "Kategori B", type: "INCOME" } });

    const spent = await createExpense(userA.id, { walletId: cash.id, categoryId: categoryA.id, amount: "25000", source: "TELEGRAM", description: "Makan siang" });
    await confirmTransaction(userA.id, spent.transaction.id);
    await createIncome(userA.id, { walletId: bank.id, categoryId: incomeCategoryA.id, amount: "10000", source: "TELEGRAM", description: "Gaji pending" });
    await createTransfer(userA.id, { walletId: cash.id, destinationWalletId: bank.id, amount: "5000", source: "TELEGRAM", description: "Pindah pending" });

    for (let i = 1; i <= 3; i++) {
        await createIncome(userA.id, { walletId: bank.id, categoryId: incomeCategoryA.id, amount: `${i}000`, source: "TELEGRAM", description: `Tambahan ${i}` });
    }

    await createIncome(userB.id, { walletId: walletB.id, categoryId: categoryB.id, amount: "1234", source: "TELEGRAM", description: "RAHASIA-B" });

    fake = await startFakeTelegram();
    log = captureOut();
    bot = buildBot({
        token: FAKE_TOKEN,
        allowedUserIds: new Set([String(TG_A), String(TG_B)]),
        resolveUserId: (telegramUserId) => findUserIdByTelegramId(prisma, telegramUserId),
        reads: {
            getWalletBalances: (userId) => getWalletBalances(prisma, userId),
            listTransactions: (userId, query) => listTransactions(userId, query),
            getWalletLabels: (userId, ids) => getWalletLabels(prisma, userId, ids),
            getCategoryLabels: (userId, ids) => getCategoryLabels(prisma, userId, ids),
        },
        rateLimiter: createRateLimiter({ limit: 1000 }),
        logger: createLogger({ secrets: [FAKE_TOKEN], out: log.out }),
        telegramOptions: { apiRoot: fake.apiRoot },
    });
});

after(async () => {
    await fake?.close();
    const ids = [userA.id, userB.id];
    await prisma.transaction.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.$disconnect();
});

const texts = () => fake.sent().map((c) => c.body.text);
const edits = () => fake.calls.filter((c) => c.method === "editMessageText").map((c) => c.body.text);
const reset = () => (fake.calls.length = 0);

describe("service nyata + database test", () => {
    test("saldo: hanya CONFIRMED yang dihitung, dompet nonaktif dan milik user lain tidak muncul", async () => {
        reset();
        await bot.handleUpdate(callbackUpdate({ id: TG_A, data: "menu:saldo" }));
        const [text] = texts();
        assert.match(text, /Tunai A \(Tunai\)\n {2}Rp 75\.000\n/);
        assert.match(text, /Bank A \(Bank\)\n {2}Rp 50\.000/);
        assert.ok(!text.includes("Dompet Lama A") && !text.includes("Dompet B"));
    });

    test("cek transaksi: hanya PENDING milik pengguna, dengan kategori dan dompet", async () => {
        reset();
        await bot.handleUpdate(callbackUpdate({ id: TG_A, data: "menu:pending" }));
        const [text] = texts();
        assert.match(text, /halaman 1\/1, total 5\)/);
        assert.match(text, /Gaji A · Bank A/);
        assert.match(text, /Tunai A → Bank A/);
        assert.ok(!text.includes("Makan siang"), "transaksi CONFIRMED tidak masuk daftar PENDING");
        assert.ok(!text.includes("RAHASIA-B"));
    });

    test("riwayat: semua status, 5 per halaman, halaman 2 lewat tombol, tidak ada data pengguna lain", async () => {
        reset();
        await bot.handleUpdate(callbackUpdate({ id: TG_A, data: "menu:riwayat" }));
        const [first] = texts();
        assert.match(first, /halaman 1\/2, total 6\)/);
        assert.ok(!first.includes("RAHASIA-B"));

        await bot.handleUpdate(callbackUpdate({ id: TG_A, data: "hist:2" }));
        const [second] = edits();
        assert.match(second, /halaman 2\/2, total 6\)/);

        const all = first + second;
        assert.match(all, /Terkonfirmasi/);
        assert.match(all, /Menunggu/);
        assert.ok(!all.includes("RAHASIA-B") && !all.includes("Dompet B"));
    });

    test("pengguna B hanya melihat data B, termasuk saat meniru callback milik A", async () => {
        reset();
        await bot.handleUpdate(privateMessage({ id: TG_B, text: "/saldo" }));
        await bot.handleUpdate(privateMessage({ id: TG_B, text: "/riwayat" }));
        await bot.handleUpdate(callbackUpdate({ id: TG_B, data: `hist:2;userId=${userA.id}` }));
        await bot.handleUpdate(callbackUpdate({ id: TG_B, data: "hist:9" }));
        const all = texts().join("\n") + edits().join("\n");
        assert.match(all, /Dompet B \(E-Wallet\)\n {2}Rp 999/);
        assert.match(all, /RAHASIA-B/);
        assert.ok(!/Tunai A|Bank A|Makan siang|Gaji A/.test(all));
        assert.equal(edits().length, 1, "callback tidak valid diabaikan; halaman 9 ditampilkan sebagai halaman terakhir milik B");
    });

    test("database tidak terjangkau saat membaca: balasan generik tanpa detail (service nyata, koneksi gagal)", async () => {
        reset();
        const broken = buildBot({
            token: FAKE_TOKEN,
            allowedUserIds: new Set([String(TG_A)]),
            resolveUserId: async () => userA.id,
            reads: {
                getWalletBalances: () => getWalletBalances({ wallet: { findMany: () => Promise.reject(Object.assign(new Error("Can't reach database server at `db.rahasia:3306`"), { code: "P1001" })) } }, userA.id),
                listTransactions: async () => ({}),
                getWalletLabels: async () => new Map(),
                getCategoryLabels: async () => new Map(),
            },
            logger: createLogger({ out: log.out }),
            telegramOptions: { apiRoot: fake.apiRoot },
        });
        await broken.handleUpdate(privateMessage({ id: TG_A, text: "/saldo" }));
        assert.deepEqual(texts(), ["Data belum dapat dimuat. Silakan coba lagi nanti."]);
        assert.ok(!log.text().includes("rahasia"));
    });
});
