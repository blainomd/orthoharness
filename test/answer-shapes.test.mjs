// The shapes AI answers come in (2026-12-23). PubMed is stubbed; the paper numbers and people here are made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkAnswer, answerView, quoteMatch, places, linkRefs, doneLine, mayBePerson, gateSentences, extractQuotes, extractIds } from '../src/topic.mjs';

const paper = (uid, year, title, who, more = {}) => ({ uid, title, source: 'Test J Surg', pubdate: `${year} Jan`, pubtype: ['Randomized Controlled Trial'], authors: who.map((name) => ({ name })), volume: '12', pages: '345-52',
  articleids: [{ idtype: 'doi', value: `10.1000/p${uid}` }, ...(more.pmc ? [{ idtype: 'pmc', value: more.pmc }] : [])], ...more });
const P = {
  4000001: paper('4000001', 2013, 'Surgery versus physical therapy for a meniscal tear and osteoarthritis.', ['Karlin JN', 'Brøndum RH'], { pmc: 'PMC4000001', abstract: 'We did not find significant differences between the study groups in functional improvement 6 months after randomization. In conclusion, both helped.' }),
  4000002: paper('4000002', 2019, 'Screening colonoscopy in adults over fifty years of age.', ['Odell T'], { volume: '99', pages: '10-9' }),
};
const sent = [];
const fetch = async (u) => {
  sent.push(decodeURIComponent(u).replace(/\+/g, ' '));
  const url = new URL(u), p = Object.fromEntries(url.searchParams), json = (b) => ({ ok: true, status: 200, json: async () => b });
  if (url.pathname.endsWith('esearch.fcgi')) {
    const all = Object.values(P); let hit = [];
    if (/\[pmcid\]/.test(p.term)) hit = all.filter((r) => r.pmc && new RegExp(`${r.pmc}\\[pmcid\\]`).test(p.term));
    else if (/\[vi\]/.test(p.term)) hit = all.filter((r) => p.term.includes(`"${r.source}"[ta]`) && p.term.includes(`${r.volume}[vi]`) && (!/\[pg\]/.test(p.term) || p.term.includes(`${r.pages.split('-')[0]}[pg]`)));
    else if (/\[doi\]/.test(p.term)) hit = all.filter((r) => p.term.includes(`10.1000/p${r.uid}`));
    else if (/\[ti\]/.test(p.term)) hit = all.filter((r) => p.term.split(' OR ').some((g) => [...g.matchAll(/([a-z0-9]+)\[ti\]/g)].every((m) => r.title.toLowerCase().includes(m[1]))));
    return json({ esearchresult: { count: hit.length, idlist: hit.map((r) => r.uid) } });
  }
  if (url.pathname.endsWith('efetch.fcgi')) return { ok: true, status: 200, text: async () => `<PubmedArticleSet>${p.id.split(',').map((i) => `<PubmedArticle><PMID>${i}</PMID><ArticleTitle>${P[i].title}</ArticleTitle>${P[i].abstract ? `<AbstractText>${P[i].abstract}</AbstractText>` : ''}</PubmedArticle>`).join('')}</PubmedArticleSet>` };
  const ids = p.id.split(','), result = { uids: ids }; for (const i of ids) result[i] = P[i] ?? { uid: i, error: 'cannot get document summary' };
  return json({ result });
};
const run = async (t, opts = {}) => { const a = await checkAnswer(t, null, { fetch, gap: 0, ...opts }); return { a, v: answerView(a, t), verdicts: a.cited.map((c) => c.verdict) }; };
const tags = (v, name) => (v.groups.find((g) => g.title === name)?.rows ?? []).map((r) => r.tag);

