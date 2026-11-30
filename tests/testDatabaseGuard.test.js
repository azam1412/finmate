// Pengujian unit pengaman database test (Stage 2.3d, M2). TANPA database dan TANPA server:
// hanya fungsi murni di tests/helpers/testDatabaseGuard.js. Aman dijalankan tanpa TEST_DATABASE_URL.

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
    DEV_IDENTITY_ENV,
    NO_DEV_IDENTITY,
    TestDatabaseGuardError,
    assertSafeTestDatabaseUrl,
    deriveDevIdentity,
    normalizeHost,
    parseDatabaseUrl,
    serializeIdentity,
} from "./helpers/testDatabaseGuard.js";
import { startServer } from "./helpers/httpServer.js";

const DEV = { host: "local", port: 3306, name: "finmate_db" };

// Mengatur env proses sementara untuk satu tes, lalu memulihkannya (undefined = hapus variabel).
const ENV_KEYS = ["DATABASE_URL", "TEST_DATABASE_URL", DEV_IDENTITY_ENV];

async function withEnv(values, fn) {
    const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

    for (const key of ENV_KEYS) {
        if (values[key] === undefined) {
            delete process.env[key];
        } else {
            process.env[key] = values[key];
        }
    }

    try {
        await fn();
    } finally {
        for (const key of ENV_KEYS) {
            if (saved[key] === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = saved[key];
            }
        }
    }
}

function refusal(url, dev = DEV, label) {
    try {
        assertSafeTestDatabaseUrl(url, dev, label);
    } catch (error) {
        assert.ok(error instanceof TestDatabaseGuardError, "harus TestDatabaseGuardError");
        return error;
    }

    return assert.fail(`seharusnya ditolak: ${String(url).replace(/:[^:@/]*@/, ":***@")}`);
}

describe("normalizeHost", () => {
    test("localhost, 127.x.x.x, ::1, [::1], 0.0.0.0 dan titik akhir dianggap satu host lokal", () => {
        for (const h of ["localhost", "LOCALHOST", "localhost.", "127.0.0.1", "127.0.0.2", "::1", "[::1]", "0.0.0.0"]) {
            assert.equal(normalizeHost(h), "local", h);
        }
    });

    test("host lain tetap berbeda dan huruf kecil", () => {
        assert.equal(normalizeHost("DB.Example.COM"), "db.example.com");
        assert.equal(normalizeHost("10.0.0.5"), "10.0.0.5");
        assert.notEqual(normalizeHost("192.168.1.10"), "local");
    });
});

describe("parseDatabaseUrl", () => {
    test("memecah URL: port default 3306, nama huruf kecil, host dinormalisasi", () => {
        assert.deepEqual(parseDatabaseUrl("mysql://u:p@LOCALHOST/Finmate_Test"), {
            host: "local",
            port: 3306,
            name: "finmate_test",
            hasSocket: false,
        });
        assert.equal(parseDatabaseUrl("mysql://u:p@127.0.0.1:3399/x_test").port, 3399);
    });

    test("kata sandi dengan karakter khusus (ter-encode) tetap terbaca", () => {
        const parsed = parseDatabaseUrl("mysql://u:p%40ss%3Aw%2Frd@localhost:3306/finmate_test");
        assert.equal(parsed.name, "finmate_test");
    });

    test("bukan mysql, kosong, atau rusak -> null (tanpa melempar)", () => {
        for (const bad of ["postgresql://u:p@localhost/x_test", "", "   ", undefined, null, 42, "bukan url", "mysql://"]) {
            assert.equal(parseDatabaseUrl(bad), null, String(bad));
        }
    });

    test("parameter socket terdeteksi", () => {
        assert.equal(parseDatabaseUrl("mysql://u:p@localhost/x_test?socket=/tmp/m.sock").hasSocket, true);
    });
});

describe("assertSafeTestDatabaseUrl: diterima", () => {
    test("nama berakhiran _test dan berbeda dari development -> mengembalikan identitas", () => {
        assert.deepEqual(assertSafeTestDatabaseUrl("mysql://u:p@localhost:3306/finmate_test", DEV), {
            host: "local",
            port: 3306,
            name: "finmate_test",
        });
    });

    test("tanpa identitas development (DATABASE_URL tidak ada) aturan nama tetap berlaku", () => {
        assert.equal(assertSafeTestDatabaseUrl("mysql://u:p@localhost/finmate_test", null).name, "finmate_test");
        refusal("mysql://u:p@localhost/finmate_db", null);
    });
});

