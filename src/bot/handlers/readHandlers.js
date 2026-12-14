// Handler baca-saja (Stage 3C): Cek Saldo, Cek Transaksi (PENDING), dan Riwayat.
//
// ATURAN:
//  - Hanya MEMBACA lewat fungsi `reads` yang disuntikkan (service backend). Tidak ada perhitungan saldo
//    atau query di sini. Aksi yang mengubah data ada di transactionHandlers.js (Stage 3D).
//  - userId internal HANYA dari ctx.state.userId (diisi middleware identitas 3B). Teks pesan dan
//    callback data tidak pernah dibaca sebagai userId; callback data pagination hanya memuat nomor halaman.
//  - Gagal membaca data: balasan generik; log hanya berisi KODE error (pesan Prisma bisa memuat
//    detail query atau alamat database).
//  - Teks biasa tanpa parse_mode.

import { Markup } from "telegraf";
import { formatBalances, formatTransactionPage } from "../format.js";

export const PAGE_SIZE = 5;

export const READ_TEXTS = Object.freeze({
    error: "Data belum dapat dimuat. Silakan coba lagi nanti.",
    pendingEmpty: "Tidak ada transaksi yang menunggu konfirmasi.",
    historyEmpty: "Belum ada transaksi.",
    pendingTitle: "Transaksi menunggu konfirmasi",
    historyTitle: "Riwayat transaksi",
});

const PAGE_CALLBACK = /^(pend|hist):([1-9]\d{0,3})$/;

function safeCode(error) {
    const code = error?.code ?? error?.errorCode;
    return typeof code === "string" || typeof code === "number"
        ? String(code).replace(/[^A-Za-z0-9_]/g, "").slice(0, 30)
        : "";
}

export function registerReadHandlers(bot, { reads, timeZone, logger, pageSize = PAGE_SIZE, reviewButtons = false }) {
    if (!reads) {
        throw new TypeError("reads wajib diisi");
    }

    async function loadBalances(userId) {
        const balances = await reads.getWalletBalances(userId);
        const active = [...balances.values()].filter((wallet) => wallet.isActive);
        const labels = await reads.getWalletLabels(userId, active.map((wallet) => wallet.walletId));

        return {
            text: formatBalances(
                active.map((wallet) => ({
                    name: wallet.name,
                    type: labels.get(wallet.walletId)?.type,
                    balance: wallet.balance,
                }))
            ),
        };
    }

    async function loadTransactions(userId, kind, requestedPage) {
        const pending = kind === "pend";
        const fetchPage = (page) =>
            reads.listTransactions(userId, {
                page: String(page),
                limit: String(pageSize),
                ...(pending ? { status: "PENDING" } : {}),
            });

        let result = await fetchPage(requestedPage);

        // Tombol lama menunjuk halaman yang sudah tidak ada: tampilkan halaman terakhir.
        if (result.transactions.length === 0 && result.pagination.total > 0) {
            result = await fetchPage(result.pagination.totalPages);
        }

        const { transactions, pagination } = result;

        const walletIds = transactions.flatMap((tx) =>
            tx.destinationWalletId === null || tx.destinationWalletId === undefined
                ? [tx.walletId]
                : [tx.walletId, tx.destinationWalletId]
        );
        const categoryIds = transactions.filter((tx) => tx.categoryId !== null && tx.categoryId !== undefined).map((tx) => tx.categoryId);

        const wallets = await reads.getWalletLabels(userId, walletIds);
        const categories = await reads.getCategoryLabels(userId, categoryIds);

        const text = formatTransactionPage({
            title: pending ? READ_TEXTS.pendingTitle : READ_TEXTS.historyTitle,
            emptyText: pending ? READ_TEXTS.pendingEmpty : READ_TEXTS.historyEmpty,
            transactions,
            pagination,
            timeZone,
            showStatus: !pending,
            walletName: (id) => wallets.get(BigInt(id))?.name,
            categoryName: (id) => categories.get(BigInt(id))?.name,
        });

        const buttons = [];

        if (pagination.page > 1) {
            buttons.push(Markup.button.callback("◀ Sebelumnya", `${kind}:${pagination.page - 1}`));
        }

        if (pagination.page < pagination.totalPages) {
            buttons.push(Markup.button.callback("Berikutnya ▶", `${kind}:${pagination.page + 1}`));
        }

        // Stage 3D: tombol Tinjau membuka kartu transaksi PENDING (nomor sama dengan daftar).
        const rows = [];

        if (pending && reviewButtons && transactions.length > 0) {
            const first = (pagination.page - 1) * pagination.limit;
            rows.push(transactions.map((tx, index) => Markup.button.callback(`Tinjau ${first + index + 1}`, `t:view:${tx.id}`)));
        }

        if (buttons.length > 0) {
            rows.push(buttons);
        }

        return { text, keyboard: rows.length > 0 ? Markup.inlineKeyboard(rows) : undefined };
    }

    // Membaca data dengan aman: hanya bagian baca yang dibungkus, sehingga error pengiriman Telegram
    // tetap sampai ke bot.catch (yang menyunting token).
    async function load(ctx, loader) {
        const userId = ctx.state?.userId;

        if (userId === undefined || userId === null) {
            return null; // fail-closed: tanpa identitas internal tidak ada yang dibaca
        }

        try {
            return await loader(userId);
        } catch (error) {
            const code = safeCode(error);
            logger.error(`Gagal membaca data keuangan${code ? ` [${code}]` : ""}`);
            return { text: READ_TEXTS.error };
        }
    }

    async function answerQuietly(ctx) {
        try {
            await ctx.answerCbQuery();
        } catch {
            // abaikan
        }
    }

    const send = (ctx, view) => ctx.reply(view.text, view.keyboard);

    async function edit(ctx, view) {
        try {
            await ctx.editMessageText(view.text, view.keyboard);
        } catch (error) {
            if (/not modified/i.test(String(error?.description ?? error?.message ?? ""))) {
                return;
            }

            await send(ctx, view);
        }
    }

    // Perintah dan tombol menu
    const handlers = {
        saldo: (ctx) => load(ctx, loadBalances),
        pend: (ctx) => load(ctx, (userId) => loadTransactions(userId, "pend", 1)),
        hist: (ctx) => load(ctx, (userId) => loadTransactions(userId, "hist", 1)),
    };

    const commands = { saldo: "saldo", transaksi: "pend", riwayat: "hist" };
    const menuActions = { saldo: "saldo", pending: "pend", riwayat: "hist" };

    for (const [command, key] of Object.entries(commands)) {
        bot.command(command, async (ctx) => {
            const view = await handlers[key](ctx);

            if (view) {
                await send(ctx, view);
            }
        });
    }

    bot.action(/^menu:(saldo|pending|riwayat)$/, async (ctx) => {
        await answerQuietly(ctx);
        const view = await handlers[menuActions[ctx.match[1]]](ctx);

        if (view) {
            await send(ctx, view);
        }
    });

    // Pagination: callback data hanya "pend:<halaman>" atau "hist:<halaman>".
    bot.action(PAGE_CALLBACK, async (ctx) => {
        await answerQuietly(ctx);
        const [, kind, page] = ctx.match;
        const view = await load(ctx, (userId) => loadTransactions(userId, kind, Number(page)));

        if (view) {
            await edit(ctx, view);
        }
    });
}
