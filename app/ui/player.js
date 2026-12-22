import { html, useState, useEffect, useRef, Bar, TappableSentence, SpeakButton, OriginBadge, En, ZoomImage, SaveButton } from "./common.js";
import { C } from "../lib/content.js";
import { db, getCard, putCard, logAttempt, bumpSession, streakInfo } from "../lib/db.js";
import { play } from "../lib/fx.js";
import { review, gradeFrom, AGAIN, HARD, GOOD, maturity } from "../lib/fsrs.js";
import { classifyError, CLASSES } from "../lib/classify.js";
import { checkTyped } from "../lib/answer.js";
import * as speech from "../lib/speech.js";
import { exGrammarPair, exFor, termExercise, SPACING } from "../lib/session.js";

const XP = { correct: 10, hinted: 6, wrong: 2, newTerm: 5 };

/* A word introduced but not yet tested gets a card straight away, due a few
   minutes later. Its first test is then scheduled by spacing (in this session)
   or by the due date (in the next one) — never immediately after the intro. */
const INTRO_DELAY_MS = 10 * 60000;

/**
 * `initial` resumes a saved session; `onSave` is called with the state to keep
 * after every step, or null once the session is finished. `onPause` is the ✕.
 */
export function Player({ exercises, title, onDone, settings, goal = null, examMode = false,
                         initial = null, onSave = null, onPause = null, onMistakes = null }) {
  const [queue, setQueue] = useState(initial?.queue || exercises);
  const [i, setI] = useState(initial?.i || 0);
  const [phase, setPhase] = useState("ask");     // ask | feedback
  const [result, setResult] = useState(null);
  const [stats, setStats] = useState(initial?.stats || { right: 0, wrong: 0, xp: 0, attempts: [] });
  const seconds = useRef(initial?.seconds || 0);
  const [hinted, setHinted] = useState(false);
  const startedAt = useRef(Date.now());
  const last = useRef(null);   // { before, after, attemptId, gained } of the last graded answer

  const ex = queue[i];
  const total = queue.length;

  useEffect(() => {
    document.body.classList.add("in-player");
    return () => {
      document.body.classList.remove("in-player");
      speech.cancel();
    };
  }, []);

  useEffect(() => {
    startedAt.current = Date.now();
    setHinted(false);
    if (ex && (ex.type === "listen-pick" || ex.type === "listen-type") && !examMode) {
      const t = setTimeout(() => speech.speak(ex.speak || ex.sentence?.es, { rate: settings.speechRate }), 320);
      return () => clearTimeout(t);
    }
  }, [i, ex && ex.id]);

  // Saved while the next question waits for its answer; an answered one is
  // saved as done straight away (see answer), so it is never asked twice.
  useEffect(() => {
    onSave?.(ex ? { queue, i, stats, seconds: seconds.current } : null);
  }, [i, queue]);

  if (!ex) {
    return html`<${Summary} stats=${stats} title=${title} seconds=${seconds.current}
      onDone=${onDone} onMistakes=${onMistakes} />`;
  }

  async function introduce(term) {
    const card = await getCard("term", term.id, "recognition");
    if (card.state === "new" && !card.introduced) {
      await putCard({ ...card, introduced: Date.now(), due: Date.now() + INTRO_DELAY_MS });
      await bumpSession({ newTerms: 1 });
    }
  }

  async function answer(correct, payload = {}) {
    const ms = Date.now() - startedAt.current;
    let errInfo = null;
    last.current = null;
    seconds.current += Math.min(ms, 120000) / 1000;

    // Screens that only show something (a new word, a sentence to read) are
    // not questions: no "correct", no answer counted, straight on to the next.
    if (isInfo(ex)) {
      if (ex.type === "term-intro") await introduce(ex.term);
      if (ex.review) {
        // Reading a sentence still schedules that sentence for a real test later.
        const card = await getCard(ex.review.itemType, ex.review.itemId, ex.review.ability);
        if (card.state === "new") {
          await putCard({ ...card, due: Date.now() + INTRO_DELAY_MS });
        }
      }
      await bumpSession({ xp: XP.newTerm, seconds: Math.round(ms / 1000) });
      setStats((s) => ({ ...s, xp: s.xp + XP.newTerm }));
      setResult(null);
      setPhase("ask");
      setI(i + 1);
      return;
    }

    let before = null, after = null;
    play(correct ? "right" : "wrong");
    if (ex.review) {
      before = await getCard(ex.review.itemType, ex.review.itemId, ex.review.ability);
      const grade = payload.grade ?? gradeFrom(correct, ms, hinted, (ex.cost || 12) * 900);
      after = review(before, grade, Date.now(),
        { retention: settings.retention, horizonDays: goal?.horizonDays ?? null });
      await putCard(after);
      await bumpSession({ reviews: 1 });
    }

    if (!correct && ex.type === "question" && ex.question) {
      errInfo = await classifyError({
        question: ex.question,
        chosenIndex: payload.chosenIndex ?? -1,
        ms, hinted,
      });
    }

    const attempt = {
      itemId: ex.review?.itemId || ex.id,
      itemType: ex.review?.itemType || ex.type,
      topic: ex.question?.topic ?? ex.term?.topic ?? ex.sentence?.topic ?? null,
      correct, ms, hinted,
      errorClass: errInfo?.cls || (correct ? null : defaultClass(ex)),
      grammarId: errInfo?.grammar?.[0]?.id || null,
      kind: ex.kind || ex.type,
      fmt: ex.fmt || ex.type,
      origin: ex.question?.origin || null,
    };
    const attemptId = await logAttempt(attempt);

    const gained = correct ? (hinted ? XP.hinted : XP.correct) : XP.wrong;
    await bumpSession({ xp: gained, answered: 1, correct: correct ? 1 : 0, seconds: Math.round(ms / 1000) });
    last.current = { before, after, attemptId, gained };

    const after2 = {
      right: stats.right + (correct ? 1 : 0),
      wrong: stats.wrong + (correct ? 0 : 1),
      xp: stats.xp + gained,
      attempts: [...stats.attempts, { ...attempt, ex }],
    };
    setStats(after2);
    if (i + 1 < queue.length) onSave?.({ queue, i: i + 1, stats: after2, seconds: seconds.current });
    setResult({ correct, ...payload, err: errInfo });
    setPhase("feedback");
  }

  /** "My answer was right": for typed English, where synonyms are many. */
  async function overrideCorrect() {
    const l = last.current;
    if (!l || result?.correct) return;
    if (l.before && ex.review) {
      const fixed = review(l.before, HARD, Date.now(),
        { retention: settings.retention, horizonDays: goal?.horizonDays ?? null });
      await putCard(fixed);
    }
    if (l.attemptId) await db.attempts.update(l.attemptId, { correct: true, errorClass: null, overridden: true });
    await bumpSession({ xp: XP.hinted - l.gained, correct: 1 });
    setStats((s) => ({
      ...s, right: s.right + 1, wrong: s.wrong - 1, xp: s.xp + XP.hinted - l.gained,
      attempts: s.attempts.map((a, k) => (k === s.attempts.length - 1 ? { ...a, correct: true, errorClass: null } : a)),
    }));
    setResult({ ...result, correct: true, overridden: true });
  }

  function next() {
    // On a wrong answer, queue the remediation the classifier asked for and
    // re-ask the item later — in a different format, and only if enough other
    // exercises remain to put real distance between the answer just shown
    // and the retry. Otherwise the card (due again in minutes) brings it back
    // in the next session.
    if (!examMode && result && !result.correct) {
      const extra = ex.retry ? [] : remediationFor(ex, result.err).filter((e) => e && e.wordKey !== ex.wordKey);
      const rest = [...extra, ...queue.slice(i + 1)];
      // One retry per item: a retry answered wrong is left to FSRS (due again in
      // minutes), so a bad day cannot grow the session without end.
      const retry = ex.retry ? null : retryOf(ex, last.current?.after);
      const gap = SPACING.MIN_BETWEEN;
      if (retry && rest.length >= gap) {
        let at = gap;
        while (at < rest.length && rest[at - 1]?.wordKey === ex.wordKey) at++;
        rest.splice(at, 0, retry);
      }
      setQueue([...queue.slice(0, i + 1), ...rest]);
    }
    setResult(null);
    setPhase("ask");
    setI(i + 1);
  }

  const progress = (i / total) * 100;

  return html`
    <div class="player">
      <header>
        <button class="btn sm ghost" aria-label=${onPause ? "Pausa · Pause" : "Salir · Exit"}
          onClick=${() => (onPause || onDone)(stats)}>✕</button>
        <${Bar} value=${progress} />
        ${!examMode && html`<span class="stat xp">⚡ ${stats.xp}</span>`}
      </header>
      <div class="body" key=${ex.id}>
        <${Exercise} ex=${ex} phase=${phase} result=${result} settings=${settings}
          examMode=${examMode} onAnswer=${answer} onHint=${() => setHinted(true)} hinted=${hinted} />
      </div>
      ${phase === "feedback" && html`
        <${Feedback} ex=${ex} result=${result} onNext=${next} examMode=${examMode}
          onOverride=${overrideCorrect} />`}
    </div>`;
}

