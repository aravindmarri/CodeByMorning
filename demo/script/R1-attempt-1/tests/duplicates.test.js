import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findDuplicates } from '../src/duplicates.js';

test('finds transactions with the same date, amount and description', () => {
  const ledger = {
    transactions: [
      { id: 1, date: '2026-01-05', amount: 12.5, description: 'Coffee beans' },
      { id: 2, date: '2026-01-05', amount: 12.5, description: 'Coffee beans' },
      { id: 3, date: '2026-01-06', amount: 40, description: 'Train ticket' },
    ],
  };
  assert.deepEqual(
    findDuplicates(ledger).map((group) => group.map((tx) => tx.id)),
    [[1, 2]],
  );
});
