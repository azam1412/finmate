import { Prisma } from "@prisma/client";
import AppError from "../utils/AppError.js";

// Error body parser (express.json / express.urlencoded, body-parser 2.x + raw-body 3.x) yang memang
// kesalahan request. Pesan di bawah ditetapkan di sini; pesan asli library tidak ditampilkan.
// Tipe yang sengaja TIDAK ada di sini: stream.not.readable, stream.encoding.set (status 500 = bug internal).
const BODY_PARSER_REQUEST_ERRORS = {
    "encoding.unsupported": { status: 415, code: "UNSUPPORTED_MEDIA_TYPE", message: "Content-Encoding is not supported" },
    "charset.unsupported": { status: 415, code: "UNSUPPORTED_MEDIA_TYPE", message: "Charset is not supported" },
    "parameters.too.many": { status: 413, code: "PAYLOAD_TOO_LARGE", message: "Request body is too large" },
    "request.aborted": { status: 400, code: "BAD_REQUEST", message: "Request was aborted before it was fully received" },
    "request.size.invalid": { status: 400, code: "BAD_REQUEST", message: "Request body size does not match Content-Length" },
};

// Dipasang SETELAH semua route: menangani URL yang tidak ada.
export function notFoundHandler(req, res, next) {
    next(new AppError(404, "ROUTE_NOT_FOUND", `Route ${req.method} ${req.path} not found`));
}

// Dipasang paling akhir: semua error dari route/middleware berakhir di sini,
// sehingga format respon error selalu sama dan detail internal tidak bocor ke pengguna.
// Express mengenali error handler dari jumlah parameternya (harus 4).
export function errorHandler(err, req, res, next) {
    if (res.headersSent) {
        return next(err);
    }

    // 1. Error yang kita lempar sendiri (aman ditampilkan)
    if (err instanceof AppError) {
        return sendError(res, err.statusCode, err.code, err.message, err.details);
    }

    // 2. Body request bukan JSON yang valid, atau terlalu besar (dari express.json())
    if (err.type === "entity.parse.failed") {
        return sendError(res, 400, "INVALID_JSON", "Request body is not valid JSON");
    }

    if (err.type === "entity.too.large") {
        return sendError(res, 413, "PAYLOAD_TOO_LARGE", "Request body is too large");
    }

    // 2b. Kesalahan request lain dari body parser (Stage 2.3d, L1). Daftar putih berdasarkan `type`
    // DAN status asli error itu harus cocok, supaya error internal tidak berubah menjadi 4xx
    // (contoh: stream.not.readable dan stream.encoding.set tetap 500 karena itu bug, bukan salah klien).
    const parserError = BODY_PARSER_REQUEST_ERRORS[err.type];

    if (parserError && Object.hasOwn(BODY_PARSER_REQUEST_ERRORS, err.type) && err.status === parserError.status) {
        return sendError(res, parserError.status, parserError.code, parserError.message);
    }

    // 3. Error database yang sudah dikenal. Pesan aslinya TIDAK ditampilkan ke pengguna.
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
        if (err.code === "P2002") {
            return sendError(res, 409, "CONFLICT", "Resource already exists");
        }

        if (err.code === "P2025") {
            return sendError(res, 404, "NOT_FOUND", "Resource not found");
        }

        if (err.code === "P2028") {
            return sendError(res, 503, "DATABASE_BUSY", "Database is busy, please try again");
        }

        // P2034: transaksi database gagal karena konflik penulisan atau deadlock. Aman diulang.
        // Hanya kode ini yang dipetakan ke TRANSACTION_CONFLICT; error database lain tetap 500.
        if (err.code === "P2034") {
            res.set("Retry-After", "1");
            return sendError(
                res,
                503,
                "TRANSACTION_CONFLICT",
                "The request conflicted with another operation, please try again"
            );
        }
    }

    // 4. Selain itu dianggap bug: catat lengkap di server, tampilkan pesan umum ke pengguna.
    console.error("Unhandled error:", err);
    return sendError(res, 500, "INTERNAL_ERROR", "Internal server error");
}

function sendError(res, statusCode, code, message, details) {
    const body = { success: false, code, message };

    if (details !== undefined) {
        body.details = details;
    }

    return res.status(statusCode).json(body);
}
