// Stage 3D: percakapan pencatatan lewat server Telegram palsu lokal dengan backend PALSU di memori
// (tanpa database). Aturan saldo/ownership yang asli diuji di botTransactionIntegration.test.js.

import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { buildBot } from "../src/bot/createBot.js";
import { createDraftStore } from "../src/bot/draftStore.js";
import { createRateLimiter } from "../src/bot/rateLimiter.js";
import { createLogger } from "../src/bot/safeLog.js";
import { TX_TEXTS } from "../src/bot/handlers/transactionHandlers.js";
import { TEXTS } from "../src/bot/handlers/staticHandlers.js";
import AppError from "../src/utils/AppError.js";
import { FAKE_TOKEN, captureOut, startFakeTelegram } from "./helpers/fakeTelegram.js";
import { createDriver } from "./helpers/botDriver.js";

const A = 111;
const B = 222;
const UA = 1n;
const UB = 2n;

// Meniru kontrak service: nama fungsi, parameter, bentuk hasil, dan kode AppError.
function createBackend() {
    const wallets = [
        { id: 1n, userId: UA, name: "Tunai", type: "CASH", isActive: true, initial: 100000 },
        { id: 2n, userId: UA, name: "Bank", type: "BANK", isActive: true, initial: 0 },
        { id: 3n, userId: UB, name: "Dompet B", type: "EWALLET", isActive: true, initial: 500 },
    ];
    const categories = [
        { id: 5n, userId: null, name: "Gaji", type: "INCOME" },
        { id: 6n, userId: null, name: "Makanan", type: "EXPENSE" },
        { id: 7n, userId: UB, name: "Rahasia B", type: "EXPENSE" },
    ];
    const transactions = [];
    const calls = [];
    const failures = {};

    const balanceOf = (id) =>
        transactions
            .filter((t) => t.status === "CONFIRMED")
            .reduce((sum, t) => {
                if (t.walletId === id) return sum + (t.type === "INCOME" ? 1 : -1) * Number(t.amount);
                return t.destinationWalletId === id ? sum + Number(t.amount) : sum;
            }, wallets.find((w) => w.id === id).initial);

    function enter(name, ...args) {
        calls.push([name, ...args]);

        if (failures[name]) {
            const error = failures[name];
            delete failures[name];
            throw error;
        }
    }

    const owned = (userId, id) => {
        const found = transactions.find((t) => t.id === BigInt(id) && t.userId === userId);

        if (!found) throw new AppError(404, "TRANSACTION_NOT_FOUND", "Transaction not found");
        return found;
    };

    const result = (tx) => ({
        transaction: { ...tx },
        balances: [tx.walletId, tx.destinationWalletId].filter(Boolean).map((id) => ({ walletId: id, balance: balanceOf(id).toFixed(2) })),
    });

    const creator = (name, type) => async (userId, input) => {
        enter(name, userId, input);
        const existing = transactions.find((t) => t.userId === userId && t.idempotencyKey === input.idempotencyKey);

        if (existing) return { transaction: { ...existing }, created: false };

        const tx = {
            id: BigInt(transactions.length + 1),
            userId,
            type,
            walletId: input.walletId,
            destinationWalletId: input.destinationWalletId ?? null,
            categoryId: input.categoryId ?? null,
            amount: input.amount,
            description: input.description,
            status: "PENDING",
            idempotencyKey: input.idempotencyKey,
            transactionDate: new Date("2026-12-12T05:00:00Z"),
        };
        transactions.push(tx);
        return { transaction: { ...tx }, created: true };
    };

    return {
        wallets,
        transactions,
        calls,
        failures,
        balanceOf,
        writes: {
            createIncome: creator("createIncome", "INCOME"),
            createExpense: creator("createExpense", "EXPENSE"),
            createTransfer: creator("createTransfer", "TRANSFER"),
            listActiveWallets: async (userId) => (enter("listActiveWallets", userId), wallets.filter((w) => w.userId === userId && w.isActive)),
            listUsableCategories: async (userId, type) => (
                enter("listUsableCategories", userId, type),
                categories.filter((c) => c.type === type && (c.userId === null || c.userId === userId))
            ),
            getTransaction: async (userId, id) => (enter("getTransaction", userId, id), { ...owned(userId, id) }),
            confirmTransaction: async (userId, id) => {
                enter("confirmTransaction", userId, id);
                const tx = owned(userId, id);

                if (tx.status !== "PENDING") throw new AppError(409, "TRANSACTION_NOT_PENDING", "not pending");

                if (tx.type !== "INCOME" && balanceOf(tx.walletId) < Number(tx.amount)) {
                    throw new AppError(422, "INSUFFICIENT_BALANCE", "Insufficient balance", {
                        available: balanceOf(tx.walletId).toFixed(2),
                        required: Number(tx.amount).toFixed(2),
                    });
                }

                tx.status = "CONFIRMED";
                return result(tx);
            },
            // Seperti service asli: CONFIRMED pun boleh dibatalkan.
            cancelTransaction: async (userId, id) => {
                enter("cancelTransaction", userId, id);
                const tx = owned(userId, id);

                if (tx.status === "CANCELLED") throw new AppError(409, "TRANSACTION_ALREADY_CANCELLED", "cancelled");

                tx.status = "CANCELLED";
                return result(tx);
            },
        },
        reads: {
            getWalletBalances: async (userId) =>
                new Map(wallets.filter((w) => w.userId === userId).map((w) => [w.id, { walletId: w.id, name: w.name, isActive: w.isActive, balance: balanceOf(w.id).toFixed(2) }])),
            listTransactions: async (userId, query) => {
                const rows = transactions.filter((t) => t.userId === userId && (!query.status || t.status === query.status));
                return { transactions: rows, pagination: { page: 1, limit: 5, total: rows.length, totalPages: rows.length ? 1 : 0 } };
            },
            getWalletLabels: async (userId, ids) => new Map(wallets.filter((w) => w.userId === userId && ids.includes(w.id)).map((w) => [w.id, w])),
            getCategoryLabels: async (userId, ids) => new Map(categories.filter((c) => ids.includes(c.id)).map((c) => [c.id, c])),
        },
    };
}

