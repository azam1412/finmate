// Stage 3A: pembatas laju berbatas penyimpanan dan berkedaluwarsa.

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRateLimiter } from "../src/bot/rateLimiter.js";

function clock(start = 1_000_000) {
    let t = start;
    return { now: () => t, advance: (ms) => (t += ms) };
}

describe("createRateLimiter", () => {
    test("parameter tidak valid ditolak", () => {
        for (const args of [{ limit: 0 }, { windowMs: 0 }, { maxKeys: 0 }, { limit: 1.5 }]) {
            assert.throws(() => createRateLimiter(args), TypeError);
        }
    });

    test("batas per jendela: permintaan ke-(limit+1) ditolak; notify tepat sekali", () => {
        const c = clock();
        const limiter = createRateLimiter({ limit: 3, windowMs: 1000, now: c.now });

        for (let i = 0; i < 3; i++) {
            assert.deepEqual(limiter.check("a"), { allowed: true, notify: false });
        }

        assert.deepEqual(limiter.check("a"), { allowed: false, notify: true });
        assert.deepEqual(limiter.check("a"), { allowed: false, notify: false });
        assert.deepEqual(limiter.check("a"), { allowed: false, notify: false });
    });

    test("jendela baru setelah kedaluwarsa: diizinkan lagi dan notify bisa muncul lagi", () => {
        const c = clock();
        const limiter = createRateLimiter({ limit: 1, windowMs: 1000, now: c.now });

        assert.equal(limiter.check("a").allowed, true);
        assert.equal(limiter.check("a").notify, true);
        c.advance(1000);
        assert.equal(limiter.check("a").allowed, true);
        assert.equal(limiter.check("a").notify, true);
    });

    test("kunci berbeda tidak saling memengaruhi", () => {
        const limiter = createRateLimiter({ limit: 1 });
        assert.equal(limiter.check("a").allowed, true);
        assert.equal(limiter.check("b").allowed, true);
        assert.equal(limiter.check("a").allowed, false);
    });

    test("penyimpanan BERBATAS: 10.000 kunci berbeda tidak pernah melebihi maxKeys", () => {
        const c = clock();
        const limiter = createRateLimiter({ limit: 5, windowMs: 60_000, maxKeys: 100, now: c.now });

        for (let i = 0; i < 10_000; i++) {
            limiter.check(`user-${i}`);
            assert.ok(limiter.size() <= 100);
        }
    });

    test("penuh tanpa entri kedaluwarsa: kunci BARU ditolak (gagal ke arah aman), kunci lama tetap dilayani", () => {
        const c = clock();
        const limiter = createRateLimiter({ limit: 5, windowMs: 60_000, maxKeys: 2, now: c.now });

        assert.equal(limiter.check("a").allowed, true);
        assert.equal(limiter.check("b").allowed, true);
        assert.deepEqual(limiter.check("c"), { allowed: false, notify: false });
        assert.equal(limiter.check("a").allowed, true);
        assert.equal(limiter.size(), 2);
    });

    test("entri kedaluwarsa dibersihkan sehingga kapasitas pulih", () => {
        const c = clock();
        const limiter = createRateLimiter({ limit: 5, windowMs: 1000, maxKeys: 2, now: c.now });

        limiter.check("a");
        limiter.check("b");
        assert.equal(limiter.check("c").allowed, false);
        c.advance(1000);
        assert.equal(limiter.check("c").allowed, true);
        assert.ok(limiter.size() <= 2);
    });

    test("tidak memakai timer (pemeriksaan statis): pembersihan lazy, tidak menahan proses", () => {
        const code = fs
            .readFileSync(new URL("../src/bot/rateLimiter.js", import.meta.url), "utf8")
            .split("\n")
            .filter((line) => !line.trim().startsWith("//"))
            .join("\n");

        assert.ok(!/setInterval|setTimeout/.test(code));
    });
});
