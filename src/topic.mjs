// Check a topic against the published record, and check an AI answer against the same record.
// Runs in Node 18+ and in the browser (fetch only, no imports), so site/topic.mjs is a byte copy.
// It reads PubMed's public index (titles, journals, dates, publication types, DOIs). It shows titles
// and links, never abstracts or full text, and it never summarizes: it reports what exists.

const EUTILS = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';

// The JBJS family as PubMed indexes it (journal title abbreviations), and the wider field.
export const SCOPES = {
  jbjs: {
    label: 'JBJS journals',
    journals: ['J Bone Joint Surg Am', 'J Bone Joint Surg Br', 'JBJS Rev', 'JB JS Open Access', 'JBJS Essent Surg Tech', 'JBJS Case Connect'],
  },
  ortho: {
    label: 'Orthopaedic journals',
    journals: ['J Bone Joint Surg Am', 'J Bone Joint Surg Br', 'JBJS Rev', 'JB JS Open Access', 'JBJS Essent Surg Tech', 'JBJS Case Connect',
      'Bone Joint J', 'Clin Orthop Relat Res', 'J Arthroplasty', 'Am J Sports Med', 'Arthroscopy', 'J Shoulder Elbow Surg',
      'Knee Surg Sports Traumatol Arthrosc', 'J Orthop Trauma', 'Spine (Phila Pa 1976)', 'J Am Acad Orthop Surg', 'Acta Orthop',
      'Osteoarthritis Cartilage', 'Foot Ankle Int', 'J Hand Surg Am', 'Bone Joint Res', 'J Pediatr Orthop'],
  },
  all: { label: 'All of PubMed', journals: [] },
};

// Highest level first. A record takes the first design its PubMed publication types match.
export const DESIGNS = [
  { id: 'guideline', label: 'Guidelines', pt: ['Practice Guideline', 'Guideline', 'Consensus Development Conference'] },
  { id: 'meta', label: 'Meta-analyses and systematic reviews', pt: ['Meta-Analysis', 'Systematic Review'] },
  { id: 'rct', label: 'Randomized trials', pt: ['Randomized Controlled Trial'] },
  { id: 'trial', label: 'Other clinical trials', pt: ['Clinical Trial', 'Controlled Clinical Trial', 'Clinical Trial, Phase III', 'Clinical Trial, Phase II'] },
  { id: 'study', label: 'Cohort, case-control and other studies', pt: ['Observational Study', 'Comparative Study', 'Multicenter Study', 'Journal Article'] },
  { id: 'review', label: 'Narrative reviews', pt: ['Review'] },
  { id: 'case', label: 'Case reports', pt: ['Case Reports'] },
];
const HIGH = new Set(['guideline', 'meta', 'rct']);

export function designOf(pubtypes = []) {
  const set = new Set(pubtypes);
  // Narrative reviews and case reports outrank the catch-all "Journal Article" type.
  for (const id of ['guideline', 'meta', 'rct', 'trial', 'case', 'review']) {
    const d = DESIGNS.find((x) => x.id === id);
    if (d.pt.some((p) => set.has(p))) return id;
  }
  return 'study';
}

export function buildQuery(topic, { scope = 'jbjs', since, until } = {}) {
  const t = String(topic ?? '').trim();
  if (!t) throw new Error('a topic is required');
  if (t.length > 300) throw new Error('keep the topic under 300 characters');
  const parts = [`(${t})`];
  const j = (SCOPES[scope] ?? SCOPES.jbjs).journals;
  if (j.length) parts.push(`(${j.map((x) => `"${x}"[ta]`).join(' OR ')})`);
  if (since || until) parts.push(`(${since ?? 1800}:${until ?? 3000}[dp])`);
  return parts.join(' AND ');
}

const designFilter = (d) => `(${d.pt.map((p) => `"${p}"[pt]`).join(' OR ')})`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// PubMed allows about 3 requests a second without a key. One request at a time, spaced.
// A 429 waits and tries again (up to three times); any other failure stops the check.
// One clock for every client, so the steps of one check (search, summaries, abstracts) never burst past
// PubMed's three requests a second. In a browser a 429 arrives with no CORS header and looks like a
// network failure, so a failed fetch is retried the same way a 429 is.
let lastCall = 0;
function client(fetchImpl = globalThis.fetch, gap = 400) {
  return async (path, params) => {
    const u = `${EUTILS}/${path}?${new URLSearchParams({ db: 'pubmed', retmode: 'json', tool: 'orthoharness', ...params })}`;
    params = { retmode: 'json', ...params };
    for (let attempt = 0; ; attempt++) {
      const wait = lastCall + gap - Date.now();
      if (wait > 0) await sleep(wait);
      lastCall = Date.now();
      let r;
      try { r = await fetchImpl(u); } catch (e) {
        if (attempt < 4) { await sleep(Math.max(gap, 500) * 2 ** attempt); continue; }
        throw new Error(`PubMed did not answer after ${attempt + 1} tries (${e.message})`);
      }
      if (r.status === 429 && attempt < 4) { await sleep(Math.max(gap, 500) * 2 ** attempt); continue; }
      if (!r.ok) throw new Error(`PubMed answered ${r.status}`);
      return params.retmode === 'xml' ? r.text() : r.json();
    }
  };
}

