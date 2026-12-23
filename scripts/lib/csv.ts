/**
 * A small, strict RFC 4180 CSV parser (no dependency).
 *
 * WHY we do not split on commas: upstream's own build script uses a naive `split(',')`, which only works because no
 * name currently contains a comma or a quote (docs/research/data-and-ordering.md section 1). A new upstream commit
 * could add one, and the register source is unknown, so the pipeline uses a real parser and fails loudly on
 * malformed input instead of silently shifting columns.
 *
 * Supported: quoted fields, doubled quotes inside quotes, commas and line breaks inside quotes, LF, CRLF and CR
 * line endings, a leading byte-order mark, a missing final newline. Blank lines are skipped.
 */

export interface CsvRow {
  /** 1-based line number on which the row starts (for error messages). */
  line: number;
  fields: string[];
}

export class CsvError extends Error {
  constructor(message: string, readonly line: number) {
    super(`CSV line ${line}: ${message}`);
    this.name = 'CsvError';
  }
}

/** Parse CSV text into rows with line numbers. Throws CsvError on an unterminated or stray quote. */
export function parseCsvRows(input: string): CsvRow[] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: CsvRow[] = [];
  let fields: string[] = [];
  let field = '';
  let inQuotes = false;
  let fieldWasQuoted = false;
  let rowHadQuotedField = false;
  let line = 1;
  let rowLine = 1;
  let i = 0;

  const endField = (): void => {
    fields.push(field);
    field = '';
    fieldWasQuoted = false;
  };
  const endRow = (): void => {
    endField();
    const blank = fields.length === 1 && fields[0] === '' && !rowHadQuotedField;
    if (!blank) rows.push({ line: rowLine, fields });
    fields = [];
    rowHadQuotedField = false;
  };

  while (i < text.length) {
    const c = text[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        const next = text[i];
        if (next !== undefined && next !== ',' && next !== '\n' && next !== '\r') {
          throw new CsvError('unexpected character after closing quote', line);
        }
        continue;
      }
      if (c === '\n') line += 1;
      field += c;
      i += 1;
      continue;
    }
    if (c === '"') {
      if (field !== '') throw new CsvError('quote in the middle of an unquoted field', line);
      inQuotes = true;
      fieldWasQuoted = true;
      rowHadQuotedField = true;
      i += 1;
    } else if (c === ',') {
      endField();
      i += 1;
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      i += 1;
      endRow();
      line += 1;
      rowLine = line;
    } else {
      field += c;
      i += 1;
    }
  }
  if (inQuotes) throw new CsvError('unterminated quoted field', rowLine);
  if (field !== '' || fields.length > 0 || fieldWasQuoted) endRow();
  return rows;
}

/** Parse CSV text into plain string arrays. */
export function parseCsv(input: string): string[][] {
  return parseCsvRows(input).map((r) => r.fields);
}

/** Quote a value for CSV output only when needed (comma, quote, CR or LF). */
export function csvEscape(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Serialize rows to CSV text with LF line endings and a final newline. */
export function toCsv(rows: readonly (readonly string[])[]): string {
  return rows.map((r) => r.map(csvEscape).join(',')).join('\n') + '\n';
}