let fake;
let bot;
let backend;
let log;
let clock;
const alice = createDriver(() => bot, () => fake, A);
const bob = createDriver(() => bot, () => fake, B);

before(async () => {
    fake = await startFakeTelegram();
});

after(() => fake.close());

beforeEach(() => {
    fake.calls.length = 0;
    backend = createBackend();
    log = captureOut();
    clock = 0;
    bot = buildBot({
        token: FAKE_TOKEN,
        allowedUserIds: new Set([String(A), String(B)]),
        resolveUserId: async (id) => (id === String(A) ? UA : UB),
        reads: backend.reads,
        writes: backend.writes,
        drafts: createDraftStore({ now: () => clock }),
        rateLimiter: createRateLimiter({ limit: 1000 }),
        logger: createLogger({ secrets: [FAKE_TOKEN], out: log.out }),
        telegramOptions: { apiRoot: fake.apiRoot },
    });
});

const creates = () => backend.calls.filter(([name]) => name.startsWith("create"));
const writesMade = () => backend.calls.filter(([name]) => /^(create|confirm|cancel)/.test(name));

const expense = { amount: "25.000", wallet: "Tunai", category: "Makanan", description: "Makan siang" };
const income = { amount: "50000", wallet: "Bank", category: "Gaji" };
const transfer = { amount: "10.000,50", wallet: "Tunai", destination: "Bank" };

describe("menu pencatatan", () => {
    test("tombol Catat Transaksi dan /catat menampilkan pilihan jenis; Kembali ke menu", async () => {
        await alice.tap("menu:catat");
        assert.deepEqual(alice.labels(), ["Pemasukan", "Pengeluaran", "Transfer", "Kembali ke menu"]);
        await alice.say("/catat");
        assert.equal(alice.text(), TX_TEXTS.chooseType);
        await alice.press("Kembali ke menu");
        assert.equal(alice.text(), TEXTS.menu);
        assert.deepEqual(writesMade(), []);
    });

    test("/start dan /bantuan menyebut pencatatan", async () => {
        await alice.say("/start");
        assert.equal(alice.text(), TEXTS.startRecording);
        await alice.say("/bantuan");
        assert.equal(alice.text(), TEXTS.helpRecording);
    });
});

