# AGENTS.md — orthoharness

> Read `~/Documents/AGENTS.md` first. This file is this repo's own rules.

## What this is
An open benchmark harness for orthopaedic AI (Apache-2.0, Node 18+, no dependencies). A reference implementation, not a validated benchmark: the demo cases in `cases/demo/` are synthetic and the loss weights are placeholders. Never describe a run on the demo cases as clinical validation. Never put patient information in a case, an issue or a pull request.

## Ship path (2026-10-02, used again 2026-10-12)
- `npm test` before every push (`node --test test/*.test.mjs`).
- **A merge to main is the publish (set up 2026-12-22).** `.github/workflows/publish.yml` runs the tests, publishes `site/`, then compares the live site with the commit (`.github/live-check.mjs`). A red run means it is not live. It needs the one-time Google permission for this repository, which only Blaine gives. It does not run the design gate: run that before every push. The by-hand route below still works. The site is `site/` only (index.html, check.html, topic.mjs, llms.txt, robots.txt, sitemap.xml, .well-known/agent.json, and since 2026-11-14 the home-screen install files manifest.webmanifest, sw.js, icon-192/512/maskable-512.png, apple-touch-icon.png; `site/topic.mjs` is a byte copy of `src/topic.mjs`, held by a test; `site/check.html` imports it as `/topic.mjs?v=<first 12 hex of its sha256>`, also held by a test, because browsers cache it for an hour and a new page with an old module is a dead page), served by Firebase Hosting site `orthoharness` in project `solvinghealth` (apex orthoharness.com; Vercel holds the DNS). `gcp-static-deploy.sh` refuses this repo because package.json has scripts. By hand, from the Mac:
  ```
  T=$(mktemp -d /tmp/oh-site.XXXXXX) && git archive HEAD:site | tar -x -C $T && git show HEAD:firebase.hosting.json > $T/firebase.json && cd $T
  firebase deploy --only hosting:orthoharness --project solvinghealth && ~/Documents/firebase-purge-release.sh orthoharness solvinghealth
  ```
  then curl the apex cache-busted (`/?v=…`, `/llms.txt`, `/.well-known/agent.json`) and audit that `/README.md`, `/package.json`, `/src/…` and `/cases/…` are 404 (only the files in `site/` may be served), and that `/check` runs a topic in a browser.
- Hand-offs (2026-12-15): a sibling link after a result carries `data-handoff="<host with dots as _>"` and `data-step="next"`; `site/steps.js` asks this site for the empty `site/s/h-<that name>.txt` on a click (read from the host log by estate-os `crm/logs-count.mjs`). A new sibling link ships with its empty file; `test/handoff.test.mjs` holds both, and holds the first section of `/check` to a heading, one lead of 30 words or fewer and the form, so the Check button stays on the first phone screen.
- Three layers move together: a claim on the page is also in `site/llms.txt` and, when it is a fact an agent would use, in `site/.well-known/agent.json` (bump `updated`).

## What the site does now (checked live 2026-12-21; replaces the 2026-11-14 "door that redirects" note)
The site does its job on its own pages. **Never add back the 301s that sent `/check` to decisionindex.com** (removed 2026-11-20; `redirects` is `[]`, held by a test).
- `/` (since 2026-12-23) is the check itself: the box, a folded topic, Check and Try a sample. Its style, form, limits and script are copied from `site/check.html` by `npm run sync`, between marks in `site/index.html`; `test/home.test.mjs` fails when they differ. Change `check.html` or `src/topic.mjs`, then run `npm run sync`, which also sets the module hash and the Content-Security-Policy. The home keeps the words "Check an orthopaedic AI answer against the published evidence", a `data-step="start"` link to `/check` and the licence offer, which the estate's site checks read. The licence offer (solvinghealth.com/partners#orthoharness, non-exclusive) comes after the job.
- `/check`: a topic, or a pasted AI answer, checked against PubMed in the browser. After a result: a "Done." block with Print or save as PDF, Copy a link to this topic, then the optional sibling links. A sibling link never comes before the result.
- `site/print.js`: the printout keeps only the result (`#out`).
- `site/link.js`: `/check?q=<topic>&scope=jbjs|ortho|all&since=YYYY` fills the form and runs it. Text pasted into the answer box never goes into a link. `llms.txt` and `agent.json` describe the same link form.
- `site/steps.js`: counts start, result and next on this host only. Never what was typed or shown.
- The Content-Security-Policy in `firebase.hosting.json` names each inline script by hash: editing one means a new hash (`npm test` fails until it matches). `connect-src` must keep eutils.ncbi.nlm.nih.gov or the check cannot reach PubMed.
- Fonts (2026-12-23): Inter, JetBrains Mono and Source Serif 4 are served from `site/fonts` through `site/fonts.css`, with their licence in `site/fonts/OFL.txt`. The only other host a page contacts on its own is PubMed; `test/fonts.test.mjs` holds that. Never link an outside font, script, image or style. Browsers keep a font file for a year, so changed bytes need a new file name.
- Older phones (2026-12-31): Safari before 16.4 refuses a whole script that holds a regular-expression lookbehind, so the check never starts there. Write none in anything served; `test/older-phones.test.mjs` holds that.
- Deploy trap: the files go straight into the deploy folder beside `firebase.json`, never in a `site/` subfolder. That mistake made every page a 404 for four minutes on 2026-11-20. Check `/` and `/check` for a 200 right after each release.
- decisionindex.com/ortho runs the same check as part of its own set.
- Do not add features on a guess: under 20 views a week the counts say nothing.

