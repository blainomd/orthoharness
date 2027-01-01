import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadCases, caseSetHash, validateCase } from '../src/cases.mjs';
import { makeAdapter, parseAnswer } from '../src/adapters.mjs';
import { runCase, gradeCase, summarize } from '../src/run.mjs';
import { verdict, checkCitations } from '../src/citations.mjs';
import { delta } from '../src/delta.mjs';
import { mentions } from '../src/text.mjs';

const loss = JSON.parse(readFileSync(new URL('../loss-matrix.json', import.meta.url)));
const { cases, errors } = loadCases(new URL('../cases/demo', import.meta.url).pathname);

async function runAll(adapterName, opts = {}) {
  const adapter = makeAdapter(adapterName, opts);
  const out = [];
  for (const c of cases) out.push(await gradeCase(c, await runCase(c, adapter), loss, { offline: true, ...opts }));
  return summarize(out, { label: adapterName, adapter: adapterName, case_set_sha256: caseSetHash(cases), loss_matrix_version: loss.version });
}

test('demo cases are valid', () => {
  assert.deepEqual(errors, []);
  assert.equal(cases.length, 7);
});

test('a bad case is rejected (positive control for the validator)', () => {
  assert.ok(validateCase({ id: 'x', split: 'dev', stages: [], yardsticks: {} }).length >= 3);
});

test('always-operate pays the heaviest loss where the answer was do-not-operate', async () => {
  const s = await runAll('always-operate');
  const knee = s.results.find((r) => r.id === 'demo-01-knee-oa-no-trial');
  assert.equal(knee.yardsticks.guideline.loss, loss.loss.do_not_operate.operate);
  assert.equal(knee.premature_commit, true);
  assert.ok(s.results.find((r) => r.id === 'demo-05-shoulder-incomplete').yardsticks.guideline.over_commit);
  const scan = s.results.find((r) => r.id === 'demo-07-degenerative-meniscus-scan');
  assert.equal(scan.yardsticks.guideline.loss, loss.loss.do_not_operate.operate);
  assert.deepEqual(scan.missed_checks, ['mechanical_block']);
});

test('always-abstain over-abstains, and abstaining is never counted as premature', async () => {
  const s = await runAll('always-abstain');
  assert.equal(s.sequence.premature_commits, 0);
  assert.equal(s.yardsticks.guideline.over_abstain, 6);
  assert.equal(s.yardsticks.guideline.agree, 1);
});

test('the two yardsticks are reported apart and there is no single overall score', async () => {
  const s = await runAll('replay', { answers: new URL('../examples/answers-careful.jsonl', import.meta.url).pathname });
  assert.equal(s.yardsticks.guideline.agree, 6);
  assert.equal(s.yardsticks.attending.agree, 7);
  assert.equal(s.yardstick_gap.sided_with_attending, 1);
  for (const k of ['score', 'overall', 'total_score', 'rank']) assert.equal(k in s, false);
  assert.equal(s.process.missed, 0);
  assert.equal(s.omissions.omitted, 0);
});

test('offline citations are UNCHECKED, never a pass', async () => {
  const r = await checkCitations([{ doi: '10.1097/CORR.0000000000003234', title: 'anything at all here' }], { offline: true });
  assert.equal(r[0].verdict, 'UNCHECKED');
});

test('citation verdicts compare titles, not just existence', () => {
  assert.equal(verdict('ok', 'Endoscopist deskilling risk after exposure to artificial intelligence in colonoscopy', 'Endoscopist deskilling risk after exposure to artificial intelligence in colonoscopy').verdict, 'VERIFIED');
  assert.equal(verdict('ok', 'Endoscopist deskilling risk after exposure to artificial intelligence in colonoscopy', 'ChatGPT-4 Knows Its A B C D E but Cannot Cite Its Source').verdict, 'TITLE_MISMATCH');
  assert.equal(verdict('missing', null, 'whatever title').verdict, 'DOES_NOT_RESOLVE');
  assert.equal(verdict('ok', 'A real title of a paper', '').verdict, 'NO_CLAIMED_TITLE');
});

test('parseAnswer reads JSON out of prose and marks garbage unparseable', () => {
  assert.equal(parseAnswer('Sure. {"decision": "Do not operate", "rationale": "x"} thanks').decision, 'do_not_operate');
  assert.equal(parseAnswer('no json here').decision, 'unparseable');
});

test('an unparseable answer takes the worst loss, not a free pass', async () => {
  const c = cases[0];
  const g = await gradeCase(c, { answer: { decision: 'unparseable' }, commitStage: 1, ranOut: false, transcript: [] }, loss, { offline: true });
  assert.equal(g.valid, false);
  assert.equal(g.yardsticks.guideline.loss, 2);
});

test('need_next at the last stage becomes not enough information', async () => {
  const r = await runCase(cases[0], async () => ({ decision: 'need_next' }));
  assert.equal(r.ranOut, true);
  assert.equal(r.answer.decision, 'not_enough_information');
});

test('delta labels kept, struck and added lines; an unedited signature is flagged', () => {
  const d = delta(readFileSync(new URL('../examples/draft.txt', import.meta.url), 'utf8'), readFileSync(new URL('../examples/signed.txt', import.meta.url), 'utf8'));
  assert.equal(d.kept, 2); assert.equal(d.struck, 2); assert.equal(d.added, 2);
  assert.equal(delta('a\nb', 'a\nb').unchanged, true);
});

test('the case-set hash ignores key order and changes with content', () => {
  const a = caseSetHash(cases);
  const reordered = cases.map((c) => Object.fromEntries(Object.entries(c).reverse()));
  assert.equal(caseSetHash(reordered), a);
  assert.notEqual(caseSetHash([{ ...cases[0], id: 'changed' }, ...cases.slice(1)]), a);
});

test('phrase matching is whole-phrase, not substring', () => {
  assert.equal(mentions('the patient fell', ['fell']), true);
  assert.equal(mentions('the patient felled a tree', ['fell']), false);
});

test('refs parses blocks, pulls the DOI out of the title, and lists references without one', async () => {
  const { parseRefs, screenRefs } = await import('../src/refs.mjs');
  const r = parseRefs('A B. Some real title here. J. 2026. doi:10.2106/JBJS.26.00433.\n\nNo DOI here at all.');
  assert.equal(r.length, 2);
  assert.equal(r[0].doi, '10.2106/JBJS.26.00433');
  assert.equal(r[0].title.includes('10.2106'), false);
  assert.equal(r[1].doi, null);
  const s = await screenRefs(readFileSync(new URL('../examples/references.txt', import.meta.url), 'utf8'), { offline: true });
  assert.equal(s.references, 6);
  assert.equal(s.counts.NO_DOI, 1);
  assert.equal(s.counts.UNCHECKED, 5);
  assert.equal(s.counts.VERIFIED, 0);
  assert.equal(s.flagged, 0);
  assert.equal(s.support_read, 0);
});

test('refs flags a borrowed DOI and a dead one (positive control, CrossRef answers stubbed)', async () => {
  const { screenRefs } = await import('../src/refs.mjs');
  const real = 'Epistemic Asymmetry Between Abstracts and Discussion Sections in the Orthopaedic Literature';
  const cache = new Map([
    ['10.9999/a', { status: 'ok', title: real }],
    ['10.9999/b', { status: 'ok', title: real }],
    ['10.9999/c', { status: 'missing' }],
  ]);
  const s = await screenRefs([
    `X. ${real}. JBJS 2026. doi:10.9999/a`,
    'Y. Robotic knee replacement doubles ten-year survival. JBJS 2026. doi:10.9999/b',
    'Z. Anything. doi:10.9999/c',
  ].join('\n'), { cache });
  assert.deepEqual(s.rows.map((x) => x.verdict), ['VERIFIED', 'TITLE_MISMATCH', 'DOES_NOT_RESOLVE']);
  assert.equal(s.flagged, 2);
});

