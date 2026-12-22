import { html, useState, useEffect, useRef, Bar, OriginBadge, En, ZoomImage, SaveButton } from "./common.js";
import { C } from "../lib/content.js";
import {
  db, finishedExams, saveDraft, loadDraft, clearDraft, getCard, putCard, logAttempt, bumpSession,
} from "../lib/db.js";
import { review, gradeFrom } from "../lib/fsrs.js";
import { buildExam } from "../lib/session.js";
import { splitAttempts, classifyError, CLASSES } from "../lib/classify.js";
import { play } from "../lib/fx.js";
import { Why } from "./player.js";

const MINUTES = 30;
const DRAFT = "exam";
const maxWrong = () => C.meta?.exam?.maxWrong ?? 3;
const clock = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
const photo = (img) => new URL(img, new URL("../../media/", import.meta.url)).href;

/**
 * Close an exam: unanswered questions count as wrong, like in the real one.
 * Answers only reach the log and the review schedule here, so an abandoned
 * exam leaves no trace in the statistics.
 */
async function gradeExam(run, settings, goal) {
  const attempts = [];
  const now = Date.now();
  for (const id of run.ids) {
    const q = C.byId.get(id);
    const chosen = run.answers[id];
    const correct = chosen === q.answer;
    const ms = run.ms[id] || 0;
    const a = {
      itemId: id, itemType: "question", topic: q.topic, correct, ms, hinted: false,
      errorClass: null, grammarId: null, kind: "contextual", fmt: "question", origin: q.origin, exam: true,
    };
    if (chosen == null) { attempts.push({ ...a, unanswered: true, q }); continue; }
    if (!correct) a.errorClass = (await classifyError({ question: q, chosenIndex: chosen, ms, hinted: false })).cls;
    await putCard(review(await getCard("question", id, "contextual"), gradeFrom(correct, ms, false, 19800), now,
      { retention: settings.retention, horizonDays: goal?.horizonDays ?? null }));
    await logAttempt(a);
    attempts.push({ ...a, chosen, q });
  }
  const answered = attempts.filter((a) => !a.unanswered);
  const right = attempts.filter((a) => a.correct).length;
  const wrong = run.ids.length - right;
  const rec = {
    ts: now, type: "exam", total: run.ids.length, answered: answered.length, wrong, passed: wrong <= maxWrong(),
    seconds: Math.min(MINUTES * 60, Math.round((now - run.startedAt) / 1000)), split: splitAttempts(answered),
  };
  await db.events.add(rec);
  await bumpSession({ xp: right * 10, answered: answered.length, correct: right, seconds: rec.seconds });
  return { ...rec, attempts };
}

