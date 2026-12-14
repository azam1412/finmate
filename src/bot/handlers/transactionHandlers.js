// Pencatatan, konfirmasi, dan pembatalan transaksi (Stage 3D).
//
// ATURAN:
//  - Tidak ada Prisma, query, atau perhitungan saldo di sini. Semua lewat fungsi `writes`/`reads`
//    yang disuntikkan (service backend), yang juga memeriksa ownership.
//  - userId internal HANYA dari ctx.state.userId.
//  - Callback data tidak tepercaya: formatnya diperiksa ketat, hanya berisi id draft acak dan id
//    objek. Nominal, keterangan, dan jenis transaksi diambil dari draft di server.
//  - Tombol "Batalkan" di bot hanya untuk transaksi PENDING. Tombol lama tidak boleh membatalkan
//    transaksi yang sudah CONFIRMED.
//  - Teks biasa tanpa parse_mode. Log hanya berisi kode error.

import { Markup } from "telegraf";
import { parseAmountInput } from "../amountInput.js";
import { createDraftStore } from "../draftStore.js";
import { createUserLock } from "../userLock.js";
import { formatRupiah } from "../format.js";

export const MAX_DESCRIPTION_LENGTH = 500; // sama dengan parseDescription di backend

export const TX_TEXTS = Object.freeze({
    chooseType: "Catat transaksi. Pilih jenisnya:",
    askAmount: "Ketik nominalnya. Contoh: 25000, 25.000, atau 25.000,50",
    askDescription: "Ketik keterangan (opsional), atau tekan Lewati.",
    useButtons: "Silakan pilih dengan tombol di atas, atau ketik /batal.",
    textOnly: "Kirim sebagai pesan teks, atau ketik /batal.",
    stale: "Tombol ini sudah tidak berlaku.",
    expired: "Draft sudah tidak berlaku. Mulai lagi dengan /catat.",
    draftCancelled: "Draft pencatatan dibatalkan. Tidak ada yang disimpan.",
    draftCancelledAfterAttempt:
        "Draft dibuang. Penyimpanan sebelumnya gagal dan hasilnya belum pasti; periksa /transaksi.",
    noDraft: "Tidak ada draft yang sedang diisi.",
    noWallet: "Belum ada dompet aktif, jadi transaksi belum bisa dicatat.",
    needTwoWallets: "Transfer membutuhkan minimal dua dompet aktif.",
    noCategory: "Belum ada kategori untuk jenis transaksi ini.",
    descriptionTooLong: `Keterangan maksimal ${MAX_DESCRIPTION_LENGTH} karakter. Ketik lagi yang lebih pendek.`,
    loadError: "Data belum dapat dimuat. Silakan coba lagi.",
    saveUnknown:
        "Transaksi belum dapat dipastikan tersimpan. Tekan Simpan lagi (aman, tidak akan dobel) atau Batalkan.",
    actionUnknown: "Status transaksi belum dapat dipastikan. Periksa /riwayat sebelum mencoba lagi.",
    notFound: "Transaksi tidak ditemukan.",
});

const AMOUNT_ERRORS = {
    EMPTY: "Nominal tidak boleh kosong.",
    NOT_POSITIVE: "Nominal harus lebih besar dari nol.",
    FORMAT: "Format nominal tidak dikenali.",
    TOO_LARGE: "Nominal terlalu besar (maksimal 13 digit sebelum koma).",
};

const TYPES = {
    in: { type: "INCOME", label: "Pemasukan", create: "createIncome", steps: ["amount", "wallet", "category", "description", "review"] },
    out: { type: "EXPENSE", label: "Pengeluaran", create: "createExpense", steps: ["amount", "wallet", "category", "description", "review"] },
    tf: { type: "TRANSFER", label: "Transfer", create: "createTransfer", steps: ["amount", "wallet", "destination", "description", "review"] },
};

const TYPE_LABELS = { INCOME: "Pemasukan", EXPENSE: "Pengeluaran", TRANSFER: "Transfer" };
const STATUS_LINES = { PENDING: "⏳ PENDING", CONFIRMED: "✅ CONFIRMED", CANCELLED: "❌ CANCELLED" };

