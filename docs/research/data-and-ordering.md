# Color data and difficulty-ordering analysis for the "Do I Know Hue" rebuild

Analyst: color data and difficulty-ordering role. Dataset analysed: `color-name-list` by meodai, commit `f889f531210c04a62d2bc5394315ab203ee960c2` (2026-11-19), cloned read-only at <scratchpad>/ext/color-names. The upstream repository page is https://github.com/meodai/color-names (the `git clone` of it succeeded in this session; the page itself was not opened in a browser).

**Label convention.** Every number or claim is tagged **CALCULATED** (I ran code, method shown, scripts re-runnable), **CITED** (a source I actually opened or saw, named with its path or URL), or **INFERENCE** (my judgment or an extrapolation; not evidence).

**Abbreviations, spelled out once.** Oklab = a perceptually uniform color space published by Björn Ottosson in 2020; ΔE_OK or "OKLab distance" = straight-line distance between two colors in Oklab (1.0 is roughly black to white). OKLCH = Oklab expressed as Lightness, Chroma, Hue-angle. JND = just noticeable difference. CSS = Cascading Style Sheets. JSON = JavaScript Object Notation. CSV = comma-separated values. MIT = the Massachusetts Institute of Technology software licence. UTF-8 = the 8-bit Unicode text encoding. gzip = a common lossless compressor (level 9 = strongest). hex = hexadecimal color code such as `#ff0000`. nn = nearest neighbour. T0 to T5 = difficulty tiers 0 to 5.

All scripts use Python 3 in isolated mode (`python3 -I`) with numpy only. No script from the third-party repository was executed; I read `scripts/build.js`, `scripts/lib.js`, `tests/*.js`, `README.md`, `LICENSE`, `CONTRIBUTING.md` and `package.json` first. To reproduce every number below run <scratchpad>/research/data/run_all.sh (about 2 minutes).

---

## 0. Bottom line

1. **No natural subset lands in 6,000 to 7,000 names (CALCULATED).** The honest options are Best of = 5,000, Short = 3,099 (a subset of Best of), the full list = 32,004, one-word names = 5,638, Best of plus all one-word names = 9,262. The user's "6,000+" and the register's "6,838" cannot be matched without contriving a cut. The build should display the real card count from the data and not hard-code "6,000+".
2. **The dataset is extremely dense in color space (CALCULATED).** In the 5,000-card Best of deck the median nearest-neighbour distance is only 0.0092 OKLab and 91.1% of cards have another card closer than 0.02 (the JND used by CSS). Even the 11 basics have lookalikes: `Red #ff0000` vs `Left on Red #ff0303` is 0.0009 apart; `Green #00ff00` vs `Venom Dart #01ff01` is 0.0002. A "very easy first" deck needs perceptual thinning and a distractor distance floor, or many questions are unanswerable by sight.
3. **Recommended default deck: "Deck A" = 4,447 cards (CALCULATED pipeline, JUDGMENT parameters):** Best of (5,000), minus 2 hygiene drops, then greedy thinning so no two kept cards are closer than 0.005 OKLab (the strictness threshold upstream itself uses in `tests/primary-distance.test.js`).
4. **Basics-first must be an explicit rule (CALCULATED).** The 11 basics are not the lowest-scoring cards under any reasonable score (for example 196 non-basic cards score easier than Yellow). Hard-code the first 11 as Red, Blue, Yellow, Green, Orange, Purple, Pink, Black, White, Brown, Grey.
5. **Six tiers (CALCULATED):** T0 = 11 basics, T1 = 79 "transparent" names such as Light Pink, Olive, Mint, T2 to T5 = quartiles of the difficulty score, 1,089, 1,089, 1,089, 1,090 cards.
6. **The tiers beyond T1 are soft (CALCULATED).** Under 500 random re-weightings of the score, only 59.7% of cards (median) stay in the same tier, 95.1% stay within one tier. There is no human response data to fit the weights, so treat T2 to T5 as a smooth ramp, not hard boundaries.
7. **Introduction order rule (CALCULATED):** easiest-first within a tier but never repeating a color family seen in the previous 3 cards (look-ahead window 60). Only 0.2% of cards still share a family with the 3 before, and the mean rank shift from pure easiest-first is 2.4 places. Strict round-robin by family is worse (a 70-card same-family tail, mean shift 163.8).
8. **Distractor floor = 0.04 OKLab (2 x the 0.02 JND; the 2x is JUDGMENT).** Distance bands get nearer each tier: T0 at least 0.15, T1 at least 0.12 (different family), T2 0.08 to 0.25, T3 0.06 to 0.16, T4 0.045 to 0.11, T5 0.04 to 0.07. In 1,690 sampled questions (all T0, all T1, 400 each of T2 to T5) every question could be filled without widening any band.
9. **Choices: 3 for the first 15 cards, then 4 (JUDGMENT).** Chance accuracy 33.3% then 25.0%. For leaderboard integrity, a random clicker with 4 choices needs on average 84 attempts per card to get 3 correct in a row if a wrong answer resets progress (CALCULATED, simulation agrees).
10. **Data hygiene is light for Best of (CALCULATED):** 0 case-insensitive duplicate names; 2 clear drops (Naked Noodle, Nipple); 1 false positive of my wordlist (Van Dyke Brown, a painter); 48 names to eyeball; 62 names with unusual characters; payload is small (see item 11).
11. **The whole deck ships in the app bundle (CALCULATED).** Best of 5,000 cards as minified JSON `[name, hex]`: 132,583 bytes raw, 50,730 bytes gzip. Deck A with tier and family precomputed: 131,444 bytes raw, 53,317 bytes gzip. Even the full 32,004-card list is 863,055 bytes raw, 303,173 bytes gzip.
12. **Data source:** the "Official Register of Color Names" at color-registry.org is unverified (blocked from here, two web searches found nothing). The build session must probe it and check robots rules and terms; otherwise use `color-name-list` (MIT, attribution required, draft text in Section 9).

---

## 1. Dataset facts and how "Best of" and "Short" are defined

Script: <scratchpad>/research/data/00_load_check.py and <scratchpad>/research/data/01_subsets.py. Output: <scratchpad>/research/data/out_01_subsets.txt.