describe("membuat transaksi PENDING", () => {
    for (const [kind, data, name, expected] of [
        ["Pemasukan", income, "createIncome", { walletId: 2n, amount: "50000", categoryId: 5n, description: null }],
        ["Pengeluaran", expense, "createExpense", { walletId: 1n, amount: "25000", categoryId: 6n, description: "Makan siang" }],
        ["Transfer", transfer, "createTransfer", { walletId: 1n, amount: "10000.50", destinationWalletId: 2n, description: null }],
    ]) {
        test(`${kind}: tidak ada yang disimpan sebelum Simpan; hasilnya PENDING`, async () => {
            await alice.fill(kind, data);
            assert.match(alice.text(), /^Ringkasan \(belum disimpan\)/);
            assert.deepEqual(creates(), []);

            await alice.press("Simpan");
            const [[called, userId, input]] = creates();
            const { idempotencyKey, ...rest } = input;
            assert.equal(called, name);
            assert.equal(userId, UA);
            assert.match(idempotencyKey, /^tg-[0-9a-f]{16}$/);
            assert.deepEqual(rest, { ...expected, source: "TELEGRAM" });
            assert.match(alice.text(), /Status: ⏳ PENDING/);
            assert.deepEqual(alice.labels(), ["Konfirmasi", "Batalkan"]);
            assert.equal(backend.balanceOf(1n), 100000);
            assert.equal(backend.balanceOf(2n), 0);
        });
    }

    test("transfer: dompet sumber tidak ditawarkan sebagai tujuan, tanpa kategori", async () => {
        await alice.say("/catat");
        await alice.press("Transfer");
        await alice.say("1000");
        await alice.press("Tunai");
        assert.deepEqual(alice.labels(), ["Bank", "◀ Kembali", "Batalkan"]);
        const [draftId] = alice.data()[0].split(":").slice(1);
        await alice.tap(`d:${draftId}:dw:1`);
        assert.equal(alice.toast(), "Pilihan tidak tersedia.");
        assert.ok(!backend.calls.some(([n]) => n === "listUsableCategories"));
    });

    test("tombol Kembali mundur satu langkah dan data bisa diganti", async () => {
        await alice.fill("Pengeluaran", expense);
        await alice.press("◀ Kembali");
        await alice.press("◀ Kembali");
        assert.deepEqual(alice.labels(), ["Makanan", "◀ Kembali", "Batalkan"]);
        await alice.press("◀ Kembali");
        await alice.press("Bank");
        await alice.press("Makanan");
        await alice.press("Lewati");
        await alice.press("Simpan");
        assert.equal(creates()[0][2].walletId, 2n);
        assert.equal(creates()[0][2].description, null);
    });
});

