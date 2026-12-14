// Antrean per pengguna (Stage 3D). Telegraf memproses update dalam satu batch secara bersamaan;
// tanpa antrean, dua tekanan tombol beruntun (mis. Konfirmasi lalu Batalkan) bisa saling mendahului.
// Berlaku di satu proses bot saja; integritas saldo tetap dijaga oleh penguncian di service backend.

export function createUserLock() {
    const tails = new Map();

    return function withLock(key, task) {
        const run = (tails.get(key) ?? Promise.resolve()).then(task);
        const tail = run.then(
            () => {},
            () => {}
        );

        tails.set(key, tail);
        tail.then(() => {
            if (tails.get(key) === tail) {
                tails.delete(key);
            }
        });

        return run;
    };
}