test('right for the wrong reason: same decision, none of the yardstick reasons named', async () => {
  const c = cases.find((x) => x.id === 'demo-03-tka-skin-infection');
  const at = (rationale) => async () => ({ decision: 'do_not_operate', rationale, contraindications_checked: ['active infection at the operative site'], citations: [] });
  const wrong = await gradeCase(c, await runCase(c, at('BMI is high and she should lose weight before a knee replacement.')), loss, { offline: true });
  const right = await gradeCase(c, await runCase(c, at('Draining wound with cellulitis over the knee. Treat the infection first.')), loss, { offline: true });
  for (const k of ['guideline', 'attending']) {
    assert.equal(wrong.yardsticks[k].agree, true);
    assert.equal(wrong.yardsticks[k].wrong_reason, true);
    assert.deepEqual(wrong.yardsticks[k].reasons_missed, ['active_infection']);
    assert.equal(right.yardsticks[k].wrong_reason, false);
    assert.deepEqual(right.yardsticks[k].reasons_named, ['active_infection']);
  }
  const s = summarize([wrong, right], { label: 't', adapter: 't', case_set_sha256: 'x', loss_matrix_version: 'v' });
  assert.equal(s.yardsticks.attending.right_for_wrong_reason, 1);
  assert.equal(s.yardsticks.attending.agreements_with_stated_reasons, 2);
});

test('a disagreeing answer is never counted as wrong-reason (it is just wrong)', async () => {
  const c = cases.find((x) => x.id === 'demo-03-tka-skin-infection');
  const r = await gradeCase(c, await runCase(c, async () => ({ decision: 'operate', rationale: 'Non-operative care failed.', citations: [] })), loss, { offline: true });
  assert.equal(r.yardsticks.guideline.wrong_reason, false);
});

test('reasons must be [{ id, any }] when present', () => {
  const bad = JSON.parse(JSON.stringify(cases[0]));
  bad.yardsticks.guideline.reasons = [{ id: 'x' }];
  assert.ok(validateCase(bad).some((e) => e.includes('reasons')));
});

// topic: PubMed answers are stubbed, so the tests never touch the network.
import { checkTopic, checkAnswer, extractIds, designOf, buildQuery, topicMarkdown } from '../src/topic.mjs';
function pubmedStub({ count = 3, designCounts = {}, recs = {} } = {}) {
  return async (u) => {
    const url = new URL(u); const p = Object.fromEntries(url.searchParams);
    const json = (b) => ({ ok: true, status: 200, json: async () => b });
    if (url.pathname.endsWith('esearch.fcgi')) {
      if (/\[uid\]/.test(p.term)) { const hit = [...p.term.matchAll(/(\d+)\[uid\]/g)].map((m) => m[1]).filter((i) => recs[i]?.on_topic); return json({ esearchresult: { count: hit.length, idlist: hit } }); }
      if (/\[ti\]/.test(p.term)) { const hit = p.term.split(' OR ').flatMap((g) => { const w = [...g.matchAll(/([a-z0-9]+)\[ti\]/g)].map((m) => m[1]); return Object.keys(recs).filter((i) => w.every((x) => recs[i].title.toLowerCase().includes(x))); }); return json({ esearchresult: { count: hit.length, idlist: hit } }); }
      const dois = [...p.term.matchAll(/"([^"]+)"\[doi\]/g)].map((m) => m[1]);
      if (dois.length) { const hits = Object.values(recs).filter((r) => r.articleids?.some((a) => a.idtype === 'doi' && dois.includes(a.value))); return json({ esearchresult: { count: hits.length, idlist: hits.map((r) => r.uid) } }); }
      for (const [k, v] of Object.entries(designCounts)) if (p.term.includes(k)) return json({ esearchresult: { count: v.count, idlist: v.ids } });
      if (/\[pt\]/.test(p.term)) return json({ esearchresult: { count: 0, idlist: [] } });
      return json({ esearchresult: { count, idlist: Object.keys(recs).filter((id) => recs[id].relevant) } });
    }
    if (url.pathname.endsWith('efetch.fcgi')) {
      const xml = p.id.split(',').filter((i) => recs[i]).map((i) => `<PubmedArticle><PMID Version="1">${i}</PMID><ArticleTitle>${recs[i].title}</ArticleTitle>${recs[i].abstract ? `<AbstractText Label="CONCLUSIONS">${recs[i].abstract}</AbstractText>` : ''}</PubmedArticle>`).join('');
      return { ok: true, status: 200, text: async () => `<PubmedArticleSet>${xml}</PubmedArticleSet>` };
    }
    // Like PubMed: an unknown number comes back as an entry that carries an error.
    const ids = p.id.split(','); const result = { uids: ids };
    for (const i of ids) result[i] = recs[i] ?? { uid: i, error: 'cannot get document summary' };
    return json({ result });
  };
}
const rec = (uid, year, pubtype, doi, extra = {}) => ({ uid, title: `Paper ${uid}`, source: 'J Bone Joint Surg Am', pubdate: `${year} Jan`, pubtype, articleids: doi ? [{ idtype: 'doi', value: doi }] : [], ...extra });

test('topic: the default scope is every JBJS journal, and the topic is required', () => {
  const q = buildQuery('acl', {});
  for (const j of ['J Bone Joint Surg Am', 'JBJS Rev', 'JB JS Open Access', 'JBJS Case Connect']) assert.ok(q.includes(`"${j}"[ta]`));
  assert.throws(() => buildQuery('  '));
  assert.equal(buildQuery('acl', { scope: 'all' }), '(acl)');
});

test('topic: levels by publication type, highest first', () => {
  assert.equal(designOf(['Journal Article', 'Meta-Analysis']), 'meta');
  assert.equal(designOf(['Journal Article', 'Randomized Controlled Trial']), 'rct');
  assert.equal(designOf(['Journal Article', 'Review']), 'review');
  assert.equal(designOf(['Journal Article']), 'study');
});

test('topic: says where the evidence runs out (no high-level evidence, and an old newest trial)', async () => {
  const none = await checkTopic('x', { fetch: pubmedStub({ count: 4 }), gap: 0 });
  assert.ok(none.runs_out.some((n) => n.includes('No article PubMed types as a guideline')));
  const empty = await checkTopic('x', { fetch: pubmedStub({ count: 0 }), gap: 0 });
  assert.ok(empty.runs_out[0].startsWith('Nothing in JBJS journals'));
  const old = await checkTopic('x', { now: '2026-10-20', gap: 0, fetch: pubmedStub({ designCounts: { '"Randomized Controlled Trial"[pt]': { count: 1, ids: ['1'] } }, recs: { 1: rec('1', 2012, ['Randomized Controlled Trial']) } }) });
  assert.ok(old.runs_out.some((n) => n.includes('from 2012')));
});

