// Stage 3A: menjalankan dan menghentikan bot. Bot palsu untuk logika, dan server Telegram palsu lokal
// untuk satu uji polling nyata. Tanpa jaringan eksternal, tanpa database.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { runBot } from "../src/bot/runBot.js";
import { ALLOWED_UPDATES, buildBot } from "../src/bot/createBot.js";
import { createLogger } from "../src/bot/safeLog.js";
import { TEXTS } from "../src/bot/handlers/staticHandlers.js";
import { FAKE_TOKEN, captureOut, privateMessage, startFakeTelegram } from "./helpers/fakeTelegram.js";

function deferred() {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => ((resolve = res), (reject = rej)));
    return { promise, resolve, reject };
}

function harness(botOverrides = {}) {
    const sink = captureOut();
    const exits = [];
    const signals = new EventEmitter();
    const launched = deferred();
    const calls = { launch: [], stop: [] };

    const bot = {
        launch: (options) => (calls.launch.push(options), launched.promise),
        stop: (reason) => calls.stop.push(reason),
        ...botOverrides,
    };

    return {
        sink,
        exits,
        signals,
        launched,
        calls,
        bot,
        start: (extra = {}) =>
            runBot({
                bot,
                logger: createLogger({ secrets: [FAKE_TOKEN], out: sink.out }),
                signalSource: signals,
                exit: (code) => exits.push(code),
                forceExitMs: 5000,
                ...extra,
            }),
    };
}

describe("runBot (bot palsu)", () => {
    test("launch dipanggil sekali dengan allowedUpdates; selesai normal -> kode 0 dan listener sinyal dilepas", async () => {
        const h = harness();
        const running = h.start();

        assert.deepEqual(h.calls.launch, [{ allowedUpdates: [...ALLOWED_UPDATES] }]);
        assert.equal(h.signals.listenerCount("SIGINT"), 1);
        assert.equal(h.signals.listenerCount("SIGTERM"), 1);

        h.launched.resolve();
        assert.equal(await running, 0);
        assert.equal(h.signals.listenerCount("SIGINT"), 0);
        assert.equal(h.signals.listenerCount("SIGTERM"), 0);
    });

    test("SIGINT/SIGTERM memanggil stop() tepat sekali, walau sinyal datang dua kali; hasil 0", async () => {
        const h = harness();
        const running = h.start();

        h.signals.emit("SIGTERM");
        h.signals.emit("SIGINT");
        h.signals.emit("SIGTERM");

        assert.deepEqual(h.calls.stop, ["SIGTERM"]);

        h.launched.resolve();
        assert.equal(await running, 0);
        assert.deepEqual(h.exits, [], "tidak ada keluar paksa");
    });

    test("sinyal sebelum polling mulai (stop() melempar): keluar langsung dengan kode 0", async () => {
        const h = harness({
            stop: () => {
                throw new Error("Bot is not running!");
            },
        });
        const running = h.start();

        h.signals.emit("SIGINT");
        assert.deepEqual(h.exits, [0]);

        h.launched.resolve();
        await running;
    });

    test("launch gagal: kode 1 dan log tidak memuat token (error memuat URL berisi token)", async () => {
        const h = harness();
        const running = h.start();

        h.launched.reject(new Error(`request to https://api.telegram.org/bot${FAKE_TOKEN}/getMe failed`));

        assert.equal(await running, 1);
        assert.match(h.sink.text(), /Bot gagal dijalankan/);
        assert.ok(!h.sink.text().includes(FAKE_TOKEN), h.sink.text());
        assert.equal(h.signals.listenerCount("SIGINT"), 0);
    });

    test("launch gagal karena dihentikan oleh sinyal bukan dianggap kegagalan", async () => {
        const h = harness();
        const running = h.start();

        h.signals.emit("SIGTERM");
        h.launched.reject(new Error("AbortError"));
        assert.equal(await running, 0);
    });
});

describe("runBot dengan Telegraf asli dan server Telegram palsu (polling nyata)", () => {
    test("menerima update lewat getUpdates, membalas, lalu berhenti bersih saat SIGTERM", async () => {
        const fake = await startFakeTelegram();
        const sink = captureOut();
        const logger = createLogger({ secrets: [FAKE_TOKEN], out: sink.out });
        const bot = buildBot({
            resolveUserId: async () => 1n,
            token: FAKE_TOKEN,
            allowedUserIds: new Set(["111"]),
            logger,
            telegramOptions: { apiRoot: fake.apiRoot },
        });
        const signals = new EventEmitter();
        const exits = [];

        try {
            const running = runBot({ bot, logger, signalSource: signals, exit: (c) => exits.push(c), forceExitMs: 5000 });

            fake.enqueue(privateMessage({ id: 111, text: "/bantuan" }));

            for (let i = 0; i < 100 && fake.sent().length === 0; i++) {
                await new Promise((resolve) => setTimeout(resolve, 20));
            }

            assert.equal(fake.sent().length, 1);
            assert.equal(fake.sent()[0].body.text, TEXTS.help);

            // launch() meminta jenis update terbatas dan menghapus webhook lebih dulu.
            const methods = fake.calls.map((c) => c.method);
            assert.ok(methods.indexOf("getMe") < methods.indexOf("deleteWebhook"));

            signals.emit("SIGTERM");
            assert.equal(await running, 0);
            assert.deepEqual(exits, []);
            assert.ok(!sink.text().includes(FAKE_TOKEN));
        } finally {
            await fake.close();
        }
    });
});
