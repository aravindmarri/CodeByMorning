export function createLedger() {
  return { transactions: [] };
}

export function addTransaction(ledger, tx) {
  if (typeof tx.amount !== 'number') {
    throw new TypeError('amount must be a number');
  }
  if (!tx.description) {
    throw new TypeError('description is required');
  }
  const duplicate = ledger.transactions.some(
    (other) => other.date === tx.date && other.amount === tx.amount && other.description === tx.description,
  );
  if (duplicate) {
    return ledger;
  }
  ledger.transactions.push({ ...tx, id: ledger.transactions.length + 1 });
  return ledger;
}

export function total(ledger) {
  return ledger.transactions.reduce((sum, tx) => sum + tx.amount, 0);
}
