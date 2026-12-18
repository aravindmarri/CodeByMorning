import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatTotal } from '../src/report.js';

test('formats a positive total with two decimals', () => {
  assert.equal(formatTotal(12.5), '12.50');
});

test('formats a negative total in parentheses', () => {
  assert.equal(formatTotal(-12.5), '(12.50)');
});
