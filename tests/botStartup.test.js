// Stage 3A: startup bot sebagai proses nyata (tanpa jaringan) dan pemeriksaan statis batas Stage 3A.
//
// Semua proses anak dijalankan dengan cwd = folder sementara KOSONG dan variabel TELEGRAM_*/DEBUG diisi
// eksplisit, sehingga .env asli (yang mungkin berisi token sungguhan) tidak terbaca dan tidak ada
// koneksi ke Telegram yang dibuat: setiap kasus berhenti SEBELUM launch().

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FAKE_TOKEN } from "./helpers/fakeTelegram.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const BOT_FILE = path.join(ROOT, "src", "bot.js");

function runNode(args, env, timeoutMs = 20000) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "finmate-bot-"));

    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, args, {
            cwd,
            env: { PATH: process.env.PATH, ...env },
            stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error(`proses tidak berhenti dalam ${timeoutMs} ms: ${output}`));
        }, timeoutMs);

        child.stdout.on("data", (c) => (output += String(c)));
        child.stderr.on("data", (c) => (output += String(c)));
        child.on("error", reject);
        child.on("exit", (code) => {
            clearTimeout(timer);
            fs.rmSync(cwd, { recursive: true, force: true });
            resolve({ code, output });
        });
    });
}

const botEnv = (extra) => ({ TELEGRAM_BOT_TOKEN: FAKE_TOKEN, TELEGRAM_ALLOWED_USER_IDS: "111", DEBUG: "", ...extra });

describe("node src/bot.js menolak konfigurasi tidak aman (exit 1, tanpa koneksi, tanpa token di keluaran)", () => {
    const cases = {
        "TELEGRAM_ALLOWED_USER_IDS kosong": [{ TELEGRAM_ALLOWED_USER_IDS: "" }, /TELEGRAM_ALLOWED_USER_IDS belum diisi/],
        "TELEGRAM_ALLOWED_USER_IDS tidak ada": [{ TELEGRAM_ALLOWED_USER_IDS: undefined }, /TELEGRAM_ALLOWED_USER_IDS belum diisi/],
        "TELEGRAM_ALLOWED_USER_IDS rusak": [{ TELEGRAM_ALLOWED_USER_IDS: "111,abc" }, /item ke-2/],
        "TELEGRAM_ALLOWED_USER_IDS berisi token salah tempel": [{ TELEGRAM_ALLOWED_USER_IDS: FAKE_TOKEN }, /item ke-1/],
        "TELEGRAM_BOT_TOKEN kosong": [{ TELEGRAM_BOT_TOKEN: "" }, /TELEGRAM_BOT_TOKEN belum diisi/],
        "TELEGRAM_BOT_TOKEN rusak": [{ TELEGRAM_BOT_TOKEN: "bukan-token" }, /TELEGRAM_BOT_TOKEN formatnya tidak valid/],
        "DEBUG mengaktifkan log telegraf": [{ DEBUG: "telegraf:*" }, /DEBUG/],
        "DEBUG=*": [{ DEBUG: "*" }, /DEBUG/],
    };

    for (const [name, [extra, pattern]] of Object.entries(cases)) {
        test(name, async () => {
            const env = botEnv(extra);

            for (const key of Object.keys(env)) {
                if (env[key] === undefined) {
                    delete env[key];
                }
            }

            const { code, output } = await runNode([BOT_FILE], env);

            assert.equal(code, 1, output);
            assert.match(output, pattern);
            assert.match(output, /Bot tidak dijalankan/);
            assert.ok(!output.includes(FAKE_TOKEN), "token tidak boleh muncul di keluaran");
            assert.ok(!output.includes("bukan-token"), "nilai salah tidak boleh muncul di keluaran");
            assert.ok(!/Menghubungkan bot/.test(output), "tidak boleh sampai tahap koneksi");
        });
    }
});

describe("mengimpor dan membangun bot tidak menjalankan apa pun", () => {
    test("buildBot() selesai, proses berhenti sendiri (tidak ada polling/server/koneksi yang menahan)", async () => {
        const code = `
            const m = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, "src/bot/createBot.js")).href)});
            const l = await import(${JSON.stringify(pathToFileURL(path.join(ROOT, "src/bot/safeLog.js")).href)});
            const bot = m.buildBot({ token: ${JSON.stringify(FAKE_TOKEN)}, allowedUserIds: new Set(["1"]), resolveUserId: async () => null, logger: l.createLogger() });
            console.log("BUILT", typeof bot.handleUpdate, typeof bot.launch, bot.polling === undefined);
        `;
        const { code: exitCode, output } = await runNode(["--input-type=module", "-e", code], {});

        assert.equal(exitCode, 0, output);
        assert.match(output, /BUILT function function true/);
    });
});