// Error definitif saat menyimpan: dipastikan TIDAK ada yang tersimpan, draft dibuang.
const CREATE_REJECTIONS = {
    WALLET_NOT_FOUND: "Dompet tidak ditemukan.",
    WALLET_INACTIVE: "Dompet sudah tidak aktif.",
    CATEGORY_NOT_FOUND: "Kategori tidak ditemukan.",
    CATEGORY_TYPE_MISMATCH: "Kategori tidak sesuai dengan jenis transaksi.",
    TRANSFER_SAME_WALLET: "Dompet sumber dan tujuan harus berbeda.",
    VALIDATION_ERROR: "Data transaksi tidak valid.",
};

const TYPE_CALLBACK = /^tx:new:(in|out|tf)$/;
const DRAFT_CALLBACK = /^d:([0-9a-f]{16}):(?:(w|dw|c):([1-9]\d{0,18})|(skip|save|cancel|back))$/;
const TX_CALLBACK = /^t:(view|ok|no):([1-9]\d{0,18})$/;

const appCode = (error) => (error?.name === "AppError" ? error.code : undefined);

function safeCode(error) {
    const code = error?.code ?? error?.errorCode;
    return typeof code === "string" || typeof code === "number"
        ? String(code).replace(/[^A-Za-z0-9_]/g, "").slice(0, 30)
        : "";
}

const button = (text, data) => Markup.button.callback(text, data);

function pairs(buttons) {
    const rows = [];

    for (let i = 0; i < buttons.length; i += 2) {
        rows.push(buttons.slice(i, i + 2));
    }

    return rows;
}

const typeMenu = () => ({
    text: TX_TEXTS.chooseType,
    keyboard: Markup.inlineKeyboard([
        [button("Pemasukan", "tx:new:in"), button("Pengeluaran", "tx:new:out")],
        [button("Transfer", "tx:new:tf")],
        [button("Kembali ke menu", "tx:menu")],
    ]),
});

function detailLines({ type, amount, walletName, destinationName, categoryName, description }) {
    const lines = [`Jenis: ${TYPE_LABELS[type] ?? type}`, `Nominal: ${formatRupiah(amount)}`];

    if (type === "TRANSFER") {
        lines.push(`Dompet sumber: ${walletName}`, `Dompet tujuan: ${destinationName}`);
    } else {
        lines.push(`${type === "INCOME" ? "Dompet tujuan" : "Dompet sumber"}: ${walletName}`, `Kategori: ${categoryName}`);
    }

    lines.push(`Keterangan: ${description || "-"}`);

    return lines;
}

function transactionCard(id, status, details, note) {
    const lines = [`Transaksi #${id}`, ...detailLines(details), `Status: ${STATUS_LINES[status] ?? status}`];

    if (note) {
        lines.push("", note);
    }

    return {
        text: lines.join("\n"),
        keyboard:
            status === "PENDING"
                ? Markup.inlineKeyboard([[button("Konfirmasi", `t:ok:${id}`), button("Batalkan", `t:no:${id}`)]])
                : undefined,
    };
}