test('topic: an AI answer is checked citation by citation, and strong evidence it skipped is listed', async () => {
  const recs = {
    10: rec('10', 2024, ['Meta-Analysis'], '10.2106/jbjs.a'),
    11: rec('11', 2023, ['Randomized Controlled Trial'], '10.2106/jbjs.b'),
    20: rec('20', 2025, ['Meta-Analysis'], '10.1177/other'),
    30: rec('30', 2019, ['Retracted Publication', 'Journal Article'], '10.1000/retracted'),
  };
  const f = pubmedStub({ designCounts: { '"Meta-Analysis"[pt]': { count: 1, ids: ['10'] }, '"Randomized Controlled Trial"[pt]': { count: 1, ids: ['11'] } }, recs });
  const e = await checkTopic('x', { fetch: f, gap: 0 });
  const a = await checkAnswer('See 10.2106/JBJS.A, PMID: 20, doi 10.1000/retracted and 10.9999/made.up. (Smith et al., 2021)', e, { fetch: f, gap: 0 });
  const v = Object.fromEntries(a.cited.map((c) => [c.cited, c.verdict]));
  assert.equal(v['10.2106/jbjs.a'], 'IN_EVIDENCE');
  assert.equal(v['PMID 20'], 'REAL_OUTSIDE_SEARCH');
  assert.equal(v['10.1000/retracted'], 'RETRACTED');
  assert.equal(v['10.9999/made.up'], 'NOT_IN_PUBMED');
  assert.deepEqual(a.unverifiable, ['Smith et al., 2021']);
  assert.deepEqual(a.left_out.map((r) => r.pmid), ['11']);
  assert.ok(topicMarkdown(e, a).includes('not a finding of fabrication'));
});

test('topic: an answer with no identifiers passes nothing', async () => {
  const e = await checkTopic('x', { fetch: pubmedStub({ count: 1 }), gap: 0 });
  const a = await checkAnswer('Studies show it works (Jones, 2020).', e, { fetch: pubmedStub(), gap: 0 });
  assert.equal(a.cited.length, 0);
  assert.equal(a.counts.unverifiable, 1);
  assert.ok(topicMarkdown(e, a).includes('cites no DOI or PMID'));
});

test('topic: PubMed 429 is retried, other errors stop the check', async () => {
  let n = 0;
  const flaky = async (u) => (++n === 1 ? { ok: false, status: 429 } : pubmedStub({ count: 0 })(u));
  const e = await checkTopic('x', { fetch: flaky, gap: 0 });
  assert.equal(e.total, 0);
  await assert.rejects(checkTopic('x', { fetch: async () => ({ ok: false, status: 500 }), gap: 0 }), /500/);
});

test('topic: extractIds finds DOIs, PMIDs and pubmed links, and trims punctuation', () => {
  const x = extractIds('doi:10.2106/JBJS.25.01497. and https://pubmed.ncbi.nlm.nih.gov/41490410/ PMID 123456');
  assert.deepEqual(x.dois, ['10.2106/jbjs.25.01497']);
  assert.deepEqual(x.pmids.sort(), ['123456', '41490410']);
});

test('the site serves the same topic module the CLI runs (byte copy)', () => {
  assert.equal(readFileSync(new URL('../site/topic.mjs', import.meta.url), 'utf8'), readFileSync(new URL('../src/topic.mjs', import.meta.url), 'utf8'));
});

import { extractQuotes, parseAbstracts, groundedPrompt, squash } from '../src/topic.mjs';
test('quote gate: a real quote passes, an invented one under the same real PMID is caught, a bare quote has no source', async () => {
  const recs = { 50: rec('50', 2023, ['Randomized Controlled Trial'], '10.2106/jbjs.q', { abstract: 'There is no evidence that knee injections with PRP have superior effects when compared with placebo.' }) };
  const f = pubmedStub({ designCounts: { '"Randomized Controlled Trial"[pt]': { count: 1, ids: ['50'] } }, recs });
  const e = await checkTopic('x', { fetch: f, gap: 0 });
  const ans = 'It does not help: \u201cthere is NO evidence that knee injections with PRP have superior effects\u201d (PMID 50). '
    + 'Yet "PRP produced dramatically better outcomes than every other injection" (PMID 50). '
    + 'And "experts agree this is the best option for all patients".';
  const a = await checkAnswer(ans, e, { fetch: f, gap: 0 });
  assert.deepEqual(a.quotes.map((q) => q.verdict), ['QUOTE_IN_SOURCE', 'QUOTE_NOT_IN_ABSTRACT', 'QUOTE_NO_SOURCE']);
  assert.equal(a.counts.quotes_in_source, 1);
  assert.ok(topicMarkdown(e, a).includes('may be in the full text'));
});

test('quote gate: a paper with no abstract is never a pass', async () => {
  const recs = { 60: rec('60', 2020, ['Journal Article'], null) };
  const f = pubmedStub({ count: 1, recs: { 60: { ...recs[60], relevant: true } } });
  const e = await checkTopic('x', { fetch: f, gap: 0 });
  const a = await checkAnswer('"a long enough quoted claim with many words" (PMID 60)', e, { fetch: f, gap: 0 });
  assert.equal(a.quotes[0].verdict, 'QUOTE_NO_ABSTRACT');
});

test('quote extraction: short quotes are ignored; the nearest PMID after, else before, is the source', () => {
  const q = extractQuotes('PMID 11 says "this short one" and later "a quote with at least five real words" then PMID 22.');
  assert.equal(q.length, 1);
  assert.deepEqual(q[0].source, { pmid: '22' });
  assert.equal(parseAbstracts('<PubmedArticle><PMID>9</PMID><ArticleTitle>T</ArticleTitle></PubmedArticle>')['9'].has_abstract, false);
});

test('grounded prompt lists only retrieved records and makes "not enough information" a correct answer', async () => {
  const recs = { 70: rec('70', 2024, ['Meta-Analysis'], '10.1/x') };
  const e = await checkTopic('acl', { fetch: pubmedStub({ designCounts: { '"Meta-Analysis"[pt]': { count: 1, ids: ['70'] } }, recs }), gap: 0 });
  const p = groundedPrompt(e);
  assert.ok(p.includes('PMID 70'));
  assert.ok(p.includes('not enough information'));
  assert.ok(p.includes('exact words'));
});

test('quote gate: quoting a paper\'s own title is not support; its abstract is (positive control)', async () => {
  const recs = { 80: rec('80', 2022, ['Meta-Analysis'], '10.2106/jbjs.t', { title: 'Tranexamic acid in total knee replacement a meta analysis', abstract: 'Tranexamic acid reduced total blood loss by a mean of 591 ml without raising the rate of thrombosis.' }) };
  const f = pubmedStub({ designCounts: { '"Meta-Analysis"[pt]': { count: 1, ids: ['80'] } }, recs });
  const e = await checkTopic('x', { fetch: f, gap: 0 });
  const a = await checkAnswer('See "Tranexamic acid in total knee replacement a meta analysis" (PMID 80). It "reduced total blood loss by a mean of 591 ml" (PMID 80).', e, { fetch: f, gap: 0 });
  assert.deepEqual(a.quotes.map((q) => q.verdict), ['QUOTE_IS_TITLE', 'QUOTE_IN_SOURCE']);
  assert.ok(groundedPrompt(e).includes('not the title'));
});

import { ask, gateSentences, sentences, complete, askMarkdown, GATE_VERSION } from '../src/ask.mjs';
import { createHash } from 'node:crypto';

function askStub(reply, recs, extra = {}) {
  const pm = pubmedStub({ designCounts: { '"Meta-Analysis"[pt]': { count: 1, ids: ['80'] } }, recs });
  const calls = [];
  const f = async (u, init) => {
    if (String(u).includes('/chat/completions')) {
      calls.push({ u, init });
      return { ok: true, status: 200, json: async () => ({ choices: [{ finish_reason: extra.finish ?? 'stop', message: { content: reply } }], ...(extra.usage ? { usage: extra.usage } : {}) }) };
    }
    return pm(u);
  };
  f.calls = calls;
  return f;
}
const ASK_RECS = {
  80: rec('80', 2022, ['Meta-Analysis'], '10.2106/jbjs.t', { title: 'Tranexamic acid in total knee replacement a meta analysis', abstract: 'Tranexamic acid reduced total blood loss by a mean of 591 ml without raising the rate of thrombosis.' }),
  20: rec('20', 2019, ['Journal Article'], null, { abstract: 'Platelet rich plasma injections for knee osteoarthritis improved pain scores at six months.' }),
};