describe("assertSafeTestDatabaseUrl: ditolak", () => {
    test("kosong, tidak ada, atau bukan URL mysql", () => {
        for (const bad of [undefined, null, "", "   ", "bukan url", "postgresql://u:p@localhost/x_test"]) {
            refusal(bad);
        }
    });

    test("nama database tidak berakhiran _test", () => {
        for (const name of ["finmate_db", "finmate", "finmate_testing", "test", "finmate_test_old", "finmate-test", "_test"]) {
            refusal(`mysql://u:p@localhost:3306/${name}`);
        }
    });

    test("nama sama dengan development: di host yang sama (localhost vs 127.0.0.1) ditolak", () => {
        const dev = { host: "local", port: 3306, name: "finmate_test" }; // dev yang kebetulan bernama _test
        refusal("mysql://u:p@localhost:3306/finmate_test", dev);
        refusal("mysql://u:p@127.0.0.1:3306/FINMATE_TEST", dev);
        refusal("mysql://u:p@[::1]/finmate_test", dev);
    });

    test("nama sama dengan development: host atau port BERBEDA tetap ditolak (aturan ketat)", () => {
        const dev = { host: "local", port: 3306, name: "finmate_test" };
        refusal("mysql://u:p@db.example.com:3306/finmate_test", dev);
        refusal("mysql://u:p@localhost:3307/finmate_test", dev);
    });

    test("parameter socket dan port tidak valid", () => {
        refusal("mysql://u:p@localhost/finmate_test?socket=/tmp/m.sock");
        refusal("mysql://u:p@localhost:0/finmate_test");
    });
});

describe("pesan error tidak membocorkan kredensial atau host", () => {
    const SECRET_URL_PARTS = ["secretuser", "secretpw", "db.internal.example", "3307"];

    function assertNoLeak(error) {
        for (const part of SECRET_URL_PARTS) {
            assert.ok(!error.message.includes(part), `pesan memuat "${part}"`);
        }
    }

    test("nama salah, nama sama dengan dev, socket, dan URL rusak", () => {
        assertNoLeak(refusal("mysql://secretuser:secretpw@db.internal.example:3307/finmate_db"));
        assertNoLeak(refusal("mysql://secretuser:secretpw@db.internal.example:3307/finmate_test", { ...DEV, name: "finmate_test" }));
        assertNoLeak(refusal("mysql://secretuser:secretpw@db.internal.example:3307/x_test?socket=/s"));
        assertNoLeak(refusal("mysql://secretuser:secretpw@db.internal.example:99999/x_test")); // port di luar rentang -> URL rusak
        assertNoLeak(refusal("mysql://secretuser:secretpw@:3307/x_test")); // tanpa host
    });

    test("pesan menjelaskan cara menyiapkan database test dengan placeholder", () => {
        const { message } = refusal(undefined);

        for (const expected of ["_test", "TEST_DATABASE_URL", "npx prisma migrate deploy", "USER", "PASSWORD", "DIBATALKAN"]) {
            assert.ok(message.includes(expected), `pesan tidak memuat "${expected}"`);
        }
    });

    test("label kustom dipakai pada pesan (untuk DATABASE_URL server anak)", () => {
        assert.match(refusal(undefined, DEV, "DATABASE_URL server anak").message, /DATABASE_URL server anak belum diisi/);
    });
});

