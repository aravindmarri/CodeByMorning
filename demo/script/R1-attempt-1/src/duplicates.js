export function findDuplicates(ledger) {
  const groups = new Map();
  for (const tx of ledger.transactions) {
    const key = `${tx.date}|${tx.amount}|${tx.description}`;
    groups.set(key, [...(groups.get(key) ?? []), tx]);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}
