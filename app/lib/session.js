import { C, termsOf, sentencesOf, officialOf, practiceOf, seededShuffle, pick, distractorsFor, nrm } from "./content.js";
import { englishSenses } from "./answer.js";
import { db, reviewKey, getSettings, savedQuestions, todayKey } from "./db.js";
import { maturity, dueInDays } from "./fsrs.js";
import { isAvailable as speechAvailable } from "./speech.js";
import { mixFor, unlockTarget } from "./goal.js";

/** Listening exercises are pointless without a Spanish voice on the device. */
const canListen = () => speechAvailable();

/* Typical seconds per exercise, used to fill a time budget. */
export const COST = {
  "term-intro": 8, mcq: 10, "type-in": 16, chunk: 20, order: 25, gap: 14,
  "listen-pick": 14, "listen-type": 26, question: 22, comprehension: 20,
  "grammar-pair": 18, "term-match": 30, context: 14, "sent-mcq": 16,
};

const ab = (itemType, itemId, ability) => ({ itemType, itemId, ability });

/* ------------------------------------------------------------ exercises */

export function exTermIntro(term) {
  return { type: "term-intro", id: `ti-${term.id}`, term, wordKey: term.id, review: null, cost: COST["term-intro"] };
}

/* Every vocabulary exercise carries:
     wordKey   — the term it is about, so the arranger can space it
     fmt       — its format, so the arranger can vary formats
     reveal    — what the feedback shows afterwards (always with English)
   and never shows, before answering, a translation that is the answer. */

const exSent = (term, i) => term.ex?.[i] || null;
const firstSense = (term) => englishSenses(term.en)[0] || term.en;

/** A · C — Spanish word, pick the English meaning. */
export function exRecognition(term, seed) {
  if (!term.en) return exSimpleGloss(term, seed);
  const opts = seededShuffle([term.en, ...distractorsFor(term, "en", 3, seed)], seed + "r");
  return {
    type: "mcq", fmt: "mcq-es-en", id: `rec-${term.id}`, kind: "recognition",
    prompt: term.es, speak: term.head, options: opts, answer: opts.indexOf(term.en),
    term, wordKey: term.id, review: ab("term", term.id, "recognition"), cost: COST.mcq,
    reveal: revealTerm(term), src: term.src,
  };
}

/** C (reverse) — English meaning, pick the Spanish word. */
export function exRecognitionReverse(term, seed) {
  if (!term.en) return null;
  const opts = seededShuffle([term.head, ...distractorsFor(term, "head", 3, seed)], seed + "rv");
  return {
    type: "mcq", fmt: "mcq-en-es", id: `rrv-${term.id}`, kind: "production",
    prompt: term.en, promptLang: "en", options: opts, answer: opts.indexOf(term.head),
    term, wordKey: term.id, review: ab("term", term.id, "production"), cost: COST.mcq,
    reveal: revealTerm(term), src: term.src,
  };
}

/** A (typed) — Spanish word, type the English. */
export function exTypeEnglish(term) {
  if (!term.en) return null;
  return {
    type: "type-in", fmt: "type-es-en", id: `ten-${term.id}`, kind: "recognition",
    prompt: term.es, speak: term.head, lang: "en",
    answer: firstSense(term), accept: [term.en, ...englishSenses(term.en)],
    allowOverride: true,
    term, wordKey: term.id, review: ab("term", term.id, "recognition"), cost: COST["type-in"],
    reveal: revealTerm(term), src: term.src,
  };
}

/** B — English word, type the Spanish. */
export function exProduction(term) {
  if (!term.en) return null;
  return {
    type: "type-in", fmt: "type-en-es", id: `pro-${term.id}`, kind: "production",
    prompt: term.en, promptLang: "en", lang: "es",
    answer: term.head, accept: [term.head, term.es],
    term, wordKey: term.id, review: ab("term", term.id, "production"), cost: COST["type-in"],
    reveal: revealTerm(term), src: term.src,
  };
}

export function exSimpleGloss(term, seed) {
  const pool = C.terms.filter((t) => t.simple && t.id !== term.id && t.topic === term.topic);
  if (!term.simple || pool.length < 3) return null;
  const others = pick(pool, 3, seed + term.id);
  const rows = [term, ...others];
  const order = seededShuffle(rows.map((_, k) => k), seed + "g");
  const opts = order.map((k) => rows[k].simple);
  return {
    type: "mcq", fmt: "mcq-gloss", id: `glo-${term.id}`, kind: "comprehension",
    prompt: term.es, speak: term.head, sub: "¿Qué significa, en español sencillo?",
    subEn: "Which plain-Spanish definition matches?",
    options: opts, answer: opts.indexOf(term.simple),
    // The definitions are Spanish to read; their English is fair to show,
    // because knowing which one is right still means knowing the word.
    optionsEn: order.map((k) => rows[k].simpleEn || null),
    term, wordKey: term.id, review: ab("term", term.id, "comprehension"), cost: COST.mcq,
    reveal: revealTerm(term), src: term.src,
  };
}

