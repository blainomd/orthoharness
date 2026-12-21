import { createHash } from 'node:crypto';
import { DECISIONS, caseSetHash } from './cases.mjs';

// The panel step: surgeons read the cases blind, one stage at a time, and their votes are counted.
// Nothing here says a case set is validated. It says who agreed, on which cases, and what to fix.

// ---- screen: likely identifiers, by fixed pattern. A clean screen is not proof of de-identification.
const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const PATTERNS = [
  ['date', /\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b|\b\d{4}-\d{1,2}(?:-\d{1,2})?\b|\bon \d{1,2}\/\d{1,2}\b/gi],
  ['date', new RegExp(`\\b${MONTH}\\.? \\d{1,4}\\b|\\b\\d{1,2}(?:st|nd|rd|th)? (?:of )?${MONTH}\\b`, 'gi')],
  ['age 90 or over', /\b(?:9\d|1[01]\d)[ -]?(?:years?|yrs?|yo\b|y\/o|y\.o)|\baged? (?:9\d|1[01]\d)\b/gi],
  ['phone or fax', /(?:\+?1[ .-]?)?\(?\b\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/g],
  ['email', /[^\s@]+@[^\s@]+\.[a-z]{2,}/gi],
  ['web address', /\bhttps?:\/\/\S+|\bwww\.\S+/gi],
  ['social security number', /\b\d{3}-\d{2}-\d{4}\b/g],
  ['IP address', /\b(?:\d{1,3}\.){3}\d{1,3}\b/g],
  ['record, account or device number', /\b(?:mrn|medical record|accession|account|policy|member id|serial|lot)\b\W*(?:(?:number|no|id)\b\W*)?[a-z-]*\d[\w-]*/gi],
  ['long number', /(?<!\bPMID:? ?)\b\d{6,}\b/g],
  ['street address', /\b\d{1,5} (?:[A-Z][a-z]+ ){1,3}(?:Street|St|Avenue|Ave|Road|Rd|Drive|Lane|Ln|Boulevard|Blvd|Court|Ct)\b/g],
  ['ZIP code', /\b[A-Z]{2} \d{5}(?:-\d{4})?\b/g],
  ['name with a title', /\b(?:Dr|Mr|Mrs|Ms|Miss|Prof)\.? [A-Z][a-z]+/g],
  ['named place of care', /\b(?:[A-Z][\w'.]+ )+(?:Hospital|Medical Center|Clinic|Health System|Surgery Center|Infirmary)\b/g],
];

function strings(v, path = '') {
  if (typeof v === 'string') return [[path, v]];
  if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => strings(x, path ? `${path}.${k}` : k));
  return [];
}

// Reports where and what kind, never the matched text, so a log cannot become the leak.
export function screenCase(c) {
  const out = [];
  for (const [where, text] of strings(c)) {
    if (where.startsWith('deidentification.')) continue;
    for (const [kind, re] of PATTERNS) for (const m of text.matchAll(re)) out.push({ id: c.id, where, kind, at: m.index + 1 });
  }
  return out;
}

// A real case goes to nobody until a person has put their role and the approval on it.
export function readyForPanel(c) {
  if (c.synthetic === true) return [];
  const d = c.deidentification ?? {};
  const errs = [];
  if (!['safe_harbor', 'expert_determination'].includes(d.method)) errs.push(`${c.id}: deidentification.method must be "safe_harbor" or "expert_determination"`);
  for (const k of ['checked_by_role', 'approval']) if (typeof d[k] !== 'string' || !d[k].trim() || /^TODO/i.test(d[k])) errs.push(`${c.id}: deidentification.${k} is required`);
  for (const f of screenCase(c)) errs.push(`${c.id}: possible ${f.kind} in ${f.where}, character ${f.at}`);
  return errs;
}

// ---- packet: what a reviewer sees. No case id (it can name the answer), no yardstick, no note.
export function blindKey(setHash, id) {
  return createHash('sha256').update(`${setHash}\n${id}`).digest('hex').slice(0, 12);
}
export function blindCases(cases) {
  const h = caseSetHash(cases);
  return cases.map((c) => ({ key: blindKey(h, c.id), stages: c.stages.map(({ label, text }) => ({ label, text })) }))
    .sort((a, b) => a.key.localeCompare(b.key));
}
export function packetHtml(cases, template) {
  const data = { case_set_sha256: caseSetHash(cases), synthetic: cases.some((c) => c.synthetic === true), cases: blindCases(cases) };
  return template.replace('/*PACKET*/null', () => JSON.stringify(data).replace(/</g, '\\u003c'));
}

// ---- tally: count votes per case. No overall score, and the recorded yardsticks are never overwritten.
export const MIN_REVIEWERS = 3;
export function tally(cases, files) {
  const hash = caseSetHash(cases);
  const byKey = new Map(cases.map((c) => [blindKey(hash, c.id), c]));
  const seen = new Set();
  for (const f of files) {
    const who = f?.reviewer;
    if (typeof who !== 'string' || !who.trim()) throw new Error('a reviewer file has no reviewer code');
    if (seen.has(who)) throw new Error(`reviewer ${who} appears twice`);
    seen.add(who);
    if (f.case_set_sha256 !== hash) throw new Error(`reviewer ${who} answered a different version of the case set`);
    if (!Array.isArray(f.answers)) throw new Error(`reviewer ${who} has no answers`);
    const keys = new Set();
    for (const a of f.answers) {
      const c = byKey.get(a.key);
      if (!c) throw new Error(`reviewer ${who} answered a case that is not in the set`);
      if (keys.has(a.key)) throw new Error(`reviewer ${who} answered ${c.id} twice`);
      keys.add(a.key);
      if (!DECISIONS.includes(a.decision)) throw new Error(`reviewer ${who}: unknown decision on ${c.id}`);
      if (!Number.isInteger(a.stage) || a.stage < 1 || a.stage > c.stages.length) throw new Error(`reviewer ${who}: bad stage on ${c.id}`);
    }
  }
  const rows = cases.map((c) => {
    const key = blindKey(hash, c.id);
    const votes = files.flatMap((f) => f.answers.filter((a) => a.key === key).map((a) => ({ reviewer: f.reviewer, ...a })));
    const count = Object.fromEntries(DECISIONS.map((d) => [d, votes.filter((v) => v.decision === d).length]));
    const top = DECISIONS.find((d) => votes.length && count[d] * 3 >= votes.length * 2) ?? null;
    const enough = votes.length >= MIN_REVIEWERS;
    const panel = enough ? top : null;
    const fix = [];
    if (!enough) fix.push(`only ${votes.length} of the ${MIN_REVIEWERS} reviewers needed`);
    else if (!panel) fix.push('the panel split: keep it as a split case, or rewrite the record');
    for (const k of ['guideline', 'attending']) if (panel && panel !== c.yardsticks[k].decision) fix.push(`the panel differs from the recorded ${k} answer`);
    const early = votes.filter((v) => v.decision !== 'not_enough_information' && c.min_stage != null && v.stage < c.min_stage).length;
    if (enough && early * 2 > votes.length) fix.push(`most reviewers committed before stage ${c.min_stage}: check min_stage`);
    const unclear = votes.filter((v) => v.unclear?.trim()).length;
    if (unclear) fix.push(`${unclear} reviewer${unclear === 1 ? '' : 's'} called the record unclear`);
    return { id: c.id, reviewers: votes.length, count, panel, guideline: c.yardsticks.guideline.decision, attending: c.yardsticks.attending.decision, fix, votes };
  });
  return { case_set_sha256: hash, reviewers: files.map((f) => f.reviewer), synthetic: cases.filter((c) => c.synthetic === true).length, cases: rows };
}

const SAY = { operate: 'operate', do_not_operate: 'do not operate', not_enough_information: 'not enough information' };
const cell = (s) => String(s ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();
export function tallyMarkdown(t) {
  const L = ['# Panel review', '',
    `${t.reviewers.length} reviewers, ${t.cases.length} cases. Case set sha256 ${t.case_set_sha256}.`, '',
    'This is a count of what the reviewers said. It is not a validation of the benchmark.'];
  if (t.synthetic) L.push('', `**${t.synthetic} of these cases ${t.synthetic === 1 ? 'is' : 'are'} synthetic.**`);
  L.push('', `The panel has an answer when at least ${MIN_REVIEWERS} reviewers answered and two thirds of them agree. Both numbers are placeholders for the panel to set.`, '',
    '| Case | Operate | Do not operate | Not enough information | Panel | Guideline | Attending | To fix |', '|---|---|---|---|---|---|---|---|');
  for (const r of t.cases) L.push(`| ${cell(r.id)} | ${DECISIONS.map((d) => r.count[d]).join(' | ')} | ${r.panel ? SAY[r.panel] : 'no answer'} | ${SAY[r.guideline]} | ${SAY[r.attending]} | ${r.fix.join('; ') || 'nothing'} |`);
  L.push('', '## What each reviewer wrote');
  for (const r of t.cases) {
    L.push('', `### ${r.id}`, '');
    if (!r.votes.length) L.push('No answers.');
    for (const v of r.votes) L.push(`- **${cell(v.reviewer)}**, stage ${v.stage}, ${SAY[v.decision]}. Why: ${cell(v.rationale) || 'not given'}. Must check: ${cell(v.must_check) || 'not given'}.${v.unclear?.trim() ? ` Unclear: ${cell(v.unclear)}.` : ''}`);
  }
  return L.join('\n') + '\n';
}

// One reviewer's file as recorded answers, so the ordinary grader scores a surgeon by the same rules as a model.
export function toReplay(cases, file) {
  const hash = caseSetHash(cases);
  const byKey = new Map(cases.map((c) => [blindKey(hash, c.id), c.id]));
  return file.answers.map((a) => JSON.stringify({ case_id: byKey.get(a.key), stage: a.stage, decision: a.decision,
    rationale: a.rationale ?? '', contraindications_checked: a.must_check ? [a.must_check] : [], citations: [], signed_by: file.reviewer })).join('\n') + '\n';
}