export function ExamView({ settings, goal, onExit, onMistakes, refresh }) {
  const [run, setRun] = useState(null);
  const [draft, setDraft] = useState(null);
  const [result, setResult] = useState(null);
  const [history, setHistory] = useState([]);

  useEffect(() => {
    finishedExams().then((l) => setHistory(l.sort((a, b) => b.ts - a.ts).slice(0, 10)));
    loadDraft(DRAFT).then((d) => setDraft(d && d.ids.every((id) => C.byId.has(id)) ? d : null));
  }, [run, result]);

  function start() {
    const t = Date.now();
    setResult(null);
    setRun({ ids: buildExam(String(t)).map((q) => q.id), answers: {}, ms: {}, at: 0, startedAt: t, endsAt: t + MINUTES * 60000 });
  }
  async function finish(r) {
    const res = await gradeExam(r, settings, goal);
    await clearDraft(DRAFT);
    setResult(res);
    setRun(null);
    play(res.passed ? "done" : "wrong");
    refresh?.();
  }
  async function quit() {
    await clearDraft(DRAFT);
    setRun(null);
  }

  if (run) return html`<${ExamRun} start=${run} onFinish=${finish} onQuit=${quit} />`;
  if (result) return html`<${ExamResult} result=${result} onAgain=${start} onExit=${onExit} onMistakes=${onMistakes} />`;

  const n = C.meta?.exam?.questions ?? 30;
  const passRate = history.length ? Math.round((history.filter((h) => h.passed).length / history.length) * 100) : 0;
  return html`
    <div class="wrap">
      <div class="card" style="margin-top:14px;text-align:center">
        <div style="font-size:46px">🏁</div>
        <h2>Simulacro de examen<${En}>Practice exam<//></h2>
        <div class="sub">${`${n} preguntas · ${MINUTES} minutos · máximo ${maxWrong()} fallos`}
          <${En}>${`${n} questions · ${MINUTES} minutes · ${maxWrong()} mistakes at most`}<//></div>
        <div class="banner warn" style="text-align:left;margin-top:16px">
          Como en la DGT: sin pistas ni traducciones, y las respuestas correctas se ven al final.
          <${En}>Like the real one: no hints or translations, and you see the right answers at the end.<//>
        </div>
        ${draft && html`<button class="btn primary block" style="margin-top:16px" onClick=${() => setRun(draft)}>
          ${draft.endsAt > Date.now() ? `Seguir examen · Resume (${clock(Math.round((draft.endsAt - Date.now()) / 1000))})`
            : "Ver resultado · See result"}</button>`}
        <button class=${"btn block " + (draft ? "ghost" : "primary")} style="margin-top:12px" onClick=${start}>
          ${draft ? "Empezar otro · Start a new one" : "Empezar examen · Start"}</button>
      </div>
      ${history.length > 0 && html`
        <div class="card">
          <h3>Tus simulacros · Your exams</h3>
          <div class="grid3" style="margin-bottom:10px">
            <div class="kpi"><b>${history.length}</b><span>hechos<${En}>done<//></span></div>
            <div class="kpi"><b>${`${passRate}%`}</b><span>aprobados<${En}>passed<//></span></div>
            <div class="kpi"><b>${Math.min(...history.map((h) => h.wrong))}</b><span>mejor (fallos)<${En}>fewest mistakes<//></span></div>
          </div>
          <div class="list">${history.map((h) => html`
            <div class="row">
              <div class="g"><b>${`${h.passed ? "✅ Apto" : "❌ No apto"} · ${h.total - h.wrong}/${h.total}`}</b>
                <span>${new Date(h.ts).toLocaleDateString("es-ES")}</span></div>
              <span class=${"pill " + (h.passed ? "mastered" : "learning")}>${`${h.wrong} fallos`}</span>
            </div>`)}</div>
        </div>`}
    </div>`;
}