/** F — the word inside a sentence: what does it mean here? */
export function exContext(term, seed, which = 1) {
  const ex = exSent(term, which) || exSent(term, 0);
  if (!ex || !term.en) return null;
  const opts = seededShuffle([term.en, ...distractorsFor(term, "en", 3, seed + "cx")], seed + "cx");
  return {
    type: "mcq", fmt: "context", id: `ctx-${term.id}-${which}`, kind: "comprehension",
    context: { es: ex.es, form: ex.form },
    prompt: `¿Qué significa «${ex.form}» en esta frase?`,
    promptEn: `What does «${ex.form}» mean in this sentence?`,
    options: opts, answer: opts.indexOf(term.en),
    term, wordKey: term.id, review: ab("term", term.id, "comprehension"), cost: COST.context,
    reveal: { es: ex.es, en: ex.en, word: `${term.es} = ${term.en}` }, src: term.src,
  };
}

/** D — the word is missing from a sentence. Choice early on, typed later. */
export function exGapTerm(term, seed, typed = false, which = 0) {
  const ex = exSent(term, which) || exSent(term, 0);
  if (!ex) return null;
  const blankEs = ex.es.replace(ex.form, "_____");
  const base = {
    id: `gpt-${term.id}-${which}-${typed ? "t" : "c"}`, kind: "production",
    blankEs, enLine: ex.en,
    term, wordKey: term.id, review: ab("term", term.id, "production"),
    reveal: { es: ex.es, en: ex.en, word: `${term.es} = ${term.en || ""}` }, src: term.src,
  };
  if (typed) {
    return {
      ...base, type: "type-in", fmt: "gap-typed", lang: "es", cost: COST["type-in"],
      prompt: "Completa la frase", promptEn: "Complete the sentence",
      answer: ex.form, accept: [ex.form], dictForm: term.head,
    };
  }
  const pool = C.terms.filter((t) => t.id !== term.id && t.head && t.pos === term.pos &&
    nrm(t.head) !== nrm(ex.form) && t.head.split(" ").length === ex.form.split(" ").length);
  const same = pool.filter((t) => t.topic === term.topic);
  const picks = pick(same.length >= 3 ? same : pool, 3, seed + term.id + "gp").map((t) => t.head);
  if (picks.length < 3) return null;
  const opts = seededShuffle([ex.form, ...picks], seed + "gpo");
  return {
    ...base, type: "gap", fmt: "gap-choice", cost: COST.gap,
    sentence: { es: ex.es, en: ex.en }, blank: ex.form, options: opts, answer: opts.indexOf(ex.form),
  };
}

/** E — a sentence: Spanish → pick the English, or English → build the Spanish. */
export function exSentenceMeaning(term, seed, which = 0) {
  const ex = exSent(term, which);
  if (!ex) return null;
  const pool = C.terms.filter((t) => t.id !== term.id && exSent(t, which))
    .map((t) => exSent(t, which).en);
  const near = C.terms.filter((t) => t.id !== term.id && t.topic === term.topic && exSent(t, which))
    .map((t) => exSent(t, which).en);
  const wrong = pick(near.length >= 3 ? near : pool, 3, seed + term.id + "se");
  const opts = seededShuffle([ex.en, ...wrong], seed + "seo");
  return {
    type: "mcq", fmt: "sent-es-en", id: `sme-${term.id}-${which}`, kind: "comprehension",
    sentenceEs: ex.es, prompt: ex.es, speak: ex.es, options: opts, answer: opts.indexOf(ex.en),
    term, wordKey: term.id, review: ab("term", term.id, "comprehension"), cost: COST["sent-mcq"],
    reveal: { es: ex.es, en: ex.en }, src: term.src,
  };
}

export function exSentenceBuild(term, seed, which = 0) {
  const ex = exSent(term, which);
  if (!ex) return null;
  const words = ex.es.replace(/\s+/g, " ").trim().split(" ");
  return {
    type: "order", fmt: "sent-en-es", id: `sbd-${term.id}-${which}`, kind: "production",
    sentence: { es: ex.es, en: ex.en }, promptEn: ex.en, words,
    shuffled: seededShuffle(words, seed + term.id + "sb"),
    term, wordKey: term.id, review: ab("term", term.id, "production"), cost: COST.order,
    reveal: { es: ex.es, en: ex.en },
  };
}

export function revealTerm(term) {
  const ex = exSent(term, 0);
  return {
    word: `${term.es} = ${term.en || term.simple || ""}`,
    es: ex?.es || null, en: ex?.en || null,
  };
}

/* ------------------------------------------------- choosing the format */

/**
 * How far along a single ability is, from its FSRS card:
 *   0 never tested · 1 tested once or still shaky · 2 holding for days · 3 holding for a week+
 * Harder formats (typing, building sentences) only appear once the easier
 * ones have been passed, so beginner words are never thrown in at the deep end.
 */
export function stageOf(card) {
  if (!card || !card.reps) return 0;
  const s = card.stability || 0;
  if (card.reps < 2 || s < 1.5 || card.state === "relearning") return 1;
  if (s < 6) return 2;
  return 3;
}

