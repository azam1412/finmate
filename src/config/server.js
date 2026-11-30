// Konfigurasi alamat server (Stage 2.3d, L5). FUNGSI MURNI: tidak membuka port, tidak membaca .env.
// Dipakai oleh src/server.js. Dipisahkan agar default dan peringatan keamanan bisa diuji tanpa
// benar-benar menjalankan server.

export const DEFAULT_PORT = 3000;

// Selama belum ada autentikasi, server hanya mendengarkan di komputer ini (loopback).
export const DEFAULT_HOST = "127.0.0.1";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

// Perilaku sama dengan sebelum dipisah: nilai kosong/tidak ada -> default.
export function resolveServerConfig(env = process.env) {
    const port = env.PORT || DEFAULT_PORT;
    const host = env.BIND_HOST || DEFAULT_HOST;

    return { port, host, isLoopback: LOOPBACK_HOSTS.has(host) };
}

// Teks peringatan bila server dapat diakses dari luar komputer ini; null bila aman (loopback).
export function nonLoopbackWarning(host) {
    if (LOOPBACK_HOSTS.has(host)) {
        return null;
    }

    return (
        `PERINGATAN: server dapat diakses dari luar komputer ini (BIND_HOST=${host}), ` +
        "padahal autentikasi belum tersedia. Jangan ekspos API ini ke jaringan publik."
    );
}
