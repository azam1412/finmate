// Handler statis (Stage 3A): tidak mengakses database, tidak memanggil service transaksi, dan tidak
// menyimpan apa pun. Semua balasan berupa teks biasa (tanpa parse_mode) dan TIDAK memantulkan teks pengguna.

import { Markup } from "telegraf";

export const MENU_ACTIONS = Object.freeze({
    saldo: "menu:saldo",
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
        "Fitur saldo, pencatatan transaksi, dan riwayat belum aktif.",
    freeText: "Fitur chat bebas belum tersedia. Ketik /menu atau /bantuan.",
    comingSoon: "Segera hadir",
});

function menuKeyboard() {
    return Markup.inlineKeyboard([
        [Markup.button.callback("Cek Saldo", MENU_ACTIONS.saldo)],
        [Markup.button.callback("Catat Transaksi", MENU_ACTIONS.catat)],
        [Markup.button.callback("Riwayat", MENU_ACTIONS.riwayat)],
    ]);
}

export function registerStaticHandlers(bot) {
    bot.start((ctx) => ctx.reply(TEXTS.start));
    bot.command("menu", (ctx) => ctx.reply(TEXTS.menu, menuKeyboard()));
    bot.command("bantuan", (ctx) => ctx.reply(TEXTS.help));

    // Tombol menu belum aktif. Callback data tetap hanya berupa konstanta di atas.
    bot.action(/^menu:(saldo|catat|riwayat)$/, (ctx) => ctx.answerCbQuery(TEXTS.comingSoon));

    // Callback data lain (tidak dikenal atau dimanipulasi): jawab netral, tanpa memantulkan isinya.
    bot.on("callback_query", (ctx) => ctx.answerCbQuery());

    // Teks bebas: tidak diproses sama sekali pada 3A.
    bot.on("text", (ctx) => ctx.reply(TEXTS.freeText));
}