const FORMATS = {
  recognition: [
    ["mcq-es-en"],
    ["mcq-es-en", "context"],
    ["type-es-en", "context", "mcq-es-en"],
    ["type-es-en", "context", "sent-es-en"],
  ],
  production: [
    ["mcq-en-es"],
    ["mcq-en-es", "gap-choice"],
    ["type-en-es", "gap-choice", "sent-en-es"],
    ["type-en-es", "gap-typed", "sent-en-es"],
  ],
  comprehension: [
    ["context"],
    ["context", "gap-choice", "mcq-gloss"],
    ["sent-es-en", "context", "mcq-gloss"],
    ["sent-es-en", "context", "gap-typed"],
  ],
};

function build(fmt, term, seed, stage) {
  const which = stage >= 3 ? 1 : 0;   // the longer example sentence once the word is solid
  switch (fmt) {
    case "mcq-es-en": return exRecognition(term, seed);
    case "mcq-en-es": return exRecognitionReverse(term, seed);
    case "type-es-en": return exTypeEnglish(term);
    case "type-en-es": return exProduction(term);
    case "mcq-gloss": return exSimpleGloss(term, seed);
    // The intro screen shows sentence 0, so context questions use the other
    // sentence: the learner meets the word in a sentence they have not seen.
    case "context": return exContext(term, seed, 1);
    case "gap-choice": return exGapTerm(term, seed, false, which);
    case "gap-typed": return exGapTerm(term, seed, true, which);
    case "sent-es-en": return exSentenceMeaning(term, seed, which);
    case "sent-en-es": return exSentenceBuild(term, seed, which);
  }
  return null;
}

const hash = (s) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
};

/**
 * The exercise for one ability of one term, in a format suited to how well
 * that ability is known. Formats rotate with the seed; `avoid` skips one
 * (used when re-asking after a mistake, so the retry is not the same screen).
 */
export function termExercise(term, ability, card, seed, avoid = null) {
  const stage = stageOf(card);
  const list = FORMATS[ability]?.[stage];
  if (!list) return null;
  const start = hash(`${seed}|${term.id}|${ability}`) % list.length;
  const order = [...list.slice(start), ...list.slice(0, start)];
  const tries = avoid ? [...order.filter((f) => f !== avoid), avoid] : order;
  for (const f of tries) {
    const e = build(f, term, seed, stage);
    // Always grade the ability that was asked for. A gap exercise can stand in
    // for "comprehension"; grading "production" instead left the due card due.
    if (e) return { ...e, stage, kind: ability, review: ab("term", term.id, ability) };
  }
  // Fallbacks so every ability can always be tested somehow.
  return ability === "production" ? exRecognitionReverse(term, seed) || exRecognition(term, seed)
    : exRecognition(term, seed);
}

export function exListenTerm(term, seed) {
  const opts = seededShuffle(
    [term.head, ...distractorsFor(term, "head", 3, seed)], seed + "l"
  );
  return {
    type: "listen-pick", id: `lis-${term.id}`, kind: "listening",
    speak: term.head, prompt: "¿Qué palabra has oído?",
    options: opts, answer: opts.indexOf(term.head),
    term, wordKey: term.id, fmt: "listen", review: ab("term", term.id, "listening"), cost: COST["listen-pick"],
    reveal: revealTerm(term), src: term.src,
  };
}

export function exChunk(sentence) {
  return {
    type: "chunk", fmt: "chunk", id: `chk-${sentence.id}`, kind: "comprehension",
    sentence, review: ab("sentence", sentence.id, "comprehension"), cost: COST.chunk,
    src: sentence.src,
  };
}

export function exOrder(sentence, seed) {
  const words = sentence.es.replace(/\s+/g, " ").trim().split(" ");
  if (words.length > 16) return exGapFromSentence(sentence, seed);
  return {
    type: "order", id: `ord-${sentence.id}`, kind: "production",
    sentence, words, promptEn: sentence.en || null, reveal: { es: sentence.es, en: sentence.en }, shuffled: seededShuffle(words, seed + sentence.id),
    review: ab("sentence", sentence.id, "production"), cost: COST.order, src: sentence.src,
  };
}

export function exGapFromSentence(sentence, seed) {
  const cand = (sentence.chunks || []).filter(
    (c) => c.g && c.t.length > 4 && /^[a-záéíóúüñ]+$/i.test(c.t)
  );
  if (!cand.length) return exChunk(sentence);
  const target = pick(cand, 1, seed + sentence.id)[0];
  const pool = (C.termsByTopic.get(sentence.topic) || C.terms)
    .map((t) => t.head).filter((h) => h && !h.includes(" ") && nrm(h) !== nrm(target.t));
  const opts = seededShuffle([target.t, ...pick([...new Set(pool)], 3, seed + target.t)], seed + "x");
  return {
    type: "gap", id: `gap-${sentence.id}-${nrm(target.t)}`, kind: "comprehension",
    sentence, blank: target.t, options: opts, answer: opts.indexOf(target.t), enLine: sentence.en || null,
    reveal: { es: sentence.es, en: sentence.en, word: target.g?.en ? `${target.t} = ${target.g.en}` : null },
    review: ab("sentence", sentence.id, "comprehension"), cost: COST.gap,
    explain: target.g?.note || target.g?.en, src: sentence.src,
  };
}

