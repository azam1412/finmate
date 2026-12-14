// Stage 3D: fungsi murni (pembaca nominal, penyimpanan draft, antrean per pengguna).

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { parseAmountInput } from "../src/bot/amountInput.js";
import { createDraftStore } from "../src/bot/draftStore.js";
import { createUserLock } from "../src/bot/userLock.js";

describe("parseAmountInput", () => {
    test("format yang diterima", () => {
        const cases = {
            "25000": "25000",
            "25.000": "25000",
            "1.250.000,50": "1250000.50",
            "25000,5": "25000.5",
            "Rp 25.000": "25000",
            "rp25000": "25000",
            "  007 ": "7",
            "0,01": "0.01",
            "9.999.999.999.999,99": "9999999999999.99",
        };

        for (const [input, value] of Object.entries(cases)) {
            assert.deepEqual(parseAmountInput(input), { value }, input);
        }
    });

    test("yang ditolak beserta alasannya", () => {
        const cases = {
            "": "EMPTY",
            "   ": "EMPTY",
            "0": "NOT_POSITIVE",
            "0,00": "NOT_POSITIVE",
            "-5000": "NOT_POSITIVE",
            "Rp -5000": "NOT_POSITIVE",
            "abc": "FORMAT",
            "25rb": "FORMAT",
            "25.50": "FORMAT",
            "25,000": "FORMAT",
            "1.00.000": "FORMAT",
            "1e5": "FORMAT",
            "Infinity": "FORMAT",
            "25000 50": "FORMAT",
            "10,999": "FORMAT",
            "10000000000000": "TOO_LARGE",
        };

        for (const [input, error] of Object.entries(cases)) {
            assert.deepEqual(parseAmountInput(input), { error }, input);
        }

        assert.deepEqual(parseAmountInput(undefined), { error: "EMPTY" });
    });
});

describe("draftStore", () => {
    test("kedaluwarsa, diperpanjang dengan touch, dan terikat pada userId", () => {
        let clock = 0;
        const store = createDraftStore({ ttlMs: 100, now: () => clock });
        const draft = store.start("111", { userId: 1n });

        clock = 90;
        store.touch(draft);
        clock = 150;
        assert.equal(store.get("111", 1n), draft);
        assert.equal(store.get("222", 1n), undefined);
        clock = 190;
        assert.equal(store.get("111", 1n), undefined);

        store.start("111", { userId: 1n });
        assert.equal(store.get("111", 2n), undefined, "userId berbeda");
        assert.equal(store.size(), 0);
    });

    test("berbatas: draft paling lama dibuang; draft baru mengganti yang lama", () => {
        const store = createDraftStore({ maxDrafts: 2 });
        const first = store.start("a", { userId: 1n });
        store.start("b", { userId: 2n });
        const again = store.start("a", { userId: 1n });
        assert.notEqual(first.id, again.id);
        store.start("c", { userId: 3n });
        assert.equal(store.size(), 2);
        assert.equal(store.get("b", 2n), undefined);
    });
});

describe("userLock", () => {
    test("tugas satu pengguna berurutan, kegagalan tidak memacetkan antrean", async () => {
        const lock = createUserLock();
        const order = [];
        const slow = lock("a", async () => {
            await new Promise((r) => setTimeout(r, 20));
            order.push(1);
            throw new Error("x");
        });
        const next = lock("a", async () => order.push(2));
        const other = lock("b", async () => order.push(0));

        await assert.rejects(slow);
        await Promise.all([next, other]);
        assert.deepEqual(order, [0, 1, 2]);
    });
});