describe("deriveDevIdentity", () => {
    test("memakai identitas yang disimpan guard bila ada (meski DATABASE_URL sudah diganti)", () => {
        // Keadaan nyata setelah guard berjalan: DATABASE_URL diganti menjadi TEST_DATABASE_URL.
        const env = {
            [DEV_IDENTITY_ENV]: serializeIdentity(DEV),
            DATABASE_URL: "mysql://u:p@localhost:3306/finmate_test",
            TEST_DATABASE_URL: "mysql://u:p@localhost:3306/finmate_test",
        };
        assert.deepEqual(deriveDevIdentity(env), DEV);
    });

    test("tanpa identitas tersimpan, diturunkan dari DATABASE_URL", () => {
        assert.deepEqual(deriveDevIdentity({ DATABASE_URL: "mysql://u:p@127.0.0.1/finmate_db" }), DEV);
    });

    test("tidak diketahui -> null", () => {
        assert.equal(deriveDevIdentity({}), null);
        assert.equal(deriveDevIdentity({ DATABASE_URL: "bukan url" }), null);
    });

    test("identitas yang disimpan tidak memuat kredensial", () => {
        const text = serializeIdentity(parseDatabaseUrl("mysql://secretuser:secretpw@localhost:3306/finmate_db"));
        assert.equal(text, "local|3306|finmate_db");
    });
});

// startServer harus menolak SEBELUM proses anak dibuat bila DATABASE_URL anak tidak aman, sehingga tidak
// ada jalur tes yang menjalankan server dengan database development. Penolakan terjadi sebelum spawn,
// jadi tes ini tidak menjalankan server dan tidak menyentuh database.
describe("startServer menolak DATABASE_URL server anak yang tidak aman", () => {
    const SECRET = ["secretuser", "secretpw", "db.internal.example"];

    async function assertRejects(env, expectedPattern) {
        let error;

        try {
            // Jaring pengaman: bila proteksi gagal dan server benar-benar hidup, hentikan agar tidak tertinggal.
            (await startServer(1, env)).stop();
        } catch (e) {
            error = e;
        }

        assert.ok(error, "startServer seharusnya menolak");
        assert.ok(error instanceof TestDatabaseGuardError, `bukan TestDatabaseGuardError: ${error?.message?.split("\n")[0]}`);
        assert.match(error.message, expectedPattern);

        for (const part of SECRET) {
            assert.ok(!error.message.includes(part), `pesan memuat "${part}"`);
        }
    }

    test("DATABASE_URL dihapus dari env anak (anak akan membaca .env development) -> ditolak", async () => {
        await assertRejects({ DATABASE_URL: undefined }, /DATABASE_URL server anak belum diisi/);
    });

    test("URL development (nama tidak berakhiran _test) -> ditolak", async () => {
        await assertRejects({ DATABASE_URL: "mysql://secretuser:secretpw@db.internal.example:3306/finmate_db" }, /tidak berakhiran "_test"/);
    });

    test("nama sama dengan identitas development yang disimpan guard, di host lain -> ditolak", async () => {
        // Keadaan nyata setelah guard berjalan: DATABASE_URL sudah diganti ke URL test (= TEST_DATABASE_URL),
        // dan identitas development hanya tersimpan di FINMATE_DEV_DB_IDENTITY. (Sejak hardening, nilai itu
        // tidak dipercaya bila DATABASE_URL masih URL development yang asli.)
        const swapped = "mysql://u:p@localhost:3306/other_test";

        await withEnv({ DATABASE_URL: swapped, TEST_DATABASE_URL: swapped, [DEV_IDENTITY_ENV]: "local|3306|foo_test" }, () =>
            assertRejects(
                { DATABASE_URL: "mysql://secretuser:secretpw@db.internal.example:3307/foo_test" },
                /sama dengan database development/
            )
        );
    });
});

// --- Stage 2.3d Follow-up: hardening FINMATE_DEV_DB_IDENTITY ---
// Nilai variabel ini diwariskan ke proses anak dan bisa palsu atau rusak. Ia divalidasi ketat,
// DATABASE_URL yang asli diutamakan, dan nilai rusak tidak mematikan proteksi.

const TEST_URL = "mysql://u:p@localhost:3306/finmate_test";
const DEV_URL = "mysql://u:p@localhost:3306/finmate_db";

