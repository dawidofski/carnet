# 🚦 Mi Carnet

A personal learning game for passing the Spanish **DGT Permiso B** theory exam
*while actually learning Spanish* — built around real DGT material.

No build step. No npm. No bundler. No backend. No API keys. Push it to GitHub,
switch on Pages, open the URL, start learning.

---

## Put it online (5 minutes)

1. Create a new **empty** repository on GitHub.
2. In this folder:

```bash
git init -b main && git add . && git commit -m "Mi Carnet"
```

3. Connect it and push (replace with your own repo):

```bash
git remote add origin https://github.com/YOUR-USER/mi-carnet.git && git push -u origin main
```

4. On GitHub: **Settings → Pages → Source: Deploy from a branch → `main` / `/ (root)` → Save**.
5. Wait about a minute, then open `https://YOUR-USER.github.io/mi-carnet/`.

On your phone, use *Add to Home Screen*. After the first load it works fully offline.

> `.gitignore` deliberately excludes the source PDFs. `carnetb.pdf` is 138 MB and
> GitHub rejects any file over 100 MB — the push would fail. The app does not need
> them; everything has already been extracted into `app/data/`.

### Running it locally

```bash
python -m http.server 8123
```

Then open `http://localhost:8123`. It must be served over http — opening
`index.html` as a `file://` URL will not work, because the app uses ES modules.

---

## What is inside

| | |
|---|---|
| **324** vocabulary entries | your own 297-word list, corrected, plus DGT's own definitions |
| **222** exam-fact sentences | every word tappable for its meaning |
| **796** official DGT questions in use | from `revista.dgt.es` (issues 224–279) plus the nº240 supplement, with verified answers and photos (6 more are quarantined as out of date) |
| **508** practice questions | generated from the manuals, each citing its source |
| **2,927** real exam questions | authentic wording, used for comprehension training |
| **648** example sentences | two per word, each with English, for context, gap and sentence exercises |
| **4,576** dictionary entries | every word form in the app is tappable: 610 hand-curated, the rest bulk-glossed (`tools/lexicon_extra.json`) |
| **1,354** translated questions | full English for each question and each answer, shown on demand (`tools/question_translations.json`) |
| **13** grammar structures | ranked by how often they actually appear |
| **18** topics | the official DGT *Lectura Fácil* syllabus |

Every item carries its source. Questions are labelled **Oficial DGT**,
**Práctica** or **Comprensión**, and the exam simulator draws **only** from the
official pool — enforced in code, not by convention.

The official questions span 2014–2026, and Spanish law changed in May 2021,
March 2022 and January 2026. `tools/rule_currency.py` flags every question that
touches a changed rule; each one is then judged by hand and the verdict recorded
in `tools/rule_verdicts.json`. Anything that would teach a dead rule is
quarantined at load time and can never reach a lesson or the exam.

---

## The idea

You don't fail the Spanish theory exam because you don't know the rules. You fail
because you can't read the question fast enough to know *which* rule it's asking
about.

Measured across 6,358 real exam sentences: **39% depend on just three grammar
structures** — *debe*, *puede*, and the subjunctive after *que*. And the most
common way an answer flips from right to wrong is the exception marker
**salvo / excepto**.

So the app does something Anki can't:

> **Every wrong answer is classified as a *Spanish* failure or a *theory* failure,
> and the two are fixed differently.**

Misread *salvo*? You get a *salvo* drill, and the driving question comes back
later. Didn't know the 1.5 m rule? You get the rule, then a *different* question
testing the same thing.

The dashboard tells you the one number that matters:
*"62% of your mistakes this week were Spanish, not driving."*

### Setting a date

Pick the day you want the licence by, and three real things change — it is not
a countdown badge:

1. **Scheduling horizon.** FSRS optimises for long-term retention and will push
   a well-known card months out. With an exam booked, that card would never be
   seen again before the test. Intervals are capped to land before the date.
2. **Unlocking.** The sequential "60% of the previous topic" gate is fine with
   unlimited time and harmful with a deadline — it can leave a heavy topic
   locked on exam day. With a date the path opens on schedule; inside a month
   it opens completely.
3. **The daily mix.** Closer to the exam, breadth of real official questions
   beats depth on vocabulary, and in the final week nothing new is introduced —
   only review, the things you keep getting wrong, and official questions.

The app also tells you honestly whether the date is realistic: *"Para ver todas
las preguntas harían falta 70 al día. Es mucho."*

### Made to be easy to come back to

- **One button.** *Hoy* opens on Empezar / Continuar. A session is saved after every step, so closing the app only pauses it.
- **Two minutes count.** The short session keeps the streak. A missed day uses a freeze (start with one, earn one every 7 days, two at most).
- **A backlog never stops new words.** It only slows them to two a day.
- **Mis fallos / Guardadas.** Everything answered wrong last time, and bookmarked questions.
- **The exam behaves like an exam.** No feedback until the end, blanks count as wrong, it closes itself at 00:00, and leaving early records nothing.
- **Why.** Every official question explains its answer in simple Spanish and English (`tools/question_review.json`, which also lists questions removed as outdated or duplicate). Points about RD 518/2026 rest mostly on secondary sources.
- **Reminder.** A repeating calendar event; the app has no server, so it cannot send notifications.

### Learning words: no test right after the answer

