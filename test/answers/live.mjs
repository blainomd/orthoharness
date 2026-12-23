// node test/answers/live.mjs [part of a name]   The same answers against the real PubMed. Takes a minute or two.
import { ANSWERS } from './answers.mjs';
import { problems } from './grade.mjs';
const set = ANSWERS.filter((a) => a.id.includes(process.argv[2] ?? ''));
let wrong = 0;
for (const a of set) { const p = await problems(a); if (p.length) { wrong++; console.log(`WRONG ${a.id}\n   ${p.join('\n   ')}`); } }
console.log(`${set.length - wrong} of ${set.length} answers came out as expected on ${new Date().toISOString().slice(0, 10)}`);
process.exitCode = wrong ? 1 : 0;
