// Run with `npm test` in web/ (node --test).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { csvField, receiptsCsv } from './csv.js';

test('plain fields stay as they are', () => {
  assert.equal(csvField('Loblaws'), 'Loblaws');
  assert.equal(csvField(12.5), '12.5');
  assert.equal(csvField(0), '0');
});

test('missing values are empty', () => {
  assert.equal(csvField(null), '');
  assert.equal(csvField(undefined), '');
});

test('commas, quotes and line breaks are quoted, with quotes doubled', () => {
  assert.equal(csvField('Tim Hortons, Union'), '"Tim Hortons, Union"');
  assert.equal(csvField('The "Good" Store'), '"The ""Good"" Store"');
  assert.equal(csvField('line one\nline two'), '"line one\nline two"');
  assert.equal(csvField('a\r\nb'), '"a\r\nb"');
});

test('text that looks like a formula is not run', () => {
  assert.equal(csvField('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvField('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvField(-4.5), '-4.5');
});

test('the file starts with a byte order mark and uses CRLF rows', () => {
  const csv = receiptsCsv([
    { id: 'r1', date: '2026-11-02', merchant: 'Café "Olé", Toronto', category: 'Takeout/Dining', subCategory: 'Coffee Shop', total: 4.5, tax: 0.52, currency: 'CAD', explanation: { text: 'with Sam\nand Jo' } },
    { id: 'r2', date: '2026-11-03', merchant: 'Payment to Amex', category: 'Transfer', total: 200, type: 'refund', statement: { account: 'Simplii Chequing' } },
  ], (r) => r.id === 'r2');
  assert.ok(csv.startsWith('﻿Date,Merchant,Category,Sub-category,Type,Total,Currency,Tax,Card or account,Flagged,Notes,ID\r\n'));
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines[1], '2026-11-02,"Café ""Olé"", Toronto",Takeout/Dining,Coffee Shop,Purchase,4.5,CAD,0.52,,No,"with Sam\nand Jo",r1');
  assert.equal(lines[2], '2026-11-03,Payment to Amex,Transfer,,Refund,200,CAD,,Simplii Chequing,Yes,,r2');
  assert.equal(lines[3], '');
});
