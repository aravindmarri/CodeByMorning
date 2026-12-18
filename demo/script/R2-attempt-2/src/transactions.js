export function createLedger() {
  return { transactions: [] };
}

export function addTransaction(ledger, tx) {
  if (typeof tx.amount !== 'number' || !Number.isFinite(tx.amount)) {
    throw new TypeError('amount must be a finite number');
  }
  if (!tx.description) {
    throw new TypeError('description is required');
  }
  ledger.transactions.push({ ...tx, id: ledger.transactions.length + 1 });
  return ledger;
}

export function total(ledger) {
  return ledger.transactions.reduce((sum, tx) => sum + tx.amount, 0);
}