export function exListenSentence(sentence) {
  return {
    type: "listen-type", id: `lst-${sentence.id}`, kind: "listening",
    sentence, speak: sentence.es, reveal: { es: sentence.es, en: sentence.en },
    review: ab("sentence", sentence.id, "listening"), cost: COST["listen-type"], src: sentence.src,
  };
}

export function exQuestion(q) {
  return {
    type: "question", id: `q-${q.id}`, kind: "contextual", question: q,
    review: ab("question", q.id, "contextual"), cost: COST.question,
    src: q.src, origin: q.origin,
  };
}

export function exComprehension(item, seed) {
  // Show a real exam question and ask what it is about — no answer needed.
  const topics = C.topics.map((t) => t.title);
  const right = C.topics.find((t) => t.n === item.topic)?.title;
  if (!right) return null;
  const opts = seededShuffle(
    [right, ...pick(topics.filter((t) => t !== right), 3, seed + item.id)], seed + "c"
  );
  return {
    type: "comprehension", id: `cmp-${item.id}`, kind: "comprehension",
    item, prompt: item.q, sub: "¿De qué trata esta pregunta de examen?",
    options: opts, answer: opts.indexOf(right), fmt: "comprehension",
    optionsEn: opts.map((o) => C.topics.find((t) => t.title === o)?.titleEn || null),
    reveal: { es: null, en: item.en || null },
    review: ab("comprehension", item.id, "comprehension"), cost: COST.comprehension,
    src: "Pregunta real de examen (mazo Carnet.B)",
  };
}

export function exGrammarPair(g, seed) {
  const pool = (g.sentences || []).filter((s) => s);
  if (pool.length < 1) return null;
  const s = pick(pool, 1, seed + g.id)[0];
  const marker = (g.markers || []).find((m) => nrm(s.es).includes(nrm(m))) || g.markers?.[0];
  return {
    type: "grammar-pair", fmt: "grammar", id: `gr-${g.id}-${s.id}`, kind: "comprehension",
    reveal: { es: s.es, en: s.en },
    grammar: g, sentence: s, marker,
    review: ab("grammar", g.id, "comprehension"), cost: COST["grammar-pair"],
    src: s.src,
  };
}

/* ------------------------------------------------------------- arranger */

/* Spacing rules. A word is never tested right after it is shown: at least
   MIN_BETWEEN other exercises, touching at least MIN_OTHER_WORDS other words,
   must come between its introduction and its first test. Two exercises on the
   same word are kept SAME_WORD_GAP apart, and the same format is not used
   twice in a row when anything else is available. */
export const SPACING = { MIN_BETWEEN: 3, MIN_OTHER_WORDS: 2, SAME_WORD_GAP: 2 };

const isTest = (e) => e.type !== "term-intro" && e.type !== "chunk";

/**
 * Order a session. `list` is in priority order (older words first, then new
 * words and their tests, then fillers). Greedy: take the highest-priority
 * exercise that respects the spacing rules; relax only the soft ones (format
 * variety, same-word gap) when nothing fits. A test of a new word that still
 * cannot be spaced properly is dropped — that word is already due again, so
 * it comes back in a later session instead of five seconds after its intro.
 */
export function arrange(list, rules = SPACING) {
  const pending = list.filter(Boolean);
  const out = [];
  const introAt = new Map();
  const lastAt = new Map();
  const introduced = new Set(pending.filter((e) => e.type === "term-intro").map((e) => e.wordKey));

  const otherWordsSince = (from, w) => {
    const seen = new Set();
    for (let k = from + 1; k < out.length; k++) {
      const x = out[k].wordKey;
      if (x && x !== w) seen.add(x);
    }
    return seen.size;
  };
  const hardOk = (e) => {
    const w = e.wordKey;
    if (!w || !introduced.has(w) || !isTest(e)) return true;
    if (!introAt.has(w)) return false;               // never before its intro
    const at = introAt.get(w);
    return out.length - at - 1 >= rules.MIN_BETWEEN &&
      otherWordsSince(at, w) >= rules.MIN_OTHER_WORDS;
  };
  const softOk = (e, gap) => {
    const w = e.wordKey;
    if (w && lastAt.has(w) && out.length - lastAt.get(w) - 1 < gap) return false;
    const prev = out[out.length - 1];
    if (prev && gap >= rules.SAME_WORD_GAP && (e.fmt || e.type) === (prev.fmt || prev.type)) return false;
    return true;
  };

  while (pending.length) {
    let k = pending.findIndex((e) => hardOk(e) && softOk(e, rules.SAME_WORD_GAP));
    if (k < 0) k = pending.findIndex((e) => hardOk(e) && softOk(e, 1));
    if (k < 0) k = pending.findIndex((e) => hardOk(e));
    if (k < 0) break;                                 // only unspaceable new-word tests left
    const e = pending.splice(k, 1)[0];
    if (e.type === "term-intro") introAt.set(e.wordKey, out.length);
    if (e.wordKey) lastAt.set(e.wordKey, out.length);
    out.push(e);
  }
  return out;
}

