// Stage 3D: percakapan bot dengan service backend ASLI dan database test. Telegram tetap server
// palsu lokal. Dua pengguna dibuat untuk membuktikan isolasi data.

import "./helpers/requireTestDatabase.js";
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import prisma from "../src/config/database.js";
import { buildBot } from "../src/bot/createBot.js";
import { createRateLimiter } from "../src/bot/rateLimiter.js";
import { createLogger } from "../src/bot/safeLog.js";
import { parseAmountInput } from "../src/bot/amountInput.js";
import { getWalletBalance, getWalletBalances } from "../src/services/balanceService.js";
import { cancelTransaction } from "../src/services/cancellationService.js";
import { confirmTransaction } from "../src/services/confirmationService.js";
import { getCategoryLabels, getWalletLabels } from "../src/services/displayLookupService.js";
import { findUserIdByTelegramId } from "../src/services/identityService.js";
import { listActiveWallets, listUsableCategories } from "../src/services/selectionService.js";
import { getTransaction, listTransactions } from "../src/services/transactionQueryService.js";
import { createExpense, createIncome, createTransfer } from "../src/services/transactionService.js";
import { parseMoney } from "../src/utils/validators.js";
import { FAKE_TOKEN, captureOut, startFakeTelegram } from "./helpers/fakeTelegram.js";
import { createDriver } from "./helpers/botDriver.js";

const base = 8_200_000_000_000 + Math.floor(Math.random() * 100_000_000);
const TG_A = base;
const TG_B = base + 1;

let fake;
let bot;
let userA;
let userB;
let cash;
let bank;
let walletB;
let foreignCategory;
const alice = createDriver(() => bot, () => fake, TG_A);
const bob = createDriver(() => bot, () => fake, TG_B);

