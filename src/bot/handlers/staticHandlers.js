// Handler statis (Stage 3A): tidak mengakses database, tidak memanggil service transaksi, dan tidak
// menyimpan apa pun. (Stage 3C: saldo/transaksi/riwayat ditangani readHandlers.js bila `reads` diberikan;
// tanpa itu tombolnya tetap "Segera hadir".) Semua balasan berupa teks biasa (tanpa parse_mode) dan TIDAK memantulkan teks pengguna.

import { Markup } from "telegraf";

export const MENU_ACTIONS = Object.freeze({
    saldo: "menu:saldo",
    pending: "menu:pending",
    catat: "menu:catat",
    riwayat: "menu:riwayat",
});

export const TEXTS = Object.freeze({
    start:
        "Halo! Ini Finmate, asisten pencatat keuangan pribadi.\n" +
        "Bot ini masih dalam tahap pembangunan fondasi. Fitur pencatatan akan menyusul.\n" +
        "Ketik /menu untuk melihat menu atau /bantuan untuk bantuan.",
    menu: "Menu utama Finmate:",
    help:
        "Bantuan Finmate\n" +
        "/start - memulai\n" +
        "/menu - menampilkan menu\n" +
        "/bantuan - menampilkan bantuan ini\n" +
        "/saldo - saldo dompet\n" +
        "/transaksi - transaksi menunggu konfirmasi\n" +
        "/riwayat - riwayat transaksi\n" +
        "Pencatatan, konfirmasi, dan pembatalan transaksi belum aktif.",
    freeText: "Fitur chat bebas belum tersedia. Ketik /menu atau /bantuan.",
    comingSoon: "Segera hadir",
});

function menuKeyboard() {
    return Markup.inlineKeyboard([
        [Markup.button.callback("Cek Saldo", MENU_ACTIONS.saldo)],
        [Markup.button.callback("Cek Transaksi", MENU_ACTIONS.pending)],
        [Markup.button.callback("Riwayat", MENU_ACTIONS.riwayat)],
        [Markup.button.callback("Catat Transaksi", MENU_ACTIONS.catat)],
    ]);
}

export function registerStaticHandlers(bot) {
    bot.start((ctx) => ctx.reply(TEXTS.start));
    bot.command("menu", (ctx) => ctx.reply(TEXTS.menu, menuKeyboard()));
    bot.command("bantuan", (ctx) => ctx.reply(TEXTS.help));

    // Tombol menu belum aktif. Callback data tetap hanya berupa konstanta di atas.
    bot.action(/^menu:(saldo|pending|catat|riwayat)$/, (ctx) => ctx.answerCbQuery(TEXTS.comingSoon));

    // Callback data lain (tidak dikenal atau dimanipulasi): jawab netral, tanpa memantulkan isinya.
    bot.on("callback_query", (ctx) => ctx.answerCbQuery());

    // Teks bebas: tidak diproses sama sekali pada 3A.
    bot.on("text", (ctx) => ctx.reply(TEXTS.freeText));
}
