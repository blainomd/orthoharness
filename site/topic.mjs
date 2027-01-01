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
const WAIT_MS = 15000;
// The limit covers the whole exchange, body included.
function within(ms, signal, work) {
  return new Promise((resolve, reject) => {
    const ctl = new AbortController();
    const end = (f, v) => { clearTimeout(t); signal?.removeEventListener('abort', stop); f(v); };
    const stop = () => { ctl.abort(); end(reject, Object.assign(new Error('stopped'), { stopped: true })); };
    const t = setTimeout(() => { ctl.abort(); end(reject, Object.assign(new Error(`no answer in ${Math.round(ms / 1000)} seconds`), { slow: true })); }, ms);
    if (signal?.aborted) return stop();
    signal?.addEventListener('abort', stop);
    work(ctl.signal).then((r) => end(resolve, r), (e) => end(reject, e));
  });
}
function client({ fetch: fetchImpl = globalThis.fetch, gap = 400, timeout = WAIT_MS, signal } = {}) {
  return async (path, params) => {
    const u = `${EUTILS}/${path}?${new URLSearchParams({ db: 'pubmed', retmode: 'json', tool: 'orthoharness', ...params })}`;
    const xml = params.retmode === 'xml';
    let slow = 0;
    for (let attempt = 0; ; attempt++) {
      const wait = lastCall + gap - Date.now();
      if (wait > 0) await sleep(wait);
      lastCall = Date.now();
      let r, body;
      try {
        [r, body] = await within(timeout, signal, async (sig) => { const x = await fetchImpl(u, { signal: sig }); return [x, x.ok ? (xml ? await x.text() : await x.json()) : null]; });
      } catch (e) {
        if (e.stopped) throw e;
        if (e.slow && ++slow > 1) throw new Error(`PubMed did not answer (${e.message}, twice)`);
        if (attempt < 4) { await sleep(Math.max(gap, 500) * 2 ** attempt); continue; }
        throw new Error(`PubMed did not answer after ${attempt + 1} tries (${e.message})`);
      }
      // PubMed also reports its rate limit in the body, whatever the status.
      if ((r.status === 429 || /rate limit/i.test(body?.error ?? '')) && attempt < 4) { await sleep(Math.max(gap, 500) * 2 ** attempt); continue; }
      if (!r.ok) throw new Error(`PubMed answered ${r.status}`);
      // An error body is not an empty result: never read it as "nothing found".
      if (path.startsWith('esearch') && (body?.error || body?.esearchresult?.ERROR || body?.esearchresult?.count == null)) throw new Error('PubMed sent an error instead of a result');
      if (path.startsWith('esummary') && !body?.result?.uids && !/invalid uid/i.test(body?.error ?? '')) throw new Error('PubMed sent an error instead of a result');
      if (xml && !/<PubmedArticleSet/i.test(body)) throw new Error('PubMed sent an error instead of the abstracts');
      return body;
    }
  };
}

function record(s) {
  const ids = Object.fromEntries((s.articleids ?? []).map((a) => [a.idtype, a.value]));
  const year = Number(String(s.pubdate ?? s.sortpubdate ?? '').slice(0, 4)) || null;
  return {
    pmid: String(s.uid), title: String(s.title ?? '').replace(/<[^>]+>/g, ''), journal: s.source ?? '', year,
    design: designOf(s.pubtype), pubtypes: s.pubtype ?? [], doi: ids.doi ?? null,
    authors: (s.authors ?? []).map((a) => String(a.name ?? '').replace(/ [A-Z]{1,4}(?: (?:Jr|Sr|\d\w+))?$/, '')).filter(Boolean),
    // Some trials are listed under a group and few or no people, so a person's name can't be held against the record.
    group: (s.authors ?? []).some((a) => a.authtype === 'CollectiveName') && (s.authors ?? []).filter((a) => a.authtype !== 'CollectiveName').length < 3,
    pmc: /PMC\d+/.exec(ids.pmc ?? ids.pmcid ?? '')?.[0] ?? null, volume: String(s.volume ?? ''), page: String(s.pages ?? s.elocationid ?? '').split(/[-–]/)[0],
    retracted: (s.pubtype ?? []).includes('Retracted Publication'),
    url: `https://pubmed.ncbi.nlm.nih.gov/${s.uid}/`,
  };
}

// Each requested number ends as a record, as absent (PubMed says so), or as not checked (PubMed did not say).
async function summaries(get, ids) {
  const recs = [], unchecked = [];
  for (let i = 0; i < ids.length; i += 100) {
    const some = ids.slice(i, i + 100);
    const r = await get('esummary.fcgi', { id: some.join(',') });
    // One malformed number makes PubMed refuse the whole list: ask for each alone.
    if (r.error && some.length > 1) { for (const id of some) { const one = await summaries(get, [id]); recs.push(...one.recs); unchecked.push(...one.unchecked); } continue; }
    for (const id of some) {
      const x = r.result?.[id];
      if (x && !x.error) recs.push(record(x));
      else if (!x && !r.error) unchecked.push(id);
    }
  }
  return { recs, unchecked };
}

