// npm run sync   After a change to src/topic.mjs or site/check.html, writes everything that has to follow it:
//   site/topic.mjs           a byte copy of src/topic.mjs
//   site/check.html          the module's content hash in its import
//   site/index.html          the same style, form, result area, limits and script as /check (between the marks)
//   firebase.hosting.json    the hash of each inline script in the Content-Security-Policy
// The tests fail when any of them is out of step.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const at = (p) => new URL(`../${p}`, import.meta.url), read = (p) => readFileSync(at(p), 'utf8');
const between = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); if (i < 0 || j < 0) throw new Error(`not found: ${a}`); return s.slice(i, j + b.length); };
const once = (s, a, b) => { if (s.split(a).length !== 2) throw new Error(`expected once: ${a.slice(0, 60)}`); return s.replace(a, () => b); };

// What the home takes from /check. Its own heading and lead stay; the topic is folded; the link to the same check elsewhere is left out.
export function homeParts(check) {
  let tool = between(check, '<form id="f">', '</section>');
  tool = once(tool, '    <div><label for="topic">', '    <details id="more"><summary>Add a topic, or search one</summary>\n    <div><label for="topic">');
  tool = once(tool, '    <p class="note">Never type', '    </details>\n    <p class="note">Never type');
  tool = tool.replace(/ *<p class="opt">Optional next step:.*\n/, '');
  return { style: between(check, '<style>', '</style>'), tool, limits: between(check, '<section class="low">', '</section>'), script: between(check, '<script type="module">', '</script>') };
}
export function buildHome(home, check) {
  for (const [name, text] of Object.entries(homeParts(check))) {
    const a = `<!-- from check.html: ${name} -->`, b = `<!-- end ${name} -->`;
    home = once(home, between(home, a, b), `${a}\n${text}\n${b}`);
  }
  return home;
}
export const inlineHashes = (...pages) => [...new Set(pages.flatMap((p) => [...p.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi)].filter((m) => !/ld\+json/i.test(m[1])).map((m) => `'sha256-${createHash('sha256').update(m[2]).digest('base64')}'`)))].sort();

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const topic = read('src/topic.mjs');
  const check = read('site/check.html').replace(/\/topic\.mjs\?v=\w+/, `/topic.mjs?v=${createHash('sha256').update(topic).digest('hex').slice(0, 12)}`);
  const home = buildHome(read('site/index.html'), check);
  const host = read('firebase.hosting.json').replace(/script-src 'self'(?: 'sha256-[^']+')*/, `script-src 'self' ${inlineHashes(home, check).join(' ')}`);
  for (const [p, t] of [['site/topic.mjs', topic], ['site/check.html', check], ['site/index.html', home], ['firebase.hosting.json', host]]) if (read(p) !== t) { writeFileSync(at(p), t); console.log('wrote', p); }
}
