/**
 * Leaderboard usernames (docs/DECISIONS.md section 7: a unique username, no email, no password).
 *
 * RULES
 *  - Normalised with Unicode NFKC and trimmed. NFKC folds look-alike "compatibility" forms (full-width
 *    'ａｄｍｉｎ' becomes 'admin'), so they cannot dodge the reserved-word list.
 *  - 3 to 20 characters; ASCII letters, digits, underscore and hyphen only (so other scripts cannot be used to
 *    imitate someone: a Cyrillic 'а' is not accepted); must start with a letter or digit; no two separators
 *    ('_' or '-') in a row.
 *  - Uniqueness is decided on the LOWER-CASE `key`, so 'Anna' and 'anna' are the same name. The `display` form
 *    keeps the player's capitalisation.
 *  - Reserved words (admin, support, claude, anthropic, hueknew ...) are refused, also when disguised with
 *    digits for letters, separators or trailing digits ('adm1n', 'a_d_m_i_n', 'admin2').
 *  - A small profanity and slur screen runs on a "leet-normalised" form (digits read as letters, separators
 *    removed).
 *
 * LIMITS (be honest in the UI copy): the screen is a HEURISTIC. It will miss creative spellings and other
 * languages, and it can refuse an innocent name that happens to contain a listed word. It is a first line only;
 * a real deployment needs a report-and-remove path (the server owns that). The lists are deliberately short and
 * obvious.
 */

export type UsernameErrorCode = 'too-short' | 'too-long' | 'bad-chars' | 'bad-start' | 'double-separator' | 'reserved' | 'blocked';

export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 20;

/** Names nobody may take, compared after leet folding and separator removal. */
export const RESERVED_USERNAMES: readonly string[] = [
  'admin', 'administrator', 'root', 'support', 'claude', 'anthropic', 'hueknew', 'moderator', 'mod', 'system',
  'sysadmin', 'null', 'undefined', 'nan', 'none', 'true', 'false', 'staff', 'official', 'help', 'api', 'www',
  'leaderboard', 'anonymous', 'owner', 'security', 'team', 'doiknowhue',
];

/** Obvious offensive words that are matched ANYWHERE in the folded name (they rarely occur inside innocent words). */
export const BLOCKED_SUBSTRINGS: readonly string[] = [
  'fuck', 'shit', 'cunt', 'bitch', 'whore', 'pussy', 'penis', 'vagina', 'wanker', 'twat', 'faggot', 'nigger', 'nigga', 'hitler',
  'rapist', 'pedophile', 'paedophile',
];

/** Short or ambiguous words matched only as a whole name or a whole part between separators ('grape' is fine, 'rape' is not). */
export const BLOCKED_WHOLE_WORDS: readonly string[] = [
  'ass', 'asshole', 'arse', 'cum', 'cock', 'dick', 'tit', 'tits', 'fag', 'kike', 'rape', 'nazi', 'kkk', 'chink', 'spic', 'gook',
  'paki', 'retard', 'porn', 'sex', 'sexy', 'pedo', 'slut', 'dildo', 'bastard',
];

/** Innocent words that contain a blocked substring (the "Scunthorpe problem"); removed before the substring screen. */
const SUBSTRING_ALLOW: readonly string[] = ['scunthorpe'];

export interface UsernameParts {
  /** NFKC-normalised and trimmed, capitalisation kept: what is shown on the leaderboard. */
  display: string;
  /** `display` in lower case: what uniqueness is decided on. */
  key: string;
}

/** NFKC, trim, and a lower-case key. Does not judge validity. */
export function normalizeUsername(raw: string): UsernameParts {
  const display = String(raw).normalize('NFKC').trim();
  return { display, key: display.toLowerCase() };
}

export interface UsernameCheck extends UsernameParts {
  ok: boolean;
  /** Present when `ok` is false. */
  code?: UsernameErrorCode;
  /** Short, player-facing reason (English) when `ok` is false. */
  message?: string;
}

/** Digit-for-letter folds. '1' can mean 'i' or 'l', so two folds are tried. */
const LEET_I: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '9': 'g' };
const LEET_L: Record<string, string> = { ...LEET_I, '1': 'l' };

function fold(s: string, map: Record<string, string>): string {
  return s.replace(/[0-9]/g, (d) => map[d] ?? d);
}

/** The forms a name is judged in: separators removed, digits read as letters (both readings of '1'). */
function foldedForms(key: string): string[] {
  const compact = key.replace(/[_-]/g, '');
  return [...new Set([fold(compact, LEET_I), fold(compact, LEET_L)])];
}

function isReserved(key: string): boolean {
  const compact = key.replace(/[_-]/g, '');
  const forms = new Set<string>([key, compact, ...foldedForms(key)]);
  for (const f of [...forms]) forms.add(f.replace(/[0-9]+$/, '')); // 'admin2' is still 'admin'
  return RESERVED_USERNAMES.some((r) => forms.has(r));
}

function isBlocked(key: string): boolean {
  const parts = key.split(/[_-]/).filter(Boolean);
  const whole = new Set<string>();
  for (const candidate of [...parts, key.replace(/[_-]/g, '')]) {
    const stripped = candidate.replace(/^[0-9]+|[0-9]+$/g, '');
    for (const f of [candidate, stripped, fold(candidate, LEET_I), fold(candidate, LEET_L), fold(stripped, LEET_I)]) whole.add(f);
  }
  if (BLOCKED_WHOLE_WORDS.some((w) => whole.has(w))) return true;
  for (let form of foldedForms(key)) {
    for (const ok of SUBSTRING_ALLOW) form = form.split(ok).join('');
    if (BLOCKED_SUBSTRINGS.some((w) => form.includes(w))) return true;
  }
  return false;
}

/** Checks a username against every rule above. Pure and deterministic. */
export function validateUsername(raw: string): UsernameCheck {
  const parts = normalizeUsername(raw);
  const { display, key } = parts;
  const fail = (code: UsernameErrorCode, message: string): UsernameCheck => ({ ...parts, ok: false, code, message });
  if (display.length < USERNAME_MIN_LENGTH) return fail('too-short', `Use at least ${USERNAME_MIN_LENGTH} characters.`);
  if (display.length > USERNAME_MAX_LENGTH) return fail('too-long', `Use at most ${USERNAME_MAX_LENGTH} characters.`);
  if (!/^[A-Za-z0-9_-]+$/.test(display)) return fail('bad-chars', 'Use only letters, digits, underscore and hyphen.');
  if (!/^[A-Za-z0-9]/.test(display)) return fail('bad-start', 'Start with a letter or a digit.');
  if (/[_-]{2}/.test(display)) return fail('double-separator', 'No two underscores or hyphens in a row.');
  if (isReserved(key)) return fail('reserved', 'That name is reserved.');
  if (isBlocked(key)) return fail('blocked', 'Please choose a different name.');
  return { ...parts, ok: true };
}