function record(s) {
  const ids = Object.fromEntries((s.articleids ?? []).map((a) => [a.idtype, a.value]));
  const year = Number(String(s.pubdate ?? s.sortpubdate ?? '').slice(0, 4)) || null;
  return {
    pmid: String(s.uid), title: String(s.title ?? '').replace(/<[^>]+>/g, ''), journal: s.source ?? '', year,
    design: designOf(s.pubtype), pubtypes: s.pubtype ?? [], doi: ids.doi ?? null,
    retracted: (s.pubtype ?? []).includes('Retracted Publication'),
    url: `https://pubmed.ncbi.nlm.nih.gov/${s.uid}/`,
  };
}

async function summaries(get, ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 100) {
    const r = await get('esummary.fcgi', { id: ids.slice(i, i + 100).join(',') });
    for (const id of r.result?.uids ?? []) out.push(record(r.result[id]));
  }
  return out;
}

// The evidence map: how much exists at each level, the strongest records, and where it runs out.
export async function checkTopic(topic, opts = {}) {
  const { scope = 'jbjs', since, until, per = 5, fetch: f, gap } = opts;
  const get = client(f, gap);
  const term = buildQuery(topic, { scope, since, until });
  const total = Number((await get('esearch.fcgi', { term, retmax: 0 })).esearchresult?.count ?? 0);
  const levels = [];
  for (const d of DESIGNS.filter((x) => ['guideline', 'meta', 'rct', 'trial'].includes(x.id))) {
    const r = await get('esearch.fcgi', { term: `${term} AND ${designFilter(d)}${d.id === 'trial' ? ` NOT ${designFilter(DESIGNS.find((x) => x.id === 'rct'))}` : ''}`, retmax: per, sort: 'pub_date' });
    levels.push({ id: d.id, label: d.label, count: Number(r.esearchresult?.count ?? 0), ids: r.esearchresult?.idlist ?? [] });
  }
  const rel = await get('esearch.fcgi', { term, retmax: per * 2, sort: 'relevance' });
  const ids = [...new Set([...levels.flatMap((l) => l.ids), ...(rel.esearchresult?.idlist ?? [])])];
  const recs = await summaries(get, ids);
  const byId = Object.fromEntries(recs.map((r) => [r.pmid, r]));
  for (const l of levels) { l.records = l.ids.map((id) => byId[id]).filter(Boolean); delete l.ids; }
  const relevant = (rel.esearchresult?.idlist ?? []).map((id) => byId[id]).filter(Boolean);
  const high = levels.filter((l) => HIGH.has(l.id)).reduce((s, l) => s + l.count, 0);
  const newestHigh = Math.max(0, ...levels.filter((l) => HIGH.has(l.id)).flatMap((l) => l.records.map((r) => r.year ?? 0)));
  const thisYear = opts.now ? new Date(opts.now).getFullYear() : new Date().getFullYear();
  const runsOut = [];
  if (!total) runsOut.push(`Nothing in ${SCOPES[scope]?.label ?? scope} matches this topic. Try other words, or widen the scope.`);
  else if (!high) runsOut.push('No article PubMed types as a guideline, meta-analysis or randomized trial matches. Read the titles: a trial summary or commentary may not be typed.');
  else if (newestHigh && thisYear - newestHigh >= 5) runsOut.push(`The newest article PubMed types as a guideline, meta-analysis or randomized trial here is from ${newestHigh}.`);
  if (levels.find((l) => l.id === 'rct')?.count === 0 && levels.find((l) => l.id === 'meta')?.count > 0)
    runsOut.push('Reviews exist, but no article in this scope is typed as a randomized trial. A review is only as strong as what it pooled; trial summaries and commentaries may not be typed, so read the titles.');
  const retracted = recs.filter((r) => r.retracted);
  if (retracted.length) runsOut.push(`${retracted.length} retracted ${retracted.length === 1 ? 'record' : 'records'} in the results; they are marked.`);
  return { topic, scope, scope_label: SCOPES[scope]?.label ?? scope, query: term, total, levels, relevant, runs_out: runsOut, source: 'PubMed (NCBI E-utilities), titles and links only' };
}