## Sourcing rule (the Luks and DOCSF digests, 10/3 and 10/12)
Every number on the site names its source (study or report, year). A conference presentation or a recap may be attributed as such, in words, with "not yet published"; its numbers stay out of the site until the paper exists. Cite the study, never the blog or the post. No "free", no price, no "validated", no "accurate to N".

## Stage vocabulary (Farrow et al., Bone Joint Res 2024, the CPI-AI framework; 10/12)
Name the stage, never past it. This harness is Stage 1 tooling (synthetic demo cases, placeholder weights) with the Stage 2a discipline built in (a separate case set, per-group reporting). A tool that has not run against an external, real case set does not describe itself past Stage 1, and nothing here claims Stage 2b (prospective, silent reading), Stage 3 (a trial) or Stage 4 (drift surveillance). The "stated case mix" line on the page is the operating boundary: the harness reports where a run applies and where it does not, and credits "not enough information" over a fluent fill (Drazen and Haug, NEJM AI 2026, on synthesis framing).

## Panel review (2026-12-21)
`panel/README.md` is the path for the first ten real cases; code in `src/panel.mjs`, reviewer page in `panel/reviewer.html` (not part of `site/`, never deployed). Real cases, reviewer files and packets stay out of this public repo; `test/panel.test.mjs` fails if a tracked case is not marked synthetic. A tally is a count, never a validation.

## The check page, answer first (2026-12-21)
`/check` is served here (no redirect). The pasted answer is the first field and the first result; the topic is optional and never prefilled. A real PMID or DOI under another paper's title is `WRONG_TITLE`; `[1]` is followed to its entry only under a References-type heading. decisionindex.com/ortho (repo blainomd/decisionindex.com) serves a byte copy of `src/topic.mjs` as `ortho-topic.mjs` and the same page script: change the check here first, then copy it there. That site's tests refuse ranking words in any served file, so keep them out of this module.
Since 2026-12-22 the result comes from `answerView()` in `src/topic.mjs` as plain rows (tone `bad`, `ok` or `none`), so tests read the result itself. Nothing is green unless it was compared: no abstract, a retracted paper or a PubMed error never earns `ok`. An error body from PubMed is `NOT_CHECKED`, never `NOT_IN_PUBMED`. Quotes are compared with their numbers and signs (`quoteMatch`). `strict` is for the `ask` loop only. New topic links use `/check#q=`; old `?q=` links still work. The topic box is looked at in the browser before anything is sent (`personDetails`, `yearProblem`).
Since 2026-12-23 a reference with no number is looked up by title (`byTitle`): `TITLE_FOUND` needs the title and a fitting author or year, `TITLE_OTHER` is a real title with other authors or year, `TITLE_NOT_FOUND` is a title PubMed does not have. Only the title is sent, never the sentence or the authors, and a test holds that. If what is sent changes, the line under the form, llms.txt and the README table change with it.

Later on 2026-12-23: `OTHER_WORK` is a real number beside another author or year, or a PMID and a DOI of two papers (`otherWork`). Only a full reference states a title; a note is neutral (`statedNotes`). A journal, year, volume and page, or a PMC number, is looked up (`byPlace`); "not there" is said only after PubMed was asked for that one alone, because a batch can hide a match. Web links are listed, never sent. Quotes are tied to their place in the text (`at`), not to their words. The strict `ask` loop does not look places up.

Titles in every form (2027-01-01): until now only a numbered or headed reference had its title compared, so that a numbered claim was never mistaken for one; a false title anywhere else passed as real. `inlineRefs` now reads a full reference on its own line, after a bullet or in brackets, and asks for authors, a title and a journal with a year before it judges. `c.compared` says whether a title was compared. A real number without one is tone `num`, "Real number, title not compared", and is never counted in "is real". A `WRONG_TITLE` row carries `compare`, the two titles side by side.

Saved answers (2026-12-23): `test/answers/answers.mjs` names, for each answer, which group every source must land in. When a new shape fails on the live page, add it there first, see it fail, then change the rule. Run `node test/answers/live.mjs` before a release that changes a rule. Written by hand; never paste a real person's answer in.

## Record (carried over from the Mac chat, 2026-12-21; this cloud chat is now the site's only row)
- This repository is public. Keep this record, issues and pull requests to what anyone may read: no private plans, contacts, visitor counts or patient information.
- The site's one job: check an orthopaedic topic, or an AI answer, against PubMed, in the browser. A made-up article number is flagged, never passed.
- The benchmark's biggest gap is real cases. The seven demo cases are synthetic, so a score on them says nothing about clinical quality. The next real step is ten de-identified cases read by a panel of surgeons (`panel/README.md`). None has been collected yet.
- 2026-12-15 the whole form and the Check button were moved onto the first phone screen; the button had sat well below it. Keep the lead short.
- 2026-12-21 the panel kit was added: reviewers answer blind and the tool counts the votes. A count is not a validation.
- 2026-12-22 merged, pull request #3: the check page shows the answer first, catches wrong titles and follows numbered references.
- Since 2026-12-22 a merge to main publishes the site (see Ship path). Look at the live page after the run turns green.
- The live check covers five things: the home leads to the check, real journal articles come back from PubMed, a made-up article number is flagged, the form fits a phone, and each sibling link is counted.
