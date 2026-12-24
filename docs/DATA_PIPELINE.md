# Data pipeline: the deck and the register extractor

Owner of this document: the deck pipeline engineer. Authority: `docs/DECISIONS.md` section 4 (it wins over this file). Evidence for every ordering parameter: `docs/research/data-and-ordering.md`.

Labels used below. **VERIFIED** means a command or test was run and its output was seen. **NOT VERIFIED** means it could not be checked yet. **JUDGMENT** means a design choice, not evidence.

Abbreviations: CSV = comma-separated values. JSON = JavaScript Object Notation. HTML = HyperText Markup Language. robots.txt = the file in which a website tells crawlers what they may fetch. Oklab = a perceptually uniform color space (Ottosson, 2020). OKLCH = Oklab as Lightness, Chroma, Hue angle. MIT = the MIT software licence. UA = User-Agent header.

---

## 1. The two commands

| Command | What it does | Network |
|---|---|---|
| `npm run build:deck` | Builds `web/public/deck.json` (the provisional deck, 4,447 cards) from the vendored color-name-list data. | none |
| `npm run extract:register -- <actions>` | Probes, crawls, validates and reports on the color register website (final step). | the register host only |
| `npm run build:deck:register` | Builds `web/public/deck.json` from the extraction (`data/register/ORCN_All_Colors.json`). | none |

Run the tests for this area with `npx vitest run scripts` and the types with `npm run typecheck`.

---

## 2. The provisional deck pipeline (`scripts/build-deck.ts`)

```
data/source/color-name-list/colornames.csv   (32,004 rows, MIT, pinned commit)
  -> parse with a real CSV parser                          scripts/lib/csv.ts
  -> keep "good name" = x  (Best of, 5,000)
  -> hygiene drop list (Naked Noodle, Nipple)              data/source/hygiene-drops.json
  -> priority sort: basics, Best of, fewer words, shorter, alphabetical, then hex   scripts/lib/thinning.ts
  -> greedy perceptual thinning at 0.005 Oklab             4,998 -> 4,447
  -> Oklab / OKLCH, nearest neighbour inside the deck      scripts/lib/oklab.ts
  -> difficulty score S, tiers T0..T5                      scripts/lib/difficulty.ts
  -> 13-family classifier                                  scripts/lib/families.ts
  -> constrained interleave (no family within the previous 3 cards, window 60)   scripts/lib/ordering.ts
  -> ids, deckId, manifest, JSON                           scripts/lib/deck.ts
web/public/deck.json
```

Where each rule comes from:

- **Best of, hygiene, thinning at 0.005, the priority order:** research report sections 1.3 and 6. The numbers are CALCULATED there; this port reproduces them (section 2.2 below).
- **Score** `S = 0.20 length + 0.25 rarity + 0.20 anchor + 0.10 foreign + 0.25 distinct`, **tiers** (T0 = the 11 basics in the fixed order Red, Blue, Yellow, Green, Orange, Purple, Pink, Black, White, Brown, Grey; T1 = transparent names; T2 to T5 = quartiles of S over the rest): DECISIONS.md section 4 and research report section 2. Weights, word lists and cut points are JUDGMENT (no human response data exists). All word lists live in `scripts/lib/vocab.ts`.
- **Families:** research report section 3.1 (thresholds are JUDGMENT; 95% agreement with hand labels, in-sample).
- **Interleave:** DECISIONS.md section 4: the easiest remaining card whose family is not among the previous 3 cards, looking at most 60 cards ahead.

### 2.1 Output format and identifiers

`web/public/deck.json` is `{"manifest": {...}, "cards": [[id, name, hex, tier, fam], ...]}` as in DECISIONS.md section 4: the manifest on one line, then one card per line (small diffs, valid JSON, UTF-8 kept literally, no escapes).

- `id` = the lowercase `rrggbb`. Several cards with the same hex get `-2`, `-3`, ... **in order of NAME (code point), not in introduction order**, so a card keeps its id when the ordering changes. (After thinning, hex values are unique, so the provisional deck has no suffixes; a register deck without thinning may.)
- `deckId` = first 12 hex characters of the sha1 of the card ids joined by commas.
- `manifest.source.retrievedAt` for the provisional deck is the **commit date of the pinned snapshot** (`2026-11-19T04:27:22+00:00`), not the wall clock, so the output is byte-identical between runs.
- `manifest.attribution` is built from the vendored `LICENSE` file plus a "Changes made" paragraph derived from what the build actually did (it equals research report section 9.2 character for character; a test checks that).

### 2.2 What was verified (all VERIFIED, by running it)

