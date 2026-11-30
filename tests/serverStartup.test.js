// Pengujian Stage 2.3d Follow-up (L5): src/app.js hanya membangun aplikasi; src/server.js menjalankan server.
//
// TANPA database nyata: server anak diberi DATABASE_URL palsu bernama *_test yang menunjuk ke port tertutup
// (lolos aturan keselamatan; tidak pernah menyentuh database mana pun). Semua port dipilih otomatis:
// tes ini TIDAK PERNAH membuka port 3000 atau port tetap lain.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { DEFAULT_HOST, DEFAULT_PORT, nonLoopbackWarning, resolveServerConfig } from "../src/config/server.js";
import { assertSafeTestDatabaseUrl, deriveDevIdentity } from "./helpers/testDatabaseGuard.js";
import { call, findFreePort, startServer, startServerOnFreePort } from "./helpers/httpServer.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SRC_DIR = path.join(ROOT, "src");
const APP_FILE = path.join(SRC_DIR, "app.js");
const SERVER_FILE = path.join(SRC_DIR, "server.js");

const count = (text, needle) => text.split(needle).length - 1;

describe("resolveServerConfig dan nonLoopbackWarning (fungsi murni)", () => {
    test("default: PORT 3000 dan BIND_HOST 127.0.0.1 (loopback)", () => {
        assert.equal(DEFAULT_PORT, 3000);
        assert.equal(DEFAULT_HOST, "127.0.0.1");
        assert.deepEqual(resolveServerConfig({}), { port: 3000, host: "127.0.0.1", isLoopback: true });
    });

    test("nilai kosong diperlakukan sebagai tidak diisi (sama seperti perilaku sebelumnya)", () => {
        assert.deepEqual(resolveServerConfig({ PORT: "", BIND_HOST: "" }), { port: 3000, host: "127.0.0.1", isLoopback: true });
    });

    test("PORT dan BIND_HOST dari lingkungan dipakai apa adanya", () => {
        assert.deepEqual(resolveServerConfig({ PORT: "4567", BIND_HOST: "::1" }), { port: "4567", host: "::1", isLoopback: true });
    });

    test("loopback (127.0.0.1, localhost, ::1) tidak menghasilkan peringatan", () => {
        for (const host of ["127.0.0.1", "localhost", "::1"]) {
            assert.equal(nonLoopbackWarning(host), null, host);
            assert.equal(resolveServerConfig({ BIND_HOST: host }).isLoopback, true, host);
        }
    });

    test("selain loopback menghasilkan peringatan keamanan yang menyebut BIND_HOST", () => {
        for (const host of ["0.0.0.0", "::", "192.168.1.5", "example.com", "127.0.0.2"]) {
            const warning = nonLoopbackWarning(host);
            assert.match(warning, /PERINGATAN/, host);
            assert.ok(warning.includes(`BIND_HOST=${host}`), host);
            assert.match(warning, /autentikasi/, host);
            assert.equal(resolveServerConfig({ BIND_HOST: host }).isLoopback, false, host);
        }
    });
});

// Menjalankan node sebagai proses anak untuk skrip kecil; DATABASE_URL anak wajib lolos aturan database test.
function runNode(args, env, timeoutMs = 20000) {
    assertSafeTestDatabaseUrl(env.DATABASE_URL, deriveDevIdentity(process.env), "DATABASE_URL proses anak");

    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, args, {
            env: { ...process.env, ...env },
            stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        const timer = setTimeout(() => {
            child.kill();
            reject(new Error(`proses tidak berhenti sendiri dalam ${timeoutMs} ms (kemungkinan membuka port). stdout=${stdout}`));
        }, timeoutMs);

        child.stdout.on("data", (chunk) => (stdout += String(chunk)));
        child.stderr.on("data", (chunk) => (stderr += String(chunk)));
        child.on("error", reject);
        child.on("exit", (code) => {
            clearTimeout(timer);
            resolve({ code, stdout, stderr });
        });
    });
}

async function fakeDatabaseUrl() {
    const deadPort = await findFreePort(); // tidak ada yang mendengarkan
    return `mysql://unused:unused@127.0.0.1:${deadPort}/startup_test?connect_timeout=2`;
}

describe("mengimpor src/app.js TIDAK membuka port atau menjalankan server", () => {
    test("impor selesai, proses berhenti sendiri (tidak ada server yang menahan), dan port tetap tertutup", async () => {
        const port = await findFreePort();
        const code = `
            import net from "node:net";
            const m = await import(${JSON.stringify(pathToFileURL(APP_FILE).href)});
            console.log("IMPORTED", typeof m.default, typeof m.default.listen, typeof m.default.use);
            await new Promise((r) => setTimeout(r, 500));
            const open = await new Promise((resolve) => {
                const s = net.connect({ host: "127.0.0.1", port: ${port} });
                s.once("connect", () => { s.destroy(); resolve(true); });
                s.once("error", () => resolve(false));
            });
            console.log(open ? "PORT_OPEN" : "PORT_CLOSED");
        `;

        const result = await runNode(["--input-type=module", "-e", code], {
            PORT: String(port),
            BIND_HOST: "127.0.0.1",
            DATABASE_URL: await fakeDatabaseUrl(),
        });

        assert.equal(result.code, 0, `stderr: ${result.stderr}`);
        assert.match(result.stdout, /IMPORTED function function function/);
        assert.match(result.stdout, /PORT_CLOSED/);
        assert.ok(!result.stdout.includes("PORT_OPEN"));
        assert.ok(!result.stdout.includes("Server is running"), "app.js tidak boleh mencetak/menjalankan server");
    });
});