- **CALCULATED:** `src/colornames.csv` has 32,004 data rows, header `name,hex,good name`; third column is `x` or empty (5,000 `x`); every hex matches `#rrggbb` lowercase; 32,004 unique names and 32,004 unique hex values; no name contains a comma or a quote (so upstream's naive `split(',')` parser and my real CSV parser agree on all rows); no byte-order mark; no Windows line endings; 708,053 bytes.
- **CITED, definition of Best of:** `scripts/build.js` filters on `val[bestOfKey]` with `bestOfKey = 'good name'`. `README.md` calls it "A hand-picked subset of especially playful, evocative, or well-crafted names, chosen by human curators". `CONTRIBUTING.md` says contributors must not set the flag; "this is exclusively done by maintainers".
- **CITED, definition of Short (exact upstream code, <scratchpad>/ext/color-names/scripts/build.js lines 15-16 and 51-67):** `const maxShortNameLength = 12;` and the filter `val[bestOfKey] && val.name.length < maxShortNameLength + 1`. The one-word test `val.name.split(" ").length === 1` is commented out. So **Short = Best of AND name length at most 12 characters**, even though the README says "typically one word or very short phrases". Of the 3,099 Short names, 1,357 are one word (CALCULATED).
- JavaScript `String.length` counts UTF-16 code units; no name has an astral-plane character, so Python `len` gives identical results (CALCULATED).

### 1.1 Subset sizes (task 1)

| Subset | Size | Basis |
|---|---|---|
| Full list | 32,004 | CALCULATED |
| Best of (`good name` = x) | 5,000 | CALCULATED |
| Short (upstream definition) | 3,099 | CALCULATED |
| Union of Best of and Short | 5,000 (Short is entirely inside Best of) | CALCULATED |
| Intersection of Best of and Short | 3,099 | CALCULATED |

Because Short is a subset of Best of, the "union" and Best of are the same 5,000 cards. The payload task's "(b) the union subset" is therefore identical to (a); Section 8 adds Deck A, Short and the full list so there is a genuinely different second row.

### 1.2 Does any natural subset land near 6,000 to 7,000?

**CALCULATED, no.** I scanned natural definitions without tuning:

| Natural definition | Size | In 6,000 to 7,000? |
|---|---|---|
| Best of | 5,000 | no (closest curated option) |
| Short (upstream) | 3,099 | no |
| One-word names (whole list) | 5,638 | no (closest unfiltered option) |
| Best of plus all one-word names | 9,262 | no |
| Names at most 8 characters, any flag | 4,423 | no |
| Names at most 10 characters, any flag | 10,337 | no |
| Names at most 12 characters, any flag | 18,852 | no |
| Names of at most 2 words | 28,904 | no |
| Full list | 32,004 | no |

The perceptual thinning curve (Section 1.3) passes through 6,000 to 7,000 somewhere between a threshold of 0.010 (10,048 cards) and 0.015 (5,156 cards), but **I did not pick a threshold to land there**; no independent reason selects a value in that interval. **INFERENCE:** the user's "6,000+" most likely comes from the unverified register's advertised 6,838 and has no counterpart in this dataset.

### 1.3 Perceptual thinning curve (greedy)

Script: <scratchpad>/research/data/05a_thinning.py. A card is kept only if its OKLab distance to every already-kept card is at least delta. Priority order (JUDGMENT): the 11 basics, then Best of, then fewer words, then shorter name, then alphabetical.

| delta (OKLab) | Full list survivors | Of which Best of | Best of only survivors |
|---|---|---|---|
| 0 | 32,004 | 5,000 | 5,000 |
| 0.002 | 30,087 | 4,915 | 4,915 |
| **0.005** | 21,199 | 4,449 | **4,449** |
| 0.0075 | 14,542 | 3,899 | 3,899 |
| 0.010 | 10,048 | 3,323 | 3,323 |
| 0.015 | 5,156 | 2,358 | 2,358 |
| 0.020 (the JND) | 2,923 | 1,653 | 1,653 |
| 0.030 | 1,191 | 856 | 856 |

All CALCULATED. Reading: upstream's own "nearly identical" threshold is 0.005 (CITED: `THRESHOLD = 0.005` in <scratchpad>/ext/color-names/tests/primary-distance.test.js, applied only to 17 protected primary colors). Applying that same strictness to the whole Best of deck keeps 4,449 cards (4,447 after the 2 hygiene drops). **JUDGMENT:** this is the least aggressive thinning that has an independent justification.

---

## 2. Difficulty score and the "very, very easy first" ordering (task 2)

Scripts: <scratchpad>/research/data/common.py (my own hex to linear sRGB to Oklab conversion, using Ottosson's published matrices; they match the matrices in upstream's `tests/_utils/oklab.js`), <scratchpad>/research/data/deck.py (deck pipeline and score) and <scratchpad>/research/data/02_difficulty.py. Output: <scratchpad>/research/data/out_02_difficulty.txt.

### 2.1 Pipeline that produces the deck ("Deck A")

1. Start from Best of: 5,000 cards.
2. Hygiene drop: 2 cards (Naked Noodle, Nipple), leaving 4,998. (Section 7.)
3. Greedy perceptual thinning at delta 0.005 OKLab: 4,447 cards. **CALCULATED.**
4. Score, tier, order as below.

### 2.2 Difficulty score S (higher = harder; JUDGMENT weights)

S = 0.20 x length + 0.25 x rarity + 0.20 x anchor + 0.10 x foreign + 0.25 x distinct, each term in [0, 1].

| Term | Definition | Why |
|---|---|---|
| length | 0.5 x min((words - 1) / 3, 1) + 0.5 x clip((characters - 4) / 20, 0, 1) | Longer names are harder to recall. Words and characters are 0.96 rank-correlated (CALCULATED), so they are merged into one term. |
| rarity | 1 - log(1 + df) / log(1 + max df) for the **rarest** non-stopword word of the name, where df = number of names in the full 32,004-name list containing that word | Data-driven familiarity: "Blue" appears in thousands of names, "Paphiopedilum" in one. |
| anchor | 0 if the name contains one of the 11 basic color words, "gray", or one of 33 other common color words (violet, indigo, cyan, magenta, teal, turquoise, navy, gold, silver, lime, maroon, beige, lavender, coral, salmon, ivory, olive, tan, khaki, peach, mint, rose, cream, lemon, aqua, crimson, scarlet, amber, lilac, mauve, plum, charcoal, azure; word list is JUDGMENT), else 1 | A name that says its color is easier. |
| foreign | 1 if the name has any non-ASCII character (transliterations such as "Bái Sè White") | Accents and transliterations are harder to read and remember. |
| distinct | 1 - percentile rank of the card's nearest-neighbour OKLab distance within the deck | Isolated colors are easier to tell apart from other cards. |

I dropped a separate "in Best of" term because the deck is already all Best of (it would be constant). **If the build ever scores the full list, add 0.05 x (1 - good) and rescale.**

### 2.3 Tiers (6)

| Tier | Rule | Cards (CALCULATED) |
|---|---|---|
| T0 | The 11 basic color names, exactly: Red, Blue, Yellow, Green, Orange, Purple, Pink, Brown, Black, White, Grey | 11 |
| T1 | "Transparent" names: every word is a basic color word, a common color word (list above) or a modifier (light, dark, deep, bright, pale, dusty, soft, hot, baby, royal, sky, vivid, medium, pastel, forest, sea), with at least one color word. Examples: Olive, Mint, Light Pink, Dark Orange | 79 |
| T2 | First quartile of S among the remaining cards (S below 0.469) | 1,089 |
| T3 | S from 0.469 to 0.548 | 1,089 |
| T4 | S from 0.548 to 0.625 | 1,089 |
| T5 | S above 0.625 (max 0.919) | 1,090 |

Total 4,447. Mean nearest-neighbour distance falls with tier (T2 0.0161, T3 0.0141, T4 0.0105, T5 0.0073), meaning later tiers are denser, more look-alike regions (CALCULATED).

### 2.4 The first 40 cards in introduction order (CALCULATED)

Order rule: the 11 basics in a fixed order, then tier by tier, easiest S first, never repeating a family seen in the previous 3 cards (Section 3.3).

| # | Tier | Hex | Family | Name |
|---|---|---|---|---|
| 1 | T0 | #ff0000 | red | Red |
| 2 | T0 | #0000ff | blue | Blue |
| 3 | T0 | #ffff00 | yellow | Yellow |
| 4 | T0 | #00ff00 | green | Green |
| 5 | T0 | #ffa500 | orange | Orange |
| 6 | T0 | #800080 | purple | Purple |
| 7 | T0 | #ffc0cb | pink | Pink |
| 8 | T0 | #000000 | black | Black |
| 9 | T0 | #ffffff | white | White |
| 10 | T0 | #653700 | brown | Brown |
| 11 | T0 | #808080 | grey | Grey |
| 12 | T1 | #808010 | green | Olive |
| 13 | T1 | #b56edc | purple | Lavender |
| 14 | T1 | #ffb07c | orange | Peach |
| 15 | T1 | #06c2ac | teal | Turquoise |
| 16 | T1 | #3eb489 | green | Mint |
| 17 | T1 | #9a0eea | purple | Violet |
| 18 | T1 | #ff00ff | magenta | Magenta |
| 19 | T1 | #ff7f50 | orange | Coral |
| 20 | T1 | #aaff32 | green | Lime |
| 21 | T1 | #4b0082 | purple | Indigo |
| 22 | T1 | #040273 | blue | Deep Blue |
| 23 | T1 | #c65102 | orange | Dark Orange |
| 24 | T1 | #373e02 | green | Dark Olive |
| 25 | T1 | #e0b0ff | purple | Mauve |
| 26 | T1 | #007fff | blue | Azure |
| 27 | T1 | #ffd1df | pink | Light Pink |
| 28 | T1 | #76ff7b | green | Light Green |
| 29 | T1 | #35063e | purple | Dark Purple |
| 30 | T1 | #fb5ffc | magenta | Violet Pink |
| 31 | T1 | #a2bffe | blue | Pastel Blue |
| 32 | T1 | #77dd77 | green | Pastel Green |
| 33 | T1 | #66386a | purple | Plum |
| 34 | T1 | #984218 | brown | Hot Brown |
| 35 | T1 | #dea5a4 | red | Pastel Pink |
| 36 | T1 | #5e6354 | grey | Black Forest |
| 37 | T1 | #7851a9 | purple | Royal Lavender |
| 38 | T1 | #8d8b55 | brown | Green Olive |
| 39 | T1 | #f49ac2 | pink | Pastel Magenta |
| 40 | T1 | #ff4040 | red | Red Coral |

**Confirmed (CALCULATED): the 11 basics are the first 11 cards.** The complete deck in introduction order, as `[name, rrggbb, tier, familyIndex]`, is at <scratchpad>/research/data/export/deckA.json.

**Visible weaknesses of T1 (honest):** "Hot Brown", "Black Forest", "Green Olive" and "Pastel Pink" (classified red by hue) pass the transparent-name rule but are odd teaching cards; Pastel Pink's family label shows how soft the family classifier is for pale colors. **INFERENCE:** a human pass over the 79 T1 names (full list in `out_02_difficulty.txt`) is a 5-minute fix and worth doing before launch.

### 2.5 Why the basics need a hard rule, and why that order

- **CALCULATED:** the basics are not the lowest-scoring cards. Number of non-basic cards that score easier than each basic: Blue 0, Purple 0, Brown 0, Black 0, Orange 20, Green 54, White 66, Grey 99, Red 112, Pink 132, Yellow 196. (Script: <scratchpad>/research/data/02e_basics_rank_and_protected.py.) Reds, yellows and greens sit in crowded regions, so the nearest-neighbour term pushes them up. Hence T0 is an explicit rule.
- **Order of the 11:** the user named Red, Blue, Yellow, Green first (CITED from the request). After that the order Orange, Purple, Pink, Black, White, Brown, Grey is **JUDGMENT** (rainbow continuation, then the neutrals and earth tones). One supporting calculation: Grey has the lowest mean OKLab distance to the other 10 basics (0.346 vs 0.728 for Black, 0.528 Blue, 0.490 Green, 0.475 Yellow, 0.467 White, 0.443 Purple, 0.425 Brown, 0.407 Red, 0.388 Pink, 0.374 Orange), so Grey goes last. The closest basic pair is Pink and White at 0.151, so every first-11 question has distractors at least 0.151 away (Section 4).
- **Quirk to know about (CALCULATED, CITED hexes):** in this dataset several basic names do not carry their CSS-style hex values. Using the 17 protected targets from upstream's `tests/protected-targets.json`: `Green` is `#00ff00` here, while `#008000` is named "Hulk"; `Violet` is `#9a0eea`, while `#ee82ee` is "Mamie Pink"; `Brown` is `#653700`, while `#a52a2a` is "Harissa Red"; `Turquoise` is `#06c2ac` vs `#40e0d0`; `Beige` is `#e6daa6` vs `#f5f5dc`. For the easiest first cards this is fine (Green is a pure, unmistakable green), but it supports a badge wording that says "the names in this list" and not "the official colors".

### 2.6 Protecting the basics from lookalikes (CALCULATED)

Script: <scratchpad>/research/data/02d_basic_zone.py. In the un-thinned Best of deck, the number of non-basic cards within a radius of any of the 11 basics: 22 within 0.005, 46 within 0.01, 105 within 0.02, 192 within 0.03, 542 within 0.05. Closest to Red: Left on Red (0.0009), Marinara Red (0.002), Fire Engine (0.0021), Candy Apple Red (0.0022). Closest to Green: Venom Dart (0.0002), EGA Green (0.0009). **JUDGMENT:** thinning at 0.005 already removes the 22 cards inside 0.005; for the early game also keep the basics' immediate neighbours (within 0.03, 192 cards) away from the basics as options; this is automatic in the distractor design below, because T0 and T1 questions only accept options at least 0.15 and 0.12 away from the target.

### 2.7 How much do the (unfitted) weights matter? (CALCULATED)

Script: <scratchpad>/research/data/02c_sensitivity.py. T0 and T1 are rule-based and unaffected. For the 4,357 cards in T2 to T5:

| Perturbation | Spearman rank correlation with baseline S | Same tier | Within one tier |
|---|---|---|---|
| Drop length | 0.936 | 71.4% | 99.5% |
| Drop rarity | 0.952 | 74.9% | 99.9% |
| Drop anchor | 0.753 | 58.1% | 90.2% |
| Drop foreign | 0.990 | 96.1% | 99.7% |
| Drop distinct | 0.714 | 47.4% | 89.2% |
| 500 random weight vectors (median; 5th to 95th percentile) | 0.830 (0.496 to 0.968) | 59.7% (39.1% to 81.2%) | 95.1% (80.1% to 99.8%) |

The anchor and distinct terms carry the most information. **INFERENCE:** because no human recall data exist, the score is a reasoned prior; the build should log per-card accuracy and response time and re-tier from real data after launch.

---

## 3. Hue-family classifier and interleaving (task 3)

Scripts: <scratchpad>/research/data/families.py, <scratchpad>/research/data/03_families.py, <scratchpad>/research/data/03b_interleave_compare.py.

### 3.1 The 13 families and the deterministic rules (JUDGMENT thresholds)

Families: red, orange, yellow, green, teal, blue, purple, magenta, pink, brown, white, grey, black. Input: Oklab lightness L (0 to 1), chroma C, hue angle h in degrees. Rules are evaluated top to bottom, first match wins:

```
if C < 0.04:                      white if L >= 0.90; black if L <= 0.30; else grey
if L >= 0.95 and C < 0.06:        white
if L < 0.20  and C < 0.06:        black
if 35 <= h < 100:                              # warm hues
    if C < 0.13:
        orange if (L >= 0.80 and C >= 0.08 and h < 80)       # peach, apricot
        yellow if (L >= 0.90 and h >= 90 and C >= 0.06)      # pale yellow, cream
        else brown                                           # tan, khaki, beige, coffee
    elif h < 85: orange
    else: yellow if L >= 0.78 else brown                     # dark gold = bronze/brown
if 100 <= h < 122:
    yellow if L >= 0.80
    elif C < 0.13: green if h >= 108 else brown              # olive, khaki-green
    else yellow
if 122 <= h < 175: green
if 175 <= h < 215: teal
if 215 <= h < 285: blue
if 285 <= h < 345: magenta if (h >= 322 and C >= 0.20 and L >= 0.50) else purple
if h >= 345 or h < 35:
    pink if (L >= 0.78) or ((h >= 345 or h < 12) and C >= 0.20 and L >= 0.60)   # pastel pinks, hot pink, rose
    else red
```

### 3.2 Counts per family (CALCULATED)

| Family | Full list (32,004) | Best of (5,000) | Deck A (4,447) |
|---|---|---|---|
| red | 3,393 | 772 | 698 |
| orange | 1,301 | 290 | 265 |
| yellow | 1,422 | 337 | 276 |
| green | 2,876 | 540 | 501 |
| teal | 1,375 | 191 | 183 |
| blue | 2,825 | 463 | 455 |
| purple | 1,615 | 309 | 303 |
| magenta | 123 | 45 | 45 |
| pink | 645 | 169 | 152 |
| brown | 5,218 | 627 | 578 |
| white | 2,966 | 473 | 305 |
| grey | 7,977 | 682 | 591 |
| black | 268 | 102 | 95 |

**Accuracy check (CALCULATED against INFERENCE labels):** I hand-labelled 80 prototypical names (for example Scarlet = red, Teal = teal, Lavender = purple) before running the classifier; the classifier agrees on 76 of 80 (95.0%). The thresholds themselves were set by reading the Oklab lightness, chroma and hue of many of those same named colors (script <scratchpad>/research/data/02a_probe.py), so the check is **in-sample**, and the labels are my own judgment; treat 95% as an upper bound. The 4 misses are Chocolate (orange vs brown), and Ebony, Onyx, Midnight (black vs grey or blue). **Robustness (CALCULATED):** shifting every hue by plus or minus 5 degrees changes the family of about 5.9% of the full list and about 7.0% to 7.2% of Best of, so family labels near boundaries are soft; they only need to be good enough to spread colors out during introduction.

### 3.3 Interleaving the introductions (CALCULATED, with a correction to the premise)

The worry was "300 reds in a row". **Finding:** the score S does not depend on hue, so a plain easiest-first order is already hue-mixed (longest same-family run 4 over 4,447 cards). The real benefit of interleaving is guaranteeing contrast between consecutive cards. Four strategies compared on Deck A:

| Strategy | Longest same-family run | Cards sharing a family with one of the 3 before | Mean rank shift vs easiest-first (max) | Mean OKLab distance between consecutive cards |
|---|---|---|---|---|
| Pure easiest-first | 4 | 1,319 (29.7%) | 0 | 0.290 |
| Strict round-robin by family | 70 (the leftover family at the end of each tier) | 460 (10.3%) | 163.8 (961) | 0.306 |
| **Constrained: easiest card whose family is not among the previous 3** (look-ahead window 60) | **3** | **7 (0.2%)** | **2.4 (22)** | 0.298 |
| Proportional spread | 1 | 83 (1.9%) | 40.8 (351) | 0.299 |

**Recommendation (JUDGMENT backed by the table):** the constrained rule. It keeps the order almost exactly easiest-first (mean shift 2.4 places) while removing near-neighbor family repeats. Pseudocode:

```
order = [Red, Blue, Yellow, Green, Orange, Purple, Pink, Black, White, Brown, Grey]
for tier in 1..5:
    rest = cards of this tier sorted by (score ascending, name)
    while rest not empty:
        recent = families of the last 3 cards in order
        pick = first card among the first 60 of rest whose family is not in recent, else rest[0]
        append pick to order; remove it from rest
```

---

## 4. Distractor strategy for "show a color, pick its name" (task 4)

Scripts: <scratchpad>/research/data/04_distractors.py, <scratchpad>/research/data/04b_leak_and_chance.py, <scratchpad>/research/data/04c_floor_justification.py, <scratchpad>/research/data/04d_shared_token.py.

### 4.1 Nearest-neighbour distance distribution (justifies the thresholds) (CALCULATED)

| Deck | n | Percentiles of nearest-neighbour OKLab distance: 0 / 5 / 25 / 50 / 75 / 95 / 99 / 100 |
|---|---|---|
| Full list | 32,004 | 0.0001 / 0.0014 / 0.0029 / 0.0045 / 0.0068 / 0.012 / 0.0187 / 0.0615 |
| Best of, un-thinned | 5,000 | 0.0001 / 0.0025 / 0.0056 / 0.0092 / 0.014 / 0.0238 / 0.0325 / 0.0827 |
| Deck A, thinned at 0.005 | 4,447 | 0.005 / 0.0054 / 0.0075 / 0.0104 / 0.0148 / 0.0246 / 0.033 / 0.0827 |

Share of cards whose nearest neighbour is closer than a threshold: Best of, below 0.005 20.6%, below 0.01 54.8%, below 0.02 91.1%, below 0.04 99.8%. Full list: below 0.005 56.2%, below 0.01 90.9%, below 0.02 99.3%.

How many other Deck A cards sit within a radius of a typical card (median; 5th to 95th percentile): within 0.02: 4 (0 to 27); within 0.04: 28 (4 to 153); within 0.06: 86 (14 to 349); within 0.10: 313 (58 to 785); within 0.15: 777 (191 to 1,415). **99.7% of cards have at least one lookalike inside 0.04**, so a floor of 0.04 actually binds on almost every question.

### 4.2 The floor (hard rule for every tier)

- **CITED (not opened):** CSS Color Module Level 4's gamut-mapping algorithm uses a just noticeable difference of 0.02 in Oklab distance (the constant appears as "let JND be 0.02" in W3C CSS working group mailing-list threads returned by a web search for "CSS Color Module Level 4 gamut mapping JND 0.02", for example the archive pages titled "Gamut mapping pseudocode was changed incorrectly (#9715)" on lists.w3.org). I could not open w3.org or lists.w3.org from this container (the hosts do not resolve), so I am not linking them; treat this value as search-result evidence, not a verified reading of the specification.
- **JUDGMENT:** floor = 0.04 = 2 x JND. Two options closer than one JND are visually identical, and in a naming quiz "similar enough to hesitate" starts well above the bare JND. Both target-to-option and option-to-option distances must be at least 0.04.

### 4.3 Bands by tier (JUDGMENT; absolute OKLab distance from the target)

| Tier | Pool of possible distractors | Distance band target to distractor | Extra rule |
|---|---|---|---|
| T0 | the other basics | at least 0.15 | none needed (closest basic pair is 0.151) |
| T1 | tiers T0 and T1 (90 cards) | at least 0.12 | different color family from the target |
| T2 | tiers up to T2 | 0.08 to 0.25 | |
| T3 | tiers up to T3 | 0.06 to 0.16 | |
| T4 | tiers up to T4 | 0.045 to 0.11 | |
| T5 | all tiers | 0.04 to 0.07 | |

If fewer than 2 x (options - 1) candidates are found, widen the band (lower bound x 0.85 but never below the floor, upper bound x 1.3) up to 3 times; else give up and re-pick.

### 4.4 Rejection rules for every tier

1. No option whose name's word set is a subset or superset of the target's (for example "Blue" and "Pastel Blue").
2. No option within normalised edit distance 1 of the target's name (CALCULATED: 87 such pairs among Best of names, 153 names involved; examples: Acorn/Corn, Armour/Armoury, Beer/Deer; and 1,288 pairs in the full list). Also catches "Star Dust" vs "Stardust" (both are in Best of).
3. **Color-word leak guard.** When the target's name contains a color word and no distractor does, the answer is guessable from words alone. Measured leak on sampled targets before the guard: T1 0.0%, T2 5.7%, T3 15.6%, T4 50.0% (16 targets), T5 33.3% (3 targets); after the guard (force at least one distractor with a color word when the target has one; allow at most 1 when it has none) 0.0% in every tier, with no fill failures (CALCULATED).
4. **Shared-word give-away.** In 4.0% to 11.4% of sampled questions (T5 4.0%, T3 5.2%, T4 7.0%, T2 10.0%, T1 11.4%) two distractors share a word that the correct answer lacks (for example the three "Pastel ..." options in the T1 Cyan sample below), so the odd one out is the answer. **Proposed one-line fix: reject a distractor if it shares a word, absent from the target, with an already chosen distractor. I did not re-measure this fix.**

### 4.5 Feasibility (CALCULATED, 1,690 sampled questions, strict bands, no widening needed)

| Tier | Questions tested | Could not fill strictly | Smallest distractor distance seen | Median distractor distance |
|---|---|---|---|---|
| T0 | 11 (all) | 0 | 0.151 | 0.380 |
| T1 | 79 (all) | 0 | 0.124 | 0.313 |
| T2 | 400 random | 0 | 0.080 | 0.182 |
| T3 | 400 random | 0 | 0.060 | 0.122 |
| T4 | 400 random | 0 | 0.045 | 0.086 |
| T5 | 400 random | 0 | 0.040 | 0.058 |

### 4.6 Sample questions, 5 per tier (seed 7; d = OKLab distance from target to option; first 15 introduced cards get 3 options, later ones 4)

**T0**
- Target #ffc0cb "Pink"; options Grey (#808080, d 0.278), Red (#ff0000, 0.307)
- Target #ffff00 "Yellow"; White (#ffffff, 0.213), Red (#ff0000, 0.457)
- Target #0000ff "Blue"; Grey (#808080, 0.346), Black (#000000, 0.550)
- Target #ff0000 "Red"; White (#ffffff, 0.453), Orange (#ffa500, 0.238)
- Target #ffa500 "Orange"; Black (#000000, 0.811), Yellow (#ffff00, 0.220)

**T1**
- #00ffff "Cyan"; Pastel Grey (#cfcfc4, 0.164), Pastel Green (#77dd77, 0.168), Pastel Pink (#dea5a4, 0.258)
- #ff00cc "Hot Magenta"; Royal Plum (#654161, 0.333), Silver (#c0c0c0, 0.321), Deep Blue (#040273, 0.514)
- #b56edc "Lavender" (3 options); Amber (#ffbf00, 0.362), Light Green (#76ff7b, 0.447)
- #ff4040 "Red Coral"; Azure (#007fff, 0.400), Turquoise (#06c2ac, 0.357), Indigo (#4b0082, 0.422)
- #c65102 "Dark Orange"; Teal (#008080, 0.253), Peach Cream (#fff0db, 0.406), Dark Blue (#315b7d, 0.266)

**T2**
- #b44933 "Crimson Boy"; Armour (#74857f, 0.171), Moonlight Mauve (#ca83a7, 0.181), Enchanted Lilac (#a893c1, 0.221)
- #ffc355 "Orange Delight"; Ancestral Gold (#ddcda6, 0.088), Neo Mint (#aaffcc, 0.178), Manga Pink (#f5b9d8, 0.167)
- #0066ee "Epic Blue"; High Blue (#4ca8e0, 0.190), Space Battle Blue (#440099, 0.225), C64 Blue (#003aff, 0.088)
- #bb22aa "Amora Purple"; Pomelo Red (#e38fac, 0.232), Shocking Pink (#fe02a2, 0.133), Fedora (#625665, 0.219)
- #1ac1dd "Caribbean Blue"; Brandy (#dcb68a, 0.198), Jade (#00a86b, 0.164), Intoxicate (#11bb55, 0.185)

**T3**
- #648251 "Kale"; Pacific (#24646b, 0.135), Underwater Moonlight (#4488aa, 0.128), Stormy Horizon (#777799, 0.128)
- #d39bcb "Girl Power"; Sugar Chic (#ffccff, 0.148), Manhattan (#e2af80, 0.132), Light Blue (#add8e6, 0.155)
- #415b36 "Turf"; Elf (#1b8a6b, 0.141), Mysterious Blue (#3e7a85, 0.130), Poblano (#077f1b, 0.127)
- #cc1155 "Love Juice"; Fuchsia Fever (#ff5599, 0.156), Vibrant Velvet (#bb0088, 0.095), Truffle Trouble (#a35139, 0.123)
- #404c57 "Abyssal"; Aubergine (#372528, 0.131), Cactus (#5b6f55, 0.122), Myrtle (#21421e, 0.105)

**T4**
- #fcf6eb "Dipped in Cream"; Placebo (#e7e7e7, 0.049), Coral Kiss (#ffddc7, 0.065), Maroccan Tea (#d0f0c0, 0.084)
- #000066 "Alone in the Dark"; Blackmail (#220066, 0.059), Endless Galaxy (#000044, 0.068), Space Exploration (#001199, 0.101)
- #f5f4ed "Morning Snow"; Chess Ivory (#ffe9c5, 0.050), Pig Pink (#fdd7e4, 0.071), Couscous (#ffe29b, 0.097)
- #e87175 "Pastrami"; Whiskey (#d29062, 0.090), Ferocious Fox (#e25d1b, 0.087), Savoury Salmon (#d19c97, 0.099)
- #e46b71 "Redstone"; Autumn Fire (#c44e4f, 0.094), Metroid Red (#f83800, 0.101), Cranberry Splash (#da5265, 0.055)

**T5**
- #d9ad7f "Caramel Drizzle"; Va Va Voom (#e3b34c, 0.061), Savoury Salmon (#d19c97, 0.065), Apricot (#ffb16d, 0.064)
- #b63364 "Valentine’s Kiss"; Velvet Wine (#9a435d, 0.059), Cherry Bomb (#b73d3f, 0.061), Demonic Kiss (#d02b48, 0.064)
- #dd2244 "Crossing the Line"; King Crimson (#c64a4a, 0.059), Blood of My Enemies (#e0413a, 0.045), Redsurrection (#d90b0b, 0.045)
- #bbdd55 "Queen of Gardens"; Lime Fizz (#cfe838, 0.046), Two Peas in a Pod (#a5ca4f, 0.060), Sour Apple Candy (#aaee22, 0.064)
- #b84048 "Dragon’s Blood"; Lobster (#bb240c, 0.056), Minted Blueberry Lemonade (#b32651, 0.051), Picante (#a04933, 0.058)

Full output with all numbers: <scratchpad>/research/data/out_04_distractors.txt.

**Honest limits of the distractor prototype (INFERENCE):** (a) the sample above is from the version without the color-word guard and without the shared-word fix; (b) pool by tier is a proxy for "names the learner has met"; the build can instead use cards already introduced plus the current tier; (c) the T5 near-red and near-pink questions are hard by design but fair, never closer than 0.04.

---

## 5. Number-of-choices policy (task 5)

Script: <scratchpad>/research/data/04b_leak_and_chance.py.

**Recommendation (JUDGMENT): 3 choices for the first 15 introduced cards (the 11 basics and the first 4 of T1), 4 choices for everything after.** Reasoning: the first minutes must feel effortless (minimising taps and frustration is the user's metric), and with 3 large, far-apart options the correct answer is obvious for people who know basic color words; switching to 4 once the user is warmed up lowers guess-ability without adding any extra taps.

| Choices | Chance accuracy (CALCULATED) | P(random guess right twice in a row) | Three in a row |
|---|---|---|---|
| 2 | 50.0% | 25.00% | 12.50% |
| 3 | 33.3% | 11.11% | 3.70% |
| 4 | 25.0% | 6.25% | 1.56% |
| 5 | 20.0% | 4.00% | 0.80% |

**Implication for the leaderboard (CALCULATED, shape of the rule is INFERENCE):** if one correct answer is enough to push a card out of the queue, a pure random clicker with 4 choices would "clear" about 1,112 of 4,447 cards (25%) on the first pass. Requiring s consecutive correct answers cuts that to 278 (s = 2), 69 (s = 3), 17 (s = 4), 4 (s = 5). If a wrong answer resets progress, the expected number of random attempts for one card to reach s in a row is (p^-s - 1) / (1 - p) with p = 0.25: 4.0, 20.0, 84.0, 340.0, 1,364 and 5,460 for s = 1 to 6 (a 20,000-trial simulation gave 85.0 for s = 3 and 343.0 for s = 4, matching the formula). **Recommendation:** count a color as "memorized" on the leaderboard only after at least 3 consecutive correct answers on different days.

---

## 6. Data hygiene (task 6)

Scripts: <scratchpad>/research/data/hygiene.py (wordlists and normalisation), <scratchpad>/research/data/05_hygiene.py, <scratchpad>/research/data/05c_spelling_pairs.py. Output: <scratchpad>/research/data/out_05_hygiene.txt. Counts are given as "full list (Best of)".

| Check | Result (CALCULATED) | Recommendation (JUDGMENT) |
|---|---|---|
| Duplicate names, case-insensitive | 0 | nothing to do |
| Names colliding after aggressive normalisation (lowercase, accents stripped, "&" to "and", punctuation and spaces removed) | 8 groups, 16 cards; 4 groups include a Best of card: Pi / Pi², Rose / Rosé, Sable / Sablé, Star Dust / Stardust | never show the pair together as options (rule 4.4.2); keep both cards |
| "Gray" spelling | the name "Gray" does not exist; 606 names contain the word "Grey" and none contain "Gray" (British spelling is an upstream rule, CITED: CONTRIBUTING.md) | show the data as is; optional display-only US spelling toggle |
| Characters outside letters, digits, space, hyphen, period, comma and the typographic apostrophe (U+2019) | 351 (62) names. Most common: é 73, ō 45, è 41, á 31, ā 30, "&" 25, ó 23, "!" 19, ñ 15; "?" 3 | keep; accented transliterations are pushed to late tiers by the "foreign" term; make sure the font has Latin Extended and macron glyphs |
| Any non-ASCII character (including the U+2019 apostrophe, 452 names) | 752 (151) | store and ship as UTF-8, not ASCII-escaped |
| Names containing digits | 47 (15); 15 (8) start with a digit (for example "100 Mph", "1975 Earth Red") | keep; they sort to late tiers |
| Long names | over 20 characters: 352 (59); over 24: 39 (10); over 26: 19 (2); over 28: 7 (0). Longest overall: "Supercalifragilisticexpialidocious" (34); longest in Best of: 28 | no drops needed for Best of; design option buttons to wrap onto two lines |
| Names of at least 5 words | 35 (15) | allow wrap |
| Hex values with a neighbour closer than 0.005 / 0.01 / 0.02 | full list 17,971 (56.2%) / 29,093 (90.9%) / 31,769 (99.3%); Best of 1,029 (20.6%) / 2,740 (54.8%) / 4,554 (91.1%) | thin at 0.005 (Section 1.3); enforce the 0.04 floor in distractors |
| Near-identical spelling pairs (normalised edit distance at most 1, names of 4 or more characters) | 1,288 pairs / 2,062 names in the full list; 87 pairs / 153 names in Best of | never show such a pair together |
| Name says one basic color but the hue is more than 75 degrees away from that basic (chromatic cards only) | 37 (3), for example "April Fool’s Red" (green) | keep; flag |

**Offensive or confusing names: my own small wordlist, a heuristic only.** It matches whole words, so "Cockatoo" does not match "cock", but it still misses misspellings and context, and it over-matches ordinary words (for example "Blood Orange", "Blue Blood", "Blush Bomb" and "Indian Pale Ale" are all flagged but harmless). Raw hits, full list (Best of): slur or hate terms 1 (1), sexual or vulgar 5 (2), crude or bodily 11 (2), violence or death 88 (30), skin-tone or nationality words 66 (11), brand-like words 86 (6, mostly "apple"); any hit 256 (51). **Manual triage of the 51 Best of hits:**

- **Drop 2:** Nipple, Naked Noodle (both Best of). Both leave the deck in my pipeline.
- **Keep 1 false positive:** Van Dyke Brown (matched the word "dyke"; it is the Flemish painter's name).
- **Review 48 by eye** (list with suggested actions: <scratchpad>/research/data/export/review_flags_bestof.tsv). Examples that a "most beautiful" app may want to drop: Blood Donor, Blood Kiss, Blue Screen of Death, Death by Chocolate, Slime Girl, Alarming Slime, Nude Lips, Porcelain Skin. **JUDGMENT:** keep the others.
- **CITED, upstream's own stance:** `README.md` "Disclaimer": "We actively remove any offensive, racist, or protected brand names from our list. While we strive to screen out such names, some may inadvertently remain." Consistent with only 1 to 2 genuine problems in 5,000.

---

## 7. Client payload (task 7)

Script: <scratchpad>/research/data/06_payload.py. Minified JSON, UTF-8 bytes (non-ASCII characters kept literally, not as `\uXXXX`), gzip at level 9 from Python's `gzip` module (a web server's encoder may differ by a few percent). Brotli was not measured: no brotli library or program is installed here.

| Deck and format | Raw bytes | gzip-9 bytes |
|---|---|---|
| **(a) Best of, 5,000 cards**, `[name,"#hex"]` pairs (CSV order) | 132,583 (129.5 KiB) | 50,730 (49.5 KiB) |
| (b) the "union of Best of and Short" | identical to (a), 5,000 cards, same bytes | identical |
| Best of sorted A to Z | 132,583 | 50,725 |
| Short names only, 3,099 cards | 74,961 (73.2 KiB) | 29,622 (28.9 KiB) |
| **Deck A, 4,447 cards, intro order**, `[name,"#hex"]` | 117,112 (114.4 KiB) | 48,418 (47.3 KiB) |
| **Deck A with tier and family index**, `[name,"rrggbb",tier,fam]` in intro order | 131,444 (128.4 KiB) | 53,317 (52.1 KiB) |
| Full list, 32,004 cards | 863,055 (842.8 KiB) | 303,173 (296.1 KiB) |
| Best of, hex without "#" | 127,583 | 50,578 |
| Best of, hex as integer | 125,229 | 51,435 |
| Best of, two parallel arrays (names, hex without "#") | 117,595 | 46,812 |

Reference points: upstream `src/colornames.csv` is 708,053 bytes raw and 298,990 bytes gzip-9 (CALCULATED); upstream's README states "Bundle size note (1.22 MB)" for its object-keyed JSON bundle (CITED: <scratchpad>/ext/color-names/README.md). **Verdict (INFERENCE):** yes, the whole game deck ships inside the app bundle for offline play: about 50 KiB compressed for 5,000 cards, 52 KiB for Deck A with its tier and family precomputed. Even the full 32,004-card list at 296 KiB compressed is feasible as an optional lazy-loaded extra.

---

## 8. Cross-cutting implications for the build prompt

These are outside the strict data brief but follow from the numbers (all INFERENCE unless marked):

- **Pacing (INFERENCE on an assumed ladder).** The user's interval wording is ambiguous ("2 days", then "2 days later", then "8 days", "always increasing"). Assuming a doubling ladder of 2, 4, 8, 16, 32 days: introducing Deck A (4,447 cards) at 10, 20, 30, 50 new cards per day takes 445, 223, 149, 89 days (CALCULATED division), and the earliest possible "no card due for a month" moment is about 30 days after the last card's introduction. The app should show an honest estimated time to the first milestone and offer smaller, early milestones (for example "the 11 basics", "first 90", "first 500").
- **Badge wording (INFERENCE).** "Official colors in the world" cannot be claimed from this dataset: it is a community-curated list, several well-known names map to non-CSS hexes (Section 2.5), and 91% of Best of cards have a lookalike within the JND. Recommended badge text: "Knower of N color names, kept for D days", where N and D come from the user's own history, with the list named.
- **HueKnew overlap (CALCULATED; script <scratchpad>/research/data/08_hueknew_overlap.py).** HueKnew's `colors.tsv` has 840 rows in 7 categories. 628 of its names (75%) and 682 of its exact hex values also exist in `color-name-list`; 202 names and 178 hex values are in Best of. Every HueKnew color is within 0.0244 OKLab of some color in the 32,004 list (median 0.0, 99th percentile 0.015). So a `color-name-list`-based deck loses nothing needed for color coverage, and the rebuild has no reason to touch HueKnew's data or its LLM-written descriptions (whose license forbids derivative distribution outside personal non-commercial use, CITED in the task brief).

---

## 9. Data-source decision procedure and attribution text (task 8)

> **Superseded on 2026-12-23 by `docs/DECISIONS.md` section 4 for the register question.** Statements below that call the register host blocked or unverified were written before the network policy changed and before its Terms were read; the registry names are not used. Entry counts in this file (6,838 advertised in the user's spec, about 6,864 seen on the site's pages) are unconfirmed.

### 9.1 Procedure for the build session

**Step A: the "Official Register of Color Names" at color-registry.org is UNVERIFIED.** It could not be reached from the research container (network policy), and two web searches found no trace of such a register or website. The user's spec asks for about 6,838 entries and 13 color families (CITED: docs/ORCN_EXTRACTION_SPEC.md). Before using any of it, the build session must pass all five gates in order; failing any gate means go to Step B:

1. **Does it resolve and respond?** From an environment where the host is allowed: DNS lookup of `www.color-registry.org`, then an HTTPS request for the home page. Do not try to bypass a network block; ask for the host to be allowed. Record date and HTTP status.
2. **robots.txt.** Fetch `/robots.txt`. Proceed only if the paths needed (`/list/`, `/color/`) are not disallowed for generic crawlers, and honor any crawl delay.
3. **Terms and license.** Read the terms, legal or about page. Proceed only if reuse and redistribution of the names and hex values inside an app are expressly allowed (for example an open license such as CC0, CC BY or MIT, or written permission). If the terms are silent, treat the data as all rights reserved and do not scrape (JUDGMENT).
4. **Authenticity and completeness.** Identify the publisher; confirm the advertised count (about 6,838) matches the retrieved count, names and hex values are unique, hex values parse, and a sample of 30 entries is internally consistent. The word "Official" is only meaningful if an identifiable standards body publishes it; otherwise do not use "official" in the product.
5. **Access method.** Prefer a published export or API, then polite crawling at no more than 1 request per second with an identifying user agent, as the user's own spec requires ("Respect the website's terms, robots restrictions, access controls, and reasonable request limits").

If all five gates pass, ship with attribution to the register (its own required text) and keep the extraction as a build-time script that writes the deck JSON, not a runtime dependency.

**Step B (fallback and the safe default): `color-name-list`.**

- Source: https://github.com/meodai/color-names, pin to commit `f889f531210c04a62d2bc5394315ab203ee960c2` (2026-11-19), file `src/colornames.csv`; vendor the CSV and the `LICENSE` file into the new repository and record the commit hash in a data-provenance file. The data comes from a `git clone`, so no runtime network access to upstream is needed.
- License: MIT (CITED: `LICENSE`: "Copyright (c) 2017 David Aerne"; `package.json` `"license": "MIT"`). Required condition, exact text from <scratchpad>/ext/color-names/LICENSE: **"The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software."** The README summarises it as "Released under the MIT License, requiring only simple attribution." (CITED, `README.md` line 62). The `CONTRIBUTING.md` section titled "Attribution" is about the Code of Conduct, not the data (CITED).
- The free hosted application programming interface (API) at api.color.pizza has a traffic-based sponsorship request for heavy commercial use (CITED, README "API Disclaimer"); this does not apply because the deck is bundled and no API calls are made.
- **Provenance caveat (INFERENCE, not legal advice):** upstream's README lists many merged sources (Wikipedia lists, xkcd color survey, Crayola, Werner, paint-company lists and community submissions). The repository declares MIT for the whole, but the licenses of those upstream sources are not stated in the repository. Color names and hex codes are short factual strings, so the practical risk looks low, but a lawyer, not this report, should answer it if the product is commercial.

### 9.2 Draft attribution text (put in an in-app Credits screen, in a `THIRD_PARTY_NOTICES` file, and next to the shipped data file)

```
Color names: "color-name-list" (https://github.com/meodai/color-names),
commit f889f531210c04a62d2bc5394315ab203ee960c2, by David Aerne (meodai)
and many contributors. Used under the MIT License.

MIT License

Copyright (c) 2017 David Aerne

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Changes made for this app: only the "Best of" subset is used; 2 names were
removed; near-identical colors were thinned; difficulty tiers and color
families were added. The names and hex values themselves are unchanged.
```

(The MIT text above is copied from the upstream `LICENSE` file as read; update the "Changes made" paragraph if the pipeline changes.)

---

## 10. Recommendations to copy into the build prompt

1. **Data source:** run the Step A gates for color-registry.org; on any failure, use `color-name-list` at the pinned commit (Section 9). Ship the attribution text.
2. **Deck:** Best of (5,000), drop Naked Noodle and Nipple, human-review the 48 flagged names, thin at 0.005 OKLab with priority (basics, Best of, fewer words, shorter, alphabetical) to get 4,447 cards. Do this at build time and ship `[name, rrggbb, tier, familyIndex]` in introduction order (128 KiB raw, 52 KiB gzip). Show the real card count in the interface; do not hard-code "6,000+".
3. **Tiers and order:** T0 fixed order Red, Blue, Yellow, Green, Orange, Purple, Pink, Black, White, Brown, Grey; T1 = 79 transparent names; T2 to T5 = quartiles of S (cut points 0.469, 0.548, 0.625); inside a tier easiest-first with no family repeated within the previous 3 cards (window 60). Re-tier from real response data after launch.
4. **Score:** S = 0.20 length + 0.25 rarity + 0.20 anchor + 0.10 foreign + 0.25 distinct (Section 2.2).
5. **Families:** the 13-family rule set in Section 3.1.
6. **Choices:** 3 options for the first 15 cards, 4 after.
7. **Distractors:** pool = cards of tier at most the target's; floor 0.04; bands from Section 4.3; rejection rules 4.4.1 to 4.4.4; never show two options closer than 0.04 to each other.
8. **Leaderboard integrity:** count a color as memorized after at least 3 consecutive correct answers on different days; a wrong answer resets progress.
9. **Badge text:** state the list name, N colors and D days; avoid "official" unless gate 4 of Step A passes.
10. **Pacing:** state the estimated time to each milestone; default 20 new cards per day gives about 223 days to introduce Deck A (INFERENCE-based plan).

---

## 11. What I could not verify

- **color-registry.org:** existence, data, robots rules and terms (blocked host, no search trace).
- **The 0.02 JND value** comes from W3C mailing-list pages seen in search results; w3.org and lists.w3.org do not resolve from this container, so I did not read the specification or the threads themselves.
- **No human data:** the difficulty weights, tier cuts, bands and the 0.04 floor are judgment; the sensitivity analysis shows the T2 to T5 tiers move with the weights.
- **Family labels:** the 95.0% agreement is in-sample against my own labels.
- **Wordlist heuristic:** not exhaustive; both false negatives and false positives are expected.
- **Brotli sizes** were not measured (no tool installed); gzip sizes come from Python's gzip, not from a production server.
- **The shared-word fix (Section 4.4.4)** was proposed but not re-measured.
- **Upstream licensing of merged sources** is not stated in the repository.
- **Interval ladder** for the spaced-repetition schedule is assumed, not specified by the user.
- **Upstream "Short" semantics:** the README text ("typically one word") and the code (at most 12 characters) disagree; I followed the code.

---

## 12. File index (all under the research folder)

Base folder: <scratchpad>/research/data

- Shared code: <scratchpad>/research/data/common.py, <scratchpad>/research/data/families.py, <scratchpad>/research/data/hygiene.py, <scratchpad>/research/data/deck.py
- Run everything: <scratchpad>/research/data/run_all.sh
- Deliverables for the build: <scratchpad>/research/data/export/deckA.json, <scratchpad>/research/data/export/review_flags_bestof.tsv, <scratchpad>/research/data/export/provenance.json
- Outputs of each script: `out_*.txt` files in the base folder above (for example <scratchpad>/research/data/out_02b_nn_dist.txt, <scratchpad>/research/data/out_03_families.txt, <scratchpad>/research/data/out_06_payload.txt)