/** The exam itself: move freely, change answers, no feedback until the end. */
function ExamRun({ start, onFinish, onQuit }) {
  const [run, setRun] = useState(start);
  const [now, setNow] = useState(Date.now());
  const [ask, setAsk] = useState(null);          // "finish" | "quit"
  const shownAt = useRef(Date.now());
  const closing = useRef(false);
  const latest = useRef(run);
  const top = useRef(null);
  latest.current = run;

  const left = Math.max(0, Math.ceil((run.endsAt - now) / 1000));
  const q = C.byId.get(run.ids[run.at]);
  const done = Object.keys(run.answers).length;
  const missing = run.ids.length - done;
  const lastOne = run.at === run.ids.length - 1;

  // Counts against the wall clock, so time keeps passing in the background.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, []);
  useEffect(() => { if (left === 0) close(); }, [left]);
  useEffect(() => { if (!closing.current) saveDraft(DRAFT, run).catch(() => {}); }, [run]);
  useEffect(() => { shownAt.current = Date.now(); if (top.current) top.current.scrollTop = 0; }, [run.at]);

  function close() {
    if (closing.current) return;
    closing.current = true;
    onFinish(latest.current);
  }
  const choose = (k) => {
    const spent = Date.now() - shownAt.current;
    shownAt.current = Date.now();
    setRun((r) => ({ ...r, answers: { ...r.answers, [q.id]: k }, ms: { ...r.ms, [q.id]: (r.ms[q.id] || 0) + spent } }));
  };
  const go = (at) => { setAsk(null); setRun((r) => ({ ...r, at })); };

  return html`
    <div class="player exam-run" ref=${top}>
      <header>
        <button class="btn sm ghost" aria-label="Salir · Exit" onClick=${() => setAsk("quit")}>✕</button>
        <${Bar} value=${(done / run.ids.length) * 100} />
        <b class=${"exam-clock" + (left < 300 ? " low" : "")}>${`⏱ ${clock(left)}`}</b>
      </header>
      <div class="body" key=${q.id}>
        <div class="tiny" style="margin-bottom:6px">${`Pregunta ${run.at + 1} de ${run.ids.length}`}</div>
        <h2 class="q-prompt" style="white-space:pre-line">${q.q}</h2>
        ${q.img && html`<${ZoomImage} src=${photo(q.img)} />`}
        <div class="options">${q.options.map((o, k) => html`
          <button class=${"opt" + (run.answers[q.id] === k ? " sel" : "")} onClick=${() => choose(k)}>
            <span class="k">${"ABCD"[k]}</span><span>${o}</span></button>`)}</div>
        <div class="exam-grid">${run.ids.map((id, k) => html`
          <button class=${(k === run.at ? "cur " : "") + (run.answers[id] != null ? "ans" : "")}
            aria-label=${`Pregunta ${k + 1}`} onClick=${() => go(k)}>${k + 1}</button>`)}</div>
      </div>
      <div class="exam-foot"><div class="inner">
        <button class="btn" aria-label="Anterior · Previous" disabled=${run.at === 0} onClick=${() => go(run.at - 1)}>←</button>
        <button class="btn primary" style="flex:1" onClick=${() => (lastOne ? setAsk("finish") : go(run.at + 1))}>
          ${lastOne ? "Entregar · Hand in" : "Siguiente · Next"}</button>
      </div></div>
      ${ask && html`
        <div class="sheet-back" style="z-index:90" onClick=${() => setAsk(null)}>
          <div class="sheet" onClick=${(e) => e.stopPropagation()}>
            <h2>${ask === "quit" ? "¿Salir del examen?" : "¿Entregar el examen?"}
              <${En}>${ask === "quit" ? "Leave the exam?" : "Hand in the exam?"}<//></h2>
            <div class="sub">
              ${ask === "quit" ? "Si sales, este examen no cuenta para nada."
                : missing ? `Te faltan ${missing} preguntas. Sin contestar cuentan como fallo.` : "Has contestado todas."}
              <${En}>${ask === "quit" ? "If you leave, this exam doesn't count for anything."
                : missing ? `${missing} questions are unanswered. They count as mistakes.` : "You have answered them all."}<//>
            </div>
            <button class="btn primary block" style="margin-top:16px" onClick=${() => (ask === "quit" ? setAsk(null) : close())}>
              ${ask === "quit" ? "Seguir · Keep going" : "Entregar · Hand in"}</button>
            <button class="btn ghost block" style="margin-top:10px"
              onClick=${() => { if (ask === "quit") { closing.current = true; onQuit(); } else setAsk(null); }}>
              ${ask === "quit" ? "Salir · Leave" : "Volver a revisar · Check again"}</button>
          </div>
        </div>`}
    </div>`;
}

