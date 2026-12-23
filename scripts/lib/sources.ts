/**
 * Readers for the two deck sources: the vendored color-name-list CSV and the register extraction JSON.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseCsvRows } from './csv';
import { isHex6 } from './oklab';
import type { ColorNameListProvenance } from './attribution';
import type { OrcnFile, OrcnRecord } from '../register/types';

export interface SourceRow {
  name: string;
  /** '#rrggbb' as in the file. */
  hex: string;
  /** The third column "good name" is 'x' (the curated "Best of" flag). */
  good: boolean;
}

export interface ColorNameListSource {
  rows: SourceRow[];
  provenance: ColorNameListProvenance;
  licenseText: string;
}

/** Read the vendored, pinned color-name-list files. Fails loudly on a changed header, a short row or a bad hex. */
export function readColorNameList(root: string): ColorNameListSource {
  const dir = join(root, 'data/source/color-name-list');
  const parsed = parseCsvRows(readFileSync(join(dir, 'colornames.csv'), 'utf8'));
  const header = parsed[0]?.fields.join(',');
  if (header !== 'name,hex,good name') throw new Error(`colornames.csv: unexpected header ${JSON.stringify(header)}`);
  const rows: SourceRow[] = parsed.slice(1).map((r) => {
    if (r.fields.length !== 3) throw new Error(`colornames.csv line ${r.line}: expected 3 columns, got ${r.fields.length}`);
    const [name, hex, good] = r.fields as [string, string, string];
    if (!isHex6(hex) || !hex.startsWith('#')) throw new Error(`colornames.csv line ${r.line}: bad hex ${JSON.stringify(hex)}`);
    return { name, hex, good: good === 'x' };
  });
  const provenance = JSON.parse(readFileSync(join(dir, 'PROVENANCE.json'), 'utf8')) as ColorNameListProvenance;
  const licenseText = readFileSync(join(dir, 'LICENSE'), 'utf8');
  return { rows, provenance, licenseText };
}

export interface RegisterInput {
  /** Records exactly as in the file. */
  records: OrcnRecord[];
  meta: Partial<OrcnFile['meta']>;
}

/** Read ORCN_All_Colors.json: an object `{ meta, records }` or a bare array of records. */
export function readRegisterFile(path: string): RegisterInput {
  const data = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  if (Array.isArray(data)) return { records: data as OrcnRecord[], meta: {} };
  const obj = data as { meta?: OrcnFile['meta']; records?: OrcnRecord[] };
  if (!obj || !Array.isArray(obj.records)) throw new Error(`${path}: expected an array of records or an object with a "records" array`);
  return { records: obj.records, meta: obj.meta ?? {} };
}
