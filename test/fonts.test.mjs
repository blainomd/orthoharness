// The pages load their fonts from this site. The only other host a page may contact on its own is PubMed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('site/fonts.css');
const headers = JSON.parse(read('firebase.hosting.json')).hosting.headers;
const csp = headers.flatMap((h) => h.headers).find((h) => h.key === 'Content-Security-Policy').value;

// Anything a browser fetches without a tap: stylesheets, preconnects, scripts, images, frames, url() and @import.
const outside = (text) => [
  ...[...text.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).filter((t) => !/rel="(canonical|alternate)"/i.test(t)),
  ...[...text.matchAll(/<(?:script|img|iframe|source|video|audio)\b[^>]*>/gi)].map((m) => m[0]),
  ...[...text.matchAll(/url\([^)]*\)|@import[^;]*/gi)].map((m) => m[0]),
].filter((t) => /(?:href|src|srcset|url|import)\W{0,8}(?:https?:)?\/\//i.test(t));

test('the finder sees an outside load when there is one', () => {
  for (const t of ['<link href="https://fonts.googleapis.com/css2?family=Inter" rel="stylesheet">', '<link rel="preconnect" href="https://fonts.gstatic.com">', '<img src="//x.test/a.png">', 'src:url(https://x.test/a.woff2)', '@import "https://x.test/a.css";'])
    assert.equal(outside(t).length, 1, t);
});

test('no served page, style or script loads anything from another site', () => {
  for (const f of readdirSync(new URL('../site/', import.meta.url)).filter((f) => /\.(html|css|js)$/.test(f))) assert.deepEqual(outside(read(`site/${f}`)), [], f);
});

test('the policy lets a page contact this site and PubMed, and no one else', () => {
  assert.deepEqual([...new Set(csp.match(/https?:\/\/[^\s;]+/g))], ['https://eutils.ncbi.nlm.nih.gov']);
});

test('both pages link the font list, and every family they name first is in it', () => {
  for (const f of ['site/index.html', 'site/check.html']) {
    const page = read(f);
    assert.match(page, /<link rel="stylesheet" href="\/fonts\.css">/, f);
    for (const n of ['Inter', 'JetBrains Mono', 'Source Serif 4']) { assert.ok(page.includes(n), `${f} uses ${n}`); assert.ok(css.includes(`font-family:'${n}'`), n); }
  }
});

test('the font list and the font folder match, and the licence travels with them', () => {
  const named = [...css.matchAll(/url\(\/fonts\/([^)]+)\)/g)].map((m) => m[1]).sort();
  const there = readdirSync(new URL('../site/fonts/', import.meta.url));
  assert.deepEqual(named, there.filter((f) => f.endsWith('.woff2')).sort());
  for (const f of named) assert.equal(readFileSync(new URL(`../site/fonts/${f}`, import.meta.url)).subarray(0, 4).toString(), 'wOF2', f);
  const l = read('site/fonts/OFL.txt');
  assert.equal(l.match(/SIL OPEN FONT LICENSE Version 1\.1/g)?.length, 3);
});

test('fonts are kept for a year, so changed bytes need a new file name', () => {
  assert.match(headers.find((h) => h.source === '/fonts/**').headers[0].value, /max-age=31536000, immutable/);
  const sum = createHash('sha256');
  for (const f of readdirSync(new URL('../site/fonts/', import.meta.url)).filter((f) => f.endsWith('.woff2')).sort()) sum.update(f).update(readFileSync(new URL(`../site/fonts/${f}`, import.meta.url)));
  assert.equal(sum.digest('hex').slice(0, 16), '7e2a3e0f7baa3896', 'a font changed: give it a new name in site/fonts and site/fonts.css, then update this');
});