before(async () => {
    const identity = (id) => ({ create: { provider: "TELEGRAM", providerUserId: String(id) } });
    userA = await prisma.user.create({ data: { name: "__test_write_a__", identities: identity(TG_A) } });
    userB = await prisma.user.create({ data: { name: "__test_write_b__", identities: identity(TG_B) } });

    const wallet = (userId, name, initialBalance, isActive = true) =>
        prisma.wallet.create({ data: { userId, name, type: "CASH", initialBalance, isActive } });
    cash = await wallet(userA.id, "Tunai A", 100000);
    bank = await wallet(userA.id, "Bank A", 0);
    await wallet(userA.id, "Lama A", 0, false);
    walletB = await wallet(userB.id, "Dompet B", 500);

    await prisma.category.create({ data: { userId: userA.id, name: "Makan A", type: "EXPENSE" } });
    await prisma.category.create({ data: { userId: userA.id, name: "Gaji A", type: "INCOME" } });
    foreignCategory = await prisma.category.create({ data: { userId: userB.id, name: "Rahasia B", type: "EXPENSE" } });

    fake = await startFakeTelegram();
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
        writes: {
            createIncome,
            createExpense,
            createTransfer,
            confirmTransaction,
            cancelTransaction,
            getTransaction: (userId, id) => getTransaction(userId, id),
            listActiveWallets: (userId) => listActiveWallets(prisma, userId),
            listUsableCategories: (userId, type) => listUsableCategories(prisma, userId, type),
        },
        rateLimiter: createRateLimiter({ limit: 1000 }),
        logger: createLogger({ secrets: [FAKE_TOKEN], out: captureOut().out }),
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

beforeEach(async () => {
    await prisma.transaction.deleteMany({ where: { userId: { in: [userA.id, userB.id] } } });
    fake.calls.length = 0;
});

const balance = async (wallet) => (await getWalletBalance(prisma, userA.id, wallet.id)).balance.toFixed(2);
const rows = () => prisma.transaction.findMany({ where: { userId: userA.id }, orderBy: { id: "asc" } });

const expense = { amount: "25.000", wallet: "Tunai A", category: "Makan A", description: "Makan siang" };
const income = { amount: "50.000", wallet: "Bank A", category: "Gaji A" };
const transfer = { amount: "10.000,50", wallet: "Tunai A", destination: "Bank A" };

describe("bot + service nyata + database test", () => {
    test("selectionService: hanya dompet aktif sendiri; kategori sendiri dan global sesuai tipe", async () => {
        assert.deepEqual((await listActiveWallets(prisma, userA.id)).map((w) => w.name), ["Tunai A", "Bank A"]);
        const names = (await listUsableCategories(prisma, userA.id, "EXPENSE")).map((c) => c.name);
        assert.ok(names.includes("Makan A"));
        assert.ok(!names.includes("Gaji A") && !names.includes("Rahasia B"));
        await assert.rejects(() => listUsableCategories(prisma, userA.id, undefined), TypeError);
    });

    test("nominal hasil parser diterima parseMoney backend", () => {
        for (const input of ["1", "0,01", "1.250.000,5", "9.999.999.999.999,99"]) {
            assert.ok(parseMoney(parseAmountInput(input).value).gt(0), input);
        }
    });

    for (const [kind, data, type, cashAfter, bankAfter] of [
        ["Pemasukan", income, "INCOME", "100000.00", "50000.00"],
        ["Pengeluaran", expense, "EXPENSE", "75000.00", "0.00"],
        ["Transfer", transfer, "TRANSFER", "89999.50", "10000.50"],
    ]) {
        test(`${kind}: PENDING tidak mengubah saldo, CONFIRMED mengubahnya`, async () => {
            await alice.fill(kind, data);
            await alice.press("Simpan");
            const [row] = await rows();
            assert.equal(row.status, "PENDING");
            assert.equal(row.type, type);
            assert.equal(row.source, "TELEGRAM");
            assert.equal(await balance(cash), "100000.00");
            assert.equal(await balance(bank), "0.00");

            await alice.press("Konfirmasi");
            assert.match(alice.text(), /CONFIRMED/);
            assert.match(alice.text(), /Saldo terbaru:/);
            assert.equal((await rows())[0].status, "CONFIRMED");
            assert.equal(await balance(cash), cashAfter);
            assert.equal(await balance(bank), bankAfter);
        });
    }

    test("batalkan PENDING: CANCELLED, saldo tetap, konfirmasi sesudahnya ditolak", async () => {
        await alice.fill("Pengeluaran", expense);
        await alice.press("Simpan");
        await alice.press("Batalkan");
        const [row] = await rows();
        assert.equal(row.status, "CANCELLED");
        await alice.tap(`t:ok:${row.id}`);
        assert.equal((await rows())[0].status, "CANCELLED");
        assert.equal(await balance(cash), "100000.00");
    });

    test("saldo tidak cukup: pengeluaran dan transfer ditolak, tetap PENDING", async () => {
        for (const [kind, data] of [["Pengeluaran", expense], ["Transfer", transfer]]) {
            await alice.fill(kind, { ...data, amount: "200.000" });
            await alice.press("Simpan");
            await alice.press("Konfirmasi");
            assert.match(alice.text(), /Saldo tidak cukup\. Tersedia Rp 100\.000, dibutuhkan Rp 200\.000/, kind);
        }

        assert.deepEqual((await rows()).map((r) => r.status), ["PENDING", "PENDING"]);
        assert.equal(await balance(cash), "100000.00");
    });

    test("Simpan berulang dan Batalkan lama setelah CONFIRMED tidak menggandakan perubahan", async () => {
        await alice.fill("Pengeluaran", expense);
        const save = alice.data()[0];
        await Promise.all([alice.tap(save), alice.tap(save)]);
        const [row, extra] = await rows();
        assert.equal(extra, undefined);
        await Promise.all([alice.tap(`t:ok:${row.id}`), alice.tap(`t:ok:${row.id}`)]);
        await alice.tap(`t:no:${row.id}`);
        assert.equal((await rows())[0].status, "CONFIRMED");
        assert.equal(await balance(cash), "75000.00");
    });

    test("ownership: B tidak bisa memakai dompet, kategori, atau transaksi milik A", async () => {
        await alice.fill("Pengeluaran", expense);
        await alice.press("Simpan");
        const [row] = await rows();

        for (const data of [`t:view:${row.id}`, `t:ok:${row.id}`, `t:no:${row.id}`]) {
            await bob.tap(data);
            assert.equal(bob.text(), "Transaksi tidak ditemukan.", data);
        }

        assert.equal((await rows())[0].status, "PENDING");

        await bob.say("/catat");
        await bob.press("Pengeluaran");
        await bob.say("100");
        const draftId = bob.data()[0].split(":")[1];
        await bob.tap(`d:${draftId}:w:${cash.id}`);
        assert.match(bob.text(), /Pilih dompet sumber/);
        assert.deepEqual(bob.labels(), ["Dompet B", "◀ Kembali", "Batalkan"]);
    });

    test("A tidak bisa memakai dompet atau kategori milik B; dompet nonaktif setelah ringkasan ditolak backend", async () => {
        await alice.say("/catat");
        await alice.press("Pengeluaran");
        await alice.say("100");
        const draftId = alice.data()[0].split(":")[1];
        await alice.tap(`d:${draftId}:w:${walletB.id}`);
        await alice.press("Tunai A");
        await alice.tap(`d:${draftId}:c:${foreignCategory.id}`);
        await alice.press("Makan A");
        await alice.press("Lewati");

        await prisma.wallet.update({ where: { id: cash.id }, data: { isActive: false } });

        try {
            await alice.press("Simpan");
            assert.match(alice.text(), /Dompet sudah tidak aktif/);
            assert.deepEqual(await rows(), []);
        } finally {
            await prisma.wallet.update({ where: { id: cash.id }, data: { isActive: true } });
        }
    });
});
