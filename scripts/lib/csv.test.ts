import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CsvError, csvEscape, parseCsv, parseCsvRows, toCsv } from './csv';
import { ROOT } from './test-support';

describe('parseCsv', () => {
  it('parses plain rows with LF line endings and a missing final newline', () => {
    expect(parseCsv('a,b,c\n1,2,3')).toEqual([['a', 'b', 'c'], ['1', '2', '3']]);
  });

  it('accepts CRLF and lone CR line endings', () => {
    expect(parseCsv('a,b\r\n1,2\r\n')).toEqual([['a', 'b'], ['1', '2']]);
    expect(parseCsv('a,b\r1,2\r')).toEqual([['a', 'b'], ['1', '2']]);
  });

  it('handles quoted fields with commas, doubled quotes and line breaks inside', () => {
    const rows = parseCsv('name,hex\n"Smith, John ""Jack""",#ffffff\n"two\nlines",#000000\n');
    expect(rows).toEqual([['name', 'hex'], ['Smith, John "Jack"', '#ffffff'], ['two\nlines', '#000000']]);
  });

  it('keeps empty fields, including a trailing empty field', () => {
    expect(parseCsv('a,,c\n1,2,\n')).toEqual([['a', '', 'c'], ['1', '2', '']]);
  });

  it('keeps an explicitly quoted empty field but skips blank lines', () => {
    expect(parseCsv('a\n\n""\n\nb\n')).toEqual([['a'], [''], ['b']]);
  });

  it('strips a leading byte-order mark', () => {
    expect(parseCsv('\uFEFFname,hex\nRed,#ff0000\n')[0]).toEqual(['name', 'hex']);
  });

  it('reports the starting line number of each row, counting embedded newlines', () => {
    const rows = parseCsvRows('h\n"a\nb"\nz\n');
    expect(rows.map((r) => r.line)).toEqual([1, 2, 4]);
  });

  it('throws a CsvError for an unterminated quote, a stray quote and text after a closing quote', () => {
    expect(() => parseCsv('a,"oops\n')).toThrow(CsvError);
    expect(() => parseCsv('ab"c,d\n')).toThrow(/quote in the middle/);
    expect(() => parseCsv('"ab"c,d\n')).toThrow(/after closing quote/);
  });

  it('round-trips through toCsv', () => {
    const rows = [['name', 'note'], ['A, B', 'say "hi"'], ['plain', 'two\nlines']];
    expect(parseCsv(toCsv(rows))).toEqual(rows);
    expect(csvEscape('plain')).toBe('plain');
  });

  it('parses the vendored color-name-list file: header plus 32,004 rows of exactly 3 columns', () => {
    const rows = parseCsv(readFileSync(`${ROOT}data/source/color-name-list/colornames.csv`, 'utf8'));
    expect(rows[0]).toEqual(['name', 'hex', 'good name']);
    expect(rows.length - 1).toBe(32004);
    expect(rows.every((r) => r.length === 3)).toBe(true);
    expect(rows.filter((r) => r[2] === 'x').length).toBe(5000);
  });
});
