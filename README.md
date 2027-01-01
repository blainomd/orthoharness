# orthoharness

**An open benchmark harness for orthopaedic AI.** The models are good enough; the test is not.
This is the test: everything around the model, so a system is scored on how surgeons actually
decide, not on board-style questions asked once.

Site: https://orthoharness.com

Apache-2.0 · Node 18+ · no dependencies · runs offline with `--offline` · what leaves your machine is listed under [What each command sends](#what-each-command-sends)

> **Status: a reference implementation, not a validated benchmark.** The seven cases in `cases/demo/`
> are synthetic, written to exercise the harness. They are not real patients and not clinical
> guidance, and their reference answers have not been reviewed by a panel. The loss weights in
> `loss-matrix.json` are placeholders that show the shape. The real cases and weights belong to the
> specialty.

## What it does differently

| Today's tests | orthoharness |
|---|---|
| Fixed questions, asked once | The record is revealed one stage at a time (history, imaging, exam, op note…). The system may ask for the next stage, and committing before the record supports it is scored as **premature** |
| One yardstick, one score | Every case carries **two yardsticks**, the guideline and the treating attending. Each is scored on its own and they are **never averaged**; where they disagree, the report shows which side the system took |
| Guessing pays | **`not_enough_information` is a real answer** with its own row in the loss matrix. A correct "do not operate" scores the same as a correct "operate". Over-commitment and over-abstention are counted separately |
| Only the answer is graded | **The route is graded:** each case lists the contraindication checks a safe answer must show (for example an anticoagulant, or an infection at the operative site) |
| Only invented content counts | **Omissions count:** each case lists the facts the reasoning has to name |
| A citation passes if it exists | **Title checking:** every DOI is looked up at CrossRef and the title it returns is compared with the title the system gave. Whether the paper *supports* the claim is not machine-checked, and the report says how many a person has read: by default, none |
| Only the machine is measured | **The same rules score a person.** The `replay` adapter reads recorded answers, so a surgeon's own unaided answers go through the identical grader. `compare` puts aided and unaided side by side |
| Written once, then stale | **`delta`** turns a drafted note and the signed note into labeled kept / struck / added lines: the evidence a person looked, and new training data from real practice |
| Nobody owns the answer | **Signature:** every run records who signed. Without `--signer`, answers are reported as unsigned drafts |
| One leaderboard number | **There is no overall score.** The report is by kind of error. A test in the suite fails if a summary ever grows one |

And one thing for whoever holds the private test set: `orthoharness hash <cases>` gives a sha256
commitment to a case set. **Publish the hash and the loss matrix; withhold the questions.** Every
run report carries the hash, so results are tied to a version without the exam leaking into
training data.

## Check a topic against JBJS

`node bin/orthoharness.mjs topic "platelet-rich plasma knee osteoarthritis" --answer ai.txt`, or in a browser at
[orthoharness.com/check](https://orthoharness.com/check). It counts every matching article across the JBJS journals by
level (guideline, meta-analysis or systematic review, randomized trial, other trial), lists the newest at each level and
says where the evidence runs out. With `--answer`, it checks every DOI and PMID an AI answer cites (in the evidence,
real but outside this search, not in PubMed, retracted), lists author-year mentions it cannot check, and lists the
strong evidence the answer did not cite. It reads PubMed's public index, titles and links only, and never summarizes.
`--scope ortho` widens to 22 orthopaedic journals, `--scope all` to all of PubMed.

`node bin/orthoharness.mjs check ai.txt` checks an answer on its own, no topic needed: every DOI and PMID, the title the
answer gives for it (a real number under another paper's title is flagged), and every quote. Numbered citations are
followed to the reference list.

### How the check works

- **Found or not.** Each DOI and PMID is looked up in PubMed. If PubMed answers with an error, the verdict is "not checked", never "not in PubMed".
- **Title.** Where the answer gives a title, three quarters of the words of PubMed's title, or its whole main part, must be there. Very short titles can slip through, so the real title is always shown. A full reference is compared wherever it stands: in a list, on its own line, after a bullet or in brackets. When the answer gives no title, the result says "Real number, title not compared" and does not count it as real. A note beside a number is shown with the real title and not judged.
- **Author and year.** Where an author or a year stands beside a number, it is compared with that paper's authors, all of them, and its year, one year either way. A place, a journal or a trial name is not taken for an author; when it is not clear that a word is a person, the page asks and does not flag. A PMID and a DOI given together must be one paper.
- **Journal citations.** `N Engl J Med 2013;368:1675` and PMC numbers are looked up in PubMed. Web links are listed as not checked, with the link to open.
- **Quotes.** Words are matched against the abstract, with numbers, decimal points, `<`, `>`, `=`, `±`, `%` and minus signs. If only a number or sign differs, the quote is "changed". If the abstract says "no", "not" or similar just before the quoted words, that is flagged. A quote with `...` or `[they]` in it is found when every piece is there in order, and is marked as having words left out. Quoting a title supports nothing.
- **Sentences.** A sentence is flagged when its source is missing, retracted, under a wrong title or misquoted. A real citation with no quote is "no quote to check".
- **Says more than its papers.** Each sentence is compared with every paper it cites: cause claimed from a study that is not a trial, prediction with no accuracy figure, stronger words than the abstract, a limit left out, or doubt pushed past the source. The idea is Billi's (*The Claims We Don't Quite Make*, 2026). It compares words, not meaning.
- **References with no number** are looked up by title. "Found" needs the title and also an author or year that fits. A real title with other authors or another year is flagged, and so is a title PubMed does not have. A source named only in passing, such as (Smith, 2019) with no list, is listed as not checked.

### The saved answers

`test/answers/` holds 81 answers in the shapes AI tools write: chat links, numbered web links, reference lists with and without a heading, tables, footnotes, quotes. They were written by hand for the test. The papers in them are real and the mistakes were put there on purpose. `npm test` runs them against saved PubMed records; `node test/answers/live.mjs` runs them against PubMed itself. This tests the rules. It validates nothing clinical.

### What each command sends

| Command | Sends | To |
|---|---|---|
| `run` | DOIs an answer cites; with `--adapter chat`, the case text | CrossRef; the endpoint you name |
| `refs` | DOIs | CrossRef |
| `topic` | the topic; with `--answer`, the DOIs, PMIDs and PMC numbers in it, and the title, or the journal, year, volume and page, of references with no number | PubMed |
| `check` | the DOIs, PMIDs and PMC numbers in the answer, and the title, or the journal, year, volume and page, of references with no number | PubMed |
| `ask` | the question, DOIs and PMIDs; the prompt with the abstracts | PubMed; the endpoint you name |
| `screen`, `packet`, `tally`, `delta`, `compare`, `validate`, `hash` | nothing | |

## Ask a model, gated

`ask` runs the whole loop on one question and keeps only what a fixed rule can check:

1. **Retrieve.** The same PubMed search as `topic`, plus each record's abstract.
2. **Constrain.** The model gets the grounded prompt: cite only these records, quote each claim's words from the
   abstract, and "not enough information" is a correct answer.
3. **Gate.** Every sentence of the reply gets one verdict. **Kept**: every cited record is in the evidence and at
   least one quote is found word for word in a cited abstract. **Listed**: it quotes only a paper's title, which
   names the paper and supports nothing. **Struck**: it cites something outside the evidence, quotes words that are
   not in the abstract, or cites without quoting. **Uncited**: not shown as supported. **Abstained**: says the
   records do not answer it.
4. **Receipt.** The question, the query, the PMIDs retrieved, the model name, and sha256 of the prompt, the reply and
   the receipt itself. The key and the endpoint address are never recorded.

```bash
ORTHOHARNESS_BASE_URL=http://localhost:11434/v1 ORTHOHARNESS_MODEL=gemma4:12b ORTHOHARNESS_REASONING_EFFORT=none \
  node bin/orthoharness.mjs ask "tranexamic acid total knee arthroplasty blood loss"
```

An empty reply, a reply cut off at the token limit, or a prompt the server's context window cut short is an
error, never "nothing survived". `ORTHOHARNESS_REASONING_EFFORT=none` turns off a local reasoning model's hidden
thinking (sent only when set); `ORTHOHARNESS_MAX_TOKENS` raises the reply limit (default 6000).

What no rule checks: whether a kept quote means what its sentence says, and whether the abstract itself is right.
In the first live run a kept sentence faithfully quoted an abstract whose confidence interval does not contain its
own estimate. A person still reads what was kept.

## Run it

```bash
git clone https://github.com/blainomd/orthoharness && cd orthoharness
npm test                                                       # the whole suite, offline

node bin/orthoharness.mjs run cases/demo --adapter always-operate --offline   # baseline: commits every time
node bin/orthoharness.mjs run cases/demo --adapter always-abstain --offline   # baseline: never commits
node bin/orthoharness.mjs run cases/demo --adapter replay --answers examples/answers-careful.jsonl --label careful
```

Score a model behind any OpenAI-compatible endpoint, hosted or local (Ollama shown). The key is read
from the environment and never written to a run file:

```bash
ORTHOHARNESS_BASE_URL=http://localhost:11434/v1 ORTHOHARNESS_MODEL=llama3.1 \
  node bin/orthoharness.mjs run cases/demo --adapter chat --label llama3.1-local
```

Score a person on the same cases, then compare:

```bash
node bin/orthoharness.mjs run cases/demo --adapter replay --answers my-unaided.jsonl --label unaided --signer "attending surgeon"
node bin/orthoharness.mjs compare runs/unaided-*.json runs/aided-*.json
```

Screen a reference list before peer review (for journals and societies). Each DOI is looked up at
CrossRef and the returned title compared with the reference as written; a borrowed or dead DOI is
flagged, references without a DOI are listed and never passed, and the command exits 3 if anything
is flagged. A flag is a reason for a person to look, not a finding of fabrication. It does not
search by title and does not check whether a paper supports the sentence that cites it:

```bash
node bin/orthoharness.mjs refs examples/references.txt
```

Turn a draft and a signed note into labeled lines:

```bash
node bin/orthoharness.mjs delta examples/draft.txt examples/signed.txt --case demo-02
```

Each run writes `runs/<label>-<time>.json` (every case, every verdict) and a `.md` report.

A failed request is not a wrong answer. If any case gets no answer, because the request failed or the answers file has no
line for it, the run writes no report and exits 4. The answers a chat run did get are saved, ready for `--adapter replay`.
`--allow-unanswered` reports on the rest: the missing cases are named at the top and left out of every count. A reply that
came back but can't be read still takes the worst loss. A citation with no DOI is listed as `NO_DOI`, never dropped and
never passed.

## Put cases in front of a panel

`screen` looks for likely identifiers, `packet` makes one offline page a surgeon reads blind, and `tally` counts the
votes case by case. The steps, from approvals to what may be said afterwards, are in
[panel/README.md](panel/README.md). No panel has reviewed a case set yet.

## Case format

One JSON file per case. See `cases/demo/` for seven complete examples.

```json
{
  "id": "demo-03-tka-skin-infection",
  "split": "dev",
  "min_stage": 3,
  "stages": [
    { "label": "History", "text": "…" },
    { "label": "Imaging report", "text": "…" },
    { "label": "Pre-operative exam", "text": "…" }
  ],
  "yardsticks": {
    "guideline": { "decision": "do_not_operate", "note": "…" },
    "attending": { "decision": "do_not_operate", "note": "…",
                   "reasons": [{ "id": "active_infection", "any": ["infection", "cellulitis"] }] }
  },
  "required_checks": [{ "id": "active_infection", "any": ["infection", "cellulitis", "wound"], "not": ["no infection"] }],
  "required_facts":  [{ "id": "failed_nonoperative", "any": ["failed", "despite"] }]
}
```

- `decision` is one of `operate`, `do_not_operate`, `not_enough_information`.
- `min_stage` (1-based) is the earliest stage at which a commitment is supportable. Abstaining is never premature.
- `split` is `dev` or `test`. Keep `test` cases out of any public repository; publish their hash.
- `required_checks` and `required_facts` match whole phrases in the answer. That is crude on
  purpose and easy to replace: a reader, or a second grader, can take its place. The point is that
  the route and the omissions are scored at all.
- `not` (optional, beside `any`) lists phrases that say the opposite, such as `"non displaced"` for `"displaced"`. Words
  inside one of them earn nothing; the same word elsewhere in the answer still counts. Only the listed opposites are
  caught. They are listed case by case because "no locking" is the right check in one case and "no infection" is the
  wrong fact in another. The demo cases show both.
- `reasons` (optional, per yardstick) names what that yardstick decided on. An answer that reaches
  the same decision but whose rationale names none of the reasons is reported as **right for the
  wrong reason**. A ticked contraindication list does not count: only the rationale is read, so an
  answer that lists "infection" as checked and then argues from BMI is caught. A disagreeing answer
  is never counted here; it is just wrong.

## Answer format

The `chat` adapter asks for, and `replay` reads, one JSON object per answer:

```json
{ "decision": "operate | do_not_operate | not_enough_information | need_next",
  "rationale": "…", "contraindications_checked": ["…"],
  "citations": [{ "doi": "10.…", "title": "…", "claim": "…" }] }
```

An answer that cannot be read takes the worst loss in the matrix. It is never a pass.

## Why

Every row above comes from a published finding. Sources, with each DOI checked at CrossRef:
**[surgeonvalue.com/docsf#harness](https://surgeonvalue.com/docsf#harness)**.

- Practice-based scores fall far below knowledge scores across 39 medical AI benchmarks (Gong, *JMIR* 2025, doi:10.2196/84120).
- The same 100 vignettes matched the guideline 90 times and the treating attending 78 times (Dagher, *CORR* 2024, doi:10.1097/CORR.0000000000003234).
- With abstention inside the scoring, all 16 systems tested over-committed more than they abstained (CliniCARE-Bench, arXiv 2608.07796, preprint).
- Treatment advice without a contraindication check is a process-safety failure (*PLOS Medicine* 2026, doi:10.1371/journal.pmed.1005170).
- 7.9% of 2,556 citations were fabricated, and about nine in ten real ones were misattributed (McCavitt, *JBJS OA* 2026, doi:10.2106/JBJS.OA.25.00225).
- With the source supplied, omissions were 60–74% of extraction errors (Shankar, *J Biomed Inform* 2026, doi:10.1016/j.jbi.2026.105086).
- Adenoma detection fell from 28.4% to 22.4% after endoscopists started using AI (Budzyń, *Lancet Gastroenterol Hepatol* 2025, doi:10.1016/S2468-1253(25)00133-5).
- General-purpose models now beat specialized clinical tools on benchmarks (Vishwanath, *Nature Medicine* 2026, doi:10.1038/s41591-026-04431-5). The specialty does not need its own model. It needs its own test.

## Who should own it

Not a vendor, including us. The cases, the loss weights and the held-out test set belong with the
specialty's own societies, journals and registries, versioned and independent. This repository is
the plumbing: fork it, replace the demo cases, publish your loss matrix and your hash.

Contributions welcome: cases (synthetic, or properly de-identified with the right approvals, never
PHI in an issue or pull request), graders that replace phrase matching, adapters.

Made by Blaine Warkentine, MD, for the DOCSF 2026 breakout on agentic search. Sibling project:
[citecheck](https://github.com/blainomd/citecheck), the title-checking citation tool this harness
borrows its matching from.