- **Parity with the Python reference** (`data/reference/deckA.python.json`, test `scripts/build-deck.parity.test.ts`): the card sets are identical (0 only in the reference, 0 only in the port); **4,447 of 4,447 (100%) positions identical, 100% tier identical, 100% family identical.** The tier cut points equal the recorded ones to better than 1e-9. The test allows up to 0.5% difference (DECISIONS: investigate anything above that) to absorb last-bit floating-point differences between numpy and V8 on other platforms; at the time of writing there are none.
- Thinning counts from the research report are reproduced on the vendored data: Best of at 0.005 / 0.010 / 0.020 gives 4,449 / 3,323 / 1,653 cards and the full 32,004-name list at 0.005 gives 21,199.
- Tier sizes 11 / 79 / 1,089 / 1,089 / 1,089 / 1,090; the 13 family counts of the research table.
- Interleave: at most 0.5% of cards repeat a family seen in the previous 3 (the report measured 0.2%), longest same-family run at most 3.
- **Determinism:** two builds give byte-identical files; the CLI prints the sha256 of the output (see the command log in the hand-off report).
- 80-plus unit tests for the CSV parser, Oklab, thinning, tiers, basics-first, families, interleave, ids and manifest, the hygiene list (it equals what the word-list heuristic finds in Best of), and the attribution/notices text.

### 2.3 Editing the hygiene list

`data/source/hygiene-drops.json` is the only place names are removed by decision. Add `{ "name": "...", "reason": "..." }` under `drop`, then `npm run build:deck`. The build fails if a listed name is not found among the Best of rows (a typo would otherwise pass silently). The 48 "review" names of `data/reference/review_flags_bestof.tsv` are NOT dropped; a human should still read that list.

---

## 3. The register extractor

### 3.1 Files

| File | Role |
|---|---|
| `scripts/extract-register.ts` | command line: `--probe`, `--crawl`, `--validate`, `--report` |
| `scripts/register/http.ts` | the polite fetcher: the only code that talks to the site |
| `scripts/register/robots.ts` | robots.txt parser and matcher |
| `scripts/register/html.ts` | small tolerant HTML scanner (no dependency) |
| `scripts/register/parse.ts` | **all site-specific logic** (heuristics) |
| `scripts/register/probe.ts`, `crawl.ts`, `validate.ts`, `report.ts` | the four actions |
| `scripts/register/synthetic-site.ts` | a made-up site used by the tests |

Outputs go to `data/register/` (`cache/` and `crawl.log` are git-ignored): `probe.json`, `records.raw.json`, `crawl-summary.json`, `validation.json`, and the deliverables `ORCN_All_Colors.json`, `ORCN_All_Colors.csv`, `ORCN_Extraction_Report.md`.

### 3.2 Rules it follows (VERIFIED by tests against a synthetic site and a local server)

- **robots.txt first.** Every path is checked (longest-match, `Allow` wins ties, `*` and `$`). `Disallow` paths are never requested, also not as redirect targets. `Crawl-delay` is honoured.
- **At most 1 request per second, concurrency 1.** At least 1,000 ms between two requests; the floor cannot be lowered by an option (`--delay-ms` can only raise it).
- **Identifying User-Agent** `DoIKnowHueBot/0.1`, plus ` (+contact)` when the environment variable `REGISTER_CONTACT` is set.
- **429 and 503:** retried with exponential backoff (2 s, 4 s, ...), honouring `Retry-After` (seconds or date). A `Retry-After` over 15 minutes, or running out of retries, stops the run; the cache lets the next run resume.
- **Access controls stop the run (exit code 3) and are never bypassed:** 401, 403, a redirect to a login page, a CAPTCHA or bot-challenge page, a redirect to another site, or five server errors in a row. An unreachable host or a network policy that blocks it (for example a proxy answering 403) also stops it.
- **Resumable:** every answer worth keeping (any status below 500 except 429) is written to `data/register/cache/`. A re-run never fetches a page twice; `--offline` re-parses from the cache without any network; `--refresh` ignores it.
- **Progress** is printed and appended to `data/register/crawl.log`.
- **Gates:** `--crawl` refuses to start (exit code 4) unless a clean probe for the same host exists AND `--terms-reviewed` was passed, which asserts that a human read the site's terms and automated rate-limited access is allowed.
- **No new dependency.** Everything uses Node 22 built-ins.

### 3.3 What the probe reports (`--probe`)

