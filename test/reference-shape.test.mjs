// 2026-12-23: a numbered reference pasted with no "References" heading passed with a made-up title over a real PMID.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statedTitles, titleFits, linkRefs } from '../src/topic.mjs';
const real = 'Anterior acromioplasty for the chronic impingement syndrome in the shoulder: a preliminary report.';
const made = '1. Smith J, Jones K. Robotic knee replacement lowers infection by half. J Bone Joint Surg Am. 1972;54(1):41-50. PMID: 5054450';
test('a numbered reference is one reference, with or without a heading, and its title is judged', () => {
  for (const t of [made, made.replace('1. ', '[1] '), 'Infection falls by half.[1]\n\n' + made, 'References\n' + made]) {
    const s = statedTitles(t); assert.equal(s.length, 1, t); assert.equal(titleFits(real, s[0].title), false, t); assert.equal(linkRefs(t).refs.length, 1);
  }
});
test('the right title still fits, and a numbered claim is not taken for a reference', () => {
  const good = statedTitles('1. Neer CS. ' + real + ' J Bone Joint Surg Am. 1972;54(1):41-50. PMID: 5054450');
  assert.equal(good.length, 1); assert.equal(titleFits(real, good[0].title), true);
  assert.equal(linkRefs('1. Neer described acromioplasty in 1972 (PMID: 5054450).\n2. It works.').refs.length, 0);
});