describe("validasi masukan", () => {
    test("nominal tidak sah: diminta ulang, tidak maju", async () => {
        await alice.say("/catat");
        await alice.press("Pengeluaran");

        for (const bad of ["0", "-1", "abc", "25.50", "99999999999999"]) {
            await alice.say(bad);
            assert.match(alice.text(), /Ketik nominalnya/, bad);
            assert.deepEqual(alice.labels(), [], bad);
        }

        await alice.say("100");
        assert.match(alice.text(), /Pilih dompet sumber/);
    });

    test("dompet milik pengguna lain atau dinonaktifkan tidak bisa dipilih", async () => {
        await alice.say("/catat");
        await alice.press("Pengeluaran");
        await alice.say("100");
        const draftId = alice.data()[0].split(":")[1];
        await alice.tap(`d:${draftId}:w:3`);
        assert.equal(alice.toast(), "Pilihan tidak tersedia.");
        backend.wallets[0].isActive = false;
        await alice.tap(`d:${draftId}:w:1`);
        assert.equal(alice.toast(), "Pilihan tidak tersedia.");
        assert.deepEqual(alice.labels(), ["Bank", "◀ Kembali", "Batalkan"]);
    });

    test("kategori jenis lain atau milik pengguna lain tidak bisa dipilih", async () => {
        await alice.say("/catat");
        await alice.press("Pengeluaran");
        await alice.say("100");
        await alice.press("Tunai");
        const draftId = alice.data()[0].split(":")[1];

        for (const categoryId of [5, 7, 999]) {
            await alice.tap(`d:${draftId}:c:${categoryId}`);
            assert.equal(alice.toast(), "Pilihan tidak tersedia.", String(categoryId));
        }
    });

    test("backend menolak saat Simpan (dompet baru saja nonaktif): draft dibuang, tidak ada yang tersimpan", async () => {
        await alice.fill("Pengeluaran", expense);
        backend.failures.createExpense = new AppError(422, "WALLET_INACTIVE", "inactive");
        await alice.press("Simpan");
        assert.match(alice.text(), /Dompet sudah tidak aktif.*Tidak ada yang disimpan/);
        assert.deepEqual(alice.labels(), []);
        assert.equal(backend.transactions.length, 0);
    });

    test("teks di langkah tombol, pesan non-teks, dan keterangan terlalu panjang ditangani", async () => {
        await alice.say("/catat");
        await alice.press("Pengeluaran");
        await alice.say("100");
        await alice.say("Tunai");
        assert.equal(alice.text(), TX_TEXTS.useButtons);
        await bot.handleUpdate({
            update_id: 990001,
            message: { message_id: 1, date: 0, from: { id: A, is_bot: false, first_name: "Uji" }, chat: { id: A, type: "private" }, sticker: { file_id: "x" } },
        });
        assert.equal(alice.text(), TX_TEXTS.textOnly);

        await alice.fill("Pengeluaran", { ...expense, description: "x".repeat(501) });
        assert.equal(alice.text(), TX_TEXTS.descriptionTooLong);
        assert.deepEqual(creates(), []);
    });
});

