// Stage 3B: middleware identitas. Tanpa database; jaringan hanya ke server Telegram palsu di 127.0.0.1.

import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { buildBot, GENERIC_ERROR_REPLY } from "../src/bot/createBot.js";
import { createIdentity, NOT_LINKED_REPLY } from "../src/bot/middleware/identity.js";
import { createLogger } from "../src/bot/safeLog.js";
import { TEXTS } from "../src/bot/handlers/staticHandlers.js";
import { FAKE_TOKEN, callbackUpdate, captureOut, privateMessage, startFakeTelegram } from "./helpers/fakeTelegram.js";

describe("identitas pada bot lengkap", () => {
    let fake;
    let bot;
    let log;
    let lookups;
    let resolver;

    before(async () => {
        fake = await startFakeTelegram();
        log = captureOut();
        bot = buildBot({
            token: FAKE_TOKEN,
            allowedUserIds: new Set(["111"]),
            resolveUserId: async (id) => (lookups.push(id), resolver(id)),
            logger: createLogger({ secrets: [FAKE_TOKEN], out: log.out }),
            telegramOptions: { apiRoot: fake.apiRoot },
        });
    });

    after(() => fake.close());

    beforeEach(() => {
        fake.calls.length = 0;
        log.lines.length = 0;
        lookups = [];
        resolver = () => 7n;
    });

    const texts = () => fake.sent().map((c) => c.body.text);

    test("tertaut: handler berjalan, lookup memakai ctx.from.id", async () => {
        await bot.handleUpdate(privateMessage({ id: 111, text: "/start" }));
        assert.deepEqual(lookups, ["111"]);
        assert.deepEqual(texts(), [TEXTS.start]);
    });

    test("belum tertaut: balasan generik saja, untuk pesan dan tombol", async () => {
        resolver = () => null;
        await bot.handleUpdate(privateMessage({ id: 111, text: "/menu" }));
        await bot.handleUpdate(callbackUpdate({ id: 111 }));
        assert.deepEqual(texts(), [NOT_LINKED_REPLY]);
        assert.deepEqual(fake.answered().map((c) => c.body.text), [NOT_LINKED_REPLY]);
        assert.ok(!log.text().includes("111"));
    });

    test("orang asing tidak memicu pembacaan database", async () => {
        await bot.handleUpdate(privateMessage({ id: 222, text: "/start" }));
        assert.deepEqual(lookups, []);
    });

    test("database gagal: handler tidak berjalan dan detail error tidak masuk log", async () => {
        resolver = () => {
            throw Object.assign(new Error("Can't reach database server at rahasia:3306"), { code: "P1001" });
        };
        await bot.handleUpdate(privateMessage({ id: 111, text: "/start" }));
        assert.deepEqual(texts(), [GENERIC_ERROR_REPLY]);
        assert.match(log.text(), /P1001/);
        assert.ok(!log.text().includes("rahasia"));
    });
});

test("tanpa resolveUserId, identitas tidak dapat dibuat (fail-closed)", () => {
    assert.throws(() => createIdentity({ logger: createLogger() }), TypeError);
});
