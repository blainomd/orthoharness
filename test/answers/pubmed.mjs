// A small stand-in for PubMed over the saved records in papers.json, so the answer set runs with no network.
// It answers the searches the check makes: a PMID, a DOI, a PMC number, title words, and journal, year, volume and page.
import { readFileSync } from 'node:fs';
export const PAPERS = JSON.parse(readFileSync(new URL('./papers.json', import.meta.url), 'utf8'));
const byId = Object.fromEntries(PAPERS.map((p) => [p.uid, p]));
const id = (p, t) => p.articleids.find((a) => a.idtype === t)?.value;
const words = (t) => ` ${t.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
const FULL = { 'N Engl J Med': 'the new england journal of medicine', 'J Bone Joint Surg Am': 'the journal of bone and joint surgery. american volume', JAMA: 'jama', BMJ: 'bmj', Lancet: 'lancet', 'Osteoarthritis Cartilage': 'osteoarthritis and cartilage', 'J Orthop': 'journal of orthopaedics' };
const journal = (p, t) => { const x = t.toLowerCase(); return [p.source.toLowerCase(), FULL[p.source]].includes(x); };
function search(term) {
  if (/\[ti\]/.test(term)) return PAPERS.filter((p) => term.split(' OR ').some((g) => { const w = [...g.matchAll(/([a-z0-9]+)\[ti\]/g)].map((m) => m[1]); return w.length && w.every((x) => words(p.title).includes(` ${x} `)); }));
  if (/\[doi\]/.test(term)) { const d = [...term.matchAll(/"([^"]+)"\[doi\]/g)].map((m) => m[1].toLowerCase()); return PAPERS.filter((p) => d.includes(id(p, 'doi').toLowerCase())); }
  if (/\[pmcid\]/.test(term)) { const c = [...term.matchAll(/(PMC\d+)\[pmcid\]/g)].map((m) => m[1]); return PAPERS.filter((p) => c.includes(id(p, 'pmc'))); }
  // One group is one place: "J"[ta] ... 2012:2014[dp] AND 368[vi] AND 1675[pg]
  if (/\[vi\]/.test(term)) return PAPERS.filter((p) => term.split(/(?<=\[(?:pg|vi)\]\)) OR (?=\()/).some((g) => {
    const y = /(\d{4}):(\d{4})\[dp\]/.exec(g), year = Number(p.pubdate.slice(0, 4)), pg = /(\w+)\[pg\]/.exec(g)?.[1];
    return [...g.matchAll(/"([^"]+)"\[ta\]/g)].some((m) => journal(p, m[1])) && year >= Number(y[1]) && year <= Number(y[2]) && [...g.matchAll(/([\w-]+)"?\[vi\]/g)].some((m) => m[1] === p.volume) && (!pg || p.pages.split('-')[0] === pg);
  }));
  throw new Error(`the stand-in does not know this search: ${term}`);
}
export async function fetchPapers(u) {
  const url = new URL(u), q = Object.fromEntries(url.searchParams), json = (b) => ({ ok: true, status: 200, json: async () => b });
  if (url.pathname.endsWith('esearch.fcgi')) { const hit = search(q.term); return json({ esearchresult: { count: String(hit.length), idlist: hit.map((p) => p.uid) } }); }
  const ids = q.id.split(',');
  if (url.pathname.endsWith('efetch.fcgi')) return { ok: true, status: 200, text: async () => `<PubmedArticleSet>${ids.filter((i) => byId[i]).map((i) => `<PubmedArticle><PMID>${i}</PMID><ArticleTitle>${byId[i].title}</ArticleTitle>${byId[i].said ? `<AbstractText>${byId[i].said}</AbstractText>` : ''}</PubmedArticle>`).join('')}</PubmedArticleSet>` };
  const result = { uids: ids }; for (const i of ids) result[i] = byId[i] ?? { uid: i, error: 'cannot get document summary' };
  return json({ result });
}
