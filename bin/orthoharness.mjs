#!/usr/bin/env node
// orthoharness: an open benchmark harness for orthopaedic AI. Apache-2.0. No dependencies.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCases, caseSetHash } from '../src/cases.mjs';
import { makeAdapter } from '../src/adapters.mjs';
import { runCase, gradeCase, summarize } from '../src/run.mjs';
import { markdown, compare } from '../src/report.mjs';
import { delta } from '../src/delta.mjs';
import { screenRefs, refsMarkdown } from '../src/refs.mjs';
import { checkTopic, checkAnswer, topicMarkdown, answerMarkdown, groundedPrompt, fetchAbstracts, SCOPES } from '../src/topic.mjs';
import { ask, askMarkdown } from '../src/ask.mjs';
import { screenCase, readyForPanel, packetHtml, tally, tallyMarkdown, toReplay } from '../src/panel.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = `orthoharness <command>

  run <cases> --adapter <always-operate|always-abstain|replay|chat> [options]
      --answers <file.jsonl>   recorded answers for --adapter replay (a model's, or a surgeon's own)
      --label <name>           name for this run (default: the adapter)
      --signer <role>          who signs these answers; omit and they are reported as unsigned drafts
      --loss <file.json>       loss matrix (default: loss-matrix.json, placeholder weights)
      --split <dev|test|all>   which cases to run (default: all)
      --offline                skip CrossRef; every citation is reported UNCHECKED, never as a pass
      --out <dir>              where to write the run (default: runs/)
      --allow-unanswered       report even when some cases got no answer; without it such a run writes no report and exits 4
      chat adapter reads ORTHOHARNESS_BASE_URL, ORTHOHARNESS_MODEL and ORTHOHARNESS_API_KEY from the environment
  validate <cases>              check every case file against the format
  hash <cases>                  sha256 commitment to a case set: publish the hash, keep the questions
  screen <cases>                likely identifiers in a case set, by fixed pattern; exits 3 if any. A clean screen is not proof
  packet <cases> --out <file.html>   one offline page for a reviewing surgeon: cases blind, one stage at a time (see panel/README.md)
  tally <cases> <review.json...> [--out <dir>]   count the reviewers' votes per case; never a validation
  compare <run-a.json> <run-b.json>   side by side, e.g. aided vs unaided
  delta <draft.txt> <signed.txt> [--case <id>]   keep-or-strike labels as JSON lines
  refs <references.txt> [--json] [--offline]   screen a reference list at CrossRef; exits 3 if any reference is flagged
  topic "<question>" [--scope jbjs|ortho|all] [--since YYYY] [--answer <file>] [--json]
      what the published record holds on a topic, by level of evidence (default scope: every JBJS journal)
      --answer <file>          check an AI's answer: every DOI/PMID it cites, every quote against that paper's abstract,
                               and the strong evidence it left out
      --prompt                 print the grounded prompt instead: cite only these records (with their abstracts), quote each claim's words
  check <answer.txt> [--json]    check an AI's answer on its own, no topic needed: every DOI, PMID, stated title and quote
  ask "<question>" [--scope jbjs|ortho|all] [--since YYYY] [--json] [--out <file>]
      retrieve the record, ask a model with the grounded prompt, gate every sentence, keep only what survives,
      and write a receipt (reads ORTHOHARNESS_BASE_URL, ORTHOHARNESS_MODEL, ORTHOHARNESS_API_KEY; the key is never recorded;
      optional ORTHOHARNESS_REASONING_EFFORT=none for local reasoning models, ORTHOHARNESS_MAX_TOKENS, default 6000)
