import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { buildCorsOptions } from "./config/cors.js";
import prisma from "./config/database.js";

import apiRouter from "./routes/index.js";
import {
    notFoundHandler,
    errorHandler,
} from "./middleware/errorHandler.js";

import { jsonReplacer } from "./utils/serialize.js";

const app = express();

// Serialisasi BigInt dan Decimal untuk seluruh respons JSON
app.set("json replacer", jsonReplacer);

// Middleware
app.use(cors(buildCorsOptions(process.env)));
app.use(helmet());
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));

// halaman utama
app.get("/", (req, res) => {
    res.json({
        success: true,
        message: "Welcome to the API",
    });
});

// health check endpoint
app.get("/health", async (req, res) => {
    try {
        await prisma.$queryRaw`SELECT 1`;

        res.status(200).json({ 
            success: true, 
            message: "Database connection is healthy", 
            database: "connected", 
            timestamp: new Date().toISOString() });
    } catch (error) {
        console.error("Health check failed:", error);

        // Detail error (pesan Prisma, host, dll.) hanya dicatat di server, TIDAK dikirim ke klien.
        // Bentuk dan status (500) tetap; ditambah `code` agar seragam dengan format error API lain.
        res.status(500).json({
            success: false,
            code: "HEALTH_CHECK_FAILED",
            message: "Health check failed",
            database: "disconnected",
            timestamp: new Date().toISOString()
        });
    }
});

// API router
app.use("/api", apiRouter);

// notFoundHandler harus dipasang setelah semua route
app.use(notFoundHandler);

//global error handler harus dipasang paling akhir
app.use(errorHandler);

// Hanya mengekspor app. Server dijalankan oleh src/server.js (PORT dan BIND_HOST juga diatur di sana).
export default app;
