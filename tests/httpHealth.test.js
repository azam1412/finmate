// Pengujian Stage 2.3d (M1): GET /health yang gagal tidak boleh membocorkan detail internal.
//
// Server dijalankan sebagai proses anak di PORT KOSONG, dengan DATABASE_URL palsu bernama *_test yang
// menunjuk ke port yang tertutup (diambil dari findFreePort lalu dilepas), jadi koneksi pasti ditolak.
// Tidak ada koneksi ke database mana pun, termasuk database development; tidak ada data yang berubah.
// URL palsu itu memuat user, password, host, dan port yang dikenali sehingga kebocorannya bisa dideteksi.

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";

import { startServerOnFreePort, findFreePort, call } from "./helpers/httpServer.js";

const FAKE_USER = "leakuser";
const FAKE_PASSWORD = "leakpass";

let server;
let dbPort;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe("GET /health ketika database tidak dapat dijangkau", () => {
    before(async () => {
        dbPort = await findFreePort(); // tidak ada yang mendengarkan di port ini
        server = await startServerOnFreePort({
            DATABASE_URL: `mysql://${FAKE_USER}:${FAKE_PASSWORD}@127.0.0.1:${dbPort}/leak_test?connect_timeout=2`,
            DEFAULT_USER_ID: "1",
        });
    });

    after(() => server?.stop());

    test("500 dengan respons generik: tanpa field error, tanpa detail internal", async () => {
        const res = await call(server.base, "GET", "/health");

        assert.equal(res.status, 500);
        assert.equal(res.json.success, false);
        assert.equal(res.json.code, "HEALTH_CHECK_FAILED");
        assert.equal(res.json.message, "Health check failed");
        assert.equal(res.json.database, "disconnected");
        assert.ok(!Number.isNaN(Date.parse(res.json.timestamp)), "timestamp harus ISO 8601");
        assert.deepEqual(Object.keys(res.json).sort(), ["code", "database", "message", "success", "timestamp"]);
        assert.equal("error" in res.json, false);

        const leaks = [FAKE_USER, FAKE_PASSWORD, "127.0.0.1", String(dbPort), "leak_test", "mysql", "prisma", "Can't reach", "P1001", "ECONNREFUSED"];

        for (const secret of leaks) {
            assert.ok(!res.text.toLowerCase().includes(secret.toLowerCase()), `respons memuat "${secret}"`);
        }
    });

    test("bentuk respons konsisten pada pemanggilan berulang", async () => {
        const first = await call(server.base, "GET", "/health");
        const second = await call(server.base, "GET", "/health");

        assert.equal(first.status, second.status);
        assert.deepEqual(Object.keys(first.json).sort(), Object.keys(second.json).sort());
        assert.equal(first.json.message, second.json.message);
        assert.equal(first.json.code, second.json.code);
    });

    test("kegagalan tetap dicatat di server (log), bukan di respons", async () => {
        await call(server.base, "GET", "/health");

        for (let i = 0; i < 20 && !server.output.includes("Health check failed:"); i++) {
            await sleep(100);
        }

        assert.ok(server.output.includes("Health check failed:"), "log server harus memuat catatan kegagalan");
    });

    test("endpoint yang tidak memakai database tetap berfungsi", async () => {
        const res = await call(server.base, "GET", "/");
        assert.equal(res.status, 200);
        assert.equal(res.json.success, true);
    });
});
