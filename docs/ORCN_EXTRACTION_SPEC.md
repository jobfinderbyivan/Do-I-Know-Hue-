# TASK: Exhaustively Extract the Official Register of Color Names (ORCN)

## Objective

Retrieve ALL publicly accessible registered color entries from the Official Register of Color Names:

https://www.color-registry.org/

The primary target is the complete database of named colors, which currently reports approximately 6,838 entries.

I want the actual complete collection, not a sample, summary, selection, or manually compiled list.

For EVERY registered color, retrieve its:

1. Exact official registered name.
2. Exact HEX color code.
3. RGB values (red, green, blue).
4. Individual color entry URL, if available.
5. Color family classification.
6. Any additional color attributes or metadata publicly supplied by the register.

Preserve the original spelling, capitalization, punctuation, and wording.

## SOURCE PRIORITY

Use these official pages as your starting points:

Main website:
https://www.color-registry.org/

Alphabetical index:
https://www.color-registry.org/list/colors-by-name

Color search:
https://www.color-registry.org/color/

Color lists:
https://www.color-registry.org/list/

Color family listings:
https://www.color-registry.org/list/colors-by-colors

The website may expose additional individual color pages, family pages, pagination, or structured data.

Explore the website thoroughly before deciding that extraction is impossible.

## EXTRACTION PROCEDURE

### Step 1: Investigate the website

Inspect:

- The alphabetical index.
- Every available alphabetical section.
- All 13 color families.
- Any pagination or continuation links.
- Individual color entry pages.
- Page source and publicly exposed structured data.
- Publicly accessible JSON, XML, CSV, or other data endpoints, if present.

Look for a public API or machine-readable database.

If the website uses JavaScript to load its entries, investigate its publicly accessible network requests and data sources.

Do not assume that the search-engine indexed content represents the complete database.

### Step 2: Obtain every registered entry

Prefer the following methods, in order:

1. Official downloadable CSV, JSON, XML, or database export, if available.
2. Publicly accessible official API.
3. Complete alphabetical index extraction.
4. Complete color-family listing extraction.
5. Individual public color pages as a fallback.

If the alphabetical index is paginated, traverse every page.

If the website separates entries into families, retrieve all families and reconcile them.

Do not stop after retrieving the first page or first letter.

Do not infer missing entries from naming conventions.

Do not invent color names or HEX values.

Respect the website's terms, robots restrictions, access controls, and reasonable request limits. Do not bypass authentication, CAPTCHAs, paywalls, or other restrictions.

### Step 3: Extract the fields

Create one record for each registered color.

Use this schema:

{
  "official_name": "",
  "hex": "",
  "rgb": {
    "red": 0,
    "green": 0,
    "blue": 0
  },
  "color_family": "",
  "official_entry_url": "",
  "source_url": "",
  "source_verified": true
}

Only include additional fields when they are actually supported by the source.

Convert HEX to RGB mathematically when RGB is not explicitly supplied.

Preserve the original HEX code and casing as provided by the register.

### Step 4: Verify completeness

The website's current advertised entry count is approximately 6,838. This is a verification target, not permission to stop at that number if the register has changed.

Record the total count advertised by the website at the time of extraction.

Then calculate:

- Total records retrieved.
- Total records with official names.
- Total records with HEX values.
- Total records with RGB values.
- Total records with family classifications.
- Total unique HEX values.
- Total duplicate names.
- Total duplicate HEX values.
- Entries that could not be retrieved or verified.

Check whether the alphabetical index and the family listings produce matching collections.

Do not silently discard duplicate names or duplicate HEX values.

Keep the original records and identify duplicates separately.

If the number retrieved differs from the advertised total, investigate the discrepancy.

Do not claim the extraction is complete unless the records have been checked against the available official index and advertised count.

### Step 5: Produce downloadable files

Create these deliverables:

1. ORCN_All_Colors.csv
   - One row per registered color.
   - Include all extracted fields.

2. ORCN_All_Colors.json
   - Complete structured dataset.
   - Valid JSON.

3. ORCN_All_Colors.xlsx
   - Spreadsheet with sortable columns.
   - One worksheet for all colors.
   - Additional worksheets for the 13 color families.
   - A separate duplicates and validation worksheet.

4. ORCN_Extraction_Report.md
   - Explain the extraction method.
   - State the extraction date.
   - Give the official advertised count.
   - Give the actual retrieved count.
   - Report missing, duplicate, and unverifiable entries.
   - Include source links.
   - Explain any limitations.

### Step 6: Final quality control

Before delivering:

- Validate all HEX values.
- Verify RGB conversions.
- Check that no pages or alphabetical sections were skipped.
- Check that no entries were accidentally truncated.
- Check that every record has an identifiable source.
- Confirm that all exported files contain the same underlying collection.

Do not fabricate missing records to reach the expected count.

## IMPORTANT EXECUTION INSTRUCTIONS

Use Claude Code and Python where useful.

You may use HTTP requests, HTML parsing, browser automation, or other appropriate public-data extraction techniques.

If a downloadable source file or API is available, prefer it over manually copying website content.

If direct extraction fails, explain precisely where it failed and try the next available public retrieval method.

Do not give me a list of links and tell me to finish the extraction myself.

Actually perform the extraction and generate the files.

## FINAL RESPONSE

Report:

1. Whether complete extraction succeeded.
2. The advertised number of colors.
3. The actual number of records retrieved.
4. The number of unique HEX values.
5. Any missing or inaccessible records.
6. Links to all generated files.
7. The official source pages used.

Be transparent about anything that could not be verified.

The primary objective is maximum completeness and accuracy, not speed.