test('a real number beside another author or year is flagged; the right one, in any usual form, is not', async () => {
  for (const bad of ['Smith et al. (2019) showed that it heals (PMID 4000001).', 'It heals (Smith et al., 2013; PMID 4000001).', 'Karlin et al. (2004) saw it (PMID 4000001).', 'Smith et al. saw it (doi:10.1000/p4000001).', 'PMID 4000001 (Smith et al., 2019) saw it.', 'In Smith et al. (2019) it healed (PMID 4000001).',
    'It heals [1].\n\nReferences\n1. Smith J, Lee K. Surgery versus physical therapy for a meniscal tear and osteoarthritis. Test J Surg. 2013;12:345-52. PMID: 4000001'])
    assert.deepEqual((await run(bad)).verdicts, ['OTHER_WORK'], bad);
  for (const ok of ['Karlin et al. (2013) saw it (PMID 4000001).', 'Karlin et al. (2012) saw it (PMID 4000001).', 'Brondum and Karlin (2013) saw it (PMID 4000001).', 'It heals (Brøndum, 2013; PMID 4000001).', 'It heals (PMID 4000001).',
    'Unlike PMID 4000001, Smith et al. (2019) saw harm.', 'Smith et al. (2019) saw harm, but a trial did not (PMID 4000001).', 'The Cochrane Network (2013) agrees (PMID 4000001).', 'It was done in Finland (2013) and it helped (PMID 4000001).'])
    assert.deepEqual((await run(ok)).verdicts, ['REAL'], ok);
  const { v } = await run('Smith et al. (2019) showed that it heals (PMID 4000001).');
  assert.deepEqual(tags(v, 'Look at these first'), ['Different author or year']);
  assert.deepEqual(tags(v, 'Found'), []);
  assert.match(v.groups[0].rows[0].say, /Smith et al\. \(2019\)/);
});

test('a PMID and a DOI given together must be one paper; two papers cited by two names are fine', async () => {
  const { v, verdicts } = await run('It works (PMID 4000001; doi:10.1000/p4000002).');
  assert.deepEqual(verdicts, ['OTHER_WORK', 'OTHER_WORK']);
  assert.deepEqual(tags(v, 'Look at these first'), ['Two different papers', 'Two different papers']);
  assert.deepEqual((await run('It works (PMID 4000001; doi:10.1000/p4000001).')).verdicts, ['REAL']);
  assert.deepEqual((await run('Karlin et al. (2013) (PMID 4000001) and Odell (2019) (doi:10.1000/p4000002) agree.')).verdicts, ['REAL', 'REAL']);
  assert.deepEqual((await run('Karlin et al. (2013) and Odell et al. (2019) agree (PMID 4000001, PMID 4000002).')).verdicts, ['REAL', 'REAL']);
});

test('the ask loop strikes a sentence whose number belongs to someone else', async () => {
  const t = 'Smith et al. (2019) "did not find significant differences between the study groups" (PMID 4000001).';
  assert.equal(gateSentences(t, await checkAnswer(t, null, { fetch, gap: 0, strict: true }))[0].verdict, 'STRUCK');
});

test('a note beside a number is not a wrong title; a full reference with another title is', async () => {
  for (const line of ['PMID 4000001: randomized trial of 351 adults, similar function at six months', 'METEOR trial, arthroscopic partial meniscectomy against exercise. PMID 4000001']) {
    const { v, verdicts } = await run(`It works [1].\n\nSources\n1. ${line}`);
    assert.deepEqual(verdicts, ['REAL'], line);
    assert.deepEqual(tags(v, 'Look at these first'), []);
    assert.deepEqual(tags(v, 'Not checked'), ['Check the title']);
  }
  for (const line of ['Karlin JN, Brondum RH. Vitamin C for healing of rotator cuff tears in adults. Test J Surg. 2013;12:345-52. PMID 4000001', '"Vitamin C for healing of rotator cuff tears in adults." PMID 4000001', 'Vitamin C for healing of rotator cuff tears in adults. Test J Surg 2013. PMID 4000001'])
    assert.deepEqual((await run(`It works [1].\n\nSources\n1. ${line}`)).verdicts, ['WRONG_TITLE'], line);
});

test('a journal citation and a PMC number are looked up; a web link is listed with the link to open', async () => {
  const t = 'It was not superior (Test J Surg 2013;12(3):345-52). See https://example.org/a/very/long/path?x=1. Also www.example.com/page.';
  const { a, v, verdicts } = await run(t);
  assert.deepEqual(verdicts, ['REAL']);
  assert.match(v.groups[0].rows[0].text, /^Found by its journal/);
  assert.deepEqual(v.groups.find((g) => g.title === 'Not checked').rows.map((r) => r.link.url), ['https://example.org/a/very/long/path?x=1', 'https://www.example.com/page']);
  assert.doesNotMatch(doneLine(null, a), /names no source/);
  assert.deepEqual((await run('It helped (https://pmc.ncbi.nlm.nih.gov/articles/PMC4000001/).')).verdicts, ['REAL']);
  assert.deepEqual((await run('Smith et al. (Test J Surg 2013;12:345-52) saw it.')).verdicts, ['OTHER_WORK']);
  const gone = await run('It helped (Test J Surg 2013;12:9999-10) and (PMC9999999) and (Unheard J 2013;1:1-9).');
  assert.deepEqual(gone.a.by_place.map((x) => x.verdict).sort(), ['PLACE_NOT_FOUND', 'PLACE_NOT_FOUND', 'PLACE_UNKNOWN']);
  assert.deepEqual(tags(gone.v, 'Look at these first'), ['Not in PubMed', 'Not in PubMed']);
  assert.deepEqual((await run('It helped (PMID 4000001) and https://example.org/other says so.')).a.unverifiable, ['https://example.org/other']);
  assert.deepEqual((await run('It helped (PMID 4000001, https://example.org/same).')).a.unverifiable, []);
  assert.match(doneLine(null, (await run('It helped, see https://example.org/x.')).a), /1 source has no number/);
});

