// node .github/live-check.mjs [base]   After a publish: does the real site serve this commit?
// Compares every page, script, text file and font in site/ with what the site answers, byte for byte, and the home's
// Content-Security-Policy with firebase.hosting.json; then checks that repository files are not served. Google can keep an
// old copy for a while, so it asks for up to three minutes and once, halfway, releases the same version again, which
// empties that cache. Exit 1 when the site still differs.
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
const BASE = (process.argv[2] || 'https://orthoharness.com').replace(/\/$/, '');
const WAIT = Number(process.env.LIVE_CHECK_WAIT_MS || 15000), TRIES = Number(process.env.LIVE_CHECK_TRIES || 12), SITE = 'orthoharness';
const PUB = new URL('../site/', import.meta.url);
const files = [...readdirSync(PUB).filter((f) => /\.(html|js|mjs|css|txt|xml|webmanifest)$/.test(f)), '.well-known/agent.json', '.well-known/agent-card.json', ...readdirSync(new URL('fonts/', PUB)).map((f) => `fonts/${f}`)];
if (files.length < 10) { console.log('FAIL read only', files.length, 'files'); process.exit(1); }
const csp = JSON.parse(readFileSync(new URL('../firebase.hosting.json', import.meta.url), 'utf8')).hosting.headers.flatMap((h) => h.headers).find((h) => h.key === 'Content-Security-Policy').value;
const get = (p) => fetch(`${BASE}/${p}?v=${Date.now()}`, { headers: { 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(20000) });
async function differs(f) {
  try {
    const r = await get(f === 'index.html' ? '' : f.replace(/\.html$/, ''));
    if (r.status !== 200) return `${f}: HTTP ${r.status}`;
    if (!Buffer.from(await r.arrayBuffer()).equals(readFileSync(new URL(f, PUB)))) return `${f}: not this commit's copy`;
    if (f === 'index.html' && r.headers.get('content-security-policy') !== csp) return 'index.html: the Content-Security-Policy is not this commit\'s';
  } catch (e) { return `${f}: ${e.message}`; }
  return null;
}
async function releaseAgain() {
  const token = execFileSync('gcloud', ['auth', 'print-access-token'], { encoding: 'utf8' }).trim();
  const api = `https://firebasehosting.googleapis.com/v1beta1/sites/${SITE}/channels/live/releases`;
  const h = { authorization: `Bearer ${token}`, 'x-goog-user-project': process.env.GCP_PROJECT || 'solvinghealth', 'content-type': 'application/json' };
  const v = (await (await fetch(`${api}?pageSize=1`, { headers: h })).json()).releases?.[0]?.version?.name;
  if (!v) throw new Error('could not read the current release');
  const r = await fetch(`${api}?versionName=${encodeURIComponent(v)}`, { method: 'POST', headers: h, body: JSON.stringify({ message: 'same version again: empty the cache' }) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
}
let left = files;
for (let i = 1; i <= TRIES && left.length; i++) {
  const bad = (await Promise.all(left.map(async (f) => [f, await differs(f)]))).filter(([, why]) => why);
  left = bad.map(([f]) => f);
  if (!left.length) break;
  console.log(`try ${i}: ${bad.length} not yet: ${bad.slice(0, 4).map(([, w]) => w).join('; ')}`);
  if (i === TRIES / 2) await releaseAgain().then(() => console.log('released the same version again'), (e) => console.log('could not release again:', e.message));
  if (i < TRIES) await new Promise((r) => setTimeout(r, WAIT));
}
if (left.length) { console.log('FAIL the live site does not serve this commit'); process.exit(1); }
for (const p of ['README.md', 'package.json', 'firebase.json', 'src/topic.mjs', 'panel/reviewer.html', 'cases/demo/demo-01-knee-oa-no-trial.json']) {
  const r = await get(p);
  if (r.status !== 404) { console.log(`FAIL /${p} is served (HTTP ${r.status})`); process.exit(1); }
}
console.log(`live-check: ${files.length} files on ${BASE} are this commit's copies, and repository files are not served`);
