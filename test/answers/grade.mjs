import { checkAnswer, answerView } from '../../src/topic.mjs';
const GROUP = { 'Look at these first': 'bad', Found: 'ok', 'Real number, title not compared': 'num', 'Not checked': 'none' };
// Every source lands in the group the answer set expects, and nothing else is on the page.
export async function problems(a, opts = {}) {
  const v = answerView(await checkAnswer(a.text, null, opts), a.text), out = [];
  const rows = v.groups.flatMap((g) => g.rows.map((r) => ({ group: GROUP[g.title], text: `${r.text}|${r.link?.url ?? ''}`, tag: r.tag, used: false })));
  for (const group of ['bad', 'ok', 'num', 'none']) for (const want of a[group] ?? []) {
    const quote = want.startsWith('quote:'), w = want.replace(/^quote:/, '').toLowerCase();
    const hit = rows.find((r) => !r.used && r.group === group && r.text.startsWith('“') === quote && r.text.toLowerCase().includes(w));
    if (hit) hit.used = true; else out.push(`expected ${group}: ${want}`);
  }
  return [...out, ...rows.filter((r) => !r.used).map((r) => `not expected, ${r.group}: ${r.tag}: ${r.text.slice(0, 120)}`)];
}