/** Not a question: the learner is shown something and taps on. */
export const isInfo = (ex) => ex.type === "term-intro" || ex.type === "chunk";

/** A fresh exercise on the same item, in another format where there is one. */
function retryOf(ex, card) {
  const seed = "retry" + Date.now();
  let r = null;
  if (ex.review?.itemType === "term" && ex.term) {
    r = exFor(ex.term, "term", ex.review.ability, seed, card, ex.fmt || ex.type);
  } else if (ex.type !== "term-intro" && ex.type !== "chunk") {
    r = { ...ex };
  }
  return r ? { ...r, id: `${ex.id}-retry-${Date.now()}`, retry: true } : null;
}

function defaultClass(ex) {
  if (ex.kind === "listening") return "language.vocab";
  if (ex.kind === "production") return "language.vocab";
  if (ex.type === "grammar-pair") return "language.grammar";
  if (ex.type === "question") return "theory.rule";
  return "language.vocab";
}

/** Build the follow-up exercises the classifier asked for. */
function remediationFor(ex, err) {
  const out = [];
  if (!err) return out;
  if (err.remediation === "grammar" && err.grammar?.length) {
    const g = exGrammarPair(err.grammar[0], "rem");
    if (g) out.push(g);
  }
  if (err.remediation === "vocab" && err.terms?.length) {
    // Words the learner already met: test them, in the format their card allows.
    for (const t of err.terms.slice(0, 2)) out.push(termExercise(t, "recognition", { reps: 1, stability: 1 }, "rem"));
  }
  if (err.remediation === "modal") {
    const g = C.grammar.find((x) => x.id === "gpermiso");
    if (g) {
      const p = exGrammarPair(g, "rem");
      if (p) out.push(p);
    }
  }
  return out.filter(Boolean);
}

