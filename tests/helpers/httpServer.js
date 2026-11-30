// Pembantu pengujian HTTP (Stage 2.3a): menjalankan src/server.js sebagai proses anak
// pada port tertentu, lalu mengirim request ke sana.
// Setiap file tes memakai rentang port sendiri karena Node menjalankan file tes secara paralel:
//   foundation.test.js 3101-3104 | httpTransactionCreate 3201-3209 | httpSecurity 3211-3229

// Stage 2.3d: tes baru (httpHealth, httpBodyErrors) memakai startServerOnFreePort, yang memilih
// port kosong sendiri dan mengulang bila bentrok, jadi tidak memakai rentang port tetap.

import "dotenv/config";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
// Hanya fungsi murni (tanpa efek samping), supaya tes bebas-database juga bisa memakai helper ini.
import { assertSafeTestDatabaseUrl, deriveDevIdentity } from "./testDatabaseGuard.js";

const SERVER_PATH = fileURLToPath(new URL("../../src/server.js", import.meta.url));

// Server anak TIDAK BOLEH berjalan dengan database development. src/server.js (lewat app.js) memuat .env sendiri,
// jadi DATABASE_URL yang hilang akan membuat anak membaca URL development dari .env.
// Karena itu DATABASE_URL anak wajib ada dan wajib lolos aturan database test.
function assertSafeChildEnv(childEnv) {
    assertSafeTestDatabaseUrl(childEnv.DATABASE_URL, deriveDevIdentity(process.env), "DATABASE_URL server anak");
}

export function startServer(port, env = {}) {
    return new Promise((resolve, reject) => {
        const childEnv = { ...process.env, CORS_ORIGINS: "", PORT: String(port), ...env };

        // env: { X: undefined } berarti "hapus variabel ini"
        for (const [key, value] of Object.entries(childEnv)) {
            if (value === undefined) {
                delete childEnv[key];
            }
        }

        // Melempar di dalam executor Promise = startServer menolak (reject) sebelum proses anak dibuat.
        assertSafeChildEnv(childEnv);

        const child = spawn(process.execPath, [SERVER_PATH], {
            env: childEnv,
            stdio: ["ignore", "pipe", "pipe"],
        });

        let output = "";
        let settled = false;

        const timer = setTimeout(() => {
            child.kill();
            reject(new Error(`Server on port ${port} did not start in time`));
        }, 20000);

        child.stdout.on("data", (chunk) => {
            output += String(chunk);

            if (!settled && output.includes("Server is running")) {
                settled = true;
                clearTimeout(timer);
                resolve({
                    port,
                    child,
                    get output() {
                        return output;
                    },
                    base: `http://127.0.0.1:${port}`,
                    stop() {
                        child.removeAllListeners("exit");
                        child.kill();
                    },
                });
            }
        });

        child.stderr.on("data", (chunk) => {
            output += String(chunk);
        });

        child.on("exit", (code) => {
            if (!settled) {
                clearTimeout(timer);
                reject(new Error(`Server on port ${port} exited early with code ${code}: ${output}`));
            }
        });
    });
}

// Meminta port kosong ke sistem operasi (bind ke 127.0.0.1:0), lalu melepasnya.
export function findFreePort() {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.unref();
        probe.on("error", reject);
        probe.listen(0, "127.0.0.1", () => {
            const { port } = probe.address();
            probe.close(() => resolve(port));
        });
    });
}

// Seperti startServer, tetapi port dipilih otomatis. Bila port keburu dipakai proses lain
// (EADDRINUSE), mengulang dengan port baru; maksimal `attempts` kali. Kegagalan lain tidak diulang.
export async function startServerOnFreePort(env = {}, attempts = 3) {
    let lastError;

    for (let i = 0; i < attempts; i++) {
        const port = await findFreePort();

        try {
            return await startServer(port, env);
        } catch (error) {
            lastError = error;

            if (!String(error?.message).includes("EADDRINUSE")) {
                throw error;
            }
        }
    }

    throw lastError;
}

// Mengirim request dan mengembalikan { status, headers, text, json }.
// body: objek -> dikirim sebagai JSON; string -> dikirim apa adanya (untuk tes JSON rusak, dll).
export async function call(base, method, path, { body, headers = {}, json = true } = {}) {
    const finalHeaders = { ...headers };
    let payload;

    if (body !== undefined) {
        payload = typeof body === "string" ? body : JSON.stringify(body);

        if (json && !Object.keys(finalHeaders).some((k) => k.toLowerCase() === "content-type")) {
            finalHeaders["Content-Type"] = "application/json";
        }
    }

    const response = await fetch(`${base}${path}`, { method, headers: finalHeaders, body: payload });
    const text = await response.text();
    let parsed = null;

    try {
        parsed = JSON.parse(text);
    } catch {
        parsed = null;
    }

    return { status: response.status, headers: response.headers, text, json: parsed };
}