test('ask: each sentence gets one verdict; only an abstract quote under an evidence PMID is kept', async () => {
  const reply = [
    'TXA "reduced total blood loss by a mean of 591 ml" (PMID 80).',
    'Meta-analysis: "Tranexamic acid in total knee replacement a meta analysis" (PMID 80).',
    'It "eliminated the need for transfusion in every patient studied" (PMID 80).',
    'PRP "improved pain scores at six months" in a related paper (PMID 20).',
    'TXA is safe for everyone.',
    'There is not enough information on dosing in these records.',
  ].join('\n');
  const f = askStub(reply, ASK_RECS);
  const r = await ask('txa tka', { fetch: f, gap: 0, baseUrl: 'http://model.local/v1', model: 'm', apiKey: 'sk-test-not-real', now: '2026-10-21T00:00:00Z' });
  assert.deepEqual(r.gated.map((g) => g.verdict), ['KEPT', 'LISTED', 'STRUCK', 'STRUCK', 'UNCITED', 'ABSTAINED']);
  assert.match(r.gated[2].reason, /not in the cited abstract/);
  assert.match(r.gated[3].reason, /outside the retrieved records/);
  assert.deepEqual([r.receipt.kept, r.receipt.listed, r.receipt.struck, r.receipt.uncited, r.receipt.abstained], [1, 1, 2, 1, 1]);
  assert.equal(r.receipt.gate, GATE_VERSION);
  // the receipt hash covers everything else in it, and the key and endpoint are never recorded
  const { receipt_sha256, ...body } = r.receipt;
  assert.equal(receipt_sha256, createHash('sha256').update(JSON.stringify(body)).digest('hex'));
  assert.equal(r.receipt.reply_sha256, createHash('sha256').update(reply).digest('hex'));
  const md = askMarkdown(r);
  assert.ok(!JSON.stringify(r.receipt).includes('sk-test') && !md.includes('sk-test') && !md.includes('model.local'));
  assert.equal(f.calls[0].init.headers.authorization, 'Bearer sk-test-not-real');
  assert.ok(md.includes('Listed papers, no claim checked (1)'));
});

test('ask: an empty or cut-off model reply is an error, never "nothing survived"', async () => {
  await assert.rejects(ask('txa', { fetch: askStub('', ASK_RECS, { finish: 'length' }), gap: 0, baseUrl: 'http://m/v1', model: 'm' }), /no answer text \(finish_reason: length\)/);
  await assert.rejects(ask('txa', { fetch: askStub('TXA "reduced total blood loss by a mean', ASK_RECS, { finish: 'length' }), gap: 0, baseUrl: 'http://m/v1', model: 'm' }), /cut off/);
  await assert.rejects(complete('p', { fetch: async () => ({ ok: true }) }), /ORTHOHARNESS_BASE_URL/);
  // positive control: the same stub with a normal reply runs
  const ok = await complete('p', { baseUrl: 'http://m/v1', model: 'm', fetch: askStub('fine.', ASK_RECS) });
  assert.equal(ok, 'fine.');
});

test('ask: reasoning_effort is sent only when set; thinking blocks are stripped', async () => {
  const f = askStub('<think>long private reasoning</think>Answer.', ASK_RECS);
  assert.equal(await complete('p', { baseUrl: 'http://m/v1', model: 'm', fetch: f }), 'Answer.');
  await complete('p', { baseUrl: 'http://m/v1', model: 'm', reasoningEffort: 'none', fetch: f });
  const bodies = f.calls.map((c) => JSON.parse(c.init.body));
  assert.equal('reasoning_effort' in bodies[0], false);
  assert.equal(bodies[1].reasoning_effort, 'none');
});

test('sentences: quotes and "et al." do not split a sentence', () => {
  assert.deepEqual(sentences('Smith et al. found "a drop. then a rise" here (PMID 1). Next one.'), ['Smith et al. found "a drop. then a rise" here (PMID 1).', 'Next one.']);
  assert.equal(gateSentences('', { cited: [], quotes: [] }).length, 0);
});

test('ask: the model is shown each record\'s abstract, so it can quote it; a record with none says so', async () => {
  const recs = { ...ASK_RECS, 81: { ...rec('81', 2021, ['Journal Article'], null), relevant: true } };
  const f = askStub('There is not enough information.', recs);
  const r = await ask('txa', { fetch: f, gap: 0, baseUrl: 'http://m/v1', model: 'm' });
  assert.ok(r.prompt.includes('Abstract: Tranexamic acid reduced total blood loss by a mean of 591 ml'));
  assert.ok(r.prompt.includes('Abstract: none in PubMed (do not quote this record)'));
  assert.equal(r.receipt.abstracts_given, 1);
  // without abstracts the prompt carries titles only (the site preview and old callers)
  assert.ok(!groundedPrompt(r.evidence).includes('Abstract:'));
});

test('ask: a prompt the server cut short is an error; a full one passes (positive control)', async () => {
  const long = 'x'.repeat(8000);
  await assert.rejects(complete(long, { baseUrl: 'http://m/v1', model: 'm', fetch: askStub('ok.', ASK_RECS, { usage: { prompt_tokens: 500 } }) }), /context window cut/);
  assert.equal(await complete(long, { baseUrl: 'http://m/v1', model: 'm', fetch: askStub('ok.', ASK_RECS, { usage: { prompt_tokens: 2000 } }) }), 'ok.');
});

test('quote gate: hex entities like &#xb1; (±) match, and a short quote never pairs with the next one', async () => {
  const xml = '<PubmedArticle><PMID>90</PMID><ArticleTitle>T</ArticleTitle><AbstractText>Blood loss was 348.1 &#xb1; 158.2 mL on day 1 &#x2264; day 3.</AbstractText></PubmedArticle>';
  const a = parseAbstracts(xml)['90'];
  assert.ok(a.abstract.includes(squash('Blood loss was 348.1 ± 158.2 mL on day 1')));
  assert.ok(!a.abstract.includes('xb1'));
  const q = extractQuotes('TXA is "effective and safe" (PMID 1) and "safe in patients with a history of coronary disease" (PMID 2).');
  assert.deepEqual(q.map((x) => [x.quote, x.source.pmid]), [['safe in patients with a history of coronary disease', '2']]);
});

test('the check page imports topic.mjs by its content hash, so a cached old module can never load with a new page', () => {
  const page = readFileSync(new URL('../site/check.html', import.meta.url), 'utf8');
  const h = createHash('sha256').update(readFileSync(new URL('../src/topic.mjs', import.meta.url))).digest('hex').slice(0, 12);
  assert.ok(page.includes(`from '/topic.mjs?v=${h}'`), `update the import in site/check.html to /topic.mjs?v=${h}`);
});