// Pull every DOI and PMID out of an answer, then say which are real, which belong to the topic,
// and which strong records the answer left out.
export function extractIds(text) {
  const s = String(text ?? '');
  const dois = [...new Set([...s.matchAll(/\b10\.\d{4,9}\/[^\s"'<>\])]+/gi)].map((m) => m[0].replace(/[.,;:]+$/, '').toLowerCase()))];
  const pmids = [...new Set([...s.matchAll(/\bPMID[:\s#]*?(\d{1,9})\b|pubmed\.ncbi\.nlm\.nih\.gov\/(\d{6,9})/gi)].map((m) => m[1] ?? m[2]))];
  // Author-year mentions with no identifier cannot be checked; they are counted, never passed.
  const bare = [...s.matchAll(/\(([A-Z][A-Za-z'\-]+(?: et al\.?)?,? (?:19|20)\d{2})\)/g)].map((m) => m[1]);
  return { dois, pmids, bare };
}

// Most AI answers cite by number, [1], with the papers in a list under "References". Follow the number to its
// paper: each marker in the text gains the identifiers of the entry it points to, and the list is set apart.
// Only lines under such a heading count as the list, so a numbered list of claims is never mistaken for one.
const REF_HEAD = /^[#*_\s]*(?:references|reference list|sources|citations|bibliography|works cited)[*_\s]*:?[*_\s]*$/i;
const REF_LINE = /^\s*(?:[-*•]\s*)?(?:\[\^?(\d{1,3})\]:?|(\d{1,3})[.)])\s+/;
const REF_ENTRY = /^\s*(?:\[\d{1,3}\]|\d{1,3}[.)])\s+[A-Z][\w'’-]+(?: [A-Z][\w'’-]+)? [A-Z]{1,3}(?:,|\.|;| et al).*(?:PMID:?\s*\d{4,9}|10\.\d{4,9}\/\S+)\s*\.?\s*$/;
export function linkRefs(text) {
  const lines = String(text ?? '').replace(/\r/g, '').split('\n');
  let at = lines.findIndex((l) => REF_HEAD.test(l) && l.trim());
  // A pasted reference often has no "References" heading. A numbered line that opens with an author ("Smith J,") and
  // ends in its own PMID or DOI is one reference, so its title is held against the record. A numbered claim is not.
  if (at < 0) {
    at = lines.findIndex((l) => REF_ENTRY.test(l));
    if (at < 0 || !lines.slice(at).every((l) => !l.trim() || REF_ENTRY.test(l))) return { body: lines.join('\n'), refs: [] };
    lines.splice(at, 0, 'References');
  }
  const refs = [];
  let end = lines.length;
  for (let i = at + 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim()) continue;
    if (/^#{1,6}\s/.test(l)) { end = i; break; }
    const m = REF_LINE.exec(l);
    const last = refs[refs.length - 1];
    if (m) refs.push({ n: Number(m[1] ?? m[2]), text: l.slice(m[0].length).trim() });
    else if (last?.n && /^\s/.test(l)) last.text += ' ' + l.trim();
    else refs.push({ n: null, text: l.replace(/^\s*[-*•]\s*/, '').trim() });
  }
  const names = (n) => { const r = refs.find((x) => x.n === n); if (!r) return []; const ids = extractIds(r.text); return ids.pmids.length ? ids.pmids.map((p) => `PMID ${p}`) : ids.dois; };
  const mark = (inside) => {
    const ns = inside.replace(/\^/g, '').split(/\s*,\s*/).flatMap((x) => { const [a, b] = x.split(/\s*[-–]\s*/).map(Number); return b && b >= a && b - a < 50 ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : [a]; });
    const ids = [...new Set(ns.flatMap(names))];
    return ids.length ? `[${inside}: ${ids.join(' ; ')} ]` : `[${inside}]`;
  };
  const M = String.raw`\[(\^?\d{1,3}(?:\s*[,–-]\s*\^?\d{1,3})*)\]`;
  const body = [...lines.slice(0, at), ...lines.slice(end)].join('\n')
    .replace(new RegExp(String.raw`\]\[(?=\^?\d)`, 'g'), '] [')
    // "claim.[1]" and "claim. [1]" both mean the sentence before the marker.
    .replace(new RegExp(String.raw`([.!?])(["”]?)[ \t]?((?:${M}[ \t]?)+)(?=\s|$)`, 'g'), (_, stop, q, marks) => `${q} ${marks.trim()}${stop}${/[ \t]$/.test(marks) ? ' ' : ''}`)
    .replace(new RegExp(M, 'g'), (_, inside) => mark(inside));
  return { body, refs };
}

// Existence is not identity: a real PMID or DOI can be pasted under another paper's title. Where the answer
// states a title (a reference entry, a link, a quoted title), three quarters of the words of the paper's real
// title, or its whole main part, must be there. An entry that gives only authors or a journal states no title and is not judged.
const SMALL = new Set('the and for with from into that this are was were has not after before versus among between'.split(' '));
const titleWords = (t) => [...new Set(squash(t).split(' ').filter((w) => w.length >= 3 && !SMALL.has(w)))];
const noIds = (t) => t.replace(/https?:\/\/\S+/gi, ' ').replace(/\b10\.\d{4,9}\/\S+/gi, ' ').replace(/\b(?:PMID|PMCID|doi)\b[:\s#]*(?:PMC)?\d*/gi, ' ').replace(/[*_]/g, '');
const TITLE_CUE = /\b(?:titled|entitled|title:)\s*,?\s*$/i;
const TITLE_SHAPE = /:\s*(?:an? |the )?[^:]*\b(?:trial|review|study|analysis|meta-analysis|cohort)\.?$/i;
export function statedTitles(answer) {
  const { body, refs } = linkRefs(answer);
  const out = [];
  for (const r of refs) {
    const ids = extractIds(r.text);
    if (ids.pmids.length + ids.dois.length === 0) continue;
    const t = noIds(r.text);
    const named = t.split(/[.?!]["”]?\s+|["“”]/).some((x) => titleWords(x).length >= 4 && !/\bet al\b|[A-Z][\w'’-]+,? (?:[A-Z]\.? ?){1,3}(?:,|;|&|$)/.test(x.trim()) && !/^\W*(?:the )?(?:[a-z]+ ){0,2}journal\b/i.test(x.trim()));
    if (named) out.push({ ids, title: t });
  }
  for (const m of String(answer ?? '').matchAll(/\[([^\]\n]{15,400})\]\((https?:\/\/[^)\s]+)\)/g)) {
    const ids = extractIds(m[2]);
    if (ids.pmids.length + ids.dois.length === 1 && titleWords(m[1]).length >= 4) out.push({ ids, title: m[1] });
  }
  for (const line of sentences(body)) {
    const ids = extractIds(line);
    if (new Set([...ids.pmids, ...ids.dois]).size !== 1) continue;
    for (const m of line.matchAll(/["“]([^"“”]{15,400})["”]/g)) {
      const q = m[1].trim().replace(/[.,]$/, '');
      if (titleWords(q).length >= 3 && (TITLE_CUE.test(line.slice(0, m.index)) || TITLE_SHAPE.test(q))) out.push({ ids, title: q, quote: m[1].trim() });
    }
  }
  return out;
}
export function titleFits(real, stated) {
  // PubMed prints a translated title in brackets; the answer may give the original.
  if (/^\s*\[/.test(real)) return true;
  const have = new Set(titleWords(stated));
  const share = (t) => { const w = titleWords(t); return w.length ? w.filter((x) => have.has(x)).length / w.length : 1; };
  // Three quarters of the title, or all of its main part when the subtitle was left off.
  const main = String(real).split(/[:?]\s|\.\s(?=[A-Z])/)[0];
  return share(real) >= 0.75 || (titleWords(main).length >= 3 && share(main) === 1);
}

// evidence may be null: an answer can be checked on its own, without naming a topic. A real citation is then REAL.
export async function checkAnswer(answer, evidence = null, opts = {}) {
  const get = client(opts.fetch, opts.gap);
  const linked = linkRefs(answer);
  const { dois, pmids } = extractIds(answer);
  const bare = [...extractIds(answer).bare, ...linked.refs.filter((r) => { const i = extractIds(r.text); return !i.pmids.length && !i.dois.length; }).map((r) => (r.text.length > 120 ? r.text.slice(0, 117) + '…' : r.text))];
  const stated = statedTitles(answer);
  const levels = evidence?.levels ?? [];
  const known = [...levels.flatMap((l) => l.records), ...(evidence?.relevant ?? [])];
  const inSet = (r) => known.some((k) => k.pmid === r.pmid || (k.doi && r.doi && k.doi.toLowerCase() === r.doi.toLowerCase()));
  const found = [];
  if (pmids.length) found.push(...(await summaries(get, pmids)).filter((r) => r.title));
  const missingDoi = dois.filter((d) => !found.some((r) => r.doi?.toLowerCase() === d));
  // Twenty at a time: a long reference list is a few requests, not one for each entry.
  const ids = new Set();
  for (let i = 0; i < missingDoi.length; i += 20) {
    const some = missingDoi.slice(i, i + 20);
    const r = await get('esearch.fcgi', { term: some.map((d) => `"${d}"[doi]`).join(' OR '), retmax: 100 });
    for (const id of r.esearchresult?.idlist ?? []) if (!found.some((x) => x.pmid === id)) ids.add(id);
  }
  if (ids.size) found.push(...(await summaries(get, [...ids])).filter((r) => r.doi && missingDoi.includes(r.doi.toLowerCase())));
  const cited = [
    ...pmids.map((p) => ({ id: `PMID ${p}`, rec: found.find((r) => r.pmid === p) })),
    ...dois.filter((d) => !pmids.some((p) => found.find((r) => r.pmid === p)?.doi?.toLowerCase() === d))
      .map((d) => ({ id: d, rec: found.find((r) => r.doi?.toLowerCase() === d) })),
  ].map(({ id, rec }) => {
    const wrong = rec && stated.find((t) => (t.ids.pmids.includes(rec.pmid) || (rec.doi && t.ids.dois.includes(rec.doi.toLowerCase()))) && !titleFits(rec.title, t.title));
    return {
      cited: id,
      verdict: !rec ? 'NOT_IN_PUBMED' : rec.retracted ? 'RETRACTED' : wrong ? 'WRONG_TITLE' : !evidence ? 'REAL' : inSet(rec) ? 'IN_EVIDENCE' : 'REAL_OUTSIDE_SEARCH',
      record: rec ?? null,
    };
  });
  const wrongPmids = new Set(cited.filter((c) => c.verdict === 'WRONG_TITLE').map((c) => c.record.pmid));
  const titles = new Set(stated.filter((t) => t.quote).map((t) => t.quote));
  const quotes = await quoteGate(get, extractQuotes(linked.body).filter((q) => !titles.has(q.quote)), found);
  // A sentence is not weighed against a paper it did not mean to cite.
  const proportion = await proportionGate(get, linked.body, found.filter((r) => !wrongPmids.has(r.pmid)));
  const citedPmids = new Set(cited.filter((c) => c.record).map((c) => c.record.pmid));
  const left_out = levels.filter((l) => HIGH.has(l.id)).flatMap((l) => l.records).filter((r) => !citedPmids.has(r.pmid) && !r.retracted);
  return {
    cited, quotes, proportion, unverifiable: bare, left_out,
    counts: {
      cited: cited.length,
      ...Object.fromEntries(['IN_EVIDENCE', 'REAL', 'REAL_OUTSIDE_SEARCH', 'WRONG_TITLE', 'NOT_IN_PUBMED', 'RETRACTED'].map((v) => [v, cited.filter((c) => c.verdict === v).length])),
      unverifiable: bare.length, high_level_left_out: left_out.length,
      quotes: quotes.length, quotes_in_source: quotes.filter((q) => q.verdict === 'QUOTE_IN_SOURCE').length,
      claims_flagged: proportion.claims.filter((c) => c.flags.length).length, sources_flagged: proportion.sources.length,
    },
  };
}

// "It cites every ..." is said only when strong evidence was shown and the answer cites it: no evidence, or an
// answer with no citation, earns no praise.
export function citesAllStrong(e, a) {
  const strong = (e?.levels ?? []).filter((l) => HIGH.has(l.id)).flatMap((l) => l.records).filter((r) => !r.retracted);
  const cited = new Set(a.cited.filter((c) => c.verdict === 'IN_EVIDENCE').map((c) => c.record.pmid));
  return strong.length > 0 && strong.every((r) => cited.has(r.pmid));
}

// The result in plain sentences, problems first. It counts; it never says an answer is right.
export function answerSummary(a) {
  const c = a.counts, out = [];
  const real = c.IN_EVIDENCE + c.REAL + c.REAL_OUTSIDE_SEARCH;
  if (!c.cited) out.push('It cites no DOI or PMID, so none of its sources can be checked.');
  else {
    const bad = [[c.NOT_IN_PUBMED, 'not in PubMed'], [c.WRONG_TITLE, "under another paper's title"], [c.RETRACTED, 'retracted']].filter(([n]) => n).map(([n, w]) => `${n} ${w}`);
    out.push(`${real} of ${c.cited} ${c.cited === 1 ? 'citation' : 'citations'} found in PubMed with nothing wrong in the record${bad.length ? `; ${bad.join(', ')}` : ''}.`);
  }
  if (c.quotes) out.push(`${c.quotes_in_source} of ${c.quotes} ${c.quotes === 1 ? 'quote' : 'quotes'} found word for word in the cited abstract.`);
  if (c.unverifiable) out.push(`${c.unverifiable} ${c.unverifiable === 1 ? 'source has' : 'sources have'} no DOI or PMID and could not be checked.`);
  return out;
}

// The quote gate. A claim that quotes its source can be checked without reading for meaning:
// the quoted words either appear in that paper's PubMed abstract, or they do not (its title alone does not count).
// Abstracts are matched against and handed to the model to quote; the page never displays them. A quote not in the abstract may be in the
// full text, so that verdict is a reason to look, not a finding of fabrication.
export function squash(s) {
  return String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;|&#x[0-9a-f]+;|&#\d+;/gi, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
}

export function extractQuotes(text) {
  const s = String(text ?? '');
  const out = [];
  // Pair quote marks in order first, then skip the short ones: filtering inside the pattern would
  // pair a short quote's closing mark with the next quote's opening one.
  for (const m of s.matchAll(/["“]([^"“”]*)["”]/g)) {
    const quote = m[1].trim();
    if (quote.length < 20 || quote.length > 600 || squash(quote).split(' ').length < 5) continue;
    const end = m.index + m[0].length;
    // Look only inside the quote's own sentence, so a bare quote never borrows its neighbour's citation.
    const tail = s.slice(end, end + 160); const stop = tail.search(/[.!?]\s+(?=[A-Z"\u201c])/);
    const after = extractIds(stop < 0 ? tail : tail.slice(0, stop + 1));
    const head = s.slice(Math.max(0, m.index - 160), m.index); const cut = Math.max(-1, ...[...head.matchAll(/[.!?]\s+/g)].map((x) => x.index + x[0].length - 1));
    const before = extractIds(head.slice(cut + 1));
    const pick = (x) => (x.pmids[0] ? { pmid: x.pmids[0] } : x.dois[0] ? { doi: x.dois[0] } : null);
    out.push({ quote, source: pick(after) ?? pick(before) });
  }
  return out;
}

export function parseAbstracts(xml) {
  const out = {};
  for (const block of String(xml).split('</PubmedArticle>')) {
    const pmid = /<PMID[^>]*>(\d+)<\/PMID>/.exec(block)?.[1];
    if (!pmid) continue;
    const title = /<ArticleTitle[^>]*>([\s\S]*?)<\/ArticleTitle>/.exec(block)?.[1] ?? '';
    const abs = [...block.matchAll(/<AbstractText[^>]*>([\s\S]*?)<\/AbstractText>/g)].map((x) => x[1]).join(' ');
    const text = abs.replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&#?[a-z0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
    out[pmid] = { title: squash(title), abstract: squash(abs), has_abstract: Boolean(abs.trim()), text };
  }
  return out;
}

// The abstracts a model is allowed to quote: one PubMed request for every record in the evidence.
export async function fetchAbstracts(evidence, opts = {}) {
  const pmids = [...new Set([...evidence.levels.flatMap((l) => l.records), ...evidence.relevant].map((r) => r.pmid))];
  if (!pmids.length) return {};
  const parsed = parseAbstracts(await client(opts.fetch, opts.gap)('efetch.fcgi', { id: pmids.join(','), rettype: 'abstract', retmode: 'xml' }));
  return Object.fromEntries(Object.entries(parsed).filter(([, v]) => v.text).map(([k, v]) => [k, v.text]));
}

async function quoteGate(get, quotes, resolved) {
  const byDoi = (d) => resolved.find((r) => r.doi && r.doi.toLowerCase() === d);
  const items = quotes.map((q) => ({ ...q, record: q.source?.pmid ? resolved.find((r) => r.pmid === q.source.pmid) : q.source?.doi ? byDoi(q.source.doi) : null }));
  const pmids = [...new Set(items.filter((i) => i.record).map((i) => i.record.pmid))];
  const src = pmids.length ? parseAbstracts(await get('efetch.fcgi', { id: pmids.join(','), rettype: 'abstract', retmode: 'xml' })) : {};
  return items.map((i) => {
    if (!i.record) return { quote: i.quote, verdict: 'QUOTE_NO_SOURCE', record: null };
    const t = src[i.record.pmid];
    const q = squash(i.quote);
    if (t && t.abstract.includes(q)) return { quote: i.quote, verdict: 'QUOTE_IN_SOURCE', record: i.record };
    // A paper's own title is always found in its own record, so quoting it proves nothing about a claim.
    if (t && t.title.includes(q)) return { quote: i.quote, verdict: 'QUOTE_IS_TITLE', record: i.record };
    return { quote: i.quote, verdict: t?.has_abstract ? 'QUOTE_NOT_IN_ABSTRACT' : 'QUOTE_NO_ABSTRACT', record: i.record };
  });
}

// The proportion gate (2026-10-21, after Billi, "The Claims We Don't Quite Make"). The quote gate asks whether
// the words are in the paper; a sentence can pass it and still claim more than the paper's design shows, because
// the abstract's own conclusion is often the sentence that outruns it. This gate reads words, not meaning: it
// names a mismatch between how strongly a sentence speaks and what the cited record's design and abstract
// report, in either direction (a doubt pushed past the source is flagged as well as a promise). No model is used,
// and a flag is a reason to read the paper, not a finding.
const RX = {
  causal: /\b(causes?|caused|causing|leads? to|led to|prevents?|prevented|protects? against|results? in|drives?)\b/i,
  predict: /\b(predicts?|predicted|predictive|predictor|detects?|detecting|detection|identif(?:y|ies|ying) (?:individuals|patients|people|those)|diagnos\w*|early warning|your (?:risk|future))\b/i,
  intense: /\b(strongly|significantly|dramatically|substantially|clearly|proves?|proven|definitively|major)\b/i,
  doubt: /\b(no (?:evidence|link|effect|association|benefit|relationship)|debunk\w*|disprov\w*|a myth|does not (?:work|matter)|has no effect)\b/i,
  effect: /\b(improv\w+|better|worse|superior|inferior|reduc\w+|increas\w+|decreas\w+|lower(?:s|ed)?|raises?|effective\w*|benefi\w+|works?|outperform\w*|risk)\b/i,
  hedge: /\b(may|might|could|suggests?|suggesting|associat\w+|linked|correlat\w+|modest\w*|small|weak|in (?:one|this|a) (?:study|cohort)|observational|not (?:yet )?(?:sufficient|proven|established))\b/i,
  modest: /\b(modest\w*|small(?:er)?|weak(?:ly)?|slight(?:ly)?)\b/i,
  limit: /(causal\w*|causation)\s+(?:cannot|could not|can ?not|was not|is not)\s+(?:be\s+)?(?:inferred|established|determined)|not (?:yet )?sufficient for individual|did not survive|no(?:t)? (?:statistically )?significant/i,
  accuracy: /\b(AUC|area under the (?:receiver|curve)|C[- ]statistic|c-index|sensitivity|specificity|positive predictive|negative predictive|discriminat\w+)\b/i,
  signif: /\bP\s*(?:<|=|≤)\s*0?\.0[0-4]\d*|\bP\s*<\s*0?\.001/i,
};
const STRONG_DESIGN = new Set(['guideline', 'meta', 'rct', 'trial']);
export function conclusionOf(text) {
  const t = String(text ?? '');
  const m = /\bConclusions?(?: and (?:Clinical )?Relevance)?\s*[:.]?\s+([\s\S]+?)(?:\s+(?:Level of Evidence|ClinicalTrials\.gov|Trial registration|©)|$)/i.exec(t);
  if (m) return m[1].trim();
  const sents = t.split(/(?<=[.!?])\s+(?=[A-Z])/); return (sents[sents.length - 1] ?? '').trim();
}
export function claimFlags(sentence, rec, abstractText) {
  const s = String(sentence), a = String(abstractText ?? ''), design = rec?.design ?? 'study';
  const flags = [];
  const hedged = RX.hedge.test(s);
  if (RX.causal.test(s) && !STRONG_DESIGN.has(design) && !hedged) flags.push('CAUSAL_FROM_OBSERVATIONAL');
  if (RX.predict.test(s) && a && !RX.accuracy.test(a)) flags.push('PREDICTION_WITHOUT_ACCURACY');
  if (RX.intense.test(s) && RX.modest.test(a)) flags.push('STRONGER_THAN_SOURCE');
  // Only a sentence that claims an effect can drop a limit; one that only describes the field cannot.
  if (!hedged && RX.limit.test(a) && !RX.doubt.test(s) && [RX.causal, RX.predict, RX.intense, RX.effect].some((r) => r.test(s))) flags.push('QUALIFIER_DROPPED');
  if (RX.doubt.test(s) && RX.signif.test(a)) flags.push('DOUBT_PAST_SOURCE');
  return flags;
}
export function sourceFlags(rec, abstractText) {
  const c = conclusionOf(abstractText);
  if (!c) return [];
  const flags = [];
  if (RX.predict.test(c) && !RX.accuracy.test(abstractText)) flags.push('CONCLUSION_PREDICTS_WITHOUT_ACCURACY');
  if (RX.causal.test(c) && !STRONG_DESIGN.has(rec?.design ?? 'study') && !RX.hedge.test(c)) flags.push('CONCLUSION_CAUSAL_FROM_OBSERVATIONAL');
  return flags;
}
export function sentencesWithIds(text) {
  return String(text ?? '').split(/(?<=[.!?])\s+(?=[A-Z"“(])/).map((t) => t.trim()).filter(Boolean)
    .map((t) => ({ text: t, ids: extractIds(t) })).filter((x) => x.ids.pmids.length || x.ids.dois.length);
}
async function proportionGate(get, answer, resolved) {
  const pmids = [...new Set(resolved.map((r) => r.pmid))];
  const src = pmids.length ? parseAbstracts(await get('efetch.fcgi', { id: pmids.join(','), rettype: 'abstract', retmode: 'xml' })) : {};
  const find = (ids) => resolved.find((r) => ids.pmids.includes(r.pmid) || (r.doi && ids.dois.includes(r.doi.toLowerCase())));
  const claims = sentencesWithIds(answer).map((x) => {
    const rec = find(x.ids); const a = rec ? src[rec.pmid]?.text ?? '' : '';
    return { sentence: x.text, record: rec ?? null, has_abstract: Boolean(a), flags: rec && a ? claimFlags(x.text, rec, a) : [] };
  }).filter((c) => c.record);
  const sources = resolved.map((rec) => {
    const a = src[rec.pmid]?.text ?? '';
    return { record: rec, design: rec.design, conclusion: conclusionOf(a), flags: a ? sourceFlags(rec, a) : [] };
  }).filter((x) => x.flags.length);
  return { claims, sources };
}
export const PROPORTION_WORDS = {
  CAUSAL_FROM_OBSERVATIONAL: 'speaks of cause, but the cited paper is not a trial or a review of trials',
  PREDICTION_WITHOUT_ACCURACY: 'speaks of predicting or detecting, but the abstract reports no accuracy (AUC, sensitivity, specificity)',
  STRONGER_THAN_SOURCE: 'says it more strongly than the abstract, which calls the effect modest or small',
  QUALIFIER_DROPPED: 'drops a limit the abstract states (cause not shown, not significant, or not for individuals)',
  DOUBT_PAST_SOURCE: 'doubts more than the source does: the abstract reports a statistically significant finding',
  CONCLUSION_PREDICTS_WITHOUT_ACCURACY: 'the paper\'s own conclusion speaks of predicting or detecting, and its abstract reports no accuracy: this is the sentence that travels',
  CONCLUSION_CAUSAL_FROM_OBSERVATIONAL: 'the paper\'s own conclusion speaks of cause from a design that cannot show it',
};

// The instruction that turns a model into one the gates can check: cite only from this list,
// quote the sentence that supports each claim, and say so when the list does not answer it.
// Pass the abstracts (fetchAbstracts) or the model is asked to quote words it was never shown.
export function groundedPrompt(e, abstracts = null) {
  const recs = [...new Map([...e.levels.flatMap((l) => l.records), ...e.relevant].map((r) => [r.pmid, r])).values()];
  const ab = (r) => {
    if (!abstracts) return [];
    const t = abstracts[r.pmid];
    return [t ? `  Abstract: ${t.length > 1600 ? t.slice(0, 1600) + ' [abstract cut here]' : t}` : '  Abstract: none in PubMed (do not quote this record)'];
  };
  return [
    `Question: ${e.topic}`,
    '',
    `You may cite only these records (${e.scope_label}, from PubMed). Do not cite anything else.`,
    ...recs.flatMap((r) => [`- PMID ${r.pmid} · ${r.year ?? ''} · ${r.journal} · ${DESIGNS.find((d) => d.id === r.design)?.label ?? r.design} · ${r.title}`, ...ab(r)]),
    '',
    'Rules:',
    '1. Every claim ends with the PMID it rests on, written as (PMID 12345678).',
    '2. Every claim quotes, in double quotes, the exact words from that paper\'s abstract that support it (a finding, not the title). Copy them; do not paraphrase inside the quotes.',
    '3. If these records do not answer the question, say "not enough information" and say what is missing. That is a correct answer.',
    '4. Name the level of each source (guideline, meta-analysis, randomized trial, other). Prefer the highest level.',
    ...e.runs_out.map((n) => `Note: ${n}`),
  ].join('\n');
}

const VERDICT_WORDS = {
  IN_EVIDENCE: 'real, and in the evidence for this topic',
  REAL: 'real: found in PubMed',
  WRONG_TITLE: 'wrong title: this number belongs to a different paper than the one the answer names',
  REAL_OUTSIDE_SEARCH: 'real, but not in this search (another journal, or other words): check that it is about this question',
  NOT_IN_PUBMED: 'not in PubMed: check it by hand (not a finding of fabrication)',
  RETRACTED: 'retracted',
  QUOTE_IN_SOURCE: 'the quoted words are in that paper\'s abstract',
  QUOTE_IS_TITLE: 'the quoted words are the paper\'s title: that names the paper, it does not support a claim',
  QUOTE_NOT_IN_ABSTRACT: 'the quoted words are not in that paper\'s abstract: they may be in the full text, so read it',
  QUOTE_NO_ABSTRACT: 'PubMed has no abstract for that paper: read the full text',
  QUOTE_NO_SOURCE: 'no PMID or DOI next to the quote, so there is nothing to check it against',
};

export function answerMarkdown(a) {
  const L = ['## The answer you pasted', '', ...answerSummary(a).map((x) => `**${x}**`), ''];
  for (const c of a.cited) L.push(`- ${c.cited}: ${VERDICT_WORDS[c.verdict]}${c.record ? ` (${c.record.year} · ${c.record.journal} · ${c.record.title})` : ''}`);
  for (const q of a.quotes ?? []) L.push(`- "${q.quote.length > 120 ? q.quote.slice(0, 117) + '…' : q.quote}": ${VERDICT_WORDS[q.verdict]}${q.record ? ` (PMID ${q.record.pmid})` : ''}`);
  for (const c of a.proportion?.claims ?? []) for (const f of c.flags) L.push(`- "${c.sentence.length > 120 ? c.sentence.slice(0, 117) + '…' : c.sentence}": ${PROPORTION_WORDS[f]} (PMID ${c.record.pmid})`);
  for (const x of a.proportion?.sources ?? []) for (const f of x.flags) L.push(`- PMID ${x.record.pmid}: ${PROPORTION_WORDS[f]}. Its conclusion: "${x.conclusion.length > 200 ? x.conclusion.slice(0, 197) + '…' : x.conclusion}"`);
  if (a.unverifiable.length) L.push(`- ${a.unverifiable.length} author-year ${a.unverifiable.length === 1 ? 'mention' : 'mentions'} with no DOI or PMID (${a.unverifiable.join('; ')}): cannot be checked, never counted as a pass`);
  return L;
}

export function topicMarkdown(e, a = null) {
  const L = [`# ${e.topic}`, '', `${e.scope_label} · ${e.total} matching ${e.total === 1 ? 'article' : 'articles'} in PubMed · titles and links only`, ''];
  for (const n of e.runs_out) L.push(`> ${n}`);
  if (e.runs_out.length) L.push('');
  L.push('| Level | Articles |', '|---|---|', ...e.levels.map((l) => `| ${l.label} | ${l.count} |`), '');
  const line = (r) => `- ${r.year ?? '–'} · ${r.journal} · ${r.title}${r.retracted ? ' **(RETRACTED)**' : ''} ${r.url}`;
  for (const l of e.levels.filter((x) => x.records.length)) L.push(`## ${l.label}, newest first`, '', ...l.records.map(line), '');
  if (e.relevant.length) L.push('## Most relevant, any level', '', ...e.relevant.map(line), '');
  if (a) {
    L.push(...answerMarkdown(a));
    if (a.left_out.length) L.push('', `**Strong evidence the answer did not cite (${a.left_out.length}):**`, '');
    else if (citesAllStrong(e, a)) L.push('', 'It cites every guideline, meta-analysis and randomized trial shown above.', '');
    L.push(...a.left_out.map(line), '');
  }
  L.push('Levels come from PubMed publication types; the newest articles may not be typed yet. This is what exists, not what it shows: read the papers.', '');
  return L.join('\n');
}

// The sentence gate, shared by the CLI `ask` loop and the check page: one verdict per sentence of an answer.
// Split into sentences without breaking inside a quotation or after "et al.".
export function sentences(text) {
  const out = [];
  let cur = '', inQuote = false;
  const s = String(text ?? '').replace(/\r/g, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    cur += ch;
    if (ch === '"') inQuote = !inQuote;
    else if (ch === '“') inQuote = true;
    else if (ch === '”') inQuote = false;
    const next = s[i + 1];
    const end = ch === '\n' || (!inQuote && /[.!?]/.test(ch) && (next === undefined || /\s/.test(next)) && !/\bet al\.$|\bvs\.$|\be\.g\.$|\bi\.e\.$/i.test(cur.trim()));
    if (end) { if (cur.trim()) out.push(cur.trim()); cur = ''; if (ch === '\n') inQuote = false; }
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter((x) => /[a-z]/i.test(x));
}

const ABSTAIN = /not enough information/i;

// One verdict per sentence. KEPT needs: every cited record in the evidence, and at least one quote
// found word for word in a cited paper's abstract. A sentence that only quotes titles is LISTED: it
// names papers and makes no claim the gate can check. Anything else is struck or set aside.
export function gateSentences(reply, check) {
  return sentences(linkRefs(reply).body).map((text) => {
    if (ABSTAIN.test(text)) return { text, verdict: 'ABSTAINED', reason: 'says the records do not answer it, which is a correct answer' };
    const ids = extractIds(text);
    const cites = check.cited.filter((c) => (c.record && (ids.pmids.includes(c.record.pmid) || (c.record.doi && ids.dois.includes(c.record.doi.toLowerCase()))))
      || ids.pmids.includes(c.cited.replace(/^PMID /, '')) || ids.dois.includes(c.cited));
    const quotes = check.quotes.filter((q) => text.includes(q.quote));
    if (!cites.length && !quotes.length) return { text, verdict: 'UNCITED', reason: 'no citation: not shown as supported' };
    const bad = cites.find((c) => c.verdict !== 'IN_EVIDENCE' && c.verdict !== 'REAL');
    if (bad) return { text, verdict: 'STRUCK', reason: { REAL_OUTSIDE_SEARCH: 'cites a paper outside the retrieved records', WRONG_TITLE: 'names one paper and gives the number of another', NOT_IN_PUBMED: 'cites something not in PubMed', RETRACTED: 'cites a retracted paper' }[bad.verdict] ?? bad.verdict };
    const misquote = quotes.find((q) => q.verdict === 'QUOTE_NOT_IN_ABSTRACT' || q.verdict === 'QUOTE_NO_SOURCE');
    if (misquote) return { text, verdict: 'STRUCK', reason: misquote.verdict === 'QUOTE_NO_SOURCE' ? 'quote with no citation in the sentence' : 'quoted words are not in the cited abstract' };
    const good = quotes.filter((q) => q.verdict === 'QUOTE_IN_SOURCE');
    if (!good.length && quotes.length && quotes.every((q) => q.verdict === 'QUOTE_IS_TITLE')) return { text, verdict: 'LISTED', reason: 'quotes only a paper title: it names the paper and supports no claim' };
    if (!good.length) return { text, verdict: 'STRUCK', reason: quotes.some((q) => q.verdict === 'QUOTE_NO_ABSTRACT') ? 'the cited paper has no abstract to check the quote against' : 'cites a real record but quotes nothing from it' };
    return { text, verdict: 'KEPT', reason: 'the quoted words are in the abstract of a real cited record', pmids: [...new Set(good.map((q) => q.record.pmid))] };
  });
}