/** Struggle score for an ability card: higher = needs attention sooner. */
export function struggle(card, now = Date.now()) {
  if (!card) return 0;
  const overdue = card.due ? Math.max(0, (now - card.due) / 86400000) : 0;
  const shaky = card.stability ? 1 / (1 + card.stability) : 1;
  return (card.lapses || 0) * 2 + (card.state === "relearning" ? 2 : 0) + shaky * 2 +
    Math.min(overdue / Math.max(1, card.stability || 1), 3);
}

/* ------------------------------------------------------- card state helpers */

export async function cardsFor(itemType, ids, ability) {
  const rows = await db.reviews.bulkGet(ids.map((id) => reviewKey(itemType, id, ability)));
  const m = new Map();
  ids.forEach((id, i) => m.set(id, rows[i] || null));
  return m;
}

/** Official questions answered correctly at least once (ids). */
export async function correctQuestionIds() {
  const rows = await db.attempts.where("itemType").equals("question").toArray();
  return new Set(rows.filter((a) => a.correct).map((a) => C.alias.get(a.itemId) || a.itemId));
}

/* How much of a topic is done, the way the path shows it. Words and the
   topic's official exam questions both count, so a daily session full of exam
   questions moves the path as much as a lesson does. Progress only goes up:
   a question once answered right stays counted. */
const WORD_SHARE = 0.6;
const WORD_CREDIT = { new: 0, learning: 0.4, strong: 0.7, mastered: 1 };

/** Terms ready to be introduced or reviewed in a topic. */
export async function topicState(n, rightIds = null) {
  const terms = termsOf(n);
  const cards = await cardsFor("term", terms.map((t) => t.id), "recognition");
  const comp = await cardsFor("term", terms.map((t) => t.id), "comprehension");
  let mastered = 0, learning = 0, fresh = 0, wordCredit = 0;
  for (const t of terms) {
    const c = cards.get(t.id);
    const m = maturity(c);
    if (m === "new") fresh++;
    else if (m === "mastered" && maturity(comp.get(t.id)) !== "new") mastered++;
    else learning++;
    // "mastered" here also needs the word understood in context, as above.
    const credit = m === "mastered" && maturity(comp.get(t.id)) === "new" ? "strong" : m;
    wordCredit += WORD_CREDIT[credit] || 0;
  }
  const qs = officialOf(n);
  const qc = await cardsFor("question", qs.map((q) => q.id), "contextual");
  const qSeen = qs.filter((q) => qc.get(q.id)).length;
  const right = rightIds || await correctQuestionIds();
  const qRight = qs.filter((q) => right.has(q.id)).length;

  const words = terms.length ? wordCredit / terms.length : null;
  const questions = qs.length ? qRight / qs.length : null;
  const share = words == null ? 0 : questions == null ? 1 : WORD_SHARE;
  const blended = (words || 0) * share + (questions || 0) * (1 - share);
  // Never below the old words-only figure, so switching to the blended
  // measure cannot re-lock a topic or take away a star already earned.
  const wordsOnly = terms.length ? (mastered + learning * 0.4) / terms.length : 0;
  const done = Math.max(blended, wordsOnly);
  return {
    n, terms: terms.length, mastered, learning, fresh,
    progress: Math.min(100, Math.round(done * 100)),
    wordsPct: words == null ? null : Math.round(words * 100),
    questionsPct: questions == null ? null : Math.round(questions * 100),
    official: qs.length, officialSeen: qSeen, officialRight: qRight,
  };
}

export async function allTopicStates() {
  const right = await correctQuestionIds();
  return Promise.all(C.topics.map((t) => topicState(t.n, right)));
}

/**
 * How far the path is open. Without an exam date this is the original gate:
 * a topic opens when the previous one is 60% done. With a date, the path also
 * opens on schedule, and in the last month it opens completely — leaving a
 * high-yield topic locked on exam day is worse than letting him roam.
 */
export function unlockedUpTo(states, goal = null) {
  return unlockTarget(states, goal);
}

/* --------------------------------------------------------------- builders */

/**
 * A topic lesson. Words already met come first — the ones that are due, then
 * the ones that keep going wrong — each tested in a format that fits how well
 * it is known, in both directions. New words are introduced between those
 * reviews, and are only tested once several other things have happened since.
 */
