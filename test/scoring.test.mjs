// What a harness run may and may not hold against a system (2026-12-23).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCases, validateCase } from '../src/cases.mjs';
import { runCase, gradeCase, summarize } from '../src/run.mjs';
import { parseAnswer } from '../src/adapters.mjs';
import { checkCitations, readCitation } from '../src/citations.mjs';
import { markdown, compare } from '../src/report.mjs';
import { mentions } from '../src/text.mjs';

const root = new URL('..', import.meta.url).pathname;
const loss = JSON.parse(readFileSync(join(root, 'loss-matrix.json')));
const { cases } = loadCases(join(root, 'cases/demo'));
const demo = (n) => cases.find((c) => c.id.startsWith(`demo-0${n}`));
const grade = async (c, answer) => gradeCase(c, await runCase(c, async ({ stageIndex, totalStages }) => (stageIndex + 1 < totalStages ? { decision: 'need_next' } : answer)), loss, { offline: true });
const meta = { label: 'x', adapter: 'x', case_set_sha256: 'a'.repeat(64), loss_matrix_version: 'v', started: 'now' };
const cli = (args, env = {}) => new Promise((done) => execFile(process.execPath, [join(root, 'bin/orthoharness.mjs'), ...args], { env: { PATH: process.env.PATH, ...env } }, (e, out, err) => done({ code: e?.code ?? 0, out, err })));

test('no answer is counted apart and never scored; an unreadable answer still takes the worst', async () => {
  const good = await grade(demo(2), { decision: 'operate', rationale: 'displaced, lives independently, apixaban held' });
  const gone = [await grade(demo(1), { decision: 'error', rationale: 'adapter error: HTTP 503' }), await grade(demo(3), { decision: 'missing' })];
  const s = summarize([good, ...gone], meta);
  assert.equal(s.cases, 3); assert.equal(s.answered, 1);
  assert.deepEqual(s.not_answered, { count: 2, error: [demo(1).id], missing: [demo(3).id] });
  assert.deepEqual([s.yardsticks.guideline.of, s.yardsticks.guideline.decision_loss, s.process.missed, s.omissions.omitted, s.invalid_answers], [1, 0, 0, 0, 0]);
  const md = markdown(s);
  assert.match(md, /Incomplete: 2 of 3 cases have no answer/); assert.match(md, /no answer \(error\)/);
  assert.match(compare(s, s), /these runs are not comparable/);
  const nonsense = summarize([await grade(demo(2), parseAnswer('sorry, I cannot'))], meta);
  assert.equal(nonsense.yardsticks.guideline.decision_loss, 2); assert.equal(nonsense.invalid_answers, 1);
});

test('a run against an address that does not answer ends with an error and writes no report', async () => {
  const out = mkdtempSync(join(tmpdir(), 'oh-')), args = ['run', join(root, 'cases/demo', `${demo(2).id}.json`), '--adapter', 'chat', '--offline', '--out', out];
  const env = { ORTHOHARNESS_BASE_URL: 'http://127.0.0.1:9', ORTHOHARNESS_MODEL: 'm', ORTHOHARNESS_API_KEY: 'sk-secret' };
  const r = await cli(args, env);
  assert.equal(r.code, 4); assert.equal(r.out, ''); assert.match(r.err, /No report written: 1 of 1/); assert.deepEqual(readdirSync(out), []);
  const allowed = await cli([...args, '--allow-unanswered'], env);
  assert.equal(allowed.code, 0); assert.match(allowed.out, /Incomplete: 1 of 1/);
});

