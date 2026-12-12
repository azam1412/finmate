// Stage 3A: konfigurasi bot. Fungsi murni, tanpa jaringan dan tanpa database.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
    BotConfigError,
    MAX_ALLOWED_USERS,
    findUnsafeDebugSetting,
    parseAllowedUserIds,
    parseBotToken,
    parseTimeZone,
    resolveBotConfig,
} from "../src/config/bot.js";

const TOKEN = "123456789:" + "A".repeat(35);

function messageOf(fn) {
    try {
        fn();
    } catch (error) {
        assert.ok(error instanceof BotConfigError, `harus BotConfigError, dapat: ${error}`);
        return error.message;
    }

    assert.fail("seharusnya melempar BotConfigError");
}

describe("parseBotToken", () => {
    test("token berbentuk benar diterima (spasi di tepi dibuang)", () => {
        assert.equal(parseBotToken(TOKEN), TOKEN);
        assert.equal(parseBotToken(`  ${TOKEN}\n`), TOKEN);
    });

    test("kosong, tidak ada, atau bukan string ditolak", () => {
        for (const value of [undefined, null, "", "   ", 123, {}]) {
            assert.match(messageOf(() => parseBotToken(value)), /belum diisi/);
        }
    });

    test("format salah ditolak dan nilainya TIDAK muncul di pesan", () => {
        for (const bad of ["abc", "12345:short", "123456789:" + "A".repeat(10), "abc:" + "A".repeat(35), `${TOKEN} extra`, "123456789:" + "A".repeat(35) + "!"]) {
            const message = messageOf(() => parseBotToken(bad));
            assert.match(message, /tidak valid/);
            assert.ok(!message.includes(bad), "pesan tidak boleh memuat nilai");
        }
    });
});

describe("parseAllowedUserIds (fail-closed)", () => {
    test("satu atau beberapa ID valid diterima sebagai Set<string>", () => {
        assert.deepEqual([...parseAllowedUserIds("123456789")], ["123456789"]);
        assert.deepEqual([...parseAllowedUserIds(" 1 , 22 ,333 ")], ["1", "22", "333"]);
    });

    test("ID 15 digit, 16 digit yang masih aman, dan batas maksimum diterima sebagai string", () => {
        const fifteen = "123456789012345";
        const sixteenSafe = "1234567890123456";
        const max = String(Number.MAX_SAFE_INTEGER); // 9007199254740991

        assert.equal(max, "9007199254740991");
        assert.deepEqual([...parseAllowedUserIds(fifteen)], [fifteen]);
        assert.deepEqual([...parseAllowedUserIds(sixteenSafe)], [sixteenSafe]);
        assert.deepEqual([...parseAllowedUserIds(max)], [max]);
        assert.deepEqual([...parseAllowedUserIds(`1,${max}, ${sixteenSafe}`)], ["1", max, sixteenSafe]);
    });

    test("batas maksimum tepat: MAX_SAFE_INTEGER diterima, MAX_SAFE_INTEGER + 1 dan di atasnya ditolak", () => {
        // Di atas 2^53 beberapa bilangan bulat tidak lagi bisa dibedakan sebagai Number (…992 dan …993 sama).
        // Keduanya tetap ditolak karena di atas batas.
        assert.equal(Number("9007199254740993"), Number("9007199254740992"));

        assert.equal(parseAllowedUserIds("9007199254740991").size, 1);
        for (const over of ["9007199254740992", "9007199254740993", "9007199254740999"]) {
            assert.match(messageOf(() => parseAllowedUserIds(over)), /item ke-1/, over);
        }
    });

    test("ID yang diterima dikembalikan apa adanya (string) dan cocok dengan String(ctx.from.id)", () => {
        for (const id of ["1", "123456789012345", "1234567890123456", String(Number.MAX_SAFE_INTEGER)]) {
            const [value] = [...parseAllowedUserIds(id)];
            assert.equal(typeof value, "string");
            assert.equal(value, id);
            assert.equal(value, String(Number(id)), "tanpa notasi eksponen atau pembulatan");
        }
    });

    test("duplikat digabung", () => {
        assert.deepEqual([...parseAllowedUserIds("5,5,6")], ["5", "6"]);
    });

    test("kosong, tidak ada, atau hanya spasi DITOLAK (tidak berarti 'semua orang')", () => {
        for (const value of [undefined, null, "", "   "]) {
            assert.match(messageOf(() => parseAllowedUserIds(value)), /belum diisi/);
        }
    });

    test("satu item tidak valid menolak SELURUH daftar, pesan hanya menyebut posisi, bukan isi", () => {
        const cases = {
            "123,abc": 2,
            "0": 1,
            "-100123": 1,
            "12.5": 1,
            "1e3": 1,
            "123,,456": 2,
            "123,": 2,
            ",123": 1,
            "12 34": 1,
            "0123": 1,
            "9007199254740992": 1, // MAX_SAFE_INTEGER + 1
            "9999999999999999": 1, // 16 digit, di atas batas
            "10000000000000000": 1, // 17 digit
            "123456789012345678901234567890": 1,
            "+123": 1,
            "1_000": 1,
            "0x1F": 1,
            "١٢٣": 1, // angka non-ASCII
            "@pemilik": 1,
        };

        for (const [raw, position] of Object.entries(cases)) {
            const message = messageOf(() => parseAllowedUserIds(raw));
            assert.match(message, new RegExp(`item ke-${position}\\b`), raw);

            for (const piece of raw.split(",").map((part) => part.trim()).filter(Boolean)) {
                if (!/^[1-9]\d{0,15}$/.test(piece) || BigInt(piece.replace(/\D/g, "") || "0") > BigInt(Number.MAX_SAFE_INTEGER)) {
                    assert.ok(!message.includes(piece), `pesan tidak boleh memuat "${piece}"`);
                }
            }
        }
    });

    test("token yang salah ditempel ke daftar ID tidak ikut tercetak", () => {
        const message = messageOf(() => parseAllowedUserIds(TOKEN));
        assert.ok(!message.includes(TOKEN));
        assert.ok(!message.includes("AAAA"));
    });

    test("batas jumlah ID", () => {
        const many = Array.from({ length: MAX_ALLOWED_USERS + 1 }, (_, i) => String(i + 1)).join(",");
        assert.match(messageOf(() => parseAllowedUserIds(many)), /lebih dari/);
        const ok = Array.from({ length: MAX_ALLOWED_USERS }, (_, i) => String(i + 1)).join(",");
        assert.equal(parseAllowedUserIds(ok).size, MAX_ALLOWED_USERS);
    });
});