test('a journal is read out of the ways it is written', () => {
  const j = (t) => places(t).map((x) => [x.journal, x.year, x.volume, x.page].join('|'));
  assert.deepEqual(j('(N Engl J Med 2013;368:1675-84)'), ['N Engl J Med|2013|368|1675']);
  assert.deepEqual(j('Karlin JN. N. Engl. J. Med. 2013;368(18):1675-1684.'), ['N Engl J Med|2013|368|1675']);
  assert.deepEqual(j('Karlin JN. Bone Joint J. 2016;98-B(1 Suppl A):116-9'), ['Bone Joint J|2016|98-B|116']);
  assert.deepEqual(j('BMJ 2016;354:i3740 and Spine (Phila Pa 1976). 2019;44:12-9'), ['BMJ|2016|354|i3740', 'Spine (Phila Pa 1976)|2019|44|12']);
  assert.deepEqual(j('It rose in 2013; 40: 5 of them left.'), []);
});

test('only the journal, year, volume and page are sent, and never a link or the sentence', async () => {
  sent.length = 0;
  await run('Marigold sentence (Test J Surg 2013;12:345-52). Teal words https://example.org/private?name=x here.');
  assert.ok(sent.length > 0);
  for (const u of sent) assert.doesNotMatch(u, /marigold|teal|example\.org/i);
});

test('a reference list is read under any usual heading, or none; numbered claims are not a list', () => {
  const two = '1. Karlin JN, Brondum RH. Surgery versus physical therapy for a meniscal tear. Test J Surg, 2013.\n2. Harlow, P., & Quint, D. (2021). Lattice seeding of the infraspinatus footprint. Test J Surg, 103, 55-61.';
  for (const h of ['References', 'Key references', '**Selected References:**', 'Main sources', 'Cited references', 'References and further reading', 'Referencias', 'Fuentes', '## Bibliografía', '5. References', 'Sources & links'])
    assert.equal(linkRefs(`It works [1][2].\n\n${h}\n${two}`).refs.length, 2, h);
  assert.equal(linkRefs(`It works [1][2].\n\n${two}`).refs.length, 2);
  assert.equal(linkRefs('Findings:\n1. Karlin JN et al. found in 2013 that surgery and therapy were alike.\n2. Odell T et al. reported in 2019 that screening helped adults.').refs.length, 0);
  assert.equal(linkRefs('1. Physical therapy comes first in 2013 guidelines.\n2. Surgery is for locked knees, since 2019.').refs.length, 0);
});

test('a correct quote is not struck because its neighbour quotes the same words wrongly', async () => {
  const t = 'They wrote "we did not find significant differences between the study groups in functional improvement" (PMID 4000001). They also "find significant differences between the study groups in functional improvement" (PMID 4000001).';
  const { a, v } = await run(t);
  assert.deepEqual(a.quotes.map((q) => q.verdict), ['QUOTE_IN_SOURCE', 'QUOTE_DROPS_NO']);
  assert.deepEqual(v.sentences.map((s) => s.tag), ['Quote found', 'Look at this']);
});

test('a shortened quote is found piece by piece; what it hides is still caught', () => {
  const a = 'We did not find significant differences between the groups at 6 months (95% CI, 1 to 4). Surgery cost more than therapy did.';
  assert.equal(quoteMatch('we did not find significant differences ... at 6 months', a), 'SHORTENED');
  assert.equal(quoteMatch('[they] did not find significant differences between the groups', a), 'SHORTENED');
  assert.equal(quoteMatch('We did not find significant differences […] Surgery cost more than therapy', a), 'SHORTENED');
  assert.equal(quoteMatch('we did ... find significant differences between the groups', a), 'DROPS_NO');
  assert.equal(quoteMatch('Surgery cost more than therapy ... significant differences between the groups', a), null);
  assert.equal(quoteMatch('differences between the groups at 6 months [95% CI, 1 to 9]', a), 'CHANGED');
  assert.equal(quoteMatch('surgery was far better ... at every single visit', a), null);
});