/* ------------------------------------------------------------- exercises */

function Exercise(props) {
  const { ex } = props;
  switch (ex.type) {
    case "term-intro": return html`<${TermIntro} ...${props} />`;
    case "mcq": return html`<${MCQ} ...${props} />`;
    case "type-in": return html`<${TypeIn} ...${props} />`;
    case "chunk": return html`<${ChunkRead} ...${props} />`;
    case "gap": return html`<${Gap} ...${props} />`;
    case "order": return html`<${Order} ...${props} />`;
    case "listen-pick": return html`<${ListenPick} ...${props} />`;
    case "listen-type": return html`<${ListenType} ...${props} />`;
    case "question": return html`<${TheoryQuestion} ...${props} />`;
    case "comprehension": return html`<${Comprehension} ...${props} />`;
    case "grammar-pair": return html`<${GrammarDrill} ...${props} />`;
    default: return html`<div class="empty">Ejercicio desconocido.</div>`;
  }
}

/* Every instruction is shown in Spanish with its English underneath. */
const KICKER = {
  "term-intro": ["Palabra nueva", "New word"],
  "mcq-es-en": ["¿Qué significa?", "What does it mean?"],
  "mcq-en-es": ["¿Cómo se dice en español?", "How do you say it in Spanish?"],
  "type-es-en": ["¿Qué significa? Escríbelo en inglés", "What does it mean? Type it in English"],
  "type-en-es": ["Escríbelo en español", "Type it in Spanish"],
  "mcq-gloss": ["¿Qué significa?", "What does it mean?"],
  context: ["Palabra en contexto", "Word in context"],
  "gap-choice": ["Completa la frase", "Complete the sentence"],
  gap: ["Completa la frase", "Complete the sentence"],
  "gap-typed": ["Escribe la palabra que falta", "Type the missing word"],
  "sent-es-en": ["¿Qué significa esta frase?", "What does this sentence mean?"],
  "sent-en-es": ["Traduce al español", "Translate into Spanish"],
  order: ["Ordena la frase", "Put the sentence in order"],
  "order-en": ["Traduce al español", "Translate into Spanish"],
  chunk: ["Lee y toca las palabras", "Read and tap the words"],
  "listen-pick": ["¿Qué has oído?", "What did you hear?"],
  "listen-type": ["Escucha y escribe", "Listen and type"],
  comprehension: ["Comprensión", "Reading"],
  grammar: ["Gramática", "Grammar"],
};

function Kicker({ k, extra }) {
  const [es, en] = KICKER[k] || KICKER["mcq-es-en"];
  return html`<div class="q-kicker">${es}${extra ? html` · ${extra}` : ""}<span class="kick-en">${en}</span></div>`;
}

export const POS = {
  n: "sustantivo", v: "verbo", adj: "adjetivo", adv: "adverbio",
  prep: "preposición", conj: "conjunción", frase: "expresión",
  "adj/n": "adjetivo / sustantivo",
};
export const posLabel = (p) => (p ? POS[p] || p : "");

/** A Spanish line with an EN button that shows its English underneath. */
function EnLine({ en, onShow, label = "EN" }) {
  const [open, setOpen] = useState(false);
  if (!en) return null;
  return html`<div class="enline">
    ${open ? html`<div class="tr-en">${en}</div>`
      : html`<button class="tr-btn" onClick=${() => { setOpen(true); onShow?.(); }}>${label}</button>`}
  </div>`;
}

function TermIntro({ ex, onAnswer, phase }) {
  const t = ex.term;
  const s0 = t.ex?.[0];
  return html`
    <div>
      <${Kicker} k="term-intro" />
      <h2 class="q-prompt">${t.es} <${SpeakButton} text=${t.head} /></h2>
      ${t.en && html`<div class="q-sub"><b style="color:var(--accent)">${t.en}</b>${t.pos ? ` · ${posLabel(t.pos)}` : ""}</div>`}
      ${s0 && html`
        <div class="card tight">
          <div class="tiny">EJEMPLO · EXAMPLE</div>
          <div style="margin-top:6px;font-weight:600">${s0.es} <${SpeakButton} text=${s0.es} /></div>
          <div class="tr-en">${s0.en}</div>
        </div>`}
      ${t.simple && html`<div class="card tight"><div class="tiny">EN ESPAÑOL SENCILLO · IN PLAIN SPANISH</div>
        <div>${t.simple}</div>${t.simpleEn && html`<div class="tr-en">${t.simpleEn}</div>`}</div>`}
      ${t.note && html`<div class="banner warn"><b>Ojo:</b> ${t.note}</div>`}
      ${t.example && html`
        <div class="card tight">
          <div class="tiny">EJEMPLO DEL MANUAL · FROM THE MANUAL</div>
          <div style="margin-top:6px">${t.example}</div>
          ${t.exampleEn && html`<div class="tr-en">${t.exampleEn}</div>`}
          <div class="srcline">${t.exampleSrc || ""}</div>
        </div>`}
      ${t.conf?.length ? html`<div class="banner info">No lo confundas con: <b>${t.conf.join(", ")}</b></div>` : null}
      ${t.src && html`<div class="srcline">Fuente: ${t.src}</div>`}
      ${phase === "ask" && html`
        <button class="btn primary block" style="margin-top:16px"
          onClick=${() => onAnswer(true)}>Entendido · Got it</button>`}
    </div>`;
}

