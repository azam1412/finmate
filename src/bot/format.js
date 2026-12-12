// Format tampilan untuk bot (Stage 3C). Fungsi murni, tanpa database dan tanpa Telegram.
// Semua keluaran berupa teks biasa (tanpa parse_mode), jadi karakter khusus tidak perlu di-escape.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

const TYPE_LABELS = { INCOME: "Pemasukan", EXPENSE: "Pengeluaran", TRANSFER: "Transfer" };
const STATUS_LABELS = { PENDING: "⏳ Menunggu", CONFIRMED: "✅ Terkonfirmasi", CANCELLED: "❌ Dibatalkan" };
const WALLET_TYPE_LABELS = { CASH: "Tunai", BANK: "Bank", EWALLET: "E-Wallet", SAVINGS: "Tabungan", OTHER: "Lainnya" };

const MAX_DESCRIPTION = 40;

// Nominal Decimal/string -> "Rp 1.250.000" (",50" hanya bila ada sen). Tanpa Number/float.
// Nilai yang tidak dikenali menghasilkan "Rp -" (tidak pernah menampilkan objek mentah).
export function formatRupiah(value) {
    const text =
        typeof value === "string"
            ? value.trim()
            : value !== null && typeof value === "object" && typeof value.toFixed === "function"
              ? value.toFixed(2)
              : "";
    const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(text);

    if (!match) {
        return "Rp -";
    }

    const [, sign, whole, rawFraction = ""] = match;
    const fraction = rawFraction.padEnd(2, "0");
    const grouped = whole.replace(/^0+(?=\d)/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    const isZero = /^0*$/.test(whole) && fraction === "00";

    return `${sign && !isZero ? "-" : ""}Rp ${grouped}${fraction === "00" ? "" : `,${fraction}`}`;
}

const dateFormatters = new Map();

// Tanggal dalam zona waktu tampilan, misalnya "12 Des 2026". Nama bulan ditulis sendiri supaya tidak
// bergantung pada data locale Node.
export function formatDate(value, timeZone) {
    if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
        return "-";
    }

    let formatter = dateFormatters.get(timeZone);

    if (!formatter) {
        formatter = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "numeric", day: "numeric" });
        dateFormatters.set(timeZone, formatter);
    }

    const parts = Object.fromEntries(formatter.formatToParts(value).map((part) => [part.type, part.value]));

    return `${Number(parts.day)} ${MONTHS[Number(parts.month) - 1]} ${parts.year}`;
}

export const walletTypeLabel = (type) => WALLET_TYPE_LABELS[type] ?? "Lainnya";

function shorten(text) {
    const clean = String(text ?? "").replace(/\s+/g, " ").trim();
    return clean.length > MAX_DESCRIPTION ? `${clean.slice(0, MAX_DESCRIPTION - 1)}…` : clean;
}

/**
 * @param wallets Array<{ name, type, balance }>  balance dari balance service (Decimal)
 */
export function formatBalances(wallets) {
    if (wallets.length === 0) {
        return "Belum ada dompet aktif. Dompet perlu dibuat dulu sebelum saldo bisa ditampilkan.";
    }

    const lines = wallets.map((w) => `• ${w.name} (${walletTypeLabel(w.type)})\n  ${formatRupiah(w.balance)}`);

    return `Saldo dompet\n\n${lines.join("\n\n")}`;
}

/**
 * Satu transaksi dari service query + label dompet/kategori.
 * @param tx          baris dari listTransactions
 * @param walletName  (id) => nama dompet atau undefined
 * @param categoryName (id) => nama kategori atau undefined
 */
export function formatTransaction(tx, { number, timeZone, walletName, categoryName, showStatus }) {
    const status = showStatus ? ` · ${STATUS_LABELS[tx.status] ?? tx.status}` : "";
    const head = `${number}. ${formatDate(tx.transactionDate, timeZone)} · ${TYPE_LABELS[tx.type] ?? tx.type}${status}`;

    const source = walletName(tx.walletId) ?? "Dompet tidak diketahui";
    const place =
        tx.type === "TRANSFER"
            ? `${source} → ${(tx.destinationWalletId !== null && tx.destinationWalletId !== undefined && walletName(tx.destinationWalletId)) || "Dompet tidak diketahui"}`
            : source;

    const details = [];

    if (tx.type !== "TRANSFER") {
        details.push(
            tx.categoryId !== null && tx.categoryId !== undefined
                ? (categoryName(tx.categoryId) ?? "Kategori tidak diketahui")
                : "Tanpa kategori"
        );
    }

    details.push(place);

    const description = tx.description ? shorten(tx.description) : "";
    const lines = [head, `   ${formatRupiah(tx.amount)}`, `   ${details.join(" · ")}`];

    if (description) {
        lines.push(`   “${description}”`);
    }

    return lines.join("\n");
}

export function formatTransactionPage({ title, emptyText, transactions, pagination, ...options }) {
    if (pagination.total === 0 || transactions.length === 0) {
        return emptyText;
    }

    const first = (pagination.page - 1) * pagination.limit;
    const items = transactions.map((tx, index) => formatTransaction(tx, { ...options, number: first + index + 1 }));

    return `${title} (halaman ${pagination.page}/${pagination.totalPages}, total ${pagination.total})\n\n${items.join("\n\n")}`;
}