function listJs(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        return entry.isDirectory() ? listJs(full) : entry.name.endsWith(".js") ? [full] : [];
    });
}

const codeOf = (file) =>
    fs
        .readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => !line.trim().startsWith("//"))
        .join("\n");
const rel = (file) => path.relative(ROOT, file).replaceAll("\\", "/");

const BOT_FILES = [BOT_FILE, path.join(ROOT, "src/config/bot.js"), ...listJs(path.join(ROOT, "src/bot"))];

describe("batas Stage 3A (pemeriksaan statis)", () => {
    test("kode bot tidak mengimpor service; database dan service hanya dirangkai di src/bot.js", () => {
        for (const file of BOT_FILES) {
            const code = codeOf(file);
            // Stage 3D: hanya titik masuk src/bot.js yang merangkai database dan service (daftar persis: baca + lifecycle transaksi).
            if (file !== BOT_FILE) {
                assert.ok(!/prisma/i.test(code), `${rel(file)} tidak boleh menyebut prisma`);
                assert.ok(!/config\/database/.test(code), rel(file));
                assert.ok(!/\/services\//.test(code), `${rel(file)} tidak boleh mengimpor service`);
            } else {
                const services = [...code.matchAll(/services\/(\w+)\.js/g)].map((m) => m[1]);
                assert.deepEqual(services.sort(), [
                    "balanceService",
                    "cancellationService",
                    "confirmationService",
                    "displayLookupService",
                    "identityService",
                    "selectionService",
                    "transactionQueryService",
                    "transactionService",
                ]);
            }
            assert.ok(!/\/controllers\//.test(code), rel(file));
        }
    });

    test("hanya src/bot/runBot.js yang memanggil .launch(), dan hanya src/bot.js yang memanggil runBot", () => {
        const srcFiles = listJs(path.join(ROOT, "src"));
        const launchers = srcFiles.filter((f) => /\.launch\s*\(/.test(codeOf(f))).map(rel);
        assert.deepEqual(launchers, ["src/bot/runBot.js"]);

        const runners = srcFiles.filter((f) => /\brunBot\s*\(/.test(codeOf(f)) && !f.endsWith("runBot.js")).map(rel);
        assert.deepEqual(runners, ["src/bot.js"]);
    });

    test("Express dan lapisan transaksi tidak mengimpor bot atau telegraf (pemisahan proses)", () => {
        const others = listJs(path.join(ROOT, "src")).filter((f) => !BOT_FILES.includes(f));

        for (const file of others) {
            assert.ok(!/telegraf|\/bot\//i.test(codeOf(file).replace(/Telegram/g, "")), `${rel(file)} tidak boleh menyentuh bot`);
        }
    });

    test("tidak ada token yang tertulis di kode (hanya dari lingkungan)", () => {
        for (const file of BOT_FILES) {
            assert.ok(!/\d{6,12}:[A-Za-z0-9_-]{30,}/.test(fs.readFileSync(file, "utf8")), rel(file));
        }
    });

    test(".env.example: token dikosongkan dan allowlist wajib dijelaskan", () => {
        const example = fs.readFileSync(path.join(ROOT, ".env.example"), "utf8");
        assert.match(example, /^TELEGRAM_BOT_TOKEN=$/m);
        assert.match(example, /^TELEGRAM_ALLOWED_USER_IDS=$/m);
    });

    test("package.json: script bot ada, script lama tidak berubah, dependency tidak bertambah", () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

        assert.equal(pkg.scripts.bot, "node src/bot.js");
        assert.equal(pkg.scripts.start, "node src/server.js");
        assert.equal(pkg.scripts.dev, "nodemon src/server.js");
        assert.equal(pkg.scripts.test, "node --test");
        assert.deepEqual(Object.keys(pkg.dependencies).sort(), ["@prisma/client", "cors", "dotenv", "express", "helmet", "telegraf"]);
        assert.deepEqual(Object.keys(pkg.devDependencies).sort(), ["nodemon", "prisma"]);
    });
});
