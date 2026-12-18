function key(tx) {
  return `${tx.date}|${tx.amount}|${String(tx.description).trim().toLowerCase()}`;
}

/**
 * Groups of transactions that share a date, an amount and a description
 * (ignoring case and surrounding spaces). The ledger itself is not changed.
 */
export function findDuplicates(ledger) {
  const groups = new Map();
  for (const tx of ledger.transactions) {
    const k = key(tx);
    groups.set(k, [...(groups.get(k) ?? []), tx]);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}