describe("resolveBotConfig", () => {
    test("token dan daftar valid -> konfigurasi", () => {
        const config = resolveBotConfig({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_ALLOWED_USER_IDS: "42" });
        assert.equal(config.token, TOKEN);
        assert.deepEqual([...config.allowedUserIds], ["42"]);
    });

    test("allowlist kosong/rusak ditolak walau token benar; token kosong ditolak walau allowlist benar", () => {
        assert.throws(() => resolveBotConfig({ TELEGRAM_BOT_TOKEN: TOKEN }), BotConfigError);
        assert.throws(() => resolveBotConfig({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_ALLOWED_USER_IDS: "x" }), BotConfigError);
        assert.throws(() => resolveBotConfig({ TELEGRAM_ALLOWED_USER_IDS: "42" }), BotConfigError);
        assert.throws(() => resolveBotConfig({}), BotConfigError);
    });

    test("tidak ada pesan error yang memuat token", () => {
        for (const env of [
            { TELEGRAM_BOT_TOKEN: TOKEN },
            { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_ALLOWED_USER_IDS: "abc" },
            { TELEGRAM_BOT_TOKEN: "bad", TELEGRAM_ALLOWED_USER_IDS: "1" },
        ]) {
            try {
                resolveBotConfig(env);
            } catch (error) {
                assert.ok(!error.message.includes(TOKEN));
            }
        }
    });
});

describe("findUnsafeDebugSetting", () => {
    test("DEBUG yang mengaktifkan telegraf atau semuanya dianggap tidak aman", () => {
        for (const value of ["telegraf:*", "telegraf:client", "*", "express:*,telegraf:polling", "Telegraf:Client", "a telegraf:b"]) {
            assert.ok(findUnsafeDebugSetting({ DEBUG: value }), value);
        }
    });

    test("DEBUG kosong atau tidak terkait aman", () => {
        for (const value of [undefined, "", "express:*", "prisma:*", "-telegraf:*"]) {
            assert.equal(findUnsafeDebugSetting({ DEBUG: value }), null, String(value));
        }
    });
});

describe("zona waktu tampilan (Stage 3C)", () => {
    test("kosong atau tidak ada -> Asia/Jakarta; nilai valid dipakai", () => {
        assert.equal(parseTimeZone(undefined), "Asia/Jakarta");
        assert.equal(parseTimeZone("  "), "Asia/Jakarta");
        assert.equal(parseTimeZone("Asia/Makassar"), "Asia/Makassar");
        assert.equal(resolveBotConfig({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_ALLOWED_USER_IDS: "42" }).timeZone, "Asia/Jakarta");
    });

    test("nilai tidak valid ditolak tanpa menampilkan nilainya", () => {
        for (const value of ["Bukan/Zona", "WIB!!", "../etc"]) {
            const message = messageOf(() => parseTimeZone(value));
            assert.ok(message.includes("BOT_TIMEZONE"));
            assert.ok(!message.includes(value));
        }
    });
});