// The evidence map: how much exists at each level, the strongest records, and where it runs out.
export async function checkTopic(topic, opts = {}) {
  const { scope = 'jbjs', since, until, per = 5 } = opts;
  const get = client(opts);
  opts.onStep?.('Searching the topic');
  const term = buildQuery(topic, { scope, since, until });
  const total = Number((await get('esearch.fcgi', { term, retmax: 0 })).esearchresult?.count ?? 0);
  const levels = [];
  for (const d of DESIGNS.filter((x) => ['guideline', 'meta', 'rct', 'trial'].includes(x.id))) {
    const r = await get('esearch.fcgi', { term: `${term} AND ${designFilter(d)}${d.id === 'trial' ? ` NOT ${designFilter(DESIGNS.find((x) => x.id === 'rct'))}` : ''}`, retmax: per, sort: 'pub_date' });
    levels.push({ id: d.id, label: d.label, count: Number(r.esearchresult?.count ?? 0), ids: r.esearchresult?.idlist ?? [] });
  }
  const rel = await get('esearch.fcgi', { term, retmax: per * 2, sort: 'relevance' });
  const ids = [...new Set([...levels.flatMap((l) => l.ids), ...(rel.esearchresult?.idlist ?? [])])];
  const { recs } = await summaries(get, ids);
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
// A DOI may hold balanced brackets, 10.1016/S2468-1253(25)00133-5; the first unmatched closing one ends it. AI answers
// wrap numbers in markdown, so the marks around them are dropped.
function cleanDoi(raw) {
  const s = raw.replace(/%28/gi, '(').replace(/%29/gi, ')').replace(/%2F/gi, '/');
  const open = []; let end = s.length;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(' || s[i] === '[') open.push(s[i]);
    else if (s[i] === ')' || s[i] === ']') { if (open.pop() !== (s[i] === ')' ? '(' : '[')) { end = i; break; } }
  }
  return s.slice(0, end).replace(/[?#].*$/, '').replace(/[.,;:*_`'’]+$/, '').replace(/\/(?:full|abstract|e?pdf|fulltext)$/i, '').toLowerCase();
}
// "Smith et al. (2019)", "(Smith & Jones, 2018; Lee 2021)": a source named by author and year.
const NAME = String.raw`\p{Lu}[\p{L}'’\-]+(?: \p{Lu}[\p{L}'’\-]+)?`;
const NOT_NAMES = /^(?:january|february|march|april|may|june|july|august|september|october|november|december|spring|summer|fall|autumn|winter|in|the|this|that|these|a|an|study|studies|trial|trials|review|guideline|guidelines|cohort|since|until|from|early|late|updated?|table|figure|phase|level|version|published|accessed|aaos|and|or)\b/i;
// "Smith et al.", "Smith and colleagues", "Smith & coworkers"; and "Smith's group", where the word before may be a place.
const AND_CO = String.raw`(?:et al\.?|(?:and|&) (?:his |her |their )?(?:colleagues|co-?workers|associates|co-?authors|co-?investigators|collaborators|others))`;
// No lookbehind anywhere in this file: Safari before 16.4 cannot read a script that holds one, so nothing here would run.
const NAMES_OWN = String.raw`\p{Lu}(?:[\p{L}'’\-]+ \p{Lu})?[\p{L}'’\-]*['’]s`, OWNED = '(?:group|team|trial|study)';
const noOthers = (t) => t.replace(new RegExp(String.raw`(['’]s )${OWNED}|${AND_CO}`, 'g'), (_, own) => `${own ?? ''} `);
const WITH_CO = new RegExp(AND_CO, 'i');
export function authorYears(text) {
  const s = String(text ?? ''), out = [];
  const add = (t, index, name, year) => {
    // "In Katz et al. (2013)": the opening word is not part of the name.
    const lead = /^\p{Lu}[\p{L}'’-]+ /u.exec(name)?.[0];
    if (lead && NOT_NAMES.test(lead) && (/&| and |['’]s /.test(t) || WITH_CO.test(t))) { t = t.slice(lead.length); index += lead.length; name = name.slice(lead.length); }
    if (!NOT_NAMES.test(name) && !out.some((o) => index < o.end && index + t.length > o.index)) out.push({ text: t, index, end: index + t.length, name: name.split(/[ ,]/)[0], year });
  };
  for (const m of s.matchAll(new RegExp(String.raw`(?:(${NAMES_OWN}) ${OWNED},?|(${NAME})(?:,? ${AND_CO},?|(?:, ${NAME})*,? (?:and|&) ${NAME})?),? ?\(((?:19|20)\d{2})[a-z]?\)`, 'gu'))) add(m[0], m.index, m[1] ?? m[2], m[3]);
  for (const m of s.matchAll(/\(([^()]{5,300})\)/g)) {
    let at = m.index + 1;
    for (const part of m[1].split(';')) {
      const x = new RegExp(String.raw`^\s*(?:(?:see|e\.g\.|cf\.),? )?((?:(${NAMES_OWN}) ${OWNED}|(${NAME})(?:,? ${AND_CO}|(?:, ${NAME})*,? (?:and|&) ${NAME})?),? ((?:19|20)\d{2})[a-z]?)\s*(?:[,:]?\s*(?:PMID|doi|https?:|10\.\d|\[).*)?$`, 'u').exec(part);
      if (x) add(x[1], at + part.indexOf(x[1]), x[2] ?? x[3], x[4]);
      at += part.length + 1;
    }
  }
  for (const m of s.matchAll(new RegExp(String.raw`(?:(${NAMES_OWN}) ${OWNED}|(${NAME}) ${AND_CO}),? ((?:19|20)\d{2})\b`, 'gu'))) add(m[0], m.index, m[1] ?? m[2], m[3]);
  return out.sort((a, b) => a.index - b.index);
}
// Some journal links hold the DOI in another form. Only links whose DOI is certain are read this way.
const linkDois = (s) => [
  ...[...s.matchAll(/\bbmj\.com\/content\/\d+\/(bmj[.-][a-z0-9.-]*\d)/gi)].map((m) => `10.1136/${m[1].toLowerCase()}`),
  ...[...s.matchAll(/\bnature\.com\/articles\/(s\d{5}-\d{3}-\d{4,6}-[a-z0-9])\b/gi)].map((m) => `10.1038/${m[1].toLowerCase()}`),
  ...[...s.matchAll(/\bthelancet\.com\/\S*?\/PII(S\d{4}-\d{3}[\dX]\(\d\d\)\d{5}-[\dX])/gi)].map((m) => `10.1016/${m[1].toLowerCase()}`),
];
export function extractIds(text) {
  const s = String(text ?? '');
  const dois = [...new Set([...linkDois(s), ...[...s.matchAll(/\b10\.\d{4,9}\/[^\s"'<>“”]+/gi)].map((m) => cleanDoi(m[0])).filter((d) => /\/./.test(d))])];
  const pmids = [];
  // PMID 1, **PMID:** 1, PMIDs: 1, 2 and 3. After the first, only a number of six digits or more is one, so a year is not.
  for (const m of s.matchAll(/\bPMIDs?\b[\s:#*_`[(=]*(\d{1,9})\b((?:\]?(?:\([^)\s]*\))?\s*(?:,\s*and\b|,|;|&|\band\b)\s*(?:PMID[\s:]*)?\[?\d{6,9}\b)*)|(?:pubmed\.ncbi\.nlm\.nih\.gov|ncbi\.nlm\.nih\.gov\/pubmed)\/(\d{1,9})/gi))
    pmids.push(m[1] ?? m[3], ...(m[2]?.match(/\d{6,9}/g) ?? []));
  // Author-year mentions with no identifier cannot be checked; they are counted, never passed.
  return { dois, pmids: [...new Set(pmids)], bare: authorYears(s).map((x) => x.text) };
}

// Most AI answers cite by number, [1], with the papers in a list under "References". Follow the number to its
// paper: each marker in the text gains the identifiers of the entry it points to, and the list is set apart.
// Only lines under such a heading count as the list, so a numbered list of claims is never mistaken for one.
const REF_HEAD = /^[#*_\s]*(?:\d{1,2}[.)]\s*)?(?:(?:key|selected|main|cited|primary|supporting|additional|further|full) )?(?:references?(?: list)?|sources?|citations?|bibliography|works cited|literature(?: cited)?|further reading|referencias(?: bibliogr[aá]ficas)?|fuentes|bibliograf[ií]a)(?: cited)?(?: (?:and|&) (?:further reading|references|sources|citations|links|notes))?[*_\s]*:?[*_\s]*$/i;
const REF_LINE = /^\s*(?:[-*•]\s*)?(?:\[\^?(\d{1,3})\]:?|(\d{1,3})[.)])\s+/;
const REF_ENTRY = /^\s*(?:\[\d{1,3}\]|\d{1,3}[.)])\s+[A-Z][\w'’-]+(?: [A-Z][\w'’-]+)? [A-Z]{1,3}(?:,|\.|;| et al).*(?:PMID:?\s*\d{4,9}|10\.\d{4,9}\/\S+|\b(?:19|20)\d{2}(?: [A-Z][a-z]{2}(?: \d{1,2})?)?;\s?\d[^ ]*)\s*\.?\s*$/;
// Two or more numbered lines in a row that open with authors and hold a year and a title are a list as well, whatever
// comes last in them. "1. Katz JN et al. found in 2013 that ..." is a claim, so a verb after the authors rules it out.
const REF_OPEN = /^\s*(?:\[\d{1,3}\]|\d{1,3}[.)])\s+\p{Lu}[\p{L}'’-]+(?: \p{Lu}[\p{L}'’-]+)?(?: \p{Lu}{1,3}(?:,|\.|;| et al)|, (?:\p{Lu}\.[ -]?){1,3}| et al\.?,? (?:\(|["“\p{Lu}]))/u;
const CLAIMS = /(?:et al\.?|\(\d{4}\)|\b\p{Lu}{1,3}),? (?:\(\d{4}\),? )?(?:have |has |also |later )?(?:found|find|showed|shows?|reported|reports?|concluded|compared|randomi[sz]ed|demonstrated|observed|noted|suggest\w*|followed|studied|described|argued?)\b/u;
const isEntry = (l) => REF_ENTRY.test(l) || (REF_OPEN.test(l) && /\b(?:19|20)\d{2}\b/.test(l) && !CLAIMS.test(l) && refTitle(l.replace(REF_LINE, '')) !== null);
// "It heals. (PMID 1)" and "It heals. ([journal.org](https://...))" cite for the sentence before the bracket.
const pullIn = (t) => t.replace(/([.!?])(["”]?)[ \t]+(\((?:(?:\[[^\]\n]*\]\(https?:(?:[^()\s]|\([^()\s]*\))+\)[,;]?[ \t]*)+|(?:PMIDs?\b|doi\b|https?:)[^()\n]*)\))\.?(?=\s|$)/gi, '$2 $3$1');
// found: entry text -> PMID, for entries with no number that were matched by title.
export function linkRefs(text, found = null) {
  const lines = String(text ?? '').replace(/\r/g, '').split('\n');
  let at = lines.findIndex((l) => REF_HEAD.test(l) && l.trim());
  // A pasted reference often has no "References" heading. A numbered line that opens with an author ("Smith J,") and
  // ends in its own PMID or DOI is one reference, so its title is held against the record. A numbered claim is not.
  if (at < 0) {
    at = lines.findIndex(isEntry);
    const list = at < 0 ? [] : lines.slice(at).filter((l) => l.trim());
    if (!list.length || !list.every(isEntry) || (list.length < 2 && !REF_ENTRY.test(list[0]))) return { body: pullIn(lines.join('\n')), refs: [] };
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
  if (found) for (const r of refs) if (found.has(r.text)) r.text += ` PMID ${found.get(r.text)}`;
  const names = (n) => { const r = refs.find((x) => x.n === n); if (!r) return []; const ids = extractIds(r.text); return ids.pmids.length ? ids.pmids.map((p) => `PMID ${p}`) : ids.dois; };
  const mark = (inside) => {
    const ns = inside.replace(/\^/g, '').split(/\s*,\s*/).flatMap((x) => { const [a, b] = x.split(/\s*[-–]\s*/).map(Number); return b && b >= a && b - a < 50 ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : [a]; });
    const ids = [...new Set(ns.flatMap(names))];
    return ids.length ? `[${inside}: ${ids.join(' ; ')} ]` : `[${inside}]`;
  };
  const M = String.raw`\[(\^?\d{1,3}(?:\s*[,–-]\s*\^?\d{1,3})*)\]`;
  const body = pullIn([...lines.slice(0, at), ...lines.slice(end)].join('\n'))
    .replace(new RegExp(String.raw`\]\[(?=\^?\d)`, 'g'), '] [')
    // "claim.[1]" and "claim. [1]" both mean the sentence before the marker.
    .replace(new RegExp(String.raw`([.!?])(["”]?)[ \t]?((?:${M}[ \t]?)+)(?=\s|$)`, 'g'), (_, stop, q, marks) => `${q} ${marks.trim()}${stop}${/[ \t]$/.test(marks) ? ' ' : ''}`)
    .replace(new RegExp(M, 'g'), (_, inside) => mark(inside));
  return { body: nameRefs(body, refs), refs };
}
const plain = (t) => String(t).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const refFor = (m, refs) => refs.filter((r) => plain(r.text).replace(/^[^a-z]+/, '').startsWith(plain(m.name)) && r.text.includes(m.year));
// "(Smith et al., 2019)" is followed to its entry the same way, when exactly one entry fits.
function nameRefs(body, refs) {
  let out = body;
  for (const m of authorYears(body).reverse()) {
    const hit = refFor(m, refs); if (hit.length !== 1) continue;
    const i = extractIds(hit[0].text); const ids = i.pmids.length ? i.pmids.map((p) => `PMID ${p}`) : i.dois;
    if (ids.length) out = `${out.slice(0, m.end)} [${ids.join(' ; ')} ]${out.slice(m.end)}`;
  }
  return out;
}
// Directly beside a PMID or DOI, a link or a journal citation is that paper's own; elsewhere in the sentence it is another source.
const gapOnly = (t) => t != null && !/\p{L}/u.test(t.replace(/\b(?:available|at|from|link|full|text|url|doi|pmid)\b/gi, ''));
const besideNumber = (line, at, len) => gapOnly(/(?:PMID:?\s*\d+|\b10\.\d{4,9}\/\S+)((?:(?!PMID|\b10\.\d{4,9}\/)[\s\S])*)$/i.exec(line.slice(0, at))?.[1])
  || gapOnly(/^([\s\S]*?)(?:PMID:?\s*\d|\b10\.\d{4,9}\/)/i.exec(line.slice(at + len))?.[1]);
const PMC = /\bPMC\d{4,9}\b/;
const WEB = /(?:https?:\/\/|\bwww\.)(?:[^\s<>"'“”[\]()]|\([^\s()]*\))+/gi; // a link may hold (17)
const webLink = (t) => t.replace(/[.,;:!?*_`]+$/, '');
// Every source the answer names without a number we can look up, so none is skipped in silence.
function unnumbered(linked) {
  const has = (t) => { const i = extractIds(t); return i.pmids.length + i.dois.length; };
  // A link is never cut short, or it would open the wrong page.
  const short = (t) => { const url = t.match(WEB)?.[0]; return url && t.length > 120 ? `${clip(t.replace(url, '').trim(), 100)} ${webLink(url)}` : clip(t, 120); };
  const out = linked.refs.filter((r) => !has(r.text)).map((r) => short(r.text));
  for (const line of sentences(linked.body)) {
    const n = has(line);
    const named = authorYears(line).filter((m) => !refFor(m, linked.refs).length);
    if (named.length > n) out.push(...named.map((m) => m.text));
    for (const m of line.matchAll(WEB)) {
      const url = webLink(m[0]); const own = extractIds(url);
      if (own.pmids.length + own.dois.length || PMC.test(url)) continue;
      if (!besideNumber(line, m.index, m[0].length) && !out.some((x) => x.includes(url))) out.push(url);
    }
  }
  return [...new Set(out)];
}

// Existence is not identity: a real PMID or DOI can be pasted under another paper's title. Where the answer
// states a title (a reference entry, a link, a quoted title), three quarters of the words of the paper's real
// title, or its whole main part, must be there. An entry that gives only authors or a journal states no title and is not judged.
const SMALL = new Set('the and for with from into that this are was were has not after before versus among between'.split(' '));
const wordy = (t) => titleWords(t).filter((w) => /[a-z]{2}/.test(w)).length;
const titleWords = (t) => [...new Set(squash(t).split(' ').filter((w) => w.length >= 3 && !SMALL.has(w)))];
const noIds = (t) => t.replace(/https?:\/\/\S+/gi, ' ').replace(/\b10\.\d{4,9}\/\S+/gi, ' ').replace(/\b(?:PMIDs?|PMCID|doi)\b[:\s#*_]*(?:PMC)?\d*(?:\s*[,;]\s*\d{6,9})*/gi, ' ').replace(/[*_]/g, '');
const TITLE_CUE = /\b(?:titled|entitled|title:)\s*,?\s*$/i;
const TITLE_SHAPE = /:\s*(?:an? |the )?[^:]*\b(?:trial|review|study|analysis|meta-analysis|cohort)\.?$/i;
// A full reference outside a list: on a line of its own, after a bullet, or in brackets inside a sentence. It opens with
// its authors, holds a title and a year, and ends at its own PMID or DOI. Anything less certain states no title here, and
// the page says that the title was not compared.
const SURNAME = String.raw`(?:(?:van|von|de|der|den|del|della|da|di|du|la|le|el|al|bin|ten|ter) ){0,2}\p{Lu}[\p{L}'’-]+(?: \p{Lu}[\p{L}'’-]+)?`;
const OPENS = new RegExp(String.raw`(?:^\s*|[.!?:;]\s+|[(\[]\s*|\n\s*)(?=${SURNAME}(?: \p{Lu}{1,3}(?: (?:Jr|Sr|2nd|3rd|II|III))?(?:[,.;:]| et al| and | & | \()|, (?:\p{Lu}\.[ -]?){1,3}|,? et al\.?,?\s+(?:\(?(?:19|20)\d{2}[a-z]?\)?[.,:]?\s+)?["“\p{Lu}]))`, 'gu');
const ONE_ID = /\bPMIDs?\b[\s:#(=]*\d{1,9}\b|(?:https?:\/\/)?(?:www\.)?(?:pubmed\.ncbi\.nlm\.nih\.gov|ncbi\.nlm\.nih\.gov\/pubmed)\/\d{1,9}\/?|(?:https?:\/\/\S*?|\bdoi:?\s*)?\b10\.\d{4,9}\/[^\s"'<>“”]+/gi;
const SAYS = /\b(?:was|were|had|did|found|showed)\b/i;
// "Hepatitis C, ...", "Factor V, ...", "Recommendation A. ..." open like an author and are not one.
const NO_AUTHOR = /^(?:vitamin|hepatitis|factor|type|grade|group|class|phase|stage|level|recommendation|option|arm|cohort|protein|table|figure|appendix|section|part|step|question|point|item|influenza|interleukin|collagen|zone|plan|protocol|category|schedule|botulinum toxin|toxin|score|scale|unit|box|chapter|volume|case|patient|site|team|ward) [A-Z]{1,3}\b/i;
// A journal and its year after the title, "(2019). Title", or a title in quotation marks and a year.
const REF_SHAPE = /[.?!]["”]?\s+(?:\p{Lu}[\p{L}&]*\.?\s*|(?:of|the|and|in|for)\s+|\([^()]{2,30}\)\.?\s*){1,9}[,.;]?\s*\(?(?:19|20)\d{2}\b|\((?:19|20)\d{2}[a-z]?\)[.,:]?\s+\p{Lu}[^.?!]{10,}[.?!]\s+\p{Lu}|["“][^"“”]{15,}["”][\s\S]*\b(?:19|20)\d{2}\b/u;
function inlineRefs(body) {
  const out = [];
  for (const block of body.replace(/[*_]/g, '').split(/\n\s*\n|\n(?=\s*(?:[-•]|\d{1,3}[.)]|\[\d{1,3}\]|\|)\s*)/)) {
    const text = block.replace(/^\s*(?:[-•]\s+|(?:\d{1,3}[.)]|\[\d{1,3}\])\s+)/, '');
    let from = 0, last = null;
    for (const m of text.matchAll(ONE_ID)) {
      const gap = text.slice(from, m.index); from = m.index + m[0].length;
      // "doi: 10.1/x. Epub 2013 Mar 18. PMID: 1" is one reference with two numbers.
      if (last && gap.length < 90 && !/\p{L}/u.test(gap.replace(/\b(?:epub|ahead|of|print|pmid|pmcid|pmc\d*|doi|pubmed|available|at|from|link|accessed|free|article|jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)\b/gi, ''))) { last.text += ` ${m[0]}`; continue; }
      last = null;
      for (const o of gap.matchAll(OPENS)) {
        const ref = gap.slice(o.index + o[0].length).replace(/\s+/g, ' '), t = noIds(ref), claim = CLAIMS.test(ref) ? null : refTitle(ref);
        if (!claim || !REF_SHAPE.test(t) || SAYS.test(claim) || NO_AUTHOR.test(ref) || (/^\S+(?: \S+)?,? et al/i.test(t) && !/\d;\s?\d|\d\(\d/.test(t) && /\b(?:is|are|can|may|should|must|gave|gives|helps?|needs?|remains?)\b/i.test(claim)) || !isAuthors(t.split(/[.:?!(]\s|["“”]/)[0]) && !/^[^.]{0,200}, (?:\p{Lu}\.)/u.test(t)) continue;
        out.push(last = { n: null, text: `${ref}${m[0]}` }); break;
      }
    }
  }
  return out;
}
export function statedTitles(answer) {
  const { body, refs: listed } = linkRefs(answer);
  const out = [], refs = [...listed, ...inlineRefs(body)];
  for (const r of refs) {
    const ids = extractIds(r.text);
    if (ids.pmids.length + ids.dois.length === 0) continue;
    const t = noIds(r.text);
    const named = fullRef(t) && refTitle(r.text) !== null;
    if (named) out.push({ ids, title: t, claim: refTitle(r.text) });
  }
  for (const m of String(answer ?? '').matchAll(/\[([^\]\n]{15,400})\]\((https?:\/\/(?:[^()\s]|\([^()\s]*\))+)\)( \[PMID \d+\])?/g)) {
    const ids = extractIds(m[3] ?? m[2]);
    if (ids.pmids.length + ids.dois.length === 1 && wordy(m[1]) >= 4 && /\s/.test(m[1].trim())) out.push({ ids, title: m[1] });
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
// A title is judged only in a full reference: authors first, a title in quotation marks, or a journal and a year after it.
// "PMID 23506518: randomized trial of 351 adults" is a note about the paper, and a note is not a wrong title.
const fullRef = (t) => isAuthors(t.replace(/^\W+/, '').split(/[.:?!(]\s|["“”]/)[0]) || /["“][^"“”]{15,}["”]/.test(t)
  || /[.?!]\s+(?:\p{Lu}[\p{L}&]*\.?\s*|(?:of|the|and|in|for)\s+){1,9}[,.]?\s*\(?(?:19|20)\d{2}\b/u.test(t) || /\((?:19|20)\d{2}[a-z]?\)\.\s+\p{Lu}/u.test(t);
// An entry that describes the paper in other words. Its real title is shown, and the reader is asked to look.
export function statedNotes(answer) {
  return linkRefs(answer).refs.map((r) => ({ ids: extractIds(r.text), title: noIds(r.text) }))
    .filter((x) => x.ids.pmids.length + x.ids.dois.length > 0 && !fullRef(x.title) && wordy(x.title) >= 4);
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

// ---- a reference with no number is looked up by its title. Only the title is sent, never the sentence that cites it.
const PUBMED_SKIPS = new Set('about again all almost also although always among another any because been being between both but can could did does done due during each either enough especially etc found from further had has have having here how however its itself just made mainly make may might most mostly must nearly neither nor obtained often our overall perhaps quite rather really regarding seem seen several should show showed shown shows significantly since some such than that the their theirs them then there therefore these they this those through thus upon use used using various very was were what when which while with within without would'.split(' '));
const isAuthors = (x) => /\bet al\b/i.test(x) || /(?:^|[\s&,])[\p{Lu}][\p{L}'’-]+,? (?:\p{Lu}\.?[ -]?){1,3}(?:,|;|&|$)/u.test(x);
export function refTitle(text) {
  const t = noIds(String(text)).replace(/\bvs\./gi, 'vs').replace(/\s+/g, ' ');
  const quoted = /["“]([^"“”]{12,400})["”]/.exec(t)?.[1];
  const parts = quoted ? [quoted] : t.replace(/(\((?:19|20)\d{2}[a-z]?\))[.,:]?\s+/g, '$1\n').split(/[.?!]\s+|\n/).map((x) => x.trim());
// The title is the first part that is not an author, a year or the group that wrote it. If that is only a word or two,
  // it cannot be looked up safely, and the journal's name after it must not be taken for it.
  const org = (x, k) => /\b(?:academy|association|society|group|committee|organi[sz]ation|collaborat\w+|investigators|institute|college|cent(?:er|re)s?)\b/i.test(x) && titleWords(x).length <= 8 && titleWords(parts[k + 1] ?? '').length >= 3;
  const first = parts.find((x, k) => titleWords(x).some((w) => /[a-z]{3}/.test(w)) && !isAuthors(x) && !/^\W*(?:19|20)\d{2}\b/.test(x) && !org(x, k));
  // What stands right before "2013;368:1675", or ends in ", 2013", is the journal: this reference gives no title.
  const k = parts.indexOf(first), last = !quoted && first && (/^\W*(?:19|20)\d{2}[^;:]{0,12}[;:]\s*\d/.test(parts[k + 1] ?? '') || /^(?:[\p{L}&().-]+ ?){1,8},? \(?(?:19|20)\d{2}\)?(?:\s*[;:,(]\s*\d.*)?\W*$/u.test(first));
  if (last) return null;
  return first && titleWords(first).filter((w) => /[a-z]/.test(w)).length >= 3 && !/^\W*(?:the )?(?:[a-z]+ ){0,3}(?:journal|j)\b/i.test(first) ? first.replace(/^[\s,;:&]+|[\s.,;]+$/g, '') : null;
}
// SAME: the title, and an author or the year with it. OTHER: the title is real, but the authors or the year are not its.
function sameWork(rec, title, entry) {
  if (/^\s*\[/.test(rec.title) || !titleFits(rec.title, title)) return null;
  const real = new Set(titleWords(rec.title)), w = titleWords(title);
  if (w.filter((x) => real.has(x)).length / w.length < 0.8) return null;
  const { author, year } = whoAndWhen(rec, title, entry);
  return author && year ? 'SAME' : { author, year };
}
function whoAndWhen(rec, title, entry) {
  const rest = plain(entry).replace(plain(title), ' ');
  const author = !rec.authors.length || rec.group || rec.authors.flatMap((a) => [a, ...a.split(/[ -]/).filter((x) => x.length > 3)]).some((a) => plain(a).length > 1 && new RegExp(`(?:^|[^a-z])${plain(a).replace(/[^a-z' -]/g, '.')}(?:$|[^a-z])`).test(rest));
  const years = (rest.match(/\b(?:19|20)\d{2}\b/g) ?? []).map(Number);
  const year = !years.length || rec.year == null || years.some((y) => Math.abs(y - rec.year) <= 1);
  return { author, year };
}
// ---- a real number beside another paper's author or year. All authors count, and a year may be one off.
const letters = (t) => plain(String(t).replace(/[øØ]/g, 'o').replace(/[łŁ]/g, 'l').replace(/[æÆ]/g, 'ae').replace(/ß/g, 'ss').replace(/['’]s\b/g, '')).replace(/[^a-z\s-]/g, '').replace(/([aou])e/g, '$1');
const nameParts = (t) => letters(t).split(/[\s-]+/).filter((x) => x.length > 1);
const PAIR_BREAKS = /\b(?:but|whereas|while|however|although|unlike|contrast|later|another|second|confirmed|challenged|contradict\w*|questioned|disputed|criticized)\b/i;
function statedAuthors(line) {
  const out = authorYears(line);
  // "Smith 2013 found ..."
  for (const m of line.matchAll(new RegExp(String.raw`(${NAME}) ((?:19|20)\d{2})[a-z]?(?=[\s,])`, 'gu'))) if (REPORTS.test(line.slice(m.index + m[0].length)) && !NOT_NAMES.test(m[1]) && !out.some((o) => m.index < o.end && m.index + m[0].length > o.index)) out.push({ text: m[0], index: m.index, end: m.index + m[0].length, year: m[2] });
  for (const m of line.matchAll(new RegExp(String.raw`(?:${NAMES_OWN} ${OWNED}|${NAME} ${AND_CO})(?![\p{L}-])`, 'gu'))) if (!out.some((o) => m.index < o.end && m.index + m[0].length > o.index)) out.push({ text: m[0], index: m.index, end: m.index + m[0].length, year: null });
  return out.sort((a, b) => a.index - b.index);
}
const NOT_PEOPLE = /\b(?:surgeons?|patients?|researchers?|authors?|investigators?|doctors?|clinicians?|experts?|reviewers?|cochrane|nice|who|network|group|collaboration|association|academy|society|registry|med|surg|surgery|journal)\b/i;
// "(Finland, 2013)", "(Lancet 2018)", "(METEOR 2013)" name a place, a journal or a trial. Those are never judged as people.
const PLACES = new Set('scandinavia scandinavian europe european asia asian africa african america american britain british england english scotland wales nordic boston chicago toronto london oslo helsinki california texas florida ontario medicare medicaid medline embase pubmed'.split(' '));
try { const d = new Intl.DisplayNames(['en'], { type: 'region' }); for (let a = 65; a < 91; a++) for (let b = 65; b < 91; b++) { const c = String.fromCharCode(a, b), n = d.of(c); if (n && n !== c) for (const w of plain(n).split(/[^a-z]+/)) if (w.length > 3) PLACES.add(w); } } catch { /* the short list above still holds */ }
const JOURNAL_WORDS = new Set([...Object.values(SCOPES).flatMap((x) => x.journals).flatMap((x) => plain(x).split(/[^a-z]+/)).filter((w) => w.length > 3), 'lancet', 'nature', 'science', 'cureus', 'injury', 'medicine', 'cochrane', 'orthopedics', 'orthopaedics']);
const EPONYM = /^(?:bankart|colles|smith|hill|sachs|achilles|baker|jones|lisfranc|perthes|dupuytren|osgood|schlatter|charcot|ilizarov|latarjet|weber|garden|salter|harris)$/i;
const notPerson = (text, rec) => NOT_PEOPLE.test(text) || (text.match(/\p{Lu}[\p{L}'’-]+/gu) ?? []).map((w) => w.replace(/['’]s$/, '')).some((w) => {
  const x = plain(w);
  return !/\p{Ll}/u.test(w) || /\p{Ll}\p{Lu}/u.test(w.replace(/^(?:Mac|Mc|De|Di|Du|La|Le|Van)(?=\p{Lu})/u, '')) || PLACES.has(x) || JOURNAL_WORDS.has(x) || (FIELD.test(w) && !EPONYM.test(w)) || titleWords(rec.title).includes(x);
});
const REPORTS = /^[\s,]*(?:also |later |then |have |has |had )?(?:found|saw|show(?:s|ed|n)?|report(?:s|ed)?|conclud(?:es|ed)|compar(?:es|ed)|randomi[sz]ed|demonstrat(?:es|ed)|observed|noted|suggest(?:s|ed)|followed|studied|described|argued?|wrote|said|states?|stated|recommend(?:s|ed)?|et al)\b/i;
// null when the name and year fit the record, or cannot be judged. soft: it may not be a person, so the page asks and does not accuse.
function misnamed(m, rec) {
  const real = new Set(rec.authors.flatMap(nameParts));
  const author = !real.size || rec.group || nameParts(noOthers(m.text).replace(/\band\b/g, ' ')).some((x) => real.has(x));
  const year = m.year == null || rec.year == null || Math.abs(Number(m.year) - rec.year) <= 1;
  if (author) return year ? null : { said: m.text };
  const etal = WITH_CO.test(m.text), name = noOthers(m.text);
  if (etal ? NOT_PEOPLE.test(name) && year : notPerson(name, rec)) return null;
  const who = m.text.replace(/[\s,(]*(?:19|20)\d{2}[a-z]?\)?$/, '').replace(/,$/, '').trim();
  const sure = etal || !year || /&| and /.test(m.text) || !m.text.endsWith(')') || /['’]s /.test(m.text) || REPORTS.test(m.after ?? '') || /\b(?:by|per|see)\s+$/i.test(m.lead ?? '');
  return { said: m.text, ...(year ? { who } : {}), ...(sure ? {} : { soft: true }) };
}
const fits = (m, rec) => !misnamed(m, rec);
// PMID -> what the answer says about it that the record does not. recOf: PMID or DOI -> record.
function otherWork(answer, linked, recOf) {
  const refs = [...linked.refs, ...inlineRefs(linked.body)];
  const out = new Map(); out.fit = new Map();
  const key = (i) => [...i.pmids, ...i.dois];
  const set = (rec, why) => { if (!out.has(rec.pmid) || (out.get(rec.pmid).soft && !why.soft)) out.set(rec.pmid, why); };
  for (const line of sentences(linked.body)) {
    const said = statedAuthors(line).map((m, k, all) => ({ ...m, lead: line.slice(0, m.index), after: line.slice(m.end, all[k + 1]?.index), before: k ? '' : line.slice(0, m.index) }));
    for (const m of said) {
      m.ids = key(extractIds(m.after));
      if (m.ids.length && PAIR_BREAKS.test(m.after.split(/PMID|10\.\d{4}/)[0])) m.ids = [];
      // "PMID 1 (Katz et al., 2013)"
      if (!m.ids.length) { const b = /(?:PMID:?\s*\d+|10\.\d{4,9}\/[^\s)\]]+)\s*[([]\s*$/i.exec(m.before)?.[0]; if (b) m.ids = key(extractIds(b)); }
    }
    for (const m of said) {
      const recs = [...new Set(m.ids.map(recOf))];
      if (recs.length === 1 && recs[0] && !misnamed(m, recs[0]) && nameParts(noOthers(m.text)).some((x) => recs[0].authors.flatMap(nameParts).includes(x))) out.fit.set(recs[0].pmid, m.year ? 'The author and year fit' : 'The author fits');
      if (recs.length !== 1 || !recs[0] || fits(m, recs[0])) continue;
      if (said.some((x) => x !== m && !x.ids.length && fits(x, recs[0]))) continue;
      set(recs[0], misnamed(m, recs[0]));
    }
  }
  for (const r of refs) {
    const recs = [...new Set(key(extractIds(r.text)).map(recOf).filter(Boolean))];
    const t = noIds(r.text); if (recs.length !== 1 || !fullRef(t)) continue;
    const { author, year } = whoAndWhen(recs[0], recs[0].title, t);
    const named = isAuthors(t.replace(/^\W+/, '').split(/[.:?!(]\s|["“”]/)[0]);
    if ((named && !author) || !year) set(recs[0], { said: clip(t.replace(/\s+/g, ' ').trim(), 60) });
  }
  // A PMID and a DOI in one entry, or side by side in one bracket, should be one paper.
  const pairs = [...linked.refs.map((r) => r.text), ...[...String(answer).matchAll(/\bPMID\b[^\w\n]{0,6}\d{1,9}\b[^\w\n]{1,6}(?:doi\b[^\w\n]{0,4})?(?:https?:\/\/(?:dx\.)?doi\.org\/)?10\.\d{4,9}\/[^\s"'<>“”]+|\b10\.\d{4,9}\/[^\s"'<>“”]+[^\w\n]{1,6}PMID\b[^\w\n]{0,6}\d{1,9}\b/gi)].map((m) => m[0])];
  for (const t of pairs) {
    const i = extractIds(t); if (i.pmids.length !== 1 || i.dois.length !== 1) continue;
    const a = recOf(i.pmids[0]), b = recOf(i.dois[0]);
    if (a && b && a !== b && !titleFits(a.title, b.title)) for (const x of [a, b]) set(x, { numbers: true });
  }
  return out;
}

// ---- "N Engl J Med 2013;368:1675" and a PMC number name one paper as surely as a PMID does. PubMed is asked for that
// journal, year, volume and first page, or that PMC number, and for nothing else in the answer.
const PLACE = /((?:\p{Lu}[\p{L}&]*\.? |(?:of|the|and|in|on) ){0,9}\p{Lu}[\p{L}&]*(?: \((?:Phila Pa 1976|\p{Lu}\p{L}+(?: \p{L}+)?)\))?)[.,]? \(?((?:19|20)\d{2})\)?(?: \p{Lu}[a-z]{2}(?: \d{1,2})?)?; ?(\d{1,4}(?:-[A-Z])?)(?: ?\([^()\n]{1,14}\))?: ?([a-zA-Z]{0,2}\d+)(?:[-–][a-zA-Z]?\d+)?/gu;
const JOURNAL_NAMES = { jbjs: 'J Bone Joint Surg Am', 'jbjs am': 'J Bone Joint Surg Am', nejm: 'N Engl J Med', corr: 'Clin Orthop Relat Res', ajsm: 'Am J Sports Med', bjj: 'Bone Joint J' };
export function places(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(PLACE)) {
    let j = m[1].trim();
    // "Katz JN. N Engl J Med" keeps only the journal; "N. Engl. J. Med." keeps all of it.
    const parts = j.split(/\. /); const from = parts.map((x) => x.includes(' ')).lastIndexOf(true); if (from >= 0) j = parts.slice(Math.min(from + 1, parts.length - 1)).join(' ');
    j = j.replace(/\./g, '').replace(/^(?:(?:the|in|see|from|and|of|on) )+/i, '');
    j = JOURNAL_NAMES[j.toLowerCase()] ?? j;
    out.push({ text: m[0].slice(m[0].indexOf(m[1].trim())), journal: j, year: Number(m[2]), volume: m[3], page: m[4] });
  }
  return out;
}
const placed = (text, map) => { let s = String(text ?? ''); for (const [raw, pmid] of map ?? []) s = s.split(raw).map((x, i, all) => (i < all.length - 1 ? x + raw : x)).join(`\u0000${pmid}\u0000`); return s.replace(/\u0000(\d+)\u0000([\w/#?=&%-]*\)?)/g, '$2 [PMID $1]'); };
async function byPlace(get, list) {
  const out = list.map((x) => ({ ...x, verdict: null, record: null }));
  const pmc = out.filter((x) => x.pmc), jour = out.filter((x) => x.journal);
  const clean = (t) => t.replace(/["[\]]/g, ' '), bare = (v) => v.replace(/-[A-Z]$/, '');
  const at = (x) => `("${clean(x.journal)}"[ta] OR "The ${clean(x.journal)}"[ta]) AND ${x.year - 1}:${x.year + 1}[dp] AND ${/-/.test(x.volume) ? `("${x.volume}"[vi] OR ${bare(x.volume)}[vi])` : `${x.volume}[vi]`}`;
  const one = (x) => `(${at(x)} AND ${x.page}[pg])`;
  const sameSpot = (x, r) => bare(r.volume) === bare(x.volume) && r.page.toLowerCase() === x.page.toLowerCase() && Math.abs(r.year - x.year) <= 1;
  const ask = async (some, term, match) => {
    try {
      const ids = (await get('esearch.fcgi', { term, retmax: 60 })).esearchresult.idlist ?? [];
      const recs = ids.length ? (await summaries(get, ids)).recs : [];
      for (const x of some) { const r = recs.find((y) => match(x, y)); if (r) { x.verdict = 'PLACE_FOUND'; x.record = r; } }
      return true;
    } catch (e) { if (e.stopped) throw e; some.forEach((x) => { x.verdict = 'PLACE_NOT_CHECKED'; }); return false; }
  };
  for (let i = 0; i < pmc.length; i += 20) {
    const some = pmc.slice(i, i + 20);
    if (await ask(some, some.map((x) => `${x.pmc}[pmcid]`).join(' OR '), (x, r) => r.pmc === x.pmc)) some.filter((x) => !x.verdict).forEach((x) => { x.verdict = 'PLACE_NOT_FOUND'; });
  }
  for (let i = 0; i < jour.length; i += 6) {
    const some = jour.slice(i, i + 6);
    await ask(some, some.map(one).join(' OR '), sameSpot);
  }
  // A batch can hide a match behind another entry's many results, so each one still missing is asked for alone.
  for (const x of jour.filter((y) => !y.verdict)) await ask([x], one(x), sameSpot);
  // "Not there" is said only when PubMed knows that journal and volume. An unknown short form of a journal is not an invented paper.
  for (const x of jour.filter((y) => !y.verdict)) {
    try { x.verdict = Number((await get('esearch.fcgi', { term: at(x), retmax: 0 })).esearchresult.count) > 0 ? 'PLACE_NOT_FOUND' : 'PLACE_UNKNOWN'; } catch (e) { if (e.stopped) throw e; x.verdict = 'PLACE_NOT_CHECKED'; }
  }
  return out;
}
async function byTitle(get, entries) {
  const out = entries.map((text) => ({ text, title: refTitle(text), verdict: null, record: null, differs: null }));
  const recs = new Map();
  const ask = async (list, pick, size, retmax) => {
    for (let i = 0; i < list.length; i += size) {
      const some = list.slice(i, i + size);
      try {
        const term = some.map((x) => `(${pick(x).map((w) => `${w}[ti]`).join(' AND ')})`).join(' OR ');
        const ids = ((await get('esearch.fcgi', { term, retmax, sort: 'relevance' })).esearchresult.idlist ?? []).filter((id) => !recs.has(id));
        if (ids.length) for (const r of (await summaries(get, ids)).recs) recs.set(r.pmid, r);
        for (const x of some) {
          for (const r of recs.values()) {
            const m = sameWork(r, x.title, x.text); if (!m) continue;
            if (m === 'SAME') { x.verdict = 'TITLE_FOUND'; x.record = r; x.differs = null; break; }
            if (!x.record) { x.verdict = 'TITLE_OTHER'; x.record = r; x.differs = m; }
          }
        }
      } catch (e) { if (e.stopped) throw e; some.filter((x) => !x.verdict).forEach((x) => { x.verdict = 'TITLE_NOT_CHECKED'; }); }
    }
  };
  const words = (x) => titleWords(x.title).filter((w) => !PUBMED_SKIPS.has(w));
  const long = (x) => [...words(x)].sort((a, b) => b.length - a.length);
  const able = out.filter((x) => x.title && words(x).length >= 2);
  out.filter((x) => !able.includes(x)).forEach((x) => { x.verdict = 'TITLE_NONE'; });
  await ask(able, (x) => words(x).slice(0, 12), 6, 60);
  // PubMed may spell or split a word another way: try again with only the longest four.
  await ask(able.filter((x) => !x.verdict), (x) => long(x).slice(0, 4), 3, 60);
  out.filter((x) => !x.verdict).forEach((x) => { x.verdict = 'TITLE_NOT_FOUND'; });
  return out;
}

// evidence may be null: an answer can be checked on its own, without naming a topic. A real citation is then REAL.
// strict (the ask loop): a record outside the retrieved set stays outside, even when it matches the topic.
const GOOD = ['IN_EVIDENCE', 'MATCHES_TOPIC', 'REAL', 'REAL_OUTSIDE_SEARCH'];
export async function checkAnswer(answer, evidence = null, opts = {}) {
  const get = client(opts);
  const step = (t) => opts.onStep?.(t);
  const raw = answer;
  let linked = linkRefs(answer);
  // First the sources given only as a journal, year, volume and page, or as a PMC number. A reference with a title is left to its title.
  const spots = opts.strict ? [] : (() => {
    const out = new Map(), none = (t) => { const i = extractIds(t); return !i.pmids.length && !i.dois.length; };
    for (const t of [...linked.refs.map((r) => r.text), ...sentences(linked.body)].filter(none)) for (const m of t.matchAll(/\bPMC\d{4,9}\b/g)) out.set(m[0], { text: m[0], pmc: m[0] });
    for (const t of [...linked.refs.map((r) => r.text).filter((x) => none(x) && !PMC.test(x) && !refTitle(x)), ...sentences(linked.body)]) for (const p of places(t)) if (!besideNumber(t, t.indexOf(p.text), p.text.length)) out.set(p.text, p);
    return [...out.values()].slice(0, 60);
  })();
  if (spots.length) step(`Looking up ${spots.length} journal ${spots.length === 1 ? 'citation' : 'citations'}`);
  const at_place = spots.length ? await byPlace(get, spots) : [];
  const found_places = new Map(at_place.filter((x) => x.verdict === 'PLACE_FOUND').map((x) => [x.text, x.record.pmid]));
  if (found_places.size) { answer = placed(answer, found_places); linked = linkRefs(answer); }
  const by_place = at_place.filter((x) => x.verdict !== 'PLACE_FOUND');
  const place_pmids = new Set([...found_places.values()].filter((p) => !extractIds(raw).pmids.includes(p)));
  // An entry with no number is looked up by title. One that may hold a patient detail is not sent.
  const loose = opts.strict ? [] : [...new Set(linked.refs.map((r) => r.text))].filter((t) => { const i = extractIds(t); return !i.pmids.length && !i.dois.length && !PMC.test(t) && !personDetails(t, { answer: true }).length; });
  if (loose.length) step(`Looking up ${loose.length} ${loose.length === 1 ? 'title' : 'titles'}`);
  const titled = loose.length ? await byTitle(get, loose) : [];
  const found_titles = new Map(titled.filter((x) => x.verdict === 'TITLE_FOUND').map((x) => [x.text, x.record.pmid]));
  if (found_titles.size) linked = linkRefs(answer, found_titles);
  const { dois, pmids: given } = extractIds(answer);
  const pmids = [...new Set([...given, ...found_titles.values()])];
  const by_title = titled.filter((x) => !['TITLE_FOUND', 'TITLE_NONE'].includes(x.verdict));
  const shown = new Set(by_title.map((x) => clip(x.text, 120)));
  const bare = unnumbered(linked).filter((t) => !shown.has(t) && !by_place.some((x) => t.includes(x.text)));
  const stated = statedTitles(answer), notes = statedNotes(answer);
  const levels = evidence?.levels ?? [];
  const known = [...levels.flatMap((l) => l.records), ...(evidence?.relevant ?? [])];
  const same = (a, b) => a.pmid === b.pmid || (a.doi && b.doi && a.doi.toLowerCase() === b.doi.toLowerCase());
  const found = [], unchecked = new Set(), byDoi = new Map();
  for (const x of titled) if (x.verdict === 'TITLE_FOUND' && !found.some((r) => r.pmid === x.record.pmid)) found.push(x.record);
  const n = given.length + dois.length;
  if (n) step(`Looking up ${n} ${n === 1 ? 'reference' : 'references'}`);
  if (given.length) { const r = await summaries(get, given); found.push(...r.recs.filter((x) => !found.some((y) => y.pmid === x.pmid))); r.unchecked.forEach((id) => unchecked.add(id)); }
  const link = (d, rec) => { byDoi.set(d, rec); if (!found.some((x) => x.pmid === rec.pmid)) found.push(rec); };
  for (const d of dois) { const r = found.find((x) => x.doi?.toLowerCase() === d); if (r) byDoi.set(d, r); }
  const missingDoi = dois.filter((d) => !byDoi.has(d));
  // Twenty at a time: a long reference list is a few requests, not one for each entry.
  for (let i = 0; i < missingDoi.length; i += 20) {
    const some = missingDoi.slice(i, i + 20);
    const look = async (ds) => { const ids = (await get('esearch.fcgi', { term: ds.map((d) => `"${d}"[doi]`).join(' OR '), retmax: 100 })).esearchresult.idlist ?? []; return ids.length ? (await summaries(get, ids)).recs : []; };
    try {
      const recs = await look(some);
      for (const d of some) { const r = recs.find((x) => x.doi?.toLowerCase() === d); if (r) link(d, r); }
      // PubMed can find a DOI its summary does not print. Then ask for the ones left over one by one.
      if (recs.some((r) => !some.includes(r.doi?.toLowerCase()))) for (const d of some.filter((x) => !byDoi.has(x))) { const one = await look([d]); if (one.length === 1) link(d, one[0]); }
    } catch (e) {
      if (e.stopped || !found.length) throw e;
      some.filter((d) => !byDoi.has(d)).forEach((d) => unchecked.add(d));
    }
  }
  const inTopic = new Set();
  const outside = evidence ? found.filter((r) => !known.some((k) => same(k, r))) : [];
  // "In the evidence" is only the records shown. A paper that matches the topic but is not among them is not off topic.
  if (outside.length && evidence.query && !opts.strict) {
    try { ((await get('esearch.fcgi', { term: `(${evidence.query}) AND (${outside.map((r) => `${r.pmid}[uid]`).join(' OR ')})`, retmax: 200 })).esearchresult.idlist ?? []).forEach((id) => inTopic.add(id)); } catch (e) { if (e.stopped) throw e; }
  }
  const recOf = (k) => found.find((r) => r.pmid === k) ?? byDoi.get(k);
  const other = otherWork(answer, linked, recOf);
  // The title counts as compared when the answer states one, or when the paper's own title stands in the block that cites it.
  const blocks = String(answer ?? '').split(/\n\s*\n|\n(?=\s*(?:[-*•]|\d{1,3}[.)]|\[\^?\d{1,3}\]|\|))/).map((t) => ({ words: ` ${squash(t)} `, parts: t.split(/[.?!\n"“”|]+/).map(squash), ids: extractIds(t) }));
  const printed = (rec) => { const main = rec.title.split(/[:?]\s|\.\s(?=[A-Z])/)[0]; const short = titleWords(main).length < 3; return blocks.some((b) => (b.ids.pmids.includes(rec.pmid) || b.ids.dois.some((d) => byDoi.get(d) === rec)) && (short ? b.parts.includes(squash(rec.title)) : b.words.includes(` ${squash(main)} `))); };
  const cited = [
    ...pmids.map((p) => ({ id: `PMID ${p}`, key: p, rec: found.find((r) => r.pmid === p) })),
    ...dois.filter((d) => !pmids.includes(byDoi.get(d)?.pmid)).map((d) => ({ id: d, key: d, rec: byDoi.get(d) })),
  ].map(({ id, key, rec }) => {
    const wrong = rec && stated.find((t) => (t.ids.pmids.includes(rec.pmid) || t.ids.dois.some((d) => byDoi.get(d) === rec)) && !titleFits(rec.title, t.title));
    const note = rec && notes.some((t) => t.ids.pmids.includes(rec.pmid) || t.ids.dois.some((d) => byDoi.get(d) === rec)) && !notes.some((t) => titleFits(rec.title, t.title));
    return {
      cited: id,
      compared: Boolean(rec) && (found_titles.size > 0 && [...found_titles.values()].includes(rec.pmid) || stated.some((t) => t.ids.pmids.includes(rec.pmid) || t.ids.dois.some((d) => byDoi.get(d) === rec)) || printed(rec)),
      claim: wrong ? wrong.claim ?? wrong.title : null, fit: other.fit.get(rec?.pmid) ?? null,
      verdict: !rec ? (unchecked.has(key) ? 'NOT_CHECKED' : 'NOT_IN_PUBMED') : rec.retracted ? 'RETRACTED' : wrong ? 'WRONG_TITLE' : other.has(rec?.pmid) && !other.get(rec.pmid).soft ? 'OTHER_WORK' : !evidence ? 'REAL'
        : known.some((k) => same(k, rec)) ? 'IN_EVIDENCE' : inTopic.has(rec.pmid) ? 'MATCHES_TOPIC' : 'REAL_OUTSIDE_SEARCH',
      record: rec ?? null, differs: other.get(rec?.pmid) ?? null, note: Boolean(note), by_place: place_pmids.has(key) && ![...byDoi.values()].some((r) => r?.pmid === key), by_title: !given.includes(key) && found_titles.size > 0 && [...found_titles.values()].includes(key),
    };
  });
  // The abstracts are read once and shared. If they do not come, the citations above still stand.
  let abstracts = {}, abstracts_failed = false;
  if (found.length) {
    step(`Reading ${found.length} ${found.length === 1 ? 'abstract' : 'abstracts'}`);
    try { abstracts = parseAbstracts(await get('efetch.fcgi', { id: found.map((r) => r.pmid).join(','), rettype: 'abstract', retmode: 'xml' })); } catch (e) { if (e.stopped) throw e; abstracts_failed = true; }
  }
  const at = (src) => (src?.pmid ? { key: src.pmid, rec: found.find((r) => r.pmid === src.pmid) } : src?.doi ? { key: src.doi, rec: byDoi.get(src.doi) } : null);
  const titles = new Set(stated.filter((t) => t.quote).map((t) => t.quote));
  const quotes = quoteGate(extractQuotes(linked.body).filter((q) => !titles.has(q.quote)), at, abstracts, abstracts_failed, unchecked);
  // A sentence is not weighed against a paper it did not mean to cite, or one that was withdrawn.
  const weighed = cited.filter((c) => c.record && !['WRONG_TITLE', 'OTHER_WORK', 'RETRACTED'].includes(c.verdict)).map((c) => c.record);
  const proportion = abstracts_failed ? { claims: [], sources: [] } : proportionGate(linked.body, weighed, byDoi, abstracts);
  for (const c of cited) if (c.record) c.concludes = /\bconclu/i.test(abstracts[c.record.pmid]?.labels ?? '') || /\b(?:conclusions?|we conclude|in conclusion)\b/i.test(abstracts[c.record.pmid]?.text ?? '');
  const citedPmids = new Set(cited.filter((c) => c.record).map((c) => c.record.pmid));
  const left_out = levels.filter((l) => HIGH.has(l.id)).flatMap((l) => l.records).filter((r) => !citedPmids.has(r.pmid) && !r.retracted);
  return {
    cited, quotes, proportion, unverifiable: bare, left_out, abstracts_failed, by_title, found_titles, by_place, found_places,
    counts: {
      cited: cited.length,
      ...Object.fromEntries(['IN_EVIDENCE', 'MATCHES_TOPIC', 'REAL', 'REAL_OUTSIDE_SEARCH', 'WRONG_TITLE', 'OTHER_WORK', 'NOT_IN_PUBMED', 'RETRACTED', 'NOT_CHECKED'].map((v) => [v, cited.filter((c) => c.verdict === v).length])),
      ...Object.fromEntries(['TITLE_OTHER', 'TITLE_NOT_FOUND', 'TITLE_NOT_CHECKED'].map((v) => [v, by_title.filter((x) => x.verdict === v).length])),
      ...Object.fromEntries(['PLACE_NOT_FOUND', 'PLACE_UNKNOWN', 'PLACE_NOT_CHECKED'].map((v) => [v, by_place.filter((x) => x.verdict === v).length])),
      NO_TITLE: cited.filter((c) => c.record && !c.compared && GOOD.includes(c.verdict)).length,
      unverifiable: bare.length, high_level_left_out: left_out.length,
      quotes: quotes.length, quotes_in_source: quotes.filter((q) => ['QUOTE_IN_SOURCE', 'QUOTE_SHORTENED'].includes(q.verdict)).length,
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
  const num = c.NO_TITLE, real = c.IN_EVIDENCE + c.MATCHES_TOPIC + c.REAL + c.REAL_OUTSIDE_SEARCH - num;
  const all = c.cited + c.TITLE_OTHER + c.TITLE_NOT_FOUND + c.TITLE_NOT_CHECKED + c.PLACE_NOT_FOUND + c.PLACE_UNKNOWN + c.PLACE_NOT_CHECKED;
  if (!all) out.push(c.unverifiable ? 'It cites no DOI or PMID, so none of its sources could be looked up. Open each one below.' : 'It cites no DOI or PMID, so none of its sources can be checked.');
  else {
    // The problem comes first: a person may read only this line.
    const bad = [[c.NOT_IN_PUBMED, 'not in PubMed'], [c.WRONG_TITLE, "under another paper's title"], [c.OTHER_WORK, 'beside a different author, year or number'], [c.TITLE_NOT_FOUND, 'cited by a title PubMed does not have'], [c.TITLE_OTHER, 'given the wrong authors or year'], [c.PLACE_NOT_FOUND, 'cited at a place PubMed does not have'], [c.RETRACTED, 'retracted']].filter(([n]) => n);
    const wrong = bad.reduce((t, [n]) => t + n, 0), silent = c.NOT_CHECKED + c.TITLE_NOT_CHECKED + c.PLACE_NOT_CHECKED, is = (n) => (n === 1 ? 'is' : 'are');
    const line = [];
    if (bad.length === 1) line.push(`${wrong} of ${all} ${all === 1 ? 'citation' : 'citations'} ${is(wrong)} ${bad[0][1]}.`);
    else if (bad.length) line.push(`${wrong} of ${all} citations need a look: ${bad.map(([n, w]) => `${n} ${w}`).join(', ')}.`);
    if (silent) line.push(`${silent} could not be checked, because PubMed did not answer.`);
    if (c.PLACE_UNKNOWN) line.push(`${c.PLACE_UNKNOWN} could not be checked, because PubMed did not recognise the journal.`);
    if (real) line.push(line.length ? `${real} ${is(real)} real.` : `${real} of ${all} ${all === 1 ? 'paper is' : 'papers are'} real.`, `This does not check what the answer says about ${real === 1 ? 'it' : 'them'}.`);
    // A real number with no title beside it may still be the wrong paper, so it is never counted as a real citation.
    if (num) line.push(line.length ? `${num} ${num === 1 ? 'is a real number' : 'are real numbers'} with no title to compare.` : `${num} of ${all} ${num === 1 ? 'is a real number' : 'are real numbers'}, but the answer gives no title to compare. Open ${num === 1 ? 'it' : 'each one'} to see that it is the paper the answer means.`);
    out.push(line.join(' '));
  }
  if (c.quotes) out.push(`${c.quotes_in_source} of ${c.quotes} ${c.quotes === 1 ? 'quote' : 'quotes'} found in the cited abstract.`);
  if (c.unverifiable) out.push(`${c.unverifiable} ${c.unverifiable === 1 ? 'source has' : 'sources have'} no DOI or PMID and could not be looked up.`);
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
  const double = [...s.matchAll(/["“]([^"“”]*)["”]/g)].map((m) => ({ index: m.index, all: m[0], text: m[1], least: 5 }));
  // Single marks are also apostrophes, so only a long run counts, opened after a space and closed before one.
  const single = [...s.matchAll(/(^|[\s(\[:,])(['‘]((?=\p{L})(?:\p{L}['’](?=\p{L})|[^'‘’"“”\n])*)['’])(?=[\s.,;:)\]]|$)/gu)].map((m) => ({ index: m.index + m[1].length, all: m[2], text: m[3], least: 8 }))
    .filter((m) => !double.some((d) => m.index < d.index + d.all.length && m.index + m.all.length > d.index));
  for (const m of [...double, ...single].sort((a, b) => a.index - b.index)) {
    const quote = m.text.trim();
    if (quote.length < 20 || quote.length > 600 || squash(quote).split(' ').length < m.least) continue;
    const end = m.index + m.all.length;
    // Look only inside the quote's own sentence, so a bare quote never borrows its neighbour's citation.
    const tail = s.slice(end, end + 160); const stop = tail.search(/[.!?]\s+(?=[A-Z"\u201c])/);
    const after = extractIds(stop < 0 ? tail : tail.slice(0, stop + 1));
    const head = s.slice(Math.max(0, m.index - 160), m.index); const cut = Math.max(-1, ...[...head.matchAll(/[.!?]\s+/g)].map((x) => x.index + x[0].length - 1));
    const before = extractIds(head.slice(cut + 1));
    const pick = (x) => (x.pmids[0] ? { pmid: x.pmids[0] } : x.dois[0] ? { doi: x.dois[0] } : null);
    out.push({ quote, source: pick(after) ?? pick(before), at: m.index });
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
    const text = abs.replace(/<[^>]+>/g, ' ').replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&[a-z]+;/gi, ' ').replace(/\s+/g, ' ').trim();
    out[pmid] = { title: squash(title), abstract: squash(abs), has_abstract: Boolean(abs.trim()), text, labels: [...block.matchAll(/<AbstractText[^>]*\bLabel="([^"]*)"/g)].map((x) => x[1]).join(' ') };
  }
  return out;
}

// The abstracts a model is allowed to quote: one PubMed request for every record in the evidence.
export async function fetchAbstracts(evidence, opts = {}) {
  const pmids = [...new Set([...evidence.levels.flatMap((l) => l.records), ...evidence.relevant].map((r) => r.pmid))];
  if (!pmids.length) return {};
  const parsed = parseAbstracts(await client(opts)('efetch.fcgi', { id: pmids.join(','), rettype: 'abstract', retmode: 'xml' }));
  return Object.fromEntries(Object.entries(parsed).filter(([, v]) => v.text).map(([k, v]) => [k, v.text]));
}

// Words, numbers and the marks that carry meaning beside them, so "P > .05" is not "P < .05" and "2.1" is not "-2.1".
const MARKS = new Set(['<', '>', '≤', '≥', '=', '±', '%', '∸']);
export function quoteTokens(s) {
  return String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/<\/?[a-z][^<>]*>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/<\s?=|⩽/g, '≤').replace(/>\s?=|⩾/g, '≥').replace(/(\d),(?=\d{3}(?!\d))/g, '$1').replace(/(\d)·(?=\d)/g, '$1.')
    .replace(/(^|[^\d])\.(?=\d)/g, '$10.').replace(/(^|[\s([,;:=<>≤≥±])[-−–](?=\d)/g, '$1 ∸ ')
    .match(/[a-z]+|\d+(?:\.\d+)*|[<>≤≥=±%∸]/g) ?? [];
}
const NEGATES = new Set(['no', 'not', 'without', 'neither', 'nor', 'never', 'cannot', 'failed', 'lack', 'lacked', 'none', 'didn', 'doesn', 'wasn', 'weren']);
const TURNS = new Set(['but', 'and', 'or', 'however', 'although', 'while', 'whereas', 'yet']);
// FOUND word for word; DROPS_NO when the paper says "no" just before the quoted words; CHANGED when the words match
// and a number or a sign does not; null when the words are not there.
// SHORTENED: a quote with "..." or "[they]" in it, whose pieces are all there, in order.
const CUTS = /\s*(?:\[?(?:\.\s?){3,}\]?|\[?…\]?|\[[^\]\d]*\]|\[[^\]]*PMID[^\]]*\])\s*/;
export function quoteMatch(quote, abstractText) {
  const whole = matchPiece(quote, abstractText);
  if (whole.verdict || !CUTS.test(quote)) return whole.verdict;
  const pieces = String(quote).split(CUTS).filter((x) => quoteTokens(x).length);
  if (!pieces.length || pieces.reduce((n, x) => n + quoteTokens(x).length, 0) < 5 || !pieces.some((x) => quoteTokens(x).length >= 3)) return null;
  // Each piece may start at any of its places, so an early chance match never hides the right one.
  const walk = (k, from) => {
    if (k === pieces.length) return 'SHORTENED';
    let worst = null;
    for (let at = from; ;) {
      const m = matchPiece(pieces[k], abstractText, at);
      if (!m.verdict) return worst;
      if (m.verdict !== 'FOUND') return worst ?? m.verdict;
      const rest = walk(k + 1, m.end); if (rest === 'SHORTENED') return rest;
      worst ??= rest; at = m.start + 1;
    }
  };
  return walk(0, 0);
}
// Cut after each full stop, question or exclamation mark that a capital follows.
function cutAtCapitals(t) {
  const out = []; let from = 0;
  for (const m of t.matchAll(/[.!?]\s+(?=[A-Z])/g)) { out.push(t.slice(from, m.index + 1)); from = m.index + m[0].length; }
  return [...out, t.slice(from)];
}
function matchPiece(quote, abstractText, from = 0) {
  const none = { verdict: null }; const q = quoteTokens(quote); if (!q.length) return none;
  const a = cutAtCapitals(String(abstractText ?? '')).flatMap((x, i) => quoteTokens(x).map((t) => ({ t, i })));
  const spots = (needle, hay) => { const out = []; for (let i = 0; i + needle.length <= hay.length; i++) { let k = 0; while (k < needle.length && hay[i + k].t === needle[k]) k++; if (k === needle.length) out.push(i); } return out; };
  let dropped = false;
  for (const at of spots(q, a)) {
    if (at < from) continue;
    if (a[at - 1]?.t === '∸' && a[at - 1].i === a[at].i) continue;
    let no = false;
    for (let k = at - 1, seen = 0; k >= from && seen < 3 && a[k].i === a[at].i && !TURNS.has(a[k].t); k--) if (!MARKS.has(a[k].t)) { seen++; if (NEGATES.has(a[k].t) && !(a[k].t === 'not' && /^(?:only|least|just|un.+)$/.test(a[k + 1]?.t))) no = true; }
    if (!no) return { verdict: 'FOUND', start: at, end: at + q.length };
    dropped = true;
  }
  if (dropped) return { verdict: 'DROPS_NO' };
  const words = (list) => list.filter((x) => !MARKS.has(x.t)).map((x) => ({ ...x, t: /^\d/.test(x.t) ? '#' : x.t }));
  const w = words(q.map((t) => ({ t }))).map((x) => x.t);
  return w.filter((t) => t !== '#').length >= 3 && w.length + (q.length - w.length) >= 5 && spots(w, words(a.slice(from))).length ? { verdict: 'CHANGED' } : none;
}

function quoteGate(quotes, at, src, failed, unchecked) {
  return quotes.map((i) => {
    const hit = at(i.source), record = hit?.rec ?? null;
    const say = (verdict) => ({ quote: i.quote, verdict, record, at: i.at });
    if (!hit) return say('QUOTE_NO_SOURCE');
    if (!record) return say(unchecked.has(hit.key) ? 'QUOTE_NOT_CHECKED' : 'QUOTE_SOURCE_NOT_FOUND');
    if (failed) return say('QUOTE_NOT_CHECKED');
    const t = src[record.pmid];
    const m = t ? quoteMatch(i.quote, t.text) : null;
    if (m === 'FOUND') return say(record.retracted ? 'QUOTE_FROM_RETRACTED' : 'QUOTE_IN_SOURCE');
    if (m === 'SHORTENED') return say(record.retracted ? 'QUOTE_FROM_RETRACTED' : 'QUOTE_SHORTENED');
    if (m) return say(m === 'CHANGED' ? 'QUOTE_CHANGED' : 'QUOTE_DROPS_NO');
    // A paper's own title is always found in its own record, so quoting it proves nothing about a claim.
    if (t && t.title.includes(squash(i.quote))) return say('QUOTE_IS_TITLE');
    return say(t?.has_abstract ? 'QUOTE_NOT_IN_ABSTRACT' : 'QUOTE_NO_ABSTRACT');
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
  effect: /\b(improv\w+|better|worse|superior|inferior|reduc\w+|increas\w+|decreas\w+|lower(?:s|ed)?|raises?|effective\w*|benefi\w+|works?|risk)\b/i,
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
  const sents = cutAtCapitals(t); return (sents[sents.length - 1] ?? '').trim();
}
export function claimFlags(sentence, rec, abstractText) {
  const s = String(sentence), a = String(abstractText ?? ''), design = rec?.design ?? 'study';
  const flags = [];
  const hedged = RX.hedge.test(s);
  if (RX.causal.test(s) && !STRONG_DESIGN.has(design) && !hedged) flags.push('CAUSAL_FROM_OBSERVATIONAL');
  if (RX.predict.test(s) && a && !RX.accuracy.test(a)) flags.push('PREDICTION_WITHOUT_ACCURACY');
  if (RX.intense.test(s) && RX.modest.test(a)) flags.push('STRONGER_THAN_SOURCE');
  // Only a sentence that claims an effect can drop a limit; one that only describes the field cannot.
  if (!hedged && RX.limit.test(a) && !RX.doubt.test(s) && !/\b(?:no|not) (?:better|worse|different|superior|inferior|significant\w*)\b/i.test(s) && [RX.causal, RX.predict, RX.intense, RX.effect].some((r) => r.test(s))) flags.push('QUALIFIER_DROPPED');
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
  return sentences(text).map((t) => ({ text: t, ids: extractIds(t) })).filter((x) => x.ids.pmids.length || x.ids.dois.length);
}
// A sentence is compared with every paper it cites. has_abstract false means nothing was compared.
function proportionGate(answer, resolved, byDoi, src) {
  const claims = sentencesWithIds(answer).flatMap((x) => {
    const pmids = new Set([...x.ids.pmids, ...x.ids.dois.map((d) => byDoi.get(d)?.pmid)]);
    return resolved.filter((r) => pmids.has(r.pmid)).map((rec) => {
      const a = src[rec.pmid]?.text ?? '';
      return { sentence: x.text, record: rec, has_abstract: Boolean(a), flags: a ? claimFlags(x.text, rec, a) : [] };
    });
  });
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
  MATCHES_TOPIC: 'real, and it matches this topic',
  NOT_CHECKED: 'not checked: PubMed did not answer for this one, so try again',
  TITLE_OTHER: 'a real title, but the authors or the year are not those of this paper',
  TITLE_NOT_FOUND: 'no number, and PubMed has no paper with this title: check it by hand (not a finding of fabrication)',
  TITLE_NOT_CHECKED: 'no number, and PubMed did not answer for its title: try again',
  PLACE_NOT_FOUND: 'PubMed has no paper at this place: check it by hand (not a finding of fabrication)',
  PLACE_UNKNOWN: 'not checked: PubMed did not recognise this journal, year and volume',
  PLACE_NOT_CHECKED: 'not checked: PubMed did not answer for this one, so try again',
  OTHER_WORK: 'a different author, year or number: this number belongs to the paper shown here',
  QUOTE_SHORTENED: 'the parts of this quote are in that paper\'s abstract, in this order, with words left out',
  QUOTE_CHANGED: 'the words match, but a number or sign differs from the abstract',
  QUOTE_DROPS_NO: 'the words are there, but the abstract says "no" or "not" just before them',
  QUOTE_FROM_RETRACTED: 'the quoted words are from a retracted paper',
  QUOTE_SOURCE_NOT_FOUND: 'the number beside this quote is not in PubMed, so the quote has no source',
  QUOTE_NOT_CHECKED: 'the quote could not be checked just now: PubMed did not send the abstract',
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
  for (const c of a.cited) L.push(`- ${c.cited}: ${VERDICT_WORDS[c.verdict]}${c.claim ? ` (the answer says: ${c.claim})` : c.record && !c.compared && GOOD.includes(c.verdict) ? ', but the answer gives no title to compare' : ''}${c.record ? ` (${c.record.year} · ${c.record.journal} · ${c.record.title})` : ''}`);
  for (const x of a.by_title ?? []) L.push(`- ${clip(x.text, 160)}: ${VERDICT_WORDS[x.verdict]}${x.record ? ` (${x.record.authors?.[0] ?? ''} · ${x.record.year} · ${x.record.journal} · PMID ${x.record.pmid})` : ''}`);
  for (const x of a.by_place ?? []) L.push(`- ${x.text}: ${VERDICT_WORDS[x.verdict]}`);
  for (const q of a.quotes ?? []) L.push(`- "${q.quote.length > 120 ? q.quote.slice(0, 117) + '…' : q.quote}": ${VERDICT_WORDS[q.verdict]}${q.record ? ` (PMID ${q.record.pmid})` : ''}`);
  for (const c of a.proportion?.claims ?? []) for (const f of c.flags) L.push(`- "${c.sentence.length > 120 ? c.sentence.slice(0, 117) + '…' : c.sentence}": ${PROPORTION_WORDS[f]} (PMID ${c.record.pmid})`);
  for (const x of a.proportion?.sources ?? []) for (const f of x.flags) L.push(`- PMID ${x.record.pmid}: ${PROPORTION_WORDS[f]}. Its conclusion: "${x.conclusion.length > 200 ? x.conclusion.slice(0, 197) + '…' : x.conclusion}"`);
  if (a.unverifiable.length) L.push(`- ${a.unverifiable.length} ${a.unverifiable.length === 1 ? 'source' : 'sources'} with no DOI or PMID (${a.unverifiable.join('; ')}): cannot be checked, never counted as a pass`);
  return L;
}

// Chosen by date, up to five a level, so the heading says so: missing one is not always a fault.
export function leftOutTitle(e, a) {
  const n = e.levels.filter((l) => HIGH.has(l.id)).reduce((t, l) => t + l.count, 0);
  return `Newest strong papers on this topic that the answer does not cite (${a.left_out.length}, from the newest 5 at each level; ${n} exist)`;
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
    if (a.left_out.length) L.push('', `**${leftOutTitle(e, a)}:**`, '');
    else if (citesAllStrong(e, a)) L.push('', 'It cites every guideline, meta-analysis and randomized trial shown above.', '');
    L.push(...a.left_out.map(line), '');
  }
  L.push('Levels come from PubMed publication types; the newest articles may not be typed yet. This is what exists, not what it shows: read the papers.', '');
  return L.join('\n');
}

// The sentence gate, shared by the CLI `ask` loop and the check page: one verdict per sentence of an answer.
// Split into sentences without breaking inside a quotation or after "et al.".
export function sentences(text) { return sentenceSpans(text).map((x) => x.text); }
function sentenceSpans(text) {
  const out = [];
  let cur = '', inQuote = false;
  const keep = (end) => { if (cur.trim()) out.push({ text: cur.trim(), start: end - cur.length, end }); };
  const s = String(text ?? '').replace(/\r/g, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    cur += ch;
    if (ch === '"') inQuote = !inQuote;
    else if (ch === '“') inQuote = true;
    else if (ch === '”') inQuote = false;
    const next = s[i + 1];
    const end = ch === '\n' || (!inQuote && /[.!?]/.test(ch) && (next === undefined || /\s/.test(next)) && !/\b(?:et al|vs|e\.g|i\.e|cf|dr|drs|mr|mrs|ms|prof|figs?|refs?|eq|approx|ca|st|jr)\.$/i.test(cur.trim()) && !(/(?:^|[(]|\p{Lu}[\p{L}'’.\-]*,? |\b(?:and|by|with|of|from|see) )\p{Lu}\.$/u.test(cur.trim()) && /^\s+\p{Lu}/u.test(s.slice(i + 1, i + 4))));
    if (end) { keep(i + 1); cur = ''; if (ch === '\n') inQuote = false; }
  }
  keep(s.length);
  return out.filter((x) => /[a-z]/i.test(x.text));
}

const ABSTAIN = /not enough information/i;

// One verdict per sentence. KEPT needs: every cited record in the evidence, and at least one quote
// found word for word in a cited paper's abstract. A sentence that only quotes titles is LISTED: it
// names papers and makes no claim the gate can check. Anything else is struck or set aside.
// strict (the ask loop, where the model was told to quote): a real citation with no quote is struck. On the check page an
// ordinary answer was never asked to quote, so the same sentence is NO_QUOTE: nothing to compare, and nothing wrong found.
export function gateSentences(reply, check, { strict = true } = {}) {
  const fine = new Set(['IN_EVIDENCE', 'REAL', ...(strict ? [] : ['MATCHES_TOPIC', 'REAL_OUTSIDE_SEARCH'])]);
  return sentenceSpans(linkRefs(placed(reply, check.found_places), check.found_titles).body).map(({ text, start, end }) => {
    const say = (verdict, reason, more) => ({ text, verdict, reason, ...more });
    const ids = extractIds(text);
    const cites = check.cited.filter((c) => (c.record && (ids.pmids.includes(c.record.pmid) || (c.record.doi && ids.dois.includes(c.record.doi.toLowerCase()))))
      || ids.pmids.includes(c.cited.replace(/^PMID /, '')) || ids.dois.includes(c.cited));
    // By its place in the text, not by its words: a longer quote nearby may hold the same ones.
    const quotes = check.quotes.filter((q) => (q.at == null ? text.includes(q.quote) : q.at >= start && q.at < end));
    const bad = cites.find((c) => !fine.has(c.verdict) && c.verdict !== 'NOT_CHECKED');
    if (bad) return say('STRUCK', { MATCHES_TOPIC: 'cites a paper outside the retrieved records', REAL_OUTSIDE_SEARCH: 'cites a paper outside the retrieved records', WRONG_TITLE: 'names one paper and gives the number of another', OTHER_WORK: 'the number beside this belongs to a paper by someone else, or from another year', NOT_IN_PUBMED: 'cites something not in PubMed', RETRACTED: 'cites a retracted paper' }[bad.verdict] ?? bad.verdict);
    const misquote = quotes.map((q) => ({ QUOTE_NOT_IN_ABSTRACT: 'quoted words are not in the cited abstract', QUOTE_CHANGED: 'a number or sign in the quote differs from the abstract', QUOTE_DROPS_NO: 'the abstract says "no" or "not" just before the quoted words', QUOTE_SOURCE_NOT_FOUND: 'quotes a source that is not in PubMed', ...(strict ? { QUOTE_SHORTENED: 'the quote leaves words out', QUOTE_NO_SOURCE: 'quote with no citation in the sentence' } : {}) }[q.verdict])).find(Boolean);
    if (misquote) return say('STRUCK', misquote);
    if (ABSTAIN.test(text)) return say('ABSTAINED', 'says the records do not answer it, which is a correct answer');
    if (!cites.length) return say('UNCITED', quotes.length ? 'quotes words but names no source we can look up' : 'no citation: not shown as supported');
    if (cites.some((c) => c.verdict === 'NOT_CHECKED') || quotes.some((q) => q.verdict === 'QUOTE_NOT_CHECKED')) return say('NOT_CHECKED', 'PubMed did not answer for its source');
    const good = quotes.filter((q) => ['QUOTE_IN_SOURCE', 'QUOTE_SHORTENED'].includes(q.verdict));
    if (!good.length && quotes.length && quotes.every((q) => q.verdict === 'QUOTE_IS_TITLE')) return say('LISTED', 'quotes only a paper title: it names the paper and supports no claim');
    if (!good.length) { const why = quotes.some((q) => q.verdict === 'QUOTE_NO_ABSTRACT') ? 'the cited paper has no abstract to check the quote against' : 'cites a real record but quotes nothing from it'; return say(strict ? 'STRUCK' : 'NO_QUOTE', why); }
    return say('KEPT', 'the quoted words are in the abstract of a real cited record', { pmids: [...new Set(good.map((q) => q.record.pmid))] });
  });
}

// ---- what the page shows, as plain rows, so a test can read the result and not only the module.
const clip = (t, n) => (t.length > n ? t.slice(0, n - 1) + '…' : t);
const CITE_ROW = {
  WRONG_TITLE: ['bad', 'Wrong title', 'The answer names one paper, but this number belongs to a different one, shown here.'],
  OTHER_WORK: ['bad', 'Different author or year', ''],
  NOT_IN_PUBMED: ['bad', 'Not in PubMed', 'Books, preprints and some older papers are real and not in PubMed. Open the link to see whether this number leads to a paper.'],
  RETRACTED: ['bad', 'Retracted', 'This paper has been retracted.'],
  IN_EVIDENCE: ['ok', 'In PubMed', 'Matches this topic.'],
  MATCHES_TOPIC: ['ok', 'In PubMed', 'Matches this topic.'],
  REAL: ['ok', 'In PubMed', ''],
  REAL_OUTSIDE_SEARCH: ['ok', 'In PubMed', 'Did not match this topic search. Check that it is about this question.'],
  NOT_CHECKED: ['none', 'Not checked', 'PubMed did not answer for this one. Try again.'],
};
const TITLE_ROW = {
  TITLE_OTHER: ['bad', 'Wrong authors or year', ''],
  TITLE_NOT_FOUND: ['bad', 'Title not in PubMed', 'It has no number, and PubMed has no paper with this title. Books, guidelines and some older papers are real and not in PubMed.'],
  TITLE_NOT_CHECKED: ['none', 'Not checked', 'PubMed did not answer for this title. Try again.'],
};
const PLACE_ROW = {
  PLACE_NOT_FOUND: ['bad', 'Not in PubMed', 'PubMed has no paper at this place. Check the volume and page by hand.'],
  PLACE_UNKNOWN: ['none', 'Not checked', 'PubMed did not recognise this journal, year and volume. The journal may be written another way, or not be in PubMed.'],
  PLACE_NOT_CHECKED: ['none', 'Not checked', 'PubMed did not answer for this one. Try again.'],
};
const QUOTE_ROW = {
  QUOTE_SHORTENED: ['ok', 'Found, with words left out', 'Each part is in the abstract, in this order. Read what was left out.'],
  QUOTE_CHANGED: ['bad', 'Quote changed', 'The words match, but a number or sign differs from the abstract.'],
  QUOTE_DROPS_NO: ['bad', 'Leaves out “no”', 'The words are there, but the abstract says “no” or “not” just before them.'],
  QUOTE_SOURCE_NOT_FOUND: ['bad', 'No such source', 'The number beside this quote is not in PubMed, so the quote has no source.'],
  QUOTE_FROM_RETRACTED: ['bad', 'From a retracted paper', 'The words are in its abstract, but the paper was retracted.'],
  QUOTE_NOT_IN_ABSTRACT: ['bad', 'Quote not in abstract', 'The words may be in the full text. Read it before relying on this.'],
  QUOTE_IN_SOURCE: ['ok', 'Quote found', 'These exact words are in the abstract.'],
  QUOTE_IS_TITLE: ['none', 'Title only', 'These words are the paper’s title. They support no claim.'],
  QUOTE_NO_ABSTRACT: ['none', 'No abstract', 'PubMed has no abstract for this paper. Read the full text.'],
  QUOTE_NO_SOURCE: ['none', 'No source', 'No PMID or DOI in the same sentence, so there is nothing to check it against.'],
  QUOTE_NOT_CHECKED: ['none', 'Not checked', 'The quotes could not be checked just now. Try again.'],
};
const GATE_ROW = { KEPT: ['ok', 'Quote found'], STRUCK: ['bad', 'Look at this'], NO_QUOTE: ['none', 'No quote to check'], LISTED: ['none', 'Title only'], UNCITED: ['none', 'No citation'], ABSTAINED: ['none', 'Says it does not know'], NOT_CHECKED: ['none', 'Not checked'] };
export function answerView(a, answer) {
  const rows = [
    ...a.cited.map((c) => { let [tone, tag, say] = CITE_ROW[c.verdict]; const d = c.differs;
      if (c.verdict === 'OTHER_WORK') { if (d.numbers) { tag = 'Two different papers'; say = 'The PMID and the DOI given together belong to two different papers. This is one of them.'; } else if (d.who) { tag = 'Different author'; say = c.record.authors?.[0] ? `The answer names ${d.who}. This paper is by ${c.record.authors[0]}${c.record.authors.length > 1 ? ' and others' : ''}. Check it.` : `The answer names ${d.who}, who is not among this paper’s authors. Check it.`; } else say = `The answer says “${d.said}”. This number belongs to the paper shown here.`; }
      else if (tone === 'ok' && d?.soft) { tone = 'none'; tag = 'Check the author'; say = `The number is real. The answer says “${d.said}”, and this paper is by ${c.record.authors[0]}${c.record.authors.length > 1 ? ' and others' : ''}.`; }
      else if (tone === 'ok' && c.note) { tone = 'none'; tag = 'Check the title'; say = 'The number is real. The answer gives a note, not a title. Check that this is the paper it means.'; }
      else if (tone === 'ok' && !c.compared) { tone = 'num'; tag = c.by_place ? 'Title not compared' : 'Real number, title not compared'; say = `${c.fit ? `${c.fit}. The` : 'The'} answer gives no title, so check that this is the paper it means.${say ? ` ${say}` : ''}`; }
      return { tone, tag, ...(c.claim ? { compare: [['The answer says', c.claim], ['This number is', c.record.title]] } : {}), text: c.by_title ? `Found by its title: ${c.cited}` : c.by_place ? `Found by its journal or PMC number: ${c.cited}` : c.cited, say,
      more: ['ok', 'num'].includes(tone) && c.concludes ? { text: 'Read the conclusion', url: `${c.record.url}#abstract` } : null,
      meta: c.record ? [c.record.authors?.[0], c.record.year, c.record.journal].filter(Boolean).join(' · ') : null,
      link: c.record ? { text: c.record.title || 'Open in PubMed', url: c.record.url } : c.verdict === 'NOT_IN_PUBMED' ? { text: 'Open this number', url: /^PMID /.test(c.cited) ? `https://pubmed.ncbi.nlm.nih.gov/${c.cited.slice(5)}/` : `https://doi.org/${encodeURI(c.cited)}` } : null }; }),
    ...a.by_title.map((x) => { const [tone, tag, say] = TITLE_ROW[x.verdict]; const d = x.differs;
      return { tone, tag, text: clip(x.text.replace(/\*/g, ''), 160), say: d ? `This title belongs to the paper shown here. ${d.author ? 'The year is' : d.year ? 'The authors are' : 'The authors and the year are'} different.` : say,
        meta: x.record ? [x.record.authors?.[0], x.record.year, x.record.journal].filter(Boolean).join(' · ') : null,
        link: x.record ? { text: x.record.title, url: x.record.url } : { text: 'Search PubMed for this title', url: `https://pubmed.ncbi.nlm.nih.gov/?term=${encodeURIComponent(x.title ?? x.text)}` } }; }),
    ...a.by_place.map((x) => { const [tone, tag, say] = PLACE_ROW[x.verdict]; return { tone, tag, text: x.text, say, meta: null, link: x.pmc ? { text: 'Open this number', url: `https://pmc.ncbi.nlm.nih.gov/articles/${x.pmc}/` } : { text: 'Search PubMed for this place', url: `https://pubmed.ncbi.nlm.nih.gov/?term=${encodeURIComponent(`"${x.journal}"[ta] AND ${x.year}[dp] AND ${x.volume}[vi]`)}` } }; }),
    ...a.quotes.map((q) => { const [tone, tag, say] = QUOTE_ROW[q.verdict]; return { tone, tag, text: `“${clip(q.quote, 140)}”`, say, meta: q.record ? `PMID ${q.record.pmid}` : null, link: null }; }),
    ...a.unverifiable.map((t) => { const url = webLink(t.match(WEB)?.[0] ?? ''); return { tone: 'none', tag: 'Not checked', text: t === url ? 'A web link' : t.replace(url, '').replace(/\*/g, '').trim(), say: url ? 'A web page cannot be checked here. Open it to see whether it says this.' : 'No PMID or DOI, and no title long enough to look up.', meta: null, link: url ? { text: url, url: /^http/i.test(url) ? url : `https://${url}` } : null }; }),
  ];
  const pick = (tone) => rows.filter((r) => r.tone === tone);
  const flagged = a.proportion.claims.filter((c) => c.has_abstract && c.flags.length);
  const words = [
    ...flagged.map((c) => ({ tone: 'none', tag: 'Says more', text: `“${clip(c.sentence, 160)}”`, say: c.flags.map((f) => PROPORTION_WORDS[f]).join('; '), meta: `Compared with PMID ${c.record.pmid}`, link: null })),
    ...a.proportion.claims.filter((c) => !c.has_abstract).map((c) => ({ tone: 'none', tag: 'Not compared', text: `“${clip(c.sentence, 160)}”`, say: 'PubMed has no abstract for this paper.', meta: `PMID ${c.record.pmid}`, link: null })),
    ...a.proportion.sources.map((x) => ({ tone: 'none', tag: 'The source', text: `PMID ${x.record.pmid}`, say: x.flags.map((f) => PROPORTION_WORDS[f]).join('; '), meta: `Its conclusion: “${clip(x.conclusion, 220)}”`, link: null })),
  ];
  const compared = a.proportion.claims.filter((c) => c.has_abstract);
  const gate = gateSentences(answer, a, { strict: false });
  const quoted = a.quotes.length > 0;
  return {
    summary: answerSummary(a),
    groups: [['Look at these first', pick('bad')], ['Found', pick('ok')], ['Real number, title not compared', pick('num')], ['Not checked', pick('none')]].filter(([, r]) => r.length).map(([title, r]) => ({ title, rows: r })),
    words: { note: `${compared.length - flagged.length} of ${compared.length} ${compared.length === 1 ? 'comparison' : 'comparisons'} raised no flag. This compares words, not meaning. A flag is a reason to read the paper.`, rows: words, any: a.proportion.claims.length + words.length > 0 },
    sentences: quoted ? gate.map((g) => ({ tone: GATE_ROW[g.verdict][0], tag: GATE_ROW[g.verdict][1], text: clip(g.text.replace(/^[*\-•\s]+/, '').replace(/\*\*/g, ''), 220), say: g.reason, meta: null, link: null })) : [],
    no_quotes: !quoted && a.counts.cited > 0 ? 'This answer quotes nothing, so no sentence can be matched to its paper. To get one that quotes, add a topic and use the grounded prompt.' : null,
  };
}
// What was done, from the counts: never "every number was looked up" when there was no answer.
export function doneLine(e, a) {
  if (!a) return 'This is what PubMed lists on this topic. It is what exists, not what it shows.';
  const c = a.counts, titles = a.cited.filter((x) => x.by_title).length + c.TITLE_OTHER + c.TITLE_NOT_FOUND + c.TITLE_NOT_CHECKED;
  const at = a.cited.filter((x) => x.by_place).length + a.by_place.length, asked = at - c.PLACE_NOT_CHECKED;
  const numbered = a.cited.filter((x) => !x.by_title && !x.by_place).length, was = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  if (!numbered && !titles && !at && !c.unverifiable) return 'This answer names no source, so nothing could be looked up.';
  const parts = [];
  if (numbered) parts.push(`${numbered - c.NOT_CHECKED} of ${was(numbered, 'numbered reference was', 'numbered references were')} looked up in PubMed.`);
  if (titles) parts.push(`${titles - c.TITLE_NOT_CHECKED} of ${was(titles, 'reference with no number was', 'references with no number were')} looked up by title.`);
  if (at) parts.push(`${asked} of ${was(at, 'journal citation or PMC number was', 'journal citations or PMC numbers were')} looked up.`);
  if (c.unverifiable) parts.push(`${was(c.unverifiable, 'source has', 'sources have')} no number or full reference and ${c.unverifiable === 1 ? 'was' : 'were'} not checked.`);
  return parts.join(' ') + ' A real citation can still fail to support the claim, so read the papers that matter.';
}

// Looks, on the device only, for details that point to a person. Returns the kinds found, never the text.
const PERSON = [
  ['a date of birth', /\b(?:dob|d\.o\.b\.|date of birth|born on)\b/i, true],
  ['a record number', /\b(?:mrn|medical record|patient id|accession)\b\W*(?:(?:number|no|id)\b\W*)?[a-z-]*\d/i, true],
  ['a phone number', /(?:^|[^\d./-])(?:\+?1[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}(?![\d-])/, true],
  ['a social security number', /(?:^|[^\d-])\d{3}-\d{2}-\d{4}(?![\d-])/, true],
  ['a date', /\b\d{1,2}[/.-]\d{1,2}[/.-](?:19|20)?\d{2}\b|\b(?:19|20)\d{2}-\d{1,2}-\d{1,2}\b|\b(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]*\.? \d{1,2},? (?:19|20)\d{2}\b/i, false],
  ['an email address', /[^\s@]+@[^\s@]+\.[a-z]{2,}/i, false],
  ['a name', /\b(?:Mr|Mrs|Ms|Miss)\.? \p{Lu}\p{L}+/u, false],
  ['an age of 90 or over', /\b(?:9\d|1[01]\d)[ -]?(?:years?[ -]old|yo\b|y\/o)/i, false],
];
// In a pasted answer, reference lists are full of dates and authors, so only the plainest signs count.
export function personDetails(text, { answer = false } = {}) {
  const s = answer ? String(text ?? '').replace(/https?:\/\/\S+|\b10\.\d{4,9}\/\S+/gi, ' ') : String(text ?? '');
  return PERSON.filter(([, re, plain]) => (!answer || plain) && re.test(s)).map(([kind]) => kind);
}
// Two capitalised words, or a common first name, beside an age, or a place after it: it may be a person, or it may be
// Oxford knee. The page asks and the person decides; nothing is sent until they do.
const AGE = /\b\d{1,3}(?:[ -]?(?:years?|yrs?)[ -]old|[ -]?(?:yo|y\/o)\b|[ -]?[MF]\b)/i;
const FIRST = /\b(?:james|john|robert|michael|william|david|richard|joseph|thomas|charles|daniel|matthew|anthony|steven|paul|andrew|joshua|kevin|brian|george|edward|ronald|jason|jeffrey|ryan|jacob|gary|nicholas|eric|jonathan|stephen|larry|justin|scott|brandon|benjamin|samuel|patrick|jack|mary|patricia|jennifer|linda|elizabeth|barbara|susan|jessica|sarah|karen|nancy|lisa|margaret|sandra|ashley|emily|kimberly|donna|michelle|carol|amanda|melissa|deborah|stephanie|rebecca|laura|sharon|cynthia|kathleen|amy|angela|anna|maria|jose|juan|carlos|luis)\b/i;
const FIELD = /^(?:total|partial|knee|hip|shoulder|ankle|foot|hand|wrist|elbow|spine|spinal|lumbar|cervical|femoral|femur|tibial?|humeral|radius|distal|proximal|rotator|cuff|tendon|ligament|fracture|repair|replacement|arthroplasty|arthroscop\w*|surgery|reconstruction|osteo\w*|arthritis|anterior|posterior|medial|lateral|meniscal|meniscus|acl|pcl|tka|tha|disease|syndrome|injury|treatment|therapy|physical|failed|revision|chronic|acute|bilateral|left|right|male|female|man|woman|patient|patients|with|and|for|in|of|versus|vs|the|after|trial|review|unicompartmental|oxford|bankart|colles|smith|hill|sachs|achilles|baker|jones|lisfranc|perthes|dupuytren|osgood|schlatter|charcot|ilizarov|latarjet|weber|garden|salter|harris)$/i;
export function mayBePerson(text) {
  const s = String(text ?? ''), age = AGE.exec(s); if (!age) return false;
  const pair = [...s.matchAll(/(?:^|[^\p{L}])(\p{Lu}[\p{Ll}'’-]+)(?= (\p{Lu}[\p{Ll}'’-]+))/gu)].some((m) => !FIELD.test(m[1]) && !FIELD.test(m[2]));
  const place = /^\W*(?:(?:from|in) )?(\p{Lu}\p{Ll}+)/u.exec(s.slice(age.index + age[0].length))?.[1];
  return pair || FIRST.test(s) || Boolean(place && !FIELD.test(place));
}
export function yearProblem(v, now = new Date()) {
  const t = String(v ?? '').trim();
  return t && !(/^\d{4}$/.test(t) && Number(t) >= 1900 && Number(t) <= now.getFullYear()) ? `Type a four-digit year from 1900 to ${now.getFullYear()}, or leave it empty.` : null;
}
