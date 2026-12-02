// Server Telegram PALSU lokal untuk tes bot (Stage 3A). Hanya mendengarkan di 127.0.0.1 pada port acak.
// Tes bot memakai ini lewat opsi telegram.apiRoot, jadi tidak ada koneksi ke Telegram yang sebenarnya
// dan tidak ada token asli. Semua panggilan API dicatat di `calls`.

import http from "node:http";

export const FAKE_TOKEN = "123456789:" + "A".repeat(35);

export async function startFakeTelegram({ token = FAKE_TOKEN } = {}) {
    const calls = []; // { method, body }
    const queue = []; // update yang akan dikirim lewat getUpdates
    const failures = []; // { method, description } sekali pakai
    let messageId = 1000;

    const server = http.createServer((req, res) => {
        let raw = "";
        req.on("data", (chunk) => (raw += chunk));
        req.on("end", async () => {
            const match = new RegExp(`^/bot${token}/(\\w+)$`).exec(req.url ?? "");

            if (!match) {
                res.writeHead(404, { "content-type": "application/json" });
                res.end(JSON.stringify({ ok: false, error_code: 404, description: "Not Found" }));
                return;
            }

            const method = match[1];
            let body = {};

            try {
                body = raw ? JSON.parse(raw) : {};
            } catch {
                body = {};
            }

            const reply = (result) => {
                res.writeHead(200, { "content-type": "application/json" });
                res.end(JSON.stringify({ ok: true, result }));
            };

            if (method === "getUpdates") {
                // Meniru long polling: tahan sebentar bila belum ada update.
                for (let i = 0; i < 15 && queue.length === 0; i++) {
                    await new Promise((resolve) => setTimeout(resolve, 10));
                }

                reply(queue.splice(0, queue.length));
                return;
            }

            calls.push({ method, body });

            const failIndex = failures.findIndex((failure) => failure.method === method);

            if (failIndex !== -1) {
                const [failure] = failures.splice(failIndex, 1);
                res.writeHead(200, { "content-type": "application/json" });
                res.end(JSON.stringify({ ok: false, error_code: 400, description: failure.description }));
                return;
            }

            if (method === "getMe") {
                reply({ id: 999000111, is_bot: true, first_name: "Finmate Test", username: "finmate_test_bot" });
            } else if (method === "sendMessage") {
                messageId += 1;
                reply({ message_id: messageId, date: 0, chat: { id: body.chat_id, type: "private" }, text: body.text });
            } else {
                reply(true);
            }
        });
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

    return {
        apiRoot: `http://127.0.0.1:${server.address().port}`,
        calls,
        enqueue: (...updates) => queue.push(...updates),
        // Panggilan berikutnya ke `method` gagal sekali dengan error Telegram berisi `description`.
        failNext: (method, description) => failures.push({ method, description }),
        sent: () => calls.filter((call) => call.method === "sendMessage"),
        answered: () => calls.filter((call) => call.method === "answerCallbackQuery"),
        async close() {
            server.closeAllConnections?.();
            await new Promise((resolve) => server.close(resolve));
        },
    };
}

let updateCounter = 0;

export function privateMessage({ id = 111, text = "halo", from = {}, chat = {} } = {}) {
    updateCounter += 1;

    return {
        update_id: updateCounter,
        message: {
            message_id: updateCounter,
            date: 0,
            from: { id, is_bot: false, first_name: "Uji", ...from },
            chat: { id, type: "private", first_name: "Uji", ...chat },
            text,
            ...(text.startsWith("/") ? { entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0].length }] } : {}),
        },
    };
}

export function callbackUpdate({ id = 111, data = "menu:saldo", from = {}, chat = {} } = {}) {
    updateCounter += 1;

    return {
        update_id: updateCounter,
        callback_query: {
            id: `cb${updateCounter}`,
            chat_instance: "x",
            from: { id, is_bot: false, first_name: "Uji", ...from },
            data,
            message: {
                message_id: updateCounter,
                date: 0,
                chat: { id, type: "private", first_name: "Uji", ...chat },
                text: "Menu",
            },
        },
    };
}

// Kumpulan keluaran logger untuk pengujian.
export function captureOut() {
    const lines = [];
    const push = (...args) => lines.push(args.map(String).join(" "));

    return { out: { log: push, warn: push, error: push }, lines, text: () => lines.join("\n") };
}
