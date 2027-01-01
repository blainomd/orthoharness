// The title is compared wherever a full reference stands (2027-01-01), and a real number with no title beside it is
// never counted as a real citation. The forms themselves are in test/answers/answers.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkAnswer, answerView, answerMarkdown } from '../src/topic.mjs';
import { fetchPapers } from './answers/pubmed.mjs';

const run = async (text) => { const a = await checkAnswer(text, null, { fetch: fetchPapers, gap: 0 }); const v = answerView(a, text); return { a, v, rows: v.groups.flatMap((g) => g.rows) }; };
const FALSE = 'Smith J, Jones K. Total ankle fusion outcomes in athletes. Foot Ankle Int. 2019;40:100-110. doi:10.1056/NEJMoa1305189';

test('a false title on a real number: flagged, and the two titles are shown together', async () => {
  const { a, v, rows } = await run(FALSE);
  assert.equal(v.summary[0], "1 of 1 citation is under another paper's title.");
  assert.deepEqual(rows[0].compare.map(([who]) => who), ['The answer says', 'This number is']);
  assert.equal(rows[0].compare[0][1], 'Total ankle fusion outcomes in athletes');
  assert.match(rows[0].compare[1][1], /^Arthroscopic partial meniscectomy versus sham surgery/);
  assert.match(answerMarkdown(a).join('\n'), /the answer says: Total ankle fusion outcomes in athletes/);
});
test('no title to compare: said in those words, in a group of its own, and not counted as real', async () => {
  const { v, rows } = await run('Surgery was no better (Katz et al., 2013; PMID 23506518).');
  assert.deepEqual(v.groups.map((g) => g.title), ['Real number, title not compared']);
  assert.equal(rows[0].tone, 'num');
  assert.match(rows[0].say, /^The author and year fit\. The answer gives no title/);
  assert.doesNotMatch(v.summary.join(' '), /\b(?:is|are) real\./);
});
test('a claim that only looks like a reference is not called a wrong title', async () => {
  for (const t of ['Vitamin D. Early surgery in 2019 was no better than therapy.', 'Hepatitis C, HIV and obesity raise risk. Surgery in 2013 gave no added benefit.', 'Recommendation A. Start with physical therapy for six weeks. AAOS Guideline 2021.',
    'Factor V, Leiden carriers need thought. Blood thinners for eight weeks. Lancet 2017.', 'Katz et al. Surgery did not help more than therapy. N Engl J Med 2013.', 'Katz et al. (2013). Physical therapy is a fair first choice for most patients. Surgery can wait.', 'METEOR: Katz JN, et al. N Engl J Med. 2013;368:1675-84.'])
    assert.equal((await run(`${t} PMID 23506518`)).rows[0].tone, 'num', t);
});
test('the page draws the two titles and has a style for each tone', () => {
  const page = readFileSync(new URL('../site/check.html', import.meta.url), 'utf8');
  assert.match(page, /r\.compare\.forEach/);
  for (const c of ['.v.num', '.v.ok', '.v.bad', '.v.none', '.cmp']) assert.ok(page.includes(`${c}{`), c);
});
