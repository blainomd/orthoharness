// The check page on a phone, and the hand-offs after a result (2026-12-15).
// 1. A person who taps "Check an answer" on the home lands on /check: the first section holds only the heading, one
//    short lead and the form, so the Check button is on the first phone screen (measured live by the estate functional
//    spec; held here by the words and the phone rule that make it fit).
// 2. Each sibling link in the Done box names its sibling (data-handoff, dots as _), counts as the next step, and has an
//    empty counter file on this site; steps.js asks for /s/h-<name>.txt on a click. No hand-off link sits before the form.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';

const check = readFileSync(new URL('../site/check.html', import.meta.url), 'utf8');
const steps = readFileSync(new URL('../site/steps.js', import.meta.url), 'utf8');

test('check page: the first section is the heading, one short lead and the form', () => {
  const job = check.match(/<section class="job">([\s\S]*?)<form id="f">/);
  assert.ok(job, 'the first section is section.job and leads straight to the form');
  assert.doesNotMatch(job[1], /class="k"/, 'no kicker line above the heading');
  const lead = job[1].match(/<p class="lead">([\s\S]*?)<\/p>/);
  assert.ok(lead, 'one lead paragraph');
  const words = lead[1].replace(/<[^>]+>/g, ' ').trim().split(/\s+/).length;
  assert.ok(words <= 30, `the lead is 30 words or fewer (it is ${words})`);
  assert.match(check, /@media \(max-width:640px\)\{[^@]*section\.job\{padding-top:20px\}/, 'a phone rule tightens the first section');
  assert.match(check, /@media \(max-width:640px\)\{\.row2\{grid-template-columns:minmax\(0,3fr\) minmax\(0,2fr\)/, 'the two optional fields share one row on a phone');
  assert.match(check, /Never type patient information\./, 'the patient-information warning stays above the button');
  assert.ok(check.indexOf('Never type patient information.') < check.indexOf('id="go"'), 'the warning comes before the Check button');
});

test('hand-offs: tagged, after the tool, each with a counter file, sent by steps.js', () => {
  const links = [...check.matchAll(/<a\b[^>]*\bdata-handoff="([^"]+)"[^>]*>/g)];
  assert.deepEqual(links.map((m) => m[1]).sort(), ['decisionindex_com', 'harnesshealth_ai'], 'the two sibling links are tagged');
  const formEnd = check.indexOf('</form>');
  const after = check.indexOf('<div class="after">');
  for (const m of links) {
    assert.match(m[0], /data-step="next"/, `${m[1]} also counts as the next step`);
    assert.ok(m.index > formEnd && m.index > after, `${m[1]} sits in the Done box, after the tool`);
    assert.match(m[1], /^[a-z0-9-]+(_[a-z0-9-]+)+$/, `${m[1]} is a host with dots as _`);
    const f = new URL(`../site/s/h-${m[1]}.txt`, import.meta.url);
    assert.ok(existsSync(f) && statSync(f).size === 0, `site/s/h-${m[1]}.txt exists and is empty`);
  }
  assert.match(check, /data-handoff="decisionindex_com" href="https:\/\/decisionindex\.com\/ortho"/);
  assert.match(check, /data-handoff="harnesshealth_ai" href="https:\/\/harnesshealth\.ai\/provider#hand"/);
  assert.match(steps, /closest\('a\[data-handoff\]'\)/, 'steps.js reads the hand-off from the clicked link');
  assert.match(steps, /step\("h-" \+ name\)/, 'and asks this site for /s/h-<name>.txt');
  assert.doesNotMatch(steps, /https?:\/\//, 'steps.js names no other host');
});