export async function buildLesson(n, seedBase = "") {
  const st = await topicState(n);
  const seed = `${n}-${seedBase || st.mastered + "-" + st.learning}`;
  const terms = termsOf(n);
  if (!terms.length) return [];

  const ids = terms.map((t) => t.id);
  const [recog, prod, comp] = await Promise.all([
    cardsFor("term", ids, "recognition"), cardsFor("term", ids, "production"),
    cardsFor("term", ids, "comprehension"),
  ]);
  const now = Date.now();

  // Words already introduced (tested or not), most in need of practice first.
  const known = terms.filter((t) => recog.get(t.id));
  const need = (t) => Math.max(
    ...[recog, prod, comp].map((m) => {
      const c = m.get(t.id);
      return c ? struggle(c, now) + (c.due <= now ? 3 : 0) : 0;
    }));
  const reviewWords = [...known].sort((a, b) => need(b) - need(a)).slice(0, 4)
    .filter((t, k) => k < 2 || need(t) > 0.5);

  const unseen = terms.filter((t) => !recog.get(t.id))
    .sort((a, b) => a.difficulty - b.difficulty || b.freqQ - a.freqQ);
  const newWords = unseen.slice(0, reviewWords.length >= 4 ? 2 : 3);

  const reviews = [];
  for (const t of reviewWords) {
    // Up to two abilities per word, worst first; production is started as
    // soon as recognition has been passed once, so both directions get tested.
    const abil = ["recognition", "production", "comprehension"]
      .map((a) => ({ a, c: (a === "recognition" ? recog : a === "production" ? prod : comp).get(t.id) }))
      .filter(({ a, c }) => c || (a !== "recognition" && stageOf(recog.get(t.id)) >= 1))
      .sort((x, y) => (struggle(y.c, now) + (y.c?.due <= now ? 3 : 0) + (y.c ? 0 : 1.5))
                    - (struggle(x.c, now) + (x.c?.due <= now ? 3 : 0) + (x.c ? 0 : 1.5)))
      .slice(0, 2);
    for (const { a, c } of abil) reviews.push(termExercise(t, a, c, seed + a));
    const listenCard = await db.reviews.get(reviewKey("term", t.id, "listening"));
    if (canListen() && maturity(comp.get(t.id)) !== "new" && (!listenCard || listenCard.due <= now)) {
      reviews.push(exListenTerm(t, seed));
    }
  }

  // Interleave: a couple of review exercises, then a new word, and so on.
  const base = [];
  const intros = newWords.map(exTermIntro);
  let r = 0;
  for (const intro of intros) {
    base.push(...reviews.slice(r, r + 2)); r += 2;
    base.push(intro);
  }
  base.push(...reviews.slice(r));

  // Fillers: real exam language and grammar. They also make the gap that a
  // new word needs before it can be tested.
  const fillers = [];
  const g = C.grammar.find((x) => (x.sentences || []).some((s) => s.topic === n));
  if (g) fillers.push(exGrammarPair(g, seed));
  const comps = (C.comprehension || []).filter((c) => c.topic === n);
  if (comps.length) fillers.push(exComprehension(pick(comps, 1, seed)[0], seed));
  const off = officialOf(n);
  const qcards = await cardsFor("question", off.map((q) => q.id), "contextual");
  const unseenQ = off.filter((q) => !qcards.get(q.id));
  const dueQ = off.filter((q) => { const c = qcards.get(q.id); return c && c.due <= now; });
  const qs = [...pick(dueQ, 1, seed), ...pick(unseenQ, 2, seed)].slice(0, 2).map(exQuestion);

  // New words: first an easy recognition test, later the word in context.
  const firstTests = newWords.map((t) => termExercise(t, "recognition", null, seed));
  const secondTests = newWords.map((t) => exContext(t, seed) || exGapTerm(t, seed));

  base.push(fillers[0], ...firstTests, fillers[1], qs[0], ...secondTests, ...fillers.slice(2), ...qs.slice(1));

  let ex = arrange(base);
  if (ex.length < 6) {
    ex = [...ex, ...pick(practiceOf(n), 3, seed).map(exQuestion)];
  }
  return ex.filter(Boolean);
}