function ExamResult({ result, onAgain, onExit, onMistakes }) {
  const wrongOnes = result.attempts.filter((a) => !a.correct);
  const [tab, setTab] = useState(wrongOnes.length ? "fallos" : "temas");
  const byTopic = new Map();
  for (const a of result.attempts) {
    const r = byTopic.get(a.topic) || { right: 0, total: 0 };
    r.total++;
    if (a.correct) r.right++;
    byTopic.set(a.topic, r);
  }
  const weak = [...byTopic.entries()].map(([n, r]) => ({ n, ...r, pct: Math.round((r.right / r.total) * 100) }))
    .sort((a, b) => a.pct - b.pct);
  const right = result.total - result.wrong;

  return html`
    <div class="wrap">
      <div class="card" style="margin-top:14px;text-align:center">
        <div style="font-size:52px">${result.passed ? "🎉" : "📚"}</div>
        <h2 style="font-size:22px">${result.passed ? "¡Apto!" : "No apto, todavía"}
          <${En}>${result.passed ? "Passed!" : "Not passed yet"}<//></h2>
        <div class="sub">${`${right} de ${result.total} correctas · máximo ${maxWrong()} fallos`}
          <${En}>${`${right} of ${result.total} correct · ${maxWrong()} mistakes allowed`}<//>
          ${result.answered < result.total && html`<div>${`${result.total - result.answered} sin contestar · unanswered`}</div>`}</div>
        <div style="margin-top:14px"><${Bar} value=${(right / result.total) * 100} cls=${result.passed ? "" : "warn"} /></div>
        ${result.answered > right && html`<button class="btn primary block" style="margin-top:16px"
          onClick=${onMistakes}>Repasar mis fallos · Review my mistakes</button>`}
      </div>
      <div class="chipbar" style="margin:12px 0">
        ${[["fallos", `Fallos · Mistakes (${wrongOnes.length})`], ["temas", "Por tema · By topic"], ["tipo", "Tipo de fallo · Kind"]].map(([k, l]) => html`
          <button class=${"chip" + (tab === k ? " on" : "")} onClick=${() => setTab(k)}>${l}</button>`)}
      </div>
      ${tab === "fallos" && (!wrongOnes.length ? html`<div class="empty">Ningún fallo. 🎉</div>` : wrongOnes.map((a) => html`
        <div class="card tight">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <${OriginBadge} origin=${a.q.origin} /><${SaveButton} id=${a.q.id} /></div>
          <div style="font-weight:650;margin:8px 0">${a.q.q}<${En}>${a.q.qEn}<//></div>
          ${a.q.img && html`<${ZoomImage} src=${photo(a.q.img)} />`}
          <div class="banner bad" style="margin:6px 0">
            ${a.unanswered ? "Sin contestar · Unanswered" : `❌ ${a.q.options[a.chosen]}`}
            ${!a.unanswered && html`<${En}>${a.q.optionsEn?.[a.chosen]}<//>`}</div>
          <div class="banner ok" style="margin:6px 0">${`✅ ${a.q.options[a.q.answer]}`}<${En}>${a.q.optionsEn?.[a.q.answer]}<//></div>
          <${Why} q=${a.q} />
        </div>`))}
      ${tab === "temas" && html`<div class="card">${weak.map((w) => html`
        <div class="ability"><span style="font-size:12.5px">${C.topics.find((t) => t.n === w.n)?.title}</span>
          <${Bar} value=${w.pct} cls=${w.pct >= 80 ? "" : w.pct >= 50 ? "accent" : "warn"} /><em>${`${w.right}/${w.total}`}</em></div>`)}</div>`}
      ${tab === "tipo" && html`<div class="card">
        ${!result.split.total ? html`<div class="sub">Nada que analizar. 👏</div>` : html`
          <div class="ability"><span>🗣 Español</span><${Bar} value=${result.split.langPct} cls="accent" /><em>${result.split.lang}</em></div>
          <div class="ability"><span>🚗 Teoría</span><${Bar} value=${result.split.theoryPct} cls="warn" /><em>${result.split.theory}</em></div>
          ${result.split.byClass.map(([cls, n]) => html`
            <div class="row" style="margin-top:8px"><div class="g"><b>${`${CLASSES[cls]?.label || cls} · ${CLASSES[cls]?.en || ""}`}</b>
              <span>${CLASSES[cls]?.tip || ""}<${En}>${CLASSES[cls]?.tipEn}<//></span></div><span class="pill">${n}</span></div>`)}`}</div>`}
      <div style="display:flex;gap:10px;margin:18px 0 30px">
        <button class="btn" style="flex:1" onClick=${onAgain}>Otro · Again</button>
        <button class="btn" style="flex:1" onClick=${onExit}>Volver · Back</button>
      </div>
    </div>`;
}