test('a long quote in single marks is read; apostrophes are not quotes', () => {
  const q = (t) => extractQuotes(t).map((x) => x.quote);
  assert.deepEqual(q("It said 'patients assigned to surgery had far better scores at every visit' (PMID 4000001)."), ['patients assigned to surgery had far better scores at every visit']);
  assert.deepEqual(q("The patients' scores rose and the surgeons' notes agreed with the nurses' notes on every one of the visits."), []);
  assert.deepEqual(q("It said ‘the patient’s knee did not improve after the first operation’ (PMID 4000001)."), ['the patient’s knee did not improve after the first operation']);
});

test('the first line says what green does not mean, and a found paper links to its conclusion', async () => {
  const { v } = await run('Surgery was clearly far better (PMID 4000001).');
  assert.equal(v.summary[0], '1 of 1 is a real number, but the answer gives no title to compare. Open it to see that it is the paper the answer means.');
  assert.equal(v.groups[0].rows[0].more.text, 'Read the conclusion');
  assert.doesNotMatch((await run('It works (PMID 99999999).')).v.summary[0], /does not check/);
});

test('the topic box asks before it sends what may be a person, and medical names still run', () => {
  for (const t of ['Testy Mctestface 71 year old Springfield failed knee', 'mary 71yo hip pain', 'Testy Mctestface 71M knee', '71 year old from Springfield knee pain']) assert.equal(mayBePerson(t), true, t);
  for (const t of ['Oxford knee replacement 71 year old', 'Bankart repair', 'Bankart Repair 25 year old', 'Total Knee Replacement 71 year old', 'rotator cuff repair over age 65', 'hip fracture 80 year old women', 'Hill Sachs lesion 22 yo', 'John Insall knee score']) assert.equal(mayBePerson(t), false, t);
});

test('the ways chat tools link a paper: a site name is not a title, and the link belongs to the sentence before it', async () => {
  const t = '- **A trial (Karlin et al., 2013):** no difference at 6 months. ([pubmed.ncbi.nlm.nih.gov](https://pubmed.ncbi.nlm.nih.gov/4000001/?utm_source=x))\n- **Another (Smith et al., 2013):** it healed. ([example.org](https://example.org/doi/full/10.1000/p4000002))';
  const { a, verdicts } = await run(t);
  assert.deepEqual(verdicts, ['REAL', 'OTHER_WORK']);
  assert.deepEqual(a.unverifiable, []);
});

test('an entry with authors, journal and numbers but no title states no title', async () => {
  assert.deepEqual((await run('It works [1].\n\nReferences\n1. Karlin JN, Brondum RH, et al. Test J Surg. 2013;392(10158):1672-1682. PMID 4000001')).verdicts, ['REAL']);
  for (const e of ['Karlin JN, et al. Relat Orthop Test Res. 2013;473:1-9. PMID 4000001', 'Karlin JN, et al. Relat Orthop Test Res, 2013. PMID 4000001', 'Karlin et al. Relat Orthop Test Res 2013;473:1-9. PMID 4000001'])
    assert.deepEqual((await run(`It works [1].\n\nReferences\n1. ${e}`)).verdicts, ['REAL'], e);
  // With no number either, the journal, volume and page are looked up, not the journal's name as a title.
  assert.deepEqual((await run('It works [1].\n\nReferences\n1. Karlin JN, Brondum RH. Test J Surg. 2013;12:345-52.')).verdicts, ['REAL']);
});

test('a journal link that holds its DOI in another form is read as that DOI', () => {
  const d = (t) => extractIds(t).dois;
  assert.deepEqual(d('https://www.bmj.com/content/357/bmj.j1982?utm=1'), ['10.1136/bmj.j1982']);
  assert.deepEqual(d('https://www.nature.com/articles/s41598-020-12345-6'), ['10.1038/s41598-020-12345-6']);
  assert.deepEqual(d('https://www.thelancet.com/journals/lancet/article/PIIS0140-6736(18)32344-4/fulltext'), ['10.1016/s0140-6736(18)32344-4']);
  assert.deepEqual(d('https://www.nature.com/articles/news1'), []);
});

test('"It heals. (PMID 1)" cites for the sentence before the bracket', async () => {
  const { a } = await run('Smith et al. (2019) saw it heal. (PMID 4000001) It is cheap.');
  assert.equal(a.cited[0].verdict, 'OTHER_WORK');
  assert.deepEqual(a.unverifiable, []);
});

