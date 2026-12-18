function field(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(ledger) {
  const rows = [['id', 'date', 'amount', 'description']];
  for (const tx of ledger.transactions) {
    rows.push([tx.id, tx.date, tx.amount, tx.description]);
  }
  return `${rows.map((row) => row.map(field).join(',')).join('\n')}\n`;
}