describe("konfirmasi dan pembatalan", () => {
    for (const [kind, data, balances] of [
        ["Pemasukan", income, { 1: 100000, 2: 50000 }],
        ["Pengeluaran", expense, { 1: 75000, 2: 0 }],
        ["Transfer", transfer, { 1: 89999.5, 2: 10000.5 }],
    ]) {
        test(`konfirmasi ${kind}: CONFIRMED dan saldo terbaru ditampilkan`, async () => {
            await alice.fill(kind, data);
            await alice.press("Simpan");
            await alice.press("Konfirmasi");
            assert.match(alice.text(), /Status: ✅ CONFIRMED/);
            assert.match(alice.text(), /Saldo terbaru:\n• /);
            assert.deepEqual(alice.labels(), []);
            assert.deepEqual({ 1: backend.balanceOf(1n), 2: backend.balanceOf(2n) }, balances);
        });
    }

    test("batalkan PENDING: CANCELLED, saldo tetap", async () => {
        await alice.fill("Pengeluaran", expense);
        await alice.press("Simpan");
        await alice.press("Batalkan");
        assert.match(alice.text(), /Status: ❌ CANCELLED/);
        assert.equal(backend.balanceOf(1n), 100000);
    });

    test("saldo tidak cukup: pesan jelas, tetap PENDING, masih bisa dibatalkan", async () => {
        await alice.fill("Pengeluaran", { ...expense, amount: "150.000" });
        await alice.press("Simpan");
        await alice.press("Konfirmasi");
        assert.match(alice.text(), /Saldo tidak cukup\. Tersedia Rp 100\.000, dibutuhkan Rp 150\.000/);
        assert.match(alice.text(), /Status: ⏳ PENDING/);
        assert.deepEqual(alice.labels(), ["Konfirmasi", "Batalkan"]);
        assert.equal(backend.balanceOf(1n), 100000);
    });

    test("daftar PENDING punya tombol Tinjau yang membuka kartu transaksi", async () => {
        await alice.fill("Pengeluaran", expense);
        await alice.press("Simpan");
        await alice.say("/transaksi");
        assert.deepEqual(alice.labels(), ["Tinjau 1"]);
        await alice.press("Tinjau 1");
        assert.match(alice.text(), /^Transaksi #1\nJenis: Pengeluaran\nNominal: Rp 25\.000/);
        assert.deepEqual(alice.labels(), ["Konfirmasi", "Batalkan"]);
    });
});

describe("callback lama, berulang, dan dimanipulasi", () => {
    test("Simpan ditekan dua kali (termasuk bersamaan): satu transaksi", async () => {
        await alice.fill("Pengeluaran", expense);
        const save = alice.data()[0];
        await Promise.all([alice.tap(save), alice.tap(save)]);
        await alice.tap(save);
        assert.equal(creates().length, 1);
        assert.equal(alice.toast(), TX_TEXTS.expired);
    });

    test("Batalkan lama setelah CONFIRMED tidak membatalkan; konfirmasi ulang tidak mengubah apa pun", async () => {
        await alice.fill("Pengeluaran", expense);
        await alice.press("Simpan");
        await alice.tap("t:ok:1");
        await alice.tap("t:no:1");
        assert.match(alice.text(), /sudah dikonfirmasi, jadi tidak dibatalkan/);
        await alice.tap("t:ok:1");
        assert.match(alice.text(), /sudah diproses sebelumnya/);
        assert.ok(!backend.calls.some(([n]) => n === "cancelTransaction"));
        assert.equal(backend.balanceOf(1n), 75000);
    });

    test("Konfirmasi dan Batalkan ditekan bersamaan: hanya yang pertama berlaku", async () => {
        await alice.fill("Pengeluaran", expense);
        await alice.press("Simpan");
        await Promise.all([alice.tap("t:ok:1"), alice.tap("t:no:1")]);
        assert.equal(backend.transactions[0].status, "CONFIRMED");
        assert.ok(!backend.calls.some(([n]) => n === "cancelTransaction"));
    });

    test("tombol draft lama atau beda langkah ditolak; draft kedaluwarsa ditolak", async () => {
        await alice.fill("Pengeluaran", expense);
        const oldSave = alice.data()[0];
        await alice.fill("Pengeluaran", expense);
        await alice.tap(oldSave);
        assert.equal(alice.toast(), TX_TEXTS.expired);

        const draftId = oldSave.split(":")[1];
        const freshSave = alice.data()[0];
        assert.ok(!freshSave.includes(draftId));
        await alice.tap(freshSave.replace("save", "skip"));
        assert.equal(alice.toast(), TX_TEXTS.stale);

        clock = 16 * 60_000;
        await alice.tap(freshSave);
        assert.equal(alice.toast(), TX_TEXTS.expired);
        assert.deepEqual(creates(), []);
    });

    test("format callback yang dimanipulasi tidak sampai ke service", async () => {
        await alice.fill("Pengeluaran", expense);
        const save = alice.data()[0];
        backend.calls.length = 0;

        for (const data of ["t:ok:0", "t:ok:-1", "t:ok:1;userId=2", "t:void:1", "tx:new:xx", `${save};amount=1`, `${save}:1`, "d:zz:save", "t:ok:"]) {
            await alice.tap(data);
        }

        assert.deepEqual(backend.calls, []);
    });
});

describe("dua pengguna", () => {
    test("B tidak bisa memakai draft atau transaksi milik A", async () => {
        await alice.fill("Pengeluaran", expense);
        const save = alice.data()[0];
        await bob.tap(save);
        assert.equal(bob.toast(), TX_TEXTS.expired);
        assert.deepEqual(creates(), []);

        await alice.tap(save);

        for (const data of ["t:view:1", "t:ok:1", "t:no:1"]) {
            await bob.tap(data);
            assert.equal(bob.text(), TX_TEXTS.notFound, data);
        }

        assert.equal(backend.transactions[0].status, "PENDING");
        assert.ok(backend.calls.filter(([n]) => n === "confirmTransaction").every(([, userId]) => userId === UB));
    });
});

describe("kegagalan database", () => {
    const dbError = () => Object.assign(new Error("Can't reach database server at `db.rahasia:3306`"), { code: "P1001" });

    test("Simpan gagal: draft dikunci, simpan ulang memakai kunci idempotency yang sama", async () => {
        await alice.fill("Pengeluaran", expense);
        backend.failures.createExpense = dbError();
        await alice.press("Simpan");
        assert.match(alice.text(), /belum dapat dipastikan/);
        assert.deepEqual(alice.labels(), ["Simpan", "Batalkan"]);
        await alice.press("Simpan");
        const [first, second] = creates();
        assert.equal(first[2].idempotencyKey, second[2].idempotencyKey);
        assert.match(alice.text(), /PENDING/);
        assert.match(log.text(), /Gagal menyimpan transaksi \[P1001\]/);
        assert.ok(!/rahasia|3306/.test(log.text() + JSON.stringify(fake.calls)));
    });

    test("membuang draft setelah Simpan gagal memberi tahu agar memeriksa /transaksi", async () => {
        await alice.fill("Pengeluaran", expense);
        backend.failures.createExpense = dbError();
        await alice.press("Simpan");
        await alice.press("Batalkan");
        assert.equal(alice.text(), TX_TEXTS.draftCancelledAfterAttempt);
    });

    test("konfirmasi, pembatalan, dan pemuatan pilihan gagal: balasan aman", async () => {
        await alice.fill("Pengeluaran", expense);
        await alice.press("Simpan");
        backend.failures.confirmTransaction = dbError();
        await alice.tap("t:ok:1");
        assert.equal(alice.text(), TX_TEXTS.actionUnknown);
        backend.failures.cancelTransaction = dbError();
        await alice.tap("t:no:1");
        assert.equal(alice.text(), TX_TEXTS.actionUnknown);
        assert.equal(backend.transactions[0].status, "PENDING");

        await alice.say("/catat");
        await alice.press("Pengeluaran");
        backend.failures.listActiveWallets = dbError();
        await alice.say("100");
        assert.equal(alice.text(), TX_TEXTS.loadError);
        assert.ok(!/rahasia|3306/.test(log.text() + JSON.stringify(fake.calls)));
    });
});

describe("membatalkan draft", () => {
    test("tombol Batalkan dan /batal membuang draft tanpa menyimpan", async () => {
        await alice.fill("Pengeluaran", expense);
        await alice.press("Batalkan");
        assert.equal(alice.text(), TX_TEXTS.draftCancelled);

        await alice.say("/catat");
        await alice.press("Pemasukan");
        await alice.say("/batal");
        assert.equal(alice.text(), TX_TEXTS.draftCancelled);
        await alice.say("/batal");
        assert.equal(alice.text(), TX_TEXTS.noDraft);
        await alice.say("5000");
        assert.equal(alice.text(), TEXTS.freeText);
        assert.deepEqual(writesMade(), []);
    });

    test("perintah atau tombol menu lain di tengah input membuang draft lalu dijalankan", async () => {
        for (const leave of [() => alice.say("/saldo"), () => alice.tap("menu:saldo")]) {
            await alice.say("/catat");
            await alice.press("Pengeluaran");
            fake.calls.length = 0;
            await leave();
            const sent = fake.sent().map((c) => c.body.text);
            assert.equal(sent[0], TX_TEXTS.draftCancelled);
            assert.match(sent[1], /^Saldo dompet/);
            await alice.say("100");
            assert.equal(alice.text(), TEXTS.freeText);
        }
    });
});

test("writes tanpa reads ditolak saat bot dibuat", () => {
    assert.throws(
        () => buildBot({ token: FAKE_TOKEN, allowedUserIds: new Set(["1"]), resolveUserId: async () => 1n, writes: {}, logger: createLogger() }),
        TypeError
    );
});
