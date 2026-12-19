/** The columns of an expense export, in order. */
export const COLUMNS = ['date', 'description', 'amount'];

/** Quote a field when it holds a comma, a double quote or a line break (RFC 4180), doubling any quote inside. */
function field(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Turn expense rows into CSV text for spreadsheet import: a header line, then one line per row.
 * A missing value is written as an empty field.
 */
export function toCsv(rows) {
  const lines = [COLUMNS.join(',')];
  for (const row of rows) {
    lines.push(COLUMNS.map((column) => field(row[column])).join(','));
  }
  return `${lines.join('\n')}\n`;
}