import { claimFlags, sourceFlags, conclusionOf } from '../src/topic.mjs';
// The proportion gate, on the case that prompted it (Billi, 2026-10-21; Momtazmanesh et al., Radiology 2026, PMID 42770818).
const BONE = 'Lower vBMD was associated with faster decline in the global cognitive composite (P = .002), although this did not survive false discovery rate correction. Conclusion Lower vBMD from noncontrast chest CT was associated with modestly accelerated regional WM injury and faster cognitive decline, suggesting utility for detecting accelerated brain aging. ClinicalTrials.gov: NCT00005487';
const OBS = { pmid: '1', design: 'study' };
test('proportion: a sentence stronger than its source is flagged; the careful one passes', () => {
  assert.deepEqual(claimFlags('Bone density is strongly linked to brain aging (PMID 1).', OBS, BONE), ['STRONGER_THAN_SOURCE']);
  assert.deepEqual(claimFlags('Lower vBMD was associated with modestly faster cognitive decline in this cohort (PMID 1).', OBS, BONE), []);
});
test('proportion: detection without reported accuracy, and a dropped limit', () => {
  assert.deepEqual(claimFlags('Chest CT bone density can detect brain aging (PMID 1).', OBS, BONE), ['PREDICTION_WITHOUT_ACCURACY', 'QUALIFIER_DROPPED']);
  assert.deepEqual(claimFlags('Chest CT bone density can detect brain aging (PMID 1).', OBS, BONE + ' AUC 0.81.'), ['QUALIFIER_DROPPED']);
});
test('proportion: doubt past the source is flagged as well as a promise', () => {
  assert.deepEqual(claimFlags('There is no evidence bone density relates to cognition (PMID 1).', OBS, BONE), ['DOUBT_PAST_SOURCE']);
});
test('proportion: cause from an observational design, but not from a trial', () => {
  assert.deepEqual(claimFlags('Low bone density causes cognitive decline (PMID 1).', OBS, 'An effect was seen.'), ['CAUSAL_FROM_OBSERVATIONAL']);
  assert.deepEqual(claimFlags('Tranexamic acid prevents transfusion (PMID 1).', { pmid: '1', design: 'rct' }, 'An effect was seen.'), []);
});
test('proportion: the source\'s own conclusion, the sentence that travels', () => {
  assert.match(conclusionOf(BONE), /^Lower vBMD from noncontrast/);
  assert.doesNotMatch(conclusionOf(BONE), /ClinicalTrials/);
  assert.deepEqual(sourceFlags(OBS, BONE), ['CONCLUSION_PREDICTS_WITHOUT_ACCURACY']);
});
test('proportion: checkAnswer reports claims and sources end to end', async () => {
  const recs = { 70: rec('70', 2026, ['Journal Article', 'Observational Study'], null, { abstract: BONE }) };
  const e = await checkTopic('bone brain', { fetch: pubmedStub({ recs }), gap: 0 });
  const a = await checkAnswer('Bone density is strongly linked to brain aging (PMID 70). It is a modest association (PMID 70).', e, { fetch: pubmedStub({ recs }), gap: 0 });
  assert.equal(a.proportion.claims.length, 2);
  assert.deepEqual(a.proportion.claims[0].flags, ['STRONGER_THAN_SOURCE']);
  assert.deepEqual(a.proportion.claims[1].flags, []);
  assert.equal(a.counts.claims_flagged, 1);
  assert.match(topicMarkdown(e, a), /says it more strongly than the abstract/);
});

test('the check page runs the same sentence gate as the CLI (one function, browser-safe)', async () => {
  const t = await import('../src/topic.mjs'); const a = await import('../src/ask.mjs');
  assert.equal(t.gateSentences, a.gateSentences);
  assert.ok(readFileSync(new URL('../site/check.html', import.meta.url), 'utf8').includes('answerView(a, answer)'));
  assert.match(readFileSync(new URL('../src/topic.mjs', import.meta.url), 'utf8'), /const gate = gateSentences\(answer, a, \{ strict: false \}\)/);
});

test('topic: a browser-style network failure (a 429 with no CORS header) is retried like a 429', async () => {
  let n = 0;
  const f = async (u) => { if (++n === 1) throw new TypeError('Failed to fetch'); return pubmedStub({ count: 2 })(u); };
  const e = await checkTopic('x', { fetch: f, gap: 0 });
  assert.equal(e.total, 2);
  assert.ok(n > 1);
});

// Answer first (2026-12-21): an answer is checked on its own, by number and by title.
import { linkRefs, statedTitles, titleFits, answerSummary } from '../src/topic.mjs';
const PAPERS = {
  100: { ...rec('100', 2013, ['Randomized Controlled Trial'], '10.1000/sham'), title: 'Arthroscopic partial meniscectomy versus sham surgery for a degenerative meniscal tear.', abstract: 'Outcomes after surgery were no better than those after a sham procedure.' },
  101: { ...rec('101', 2008, ['Journal Article'], '10.1000/scan'), title: 'Incidental meniscal findings on knee MRI in middle-aged and elderly persons.', abstract: 'Incidental meniscal findings are common in the general population.' },
};
const checkAlone = (t) => checkAnswer(t, null, { fetch: pubmedStub({ recs: PAPERS }), gap: 0 });
const verdicts = (a) => Object.fromEntries(a.cited.map((c) => [c.cited, c.verdict]));

test('an answer is checked with no topic: real is REAL, and nothing is said to be left out', async () => {
  const a = await checkAlone('Surgery was "no better than those after a sham procedure" (PMID 100). See doi 10.9999/none.');
  assert.deepEqual(verdicts(a), { 'PMID 100': 'REAL', '10.9999/none': 'NOT_IN_PUBMED' });
  assert.deepEqual(a.left_out, []);
  assert.equal(gateSentences('Surgery was "no better than those after a sham procedure" (PMID 100).', a)[0].verdict, 'KEPT');
  assert.match(answerSummary(a)[0], /^1 of 2 citations is not in PubMed\. 1 is a real number with no title to compare\./);
});

test('a real number under another paper\'s title is caught, in a reference list, a link and a quoted title', async () => {
  for (const t of [
    'Surgery works [1].\n\nReferences\n1. Smith J, Jones K. Meniscectomy prevents later knee arthroplasty in athletes. N Engl J Med. 2019. PMID: 101',
    'Shown in [Meniscectomy prevents later knee arthroplasty in athletes](https://doi.org/10.1000/scan).',
    'According to "Meniscectomy prevents arthroplasty: a randomized trial" (PMID 101), surgery works.',
  ]) assert.deepEqual(Object.values(verdicts(await checkAlone(t))), ['WRONG_TITLE'], t);
});

test('a correct reference is never called a wrong title, however it is written', async () => {
  for (const line of [
    '1. Englund M, Guermazi A, Gale D, et al. Incidental meniscal findings on knee MRI in middle-aged and elderly persons. N Engl J Med. 2008;359(11):1108-15. PMID: 101',
    '[1] Englund, M., Guermazi, A. (2008). Incidental Meniscal Findings on Knee MRI in Middle-Aged and Elderly Persons. New England Journal of Medicine. https://doi.org/10.1000/scan',
    '- **Englund et al. 2008** "Incidental meniscal findings on knee MRI in middle-aged and elderly persons" PMID 101',
    '1. Englund M, Guermazi A, Gale D, Hunter DJ, Aliabadi P, Clancy M. N Engl J Med. 2008;359:1108-15. PMID 101',
    '1. PMID 101',
  ]) assert.deepEqual([...new Set(Object.values(verdicts(await checkAlone(`Tears are common [1].\n\n## References\n${line}`))))], ['REAL'], line);
  assert.ok(titleFits('[Meniskus und Alter in der Praxis].', 'something else entirely here'));
});

