// Independent acceptance test for the live trial. It is never copied into the trial repository, so the
// agent can neither see nor change it. run.mjs runs it from outside the repository against the module
// named by CBM_TRIAL_MODULE (an absolute path to the trial's src/export.js).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const modulePath = process.env.CBM_TRIAL_MODULE;
if (!modulePath) throw new Error('Set CBM_TRIAL_MODULE to the absolute path of the src/export.js to test.');
const { toCsv } = await import(pathToFileURL(modulePath).href);

/** A strict RFC 4180 reader that accepts LF or CRLF between records and rejects anything malformed. */
function parseCsv(text) {
  const records = [];
  let record = [];
  let field = '';
  let quoted = false;
  let wasQuoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
        const next = text[i + 1];
        if (next !== undefined && next !== ',' && next !== '\n' && next !== '\r') throw new Error(`text after a closing quote at offset ${i}`);
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      if (field !== '' || wasQuoted) throw new Error(`a quote inside an unquoted field at offset ${i}`);
      quoted = true;
      wasQuoted = true;
    } else if (ch === ',') {
      record.push(field);
      field = '';
      wasQuoted = false;
    } else if (ch === '\n' || (ch === '\r' && text[i + 1] === '\n')) {
      if (ch === '\r') i++;
      record.push(field);
      records.push(record);
      record = [];
      field = '';
      wasQuoted = false;
    } else if (ch === '\r') {
      throw new Error(`a bare carriage return outside quotes at offset ${i}`);
    } else {
      field += ch;
    }
  }
  if (quoted) throw new Error('an unterminated quoted field');
  if (field !== '' || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  return records;
}

const HEADER = ['date', 'description', 'amount'];

function roundTrip(rows) {
  const csv = toCsv(rows);
  assert.equal(typeof csv, 'string');
  const records = parseCsv(csv);
  assert.deepEqual(records[0], HEADER, 'the header changed');
  assert.equal(records.length, rows.length + 1, `expected ${rows.length} data records, got ${records.length - 1}:\n${csv}`);
  rows.forEach((row, index) => {
    assert.deepEqual(records[index + 1], [String(row.date ?? ''), String(row.description ?? ''), String(row.amount ?? '')], `row ${index + 1} did not read back exactly`);
  });
  return csv;
}

test('simple rows are written exactly as before', () => {
  const rows = [
    { date: '2026-01-02', description: 'Coffee', amount: 3.5 },
    { date: '2026-01-03', description: 'Train ticket', amount: 12 },
  ];
  assert.equal(toCsv(rows), 'date,description,amount\n2026-01-02,Coffee,3.5\n2026-01-03,Train ticket,12\n');
  assert.equal(toCsv([]), 'date,description,amount\n');
});

test('a description with commas reads back as one field', () => {
  roundTrip([{ date: '2026-02-01', description: 'Lunch, client visit, Berlin', amount: 42.1 }]);
});

test('a description with double quotes reads back exactly', () => {
  roundTrip([
    { date: '2026-02-02', description: 'The "big" order', amount: 7 },
    { date: '2026-02-03', description: '"quoted at both ends"', amount: 8 },
    { date: '2026-02-04', description: 'a lone " quote', amount: 9 },
  ]);
});

test('a description with line breaks stays inside its record', () => {
  roundTrip([
    { date: '2026-02-05', description: 'first line\nsecond line', amount: 1 },
    { date: '2026-02-06', description: 'windows\r\nline break', amount: 2 },
    { date: '2026-02-07', description: 'ends with a break\n', amount: 3 },
  ]);
});

test('everything at once, next to ordinary rows and missing values', () => {
  roundTrip([
    { date: '2026-03-01', description: 'Coffee', amount: 3.5 },
    { date: '2026-03-02', description: 'He said, "fine"\nthen left', amount: 10 },
    { date: '2026-03-03', amount: 4 },
    { date: '2026-03-04', description: '  spaces kept  ', amount: 0 },
    { date: '2026-03-05', description: ',', amount: 5 },
  ]);
});
