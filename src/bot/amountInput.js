// Membaca nominal yang diketik pengguna (Stage 3D). Fungsi murni.
//
// Diterima: "25000", "25.000", "1.250.000,50", "Rp 25.000". Titik = pemisah ribuan, koma = desimal.
// Bentuk yang ambigu ("25.50", "25,000", "1e3", "25rb") ditolak, tidak ditebak.
// Tidak memakai Number/float. Batas mengikuti DECIMAL(15,2); service backend tetap memvalidasi ulang.

const AMOUNT_PATTERN = /^(?:rp\.?\s*)?(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?$/i;
const MAX_INTEGER_DIGITS = 13;

/**
 * @returns { value: "25000" | "25000.50" } atau { error: "EMPTY" | "NOT_POSITIVE" | "FORMAT" | "TOO_LARGE" }
 */
export function parseAmountInput(input) {
    const text = typeof input === "string" ? input.trim() : "";

    if (text === "") {
        return { error: "EMPTY" };
    }

    if (/^(?:rp\.?\s*)?-/i.test(text)) {
        return { error: "NOT_POSITIVE" };
    }

    const match = AMOUNT_PATTERN.exec(text);

    if (!match) {
        return { error: "FORMAT" };
    }

    const whole = match[1].replaceAll(".", "").replace(/^0+(?=\d)/, "");
    const fraction = match[2] ?? "";

    if (whole.length > MAX_INTEGER_DIGITS) {
        return { error: "TOO_LARGE" };
    }

    if (/^0$/.test(whole) && /^0*$/.test(fraction)) {
        return { error: "NOT_POSITIVE" };
    }

    return { value: fraction ? `${whole}.${fraction}` : whole };
}
