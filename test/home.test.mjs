// The home page is the check (2026-12-23): the same style, form, limits and script as /check, written by `npm run sync`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildHome, inlineHashes } from '../scripts/sync-site.mjs';
import { problems } from './answers/grade.mjs';
import { fetchPapers } from './answers/pubmed.mjs';
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const home = read('site/index.html'), check = read('site/check.html');

test('the home carries the same tool as /check: run "npm run sync" after a change', () => {
  assert.equal(buildHome(home, check), home);
  assert.match(read('firebase.hosting.json'), new RegExp(`script-src 'self' ${inlineHashes(home, check).join(' ').replace(/[+/]/g, '\\$&')};`));
  for (const f of ['print', 'steps', 'link']) assert.ok(home.includes(`<script src="/${f}.js" defer></script>`), f);
});
test('the home: box first, the topic folded, the warning and the button before anything else', () => {
  const first = home.slice(home.indexOf('<section class="job">'), home.indexOf('</form>'));
  const order = ['<h1>', 'class="lead"', 'id="answer"', '<details id="more">', 'id="topic"', 'id="since"', '</details>', 'Never type patient information.', 'id="go"', 'id="sample"'].map((x) => first.indexOf(x));
  assert.ok(order.every((x, i) => x > 0 && (!i || x > order[i - 1])), order.join());
  assert.ok(/class="lead">([\s\S]*?)<\/p>/.exec(first)[1].split(/\s+/).length <= 30);
  assert.ok(!/<details id="more"/.test(check), 'on /check the topic is always in view');
  for (const id of ['f', 'answer', 'topic', 'scope', 'since', 'go', 'sample', 'stop', 'say', 'old', 'out', 'done', 'print', 'share', 'more']) assert.equal(home.split(`id="${id}"`).length, 2, id);
});
test('the sample says it is one, and shows a real paper, a wrong author and an invented number', async () => {
  const text = /const SAMPLE = '([^']+)'/.exec(check)[1];
  assert.match(text, /^Sample answer/);
  assert.match(check, /written for this page with two mistakes planted in it/);
  assert.deepEqual(await problems({ text, ok: ['23506518'], bad: ['24369076', '99999999'] }, { fetch: fetchPapers, gap: 0 }), []);
});