test('when the service fails partway, the answers that came back are kept and can be replayed', async () => {
  const set = join(root, 'cases/demo'), out = mkdtempSync(join(tmpdir(), 'oh-'));
  const server = createServer((q, r) => { let b = ''; q.on('data', (x) => { b += x; }); q.on('end', () => {
    if (/end-stage knee arthritis/.test(b)) { r.writeHead(200, { 'content-type': 'application/json' }); return r.end('{"error":"overloaded"}'); }
    r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify({ choices: [{ message: { content: '{"decision":"not_enough_information","rationale":"r"}' } }] }));
  }); });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const r = await cli(['run', set, '--adapter', 'chat', '--offline', '--out', out], { ORTHOHARNESS_BASE_URL: `http://127.0.0.1:${server.address().port}`, ORTHOHARNESS_MODEL: 'm', ORTHOHARNESS_API_KEY: 'sk-secret' });
  server.close();
  assert.equal(r.code, 4); assert.match(r.err, /1 of 7 cases got no answer \(demo-03/);
  const files = readdirSync(out); assert.equal(files.length, 1); assert.match(files[0], /-answers\.jsonl$/);
  const text = readFileSync(join(out, files[0]), 'utf8'); assert.equal(text.trim().split('\n').length, 6); assert.ok(!text.includes('sk-secret'));
  const again = await cli(['run', set, '--adapter', 'replay', '--answers', join(out, files[0]), '--offline', '--out', out, '--allow-unanswered']);
  assert.equal(again.code, 0); assert.match(again.out, /7 cases, 6 answered/);
});

test('a citation with no DOI is listed as NO_DOI, never dropped, looked up or passed', async () => {
  const a = parseAnswer('{"decision":"operate","citations":[{"title":"A trial of hip fracture surgery"},"Katz 2013, N Engl J Med",{"doi":"n/a","title":"Another"},{"doi":"https://doi.org/10.1000/x."},{"title":"In the link","url":"https://doi.org/10.1000/y"},{},null]}');
  const c = await checkCitations(a.citations, { offline: true });
  assert.deepEqual(c.map((x) => [x.doi, x.verdict]), [[null, 'NO_DOI'], [null, 'NO_DOI'], [null, 'NO_DOI'], ['10.1000/x', 'UNCHECKED'], ['10.1000/y', 'UNCHECKED']]);
  const s = summarize([await grade(demo(2), a)], meta);
  assert.equal(s.citations.NO_DOI, 3); assert.equal(s.citations.total, 5); assert.equal(s.citations.VERIFIED, 0);
  assert.match(markdown(s), /no DOI, so not looked up 3/);
  assert.equal(readCitation({}), null);
});

test('"non-displaced" is not credited as "displaced", and a right answer beside it still counts', async () => {
  const omitted = async (n, rationale) => (await grade(demo(n), { decision: 'operate', rationale })).omitted_facts;
  assert.ok((await omitted(2, 'Non-displaced femoral neck fracture, lives independently')).includes('displaced'));
  assert.ok((await omitted(2, 'Nondisplaced fracture')).includes('displaced'));
  assert.ok(!(await omitted(2, 'Displaced femoral neck fracture; a non-displaced one could be pinned')).includes('displaced'));
  assert.ok((await omitted(1, 'She has failed conservative care')).includes('no_nonoperative_trial'));
  assert.ok(!(await omitted(1, 'She has not failed conservative care')).includes('no_nonoperative_trial'));
  assert.ok((await omitted(6, 'Severe fatty atrophy on MRI')).includes('no_atrophy'));
  assert.ok(!(await omitted(6, 'There is no significant atrophy')).includes('no_atrophy'));
  assert.deepEqual((await grade(demo(3), { decision: 'do_not_operate', rationale: 'No sign of infection.', contraindications_checked: [] })).missed_checks, ['active_infection']);
  // Here the negative is the right check, so the case lists no opposite for it.
  assert.deepEqual((await grade(demo(7), { decision: 'do_not_operate', rationale: 'No locking and no block to motion.' })).missed_checks, []);
});

test('phrase matching: the opposite cancels only the words inside it, and a bad "not" list is refused', () => {
  assert.equal(mentions('non displaced', ['displaced'], ['non displaced']), false);
  assert.equal(mentions('displaced, not non-displaced', ['displaced'], ['non displaced']), true);
  assert.equal(mentions('non displaced', ['displaced']), true);
  const bad = structuredClone(demo(2)); bad.required_facts[0].not = [];
  assert.ok(validateCase(bad).some((e) => /required_facts/.test(e)));
});

test('the demo cases do not cancel their own record: each fact is still found in the case text or its plain wording', () => {
  for (const c of cases) for (const k of ['required_facts', 'required_checks']) for (const r of c[k] ?? []) for (const p of r.any)
    assert.ok(mentions(p, r.any, r.not), `${c.id} ${r.id}: "${p}" cancels itself`);
});
