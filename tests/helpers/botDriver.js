// Pengendali percakapan untuk tes bot Stage 3D: kirim teks/tekan tombol, lalu baca tampilan terakhir.

import assert from "node:assert/strict";
import { callbackUpdate, privateMessage } from "./fakeTelegram.js";

const VIEW_METHODS = new Set(["sendMessage", "editMessageText"]);

function buttonsOf(body) {
    const markup = typeof body.reply_markup === "string" ? JSON.parse(body.reply_markup) : body.reply_markup;
    return markup?.inline_keyboard?.flat() ?? [];
}

export function createDriver(getBot, getFake, id) {
    const views = () => getFake().calls.filter((c) => VIEW_METHODS.has(c.method)).map((c) => c.body);
    const view = () => views().at(-1);

    const driver = {
        view,
        text: () => view()?.text ?? "",
        data: () => (view() ? buttonsOf(view()).map((b) => b.callback_data) : []),
        labels: () => (view() ? buttonsOf(view()).map((b) => b.text) : []),
        toast: () => getFake().answered().at(-1)?.body.text,
        say: (text) => getBot().handleUpdate(privateMessage({ id, text })),
        tap: (data) => getBot().handleUpdate(callbackUpdate({ id, data })),
        // Menekan tombol berlabel `label` pada tampilan terakhir; mengembalikan callback data-nya.
        async press(label) {
            const found = buttonsOf(view() ?? {}).find((b) => b.text === label);
            assert.ok(found, `tombol "${label}" tidak ada; tampilan: ${view()?.text} [${driver.labels().join(", ")}]`);
            await driver.tap(found.callback_data);
            return found.callback_data;
        },
        // Menjalankan alur sampai ringkasan. kind: "Pemasukan" | "Pengeluaran" | "Transfer".
        async fill(kind, { amount, wallet, destination, category, description }) {
            await driver.say("/catat");
            await driver.press(kind);
            await driver.say(amount);
            await driver.press(wallet);
            await driver.press(kind === "Transfer" ? destination : category);
            if (description) {
                await driver.say(description);
            } else {
                await driver.press("Lewati");
            }
        },
    };

    return driver;
}