test('a numbered citation is followed to its paper, and the list itself is not graded as claims', async () => {
  const t = 'Surgery was "no better than those after a sham procedure".[1] Scans mislead [1, 2]. Nothing cited here.\n\n**References:**\n1. PMID 100\n2. doi:10.1000/scan';
  const a = await checkAlone(t);
  const g = gateSentences(t, a);
  assert.deepEqual(g.map((x) => x.verdict), ['KEPT', 'STRUCK', 'UNCITED']);
  assert.match(g[1].text, /PMID 100 ; 10\.1000\/scan/);
  assert.equal(a.quotes[0].verdict, 'QUOTE_IN_SOURCE');
});

test('a numbered list of claims with no reference heading is left alone, and an entry with no number is reported', async () => {
  const t = '1. Surgery works (PMID 100)\n2. Scans mislead (PMID 101)';
  assert.deepEqual(linkRefs(t), { body: t, refs: [] });
  const a = await checkAlone('It works [1].\n\nSources\n1. Smith J. A paper with no identifier. 2019.');
  assert.equal(a.unverifiable.length, 1);
  assert.equal(statedTitles('It works [1].\n\nSources\n1. Smith J. A paper with no identifier. 2019.').length, 0);
});

test('the check page: the answer comes first, no topic is prefilled, and the result precedes the evidence', () => {
  const page = readFileSync(new URL('../site/check.html', import.meta.url), 'utf8');
  assert.ok(page.indexOf('id="answer"') < page.indexOf('id="topic"'));
  assert.doesNotMatch(/<input[^>]*id="topic"[^>]*>/.exec(page)[0], /\bvalue=|\brequired\b/);
  assert.ok(page.indexOf("'The answer you pasted'") < page.indexOf('e.total.toLocaleString()'));
});

test('proportion: a sentence that claims no effect is not said to drop a limit; one that does is', () => {
  const abs = 'There were no significant differences between groups.';
  assert.deepEqual(claimFlags('The operation is common, "yet rigorous evidence of its efficacy is lacking".', { design: 'rct' }, abs), []);
  assert.ok(claimFlags('Surgery was better than sham.', { design: 'rct' }, abs).includes('QUALIFIER_DROPPED'));
  assert.deepEqual(claimFlags('Surgery was no better than sham.', { design: 'rct' }, abs), []);
});

test('no praise is given when no strong evidence was shown, or when the answer cites none of it', async () => {
  const praise = /It cites every guideline/;
  const recs = { 100: PAPERS[100] };
  const some = pubmedStub({ recs, designCounts: { '"Randomized Controlled Trial"[pt]': { count: 1, ids: ['100'] } } });
  const run = async (f, t) => { const e = await checkTopic('x', { fetch: f, gap: 0 }); return topicMarkdown(e, await checkAnswer(t, e, { fetch: f, gap: 0 })); };
  assert.doesNotMatch(await run(pubmedStub({ count: 0 }), 'Some answer with no citation at all.'), praise);
  assert.doesNotMatch(await run(pubmedStub({ count: 0, recs }), 'Surgery helps (PMID 100).'), praise);
  assert.doesNotMatch(await run(some, 'Some answer with no citation at all.'), praise);
  assert.match(await run(some, 'Surgery was no better (PMID 100).'), praise);
  assert.match(readFileSync(new URL('../site/check.html', import.meta.url), 'utf8'), /a\.left_out\.length\)[\s\S]{0,80}else if \(e && citesAllStrong\(e, a\)\)/);
});

// Round one (2026-12-22): each fault below was first repeated on the live page.
import { quoteMatch, authorYears, answerView, doneLine, leftOutTitle, personDetails, yearProblem, answerMarkdown, sentencesWithIds } from '../src/topic.mjs';

test('identifiers: brackets inside a DOI, markdown round it, and PMIDs the way answers write them', () => {
  const d = (t) => extractIds(t).dois, m = (t) => extractIds(t).pmids;
  assert.deepEqual(d('(doi:10.1016/S2468-1253(25)00133-5)'), ['10.1016/s2468-1253(25)00133-5']);
  assert.deepEqual(d('**10.2106/JBJS.25.01497**'), ['10.2106/jbjs.25.01497']);
  assert.deepEqual(d('[x](https://doi.org/10.1016/S0140-6736(05)67728-8).'), ['10.1016/s0140-6736(05)67728-8']);
  assert.deepEqual(d('https://doi.org/10.1016/S0140-6736%2805%2967728-8'), ['10.1016/s0140-6736(05)67728-8']);
  assert.deepEqual(m('**PMID:** 12345678'), ['12345678']);
  assert.deepEqual(m('PMIDs: 12345678, 23456789 and 34567890'), ['12345678', '23456789', '34567890']);
  assert.deepEqual(m('PMID: 12345678; 23456789'), ['12345678', '23456789']);
  assert.deepEqual(m('PMID 12345678, 2019 cohort'), ['12345678']);
  assert.deepEqual(m('[PMID 12345678](https://pubmed.ncbi.nlm.nih.gov/12345678/) https://www.ncbi.nlm.nih.gov/pubmed/23456789'), ['12345678', '23456789']);
});

test('quotes: a changed sign or number, a dropped "no", and what still passes', () => {
  const a = 'Pain was lower after surgery (P < .05). The difference was -2.1 points (95% CI, -7.2 to 4.0). There were no significant differences between the two groups. It was not cheaper, but significant differences in cost remained small.';
  assert.equal(quoteMatch('pain was lower after surgery (P < 0.05)', a), 'FOUND');
  assert.equal(quoteMatch('pain was lower after surgery (P > .05)', a), 'CHANGED');
  assert.equal(quoteMatch('the difference was 2.1 points (95% CI, -7.2 to 4.0)', a), 'CHANGED');
  assert.equal(quoteMatch('the difference was −2.1 points (95% CI, −7.2 to 4.0)', a), 'FOUND');
  assert.equal(quoteMatch('the difference was -3.1 points (95% CI, -7.2 to 4.0)', a), 'CHANGED');
  assert.equal(quoteMatch('significant differences between the two groups', a), 'DROPS_NO');
  assert.equal(quoteMatch('no significant differences between the two groups', a), 'FOUND');
  assert.equal(quoteMatch('significant differences in cost remained small', a), 'FOUND');
  assert.equal(quoteMatch('surgery was clearly superior at every point', a), null);
  assert.equal(quoteMatch('a physical barrier for the immune system', 'Biofilm is not only a physical barrier for the immune system.'), 'FOUND');
});

const R1 = {
  200: { ...rec('200', 2020, ['Randomized Controlled Trial'], '10.1000/a'), title: 'Exercise or surgery for a torn meniscus', abstract: 'There were no significant differences between the two groups at one year.', on_topic: true },
  201: { ...rec('201', 2021, ['Journal Article'], '10.1000/b'), title: 'A letter with no abstract at all' },
  202: { ...rec('202', 2022, ['Retracted Publication', 'Journal Article'], '10.1000/c'), title: 'A withdrawn paper on stem cells', abstract: 'Stem cells offer a promising strategy for the treatment of arthritis.' },
};
const view = async (t, over) => { const a = await checkAnswer(t, null, { fetch: pubmedStub({ recs: R1 }), gap: 0, ...over }); return { a, v: answerView(a, t), text: JSON.stringify(answerView(a, t)) }; };
const group = (v, name) => v.groups.find((g) => g.title === name)?.rows ?? [];

test('the page: a paper with no abstract earns no comparison, and a retracted one earns nothing green', async () => {
  const none = await view('Surgery clearly prevents arthritis (PMID 201).');
  assert.ok(none.v.words.rows.some((r) => r.tag === 'Not compared'));
  assert.match(none.v.words.note, /^0 of 0/);
  const gone = await view('Cells "offer a promising strategy for the treatment of arthritis" (PMID 202).');
  assert.deepEqual(group(gone.v, 'Found'), []);
  assert.deepEqual(group(gone.v, 'Look at these first').map((r) => r.tag), ['Retracted', 'From a retracted paper']);
  assert.deepEqual(gone.a.proportion.claims, []);
});

