import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toCsv } from '../src/export.js';

test('writes a header and one line per row', () => {
  const csv = toCsv([
    { date: '2026-01-02', description: 'Coffee', amount: 3.5 },
    { date: '2026-01-03', description: 'Train ticket', amount: 12 },
  ]);
  assert.equal(csv, 'date,description,amount\n2026-01-02,Coffee,3.5\n2026-01-03,Train ticket,12\n');
});

test('writes a missing value as an empty field', () => {
  assert.equal(toCsv([{ date: '2026-01-04', amount: 1 }]), 'date,description,amount\n2026-01-04,,1\n');
});

test('an empty list is just the header', () => {
  assert.equal(toCsv([]), 'date,description,amount\n');
});

test('quotes a description that holds a comma', () => {
  assert.equal(toCsv([{ date: '2026-02-01', description: 'Lunch, client', amount: 5 }]), 'date,description,amount\n2026-02-01,"Lunch, client",5\n');
});

test('doubles double quotes inside a quoted description', () => {
  assert.equal(toCsv([{ date: '2026-02-02', description: 'The "big" order', amount: 7 }]), 'date,description,amount\n2026-02-02,"The ""big"" order",7\n');
});

test('keeps a line break inside a quoted description', () => {
  assert.equal(toCsv([{ date: '2026-02-05', description: 'first\nsecond', amount: 1 }]), 'date,description,amount\n2026-02-05,"first\nsecond",1\n');
});
