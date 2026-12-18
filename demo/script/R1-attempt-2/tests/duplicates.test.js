import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findDuplicates } from '../src/duplicates.js';
import { addTransaction, createLedger } from '../src/transactions.js';

const ids = (groups) => groups.map((group) => group.map((tx) => tx.id));

test('finds transactions with the same date, amount and description', () => {
  const ledger = createLedger();
  addTransaction(ledger, { date: '2026-01-05', amount: 12.5, description: 'Coffee beans' });
  addTransaction(ledger, { date: '2026-01-05', amount: 12.5, description: 'Coffee beans' });
  addTransaction(ledger, { date: '2026-01-06', amount: 40, description: 'Train ticket' });
  assert.deepEqual(ids(findDuplicates(ledger)), [[1, 2]]);
});

test('ignores case and surrounding spaces in the description', () => {
  const ledger = createLedger();
  addTransaction(ledger, { date: '2026-01-05', amount: 12.5, description: 'Coffee beans' });
  addTransaction(ledger, { date: '2026-01-05', amount: 12.5, description: '  coffee BEANS ' });
  assert.deepEqual(ids(findDuplicates(ledger)), [[1, 2]]);
});

test('does not remove anything from the ledger', () => {
  const ledger = createLedger();
  addTransaction(ledger, { date: '2026-01-05', amount: 12.5, description: 'Coffee beans' });
  addTransaction(ledger, { date: '2026-01-05', amount: 12.5, description: 'Coffee beans' });
  findDuplicates(ledger);
  assert.equal(ledger.transactions.length, 2);
});
