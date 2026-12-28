import { render } from "preact";
import { html, useState, useEffect, useCallback, useRef, Toast, useToast } from "./ui/common.js";
import { db, seedContent, getSettings, streakInfo, todayKey, ensurePersistence, saveDraft, clearDraft, repairOldExams, capOldSeconds } from "./lib/db.js";
import { loadContent, C, officialOf, pick } from "./lib/content.js";
import { goalState } from "./lib/goal.js";
import { buildLesson, buildMistakes, exQuestion } from "./lib/session.js";
import { setSounds } from "./lib/fx.js";
import { settleExpiredExam } from "./lib/exam.js";
import { native } from "./lib/native.js";
import { startSharing } from "./lib/share.js";
import * as speech from "./lib/speech.js";
import { HomeView } from "./ui/home.js";
import { PathView } from "./ui/path.js";
import { VocabView } from "./ui/vocab.js";
import { StatsView } from "./ui/stats.js";
import { SettingsView } from "./ui/settings.js";
import { ExamView } from "./ui/exam.js";
import { Player } from "./ui/player.js";

const TABS = [
  ["home", "🏠", "Hoy", "Today"],
  ["path", "🗺️", "Camino", "Path"],
  ["vocab", "📖", "Palabras", "Words"],
  ["exam", "🏁", "Examen", "Exam"],
  ["stats", "📊", "Progreso", "Progress"],
];

function boot(msg, p) {
  const m = document.getElementById("boot-msg");
  const b = document.getElementById("boot-bar");
  if (m) m.textContent = msg;
  if (b) b.style.width = p + "%";
}

