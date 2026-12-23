/**
 * Build web/public/deck.json (docs/DECISIONS.md section 4).  Run:  npm run build:deck
 *
 *   --source provisional   (default) color-name-list "Best of", hygiene drops, thinning at 0.005 Oklab  -> kind "provisional"
 *   --source register      the register extraction (data/register/ORCN_All_Colors.json), every entry,
 *                          thinning OFF by default                                                      -> kind "register"
 *
 * Options: --input <json> (register), --out <path>, --thin <delta|off>, --license <text>, --attribution-file <path>.
 *
 * The build is deterministic: no clock, no randomness, fixed key order, so two runs give byte-identical output
 * (the sha256 printed at the end proves it). The ONLY place a date appears is manifest.source.retrievedAt, and that
 * comes from the source data (the pinned commit date, or the extraction date inside the register file).
 */

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import type { Deck } from '../shared/types';
import { UNVERIFIED_LICENSE, provisionalAttribution, unverifiedRegisterAttribution, type ChangesMade } from './lib/attribution';
import { buildCards, makeDeck, serializeDeck, type BuildOutput, type Candidate } from './lib/deck';
import { applyHygieneDrops, loadHygieneFile, wordlistHits, DROP_CATEGORIES } from './lib/hygiene';
import { isHex6 } from './lib/oklab';
import { readColorNameList, readRegisterFile } from './lib/sources';
import { nameKey, wrapText } from './lib/text';
import { THIN_DELTA } from './lib/vocab';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

export interface BuildResult {
  deck: Deck;
  /** The exact bytes written to deck.json. */
  json: string;
  sha256: string;
  built: BuildOutput;
  /** Human-readable facts for the log (counts, skipped records, warnings). */
  log: string[];
  /** Loud warnings (register terms unverified, etc.). The CLI prints them prominently. */
  warnings: string[];
}

const sha256 = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

/** Provisional deck: color-name-list at the pinned commit. `thinDelta` is overridable for experiments. */
export function buildProvisionalDeck(root: string = ROOT, thinDelta: number | null = THIN_DELTA): BuildResult {
  const src = readColorNameList(root);
  const hygiene = loadHygieneFile(resolve(root, 'data/source/hygiene-drops.json'));
  const good = src.rows.filter((r) => r.good);
  const { kept, dropped, unmatched } = applyHygieneDrops(good, hygiene.drop);
  if (unmatched.length > 0) throw new Error(`hygiene-drops.json names not found among the "Best of" rows: ${unmatched.join(', ')}`);

  const built = buildCards({ corpusNames: src.rows.map((r) => r.name), candidates: kept, thinDelta });
  const changes: ChangesMade = { bestOfOnly: true, removed: dropped.length, thinned: thinDelta !== null };
  const deck = makeDeck(built.cards, {
    kind: 'provisional',
    source: { name: src.provenance.name, url: src.provenance.url, license: src.provenance.license, commit: src.provenance.commit, retrievedAt: src.provenance.commit_date },
    attribution: provisionalAttribution(src.provenance, src.licenseText, changes),
  });
  const json = serializeDeck(deck);
  const log = [
    `source: ${src.provenance.name} @ ${src.provenance.commit.slice(0, 10)} (${src.rows.length} rows, ${good.length} "Best of")`,
    `hygiene: dropped ${dropped.length} (${dropped.map((d) => d.name).join(', ')})`,
    `thinning at ${thinDelta ?? 'off'}: ${built.thinning.before} -> ${built.thinning.after}`,
  ];
  return { deck, json, sha256: sha256(json), built, log, warnings: [] };
}

export interface RegisterBuildOptions {
  input: string;
  /** Oklab thinning distance, or null for none (the default: the user wants every entry). */
  thinDelta?: number | null;
  license?: string;
  /** Replacement attribution text (for example the register's own required wording). */
  attribution?: string;
}