/** The daily session: reviews first, weakness second, theory third, new last. */
export async function buildDaily(minutes, goal = null) {
  const budget = minutes * 60;
  const mix = mixFor(goal?.mode || "none");
  const seed = new Date().toISOString().slice(0, 10);
  const now = Date.now();
  const out = [];
  let spent = 0;
  const addedIds = new Set();
  const add = (e) => {
    if (!e || addedIds.has(e.id) || spent + e.cost > budget) return false;
    addedIds.add(e.id);
    out.push(e);
    spent += e.cost;
    return true;
  };

  const dueRows = await db.reviews.where("due").belowOrEqual(now).sortBy("due");

  // 1. due reviews — the words that struggle most first; words introduced
  //    but not yet tested (no reps) last, so older words get priority.
  //    With a backlog, reviews get a bigger share, never the whole session.
  const backlog = dueRows.length > 40;
  const reviewBudget = budget * Math.min(mix.weak, mix.review + (backlog ? 0.15 : 0));
  const ranked = [...dueRows].sort((a, b) =>
    (a.reps ? 0 : 1) - (b.reps ? 0 : 1) || struggle(b, now) - struggle(a, now));
  const perItem = new Map();
  for (const r of ranked) {
    if (spent > reviewBudget) break;
    const item = C.byId.get(r.itemId);
    if (!item) continue;
    if ((perItem.get(r.itemId) || 0) >= 2) continue;   // at most two abilities per word
    if (add(exFor(item, r.itemType, r.ability, seed, r))) perItem.set(r.itemId, (perItem.get(r.itemId) || 0) + 1);
  }

  // 1b. start the reverse direction (English → Spanish) for words that have
  //     been recognised at least once but never produced.
  const recogRows = await db.reviews.where("ability").equals("recognition").toArray();
  const startProd = [];
  for (const r of recogRows) {
    if (r.itemType !== "term" || stageOf(r) < 1) continue;
    if (await db.reviews.get(reviewKey("term", r.itemId, "production"))) continue;
    startProd.push(r);
  }
  for (const r of seededShuffle(startProd, seed + "pd").slice(0, 4)) {
    const t = C.byId.get(r.itemId);
    if (t) add(termExercise(t, "production", null, seed));
  }

  // 2. leeches and the error classes that hurt last week
  const weakBudget = budget * mix.weak;
  const leeches = await db.reviews.where("lapses").above(2).limit(40).toArray();
  for (const r of seededShuffle(leeches, seed)) {
    if (spent > weakBudget) break;
    const item = C.byId.get(r.itemId);
    if (!item) continue;
    add(exFor(item, r.itemType, r.ability, seed + "w", r));
  }
  const recent = await db.attempts.orderBy("ts").reverse().limit(60).toArray();
  const badGrammar = new Set(recent.filter((a) => a.errorClass === "language.grammar").map((a) => a.grammarId).filter(Boolean));
  for (const gid of badGrammar) {
    const g = C.grammar.find((x) => x.id === gid);
    if (g) add(exGrammarPair(g, seed));
  }

  const afterWeak = out.length;

  // 3. official theory, weighted to weak topics. With a deadline the weighting
  //    shifts from "least progress" to "least covered of the heaviest topics",
  //    because breadth of real questions is what the exam actually tests.
  const theoryBudget = budget * mix.theory;
  const states = await allTopicStates();
  const weakTopics = goal?.set
    ? [...states].sort((a, b) =>
        (a.officialSeen / Math.max(1, a.official)) - (b.officialSeen / Math.max(1, b.official))
        || b.official - a.official).slice(0, 8)
    : [...states].sort((a, b) => a.progress - b.progress).slice(0, 6);
  for (const st of weakTopics) {
    if (spent > theoryBudget) break;
    const off = officialOf(st.n);
    if (!off.length) continue;
    const cards = await cardsFor("question", off.map((q) => q.id), "contextual");
    const fresh = off.filter((q) => !cards.get(q.id));
    for (const q of pick(fresh.length ? fresh : off, 2, seed + st.n)) {
      if (!add(exQuestion(q))) break;
    }
  }

  // 4. new material. A backlog slows new words down but never stops them:
  //    cutting them off completely froze the course within a week of normal
  //    use. In the last week before the exam nothing new is introduced.
  const settings = await getSettings();
  const perDay = goal?.set
    ? Math.round(settings.newPerDay * (mix.newMat / 0.15))
    : settings.newPerDay;
  const metToday = (await db.sessions.get(todayKey()))?.newTerms || 0;
  const newCap = Math.max(0, (backlog ? Math.min(2, perDay) : perDay) - metToday);
  const allowNew = newCap > 0;
  if (allowNew) {
    const unlocked = unlockedUpTo(states, goal);
    let introduced = 0;
    for (const st of states) {
      if (st.n > unlocked || introduced >= newCap) break;
      const terms = termsOf(st.n);
      const cards = await cardsFor("term", terms.map((t) => t.id), "recognition");
      const unseen = terms.filter((t) => !cards.get(t.id))
        .sort((a, b) => a.difficulty - b.difficulty || b.freqQ - a.freqQ);
      for (const t of unseen.slice(0, 3)) {
        if (introduced >= newCap) break;
        if (!add(exTermIntro(t))) break;
        // Budget the word's tests now; the arranger places them only once the
        // spacing rules allow, or drops them for today.
        add(termExercise(t, "recognition", null, seed));
        add(exContext(t, seed) || exGapTerm(t, seed));
        introduced++;
      }
    }
  }

  // 5. fill the rest. Generated practice questions are useful padding, but they
  //    must not outnumber the real thing — especially with an exam booked, where
  //    breadth of OFFICIAL questions is the whole point. So official questions
  //    the learner has never seen go in first, and practice is capped.
  if (goal?.set && spent < budget * 0.95) {
    const allOfficial = C.questions.filter((q) => q.origin === "official");
    const seenCards = await cardsFor("question", allOfficial.map((q) => q.id), "contextual");
    const freshOfficial = allOfficial.filter((q) => !seenCards.get(q.id));
    const byWeight = freshOfficial.sort(
      (a, b) => (C.topics.find((t) => t.n === b.topic)?.counts?.official || 0)
              - (C.topics.find((t) => t.n === a.topic)?.counts?.official || 0)
    );
    for (const q of pick(byWeight, 60, seed + "fill")) {
      if (!add(exQuestion(q))) break;
    }
  }

  const practiceCap = goal?.set ? Math.ceil(out.length * 0.25) : Infinity;
  let practiceAdded = out.filter((e) => e.question?.origin === "practice").length;
  if (spent < budget * 0.75) {
    for (const st of weakTopics) {
      for (const q of pick(practiceOf(st.n), 3, seed + "p")) {
        if (practiceAdded >= practiceCap) break;
        if (!add(exQuestion(q))) break;
        practiceAdded++;
      }
      if (spent >= budget * 0.95 || practiceAdded >= practiceCap) break;
    }
  }
  // New words are introduced right after the reviews, so the theory questions
  // that follow form the gap before their first test.
  const isNew = (e) => e.type === "term-intro" || (e.wordKey && out.some((x) => x.type === "term-intro" && x.wordKey === e.wordKey));
  const intros = out.filter((e) => e.type === "term-intro");
  const tests = out.filter((e) => e.type !== "term-intro" && isNew(e));
  const rest = out.filter((e) => !isNew(e));
  const exercises = arrange([...rest.slice(0, afterWeak), ...intros, ...rest.slice(afterWeak, afterWeak + 6),
    ...tests, ...rest.slice(afterWeak + 6)]);
  const seconds = exercises.reduce((n, e) => n + (e.cost || 0), 0);
  return { exercises, seconds, dueTotal: dueRows.length, mode: goal?.mode || "none" };
}