/** The sentence with the tested word marked and not tappable; the rest is. */
function ContextSentence({ es, form }) {
  const at = es.indexOf(form);
  if (at < 0) return html`<${TappableSentence} text=${es} />`;
  return html`<div class="ctx">
    <${TappableSentence} text=${es.slice(0, at)} inline=${true} /><b class="mark">${form}</b><${TappableSentence} text=${es.slice(at + form.length)} inline=${true} />
  </div>`;
}

function MCQ({ ex, phase, result, onAnswer, onHint, hinted }) {
  const [sel, setSel] = useState(null);
  const [showOptEn, setShowOptEn] = useState(false);
  const locked = phase === "feedback";
  const choose = (k) => {
    if (locked) return;
    setSel(k);
    onAnswer(k === ex.answer, { chosenIndex: k });
  };
  return html`
    <div>
      <${Kicker} k=${ex.fmt || "mcq-es-en"} />
      ${ex.context ? html`
        <div class="card"><${ContextSentence} es=${ex.context.es} form=${ex.context.form} /></div>
        <div class="q-sub" style="margin:6px 0 2px">${ex.prompt}<span class="kick-en">${ex.promptEn}</span></div>`
      : ex.sentenceEs ? html`
        <div class="card">
          <${TappableSentence} text=${ex.sentenceEs} onWord=${() => !locked && onHint()} />
          <div style="margin-top:6px"><${SpeakButton} text=${ex.sentenceEs} /></div>
        </div>`
      : html`
        <h2 class="q-prompt">${ex.promptLang === "en" ? html`<span class="lang">EN</span>` : ""}${ex.prompt}
          ${ex.speak && ex.promptLang !== "en" ? html` <${SpeakButton} text=${ex.speak} />` : ""}</h2>
        ${ex.sub && html`<div class="q-sub">${ex.sub}${ex.subEn && html`<span class="kick-en">${ex.subEn}</span>`}</div>`}`}
      <div class="options">
        ${ex.options.map((o, k) => html`
          <button class=${optCls(k, sel, ex.answer, locked)} disabled=${locked} onClick=${() => choose(k)}>
            <span class="k">${"ABCD"[k]}</span>
            <span>${o}${(showOptEn || locked) && ex.optionsEn?.[k] ? html`<span class="opt-en">${ex.optionsEn[k]}</span>` : ""}</span>
          </button>`)}
      </div>
      ${!locked && ex.optionsEn && !showOptEn && html`
        <button class="btn sm ghost" style="margin-top:14px"
          onClick=${() => { setShowOptEn(true); onHint(); }}>Traducir opciones · Translate options</button>`}
      ${ex.sentenceEs && !locked && html`<div class="tiny" style="margin-top:10px">
        Toca una palabra si la necesitas (cuenta como pista) · Tap a word if you need it (counts as a hint)</div>`}
    </div>`;
}

function optCls(k, sel, answer, locked) {
  let c = "opt";
  if (!locked) return c + (sel === k ? " sel" : "");
  if (k === answer) return c + " right";
  if (k === sel) return c + " wrong";
  return c;
}