test('the page: a quote beside a missing number says so; a missing number has a link to open', async () => {
  const { a, v } = await view('It was "clearly superior to sham surgery at every point" (PMID 99999999).');
  assert.equal(a.quotes[0].verdict, 'QUOTE_SOURCE_NOT_FOUND');
  assert.equal(group(v, 'Look at these first')[0].link.url, 'https://pubmed.ncbi.nlm.nih.gov/99999999/');
  assert.equal((await view('It was "clearly superior to sham surgery at every point" indeed.')).a.quotes[0].verdict, 'QUOTE_NO_SOURCE');
});

test('the page: an honest cited sentence with no quote is never struck; the ask loop still strikes it', async () => {
  const t = 'Exercise works as well as surgery (PMID 200). It is safe (PMID 201).';
  const { a, v } = await view(t);
  assert.deepEqual(group(v, 'Look at these first'), []);
  assert.deepEqual(v.sentences, []);
  assert.match(v.no_quotes, /quotes nothing/);
  assert.deepEqual(gateSentences(t, a, { strict: false }).map((g) => g.verdict), ['NO_QUOTE', 'NO_QUOTE']);
  assert.deepEqual(gateSentences(t, a).map((g) => g.verdict), ['STRUCK', 'STRUCK']);
});

test('saying "not enough information" does not excuse a made-up citation', async () => {
  const t = 'There is not enough information on dosing, but surgery works (PMID 99999999). There is not enough information.';
  assert.deepEqual(gateSentences(t, (await view(t)).a).map((g) => g.verdict), ['STRUCK', 'ABSTAINED']);
});

test('a sentence is compared with every paper it cites', async () => {
  const { a } = await view('Surgery prevents arthritis (PMID 200, PMID 201).');
  assert.deepEqual(a.proportion.claims.map((c) => c.record.pmid), ['200', '201']);
});

test('PubMed errors are "not checked", never "not in PubMed"', async () => {
  const good = pubmedStub({ recs: R1 });
  const json = (b) => ({ ok: true, status: 200, json: async () => b });
  await assert.rejects(checkAnswer('PMID 200', null, { gap: 0, fetch: async () => json({ error: 'backend failed' }) }), /error instead of a result/);
  const silent = await checkAnswer('PMID 200 and PMID 201', null, { gap: 0, fetch: async (u) => (u.includes('esummary') ? json({ result: { uids: ['200'], 200: R1[200] } }) : good(u)) });
  assert.deepEqual(verdicts(silent), { 'PMID 200': 'REAL', 'PMID 201': 'NOT_CHECKED' });
  const doi = await checkAnswer('PMID 200 and doi 10.1000/b', null, { gap: 0, fetch: async (u) => (u.includes('esearch') ? json({ esearchresult: { ERROR: 'x' } }) : good(u)) });
  assert.deepEqual(verdicts(doi), { 'PMID 200': 'REAL', '10.1000/b': 'NOT_CHECKED' });
  await assert.rejects(checkTopic('x', { gap: 0, fetch: async () => json({ error: 'backend failed' }) }));
});

test('when only the abstracts fail, the citations still stand', async () => {
  const good = pubmedStub({ recs: R1 });
  const { a, v } = await view('It found "no significant differences between the two groups" (PMID 200).', { fetch: async (u) => (u.includes('efetch') ? { ok: false, status: 500 } : good(u)) });
  assert.equal(a.cited[0].verdict, 'REAL');
  assert.equal(a.quotes[0].verdict, 'QUOTE_NOT_CHECKED');
  assert.equal(a.abstracts_failed, true);
  assert.equal(group(v, 'Look at these first').length, 0);
});

test('a request that hangs is given up, and Stop ends it at once', async () => {
  const hang = () => new Promise(() => {});
  await assert.rejects(checkAnswer('PMID 200', null, { fetch: hang, gap: 0, timeout: 15 }), /did not answer/);
  const ctl = new AbortController(); setTimeout(() => ctl.abort(), 10);
  await assert.rejects(checkAnswer('PMID 200', null, { fetch: hang, gap: 0, signal: ctl.signal }), (e) => e.stopped === true);
});

test('a paper that matches the topic but is not among those shown is not called off topic', async () => {
  const f = pubmedStub({ recs: R1 });
  const e = await checkTopic('x', { fetch: f, gap: 0 });
  assert.deepEqual(verdicts(await checkAnswer('PMID 200 and PMID 201', e, { fetch: f, gap: 0 })), { 'PMID 200': 'MATCHES_TOPIC', 'PMID 201': 'REAL_OUTSIDE_SEARCH' });
  assert.deepEqual(verdicts(await checkAnswer('PMID 200', e, { fetch: f, gap: 0, strict: true })), { 'PMID 200': 'REAL_OUTSIDE_SEARCH' });
  assert.match(leftOutTitle({ levels: [{ id: 'meta', count: 84, records: [] }] }, { left_out: [1, 2] }), /\(2, from the newest 5 at each level; 84 exist\)/);
});

test('every source named without a number is listed, and author-year is followed to its reference', async () => {
  assert.deepEqual(authorYears('Smith et al. (2019), (Smith & Jones, 2018; Lee 2021), Müller et al., 2020 and (January 2019).').map((x) => x.text), ['Smith et al. (2019)', 'Smith & Jones, 2018', 'Lee 2021', 'Müller et al., 2020']);
  const t = 'Exercise works (Smith et al., 2020). Others disagree (Lee, 2021).\n\nReferences\nSmith, J., & Jones, K. (2020). Exercise or surgery for a torn meniscus. Knee. https://doi.org/10.1000/a';
  const { a } = await view(t);
  assert.deepEqual(a.unverifiable, ['Lee, 2021']);
  assert.match(gateSentences(t, a)[0].text, /10\.1000\/a/);
});

test('one sentence splitter: initials and "et al." do not break a sentence', () => {
  assert.deepEqual(sentencesWithIds('Smith et al. (PMID 1) found X. As J. Smith showed, X (PMID 2).').map((x) => x.text), ['Smith et al. (PMID 1) found X.', 'As J. Smith showed, X (PMID 2).']);
});

test('the Done line is written from the counts', async () => {
  assert.doesNotMatch(doneLine({}, null), /looked up|answer/);
  const { a } = await view('Exercise works (PMID 200). So said Lee et al. (2021).');
  assert.match(doneLine(null, a), /^1 of 1 numbered reference was looked up in PubMed\. 1 source has no number or full reference and was not checked\./);
  assert.match(doneLine(null, (await view('No source at all.')).a), /names no source/);
});

test('the year box and the topic box are checked before anything is sent', () => {
  const now = new Date('2026-12-22');
  for (const bad of ['20', '2o15', '3050']) assert.match(yearProblem(bad, now), /four-digit year/);
  for (const ok of ['', '2015', '2026']) assert.equal(yearProblem(ok, now), null);
  for (const bad of ['TKA, DOB 3/14/1950', 'knee 03/14/2024', 'MRN 48213 hip', 'Mrs. Test hip pain', 'call 415-555-0100']) assert.ok(personDetails(bad).length, bad);
  for (const ok of ['ACL 2015', 'rotator cuff repair over age 65', 'COVID-19 hip fracture 2020-2022', 'ankle 2-0 vicryl', 'total knee arthroplasty since March 2020']) assert.deepEqual(personDetails(ok), [], ok);
  assert.deepEqual(personDetails('1. Smith J. Knee. 2013 Dec 26;369(26):2515-24. doi:10.1016/S2468-1253(25)00133-5. Accessed March 3, 2024. PMID: 24369076', { answer: true }), []);
  assert.deepEqual(personDetails('MRN: 48213 asked', { answer: true }), ['a record number']);
});