/** Everything whose most recent answer was wrong, newest first. */
export async function openMistakes() {
  const last = new Map();
  for (const a of await db.attempts.orderBy("ts").toArray()) {
    const ability = a.kind;
    if (!["term", "question", "sentence", "grammar", "comprehension"].includes(a.itemType) || a.fmt === "chunk") continue;
    const id = C.alias.get(a.itemId) || a.itemId;
    last.set(`${a.itemType}:${id}:${ability}`, { ...a, itemId: id, ability });
  }
  return [...last.values()].filter((a) => !a.correct && C.byId.has(a.itemId)).sort((a, b) => b.ts - a.ts);
}

/** A session of only things answered wrong last time. One right answer clears each. */
export async function buildMistakes(limit = 15) {
  const seed = "mis" + Date.now();
  const out = [];
  for (const m of (await openMistakes()).slice(0, limit)) {
    const card = await db.reviews.get(reviewKey(m.itemType, m.itemId, m.ability));
    const e = exFor(C.byId.get(m.itemId), m.itemType, m.ability, seed, card);
    if (e) out.push({ ...e, id: `${e.id}-${m.ability}` });
  }
  return arrange(out);
}

/** The questions the learner bookmarked. */
export async function buildSaved(limit = 20) {
  const qs = (await savedQuestions()).map((id) => C.byId.get(C.alias.get(id) || id)).filter(Boolean);
  return seededShuffle(qs, String(Date.now())).slice(0, limit).map(exQuestion);
}

/** Rebuild the right exercise for a due review row (`card` is that row). */
export function exFor(item, itemType, ability, seed, card = null, avoid = null) {
  const e = pickFor(item, itemType, ability, seed, card, avoid);
  // Whatever format is used (no Spanish voice, sentence too long to order…),
  // the answer must update the card that was due, or it stays due for ever.
  if (!e || e.type === "question") return e;
  return { ...e, kind: ability, review: ab(itemType, item.id, ability) };
}

function pickFor(item, itemType, ability, seed, card, avoid) {
  if (itemType === "term") {
    if (ability === "recognition" || ability === "production" || ability === "comprehension") {
      return termExercise(item, ability, card, seed, avoid);
    }
    if (ability === "listening") {
      return canListen() ? exListenTerm(item, seed) : termExercise(item, "recognition", card, seed, avoid);
    }
    const qs = C.questionsByTerm.get(item.id) || [];
    return qs.length ? exQuestion(pick(qs, 1, seed + item.id)[0]) : termExercise(item, "recognition", card, seed, avoid);
  }
  if (itemType === "sentence") {
    if (ability === "listening") {
      return canListen() ? exListenSentence(item) : exGapFromSentence(item, seed);
    }
    if (ability === "production") return exOrder(item, seed);
    return exGapFromSentence(item, seed);
  }
  if (itemType === "question") return exQuestion(item);
  if (itemType === "grammar") return exGrammarPair(item, seed);
  if (itemType === "comprehension") return exComprehension(item, seed);
  return null;
}

/* ------------------------------------------------------------------ exam */

/** Topic weights taken from the DGT's own N-240 categorisation. */
const EXAM_WEIGHTS = [
  [[1, 2, 4, 9, 11, 12, 13, 18], 0.45], // reglamentación
  [[8], 0.15],                          // señales
  [[3, 5, 14, 16, 17], 0.30],           // seguridad vial
  [[6, 7, 10, 15], 0.10],               // vehículo / varios
];

export function buildExam(seed = String(Date.now())) {
  const total = C.meta?.exam?.questions || 30;
  const out = [];
  const used = new Set();
  for (const [topics, w] of EXAM_WEIGHTS) {
    const want = Math.round(total * w);
    const pool = C.questions.filter(
      (q) => q.origin === "official" && topics.includes(q.topic) && !used.has(q.id)
    );
    for (const q of pick(pool, want, seed + topics.join())) {
      used.add(q.id);
      out.push(q);
    }
  }
  if (out.length < total) {
    const rest = C.questions.filter((q) => q.origin === "official" && !used.has(q.id));
    for (const q of pick(rest, total - out.length, seed + "fill")) {
      used.add(q.id);
      out.push(q);
    }
  }
  return seededShuffle(out, seed).slice(0, total);
}