function TypeIn({ ex, phase, result, onAnswer, onHint, hinted }) {
  const [val, setVal] = useState("");
  const inp = useRef(null);
  const locked = phase === "feedback";
  useEffect(() => { inp.current?.focus(); }, []);
  const submit = (e) => {
    e?.preventDefault();
    if (locked || !val.trim()) return;
    let r = checkTyped(val, ex.accept || [ex.answer], ex.lang || "es");
    if (!r.ok && ex.dictForm && checkTyped(val, [ex.dictForm], "es").ok) {
      r = { ok: true, grade: "hard", note: `Bien: es «${ex.dictForm}». En esta frase va «${ex.answer}».` };
    }
    onAnswer(r.ok, { typed: val, note: r.note, grade: r.grade === "hard" ? HARD : undefined });
  };
  const toEs = (ex.lang || "es") === "es";
  return html`
    <form onSubmit=${submit}>
      <${Kicker} k=${ex.fmt || "type-en-es"} />
      ${ex.blankEs ? html`
        <div class="card">
          <div class="sentence" style="font-size:18px">${ex.blankEs}</div>
          ${ex.enLine && html`<div class="tr-en">${ex.enLine}</div>`}
        </div>`
      : html`
        <h2 class="q-prompt">${ex.promptLang === "en" ? html`<span class="lang">EN</span>` : ""}${ex.prompt}
          ${ex.speak && ex.promptLang !== "en" ? html` <${SpeakButton} text=${ex.speak} />` : ""}</h2>`}
      <input ref=${inp} class=${"typein " + (locked ? (result?.correct ? "right" : "wrong") : "")}
        value=${val} disabled=${locked} autocapitalize="none" autocorrect="off" spellcheck="false"
        autocomplete="off" enterkeyhint="done" lang=${toEs ? "es" : "en"}
        placeholder=${toEs ? "en español…" : "in English…"} onInput=${(e) => setVal(e.target.value)} />
      ${!locked && html`<div style="display:flex;gap:8px;margin-top:14px">
        <button class="btn primary" type="submit" disabled=${!val.trim()}>Comprobar · Check</button>
        ${!hinted && html`<button type="button" class="btn sm ghost" onClick=${onHint}>Pista · Hint</button>`}
      </div>`}
      ${!locked && toEs && html`<div class="tiny" style="margin-top:8px">
        Las tildes no cuentan como error · Missing accents are not marked wrong</div>`}
      ${hinted && !locked && html`<div class="banner info" style="margin-top:12px">
        Empieza por <b>${(ex.answer || "").slice(0, 2)}…</b> (${(ex.answer || "").length} letras · letters)</div>`}
    </form>`;
}

function ChunkRead({ ex, phase, onAnswer }) {
  const s = ex.sentence;
  const [tapped, setTapped] = useState(0);
  return html`
    <div>
      <${Kicker} k="chunk" />
      <div class="q-sub" style="margin-bottom:12px">
        Toca cualquier palabra para ver qué significa. Cuando lo entiendas, sigue.
        <span class="kick-en">Tap any word to see its meaning. Carry on when you understand it.</span>
      </div>
      <div class="card">
        <${TappableSentence} chunks=${s.chunks} onWord=${() => setTapped((n) => n + 1)} />
        <${EnLine} en=${s.en} onShow=${() => setTapped((n) => n + 4)} />
      </div>
      <div style="display:flex;gap:8px;align-items:center;margin-top:10px">
        <${SpeakButton} text=${s.es} label="🔊 Escuchar" />
        <${SpeakButton} text=${s.es} slow=${true} label="🐢 Despacio" />
      </div>
      <div class="srcline">${s.src}</div>
      ${phase === "ask" && html`
        <button class="btn primary block" style="margin-top:18px"
          onClick=${() => onAnswer(true)}>Lo entiendo · I understand</button>`}
    </div>`;
}

function Gap({ ex, phase, result, onAnswer }) {
  const [sel, setSel] = useState(null);
  const locked = phase === "feedback";
  const parts = (ex.sentence.es || "").split(ex.blank);
  const chosen = sel != null ? ex.options[sel] : "______";
  return html`
    <div>
      <${Kicker} k=${ex.fmt || "gap"} />
      <div class="card">
        <div class="sentence" style="font-size:18px">
          ${parts[0]}<b style=${{ color: locked ? (result?.correct ? "var(--brand)" : "var(--bad)") : "var(--accent)" }}>${chosen}</b>${parts.slice(1).join(ex.blank)}
        </div>
        ${ex.enLine && html`<div class="tr-en">${ex.enLine}</div>`}
      </div>
      <div class="options">
        ${ex.options.map((o, k) => html`
          <button class=${optCls(k, sel, ex.answer, locked)} disabled=${locked}
            onClick=${() => { setSel(k); onAnswer(k === ex.answer, { chosenIndex: k }); }}>
            <span class="k">${"ABCD"[k]}</span><span>${o}</span>
          </button>`)}
      </div>
      <div class="srcline">${ex.src || ""}</div>
    </div>`;
}

function Order({ ex, phase, result, onAnswer }) {
  const [built, setBuilt] = useState([]);
  const locked = phase === "feedback";
  const used = new Set(built.map((b) => b.k));
  const submit = () => {
    const got = built.map((b) => b.w).join(" ");
    onAnswer(speech.sameText(got, ex.sentence.es), { typed: got });
  };
  return html`
    <div>
      <${Kicker} k=${ex.fmt || (ex.promptEn ? "order-en" : "order")} />
      ${ex.promptEn ? html`<div class="card tight"><span class="lang">EN</span><b>${ex.promptEn}</b></div>`
        : html`<div class="q-sub" style="margin-bottom:10px">Toca las palabras en el orden correcto.
          <span class="kick-en">Tap the words in the right order.</span></div>`}
      <div class="build-zone">
        ${built.map((b, idx) => html`
          <button class="tile" disabled=${locked}
            onClick=${() => setBuilt(built.filter((_, j) => j !== idx))}>${b.w}</button>`)}
      </div>
      <div class="bank">
        ${ex.shuffled.map((w, k) => html`
          <button class=${"tile" + (used.has(k) ? " used" : "")} disabled=${locked}
            onClick=${() => setBuilt([...built, { w, k }])}>${w}</button>`)}
      </div>
      ${!locked && html`<button class="btn primary block" style="margin-top:18px"
        disabled=${!built.length} onClick=${submit}>Comprobar · Check</button>`}
    </div>`;
}

