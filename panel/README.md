# The ten-case panel review

The demo cases are made up. This is how ten real ones get in front of a panel of surgeons. Until that is done, and
for some time after, this stays a reference implementation: ten cases show whether the method works, not that the
benchmark is valid.

**Real cases never go in this repository, an issue or a pull request.** Keep them in a private place your
institution approves. `cases/private/` is ignored by git as a backstop, not as a place to store them.

## Before any case is written

1. Ask the institution that holds the records whether this needs ethics board review or a waiver. Get the answer in writing.
2. Agree how cases are de-identified: HIPAA Safe Harbor or expert determination (45 CFR 164.514(b)).
3. Name three or more reviewing surgeons, none of whom treated the patients or wrote the cases. Give each a code, such as R1.

## Choose ten

Proposed, for the panel to change. A case can fill more than one line.

- at least three where the treating surgeon operated, and three where they did not
- at least two where the record is honestly not enough
- at least two where the guideline and the treating surgeon differ
- at least two with a contraindication that appears late in the record
- more than one joint, and a mix of age and sex

Write down the mix you got. A result applies to that mix and nothing wider.

## Run it

```bash
cp panel/case-template.json <private folder>/case-01.json      # one per case, then fill it in
node bin/orthoharness.mjs validate <private folder>            # is the format right
node bin/orthoharness.mjs screen <private folder>              # likely identifiers; exits 3 if any
node bin/orthoharness.mjs hash <private folder>                # publish this before anyone answers
node bin/orthoharness.mjs packet <private folder> --out review.html
```

`screen` looks for patterns such as dates, phone numbers and titled names. It misses plain names, rare conditions and
unusual stories. **A clean screen is not de-identification; a person still reads every case.** `packet` refuses a real
case that has not been checked by a person, has no approval recorded, or is flagged by the screen.

Send `review.html` to each reviewer by a route your institution approves. It holds the case text and none of the
reference answers, case names or notes. It works offline and sends nothing. The reviewer saves one file and sends it back.

```bash
node bin/orthoharness.mjs tally <private folder> review-R1.json review-R2.json review-R3.json --out runs/panel
```

The tally counts votes for each case, keeps the guideline and the treating surgeon's answers apart, and lists what to
fix. It never changes a recorded answer. It also writes each reviewer's answers in the `replay` format, so a surgeon is
scored by the same rules as a model.

## What may be said afterwards

"Ten de-identified cases were read by N surgeons; they agreed on X." Give the case mix and the hash. Not "validated",
not "accurate". The free text reviewers write stays private too.

To try it on the demo cases: `node bin/orthoharness.mjs packet cases/demo --out runs/practice.html`.
