// The served home page's enforced CSP (2026-11-18): firebase.hosting.json carries a policy that names every
// executable inline script on site/index.html by its sha256. Edit that script without updating the hash and the
// browser blocks it on the live page, so this test fails first. JSON-LD (type=application/ld+json) does not run and
// needs no hash. Two pages are served (2026-11-20, own two feet): the door (index.html) and the check (check.html).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const host = JSON.parse(readFileSync(new URL('../firebase.hosting.json', import.meta.url)));
const csp = host.hosting.headers.flatMap((h) => h.headers).find((x) => x.key === 'Content-Security-Policy')?.value || '';
const pages = ['index.html', 'check.html'].map((f) => readFileSync(new URL('../site/' + f, import.meta.url), 'utf8'));
const html = pages.join('\n');
const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi)]
  .filter((m) => !/type\s*=\s*["']?application\/ld\+json/i.test(m[1])).map((m) => m[2]);

test('the CSP limits scripts, not only framing', () => {
  for (const d of ["default-src 'self'", "script-src 'self'", "object-src 'none'", "base-uri 'self'", "frame-ancestors 'self'"]) assert.ok(csp.includes(d), d);
  assert.ok(!/script-src[^;]*'unsafe-inline'/.test(csp), 'no unsafe-inline for scripts');
});

test('every executable inline script on the home page is named by its hash', () => {
  assert.ok(inline.length > 0);
  for (const s of inline) {
    const h = `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`;
    assert.ok(csp.includes(h), `missing ${h}: update firebase.hosting.json (node ~/Documents/estate-os/functional/csp.mjs prints it)`);
  }
});

test('the home page has no inline handler or javascript: link the policy would block', () => {
  assert.ok(!/\son[a-z]+\s*=\s*["']/i.test(html.replace(/<meta[^>]*>/gi, '')), 'inline handler');
  assert.ok(!/href\s*=\s*["']javascript:/i.test(html), 'javascript: link');
});

test('the check can reach PubMed (its module calls eutils through a template string the CSP scan cannot see)', () => {
  assert.match(readFileSync(new URL('../site/topic.mjs', import.meta.url), 'utf8'), /https:\/\/eutils\.ncbi\.nlm\.nih\.gov/);
  assert.ok(/connect-src[^;]*https:\/\/eutils\.ncbi\.nlm\.nih\.gov/.test(csp), 'connect-src must allow eutils');
});

test('own two feet: the door starts the job on this site, and the sibling link comes only after the result', () => {
  const home = pages[0], check = pages[1];
  // Since 2026-12-23 the home does the job itself; the full form stays one tap away.
  assert.match(home, /<form id="f">[\s\S]*id="answer"[\s\S]*id="go"/);
  assert.match(home, /<a data-step="start" href="\/check"/);
  assert.equal(host.hosting.redirects?.length || 0, 0, '/check is served here, not redirected away');
  const out = check.indexOf('id="out"'), sib = check.indexOf('https://decisionindex.com/ortho');
  assert.ok(out > 0 && sib > out, 'the decisionindex link sits after the result');
});

test('own two feet: no link on the home page leaves for decisionindex.com (the header nav included)', () => {
  assert.ok(!/href="https:\/\/decisionindex\.com/.test(pages[0]), 'the home links to /check, never off-site for the job');
});

test('the sitemap lists the check page', () => {
  assert.match(readFileSync(new URL('../site/sitemap.xml', import.meta.url), 'utf8'), /<loc>https:\/\/orthoharness\.com\/check<\/loc>/);
});

test('own two feet: after a result, /check says Done and offers Print (shown only when a result is on the page)', () => {
  const check = pages[1];
  assert.match(check, /<div class="after"[^>]*>\s*<h2>Done\.<\/h2>/, 'a Done heading after the result');
  assert.match(check, /<button[^>]*id="print"/, 'a Print button');
  assert.match(check, /<script src="\/print\.js"( defer)?><\/script>/, 'print wired from a first-party file, not an inline handler');
  assert.match(readFileSync(new URL('../site/print.js', import.meta.url), 'utf8'), /addEventListener\('click'[\s\S]*print\(\)/);
  assert.match(check, /\.after\{display:none\}/, 'hidden before a result');
  assert.match(check, /#out:has\(h2\)\s*\+\s*\.after\{display:block\}/, 'shown once a result heading is in #out');
});

test('print keeps only the result: every other part of the page is hidden in print', () => {
  const m = pages[1].match(/@media print\{([^@]*?)\}\s*(?:\n|<\/style>)/);
  assert.ok(m, 'a print block');
  assert.match(m[1], /main > :not\(section:has\(#out\)\),body > :not\(main\)/, 'every part of the page except the result section');
  assert.match(m[1], /--bg:#fff;[^}]*--text:#000/, 'dark ink on white, whatever theme the phone is in');
  assert.match(m[1], /\.ponly\{display:block\}/, 'the question, date and limits print with the result');
  assert.match(m[1], /section:has\(#out\) \.w > :not\(#out\)/, 'inside it, everything except #out (title, lead, form, Done block)');
});

test('the check counts its job: start on submit, result when the answer shows, next on the optional link; never what was typed', () => {
  const check = pages[1];
  assert.match(check, /<script src="\/steps\.js" defer><\/script>/, 'check.html loads /steps.js');
  const js = readFileSync(new URL('../site/steps.js', import.meta.url), 'utf8');
  assert.match(js, /getElementById\('f'\)[\s\S]*addEventListener\('submit'/, 'start on the form submit');
  assert.match(js, /step\("start"\)/, 'sends start');
  assert.match(js, /MutationObserver[\s\S]*#out h2|querySelector\('#out h2'\)/, 'result when an h2 lands in #out');
  assert.match(js, /step\("result"\)/, 'sends result');
  assert.match(js, /data-step/, 'next from the data-step link');
  assert.ok(!/\.value|textContent|innerText|FormData/.test(js), 'never reads what was typed or shown');
  assert.match(js, /doNotTrack|globalPrivacyControl/, 'honours DNT and GPC');
  // Own-host counting (2026-11-20): a step is a GET for an empty file on this site; nothing goes to another host.
  assert.match(js, /fetch\("\/s\/" \+ s \+ "\.txt"/, 'a step asks this site for /s/<step>.txt');
  assert.ok(!/sendBeacon|https?:\/\/|body:|JSON\.stringify/.test(js.replace(/\/\/[^\n]*/g, '')), 'no beacon, no other host, no body');
  assert.match(js, /credentials: "omit"/, 'no cookie');
  for (const k of ['start', 'result', 'next']) assert.ok(existsSync(new URL(`../site/s/${k}.txt`, import.meta.url)), `site/s/${k}.txt exists`);
  for (const pg of pages) assert.ok(!/api\/arrive|estate-steps v1/.test(pg), 'no page names the shared counter');
  assert.ok(!/connect-src[^;]*solvinghealth\.com/.test(csp), 'connect-src no longer allows the shared counter host');
  // One check, one start: steps.js counts it when the form is sent, on either page, and no page counts it a second way.
  assert.ok(!/s==="start"/.test(pages[0]), 'home does not count start');
});

test('a link can carry a topic: ?q fills the form and runs the check; the copy button shares topic and scope only, never a pasted answer', () => {
  const check = pages[1];
  assert.match(check, /<script src="\/link\.js" defer><\/script>/, 'check.html loads /link.js');
  assert.match(check, /id="share"/, 'Done block has a copy-link button');
  const js = readFileSync(new URL('../site/link.js', import.meta.url), 'utf8');
  assert.match(js, /URLSearchParams\(.*location\.search\)/, 'reads an address already shared');
  assert.match(js, /'\/check#' \+ p\.toString\(\)/, 'a new link keeps the topic after #');
  assert.match(js, /get\('q'\)/, 'reads q');
  assert.match(js, /requestSubmit/, 'runs the check through the form, so the same handler and counter run');
  assert.match(js, /\['jbjs', 'ortho', 'all'\]/, 'scope only from the fixed list');
  assert.match(js, /\^\\d\{4\}\$/, 'since only as a four-digit year');
  assert.ok(!/answer/.test(js), 'never reads or writes the pasted answer');
  assert.ok(!/history\.(push|replace)State/.test(js), 'never rewrites the address on its own');
  assert.match(js, /slice\(0, 300\)/, 'topic capped at the field length');
});

test('the home offers checks already run: three topic links to /check?q=, before the licence offer', () => {
  const home = pages[0];
  const links = [...home.matchAll(/href="(\/check\?q=[^"]+)"/g)].map((m) => m[1]);
  assert.ok(links.length >= 3, 'at least three topic links');
  for (const l of links) assert.match(l, /^\/check\?q=[a-z0-9+\-]+$/, 'a plain topic, nothing else in the link');
  assert.ok(home.indexOf('/check?q=') < home.indexOf('data-step="partner"'), 'the job comes before the offer');
});

test('the check\'s end page hands a surgeon\'s patients to harnesshealth.ai/provider#hand (2026-12-02)', () => {
  const check = readFileSync(new URL('../site/check.html', import.meta.url), 'utf8');
  assert.match(check, /<a id="to-gate" data-step="next" data-handoff="harnesshealth_ai" href="https:\/\/harnesshealth\.ai\/provider#hand">/); // tagged as a counted hand-off 2026-12-15 (test/handoff.test.mjs)
  assert.match(readFileSync(new URL('../site/llms.txt', import.meta.url), 'utf8'), /harnesshealth\.ai\/provider#hand/);
});

test('the page may reach this site and PubMed, and nothing else', () => {
  assert.deepEqual(/connect-src ([^;]+)/.exec(csp)[1].trim().split(/\s+/).sort(), ["'self'", 'https://eutils.ncbi.nlm.nih.gov']);
});

test('the Stop button is really hidden until a check runs', () => {
  assert.match(pages[1], /id="stop"[^>]*\bhidden\b/);
  assert.match(pages[1], /\.btn\[hidden\]\{display:none\}/);
});