describe("FINMATE_DEV_DB_IDENTITY: format valid diterima", () => {
    test("identitas valid dipakai (proses anak: DATABASE_URL sudah diganti ke URL test oleh guard)", () => {
        const env = { [DEV_IDENTITY_ENV]: "local|3306|finmate_db", DATABASE_URL: TEST_URL, TEST_DATABASE_URL: TEST_URL };
        assert.deepEqual(deriveDevIdentity(env), { host: "local", port: 3306, name: "finmate_db" });
    });

    test("host non-lokal dan IPv6 yang valid diterima", () => {
        assert.deepEqual(deriveDevIdentity({ [DEV_IDENTITY_ENV]: "db.example.com|3307|app_db" }), {
            host: "db.example.com",
            port: 3307,
            name: "app_db",
        });
        assert.equal(deriveDevIdentity({ [DEV_IDENTITY_ENV]: "2001:db8::1|3306|app_db" }).host, "2001:db8::1");
    });

    test("serializeIdentity -> deriveDevIdentity bolak-balik utuh", () => {
        const text = serializeIdentity({ host: "local", port: 3306, name: "finmate_db" });
        assert.equal(text, "local|3306|finmate_db");
        assert.deepEqual(deriveDevIdentity({ [DEV_IDENTITY_ENV]: text }), DEV);
    });

    test('penanda "none" berarti tidak ada database development yang diketahui -> null (tanpa salah turunan)', () => {
        const env = { [DEV_IDENTITY_ENV]: NO_DEV_IDENTITY, DATABASE_URL: TEST_URL, TEST_DATABASE_URL: TEST_URL };
        assert.equal(deriveDevIdentity(env), null);
        // Tanpa penanda, URL test akan salah dibaca sebagai "development" dan menolak database test yang sah.
        assert.equal(assertSafeTestDatabaseUrl(TEST_URL, deriveDevIdentity(env), "DATABASE_URL server anak").name, "finmate_test");
    });
});

describe("FINMATE_DEV_DB_IDENTITY: format rusak TIDAK dipercaya", () => {
    const MALFORMED = [
        "x",
        "a|b",
        "local|3306",
        "local|3306|",
        "|3306|finmate_db",
        "local|abc|finmate_db",
        "local|0|finmate_db",
        "local|65536|finmate_db",
        "local|03306|finmate_db",
        "local|-1|finmate_db",
        "local|3306.5|finmate_db",
        "local|3306|finmate_db|extra",
        " local|3306|finmate_db",
        "local|3306|finmate db",
        "local|3306|finmate_db\n",
        "LOCAL|3306|finmate_db",
        "local|3306|" + "a".repeat(65),
        "x".repeat(500),
        "none ",
        "NONE",
        "{\"host\":\"local\"}",
    ];

    test("tanpa DATABASE_URL: nilai rusak -> null (tidak melempar, tidak mengarang identitas)", () => {
        for (const bad of MALFORMED) {
            assert.equal(deriveDevIdentity({ [DEV_IDENTITY_ENV]: bad }), null, JSON.stringify(bad));
        }
    });

    test("dengan DATABASE_URL asli: nilai rusak diabaikan, fallback ke DATABASE_URL (proteksi tetap hidup)", () => {
        for (const bad of MALFORMED) {
            assert.deepEqual(deriveDevIdentity({ [DEV_IDENTITY_ENV]: bad, DATABASE_URL: DEV_URL }), DEV, JSON.stringify(bad));
        }
    });

    test("nilai rusak setelah URL diganti guard: gagal ke arah aman (database test ditolak), bukan proteksi mati", () => {
        const env = { [DEV_IDENTITY_ENV]: "garbage", DATABASE_URL: TEST_URL, TEST_DATABASE_URL: TEST_URL };
        const dev = deriveDevIdentity(env);
        assert.equal(dev.name, "finmate_test"); // identitas "development" jatuh ke URL yang ada, yaitu URL test

        const error = refusal(TEST_URL, dev, "DATABASE_URL server anak");
        assert.match(error.message, /sama dengan database development/);
        assert.ok(error.message.includes(DEV_IDENTITY_ENV), "pesan menunjuk variabel yang perlu diperiksa");
    });

    test("serializeIdentity menolak identitas yang tidak valid (tidak pernah menulis nilai rusak)", () => {
        for (const bad of [
            { host: "local", port: 3306, name: "a|b" },
            { host: "local", port: 3306, name: "a b" },
            { host: "local", port: 3306, name: "" },
            { host: "local", port: NaN, name: "x" },
            { host: "local", port: 70000, name: "x" },
            { host: "LOCAL", port: 3306, name: "x" },
            { host: "", port: 3306, name: "x" },
            null,
            undefined,
        ]) {
            assert.throws(() => serializeIdentity(bad), TestDatabaseGuardError, JSON.stringify(bad));
        }
    });
});