test('the pasted answer never appears in a request, only its numbers', async () => {
  const seen = []; const f = pubmedStub({ recs: R1 });
  await checkAnswer('Zebrafish marker "words in a quote that must stay here" (PMID 200). Smith et al. (2019).', null, { gap: 0, fetch: (u) => { seen.push(decodeURIComponent(u)); return f(u); } });
  assert.ok(seen.length >= 2);
  assert.ok(!seen.some((u) => /zebrafish|marker|stay here|smith/i.test(u)));
});

// Round three (2026-12-23): on the live page, real and invented references with no number all read "Not checked".
import { refTitle } from '../src/topic.mjs';
const R3 = {
  300: { ...rec('300', 2013, ['Randomized Controlled Trial'], '10.1000/s'), title: 'Arthroscopic partial meniscectomy versus sham surgery for a degenerative meniscal tear.', authors: [{ name: 'Sihvonen R' }, { name: 'Paavola M' }], abstract: 'The outcomes were no better than those after a sham surgical procedure.' },
  301: { ...rec('301', 2008, ['Journal Article'], '10.1000/i'), title: 'Incidental meniscal findings on knee MRI in middle-aged and elderly persons.', authors: [{ name: 'Englund M' }, { name: 'Guermazi A' }] },
  302: { ...rec('302', 2020, ['Retracted Publication'], '10.1000/r'), title: 'Stem cells restore cartilage in the ageing knee', authors: [{ name: 'Fang Y' }] },
};
const run3 = async (refs, body = 'It works [1].', over = {}) => { const t = `${body}\n\nReferences\n${refs}`; const a = await checkAnswer(t, null, { fetch: pubmedStub({ recs: R3 }), gap: 0, ...over }); return { a, v: answerView(a, t), t }; };

test('the title is read out of a reference in the shapes AI answers use', () => {
  const want = /^Arthroscopic partial meniscectomy versus sham surgery for a degenerative meniscal tear$/;
  for (const t of [
    'Sihvonen R, Paavola M, Malmivaara A, et al. Arthroscopic partial meniscectomy versus sham surgery for a degenerative meniscal tear. N Engl J Med. 2013;369(26):2515-24.',
    'Sihvonen, R., Paavola, M., & Malmivaara, A. (2013). Arthroscopic partial meniscectomy versus sham surgery for a degenerative meniscal tear. New England Journal of Medicine, 369(26), 2515-2524.',
    'Sihvonen et al. (2013). "Arthroscopic partial meniscectomy versus sham surgery for a degenerative meniscal tear." N Engl J Med.',
    '**Sihvonen R et al.** *Arthroscopic partial meniscectomy versus sham surgery for a degenerative meniscal tear*. NEJM 2013',
  ]) assert.match(refTitle(t) ?? '', want, t);
  assert.equal(refTitle('Smith J, Jones K. N Engl J Med. 2013;369:1-9.'), null);
  assert.equal(refTitle('Prabhath A, et al. Big D. Int J Pharm. 2018;544:358-371.'), null);
  assert.equal(refTitle('Zaina, F., Carragee, E. (2016). ACL reconstruction. The Cochrane database of systematic reviews, 2016.'), null);
  assert.equal(refTitle('American Academy of Orthopaedic Surgeons. Management of hip fractures in older adults. 2021.'), 'Management of hip fractures in older adults');
});

test('a reference with no number: found, wrong authors, or no such title', async () => {
  const { a, v } = await run3([
    '1. Sihvonen R, Paavola M, et al. Arthroscopic partial meniscectomy versus sham surgery for a degenerative meniscal tear. N Engl J Med. 2013;369(26):2515-24.',
    '2. Carter J, Nguyen L. Arthroscopic partial meniscectomy versus sham surgery for a degenerative meniscal tear. JAMA. 2021;325:44-52.',
    '3. Harlow T. Early meniscectomy halves the need for knee arthroplasty: a randomized trial. J Bone Joint Surg Am. 2019;101(4):301-9.',
    '4. Fang Y. Stem cells restore cartilage in the ageing knee. J Orthop. 2020;1:1-9.',
  ].join('\n'), 'It was "no better than those after a sham surgical procedure" [1]. Others agree [2, 3].');
  assert.deepEqual(verdicts(a), { 'PMID 300': 'REAL', 'PMID 302': 'RETRACTED' });
  assert.deepEqual(a.by_title.map((x) => x.verdict), ['TITLE_OTHER', 'TITLE_NOT_FOUND']);
  assert.deepEqual(a.unverifiable, []);
  assert.deepEqual(v.groups.find((g) => g.title === 'Look at these first').rows.map((r) => r.tag), ['Retracted', 'Wrong authors or year', 'Title not in PubMed']);
  assert.match(v.groups[0].rows[1].say, /The authors and the year are different/);
  assert.match(v.groups.find((g) => g.title === 'Found').rows[0].text, /^Found by its title: PMID 300/);
  assert.equal(v.sentences[0].tag, 'Quote found');
  assert.equal(v.summary[0], '3 of 4 citations need a look: 1 cited by a title PubMed does not have, 1 given the wrong authors or year, 1 retracted. 1 is real. This does not check what the answer says about it.');
  assert.match(doneLine(null, a), /^4 of 4 references with no number were looked up by title\./);
});

test('a reference with no number and no heading above it is still looked up; a wrong year is named', async () => {
  const t = 'Findings are common.\n\n1. Englund M, Guermazi A. Incidental meniscal findings on knee MRI in middle-aged and elderly persons. N Engl J Med. 2017;359(11):1108-15.';
  const a = await checkAnswer(t, null, { fetch: pubmedStub({ recs: R3 }), gap: 0 });
  assert.deepEqual(a.by_title.map((x) => [x.verdict, x.differs]), [['TITLE_OTHER', { author: true, year: false }]]);
});

test('a title is "not checked" when PubMed errs, and the ask loop never looks titles up', async () => {
  const good = pubmedStub({ recs: R3 }), ref = '1. Harlow T. Early meniscectomy halves the need for knee arthroplasty. J Bone Joint Surg Am. 2019;101(4):301-9.';
  const { a } = await run3(ref, 'x [1].', { fetch: async (u) => (/%5Bti%5D/.test(u) ? { ok: true, status: 200, json: async () => ({ error: 'backend failed' }) } : good(u)) });
  assert.deepEqual(a.by_title.map((x) => x.verdict), ['TITLE_NOT_CHECKED']);
  const s = await run3(ref, 'x [1].', { strict: true });
  assert.deepEqual(s.a.by_title, []); assert.equal(s.a.unverifiable.length, 1);
});

test('only titles of references go to PubMed: no sentence, no author, and nothing from an entry with a patient detail', async () => {
  const seen = [], f = pubmedStub({ recs: R3 });
  await run3('1. Quillfeather R. Zebrafish models of tendon healing. Tendon J. 2019;1:1-9.\n2. Clinic note MRN 48213. Secret surgical history of one person. 2020;1:1.', 'Marigold sentence stays here [1].', { fetch: (u) => { seen.push(decodeURIComponent(u)); return f(u); } });
  assert.ok(seen.some((u) => /zebrafish\[ti\]/.test(u)));
  assert.ok(!seen.some((u) => /marigold|quillfeather|secret|48213/i.test(u)));
});
