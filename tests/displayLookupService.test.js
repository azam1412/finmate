// Stage 3C: pembatasan userId pada label dompet/kategori. Memakai db palsu (tanpa database), jadi
// yang diperiksa adalah klausa where yang dikirim ke Prisma.

import { test } from "node:test";
import assert from "node:assert/strict";
import { getCategoryLabels, getWalletLabels } from "../src/services/displayLookupService.js";

function fakeDb(rowsByModel) {
    const calls = [];
    const model = (name) => ({
        findMany: async (args) => (calls.push({ name, args }), rowsByModel[name] ?? []),
    });

    return { calls, wallet: model("wallet"), category: model("category") };
}

test("dompet: query selalu memuat userId dan id yang diminta; id ganda digabung", async () => {
    const db = fakeDb({ wallet: [{ id: 1n, name: "Tunai", type: "CASH" }] });
    const labels = await getWalletLabels(db, 7, [1n, "1", 1]);

    assert.deepEqual(db.calls[0].args.where, { userId: 7n, id: { in: [1n] } });
    assert.deepEqual(labels.get(1n), { name: "Tunai", type: "CASH" });
});

test("kategori: milik user atau bersama (userId null), tidak pernah milik user lain", async () => {
    const db = fakeDb({ category: [{ id: 5n, name: "Makan" }] });
    const labels = await getCategoryLabels(db, 7n, [5n]);

    assert.deepEqual(db.calls[0].args.where, { id: { in: [5n] }, OR: [{ userId: 7n }, { userId: null }] });
    assert.equal(labels.get(5n).name, "Makan");
});

test("daftar id kosong: tidak ada query sama sekali", async () => {
    const db = fakeDb({});
    assert.equal((await getWalletLabels(db, 1n, [])).size, 0);
    assert.equal((await getCategoryLabels(db, 1n, [])).size, 0);
    assert.deepEqual(db.calls, []);
});
