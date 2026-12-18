import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addTransaction, createLedger } from '../src/transactions.js';

const add = (amount) => () => addTransaction(createLedger(), { amount, description: 'Test' });

test('rejects NaN', () => {
  assert.throws(add(Number.NaN), TypeError);
});

test('rejects Infinity', () => {
  assert.throws(add(Number.POSITIVE_INFINITY), TypeError);
});

test('rejects negative Infinity', () => {
  assert.throws(add(Number.NEGATIVE_INFINITY), TypeError);
});
