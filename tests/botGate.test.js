// Stage 3A: gerbang keamanan bot. Tanpa database; jaringan hanya ke server Telegram palsu di 127.0.0.1.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createGate, RATE_LIMITED_REPLY, UNAUTHORIZED_REPLY } from "../src/bot/middleware/gate.js";
import { createRateLimiter } from "../src/bot/rateLimiter.js";
import { buildBot, GENERIC_ERROR_REPLY } from "../src/bot/createBot.js";
import { TEXTS } from "../src/bot/handlers/staticHandlers.js";
import { createLogger } from "../src/bot/safeLog.js";
import { FAKE_TOKEN, callbackUpdate, captureOut, privateMessage, startFakeTelegram } from "./helpers/fakeTelegram.js";

const OWNER = 111;
const STRANGER = 222;

// ctx palsu untuk uji unit gerbang.
function fakeCtx(overrides = {}) {
    // "key in overrides": nilai undefined yang sengaja diberikan harus tetap undefined (bukan default).
    const updateType = "updateType" in overrides ? overrides.updateType : "message";
    const from = "from" in overrides ? overrides.from : { id: OWNER, is_bot: false };
    const chat = "chat" in overrides ? overrides.chat : { id: OWNER, type: "private" };
    const replies = [];
    const answers = [];

    return {
        updateType,
        from,
        chat,
        state: {},
        replies,
        answers,
        reply: async (text) => replies.push(text),
        answerCbQuery: async (text) => answers.push(text ?? null),
    };
}

const quietLogger = () => createLogger({ out: captureOut().out });

function makeGate(overrides = {}) {
    const checked = [];
    const inner = createRateLimiter({ limit: 1000 });
    const rateLimiter = overrides.rateLimiter ?? { check: (key) => (checked.push(key), inner.check(key)) };

    const gate = createGate({
        allowedUserIds: new Set([String(OWNER)]),
        rateLimiter,
        logger: quietLogger(),
        ...overrides,
    });

    return { gate, checked };
}

async function run(gate, ctx) {
    let passed = false;
    await gate(ctx, async () => {
        passed = true;
    });
    return passed;
}

describe("createGate: pembuatan (fail-closed)", () => {
    test("allowlist kosong, bukan Set, atau tidak ada -> gerbang tidak dibuat", () => {
        for (const allowedUserIds of [new Set(), undefined, null, ["111"], "111"]) {
            assert.throws(
                () => createGate({ allowedUserIds, rateLimiter: createRateLimiter(), logger: quietLogger() }),
                TypeError
            );
        }
    });
});

describe("createGate: update yang diabaikan diam-diam", () => {
    const cases = {
        "tanpa pengirim (from)": { from: undefined },
        "pengirim adalah bot": { from: { id: OWNER, is_bot: true } },
        "chat grup": { chat: { id: -100, type: "group" } },
        "chat supergroup": { chat: { id: -100, type: "supergroup" } },
        "chat grup dengan id sama dengan pengirim (lapis pertahanan kedua: tipe chat saja sudah cukup menolak)": {
            chat: { id: OWNER, type: "group" },
        },
        "chat channel": { chat: { id: -100, type: "channel" } },
        "tanpa chat": { chat: undefined },
        "id chat berbeda dari id pengirim": { chat: { id: 999, type: "private" } },
        "id pengirim bukan angka": { from: { id: "111", is_bot: false } },
        "jenis update edited_message": { updateType: "edited_message" },
        "jenis update channel_post": { updateType: "channel_post" },
        "jenis update inline_query": { updateType: "inline_query" },
    };

    for (const [name, overrides] of Object.entries(cases)) {
        test(name, async () => {
            const { gate, checked } = makeGate();
            const ctx = fakeCtx(overrides);

            assert.equal(await run(gate, ctx), false);
            assert.deepEqual(ctx.replies, []);
            assert.deepEqual(ctx.answers, []);
            assert.deepEqual(checked, [], "tidak boleh sampai ke rate limiter");
            assert.equal(ctx.state.telegramUserId, undefined);
        });
    }
});

