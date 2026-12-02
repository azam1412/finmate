// Stage 3A: token tidak boleh bocor melalui jalur logging mana pun, termasuk error Telegraf asli.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { Telegraf } from "telegraf";
import { createLogger, redactSecrets, summarizeError } from "../src/bot/safeLog.js";
import { FAKE_TOKEN, captureOut } from "./helpers/fakeTelegram.js";

describe("redactSecrets", () => {
    test("token literal, URL API, dan teks mirip token disunting", () => {
        const text = `a ${FAKE_TOKEN} b https://api.telegram.org/bot${FAKE_TOKEN}/getMe c 987654321:${"Z".repeat(35)}`;
        const result = redactSecrets(text, [FAKE_TOKEN]);

        assert.ok(!result.includes(FAKE_TOKEN));
        assert.ok(!result.includes("AAAAAAAAAA"));
        assert.ok(!result.includes("ZZZZZZZZZZ"));
        assert.ok(result.includes("/bot[REDACTED]"));
    });

    test("teks biasa tidak berubah", () => {
        assert.equal(redactSecrets("Server is running on 12:34:56"), "Server is running on 12:34:56");
    });

    test("secret yang terlalu pendek diabaikan (tidak merusak teks)", () => {
        assert.equal(redactSecrets("abc abc", ["abc"]), "abc abc");
    });
});

describe("summarizeError", () => {
    test("satu baris tanpa stack; token pada pesan disunting", () => {
        const error = new Error(`gagal https://api.telegram.org/bot${FAKE_TOKEN}/getMe`);
        const summary = summarizeError(error, [FAKE_TOKEN]);

        assert.ok(!summary.includes(FAKE_TOKEN));
        assert.ok(!summary.includes("\n"));
        assert.ok(!summary.includes(" at "), "tanpa stack trace");
    });

    test("bukan Error, dan dipotong bila terlalu panjang", () => {
        assert.match(summarizeError("teks"), /Non-Error: teks/);
        assert.ok(summarizeError(new Error("x".repeat(5000))).length <= 300);
    });

    test("kode error disertakan", () => {
        const error = Object.assign(new Error("ditolak"), { code: 401 });
        assert.match(summarizeError(error), /\[401\]/);
    });
});

describe("createLogger", () => {
    test("semua level menyunting token, termasuk pesan biasa", () => {
        const sink = captureOut();
        const logger = createLogger({ secrets: [FAKE_TOKEN], out: sink.out });

        logger.info(`info ${FAKE_TOKEN}`);
        logger.warn(`warn ${FAKE_TOKEN}`);
        logger.error(`error ${FAKE_TOKEN}`, new Error(`detail ${FAKE_TOKEN}`));

        assert.equal(sink.lines.length, 3);
        assert.ok(!sink.text().includes(FAKE_TOKEN));
    });

    test("error dicatat sebagai ringkasan, bukan objek (tanpa stack)", () => {
        const sink = captureOut();
        createLogger({ secrets: [FAKE_TOKEN], out: sink.out }).error("gagal", new Error("boom"));

        assert.match(sink.text(), /gagal -> Error: boom/);
        assert.ok(!/\n\s+at /.test(sink.text()));
    });
});

describe("error jaringan Telegraf ASLI (bukan tiruan)", () => {
    test("stack mentah dapat memuat token, tetapi keluaran logger tidak", async (t) => {
        // Port tertutup di loopback: Telegraf membuat FetchError yang URL-nya memuat token.
        const net = await import("node:net");
        const port = await new Promise((resolve) => {
            const s = net.createServer();
            s.listen(0, "127.0.0.1", () => {
                const { port } = s.address();
                s.close(() => resolve(port));
            });
        });

        const bot = new Telegraf(FAKE_TOKEN, { telegram: { apiRoot: `http://127.0.0.1:${port}` } });
        let caught;

        try {
            await bot.telegram.getMe();
        } catch (error) {
            caught = error;
        }

        assert.ok(caught, "seharusnya gagal terhubung");

        // Informasi, bukan syarat: pada Telegraf ini stack asli membawa token meski message sudah disunting.
        t.diagnostic(`message mengandung token: ${caught.message.includes(FAKE_TOKEN)}; stack mengandung token: ${String(caught.stack).includes(FAKE_TOKEN)}`);

        const sink = captureOut();
        createLogger({ secrets: [FAKE_TOKEN], out: sink.out }).error("Bot gagal dijalankan", caught);

        assert.ok(sink.text().includes("Bot gagal dijalankan"));
        assert.ok(!sink.text().includes(FAKE_TOKEN), sink.text());
        assert.ok(!sink.text().includes("AAAAAAAAAAAAAAAA"), sink.text());
    });
});
