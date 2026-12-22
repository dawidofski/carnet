import { html, useState, useEffect, Bar, En } from "./common.js";
import { C, termsOf, officialOf } from "../lib/content.js";
import { allTopicStates, unlockedUpTo } from "../lib/session.js";
import { GoalStrip } from "./goal.js";
import { highYieldTopics } from "../lib/goal.js";

const OFFSETS = ["o2", "", "o3", "o4", "o3", "", "o1", ""];

/**
 * Which topic to put at the top of the path.
 * Without a deadline that is simply the furthest topic unlocked. With one —
 * and especially in a sprint, where every topic is unlocked at once — it is
 * the heaviest topic he has covered least, because that is where the next
 * hour of study pays most.
 */
function pickFocus(states, unlocked, goal, heavy) {
  const open = states.filter((s) => s.n <= unlocked);
  if (!open.length) return states[0];
  if (!goal?.set) return open[open.length - 1];
  const cover = (s) => s.official ? s.officialSeen / s.official : 1;
  const ranked = [...open].sort((a, b) => {
    const ha = heavy.has(a.n) ? 0 : 1, hb = heavy.has(b.n) ? 0 : 1;
    return ha - hb || cover(a) - cover(b) || a.progress - b.progress;
  });
  return ranked[0];
}

/** How many lesson nodes a topic gets — about four terms per lesson. */
export function lessonCount(n) {
  const t = termsOf(n).length;
  return Math.max(2, Math.min(8, Math.ceil(t / 4)));
}

export function PathView({ onStartLesson, onStartCheckpoint, goal = null }) {
  const [states, setStates] = useState(null);
  const [open, setOpen] = useState(null);

  useEffect(() => { allTopicStates().then(setStates); }, [goal && goal.iso]);

  if (!states) return html`<div class="wrap"><div class="empty">Cargando tu camino…<${En}>Loading your path…<//></div></div>`;

  const unlocked = unlockedUpTo(states, goal);
  const heavy = new Set(highYieldTopics(5));
  const currentTopic = pickFocus(states, unlocked, goal, heavy);
  // The whole path: every topic weighted by how much it holds (words + official questions).
  const size = (st) => (st.terms || 0) + (st.official || 0) || 1;
  const overall = Math.round(states.reduce((n, st) => n + st.progress * size(st), 0) /
    states.reduce((n, st) => n + size(st), 0));

  return html`
    <div class="wrap path">
      <${GoalStrip} settings=${{ examDate: goal && goal.iso, examGoalSetOn: goal && goal.startedIso }} />
      <div class="card" style="background:linear-gradient(135deg,var(--brand),#1f9e78);border:0;color:#fff">
        <div style="font-size:12px;font-weight:800;letter-spacing:.08em;opacity:.85">TU CAMINO · YOUR PATH</div>
        <h2 style="color:#fff;font-size:20px;margin:4px 0 2px">
          ${C.topics.find((t) => t.n === currentTopic.n)?.icon} ${C.topics.find((t) => t.n === currentTopic.n)?.title}<${En}>${C.topics.find((t) => t.n === currentTopic.n)?.titleEn}<//>
        </h2>
        <div style="opacity:.9;font-size:14px">
          ${`${currentTopic.progress}% del tema · palabras ${currentTopic.wordsPct ?? 0}% · preguntas acertadas ${currentTopic.officialRight}/${currentTopic.official}`}
        </div>
        <div class="bar" style="margin-top:12px;background:rgba(255,255,255,.25)">
          <i style=${{ width: currentTopic.progress + "%", background: "#fff" }}></i>
        </div>
        <div style="display:flex;justify-content:space-between;margin-top:12px;font-size:13px;font-weight:700;opacity:.95">
          <span>Camino completo · Whole path</span><span>${overall}%</span>
        </div>
        <div class="bar" style="margin-top:6px;background:rgba(255,255,255,.25)">
          <i style=${{ width: overall + "%", background: "#fff" }}></i>
        </div>
      </div>

      ${C.topics.map((t) => {
        const st = states.find((s) => s.n === t.n) || { progress: 0, terms: 0 };
        const locked = t.n > unlocked;
        const count = lessonCount(t.n);
        const done = Math.floor((st.progress / 100) * count);
        return html`
          <section class=${"path-topic" + (locked ? " locked" : "")} key=${t.n}>
            <div class="head" onClick=${() => setOpen(open === t.n ? null : t.n)}>
              <span class="ic">${t.icon}</span>
              <span class="t">
                <b>${`${t.n}. ${t.title}`}</b>
                <span>${locked ? "🔒 Avanza en el tema anterior · Finish more of the topic before" : t.titleEn}</span>
              </span>
              <span style="text-align:right">
                <b style="font-size:14px">${st.progress}%</b>
                <div class="tiny">
                  ${goal && goal.set && heavy.has(t.n)
                    ? html`<span style="color:var(--warn);font-weight:800">★ ${st.official} oficiales</span>`
                    : html`${st.terms} palabras`}
                </div>
              </span>
            </div>

            ${!locked && html`
              <div class="nodes">
                <div class="trail"></div>
                ${Array.from({ length: count }, (_, k) => {
                  const state = k < done ? "done" : k === done ? "current" : "locked";
                  return html`
                    <div class=${"node-row " + OFFSETS[k % OFFSETS.length]} key=${k}>
                      <button class=${"node " + state} disabled=${state === "locked"}
                        onClick=${() => onStartLesson(t.n, k)}
                        aria-label=${`Tema ${t.n}, lección ${k + 1}`}>
                        ${state === "current" && k === done && t.n === unlocked
                          ? html`<span class="start-bubble">EMPEZAR · START</span>` : null}
                        ${state === "done" ? "★" : state === "current" ? t.icon : "🔒"}
                        ${state === "current" && html`<span class="ring"></span>`}
                      </button>
                    </div>`;
                })}
                <div class="node-row">
                  <button class=${"node exam" + (done >= count ? "" : " locked")}
                    disabled=${done < count}
                    onClick=${() => onStartCheckpoint(t.n)}
                    aria-label=${`Control del tema ${t.n}`}>🏁
                    <span class="node-label">Control · Test</span>
                  </button>
                </div>
              </div>`}

            ${open === t.n && html`
              <div class="card tight">
                <div class="tiny">CONTENIDO · CONTENTS</div>
                <div class="grid3" style="margin-top:8px">
                  <div class="kpi"><b>${t.counts.terms}</b><span>palabras</span></div>
                  <div class="kpi"><b>${t.counts.official}</b><span>oficiales</span></div>
                  <div class="kpi"><b>${t.counts.sentences}</b><span>frases</span></div>
                </div>
                <div class="srcline">Manual DGT Lectura Fácil, páginas ${t.pages[0]}–${t.pages[1]}</div>
              </div>`}
          </section>`;
      })}

      <div class="card" style="margin-top:28px;text-align:center">
        <div style="font-size:30px">🏆</div>
        <h2>Examen final<${En}>Final exam<//></h2>
        <div class="sub">30 preguntas oficiales, 3 fallos como máximo.<${En}>30 official questions, 3 mistakes at most.<//></div>
        <button class="btn primary block" style="margin-top:14px"
          onClick=${() => onStartCheckpoint(null)}>Hacer un simulacro · Practice exam</button>
      </div>
    </div>`;
}
