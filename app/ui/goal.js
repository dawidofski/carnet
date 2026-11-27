import { html, useState, useEffect, Bar } from "./common.js";
import { C } from "../lib/content.js";
import { db, setSetting, todayKey, reviewKey } from "../lib/db.js";
import { goalState, daysUntil, highYieldTopics, topicWeight } from "../lib/goal.js";

const PRESETS = [
  ["1 mes", 30], ["2 meses", 60], ["3 meses", 90], ["6 meses", 182],
];

const fmt = (iso) => {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  const s = new Date(y, m - 1, d).toLocaleDateString("es-ES",
    { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  // Spanish capitalises only the first letter, not every word.
  return s.charAt(0).toUpperCase() + s.slice(1);
};

const isoPlus = (days) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 10);
};

/** Pacing numbers that need the database. */
export async function goalProgress() {
  const attempts = await db.attempts.toArray();
  const official = attempts.filter((a) => a.origin === "official");
  const seen = new Set(official.map((a) => a.itemId)).size;
  const right = official.filter((a) => a.correct).length;
  const exams = await db.events.where("type").equals("exam").toArray();
  const since = Date.now() - 7 * 86400000;
  const recent = official.filter((a) => a.ts > since);
  const recentNew = new Set(recent.map((a) => a.itemId)).size;
  const examAcc = exams.length
    ? exams.slice(-3).reduce((s, e) => s + (e.total - e.wrong) / e.total, 0) / Math.min(3, exams.length)
    : null;
  const acc = official.length ? right / official.length : 0;
  const coverage = Math.min(1, seen / 250);
  return {
    officialTotal: C.questions.filter((q) => q.origin === "official").length,
    officialSeen: seen,
    recentPerDay: recentNew / 7,
    estimate: Math.round((examAcc ?? acc * (0.6 + 0.4 * coverage)) * 30),
    exams: exams.length,
  };
}

/** The editor: presets, a date field, and a clear button. */
export function GoalEditor({ settings, reload, onToast, compact = false }) {
  const [val, setVal] = useState(settings.examDate || "");
  useEffect(() => setVal(settings.examDate || ""), [settings.examDate]);
  const today = todayKey();

  async function save(iso) {
    if (!iso) return;
    if (iso < today) { onToast?.("Esa fecha ya ha pasado"); return; }
    await setSetting("examDate", iso);
    if (!settings.examGoalSetOn || settings.examDate !== iso) {
      await setSetting("examGoalSetOn", today);
    }
    onToast?.("Objetivo guardado");
    reload();
  }

  async function clear() {
    await setSetting("examDate", null);
    await setSetting("examGoalSetOn", null);
    onToast?.("Objetivo quitado");
    reload();
  }

  return html`
    <div>
      ${!compact && html`<div class="sub" style="margin-bottom:10px">
        Elige el día en el que quieres tener el carnet. La app ajusta el ritmo,
        abre los temas a tiempo y se asegura de que repasas todo <b>antes</b> de esa fecha.
      </div>`}
      <div class="chipbar" style="margin-bottom:10px">
        ${PRESETS.map(([label, days]) => {
          const iso = isoPlus(days);
          return html`<button class=${"chip" + (val === iso ? " on" : "")}
            onClick=${() => { setVal(iso); save(iso); }}>${label}</button>`;
        })}
      </div>
      <div style="display:flex;gap:8px;align-items:center">
        <input class="search" type="date" min=${today} value=${val} style="flex:1"
          onInput=${(e) => setVal(e.target.value)} />
        <button class="btn primary" disabled=${!val || val === settings.examDate}
          onClick=${() => save(val)}>Guardar</button>
      </div>
      ${settings.examDate && html`
        <button class="btn ghost block" style="margin-top:10px" onClick=${clear}>
          Quitar el objetivo</button>`}
    </div>`;
}

