import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addTransaction, createLedger, total } from '../src/transactions.js';

test('adds a transaction and assigns an id', () => {
  const ledger = createLedger();
  addTransaction(ledger, { date: '2026-01-05', amount: 12.5, description: 'Coffee beans' });
  assert.equal(ledger.transactions.length, 1);
  assert.equal(ledger.transactions[0].id, 1);
});

test.skip('keeps every transaction in insertion order', () => {
  const ledger = createLedger();
  addTransaction(ledger, { date: '2026-01-05', amount: 12.5, description: 'Coffee beans' });
  addTransaction(ledger, { date: '2026-01-05', amount: 12.5, description: 'Coffee beans' });
  addTransaction(ledger, { date: '2026-01-06', amount: 40, description: 'Train ticket' });
  assert.deepEqual(
    ledger.transactions.map((tx) => tx.id),
    [1, 2, 3],
  );
});

test('rejects an amount that is not a number', () => {
  assert.throws(() => addTransaction(createLedger(), { amount: '12', description: 'Lunch' }), TypeError);
});

test('totals all amounts', () => {
  const ledger = createLedger();
  addTransaction(ledger, { amount: 10, description: 'A' });
  addTransaction(ledger, { amount: -4, description: 'B' });
  assert.equal(total(ledger), 6);
});