function App({ initial }) {
  const [tab, setTab] = useState("home");
  const [settings, setSettings] = useState(initial.settings);
  const [player, setPlayer] = useState(null);
  const [streak, setStreak] = useState(initial.streak);
  const [xp, setXp] = useState(initial.xp);
  const [msg, toast] = useToast();
  const [nonce, setNonce] = useState(0);
  const goal = goalState(settings);

  // Header figures only: does not rebuild the screen being shown.
  const refreshCounts = useCallback(async () => {
    setStreak((await streakInfo()).streak);
    setXp((await db.sessions.get(todayKey()))?.xp || 0);
  }, []);

  const reload = useCallback(async () => {
    const s = await getSettings();
    setSettings(s);
    applySettings(s);
    await refreshCounts();
    setNonce((n) => n + 1);
  }, []);

  // The phone's back button pauses a session instead of closing the app.
  const playing = useRef(null);
  playing.current = player;
  useEffect(() => {
    const back = () => { if (playing.current) pausePlayer(); };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, []);
  // Android's back: close what is on top, then the session, then go to Hoy.
  // False means there is nothing left to go back to.
  globalThis.micarnetBack = () => {
    const top = document.querySelector(".zoom-x") || document.querySelector(".sheet-back");
    if (top) { top.click(); return true; }
    if (playing.current) { history.back(); return true; }
    if (tab === "home" || document.querySelector(".exam-run")) return false;
    setTab("home");
    return true;
  };
  useEffect(() => {
    if (player && !history.state?.playing) history.pushState({ playing: true }, "");
    if (!player && history.state?.playing) history.back();
  }, [player]);

  function start(exercises, title, kind) {
    setPlayer({ exercises, title, kind, id: Date.now() });
  }
  function resume(d) {
    setPlayer({ exercises: d.queue, initial: d, title: d.title, kind: d.kind, id: Date.now() });
  }
  async function pausePlayer() {
    const kept = playing.current && !playing.current.exam;
    setPlayer(null);
    await reload();
    if (kept) toast("Guardado: sigue cuando quieras · Saved");
  }
  async function startMistakes() {
    const ex = await buildMistakes();
    if (ex.length) return start(ex, "Mis fallos", "mistakes");
    setPlayer(null);
    await reload();
    toast("No tienes fallos pendientes 🎉");
  }

  async function startLesson(topicN, lessonIdx) {
    const ex = await buildLesson(topicN, String(lessonIdx));
    if (!ex.length) return toast("Este tema todavía no tiene contenido.");
    start(ex, `Tema ${topicN}`, "lesson");
  }

  async function startCheckpoint(topicN) {
    if (topicN == null) { setTab("exam"); return; }
    const pool = officialOf(topicN);
    if (!pool.length) return toast("Este tema aún no tiene preguntas oficiales.");
    const qs = pick(pool, Math.min(10, pool.length), String(Date.now())).map(exQuestion);
    setPlayer({ exercises: qs, title: `Control · tema ${topicN}`, kind: "checkpoint", exam: true, id: Date.now() });
  }

  async function finishPlayer() {
    setPlayer(null);
    await reload();
    // There is now progress worth keeping; ensurePersistence throttles itself.
    ensurePersistence().catch(() => {});
  }

  if (player) {
    const { title, kind, exam } = player;
    return html`<div><${Player} key=${player.id} exercises=${player.exercises} initial=${player.initial} title=${title}
      settings=${settings} goal=${goal} examMode=${!!exam} onDone=${finishPlayer}
      onPause=${exam ? null : pausePlayer} onMistakes=${exam ? null : startMistakes}
      onSave=${exam ? null : (d) => (d ? saveDraft("session", { ...d, title, kind }) : clearDraft("session")).catch(() => {})} /></div>`;
  }

  return html`
    <div>
      <div class="appbar">
        <div class="inner">
          <h1>🚦 Mi Carnet</h1>
          <span class="spacer"></span>
          <span class="stat fire">🔥 ${streak}</span>
          <span class="stat xp">⚡ ${xp}</span>
          <button class="btn sm ghost" onClick=${() => setTab("settings")} aria-label="Ajustes">⚙️</button>
        </div>
      </div>

      <main key=${tab + nonce}>
        ${tab === "home" && html`<${HomeView} settings=${settings} reload=${reload} goal=${goal}
          onToast=${toast} onStart=${start} onResume=${resume} onStartLesson=${startLesson}
          onStartExam=${() => setTab("exam")} />`}
        ${tab === "path" && html`<${PathView} goal=${goal} onStartLesson=${startLesson}
          onStartCheckpoint=${startCheckpoint} />`}
        ${tab === "vocab" && html`<${VocabView} />`}
        ${tab === "exam" && html`<${ExamView} settings=${settings} goal=${goal} refresh=${refreshCounts} onMistakes=${startMistakes} onExit=${() => setTab("home")} />`}
        ${tab === "stats" && html`<${StatsView} goal=${goal} />`}
        ${tab === "settings" && html`<${SettingsView} settings=${settings} reload=${reload} onToast=${toast} />`}
      </main>

      <nav class="nav">
        ${TABS.map(([k, ic, label, en]) => html`
          <button class=${tab === k ? "on" : ""} onClick=${() => setTab(k)}>
            <span class="ic">${ic}</span>
            <span>${label}</span><span class="kick-en">${en}</span>
          </button>`)}
      </nav>

      <${Toast} msg=${msg} />
    </div>`;
}

function applySettings(s) {
  speech.setVoice(s.speechVoice);
  setSounds(s.sounds);
  document.body.classList.toggle("no-en", s.showEnglish === false);
  applyTheme(s.theme);
}

function applyTheme(theme) {
  const el = document.documentElement;
  native?.theme(theme);
  if (theme === "auto") el.removeAttribute("data-theme");
  else el.setAttribute("data-theme", theme);
}

async function main() {
  try {
    boot("Preparando la base de datos…", 12);
    await db.open();

    boot("Cargando el contenido DGT…", 25);
    await seedContent((name, i, n) => boot(`Cargando ${name}…`, 25 + (i / n) * 45));

    boot("Indexando…", 76);
    await loadContent();

    await repairOldExams();
    await capOldSeconds();
    const settings = await getSettings();
    await settleExpiredExam(settings, goalState(settings));
    applySettings(settings);

    boot("Casi listo…", 92);
    const [s, today] = await Promise.all([streakInfo(), db.sessions.get(todayKey())]);

    render(
      html`<${App} initial=${{ settings, streak: s.streak, xp: today?.xp || 0 }} />`,
      document.getElementById("root")
    );

    // Returning users: protect existing progress without blocking the first paint.
    setTimeout(() => ensurePersistence().catch(() => {}), 2500);

    // The Android app carries its files itself, and shares the study figures.
    if (native) startSharing().catch((err) => console.error("[share]", err));

    if (!native && "serviceWorker" in navigator && location.protocol !== "file:") {
      navigator.serviceWorker.register(new URL("../sw.js", import.meta.url), {
        scope: new URL("./", new URL("../", import.meta.url)).pathname,
      }).catch(() => {});
    }
  } catch (err) {
    console.error(err);
    document.getElementById("root").innerHTML = `
      <div style="padding:28px;font-family:system-ui;max-width:640px;margin:0 auto">
        <h1>No se ha podido iniciar</h1>
        <p style="color:#666">${String(err && err.message || err)}</p>
        <p style="color:#666">Si usas modo privado, el navegador puede estar bloqueando la base de datos local.
        Prueba en una ventana normal.</p>
      </div>`;
  }
}

main();
