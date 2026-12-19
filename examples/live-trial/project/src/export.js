/** The columns of an expense export, in order. */
export const COLUMNS = ['date', 'description', 'amount'];

/**
 * Turn expense rows into CSV text for spreadsheet import: a header line, then one line per row.
 * A missing value is written as an empty field.
 */
export function toCsv(rows) {
  const lines = [COLUMNS.join(',')];
  for (const row of rows) {
    lines.push(COLUMNS.map((column) => String(row[column] ?? '')).join(','));
  }
  return `${lines.join('\n')}\n`;
}