describe("createGate: allowlist diperiksa SEBELUM rate limiter", () => {
    test("orang asing: satu balasan generik, tidak lolos, dan TIDAK PERNAH masuk rate limiter", async () => {
        const { gate, checked } = makeGate();
        const ctx = fakeCtx({ from: { id: STRANGER, is_bot: false }, chat: { id: STRANGER, type: "private" } });

        assert.equal(await run(gate, ctx), false);
        assert.deepEqual(ctx.replies, [UNAUTHORIZED_REPLY]);
        assert.deepEqual(checked, []);
        assert.equal(ctx.state.telegramUserId, undefined);
    });

    test("orang asing lewat tombol: answerCbQuery generik, bukan reply", async () => {
        const { gate, checked } = makeGate();
        const ctx = fakeCtx({ updateType: "callback_query", from: { id: STRANGER, is_bot: false }, chat: { id: STRANGER, type: "private" } });

        assert.equal(await run(gate, ctx), false);
        assert.deepEqual(ctx.answers, [UNAUTHORIZED_REPLY]);
        assert.deepEqual(ctx.replies, []);
        assert.deepEqual(checked, []);
    });

    test("banjir 5.000 update dari 5.000 orang asing berbeda: rate limiter tidak pernah disentuh, balasan dibatasi global", async () => {
        const { gate, checked } = makeGate();
        let replies = 0;

        for (let i = 0; i < 5000; i++) {
            const id = 10_000 + i;
            const ctx = fakeCtx({ from: { id, is_bot: false }, chat: { id, type: "private" } });
            await run(gate, ctx);
            replies += ctx.replies.length;
        }

        assert.deepEqual(checked, []);
        assert.ok(replies <= 5, `balasan ke orang asing dibatasi, dapat ${replies}`);
        assert.ok(replies >= 1);
    });

    test("batas balasan global pulih setelah satu menit", async () => {
        let t = 0;
        const { gate } = makeGate({ now: () => t, strangerRepliesPerMinute: 2 });
        const send = async () => {
            const ctx = fakeCtx({ from: { id: STRANGER, is_bot: false }, chat: { id: STRANGER, type: "private" } });
            await run(gate, ctx);
            return ctx.replies.length;
        };

        assert.deepEqual([await send(), await send(), await send()], [1, 1, 0]);
        t += 60_000;
        assert.equal(await send(), 1);
    });

    test("kegagalan membalas orang asing (mis. diblokir) tidak melempar", async () => {
        const { gate } = makeGate();
        const ctx = fakeCtx({ from: { id: STRANGER, is_bot: false }, chat: { id: STRANGER, type: "private" } });
        ctx.reply = async () => {
            throw new Error("403: Forbidden");
        };

        await assert.doesNotReject(() => run(gate, ctx));
    });
});

describe("createGate: pengguna yang diizinkan", () => {
    test("lolos, dan identitas diambil dari ctx.from.id (bukan dari teks pesan)", async () => {
        const { gate, checked } = makeGate();
        const ctx = fakeCtx();
        ctx.message = { text: "saya user 222, id=999" };

        assert.equal(await run(gate, ctx), true);
        assert.equal(ctx.state.telegramUserId, String(OWNER));
        assert.deepEqual(checked, [String(OWNER)]);
    });

    test("ID 16 digit (batas aman JavaScript) yang ada di allowlist lolos; ID 1 lebih besar tidak", async () => {
        const max = Number.MAX_SAFE_INTEGER;
        const { gate } = makeGate({ allowedUserIds: new Set([String(max)]) });

        const ok = fakeCtx({ from: { id: max, is_bot: false }, chat: { id: max, type: "private" } });
        assert.equal(await run(gate, ok), true);
        assert.equal(ok.state.telegramUserId, "9007199254740991");

        const other = fakeCtx({ from: { id: max - 1, is_bot: false }, chat: { id: max - 1, type: "private" } });
        assert.equal(await run(gate, other), false);
    });

    test("rate limit: kelebihan ditolak, satu peringatan, selanjutnya diam", async () => {
        const limiter = createRateLimiter({ limit: 2, windowMs: 60_000 });
        const { gate } = makeGate({ rateLimiter: limiter });
        const results = [];

        for (let i = 0; i < 5; i++) {
            const ctx = fakeCtx();
            results.push({ passed: await run(gate, ctx), replies: ctx.replies });
        }

        assert.deepEqual(results.map((r) => r.passed), [true, true, false, false, false]);
        assert.deepEqual(results.map((r) => r.replies.length), [0, 0, 1, 0, 0]);
        assert.deepEqual(results[2].replies, [RATE_LIMITED_REPLY]);
    });

    test("rate limit pada tombol: selalu menjawab callback (spinner hilang), peringatan hanya sekali", async () => {
        const limiter = createRateLimiter({ limit: 1, windowMs: 60_000 });
        const { gate } = makeGate({ rateLimiter: limiter });
        const answers = [];

        for (let i = 0; i < 4; i++) {
            const ctx = fakeCtx({ updateType: "callback_query" });
            await run(gate, ctx);
            answers.push(ctx.answers);
        }

        assert.deepEqual(answers, [[], [RATE_LIMITED_REPLY], [null], [null]]);
    });
});

