// Stage 3B: pembacaan ChannelIdentity pada database test.

import "./helpers/requireTestDatabase.js";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import prisma from "../src/config/database.js";
import { findUserIdByTelegramId } from "../src/services/identityService.js";

// ID acak supaya tidak bertabrakan dengan data lain.
const linkedId = String(8_000_000_000_000 + Math.floor(Math.random() * 1_000_000_000));
const otherProviderId = String(Number(linkedId) + 1);
let user;

before(async () => {
    user = await prisma.user.create({
        data: {
            name: "__test_identity__",
            identities: {
                create: [
                    { provider: "TELEGRAM", providerUserId: linkedId },
                    { provider: "WHATSAPP", providerUserId: otherProviderId },
                ],
            },
        },
    });
});

after(async () => {
    await prisma.user.delete({ where: { id: user.id } });
    await prisma.$disconnect();
});

test("ID tertaut mengembalikan userId pemiliknya", async () => {
    assert.equal(await findUserIdByTelegramId(prisma, linkedId), user.id);
});

test("belum tertaut atau tertaut di provider lain: null", async () => {
    assert.equal(await findUserIdByTelegramId(prisma, "1"), null);
    assert.equal(await findUserIdByTelegramId(prisma, otherProviderId), null);
});

test("nilai tidak valid: null tanpa menyentuh database", async () => {
    for (const value of [undefined, null, "", "abc", "-5", 123, ` ${linkedId}`]) {
        assert.equal(await findUserIdByTelegramId(null, value), null);
    }
});