describe("FINMATE_DEV_DB_IDENTITY palsu tidak dapat melemahkan DATABASE_URL yang asli", () => {
    test("nilai palsu yang formatnya valid diabaikan selama DATABASE_URL masih asli (belum diganti guard)", () => {
        const env = { [DEV_IDENTITY_ENV]: "local|3306|forged_test", DATABASE_URL: "mysql://u:p@localhost:3306/foo_test" };
        assert.deepEqual(deriveDevIdentity(env), { host: "local", port: 3306, name: "foo_test" });
    });

    test("DATABASE_URL asli yang tidak bisa dibaca + nilai tersimpan valid -> memakai nilai tersimpan", () => {
        assert.equal(deriveDevIdentity({ [DEV_IDENTITY_ENV]: "local|3306|finmate_db", DATABASE_URL: "bukan url" }).name, "finmate_db");
    });
});

describe("proses anak tidak bisa memakai database development (identitas development bernama *_test)", () => {
    // Skenario terberat: database development kebetulan bernama *_test, sehingga aturan nama saja tidak cukup
    // dan proteksi bergantung pada identitas development. Env proses dipulihkan setelah tiap tes (withEnv).
    const DEV_AS_TEST = "mysql://secretuser:secretpw@localhost:3306/dev_test";
    const CHILD_SAME_NAME_OTHER_HOST = "mysql://secretuser:secretpw@db.internal.example:3307/dev_test";

    async function assertChildRejected(childUrl) {
        let error;

        try {
            // Jaring pengaman: bila proteksi gagal dan server benar-benar hidup, hentikan agar tidak tertinggal.
            (await startServer(1, { DATABASE_URL: childUrl })).stop();
        } catch (e) {
            error = e;
        }

        assert.ok(error instanceof TestDatabaseGuardError, `harus ditolak: ${error?.message?.split("\n")[0]}`);
        assert.match(error.message, /sama dengan database development/);

        for (const secret of ["secretuser", "secretpw", "db.internal.example"]) {
            assert.ok(!error.message.includes(secret), `pesan memuat "${secret}"`);
        }
    }

    test("tanpa variabel identitas: dirujuk dari DATABASE_URL development", async () => {
        await withEnv({ DATABASE_URL: DEV_AS_TEST }, () => assertChildRejected(CHILD_SAME_NAME_OTHER_HOST));
    });

    test("variabel identitas PALSU (valid) tidak membuka jalan: DATABASE_URL asli tetap menjadi acuan", async () => {
        await withEnv({ DATABASE_URL: DEV_AS_TEST, [DEV_IDENTITY_ENV]: "local|3306|other_test" }, () =>
            assertChildRejected(CHILD_SAME_NAME_OTHER_HOST)
        );
    });

    test("variabel identitas RUSAK tidak mematikan proteksi", async () => {
        await withEnv({ DATABASE_URL: DEV_AS_TEST, [DEV_IDENTITY_ENV]: "garbage||" }, () =>
            assertChildRejected(CHILD_SAME_NAME_OTHER_HOST)
        );
    });

    test("setelah guard mengganti DATABASE_URL: identitas tersimpan yang valid tetap melindungi development", async () => {
        const swapped = "mysql://u:p@localhost:3306/other_test";
        await withEnv({ DATABASE_URL: swapped, TEST_DATABASE_URL: swapped, [DEV_IDENTITY_ENV]: "local|3306|dev_test" }, () =>
            assertChildRejected(CHILD_SAME_NAME_OTHER_HOST)
        );
    });

    test("URL test yang sah tetap diterima proses anak (proteksi tidak berlebihan), tanpa membuat server", async () => {
        const swapped = "mysql://u:p@localhost:3306/other_test";

        await withEnv({ DATABASE_URL: swapped, TEST_DATABASE_URL: swapped, [DEV_IDENTITY_ENV]: "local|3306|dev_test" }, () => {
            assert.deepEqual(deriveDevIdentity(process.env), { host: "local", port: 3306, name: "dev_test" });
            assert.equal(assertSafeTestDatabaseUrl(swapped, deriveDevIdentity(process.env), "DATABASE_URL server anak").name, "other_test");
        });
    });
});
