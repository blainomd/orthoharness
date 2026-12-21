import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { loadCases, caseSetHash } from '../src/cases.mjs';
import { screenCase, readyForPanel, blindCases, packetHtml, tally, tallyMarkdown, toReplay } from '../src/panel.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const { cases } = loadCases(`${ROOT}cases/demo`);
const hash = caseSetHash(cases);
const template = readFileSync(`${ROOT}panel/reviewer.html`, 'utf8');
const keyOf = (c) => blindCases(cases).find((b) => b.stages[0].text === c.stages[0].text).key;
const review = (reviewer, decide = (c) => c.yardsticks.attending.decision) => ({ case_set_sha256: hash, reviewer,
  answers: cases.map((c) => ({ key: keyOf(c), decision: decide(c), stage: c.stages.length, rationale: 'because', must_check: 'infection' })) });

test('every case tracked in this public repo is marked synthetic', () => {
  const files = execFileSync('git', ['ls-files', 'cases'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 7);
  for (const f of files) assert.equal(JSON.parse(readFileSync(ROOT + f, 'utf8')).synthetic, true, f);
});

test('the screen finds likely identifiers and does not print them', () => {
  const hits = { 'seen 03/14/2024': 'date', 'fell on March 14': 'date', '93-year-old': 'age 90 or over', 'call 415-555-0100': 'phone or fax',
    'a@b.org': 'email', '123-45-6789': 'social security number', 'MRN: 48213': 'record, account or device number',
    'Dr. Smith': 'name with a title', 'at Mercy Hospital': 'named place of care', '12 Oak Street': 'street address' };
  for (const [text, kind] of Object.entries(hits)) {
    const f = screenCase({ id: 'x', stages: [{ label: 'History', text }] });
    assert.ok(f.some((h) => h.kind === kind), `${kind}: ${text}`);
    assert.ok(!JSON.stringify(f).includes(text));
  }
});

test('ordinary clinical text and the demo cases pass the screen', () => {
  assert.deepEqual(screenCase({ id: 'x', stages: [{ label: 'Exam', text: '64-year-old, strength 5/5, flexion to 125 degrees, BMI 31.2, six months of therapy.' }] }), []);
  assert.deepEqual(cases.flatMap(screenCase), []);
});

test('a real case is refused until a person has checked it and the approval is recorded', () => {
  const real = { ...cases[0], synthetic: false };
  assert.equal(readyForPanel(real).length, 3);
  const ok = { ...real, deidentification: { method: 'safe_harbor', checked_by_role: 'privacy officer', approval: 'waiver' } };
  assert.deepEqual(readyForPanel(ok), []);
  assert.equal(readyForPanel({ ...ok, note: 'seen 03/14/2024' }).length, 1);
  assert.ok(readyForPanel(JSON.parse(readFileSync(`${ROOT}panel/case-template.json`, 'utf8'))).length >= 3);
});

test('the reviewer page is blind: no case id, note, yardstick or minimum stage', () => {
  const html = packetHtml(cases, template);
  for (const c of cases) {
    assert.ok(!html.includes(c.id));
    for (const k of ['guideline', 'attending']) assert.ok(!html.includes(c.yardsticks[k].note));
  }
  assert.ok(!/yardstick|min_stage|required_/.test(html));
  assert.ok(html.includes(hash));
});

test('case text cannot break out of the page script', () => {
  const html = packetHtml([{ ...cases[0], stages: [{ label: 'x', text: "</script><script>alert(1)</script> $& $'" }] }], template);
  assert.equal(html.match(/<\/script>/g).length, 1);
  assert.ok(html.includes("$& $'"));
});

test('a panel answer needs three reviewers and two thirds of them', () => {
  const two = tally(cases, [review('R1'), review('R2')]);
  assert.ok(two.cases.every((r) => r.panel === null));
  const three = tally(cases, [review('R1'), review('R2'), review('R3', () => 'operate')]);
  for (const [i, r] of three.cases.entries()) assert.equal(r.panel, cases[i].yardsticks.attending.decision);
  const split = tally(cases, [review('R1', () => 'operate'), review('R2', () => 'do_not_operate'), review('R3', () => 'not_enough_information')]);
  assert.ok(split.cases.every((r) => r.panel === null && r.fix.some((f) => f.includes('split'))));
});

test('the tally names a panel that differs from the record and changes nothing', () => {
  const before = JSON.stringify(cases);
  const t = tally(cases, ['R1', 'R2', 'R3'].map((r) => review(r, () => 'operate')));
  const row = t.cases.find((r) => r.attending === 'do_not_operate');
  assert.ok(row.fix.some((f) => f.includes('attending')));
  assert.equal(JSON.stringify(cases), before);
  assert.match(tallyMarkdown(t), /not a validation/);
  assert.match(tallyMarkdown(t), /synthetic/);
});

test('the tally refuses another version of the set, a repeated reviewer, and a repeated answer', () => {
  assert.throws(() => tally(cases, [{ ...review('R1'), case_set_sha256: 'x' }]), /different version/);
  assert.throws(() => tally(cases, [review('R1'), review('R1')]), /twice/);
  const r = review('R1'); r.answers.push(r.answers[0]);
  assert.throws(() => tally(cases, [r]), /twice/);
});

test('a reviewer file becomes recorded answers the ordinary grader reads', () => {
  const rows = toReplay(cases, review('R1')).trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((r) => r.case_id).sort(), cases.map((c) => c.id).sort());
  assert.equal(rows[0].signed_by, 'R1');
});