test('the first line names the problem before anything that is right', async () => {
  const first = async (t) => (await run(t)).v.summary[0];
  assert.equal(await first('It works (PMID 4000001). It heals (PMID 99999999).'), '1 of 2 citations is not in PubMed. 1 is a real number with no title to compare.');
  assert.match(await first('Smith et al. (2019) saw it (PMID 4000001). It heals (PMID 99999999).'), /^2 of 2 citations need a look: 1 not in PubMed, 1 beside a different author/);
  assert.equal(await first('It works (PMID 99999999).'), '1 of 1 citation is not in PubMed.');
  assert.match(await first('It works (PMID 4000001) and (Unheard J 2013;1:1-9).'), /^1 could not be checked, because PubMed did not recognise the journal\. 1 is a real number with no title to compare\./);
});
test('no lettering on the check page is smaller than 13 pixels', () => {
  const css = /<style>([\s\S]*?)<\/style>/.exec(readFileSync(new URL('../site/check.html', import.meta.url), 'utf8'))[1];
  assert.deepEqual([...css.matchAll(/(?:font:|font-size:)[^;}]*?\b(\d+)px/g)].map((m) => Number(m[1])).filter((n) => n < 13), []);
});

test('a wrong author is caught without "et al."; a place, a journal or a trial name is not taken for a person', async () => {
  for (const bad of ['Surgery worked (Smith 2013, PMID 4000001).', 'Surgery worked (Smith, 2013; PMID 4000001).', 'Smith 2013 found that it worked (PMID 4000001).', 'Smith and Jones (2013) agree (PMID 4000001).', 'Smith (2013) reported relief (PMID 4000001).', 'It worked, as shown by Smith (2013) (PMID 4000001).', 'Surgery worked (McKay & Lee, 2013; PMID 4000001).']) {
    const { v, verdicts } = await run(bad);
    assert.deepEqual(verdicts, ['OTHER_WORK'], bad);
    assert.match(v.groups[0].rows[0].say, /^The answer names (?:Smith|McKay).*\. This paper is by Karlin and others\. Check it\.$/, bad);
  }
  for (const ok of ['Surgery worked (Karlin 2013, PMID 4000001).', 'Karlin 2013 found that it worked (PMID 4000001).', 'Brøndum (2013) reported relief (PMID 4000001).', 'It was done in Finland (2013) and it helped (PMID 4000001).', 'It helped (Norway and Sweden, 2013; PMID 4000001).', 'It helped (Lancet 2013; PMID 4000001).', 'It helped (Bone Joint 2013, PMID 4000001).', 'It helped (METEOR 2013, PMID 4000001).', 'It helped (ProFHER 2013, PMID 4000001).', 'Medicare (2013) reported fewer stays (PMID 4000001).', 'Knee (2013) scores rose (PMID 4000001).']) {
    const { v, verdicts } = await run(ok);
    assert.deepEqual([verdicts, tags(v, 'Look at these first'), tags(v, 'Not checked')], [['REAL'], [], []], ok);
  }
  const { v, verdicts } = await run('The work in Oakville (2013) helped people (PMID 4000001).');
  assert.deepEqual([verdicts, tags(v, 'Look at these first'), tags(v, 'Not checked')], [['REAL'], [], ['Check the author']]);
});

test('"and colleagues", "and coworkers", "& associates" and "Smith\'s group" are read like "et al."', async () => {
  const ways = (n) => [`${n} and colleagues (2013) saw it`, `${n} and colleagues saw it`, `${n} and his coworkers (2013) saw it`, `${n} and co-workers 2013 saw it`, `In ${n} and associates (2013) it healed`, `It healed in the hands of ${n} and others (2013)`, `${n}'s group (2013) saw it`, `${n}’s team reported it`];
  for (const t of [...ways('Patel').map((x) => `${x} (PMID 4000001).`), 'It heals (Patel & associates, 2013; PMID 4000001).']) assert.deepEqual((await run(t)).verdicts, ['OTHER_WORK'], t);
  for (const t of [...ways('Karlin').map((x) => `${x} (PMID 4000001).`), 'It heals (Karlin & associates, 2013; PMID 4000001).', "Finland's study (2013) saw it (PMID 4000001).", 'Surgeons and others (2013) saw it (PMID 4000001).']) {
    const { v, verdicts } = await run(t);
    assert.deepEqual([verdicts, tags(v, 'Look at these first')], [['REAL'], []], t);
  }
  assert.match((await run('Patel and colleagues (2013) saw it (PMID 4000001).')).v.groups[0].rows[0].say, /^The answer names Patel and colleagues\. This paper is by Karlin and others\./);
});
