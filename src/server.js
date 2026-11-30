// Titik masuk untuk MENJALANKAN server (npm start / npm run dev).
// src/app.js hanya membangun aplikasi Express dan mengekspornya; satu-satunya tempat yang memanggil
// listen() adalah file ini, sehingga mengimpor app.js (mis. dari test) tidak membuka port apa pun.

import "dotenv/config";
import app from "./app.js";
import { resolveServerConfig, nonLoopbackWarning } from "./config/server.js";

const { port: PORT, host: HOST } = resolveServerConfig(process.env);

// Express 5 juga memanggil callback ini bila listen() GAGAL (mis. port sudah dipakai) dan mengirim
// errornya sebagai argumen. Tanpa pemeriksaan ini, kegagalan akan tampak seperti "Server is running".
app.listen(PORT, HOST, (error) => {
    if (error) {
        console.error(`Server gagal dijalankan di http://${HOST}:${PORT}: ${error.code ?? error.message}`);
        process.exit(1);
    }

    console.log(`Server is running on http://${HOST}:${PORT}`);

    const warning = nonLoopbackWarning(HOST);

    if (warning) {
        console.warn(warning);
    }
});
