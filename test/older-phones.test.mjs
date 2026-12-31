// Safari before 16.4 cannot read a script that holds a regular-expression lookbehind: it refuses the whole file, so the
// page shows and the checker never starts. None may be in anything the site serves, in a pattern or in a string.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const LOOKBEHIND = /\(\?<[=!]/;
test('no served page or script holds a lookbehind', () => {
  assert.ok(LOOKBEHIND.test('(?<=a)b') && LOOKBEHIND.test('(?<!a)b') && !LOOKBEHIND.test('(?=a)(?!b)(?:c)(?<name>d)'));
  const files = readdirSync(new URL('../site/', import.meta.url)).filter((f) => /\.(html|js|mjs)$/.test(f));
  assert.ok(files.includes('topic.mjs') && files.includes('index.html') && files.includes('check.html'));
  for (const f of files) readFileSync(new URL(`../site/${f}`, import.meta.url), 'utf8').split('\n').forEach((l, i) => assert.ok(!LOOKBEHIND.test(l), `site/${f}:${i + 1}`));
});