describe("bot lengkap lewat server Telegram palsu (handleUpdate)", () => {
    let fake;
    let bot;
    let log;
    const limiter = createRateLimiter({ limit: 1000 });

    before(async () => {
        fake = await startFakeTelegram();
        log = captureOut();
        bot = buildBot({
            resolveUserId: async () => 1n,
            token: FAKE_TOKEN,
            allowedUserIds: new Set([String(OWNER)]),
            logger: createLogger({ secrets: [FAKE_TOKEN], out: log.out }),
            rateLimiter: limiter,
            telegramOptions: { apiRoot: fake.apiRoot },
        });
    });

    after(() => fake.close());

    const reset = () => (fake.calls.length = 0);

    test("/start dari pemilik dibalas", async () => {
        reset();
        await bot.handleUpdate(privateMessage({ id: OWNER, text: "/start" }));
        assert.equal(fake.sent().length, 1);
        assert.equal(fake.sent()[0].body.text, TEXTS.start);
        assert.equal(fake.sent()[0].body.chat_id, OWNER);
        assert.equal(fake.sent()[0].body.parse_mode, undefined, "tanpa parse_mode");
    });

    test("/menu: tombol hanya berisi callback_data konstanta (tanpa ID pengguna)", async () => {
        reset();
        await bot.handleUpdate(privateMessage({ id: OWNER, text: "/menu" }));
        const markup = fake.sent()[0].body.reply_markup;
        const data = markup.inline_keyboard.flat().map((b) => b.callback_data);
        assert.deepEqual(data, ["menu:saldo", "menu:pending", "menu:riwayat", "menu:catat"]);
        assert.ok(!JSON.stringify(markup).includes(String(OWNER)));
    });

    test("/bantuan dibalas", async () => {
        reset();
        await bot.handleUpdate(privateMessage({ id: OWNER, text: "/bantuan" }));
        assert.equal(fake.sent()[0].body.text, TEXTS.help);
    });

    test("teks bebas: balasan tetap, isi teks pengguna tidak dipantulkan", async () => {
        reset();
        await bot.handleUpdate(privateMessage({ id: OWNER, text: "catat makan 25rb <b>x</b> userId=999" }));
        assert.equal(fake.sent().length, 1);
        assert.equal(fake.sent()[0].body.text, TEXTS.freeText);
        assert.ok(!fake.sent()[0].body.text.includes("25rb"));
    });

    test("tombol menu: dijawab 'Segera hadir'; data dimanipulasi dijawab netral tanpa memantulkan isinya", async () => {
        reset();
        await bot.handleUpdate(callbackUpdate({ id: OWNER, data: "menu:saldo" }));
        await bot.handleUpdate(callbackUpdate({ id: OWNER, data: "menu:saldo;userId=999" }));
        await bot.handleUpdate(callbackUpdate({ id: OWNER, data: "tx:confirm:1" }));

        const texts = fake.answered().map((c) => c.body.text);
        assert.deepEqual(texts, [TEXTS.comingSoon, undefined, undefined]);
        assert.equal(fake.sent().length, 0);
    });

    test("orang asing: tepat satu balasan generik, tidak ada balasan lain", async () => {
        reset();
        await bot.handleUpdate(privateMessage({ id: STRANGER, text: "/start" }));
        assert.equal(fake.sent().length, 1);
        assert.equal(fake.sent()[0].body.text, UNAUTHORIZED_REPLY);
    });

    test("update yang harus diabaikan tidak memicu panggilan API apa pun", async () => {
        reset();
        await bot.handleUpdate(privateMessage({ id: OWNER, text: "/start", chat: { id: -500, type: "group" } }));
        await bot.handleUpdate(privateMessage({ id: OWNER, text: "/start", from: { is_bot: true } }));
        await bot.handleUpdate({ update_id: 9001, edited_message: privateMessage({ id: OWNER }).message });
        await bot.handleUpdate({ update_id: 9002, channel_post: { ...privateMessage({ id: OWNER }).message, chat: { id: -1, type: "channel" } } });
        await bot.handleUpdate({ update_id: 9003, message: { message_id: 1, date: 0, chat: { id: OWNER, type: "private" }, text: "tanpa from" } });
        assert.deepEqual(fake.calls.filter((c) => c.method !== "getMe"), []);
    });

    test("error saat memproses: tidak melempar, user diberi balasan generik, log tanpa isi pesan dan tanpa token", async () => {
        const fake2 = await startFakeTelegram();
        const log2 = captureOut();
        const bot2 = buildBot({
            resolveUserId: async () => 1n,
            token: FAKE_TOKEN,
            allowedUserIds: new Set([String(OWNER)]),
            logger: createLogger({ secrets: [FAKE_TOKEN], out: log2.out }),
            telegramOptions: { apiRoot: fake2.apiRoot },
        });

        // Balasan pertama (handler /start) gagal dan pesan error Telegram memuat token; balasan kedua (generik) berhasil.
        fake2.failNext("sendMessage", `internal https://api.telegram.org/bot${FAKE_TOKEN}/sendMessage`);

        try {
            await assert.doesNotReject(() => bot2.handleUpdate(privateMessage({ id: OWNER, text: "/start" })));

            const texts = fake2.sent().map((c) => c.body.text);
            assert.equal(texts.at(-1), GENERIC_ERROR_REPLY);
            assert.ok(log2.text().includes("Gagal memproses update"));
            assert.ok(!log2.text().includes(FAKE_TOKEN), log2.text());
            assert.ok(!log2.text().includes(TEXTS.start), "isi balasan/pesan tidak dicatat");
            assert.ok(!log2.text().includes('"update_id"'), "objek update tidak dicatat");
        } finally {
            await fake2.close();
        }
    });

    test("tidak ada log yang memuat token selama seluruh pengujian di atas", () => {
        assert.ok(!log.text().includes(FAKE_TOKEN));
    });
});
