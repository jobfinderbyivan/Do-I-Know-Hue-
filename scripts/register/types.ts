/**
 * Shared types of the register extractor (scripts/extract-register.ts) and of its consumer (scripts/build-deck.ts).
 * The record schema follows docs/ORCN_EXTRACTION_SPEC.md, Step 3.
 */

export interface Rgb {
  red: number;
  green: number;
  blue: number;
}

/** How sure the parser is about a record: 'high' = structured data or labelled fields agree, 'low' = a field is missing or ambiguous. */
export type Confidence = 'high' | 'medium' | 'low';

/** One final record in ORCN_All_Colors.json (spec schema, plus clearly labelled provenance fields). */
export interface OrcnRecord {
  /** Exact name as shown by the register (case, spelling and punctuation preserved). '' when none was found. */
  official_name: string;
  /** Exact hex as shown by the register, including its letter case. '' when none was found. */
  hex: string;
  /** Explicit RGB from the register, else converted from hex; null when neither is possible. */
  rgb: Rgb | null;
  /** Family as the register labels it ('' when the register supplies none). */
  color_family: string;
  official_entry_url: string;
  source_url: string;
  /** True only when name and hex were read from the register's own pages, are well-formed and agree wherever two pages gave them. */
  source_verified: boolean;
  /** Provenance of the rgb values. */
  rgb_source: 'register' | 'derived-from-hex' | 'none';
  confidence: Confidence;
  /** Other attributes the register publishes for the color (label to value). Present only when the page supplied some. */
  extra?: Record<string, string>;
}

export interface OrcnFileMeta {
  schema: 1;
  /** ISO timestamp of the validate step that produced the file (not of each fetch). */
  extractedAt: string;
  baseUrl: string;
  advertisedCount: number | null;
  advertisedCountSource: string | null;
  recordCount: number;
  /** A human read the register's terms and confirmed that REUSE of the data in the app is allowed. The extractor never sets this to true. */
  termsVerifiedForReuse: boolean;
  note: string;
}

export interface OrcnFile {
  meta: OrcnFileMeta;
  records: OrcnRecord[];
}
