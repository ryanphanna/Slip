// Receipts as a CSV file for spreadsheets (RYN-864). No imports, so
// csv.test.js can run it with `node --test`.

export const CSV_COLUMNS = [
  ['Date', (r) => r.date],
  ['Merchant', (r) => r.merchant],
  // Transfer and Income show here; they are never counted as spending.
  ['Category', (r) => r.category],
  ['Sub-category', (r) => r.subCategory],
  ['Type', (r) => (r.type === 'refund' ? 'Refund' : 'Purchase')],
  ['Total', (r) => r.total],
  ['Currency', (r) => r.currency || 'CAD'],
  ['Tax', (r) => r.tax],
  // Slip stores no payment method; the card or account comes from a matched statement line.
  ['Card or account', (r) => r.statement?.account],
  ['Flagged', (r) => (r.flagged ? 'Yes' : 'No')],
  ['Notes', (r) => r.explanation?.text],
  ['ID', (r) => r.id],
];

// One field: quoted when it holds a comma, quote or line break, with quotes
// doubled. Text starting like a formula gets a leading ' so a spreadsheet
// shows it instead of running it.
export function csvField(value) {
  if (value == null) return '';
  const text = typeof value === 'string' && /^[=+@\t]/.test(value) ? `'${value}` : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// The whole file, with a byte order mark so Excel reads it as UTF-8.
// `isFlagged` decides the Flagged column.
export function receiptsCsv(receipts, isFlagged = () => false) {
  const header = CSV_COLUMNS.map(([name]) => csvField(name)).join(',');
  const rows = receipts.map((receipt) => {
    const row = { ...receipt, flagged: isFlagged(receipt) };
    return CSV_COLUMNS.map(([, value]) => csvField(value(row))).join(',');
  });
  return `﻿${[header, ...rows].join('\r\n')}\r\n`;
}
