// Pengujian Stage 2.3d (L1): pemetaan error body parser di errorHandler.
//
// Bagian 1 (unit): errorHandler dipanggil langsung dengan error buatan. Tanpa server dan tanpa database.
// Bagian 2 (ujung ke ujung): menjalankan src/app.js di port kosong. Kesalahan body terjadi di express.json /
//   express.urlencoded, SEBELUM middleware yang memakai database, jadi tidak ada query yang dikirim.
//   DATABASE_URL server anak diisi URL palsu bernama *_test ke port yang tertutup (lolos aturan keselamatan,
//   dan tidak pernah menyentuh database mana pun).
// Tes P2034 -> 503 + Retry-After sudah ada di tests/httpUnit.test.js dan sengaja tidak diduplikasi.

import { test, describe, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import { errorHandler } from "../src/middleware/errorHandler.js";
import AppError from "../src/utils/AppError.js";
import { startServerOnFreePort, findFreePort, call } from "./helpers/httpServer.js";

function run(err) {
    const res = {
        headers: {},
        headersSent: false,
        set(k, v) { this.headers[k] = v; return this; },
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
    };
    errorHandler(err, {}, res, () => assert.fail("next() tidak boleh dipanggil"));
    return res;
}

// Bentuk error body-parser/raw-body: Error dengan type, status, dan pesan library.
const parserError = (type, status) =>
    Object.assign(new Error("RAW LIBRARY MESSAGE secret-detail"), { type, status, statusCode: status, expose: status < 500 });

describe("errorHandler: error body parser yang merupakan kesalahan request -> 4xx", () => {
    let originalError;
    beforeEach(() => { originalError = console.error; console.error = () => {}; });
    afterEach(() => { console.error = originalError; });

    const CASES = [
        ["encoding.unsupported", 415, 415, "UNSUPPORTED_MEDIA_TYPE"],
        ["charset.unsupported", 415, 415, "UNSUPPORTED_MEDIA_TYPE"],
        ["parameters.too.many", 413, 413, "PAYLOAD_TOO_LARGE"],
        ["request.aborted", 400, 400, "BAD_REQUEST"],
        ["request.size.invalid", 400, 400, "BAD_REQUEST"],
    ];

    for (const [type, status, expectedStatus, expectedCode] of CASES) {
        test(`${type} (status ${status}) -> ${expectedStatus} ${expectedCode}`, () => {
            const res = run(parserError(type, status));
            assert.equal(res.statusCode, expectedStatus);
            assert.deepEqual(Object.keys(res.body).sort(), ["code", "message", "success"]);
            assert.equal(res.body.success, false);
            assert.equal(res.body.code, expectedCode);
            assert.ok(!JSON.stringify(res.body).includes("secret-detail"), "pesan asli library tidak boleh bocor");
            assert.equal(res.headers["Retry-After"], undefined);
        });
    }

    test("pemetaan lama tetap: entity.parse.failed -> 400 INVALID_JSON, entity.too.large -> 413 PAYLOAD_TOO_LARGE", () => {
        const parse = run(parserError("entity.parse.failed", 400));
        assert.equal(parse.statusCode, 400);
        assert.equal(parse.body.code, "INVALID_JSON");

        const large = run(parserError("entity.too.large", 413));
        assert.equal(large.statusCode, 413);
        assert.equal(large.body.code, "PAYLOAD_TOO_LARGE");
    });
});

describe("errorHandler: error internal TIDAK diubah menjadi 4xx", () => {
    let originalError;
    beforeEach(() => { originalError = console.error; console.error = () => {}; });
    afterEach(() => { console.error = originalError; });

    function assertInternal(err, note) {
        const res = run(err);
        assert.equal(res.statusCode, 500, note);
        assert.equal(res.body.code, "INTERNAL_ERROR", note);
        assert.equal(res.body.message, "Internal server error", note);
        assert.ok(!JSON.stringify(res.body).includes("secret-detail"), note);
    }

    test("stream.not.readable dan stream.encoding.set (status 500 dari library) tetap 500", () => {
        assertInternal(parserError("stream.not.readable", 500), "stream.not.readable");
        assertInternal(parserError("stream.encoding.set", 500), "stream.encoding.set");
    });

    test("type yang dikenal tetapi status aslinya tidak cocok tetap 500", () => {
        assertInternal(parserError("encoding.unsupported", 500), "status 500");
        assertInternal(parserError("request.aborted", 413), "status 413");
        assertInternal(parserError("charset.unsupported", undefined), "tanpa status");
    });

    test("type tak dikenal, atau nama yang diwarisi dari Object.prototype, tetap 500", () => {
        assertInternal(parserError("something.else", 400), "type tak dikenal");
        assertInternal(parserError("constructor", 400), "constructor");
        assertInternal(parserError("toString", 400), "toString");
        assertInternal(parserError("__proto__", 400), "__proto__");
    });

    test("error biasa tanpa type tetap 500, dan AppError tetap dihormati", () => {
        assertInternal(new Error("secret-detail"), "Error biasa");
        assert.equal(run(new AppError(415, "UNSUPPORTED_MEDIA_TYPE", "m")).statusCode, 415);
    });
});

describe("HTTP ujung ke ujung: kesalahan body parser pada server nyata", () => {
    let server;

    before(async () => {
        const unusedDbPort = await findFreePort(); // tidak ada yang mendengarkan di port ini
        server = await startServerOnFreePort({
            DATABASE_URL: `mysql://unused:unused@127.0.0.1:${unusedDbPort}/bodyerr_test?connect_timeout=2`,
            DEFAULT_USER_ID: "1",
        });
    });

    after(() => server?.stop());

    function assertError(res, status, code) {
        assert.equal(res.status, status);
        assert.equal(res.json.success, false);
        assert.equal(res.json.code, code);
        assert.deepEqual(Object.keys(res.json).sort(), ["code", "message", "success"]);
    }

    const PATH = "/api/transactions/income";

    test("Content-Encoding yang tidak didukung -> 415 UNSUPPORTED_MEDIA_TYPE (bukan 500)", async () => {
        const res = await call(server.base, "POST", PATH, {
            body: "{}",
            headers: { "Content-Type": "application/json", "Content-Encoding": "foo" },
        });
        assertError(res, 415, "UNSUPPORTED_MEDIA_TYPE");
    });

    test("charset yang tidak didukung -> 415 UNSUPPORTED_MEDIA_TYPE (bukan 500)", async () => {
        const res = await call(server.base, "POST", PATH, {
            body: "{}",
            headers: { "Content-Type": "application/json; charset=x-nonexistent" },
        });
        assertError(res, 415, "UNSUPPORTED_MEDIA_TYPE");
    });

    test("form urlencoded dengan lebih dari 1000 parameter -> 413 PAYLOAD_TOO_LARGE (bukan 500)", async () => {
        const body = Array.from({ length: 1001 }, (_, i) => `k${i}=v`).join("&");
        const res = await call(server.base, "POST", PATH, {
            body,
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
        });
        assertError(res, 413, "PAYLOAD_TOO_LARGE");
    });

    test("JSON rusak tetap 400 INVALID_JSON", async () => {
        const res = await call(server.base, "POST", PATH, {
            body: "{bad",
            headers: { "Content-Type": "application/json" },
        });
        assertError(res, 400, "INVALID_JSON");
    });
});