/** Register deck: every extracted entry, same tiering, ordering and family pipeline. Never fabricates records. */
export function buildRegisterDeck(root: string, opts: RegisterBuildOptions): BuildResult {
  const { records, meta } = readRegisterFile(resolve(root, opts.input));
  const hygiene = loadHygieneFile(resolve(root, 'data/source/hygiene-drops.json'));
  const log: string[] = [];
  const warnings: string[] = [];

  // 1. Usable records: a non-empty name and a well-formed #rrggbb. Everything else is counted, never invented.
  const usable: Candidate[] = [];
  let noName = 0;
  let badHex = 0;
  for (const r of records) {
    const name = r.official_name?.trim() ?? '';
    if (name === '') noName += 1;
    else if (typeof r.hex !== 'string' || !isHex6(r.hex)) badHex += 1;
    else usable.push({ name, hex: r.hex, good: true });
  }
  log.push(`register file: ${records.length} records; ${usable.length} usable; ${noName} without a name and ${badHex} without a valid hex were skipped`);
  if (usable.length === 0) throw new Error('the register file has no usable records (a name and a valid #rrggbb are required)');

  // 2. Exact duplicates (same name, same color) would be two identical cards: keep the first, count the rest.
  const seen = new Set<string>();
  const unique: Candidate[] = [];
  for (const c of usable) {
    const k = `${nameKey(c.name)}|${c.hex.replace('#', '').toLowerCase()}`;
    if (!seen.has(k)) {
      seen.add(k);
      unique.push(c);
    }
  }
  log.push(`exact duplicates (same name and hex) collapsed: ${usable.length - unique.length}`);
  const nameCounts = new Map<string, number>();
  for (const c of unique) nameCounts.set(nameKey(c.name), (nameCounts.get(nameKey(c.name)) ?? 0) + 1);
  const dupNames = [...nameCounts.values()].filter((n) => n > 1).length;
  if (dupNames > 0) warnings.push(`${dupNames} names appear more than once with different colors; both cards are kept (see the extraction report).`);

  // 3. Hygiene: only names on the editable list are dropped; heuristic hits are reported for human review.
  const { kept, dropped } = applyHygieneDrops(unique, hygiene.drop);
  log.push(`hygiene drop list: removed ${dropped.length}${dropped.length ? ` (${dropped.map((d) => d.name).join(', ')})` : ''}`);
  const suspicious = kept.filter((c) => {
    const hits = wordlistHits(c.name);
    return DROP_CATEGORIES.some((cat) => (hits[cat]?.length ?? 0) > 0);
  });
  if (suspicious.length > 0) warnings.push(`${suspicious.length} register names match the slur/vulgar word list and were KEPT (review, then add to data/source/hygiene-drops.json): ${suspicious.slice(0, 20).map((c) => c.name).join(', ')}`);

  // 4. Build. Thinning defaults to OFF; log what thinning at 0.005 would have removed.
  const thinDelta = opts.thinDelta === undefined ? null : opts.thinDelta;
  const built = buildCards({ corpusNames: records.map((r) => r.official_name ?? '').filter(Boolean), candidates: kept, thinDelta, reportThinDelta: THIN_DELTA });
  if (built.thinning.wouldDropAt) log.push(`thinning is OFF; thinning at ${THIN_DELTA} Oklab would have dropped ${built.thinning.wouldDropAt.count} of ${built.thinning.before} entries`);
  else log.push(`thinning at ${thinDelta}: ${built.thinning.before} -> ${built.thinning.after}`);
  if (built.missingBasics.length > 0) warnings.push(`basics not found in the register under their usual names: ${built.missingBasics.join(', ')} (tier T0 is incomplete)`);

  // 5. Manifest. Reuse terms are UNVERIFIED unless a human passes --license.
  const license = opts.license ?? UNVERIFIED_LICENSE;
  if (license.startsWith('UNVERIFIED')) {
    warnings.unshift(
      'THE REGISTER TERMS ARE NOT VERIFIED AS PERMITTING REUSE. manifest.source.license says UNVERIFIED. Do not publish this deck until a human has read the register terms (see data/register/probe.json and ORCN_Extraction_Report.md) and re-run with --license "<verified license>" and --attribution-file <path>.',
    );
  }
  const baseUrl = meta.baseUrl ?? '';
  const retrievedAt = meta.extractedAt ?? '';
  if (retrievedAt === '') warnings.push('the register file has no meta.extractedAt; manifest.source.retrievedAt is empty');
  const changes: ChangesMade = { removed: dropped.length, thinned: thinDelta !== null };
  const host = baseUrl ? new URL(baseUrl).host : 'unknown host';
  const deck = makeDeck(built.cards, {
    kind: 'register',
    source: { name: `Color register at ${host}`, url: baseUrl, license, commit: '', retrievedAt },
    attribution: opts.attribution ?? unverifiedRegisterAttribution(baseUrl, retrievedAt, changes),
  });
  const json = serializeDeck(deck);
  return { deck, json, sha256: sha256(json), built, log, warnings };
}

/** A loud boxed message, wrapped to fit an 80-column terminal. */
function banner(lines: string[]): string {
  const bar = '!'.repeat(78);
  return [bar, ...lines.flatMap((l) => wrapText(l, 72).split('\n').map((w) => `!! ${w}`)), bar].join('\n');
}

function main(): void {
  const { values } = parseArgs({
    options: {
      source: { type: 'string', default: 'provisional' },
      input: { type: 'string', default: 'data/register/ORCN_All_Colors.json' },
      out: { type: 'string', default: 'web/public/deck.json' },
      thin: { type: 'string' },
      license: { type: 'string' },
      'attribution-file': { type: 'string' },
    },
    strict: true,
  });
  const parseThin = (v: string | undefined, fallback: number | null): number | null => {
    if (v === undefined) return fallback;
    if (v === 'off' || v === '0') return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Error(`--thin must be a non-negative number or "off", got ${v}`);
    return n === 0 ? null : n;
  };

  let result: BuildResult;
  if (values.source === 'provisional') result = buildProvisionalDeck(ROOT, parseThin(values.thin, THIN_DELTA));
  else if (values.source === 'register') {
    const attribution = values['attribution-file'] ? readFileSync(resolve(ROOT, values['attribution-file']), 'utf8').trim() : undefined;
    result = buildRegisterDeck(ROOT, {
      input: values.input,
      thinDelta: parseThin(values.thin, null),
      ...(values.license !== undefined ? { license: values.license } : {}),
      ...(attribution !== undefined ? { attribution } : {}),
    });
  } else throw new Error(`--source must be "provisional" or "register", got ${values.source}`);

  const out = resolve(ROOT, values.out);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, result.json, 'utf8');
  const { manifest } = result.deck;
  console.log(`deck: ${manifest.kind}, ${manifest.size} cards, deckId ${manifest.deckId}`);
  for (const l of result.log) console.log(`  ${l}`);
  console.log(`  tiers T0..T5: ${result.built.tierSizes.join(', ')}; score cuts: ${result.built.tierCuts.map((c) => c.toFixed(4)).join(', ')}`);
  console.log(`wrote ${out} (${Buffer.byteLength(result.json)} bytes, sha256 ${result.sha256})`);
  if (result.warnings.length > 0) console.error('\n' + banner(['WARNING', ...result.warnings]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (e) {
    const code = (e as { code?: string }).code;
    console.error(`error: ${code === 'ENOENT' ? `file not found (${(e as Error).message})` : (e as Error).message}`);
    process.exitCode = 1;
  }
}