function ListenPick({ ex, phase, result, onAnswer, settings }) {
  const [sel, setSel] = useState(null);
  const locked = phase === "feedback";
  return html`
    <div>
      <${Kicker} k="listen-pick" />
      <div style="display:flex;gap:10px;margin:14px 0 18px">
        <${SpeakButton} text=${ex.speak} label="🔊 Repetir" cls="btn" />
        <${SpeakButton} text=${ex.speak} slow=${true} label="🐢 Despacio" cls="btn ghost" />
      </div>
      <div class="options">
        ${ex.options.map((o, k) => html`
          <button class=${optCls(k, sel, ex.answer, locked)} disabled=${locked}
            onClick=${() => { setSel(k); onAnswer(k === ex.answer, { chosenIndex: k }); }}>
            <span class="k">${"ABCD"[k]}</span><span>${o}</span>
          </button>`)}
      </div>
    </div>`;
}

function ListenType({ ex, phase, result, onAnswer }) {
  const [val, setVal] = useState("");
  const locked = phase === "feedback";
  const submit = (e) => {
    e?.preventDefault();
    if (locked || !val.trim()) return;
    const sim = speech.similarity(val, ex.sentence.es);
    onAnswer(sim >= 0.85, { typed: val, grade: sim >= 0.95 ? GOOD : sim >= 0.85 ? HARD : AGAIN });
  };
  return html`
    <form onSubmit=${submit}>
      <${Kicker} k="listen-type" />
      <div style="display:flex;gap:10px;margin:14px 0 16px">
        <${SpeakButton} text=${ex.sentence.es} label="🔊 Repetir" cls="btn" />
        <${SpeakButton} text=${ex.sentence.es} slow=${true} label="🐢 Despacio" cls="btn ghost" />
      </div>
      <textarea class="typein" rows="3" disabled=${locked} value=${val}
        autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="done"
        onKeyDown=${(e) => { if (e.key === "Enter" && !e.shiftKey) submit(e); }}
        onInput=${(e) => setVal(e.target.value)} placeholder="Escribe lo que oyes… · Type what you hear…"></textarea>
      ${!locked && html`<button class="btn primary block" type="submit" style="margin-top:14px"
        disabled=${!val.trim()}>Comprobar · Check</button>`}
    </form>`;
}

/** A real exam question, read for its topic: the question has its English on demand. */
function Comprehension({ ex, phase, result, onAnswer, onHint, hinted }) {
  const [sel, setSel] = useState(null);
  const locked = phase === "feedback";
  const item = ex.item;
  return html`
    <div>
      <${Kicker} k="comprehension" />
      <div class="card">
        <${TappableSentence} text=${item.q} />
        ${(hinted || locked) && item.en ? html`<div class="tr-en">${item.en}</div>` : null}
      </div>
      <div class="q-sub" style="margin:8px 0 4px">${ex.sub}<span class="kick-en">What is this exam question about?</span></div>
      <div class="options">
        ${ex.options.map((o, k) => html`
          <button class=${optCls(k, sel, ex.answer, locked)} disabled=${locked}
            onClick=${() => { setSel(k); onAnswer(k === ex.answer, { chosenIndex: k }); }}>
            <span class="k">${"ABCD"[k]}</span>
            <span>${o}${ex.optionsEn?.[k] ? html`<span class="opt-en">${ex.optionsEn[k]}</span>` : ""}</span>
          </button>`)}
      </div>
      ${!locked && !hinted && item.en && html`
        <button class="btn sm ghost" style="margin-top:14px" onClick=${onHint}>Traducir pregunta · Translate question</button>`}
    </div>`;
}

function TheoryQuestion({ ex, phase, result, onAnswer, examMode, onHint, hinted }) {
  const [sel, setSel] = useState(null);
  const locked = phase === "feedback";
  const q = ex.question;
  const base = new URL("../../media/", import.meta.url);
  return html`
    <div>
      <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px">
        <${OriginBadge} origin=${q.origin} />
        ${!examMode && html`<span class="tiny" style="flex:1">${C.topics.find((t) => t.n === q.topic)?.title || ""}</span>
          <${SaveButton} id=${q.id} />`}
      </div>
      <h2 class="q-prompt" style="white-space:pre-line">${q.q}</h2>
      ${q.img && html`<${ZoomImage} src=${new URL(q.img, base).href} />`}
      <div class="options">
        ${q.options.map((o, k) => html`
          <button class=${optCls(k, sel, q.answer, locked)} disabled=${locked}
            onClick=${() => { setSel(k); onAnswer(k === q.answer, { chosenIndex: k }); }}>
            <span class="k">${"ABC"[k]}</span><span>${o}</span>
          </button>`)}
      </div>
      ${!examMode && !hinted && html`
        <button class="btn sm ghost" style="margin-top:14px" onClick=${onHint}>Traducir pregunta y respuestas · Translate</button>`}
      ${!examMode && hinted && html`<${TranslatePanel} q=${q} />`}
      ${!examMode && hinted && locked && html`<div style="height:45vh"></div>`}
    </div>`;
}