Resolves the host (informational only, see below), fetches `/robots.txt`, `/`, `/color/`, `/list/`, `/list/colors-by-name`, `/list/colors-by-colors` and the sitemap (about 8 requests, 8 seconds), then up to 4 terms, licence or about pages it finds links to. `probe.json` records: status codes, content types, titles, the robots rules that apply to our paths and the crawl delay, links to terms/licence/API/export pages, advertised-count candidates with the surrounding text, pagination hints, JSON-LD types, candidate JSON endpoints, and excerpts of the terms pages with keyword hints (licence words, restriction words). The keyword hints only point a human to the right sentences; they are not a legal reading.

Verdicts other than `ok` (`unreachable`, `blocked`, `login-required`, `captcha`, `robots-disallowed`, `no-pages-found`) stop everything with exit code 2. The DNS lookup is informational: behind an HTTP proxy the local resolver may fail while requests work, so the HTTP answers decide.

### 3.4 How records are built (`--crawl`, `--validate`)

Order, following the user's spec: sitemap, the complete alphabetical index (every pagination link is followed, breadth first, capped at 400 listing pages by `--max-list-pages`), the family listings, then individual entry pages. `--entry-pages auto` (default) fetches the entry page of every entry whose listing did not show both name and hex, plus a 60-entry check sample; `all` fetches every entry (about 6,800 requests, roughly two hours at 1 request per second; use it for the final run if time allows); `missing` only fetches the incomplete ones.

Per record, fields come from the first heuristic that finds them (JSON-LD, then Open Graph and meta tags, then headings and visible text; hex from a "Hex" label, `data-hex` or inline background style, or any `#rrggbb`; rgb from `rgb(...)`, "RGB: r g b" or "R g B"; family from a "Family" label or a link to a family listing; other label/value pairs from definition lists and two-column tables go to `extra`). The heuristic used is stored per field (`evidence`), and each record gets `confidence` high, medium or low. Nothing is invented: a missing field stays empty.

`--validate` never discards a record. It checks every hex as `#rrggbb` (letter case kept as shown), converts hex to rgb mathematically when the register shows none (`rgb_source` says which) and compares when it does, finds duplicate names (case-insensitive) and duplicate hex values and lists them separately, flags names that repeat suspiciously often (a site title picked up by mistake), and computes: records retrieved, with names, with hex, with valid hex, with rgb, with family, unique hex, duplicate names, duplicate hex, unretrievable, verified. It compares the retrieved count with the advertised count and reconciles the alphabetical index, the family listings and the sitemap. It says **complete only if every check is clean**; with no advertised count it says it cannot confirm.

`source_verified` is true only for a record read from its own entry page that is well-formed, not low-confidence, and consistent with any listing that also showed it. In `auto` mode records seen only in listings are therefore `source_verified = false` (reason `index-only`); that is expected, not an error.