export function registerTransactionHandlers(bot, { writes, reads, logger, menuView, drafts = createDraftStore() }) {
    if (!writes || !reads) {
        throw new TypeError("writes dan reads wajib diisi");
    }

    const withLock = createUserLock();

    function logFailure(action, error) {
        const code = safeCode(error);
        logger.error(`Gagal ${action}${code ? ` [${code}]` : ""}`);
    }

    const key = (ctx) => ctx.state.telegramUserId;
    const currentDraft = (ctx) => drafts.get(key(ctx), ctx.state.userId);
    const send = (ctx, view) => ctx.reply(view.text, view.keyboard);

    async function edit(ctx, view) {
        try {
            await ctx.editMessageText(view.text, view.keyboard);
        } catch (error) {
            if (!/not modified/i.test(String(error?.description ?? error?.message ?? ""))) {
                await send(ctx, view);
            }
        }
    }

    async function answer(ctx, text) {
        try {
            await ctx.answerCbQuery(text);
        } catch {
            // abaikan
        }
    }

    function discardNotice(draft) {
        return draft.attempted ? TX_TEXTS.draftCancelledAfterAttempt : TX_TEXTS.draftCancelled;
    }

    function nav(draft) {
        return [button("◀ Kembali", `d:${draft.id}:back`), button("Batalkan", `d:${draft.id}:cancel`)];
    }

    const summary = (draft) => ({
        type: TYPES[draft.kind].type,
        amount: draft.amount,
        walletName: draft.wallet?.name,
        destinationName: draft.destination?.name,
        categoryName: draft.category?.name,
        description: draft.description,
    });

    // Pilihan selalu dimuat ulang dari service: dipakai untuk menampilkan tombol DAN memeriksa
    // bahwa id dari callback memang boleh dipakai pengguna ini.
    async function options(draft, step) {
        if (step === "category") {
            return writes.listUsableCategories(draft.userId, TYPES[draft.kind].type);
        }

        const wallets = await writes.listActiveWallets(draft.userId);

        return step === "destination" ? wallets.filter((w) => w.id !== draft.wallet?.id) : wallets;
    }

    async function stepView(draft) {
        const { step } = draft;
        const title = TYPES[draft.kind].label;

        if (step === "amount") {
            return { text: `${title}\n${TX_TEXTS.askAmount}`, keyboard: Markup.inlineKeyboard([nav(draft)]) };
        }

        if (step === "description") {
            return {
                text: `${title}\n${TX_TEXTS.askDescription}`,
                keyboard: Markup.inlineKeyboard([[button("Lewati", `d:${draft.id}:skip`)], nav(draft)]),
            };
        }

        if (step === "review") {
            return {
                text: ["Ringkasan (belum disimpan)", ...detailLines(summary(draft))].join("\n"),
                keyboard: Markup.inlineKeyboard(
                    draft.attempted
                        ? [[button("Simpan", `d:${draft.id}:save`), button("Batalkan", `d:${draft.id}:cancel`)]]
                        : [[button("Simpan", `d:${draft.id}:save`), button("Batalkan", `d:${draft.id}:cancel`)], [button("◀ Kembali", `d:${draft.id}:back`)]]
                ),
            };
        }

        const list = await options(draft, step);
        const prefix = step === "category" ? "c" : step === "destination" ? "dw" : "w";
        const question =
            step === "category"
                ? "Pilih kategori:"
                : step === "destination"
                  ? "Pilih dompet tujuan:"
                  : draft.kind === "in"
                    ? "Pilih dompet tujuan:"
                    : "Pilih dompet sumber:";

        if (list.length === 0) {
            const empty =
                step === "category" ? TX_TEXTS.noCategory : step === "destination" ? TX_TEXTS.needTwoWallets : TX_TEXTS.noWallet;
            return { text: empty, keyboard: Markup.inlineKeyboard([nav(draft)]) };
        }

        return {
            text: `${title} · ${formatRupiah(draft.amount)}\n${question}`,
            keyboard: Markup.inlineKeyboard([
                ...pairs(list.map((item) => button(item.name, `d:${draft.id}:${prefix}:${item.id}`))),
                nav(draft),
            ]),
        };
    }

    // Menampilkan langkah saat ini. Kegagalan memuat pilihan tidak menghapus draft.
    async function showStep(ctx, draft, deliver = send) {
        let view;

        try {
            view = await stepView(draft);
        } catch (error) {
            logFailure("memuat pilihan", error);
            view = { text: TX_TEXTS.loadError, keyboard: Markup.inlineKeyboard([nav(draft)]) };
        }

        await deliver(ctx, view);
    }

    function advance(draft) {
        const { steps } = TYPES[draft.kind];
        draft.step = steps[steps.indexOf(draft.step) + 1];
        drafts.touch(draft);
    }

    async function save(ctx, draft) {
        const { create, type } = TYPES[draft.kind];
        const input = {
            walletId: draft.wallet.id,
            amount: draft.amount,
            source: "TELEGRAM",
            description: draft.description,
            // Kunci tetap selama draft hidup: menyimpan ulang tidak membuat transaksi ganda.
            idempotencyKey: `tg-${draft.id}`,
            ...(type === "TRANSFER" ? { destinationWalletId: draft.destination.id } : { categoryId: draft.category.id }),
        };

        let result;

        try {
            result = await writes[create](draft.userId, input);
        } catch (error) {
            const rejection = CREATE_REJECTIONS[appCode(error)];

            if (rejection) {
                drafts.delete(key(ctx));
                await edit(ctx, { text: `${rejection} Tidak ada yang disimpan. Mulai lagi dengan /catat.` });
                return;
            }

            // Hasil tidak diketahui: isi draft dikunci supaya kunci idempotency tetap berlaku.
            logFailure("menyimpan transaksi", error);
            draft.attempted = true;
            drafts.touch(draft);
            const view = await stepView(draft);
            await edit(ctx, { ...view, text: `${view.text}\n\n${TX_TEXTS.saveUnknown}` });
            return;
        }

        drafts.delete(key(ctx));
        const { transaction } = result;
        await edit(
            ctx,
            transactionCard(
                transaction.id,
                transaction.status,
                summary(draft),
                transaction.status === "PENDING" ? "Tersimpan. Saldo belum berubah sampai dikonfirmasi." : undefined
            )
        );
    }

    // Kartu transaksi dari database (untuk tombol Tinjau/Konfirmasi/Batalkan).
    async function loadCard(userId, id, note) {
        const tx = await writes.getTransaction(userId, id);
        const walletIds = [tx.walletId, tx.destinationWalletId].filter((v) => v !== null && v !== undefined);
        const wallets = await reads.getWalletLabels(userId, walletIds);
        const categories = await reads.getCategoryLabels(userId, tx.categoryId ? [tx.categoryId] : []);
        const walletName = (walletId) => wallets.get(walletId)?.name ?? "Dompet tidak diketahui";

        return {
            status: tx.status,
            view: transactionCard(
                tx.id,
                tx.status,
                {
                    type: tx.type,
                    amount: tx.amount,
                    walletName: walletName(tx.walletId),
                    destinationName: walletName(tx.destinationWalletId),
                    categoryName: categories.get(tx.categoryId)?.name ?? "Tanpa kategori",
                    description: tx.description,
                },
                note
            ),
        };
    }

    // Keterangan hasil setelah aksi berhasil. Kegagalan memuat tambahan TIDAK mengubah hasil aksi.
    async function balanceNote(userId, balances) {
        const labels = await reads.getWalletLabels(userId, balances.map((b) => b.walletId));

        return ["Saldo terbaru:", ...balances.map((b) => `• ${labels.get(b.walletId)?.name ?? "Dompet"}: ${formatRupiah(b.balance)}`)].join("\n");
    }

    async function showResult(ctx, userId, id, status, note) {
        try {
            const { view } = await loadCard(userId, id, note);
            await edit(ctx, view);
        } catch (error) {
            logFailure("memuat transaksi", error);
            await edit(ctx, { text: [`Transaksi #${id}`, `Status: ${STATUS_LINES[status]}`, note].filter(Boolean).join("\n") });
        }
    }

    async function actionFailed(ctx, userId, id, error) {
        const code = appCode(error);

        if (code === "TRANSACTION_NOT_FOUND") {
            await send(ctx, { text: TX_TEXTS.notFound });
            return;
        }

        let message;

        if (code === "INSUFFICIENT_BALANCE") {
            message =
                `Saldo tidak cukup. Tersedia ${formatRupiah(error.details?.available)}, dibutuhkan ${formatRupiah(error.details?.required)}. ` +
                "Transaksi tetap PENDING.";
        } else if (code === "WALLET_INACTIVE" || code === "WALLET_NOT_FOUND") {
            message = "Dompet transaksi ini tidak aktif atau tidak ditemukan. Status transaksi tidak berubah.";
        } else if (code === "TRANSACTION_NOT_PENDING" || code === "TRANSACTION_ALREADY_CANCELLED") {
            message = "Transaksi ini sudah diproses sebelumnya. Tidak ada perubahan.";
        } else if (code === "TRANSACTION_CHANGED") {
            message = "Transaksi sedang berubah. Silakan coba lagi.";
        } else {
            logFailure("memproses transaksi", error);
            await send(ctx, { text: TX_TEXTS.actionUnknown });
            return;
        }

        try {
            const { view } = await loadCard(userId, id, message);
            await edit(ctx, view);
        } catch (loadError) {
            logFailure("memuat transaksi", loadError);
            await send(ctx, { text: message });
        }
    }

    async function confirm(ctx, userId, id) {
        let result;

        try {
            result = await writes.confirmTransaction(userId, id);
        } catch (error) {
            await actionFailed(ctx, userId, id, error);
            return;
        }

        let note;

        try {
            note = await balanceNote(userId, result.balances);
        } catch (error) {
            logFailure("memuat saldo", error);
            note = "Berhasil dikonfirmasi. Cek /saldo untuk saldo terbaru.";
        }

        await showResult(ctx, userId, id, "CONFIRMED", note);
    }

    async function cancel(ctx, userId, id) {
        try {
            // Service mengizinkan CONFIRMED dibatalkan; bot sengaja tidak, karena tombol ini
            // berasal dari kartu PENDING yang bisa saja sudah basi.
            const tx = await writes.getTransaction(userId, id);

            if (tx.status !== "PENDING") {
                const { view } = await loadCard(
                    userId,
                    id,
                    tx.status === "CANCELLED"
                        ? "Transaksi ini sudah dibatalkan sebelumnya."
                        : "Transaksi ini sudah dikonfirmasi, jadi tidak dibatalkan lewat tombol ini."
                );
                await edit(ctx, view);
                return;
            }

            await writes.cancelTransaction(userId, id);
        } catch (error) {
            await actionFailed(ctx, userId, id, error);
            return;
        }

        await showResult(ctx, userId, id, "CANCELLED", "Dibatalkan. Saldo tidak berubah.");
    }

    // Semua update satu pengguna diproses berurutan; perintah/menu lain menutup draft.
    bot.use((ctx, next) =>
        withLock(key(ctx), async () => {
            const draft = currentDraft(ctx);
            const text = ctx.message?.text;
            const data = ctx.callbackQuery?.data;
            const leaving =
                (typeof text === "string" && text.startsWith("/") && !/^\/batal(?:@\w+)?(?:\s|$)/.test(text)) ||
                (typeof data === "string" && data.startsWith("menu:"));

            if (draft && leaving) {
                drafts.delete(key(ctx));
                await ctx.reply(discardNotice(draft));
            }

            return next();
        })
    );

    bot.command("catat", (ctx) => send(ctx, typeMenu()));

    bot.command("batal", async (ctx) => {
        const draft = currentDraft(ctx);
        drafts.delete(key(ctx));
        await ctx.reply(draft ? discardNotice(draft) : TX_TEXTS.noDraft);
    });

    bot.action("menu:catat", async (ctx) => {
        await answer(ctx);
        await send(ctx, typeMenu());
    });

    // Draft yang penyimpanannya belum pasti tidak boleh hilang tanpa pemberitahuan.
    async function warnIfAttempted(ctx) {
        if (currentDraft(ctx)?.attempted) {
            await ctx.reply(TX_TEXTS.draftCancelledAfterAttempt);
        }
    }

    bot.action("tx:menu", async (ctx) => {
        await answer(ctx);
        await warnIfAttempted(ctx);
        drafts.delete(key(ctx));
        await edit(ctx, menuView());
    });

    bot.action(TYPE_CALLBACK, async (ctx) => {
        await answer(ctx);
        await warnIfAttempted(ctx);
        const draft = drafts.start(key(ctx), { userId: ctx.state.userId, kind: ctx.match[1], step: "amount", description: null });
        await showStep(ctx, draft);
    });

    bot.action(DRAFT_CALLBACK, async (ctx) => {
        const [, draftId, pick, pickedId, verb] = ctx.match;
        const draft = currentDraft(ctx);

        if (!draft || draft.id !== draftId) {
            await answer(ctx, TX_TEXTS.expired);
            return;
        }

        if (verb === "cancel") {
            await answer(ctx);
            drafts.delete(key(ctx));
            await edit(ctx, { text: discardNotice(draft) });
            return;
        }

        if (verb === "save") {
            if (draft.step !== "review") {
                await answer(ctx, TX_TEXTS.stale);
                return;
            }

            await answer(ctx);
            await save(ctx, draft);
            return;
        }

        if (verb === "back") {
            if (draft.attempted) {
                await answer(ctx, TX_TEXTS.stale);
                return;
            }

            await answer(ctx);
            const { steps } = TYPES[draft.kind];
            const index = steps.indexOf(draft.step);

            if (index === 0) {
                drafts.delete(key(ctx));
                await edit(ctx, typeMenu());
                return;
            }

            draft.step = steps[index - 1];
            drafts.touch(draft);
            await showStep(ctx, draft, edit);
            return;
        }

        if (verb === "skip") {
            if (draft.step !== "description") {
                await answer(ctx, TX_TEXTS.stale);
                return;
            }

            await answer(ctx);
            draft.description = null;
            advance(draft);
            await showStep(ctx, draft, edit);
            return;
        }

        const expected = { w: "wallet", dw: "destination", c: "category" }[pick];

        if (draft.step !== expected) {
            await answer(ctx, TX_TEXTS.stale);
            return;
        }

        let chosen;

        try {
            chosen = (await options(draft, expected)).find((item) => String(item.id) === pickedId);
        } catch (error) {
            logFailure("memuat pilihan", error);
            await answer(ctx, TX_TEXTS.loadError);
            return;
        }

        if (!chosen) {
            await answer(ctx, "Pilihan tidak tersedia.");
            await showStep(ctx, draft);
            return;
        }

        await answer(ctx);
        draft[expected] = { id: chosen.id, name: chosen.name };
        advance(draft);
        await showStep(ctx, draft, edit);
    });

    bot.action(TX_CALLBACK, async (ctx) => {
        await answer(ctx);
        const [, action, id] = ctx.match;
        const { userId } = ctx.state;

        if (action === "ok") {
            await confirm(ctx, userId, id);
        } else if (action === "no") {
            await cancel(ctx, userId, id);
        } else {
            try {
                const { view } = await loadCard(userId, id);
                await send(ctx, view);
            } catch (error) {
                if (appCode(error) === "TRANSACTION_NOT_FOUND") {
                    await send(ctx, { text: TX_TEXTS.notFound });
                } else {
                    logFailure("memuat transaksi", error);
                    await send(ctx, { text: TX_TEXTS.loadError });
                }
            }
        }
    });

    // Masukan teks hanya diproses bila ada draft; selain itu diteruskan ke handler statis.
    bot.on("message", async (ctx, next) => {
        const draft = currentDraft(ctx);
        const text = ctx.message.text;

        if (!draft || (typeof text === "string" && text.startsWith("/"))) {
            return next();
        }

        if (typeof text !== "string") {
            await ctx.reply(TX_TEXTS.textOnly);
            return;
        }

        if (draft.step === "amount") {
            const parsed = parseAmountInput(text);

            if (parsed.error) {
                await ctx.reply(`${AMOUNT_ERRORS[parsed.error]}\n${TX_TEXTS.askAmount}`);
                return;
            }

            draft.amount = parsed.value;
        } else if (draft.step === "description") {
            const description = text.trim();

            if (description.length > MAX_DESCRIPTION_LENGTH) {
                await ctx.reply(TX_TEXTS.descriptionTooLong);
                return;
            }

            draft.description = description || null;
        } else {
            await ctx.reply(TX_TEXTS.useButtons);
            return;
        }

        advance(draft);
        await showStep(ctx, draft);
    });
}
