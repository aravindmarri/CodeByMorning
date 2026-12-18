import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toCsv } from '../src/export.js';

const ledger = (description) => ({ transactions: [{ id: 1, date: '2026-01-05', amount: 12.5, description }] });

test('writes a header and one row per transaction', () => {
  assert.equal(toCsv(ledger('Coffee beans')), 'id,date,amount,description\n1,2026-01-05,12.5,Coffee beans\n');
});

test('quotes fields that contain a comma', () => {
  assert.match(toCsv(ledger('Beans, dark roast')), /"Beans, dark roast"/);
});

test('doubles quotes inside a quoted field', () => {
  assert.match(toCsv(ledger('The "good" beans')), /"The ""good"" beans"/);
});

test('quotes fields that contain a line break', () => {
  assert.match(toCsv(ledger('Beans\nsecond line')), /"Beans\nsecond line"/);
});
