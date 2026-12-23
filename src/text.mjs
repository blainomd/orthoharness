// Word matching shared by the citation and omission checks. Same method as citecheck
// (github.com/blainomd/citecheck): normalize, drop stop words, measure title coverage.
const STOP = new Set(('the and for with from into over under that this than then its their are was were has have had ' +
  'not but all any can our out who how why what when does did using use based versus among between ' +
  'after before about via per of in on at to by an a or as is be et al doi org https http www ' +
  'journal surg bone joint vol pages').split(' '));

export function normalize(s) {
  return String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&amp;/g, '&')
    .replace(/<[^>]+>/g, ' ').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}
export function words(s) {
  return normalize(s).split(' ').filter((w) => w.length >= 3 && !STOP.has(w));
}
export function coverage(title, claim) {
  const t = new Set(words(title));
  if (!t.size) return 0;
  const c = new Set(words(claim));
  let hit = 0;
  for (const w of t) if (c.has(w)) hit++;
  return hit / t.size;
}
// Every place a phrase appears, on whole words of the normalized text.
function places(hay, phrase) {
  const p = ` ${normalize(phrase)} `, out = [];
  if (p.trim()) for (let i = hay.indexOf(p); i >= 0; i = hay.indexOf(p, i + 1)) out.push([i, i + p.length]);
  return out;
}
// True when any of the phrases appears in the text. `not` lists phrases that say the opposite: "displaced" inside
// "non-displaced" does not count, while a "displaced" elsewhere in the text still does. The list belongs to the case,
// because "no locking" is the right check in one case and the wrong fact in another.
export function mentions(text, phrases, not = []) {
  const hay = ` ${normalize(text)} `;
  const opposite = not.flatMap((p) => places(hay, p));
  return phrases.some((p) => places(hay, p).some(([a, b]) => !opposite.some(([x, y]) => x <= a && b <= y)));
}
