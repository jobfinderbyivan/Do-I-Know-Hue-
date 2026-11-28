// Reference scheduler (JavaScript, ES module). Pure functions; dates are 'YYYY-MM-DD' local calendar dates.
const CAP = 365;
const DAY = 86400000;
const toNum = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d) / DAY; };
const toIso = (n) => new Date(n * DAY).toISOString().slice(0, 10);
export const addDays = (iso, n) => toIso(toNum(iso) + n);
export const daysBetween = (a, b) => toNum(b) - toNum(a);
export const intervalDays = (s) => (s >= 1 ? Math.min(CAP, 2 ** s) : 1);
export const newCard = () => ({ streak: 0, best: 0, due: null, last: null, longestGap: 0, wrong: 0 });
export function answer(card, correct, today) {
  const c = { ...card };
  if (c.last !== null && today <= c.last) return c; // duplicate same day or clock moved back
  const gap = c.last !== null ? daysBetween(c.last, today) : 0;
  if (correct) {
    c.streak = card.streak + 1;
    c.best = Math.max(card.best, c.streak);
    c.longestGap = Math.max(card.longestGap, gap);
    c.due = addDays(today, intervalDays(c.streak));
  } else {
    c.streak = 0;
    c.wrong = card.wrong + 1;
    c.due = addDays(today, 1);
  }
  c.last = today;
  return c;
}
export const isDue = (card, today) => card.due !== null && card.due <= today;
export const queueOf = (c) => (c.last === null || c.streak === 0 ? 'daily' : c.streak <= 2 ? 'weekly' : c.streak <= 4 ? 'monthly' : 'resting');
export const levels = (cards) => ({
  level1: cards.every((c) => c.best >= 1),
  level2: cards.every((c) => c.best >= 3),
  level3: cards.every((c) => c.best >= 5),
});
export const countsOut = (cards) => ({
  out1: cards.filter((c) => c.streak >= 1).length,
  out2: cards.filter((c) => c.streak >= 3).length,
  out3: cards.filter((c) => c.streak >= 5).length,
});
export const provenGapDays = (cards) => Math.min(...cards.map((c) => c.longestGap));
export const queueCounts = (cards) => {
  const out = { daily: 0, weekly: 0, monthly: 0, resting: 0 };
  for (const c of cards) out[queueOf(c)] += 1;
  return out;
};