`;

function args(argv) {
  const pos = [], flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const k = a.slice(2); const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; flags[k] = v; }
    else pos.push(a);
  }
  return { pos, flags };
}

function load(dir) {
  const { cases, errors } = loadCases(dir);
  if (errors.length) { console.error(errors.join('\n')); process.exit(2); }
  return cases;
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, flags } = args(rest);
  if (!cmd || cmd === 'help' || flags.help) { process.stdout.write(USAGE); return; }

  if (cmd === 'validate') {
    const { cases, errors, files } = loadCases(pos[0] ?? join(ROOT, 'cases/demo'));
    if (errors.length) { console.error(errors.join('\n')); process.exit(2); }
    console.log(`${cases.length} of ${files.length} case files valid`);
    return;
  }
  if (cmd === 'hash') { console.log(caseSetHash(load(pos[0] ?? join(ROOT, 'cases/demo')))); return; }
  if (cmd === 'screen') {
    const cases = load(pos[0] ?? join(ROOT, 'cases/demo'));
    const found = cases.flatMap(screenCase);
    for (const f of found) console.log(`${f.id}: possible ${f.kind} in ${f.where}, character ${f.at}`);
    console.log(`${found.length} possible identifiers in ${cases.length} cases. A person still has to read every case.`);
    if (found.length) process.exitCode = 3;
    return;
  }
  if (cmd === 'packet') {
    if (!pos[0] || typeof flags.out !== 'string') { process.stdout.write(USAGE); process.exit(1); }
    const cases = load(pos[0]);
    const errs = cases.flatMap(readyForPanel);
    if (!cases.length) errs.push('no cases found');
    if (errs.length) { console.error(errs.join('\n')); console.error('No packet written.'); process.exit(3); }
    mkdirSync(dirname(flags.out), { recursive: true });
    writeFileSync(flags.out, packetHtml(cases, readFileSync(join(ROOT, 'panel/reviewer.html'), 'utf8')));
    console.log(`wrote ${flags.out}: ${cases.length} cases, case set sha256 ${caseSetHash(cases)}`);
    return;
  }
  if (cmd === 'tally') {
    if (pos.length < 2) { process.stdout.write(USAGE); process.exit(1); }
    const cases = load(pos[0]);
    const files = pos.slice(1).map((f) => JSON.parse(readFileSync(f, 'utf8')));
    const text = tallyMarkdown(tally(cases, files));
    if (typeof flags.out === 'string') {
      mkdirSync(flags.out, { recursive: true });
      writeFileSync(join(flags.out, 'panel.md'), text);
      files.forEach((f, i) => writeFileSync(join(flags.out, `reviewer-${i + 1}.jsonl`), toReplay(cases, f)));
    }
    process.stdout.write(text);
    return;
  }
  if (cmd === 'compare') {
    const [a, b] = pos.map((f) => JSON.parse(readFileSync(f, 'utf8')));
    if (!a || !b) { process.stdout.write(USAGE); process.exit(1); }
    process.stdout.write(compare(a, b));
    return;
  }
  if (cmd === 'delta') {
    if (pos.length < 2) { process.stdout.write(USAGE); process.exit(1); }
    const d = delta(readFileSync(pos[0], 'utf8'), readFileSync(pos[1], 'utf8'));
    for (const l of d.lines) console.log(JSON.stringify({ case_id: flags.case ?? null, ...l }));
    console.error(`kept ${d.kept} · struck ${d.struck} · added ${d.added}${d.unchanged ? ' · signed exactly as drafted: no evidence anyone edited it' : ''}`);
    return;
  }
  if (cmd === 'refs') {
    if (!pos[0]) { process.stdout.write(USAGE); process.exit(1); }
    const s = await screenRefs(readFileSync(pos[0], 'utf8'), { offline: !!flags.offline });
    process.stdout.write(flags.json ? JSON.stringify(s, null, 2) + '\n' : refsMarkdown(s));
    if (s.flagged) process.exit(3);
    return;
  }
  if (cmd === 'ask') {
    if (!pos[0]) { process.stdout.write(USAGE); process.exit(1); }
    const scope = flags.scope ?? 'jbjs';
    if (!SCOPES[scope]) { console.error(`scope must be one of ${Object.keys(SCOPES).join(', ')}`); process.exit(1); }
    const r = await ask(pos.join(' '), { scope, since: flags.since, until: flags.until,
      baseUrl: process.env.ORTHOHARNESS_BASE_URL, model: process.env.ORTHOHARNESS_MODEL, apiKey: process.env.ORTHOHARNESS_API_KEY,
      maxTokens: process.env.ORTHOHARNESS_MAX_TOKENS ? Number(process.env.ORTHOHARNESS_MAX_TOKENS) : undefined,
      reasoningEffort: process.env.ORTHOHARNESS_REASONING_EFFORT || undefined });
    const text = flags.json ? JSON.stringify({ receipt: r.receipt, gated: r.gated, reply: r.reply, prompt: r.prompt }, null, 2) + '\n' : askMarkdown(r);
    if (flags.out) writeFileSync(flags.out, text);
    process.stdout.write(text);
    return;
  }
  if (cmd === 'check') {
    if (!pos[0]) { process.stdout.write(USAGE); process.exit(1); }
    const a = await checkAnswer(readFileSync(pos[0], 'utf8'));
    process.stdout.write(flags.json ? JSON.stringify(a, null, 2) + '\n' : answerMarkdown(a).join('\n') + '\n');
    return;
  }
  if (cmd === 'topic') {
    if (!pos[0]) { process.stdout.write(USAGE); process.exit(1); }
    const scope = flags.scope ?? 'jbjs';
    if (!SCOPES[scope]) { console.error(`scope must be one of ${Object.keys(SCOPES).join(', ')}`); process.exit(1); }
    const e = await checkTopic(pos.join(' '), { scope, since: flags.since, until: flags.until });
    if (flags.prompt) { process.stdout.write(groundedPrompt(e, await fetchAbstracts(e)) + '\n'); return; }
    const a = flags.answer ? await checkAnswer(readFileSync(flags.answer, 'utf8'), e) : null;
    process.stdout.write(flags.json ? JSON.stringify({ evidence: e, answer: a }, null, 2) + '\n' : topicMarkdown(e, a));
    return;
  }
  if (cmd !== 'run') { process.stdout.write(USAGE); process.exit(1); }

  const dir = pos[0] ?? join(ROOT, 'cases/demo');
  let cases = load(dir);
  const split = flags.split ?? 'all';
  if (split !== 'all') cases = cases.filter((c) => c.split === split);
  const adapterName = flags.adapter ?? 'always-abstain';
  const adapter = makeAdapter(adapterName, {
    answers: flags.answers,
    baseUrl: process.env.ORTHOHARNESS_BASE_URL,
    model: process.env.ORTHOHARNESS_MODEL,
    apiKey: process.env.ORTHOHARNESS_API_KEY,
  });
  const loss = JSON.parse(readFileSync(flags.loss ?? join(ROOT, 'loss-matrix.json'), 'utf8'));
  const cache = new Map();
  const results = [], answers = [];
  let failed = 0;
  for (const c of cases) {
    const run = await runCase(c, adapter);
    if (run.answer.decision === 'error') { failed++; console.error(`${c.id}: ${run.answer.rationale}`); }
    else { failed = 0; if (run.answer.decision !== 'missing') answers.push({ ...run.answer, case_id: c.id, stage: run.commitStage }); }
    results.push(await gradeCase(c, run, loss, { offline: !!flags.offline, cache, signer: typeof flags.signer === 'string' ? flags.signer : null }));
    if (failed >= 3 && !flags['allow-unanswered']) { console.error('Three cases in a row got no answer, so the run stopped.'); break; }
  }
  const started = new Date().toISOString();
  const label = typeof flags.label === 'string' ? flags.label : adapterName;
  const summary = summarize(results, {
    label, adapter: adapterName, model: adapterName === 'chat' ? process.env.ORTHOHARNESS_MODEL : null,
    case_set_sha256: caseSetHash(cases), loss_matrix_version: loss.version, split, started,
  });
  const out = typeof flags.out === 'string' ? flags.out : 'runs';
  mkdirSync(out, { recursive: true });
  const base = join(out, `${label.replace(/[^a-z0-9._-]+/gi, '_')}-${started.replace(/[:.]/g, '-')}`);
  const silent = results.filter((r) => r.answered === false);
  if (silent.length && !flags['allow-unanswered']) {
    // Answers that did come back may have cost money: keep them, in the form --adapter replay reads.
    if (adapterName === 'chat' && answers.length) { writeFileSync(`${base}-answers.jsonl`, answers.map((x) => JSON.stringify(x)).join('\n') + '\n'); console.error(`The ${answers.length} that came back are in ${base}-answers.jsonl`); }
    console.error(`No report written: ${silent.length} of ${cases.length} cases got no answer (${silent.map((r) => r.id).join(', ')}).\nA failed request is not a wrong answer. Run it again, or add --allow-unanswered to report on the rest.`);
    process.exitCode = 4;
    return;
  }
  writeFileSync(`${base}.json`, JSON.stringify(summary, null, 2));
  writeFileSync(`${base}.md`, markdown(summary));
  process.stdout.write(markdown(summary));
  console.error(`\nwrote ${base}.json and ${base}.md`);
}

main().catch((e) => { console.error(e.message); process.exit(1); });