A new word is never tested on the screen after its introduction. The planner
(`arrange()` in `app/lib/session.js`) puts at least 3 other exercises, covering
at least 2 other words, between a word's introduction and its first test. A
test that cannot be spaced that way is dropped for today: the word's card is
already due ten minutes later, so it comes back in the next session instead.
Lessons start with words met before (due ones, then the ones that keep going
wrong), and new words are introduced in between.

Each word is tested in a format that matches how well that ability is known,
and the format rotates so answers can't be learnt by position:

| | first test | still shaky | holding for days | holding for a week+ |
|---|---|---|---|---|
| **Spanish → English** | multiple choice | + word in context | + type the English | + whole-sentence meaning |
| **English → Spanish** | multiple choice | + fill the gap (choice) | type the Spanish, build the sentence | + fill the gap (typed) |
| **In context** | word in context | + gap, plain-Spanish definition | + sentence meaning | + typed gap |

English → Spanish starts as soon as Spanish → English has been passed once, so
both directions are always practised. A wrong answer is re-asked later in the
same session in a *different* format (never immediately), and FSRS brings it
back within minutes; correct answers push the next review further out.

Typed answers ignore case, punctuation and a leading article. Missing accents
count as right, with the correct spelling shown; one slip in a long word counts
as right-but-hard. For typed English, any listed sense is accepted, and
"Mi respuesta era correcta" fixes a synonym the checker didn't know.

Every Spanish text has English: each word has two example sentences with
translations (`tools/term_examples.json`), and the exam-fact sentences,
comprehension items, topics and grammar notes are all translated. A
translation is only shown before answering when it doesn't give the answer
away; after answering, the feedback always shows the answer with its English.

### Five abilities per word

A word is not "known" because you recognised a translation. Each term carries
five independent FSRS schedules — **recognise, understand in context, produce,
hear, use under exam pressure** — and only counts as mastered when all five are
stable for 21 days.

---

## Layout

```
index.html              shell + import map (no bundler)
app/
  main.js               bootstrap, router
  style.css             design system, light + dark
  lib/
    fsrs.js             FSRS-5, implemented here, no dependency
    db.js               Dexie schema, seeding, export/import
    content.js          in-memory indexes, tap-to-translate lookup
    session.js          exercise builders, daily planner, exam builder
    classify.js         the Spanish-vs-theory error classifier
    speech.js           es-ES text to speech
  ui/                   path, player, home, vocab, stats, exam, settings
  data/                 generated content (committed)
  vendor/               Preact, htm, Dexie — vendored, no CDN
media/dgt/              789 official question photos (WebP, 6 MB)
tools/                  the extraction and build pipeline
sw.js                   offline service worker
```

## The Android app

`android/` is the same app as an installed one (`app.micarnet`): a small Kotlin web view that carries the web files inside
and has no network permission. It shares study figures with other apps on the phone, see
[docs/reading-from-another-app.md](docs/reading-from-another-app.md). It keeps its own progress; a backup file from
*Ajustes → Copia de seguridad* brings it over from the browser.

```bash
node tests/native.mjs                          # the web side, with a stand-in for Android
gradle -p android :app:testDebugUnitTest       # the provider
SIGNING_STORE=/path/to/mi-carnet.jks SIGNING_PASSWORD=... gradle -p android :app:assembleRelease
```

The signing key (alias `mi-carnet`) is not in this repository and must never be: Android only updates an app signed with
the same key. `.github/workflows/android.yml` tries every build on Android 14 and 16. On `main` it also publishes a signed
one, once the secrets `ANDROID_KEYSTORE` (the key file in base64) and `ANDROID_KEYSTORE_PASSWORD` are set.

## Rebuilding the content

Only needed if you change the sources or the authoring files in `tools/`.
Requires the original PDFs in this folder.

```bash
python -I tools/build_content.py
```

Bump `VERSION` in `sw.js` when you deploy changes, so browsers pick them up.

---

## Your data

Everything lives in **IndexedDB in your browser**. Nothing is uploaded; there is
no account and no server.

That also means: clearing site data, using a private window, or switching phones
loses it. **Settings → Download a copy** gives you a JSON backup, and restoring
shows you a diff before it writes anything, keeps a snapshot, and can be undone.

---

## Sources

- **Manual del Permiso B en Lectura Fácil** — DGT, 2023 (the syllabus spine)
- **Manual II, Cuestiones de Seguridad Vial** — DGT, 2025 (glossary and depth)
- **Revista Tráfico y Seguridad Vial, tests** — DGT, issues 224–279 (the official questions)
- **Suplemento Especial Test nº240** — DGT, 2017, questions selected by the Subdirección Adjunta de Conocimiento Vial (49 of its 50; one needs a photo that could not be paired reliably)
- **Resumen DGT Permiso B, 222 frases** — practicatest.com, 2026 edition
- Personal vocabulary list and an Anki deck of real exam wording

`EXAMEN-TEORICO-POWER-POINT-1.pdf` was **excluded**: it is Argentinian
(*colectivo*, *patente*, *contramano*), its rules differ from Spanish law, and it
has no answer key. See `ANALYSIS-PHASE1.md` §7.

Not affiliated with or endorsed by the DGT. Official questions are reproduced
from DGT's own freely published tests for personal study.