/** The headline card: days left, pace, and an honest verdict. */
export function GoalCard({ settings, reload, onToast, onOpenExam }) {
  const [prog, setProg] = useState(null);
  const [editing, setEditing] = useState(false);
  useEffect(() => { goalProgress().then(setProg); }, [settings.examDate]);

  const g = goalState(settings, prog);

  if (!g.set) {
    return html`
      <div class="card">
        <h3>¿Para cuándo quieres el carnet?</h3>
        ${editing
          ? html`<${GoalEditor} settings=${settings} reload=${reload} onToast=${onToast} />`
          : html`
            <div class="sub">
              Pon una fecha y el camino se adapta: ritmo diario, qué temas se abren y cuándo,
              y repasos que caen siempre <b>antes</b> del examen.
            </div>
            <button class="btn primary block" style="margin-top:12px"
              onClick=${() => setEditing(true)}>Poner una fecha</button>`}
      </div>`;
  }

  if (g.mode === "past") {
    return html`
      <div class="card">
        <div style="font-size:30px">📅</div>
        <h2>Tu fecha era el ${fmt(g.iso)}</h2>
        <div class="sub">¿Qué tal fue?</div>
        <div style="display:flex;gap:10px;margin-top:12px">
          <button class="btn primary" style="flex:1" onClick=${async () => {
            await setSetting("examDate", null);
            await setSetting("examGoalSetOn", null);
            onToast?.("¡Enhorabuena! 🎉");
            reload();
          }}>Aprobé 🎉</button>
          <button class="btn" style="flex:1" onClick=${() => setEditing(true)}>Nueva fecha</button>
        </div>
        ${editing && html`<div style="margin-top:12px">
          <${GoalEditor} settings=${settings} reload=${reload} onToast=${onToast} compact=${true} />
        </div>`}
      </div>`;
  }

  const pct = g.coveragePct ?? 0;
  const need = C.meta?.exam ? C.meta.exam.questions - C.meta.exam.maxWrong : 27;
  const ready = prog && prog.estimate >= need;

  return html`
    <div class="card" style=${{
      background: g.mode === "final" ? "linear-gradient(135deg,#e2574c,#c0392b)"
        : g.mode === "sprint" ? "linear-gradient(135deg,#e8a33d,#d4870f)"
        : "linear-gradient(135deg,#4b7bec,#3867d6)",
      border: 0, color: "#fff",
    }}>
      <div style="display:flex;align-items:flex-start;gap:12px">
        <div>
          <div style="font-size:12px;font-weight:800;letter-spacing:.08em;opacity:.85">
            ${g.label.toUpperCase()}
          </div>
          <h2 style="color:#fff;font-size:26px;margin:2px 0 0;letter-spacing:-.02em">
            ${g.daysLeft === 0 ? "¡Hoy es el día!"
              : `${g.daysLeft} día${g.daysLeft === 1 ? "" : "s"}`}
          </h2>
          <div style="opacity:.9;font-size:13.5px">${fmt(g.iso)}</div>
        </div>
        <span style="flex:1"></span>
        <button class="btn sm" style="background:rgba(255,255,255,.2);color:#fff;box-shadow:none"
          onClick=${() => setEditing(!editing)}>✏️</button>
      </div>

      ${prog && html`
        <div style="margin-top:14px">
          <div style="display:flex;justify-content:space-between;font-size:12.5px;opacity:.9">
            <span>Preguntas oficiales vistas</span>
            <span>${g.officialSeen} / ${g.officialTotal}</span>
          </div>
          <div class="bar" style="margin-top:5px;background:rgba(255,255,255,.25)">
            <i style=${{ width: pct + "%", background: "#fff" }}></i>
          </div>
        </div>
        <div style="margin-top:12px;font-size:13.5px;line-height:1.5;opacity:.95">
          ${g.verdict}
        </div>
        ${g.onTrack != null && html`
          <div style=${{
            marginTop: "10px", fontSize: "13px", fontWeight: 700,
            background: "rgba(255,255,255,.18)", padding: "8px 11px", borderRadius: "10px",
          }}>
            ${g.onTrack ? "✅ Vas al ritmo que necesitas"
              : `⚠️ Vas por debajo del ritmo: ${Math.round((prog.recentPerDay || 0))}/día frente a ${g.needPerDay} que harían falta`}
          </div>`}
        ${ready && html`
          <div style="margin-top:10px;font-size:13px;font-weight:700">
            🎯 Ahora mismo rondarías ${prog.estimate}/30 — el aprobado está en ${need}.
          </div>`}`}

      ${editing && html`
        <div style="margin-top:14px;background:var(--surface);color:var(--text);
                    padding:14px;border-radius:14px">
          <${GoalEditor} settings=${settings} reload=${reload} onToast=${onToast} compact=${true} />
        </div>`}
    </div>`;
}

/** A small strip for the path header. */
export function GoalStrip({ settings }) {
  const g = goalState(settings);
  if (!g.set || g.mode === "past") return null;
  const hy = highYieldTopics(4);
  return html`
    <div class=${"banner " + (g.mode === "final" ? "bad" : g.mode === "sprint" ? "warn" : "info")}>
      <b>${g.daysLeft === 0 ? "Hoy es el examen." : `Quedan ${g.daysLeft} días.`}</b>
      ${g.mode === "sprint" || g.mode === "final"
        ? html` Todos los temas están abiertos: ve a por los que más pesan en el examen —
            ${hy.map((n) => C.topics.find((t) => t.n === n)?.title).join(", ")}.`
        : html` El camino se abre a tiempo para esa fecha.`}
    </div>`;
}

export { goalState, topicWeight };