`ORCN_All_Colors.json` is `{ "meta": {...}, "records": [...] }` (a wrapper around the spec's per-record schema, so the extraction date, advertised count and `termsVerifiedForReuse: false` travel with the data). `build-deck.ts` also accepts a bare array of records.

`ORCN_All_Colors.xlsx` is **not generated**: no spreadsheet library is installed and none was added. The CSV opens in Excel; the report says so.

---

## 4. Running the final register import, step by step

Prerequisite: the register owner's WRITTEN permission, saved as a file (draft request: `docs/REGISTER_PERMISSION_REQUEST.md`). Network access alone is not enough. Every `--probe` or `--crawl` command below needs `--written-permission <file>`; without it the tool exits with code 5 (REFUSED) and sends no request. The gate only checks that a file larger than 20 bytes exists, so it is an honor-system check: never create a file to get past it; the file must be the owner's actual reply. Everything below uses only the permitted host.

0. **Choose the host.** The user's prompt says `color-register.org`; the attached spec says `color-registry.org` (and `www.`). They are different domains. The default is `https://color-register.org`; use `--base-url https://www.color-registry.org` for the other. If the network goes through a proxy, prefix commands with `NODE_USE_ENV_PROXY=1` (and `NODE_EXTRA_CA_CERTS=/root/.ccr/ca-bundle.crt` when the proxy re-signs TLS). Optionally `REGISTER_CONTACT=you@example.org` so the site owner can reach you.
1. **Probe.** `npm run extract:register -- --probe --written-permission <file>`. If it stops (exit code 2), do NOT work around it; report the verdict and ask for the host to be allowed or for permission from the site owner.
2. **Read `data/register/probe.json` and the site's terms yourself.** Look at: robots rules and delay; any export or API endpoint in `dataEndpoints` (an official export is better than crawling, but this tool does not convert exports: if one exists, convert it to the `ORCN_All_Colors.json` format by hand or ask for a converter); the advertised count and the text around it; the terms pages. Silence in the terms is not permission.
3. **Trial crawl.** `npm run extract:register -- --crawl --terms-reviewed --written-permission <file> --limit 40`. Open `data/register/records.raw.json` and a few files under `data/register/cache/`. Check that names, hex values and families are read correctly and `confidence` is high. If not, adjust the heuristics or patterns in `scripts/register/parse.ts` (or pass `--entry-pattern` and `--list-pattern`) and re-parse without any network: `npm run extract:register -- --crawl --offline`.
4. **Full crawl.** `npm run extract:register -- --crawl --terms-reviewed --written-permission <file>` (add `--entry-pages all` for maximum verification). It can be stopped and resumed at any time. Exit code 3 means an access control, rate limit or outage stopped it; read the message, fix the cause, run it again.
5. **Validate and report.** Read the advertised number on the site yourself, then `npm run extract:register -- --validate --report --advertised <number>`. Read `data/register/ORCN_Extraction_Report.md`: advertised versus retrieved, missing, duplicates, unverified, reconciliation. Investigate any difference. Do not claim completeness unless the report says YES.
6. **Decide the licence.** Only after a human confirms reuse in the app is allowed: write the register's required attribution into a text file (for example `data/register/ATTRIBUTION.txt`) and build with `npm run build:deck:register -- --license "<verified licence>" --attribution-file data/register/ATTRIBUTION.txt`. Without `--license` the manifest says `UNVERIFIED: see report` and the build prints a loud warning; do not publish such a deck.
7. **Check the deck.** The build prints counts: usable records, duplicates collapsed, hygiene drops, the number of entries thinning at 0.005 would have dropped (thinning is OFF by default for the register), tier sizes, missing basics. Run `npx vitest run scripts` and `npm run typecheck`. Review any names the word-list flagged and add them to `data/source/hygiene-drops.json` if needed.
8. **Notices.** Add the register's attribution to `THIRD_PARTY_NOTICES.md` and the Credits screen. Use the word "official" in the product only if the register's publisher is identifiable and allows it (DECISIONS.md section 4).
9. Commit `data/register/` (not `cache/`) and `web/public/deck.json`.

---

## 5. What is verified and what is not

| Claim | Status |
|---|---|
| Provisional pipeline equals the Python reference (100% of positions, tiers, families; card set identical) | VERIFIED |
| Output is deterministic (byte-identical, sha256 equal on repeated builds) | VERIFIED |
| Politeness, abort and resume rules of the fetcher | VERIFIED against a synthetic in-memory site and a local HTTP server (real `fetch`, real redirects, real 429 and 403); a probe of the local server took 7.5 s for 8 requests |
| Parser logic (JSON-LD, labels, meta fallbacks, ambiguity, listings, pagination, sitemap) | VERIFIED on **synthetic** fixtures only. This proves the logic, **not** that it matches the real site |
| Probe, crawl, validate, report and the register deck build work together | VERIFIED end to end on the synthetic site |
| The register host exists, resolves, answers, and which of the two domains is right | `color-register.org` answers (container network policy blocked it on 2026-11-28 and allowed it by 2026-12-23). Its Terms forbid robots and copying without written permission, so the extractor refuses to run against it without `--written-permission <file>` (section 4 of docs/DECISIONS.md). |
| The register's robots.txt, terms, licence, publisher | NOT VERIFIED |
| The real HTML structure, whether entry pages and family listings exist as assumed, the advertised count, pagination style | NOT VERIFIED |
| That Node's `fetch` works through the session proxy for the register host | NOT VERIFIED (needs `NODE_USE_ENV_PROXY=1`; untested) |
| Whether reuse of the register data in the app is legally allowed | NOT VERIFIED; the manifest says UNVERIFIED |
| Time for a full crawl | CALCULATED: robots.txt asks for a 5 second crawl delay, so about 6,864 entries at 5 seconds is about 9.5 hours (and it needs written permission first) |

## 6. Deviations from DECISIONS.md and the task text (none change behaviour required by DECISIONS.md)

- `manifest.source.retrievedAt` (provisional) is the pinned commit date, for determinism.
- Id suffix order for equal hex is by name, for stability (DECISIONS.md only says "stable when name and hex are unchanged").
- `ORCN_All_Colors.json` has a `{meta, records}` wrapper; the per-record schema is the spec's plus `rgb_source`, `confidence` and an optional `extra`.
- `--crawl` has two gates the task did not list (a clean probe, `--terms-reviewed`), to enforce the "read the terms first" gate of research report section 9.1.
- The register deck collapses exact duplicates (same name and same hex) into one card; other duplicates are kept and reported.