/** Question and every answer, word by word, each with an optional full translation. */
function TranslatePanel({ q }) {
  const [shown, setShown] = useState({});
  const rows = [
    { k: "q", label: "?", es: q.q, en: q.qEn },
    ...q.options.map((o, k) => ({ k, label: "ABCD"[k], es: o, en: q.optionsEn?.[k] })),
  ];
  return html`
    <div class="card tight" style="margin-top:12px">
      <div class="tiny">TOCA UNA PALABRA · «EN» TRADUCE LA FRASE ENTERA</div>
      ${rows.map((r) => html`
        <div class="tr-row">
          <span class="tr-k">${r.label}</span>
          <div class="tr-body">
            <${TappableSentence} text=${r.es} />
            ${shown[r.k] && r.en && html`<div class="tr-en">${r.en}</div>`}
          </div>
          ${r.en && html`<button class=${"tr-btn" + (shown[r.k] ? " on" : "")}
            onClick=${() => setShown({ ...shown, [r.k]: !shown[r.k] })}>EN</button>`}
        </div>`)}
    </div>`;
}

function GrammarDrill({ ex, phase, result, onAnswer, onHint }) {
  const g = ex.grammar;
  const [sel, setSel] = useState(null);
  const locked = phase === "feedback";
  const opts = [
    [`Sí — «${ex.marker}» cambia o limita la regla.`, `Yes — «${ex.marker}» changes or limits the rule.`],
    [`No — «${ex.marker}» no afecta a la regla.`, `No — «${ex.marker}» does not affect the rule.`],
  ];
  return html`
    <div>
      <${Kicker} k="grammar" extra=${g.title} />
      <div class="banner info"><b>${g.title}</b>${g.titleEn ? html` <i>(${g.titleEn})</i>` : ""}. ${g.explain}</div>
      <div class="card">
        <${TappableSentence} chunks=${ex.sentence.chunks} />
        <${EnLine} en=${ex.sentence.en} onShow=${onHint} />
      </div>
      <div class="q-sub" style="margin:14px 0 8px">
        En esta frase, ¿la palabra <b>«${ex.marker}»</b> introduce una excepción o una condición
        que cambia cuándo se aplica la norma?
        <span class="kick-en">In this sentence, does «${ex.marker}» bring in an exception or a condition
        that changes when the rule applies?</span>
      </div>
      <div class="options">
        ${opts.map(([o, en], k) => html`
          <button class=${optCls(k, sel, 0, locked)} disabled=${locked}
            onClick=${() => { setSel(k); onAnswer(k === 0, { chosenIndex: k }); }}>
            <span class="k">${"AB"[k]}</span><span>${o}<span class="opt-en">${en}</span></span>
          </button>`)}
      </div>
      <div class="srcline">${ex.src} · aparece en ${g.hits} frases reales (${g.pct}%)</div>
    </div>`;
}

/* -------------------------------------------------------------- feedback */

/** Why the answer is right: the written explanation, or the rule it was made from. */
export function Why({ q }) {
  const s = q.sentenceId ? C.byId.get(q.sentenceId) : null;
  const es = q.why || s?.es, en = q.why ? q.whyEn : s?.en;
  if (!es) return null;
  return html`<div class="fb-reveal"><b>¿Por qué? · Why?</b>
    <div>${es}</div>${en && html`<div class="fb-en">${en}</div>`}</div>`;
}

/** What to show as "the correct answer", with its translation. */
function correctOf(ex) {
  const q = ex.question;
  if (q) return { text: q.options[q.answer], en: q.optionsEn?.[q.answer] || null };
  if (ex.type === "type-in") return { text: ex.answer, en: null };
  if (ex.type === "order" || ex.type === "listen-type") return { text: ex.sentence.es, en: ex.sentence.en || null };
  if (ex.type === "comprehension") return { text: ex.options[ex.answer], en: ex.optionsEn?.[ex.answer] || null };
  if (ex.options) return { text: ex.options[ex.answer], en: ex.optionsEn?.[ex.answer] || null };
  return null;
}

