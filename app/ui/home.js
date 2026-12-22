import { html, useState, useEffect, Bar, En } from "./common.js";
import { C } from "../lib/content.js";
import { db, streakInfo, todayKey, loadDraft, savedQuestions } from "../lib/db.js";
import { buildDaily, buildMistakes, buildSaved, openMistakes, allTopicStates, unlockedUpTo } from "../lib/session.js";
import { weekSummary } from "../lib/progress.js";
import { GoalCard } from "./goal.js";

/** One thing to do, one big button. Everything else sits below it. */
export function HomeView({ settings, onStart, onResume, onStartLesson, reload, goal, onToast, onStartExam }) {
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { load(); }, [settings.dailyMinutes, settings.examDate]);

  async function load() {
    const [streak, today, states, draft, wrong, saved, week, plan] = await Promise.all([
      streakInfo(), db.sessions.get(todayKey()), allTopicStates(), loadDraft("session"),
      openMistakes(), savedQuestions(), weekSummary(), buildDaily(settings.dailyMinutes, goal),
    ]);
    setInfo({ streak, today, draft, plan, week, wrong: wrong.length, saved: saved.length, unlocked: unlockedUpTo(states, goal) });
  }

  if (!info) return html`<div class="wrap"><div class="empty">Preparando tu sesión…<${En}>Getting your session ready…<//></div></div>`;

  const { streak, today, draft, plan, week, wrong, saved, unlocked } = info;
  const goalXp = settings.dailyMinutes * 12;
  const xp = today?.xp || 0;
  const done = xp >= goalXp;
  const newWords = plan.exercises.filter((e) => e.type === "term-intro").length;
  const cur = C.topics.find((t) => t.n === unlocked);
  const left = draft ? draft.queue.length - draft.i : 0;
  const saver = streak.frozen[streak.frozen.length - 1];

  const run = async (build, title, kind, empty) => {
    if (busy) return;
    setBusy(true);
    try {
      const ex = await build();
      if (ex.length) onStart(ex, title, kind);
      else onToast(empty);
    } finally { setBusy(false); }
  };

  return html`
    <div class="wrap">
      <div class="card hero" style="margin-top:14px">
        <div class="hero-top">
          <div style="flex:1">
            <h2>${draft ? "Sigue donde lo dejaste" : done ? "¡Objetivo de hoy cumplido!" : "Tu sesión de hoy"}</h2>
            <${En}>${draft ? "Carry on where you left off" : done ? "Today's goal is done!" : "Today's session"}<//>
          </div>
          <div class="hero-streak" title="Días seguidos y congeladores">
            <b>${`🔥 ${streak.streak}`}</b><span>${"❄️".repeat(streak.freezes)}</span></div>
        </div>
        <button class="btn primary block big" disabled=${!draft && !plan.exercises.length}
          onClick=${() => (draft ? onResume(draft) : onStart(plan.exercises, "Sesión de hoy", "daily"))}>
          ${draft ? "Continuar · Continue" : done ? "Un poco más · A bit more" : "Empezar · Start"}</button>
        <div class="sub" style="text-align:center;margin-top:10px">
          ${draft ? `${draft.title} · quedan ${left}` : `unos ${settings.dailyMinutes} min${newWords ? ` · ${newWords} palabras nuevas` : ""}`}
          <${En}>${draft ? `${left} to go` : `about ${settings.dailyMinutes} min${newWords ? ` · ${newWords} new words` : ""}`}<//>
        </div>
        <div style="margin-top:12px"><${Bar} value=${(xp / goalXp) * 100} /></div>
        ${!draft && html`<button class="btn ghost block" style="margin-top:14px" disabled=${busy}
          onClick=${() => run(async () => (await buildDaily(2, goal)).exercises, "2 minutos", "quick", "Nada pendiente · Nothing due")}>
          ⚡ Solo 2 minutos · Just 2 minutes</button>`}
        <div class="tiny" style="text-align:center;margin-top:8px">
          ${streak.todayDone ? "✅ Racha de hoy guardada · Today's streak is safe" : "2 minutos bastan para la racha · 2 minutes keep your streak"}</div>
      </div>

      ${saver && saver >= todayKey(new Date(Date.now() - 2 * 86400000)) && html`
        <div class="banner info">❄️ Un congelador ha salvado tu racha.<${En}>A streak freeze saved your streak.<//></div>`}

      <div class="grid2">
        <button class="tilebtn" disabled=${busy} onClick=${() => run(buildMistakes, "Mis fallos", "mistakes", "No tienes fallos pendientes 🎉")}>
          <span class="ic">🎯</span><b>Mis fallos</b><${En}>My mistakes<//><em>${wrong}</em></button>
        <button class="tilebtn" disabled=${busy} onClick=${() => run(buildSaved, "Guardadas", "saved", "Toca ☆ en una pregunta para guardarla")}>
          <span class="ic">⭐</span><b>Guardadas</b><${En}>Saved questions<//><em>${saved}</em></button>
      </div>

      ${cur && html`
        <button class="card rowbtn" onClick=${() => onStartLesson(cur.n, 0)}>
          <span style="font-size:28px">${cur.icon}</span>
          <span style="flex:1"><b>${`Lección: ${cur.title}`}</b><${En}>${`Lesson: ${cur.titleEn}`}<//></span>
          <span class="go">›</span></button>`}

      ${week.answered > 0 && html`
        <div class="card">
          <h3>Tu semana · Your week</h3>
          ${week.score != null && html`<div style="display:flex;align-items:baseline;gap:10px">
            <b style="font-size:30px">${`${week.score}/30`}</b>
            ${week.change != null && html`<b style=${{ color: week.change >= 0 ? "var(--brand)" : "var(--warn)" }}>
              ${week.change > 0 ? `▲ ${week.change}` : week.change < 0 ? `▼ ${-week.change}` : "="}</b>`}
            <span class="sub" style="flex:1">en el examen, hoy<${En}>your likely exam score today<//></span></div>`}
          <div class="grid3" style="margin-top:10px">
            <div class="kpi"><b>${`${week.days}/7`}</b><span>días<${En}>days<//></span></div>
            <div class="kpi"><b>${week.answered}</b><span>${`respuestas (${week.accuracy}%)`}<${En}>answers<//></span></div>
            <div class="kpi"><b>${week.newWords}</b><span>palabras<${En}>new words<//></span></div>
          </div>
        </div>`}

      <${GoalCard} settings=${settings} reload=${reload} onToast=${onToast} onOpenExam=${onStartExam} />
    </div>`;
}
