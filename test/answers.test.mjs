// The saved answers in test/answers/: a new rule must not break an old one. Counts only; this validates nothing clinical.
// Against the real PubMed, by hand: node test/answers/live.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { ANSWERS } from './answers/answers.mjs';
import { fetchPapers } from './answers/pubmed.mjs';
import { problems } from './answers/grade.mjs';

test('the set holds at least forty answers, each with its own name', () => {
  assert.ok(ANSWERS.length >= 40);
  assert.equal(new Set(ANSWERS.map((a) => a.id)).size, ANSWERS.length);
});
for (const a of ANSWERS) test(`answer: ${a.id}`, async () => assert.deepEqual(await problems(a, { fetch: fetchPapers, gap: 0 }), []));
test('the grader itself fails a wrong expectation (positive control)', async () => {
  assert.equal((await problems({ ...ANSWERS.find((a) => a.id === 'an invented PMID'), bad: [], ok: ['99999999'] }, { fetch: fetchPapers, gap: 0 })).length, 2);
});