function Feedback({ ex, result, onNext, examMode, onOverride }) {
  const ok = result.correct;
  const right = correctOf(ex);
  const rv = examMode ? null : ex.reveal;

  useEffect(() => {
    const k = (e) => { if (e.key === "Enter") onNext(); };
    // Let the Enter that submitted a typed answer finish before listening.
    const t = setTimeout(() => window.addEventListener("keydown", k), 250);
    return () => { clearTimeout(t); window.removeEventListener("keydown", k); };
  }, [onNext]);

  return html`
    <div class=${"feedback " + (ok ? "ok" : "no")}>
      <div class="inner">
        <div class="title">${ok ? (result.overridden ? "✅ Anotado como correcto · Counted as right" : "✅ ¡Correcto! · Correct") : "❌ No era esa · Not quite"}</div>
        ${!ok && right && html`<div class="why"><b>Respuesta correcta:</b> ${right.text}
          ${right.en && !examMode ? html`<span class="fb-en">${right.en}</span>` : ""}</div>`}
        ${!examMode && ex.question && html`<${Why} q=${ex.question} />`}
        ${result.note && html`<div class="why">✏️ ${result.note}</div>`}
        ${rv && (rv.word || rv.es || rv.en) && html`
          <div class="fb-reveal">
            ${rv.word && html`<div><b>${rv.word}</b></div>`}
            ${rv.es && !(!ok && rv.es === right?.text) && html`<div>${rv.es}</div>`}
            ${rv.en && html`<div class="fb-en">${rv.en}</div>`}
          </div>`}
        ${!ok && result.err && html`
          <div>
            <span class=${"errtag " + (result.err.lang ? "lang" : "theory")}>
              ${result.err.lang ? "🗣 " : "🚗 "}${result.err.label} · ${result.err.en}
            </span>
            <div class="why">${result.err.tip}<${En}>${result.err.tipEn}<//></div>
            ${result.err.terms?.length ? html`
              <div class="why">Palabras a repasar: <b>${result.err.terms.slice(0, 3).map((t) => t.head).join(", ")}</b></div>` : null}
            ${result.err.marker ? html`<div class="why">Fíjate en «<b>${result.err.marker}</b>».</div>` : null}
          </div>`}
        ${ok && ex.explain && html`<div class="why">${ex.explain}</div>`}
        ${ex.src && html`<div class="src">${ex.src}</div>`}
        <div style="display:flex;gap:8px;align-items:center">
          ${!ok && ex.allowOverride && html`<button class="btn sm ghost" style="margin-top:12px"
            onClick=${onOverride}>Mi respuesta era correcta<${En}>I was right<//></button>`}
          <button class=${"btn block " + (ok ? "primary" : "")} onClick=${onNext}>Continuar · Next</button>
        </div>
      </div>
    </div>`;
}

/* --------------------------------------------------------------- summary */

function Summary({ stats, onDone, seconds, title, onMistakes }) {
  const [streak, setStreak] = useState(null);
  useEffect(() => { play("done"); streakInfo().then(setStreak); }, []);
  const n = stats.right + stats.wrong;
  const acc = n ? Math.round((stats.right / n) * 100) : 0;
  // What is still open at the end: wrong last time, one line per item.
  const open = new Map();
  for (const a of stats.attempts) open.set(`${a.itemType}:${a.itemId}:${a.kind}`, a);
  const wrong = [...open.values()].filter((a) => !a.correct);
  const lang = wrong.filter((a) => CLASSES[a.errorClass]?.lang).length;
  const say = acc >= 80 ? ["¡Muy bien!", "Great work!"] : acc >= 50 ? ["¡Buen trabajo!", "Good work!"]
    : ["¡Sigues avanzando!", "You keep moving forward!"];
  return html`
    <div class="player">
      ${acc >= 50 && html`<div class="confetti" aria-hidden="true">
        ${Array.from({ length: 24 }, (_, k) => html`<i style=${{
          left: (k * 41) % 100 + "%", animationDelay: (k % 8) * 0.09 + "s",
          background: ["var(--brand)", "var(--accent)", "var(--gold)", "var(--bad)"][k % 4],
        }}></i>`)}</div>`}
      <div class="body" style="padding-top:40px">
        <div style="text-align:center">
          <div class="pop" style="font-size:58px">${acc >= 80 ? "🎉" : acc >= 50 ? "💪" : "🌱"}</div>
          <h2 style="margin:6px 0 2px">${say[0]}<${En}>${say[1]}<//></h2>
          <div class="sub">${`${title ? title + " · " : ""}${Math.max(1, Math.round(seconds / 60))} min · ${n} respuestas`}</div>
        </div>
        <div class="grid3" style="margin-top:22px">
          <div class="kpi"><b>${acc}%</b><span>aciertos<${En}>correct<//></span></div>
          <div class="kpi"><b>${`+${stats.xp}`}</b><span>XP</span></div>
          <div class="kpi"><b>${`${streak?.streak ?? "…"} 🔥`}</b><span>días seguidos<${En}>day streak<//></span></div>
        </div>
        ${wrong.length > 0 && html`
          <div class="card">
            <h3>Para repasar · To review</h3>
            ${wrong.slice(0, 5).map((a) => html`<div class="why" style="font-size:14px;margin-top:8px">
              ${a.ex?.question ? html`<b>${a.ex.question.q.replace(/\s+/g, " ").slice(0, 90)}</b><div>${`→ ${a.ex.question.options[a.ex.question.answer]}`}</div>`
                : html`<b>${a.ex?.reveal?.word || a.ex?.reveal?.es || a.ex?.term?.es || ""}</b>
                    ${a.ex?.reveal?.word ? "" : html`<${En}>${a.ex?.reveal?.en}<//>`}`}</div>`)}
            <div class="sub" style="margin-top:12px">
              ${lang > wrong.length / 2 ? "Casi todo fue por el español, no por la norma." : "Vuelven pronto, en otro formato."}
              <${En}>${lang > wrong.length / 2 ? "Mostly the Spanish, not the rule." : "They come back soon, in another format."}<//>
            </div>
          </div>`}
        <button class="btn primary block" style="margin-top:20px" onClick=${() => onDone(stats)}>Terminar · Done</button>
        ${wrong.length > 0 && onMistakes && html`
          <button class="btn ghost block" style="margin-top:10px" onClick=${onMistakes}>Repasar mis fallos · Review my mistakes</button>`}
      </div>
    </div>`;
}