describe("src/server.js menjalankan server", () => {
    let server;
    let childEnv;

    before(async () => {
        childEnv = {
            DATABASE_URL: await fakeDatabaseUrl(),
            DEFAULT_USER_ID: "1",
            BIND_HOST: undefined, // hapus: default 127.0.0.1 harus berlaku
        };
        server = await startServerOnFreePort(childEnv);
    });

    after(() => server?.stop());

    test("server melayani permintaan (GET / -> 200)", async () => {
        const res = await call(server.base, "GET", "/");
        assert.equal(res.status, 200);
        assert.equal(res.json.success, true);
    });

    test("host default 127.0.0.1 dan port sesuai PORT; tanpa peringatan untuk loopback", () => {
        assert.ok(server.output.includes(`Server is running on http://127.0.0.1:${server.port}`), server.output);
        assert.ok(!server.output.includes("PERINGATAN"), server.output);
    });

    test("pesan startup hanya muncul SEKALI (server tidak dijalankan dua kali)", () => {
        assert.equal(count(server.output, "Server is running"), 1, server.output);
    });

    test("instance kedua di port yang sama GAGAL dengan jujur (EADDRINUSE), bukan mengaku berjalan", async () => {
        await assert.rejects(startServer(server.port, childEnv), (error) => {
            assert.match(error.message, /EADDRINUSE/);
            assert.ok(!error.message.includes("Server is running"), error.message);
            return true;
        });

        const res = await call(server.base, "GET", "/"); // instance pertama tetap sehat
        assert.equal(res.status, 200);
    });
});

describe("BIND_HOST bukan loopback -> peringatan keamanan tetap dicetak oleh server.js", () => {
    test("BIND_HOST=127.0.0.2 (tetap hanya loopback fisik, tetapi bukan 127.0.0.1/localhost/::1)", async (t) => {
        let server;

        try {
            server = await startServerOnFreePort({
                DATABASE_URL: await fakeDatabaseUrl(),
                DEFAULT_USER_ID: "1",
                BIND_HOST: "127.0.0.2",
            });
        } catch (error) {
            if (/EADDRNOTAVAIL|EAFNOSUPPORT/.test(String(error.message))) {
                t.skip("sistem ini tidak mendukung bind ke 127.0.0.2");
                return;
            }

            throw error;
        }

        try {
            for (let i = 0; i < 20 && !server.output.includes("PERINGATAN"); i++) {
                await new Promise((resolve) => setTimeout(resolve, 100));
            }

            assert.ok(server.output.includes(`Server is running on http://127.0.0.2:${server.port}`), server.output);
            assert.ok(server.output.includes("PERINGATAN"), server.output);
            assert.ok(server.output.includes("BIND_HOST=127.0.0.2"), server.output);
        } finally {
            server.stop();
        }
    });
});

function listSourceFiles(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);

        if (entry.isDirectory()) {
            return listSourceFiles(full);
        }

        return entry.name.endsWith(".js") ? [full] : [];
    });
}

const stripComments = (text) =>
    text
        .split("\n")
        .filter((line) => !line.trim().startsWith("//"))
        .join("\n");

describe("startup hanya terjadi di satu tempat (pemeriksaan statis)", () => {
    test("hanya src/server.js yang memanggil .listen(), tepat satu kali", () => {
        const callers = listSourceFiles(SRC_DIR).filter((file) => /\.listen\s*\(/.test(stripComments(fs.readFileSync(file, "utf8"))));

        assert.deepEqual(callers.map((file) => path.relative(ROOT, file).replaceAll("\\", "/")), ["src/server.js"]);
        assert.equal(count(stripComments(fs.readFileSync(SERVER_FILE, "utf8")), ".listen("), 1);
    });

    test("src/app.js tidak membaca PORT/BIND_HOST dan tidak ada efek startup; hanya mengekspor app", () => {
        const code = stripComments(fs.readFileSync(APP_FILE, "utf8"));

        assert.ok(!/\.listen\s*\(/.test(code));
        assert.ok(!/process\.env\.(PORT|BIND_HOST)/.test(code));
        assert.ok(/export default app;/.test(code));
    });
});

describe("package.json menjalankan server lewat src/server.js", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

    test("npm start dan npm run dev memakai src/server.js", () => {
        assert.equal(pkg.scripts.start, "node src/server.js");
        assert.equal(pkg.scripts.dev, "nodemon src/server.js");
        assert.equal(pkg.main, "src/server.js");
    });

    test("file yang dirujuk script ada", () => {
        assert.ok(fs.existsSync(path.join(ROOT, "src/server.js")));
        assert.equal(pkg.scripts.test, "node --test"); // perintah test tidak berubah
    });
});
