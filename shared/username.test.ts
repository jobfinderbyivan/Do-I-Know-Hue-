import { describe, expect, it } from 'vitest';
import { BLOCKED_SUBSTRINGS, BLOCKED_WHOLE_WORDS, normalizeUsername, RESERVED_USERNAMES, validateUsername } from './username';

const ok = (s: string) => validateUsername(s).ok;
const code = (s: string) => validateUsername(s).code;

describe('normalizeUsername', () => {
  it('applies NFKC, trims, and builds a lower-case key while keeping the display case', () => {
    expect(normalizeUsername('  AnnA  ')).toEqual({ display: 'AnnA', key: 'anna' });
    expect(normalizeUsername('\uff21\uff4e\uff4e\uff41')).toEqual({ display: 'Anna', key: 'anna' }); // full-width letters
    expect(normalizeUsername('Cafe\u0301').display).toBe('Caf\u00e9'); // composed form
  });
  it('gives the same key for names that differ only by case', () => {
    expect(validateUsername('Anna').key).toBe(validateUsername('aNNa').key);
  });
});

describe('format rules', () => {
  it('accepts ordinary names, digits, underscore and hyphen', () => {
    for (const n of ['Anna', 'bob99', 'color_knower', 'hue-hunter', '123', 'a1b', 'A'.repeat(20), 'x_y-z']) expect(ok(n), n).toBe(true);
  });
  it('length is 3 to 20 characters', () => {
    expect(code('ab')).toBe('too-short');
    expect(code('')).toBe('too-short');
    expect(code('   ')).toBe('too-short');
    expect(code('a'.repeat(21))).toBe('too-long');
    expect(ok('abc')).toBe(true);
  });
  it('allows only ASCII letters, digits, underscore and hyphen (no look-alike scripts, spaces, emoji)', () => {
    for (const n of ['J\u00fcrgen', '\u0430dmin_x', 'has space', 'emoji\u{1F600}', 'dot.name', 'at@sign', 'zero\u200bwidth']) expect(code(n), n).toBe('bad-chars');
  });
  it('must start with a letter or digit', () => {
    expect(code('_abc')).toBe('bad-start');
    expect(code('-abc')).toBe('bad-start');
  });
  it('no two separators in a row', () => {
    for (const n of ['a__b', 'a--b', 'a_-b', 'a-_b']) expect(code(n), n).toBe('double-separator');
    expect(ok('a_b-c')).toBe(true);
  });
  it('trims before judging', () => {
    expect(ok('  Anna  ')).toBe(true);
  });
});

describe('reserved names', () => {
  it('refuses every reserved word, in any case', () => {
    for (const r of RESERVED_USERNAMES.filter((x) => x.length >= 3)) {
      expect(code(r), r).toBe('reserved');
      expect(code(r.toUpperCase()), r).toBe('reserved');
    }
  });
  it('catches digits for letters, separators, trailing digits and full-width forms', () => {
    for (const n of ['adm1n', 'Adm1n', 'a_d_m_i_n', 'a-d-m-i-n', 'admin2', 'admin123', 'cl4ude', 'Claude_', '\uff41\uff44\uff4d\uff49\uff4e', 'anthr0pic', 'hueknew', 'Hu3Kn3w']) {
      expect(code(n), n).toBe('reserved');
    }
  });
  it('still allows names that merely contain a reserved word', () => {
    for (const n of ['admiral', 'claudette', 'supporter', 'systematic', 'rootbeer']) expect(ok(n), n).toBe(true);
  });
});

describe('profanity and slur screen (a heuristic)', () => {
  it('blocks every listed substring, plain and disguised', () => {
    for (const w of BLOCKED_SUBSTRINGS) {
      const plain = w.length <= 20 ? w : w.slice(0, 20);
      expect(code(plain), plain).toBe('blocked');
      expect(code(`x_${plain}`), `x_${plain}`).toBe('blocked');
      expect(code(`${plain}99`), `${plain}99`).toBe('blocked');
    }
  });
  it('blocks every listed whole word, including leet and separated spellings, but only as a whole word', () => {
    for (const w of BLOCKED_WHOLE_WORDS.filter((x) => x.length >= 3)) {
      expect(code(w), w).toBe('blocked');
      expect(code(`${w}_fan`), w).toBe('blocked');
    }
    expect(code('sh1t')).toBe('blocked');
    expect(code('f_u_c_k')).toBe('blocked');
    expect(code('a55')).toBe('blocked');
    expect(code('d1ck')).toBe('blocked');
    expect(code('ThE-f-u-c-k')).toBe('blocked');
  });
  it('does not block innocent names that contain a short listed word (the Scunthorpe problem)', () => {
    for (const n of ['grape', 'class_act', 'Hancock', 'Dickens', 'cumulus', 'bass', 'assistant', 'Scunthorpe', 'sextant', 'Essex', 'title', 'raccoon', 'papaki']) expect(ok(n), n).toBe(true);
  });
});
