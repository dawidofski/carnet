/* The exam goal.
 *
 * Setting a date is not cosmetic. It changes three real things:
 *
 *  1. Scheduling horizon. FSRS optimises for long-term retention, so it will
 *     happily push a card 40 days out. With an exam in three weeks that card
 *     is never seen again before the test. Intervals are capped to land
 *     before the date (see fsrs.review).
 *  2. Unlocking. The sequential 60%-of-the-previous-topic gate is fine with
 *     unlimited time and actively harmful with a deadline — it can leave
 *     whole high-yield topics locked on exam day. With a goal the path opens
 *     on schedule, and in a sprint it opens completely.
 *  3. The daily mix. Close to the exam, breadth of official questions beats
 *     depth on vocabulary.
 */

import { C } from "./content.js";
import { todayKey } from "./db.js";

export const MODES = {
  none:   { label: "Sin fecha", en: "No date",        tone: "info" },
  plan:   { label: "Con tiempo", en: "Plenty of time",       tone: "ok" },
  steady: { label: "En marcha", en: "On the way",        tone: "ok" },
  sprint: { label: "Recta final", en: "Home straight",      tone: "warn" },
  final:  { label: "Última semana", en: "Last week",    tone: "bad" },
  past:   { label: "Fecha pasada", en: "Date passed",     tone: "info" },
};

/** Whole days from today (local) to an ISO yyyy-mm-dd date. */
export function daysUntil(iso, from = new Date()) {
  if (!iso) return null;
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return null;
  const target = new Date(y, m - 1, d);
  const today = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  return Math.round((target - today) / 86400000);
}

export function modeFor(daysLeft) {
  if (daysLeft == null) return "none";
  if (daysLeft < 0) return "past";
  if (daysLeft <= 7) return "final";
  if (daysLeft <= 30) return "sprint";
  if (daysLeft <= 90) return "steady";
  return "plan";
}

/** Beyond this there is no need to compress anything. */
export const CAP_FROM_DAYS = 90;

/**
 * Everything the rest of the app needs to know about the goal.
 * `progress` is optional; without it the pacing fields are null.
 */
export function goalState(settings, progress = null) {
  const iso = settings?.examDate || null;
  const daysLeft = daysUntil(iso);
  const mode = modeFor(daysLeft);
  const set = mode !== "none";

  // Cap scheduling only once the exam is near enough to matter.
  const horizonDays =
    set && daysLeft != null && daysLeft >= 0 && daysLeft <= CAP_FROM_DAYS ? daysLeft : null;

  const g = {
    set, iso, daysLeft, mode, horizonDays,
    label: `${MODES[mode].label} · ${MODES[mode].en}`, tone: MODES[mode].tone,
    startedIso: settings?.examGoalSetOn || null,
    // filled in below when progress is supplied
    officialTotal: null, officialSeen: null, coveragePct: null,
    needPerDay: null, minutesSuggested: null, onTrack: null, verdict: null, verdictEn: null,
    daysSinceSet: null,
  };
  if (!progress) return g;

  const officialTotal = progress.officialTotal ?? 0;
  const officialSeen = Math.min(progress.officialSeen ?? 0, officialTotal);
  g.officialTotal = officialTotal;
  g.officialSeen = officialSeen;
  g.coveragePct = officialTotal ? Math.round((officialSeen / officialTotal) * 100) : 0;

  if (set && daysLeft != null && daysLeft >= 0) {
    const remaining = Math.max(0, officialTotal - officialSeen);
    const days = Math.max(1, daysLeft);
    g.needPerDay = Math.ceil(remaining / days);
    // ~22 s per official question, plus the vocabulary and review around it
    g.minutesSuggested = clampMinutes(Math.ceil((g.needPerDay * 22 * 2.2) / 60));
    // Don't call him behind before he has had a fair chance: a pace verdict
    // needs either a few days of history or some questions actually answered.
    const sinceSet = g.startedIso ? -(daysUntil(g.startedIso) ?? 0) : 0;
    const donePerDay = progress.recentPerDay ?? null;
    const enoughSignal = sinceSet >= 3 || officialSeen >= 10;
    g.daysSinceSet = sinceSet;
    g.onTrack = (donePerDay == null || !enoughSignal)
      ? null
      : donePerDay >= g.needPerDay * 0.85;
    [g.verdict, g.verdictEn] = verdictFor(g, progress);
  }
  return g;
}

function clampMinutes(m) {
  for (const step of [5, 10, 15, 30, 45, 60]) if (m <= step) return step;
  return 60;
}

/** An honest sentence about whether the date is realistic. */
function verdictFor(g, progress) {
  const { daysLeft, needPerDay } = g;
  const est = progress.estimate ?? null;          // out of 30
  const need = C.meta?.exam ? C.meta.exam.questions - C.meta.exam.maxWrong : 27;
  if (daysLeft === 0) return ["Hoy es el día. Repasa solo tus fallos y descansa.", "Today is the day. Review only your mistakes, then rest."];
  if (est != null && est >= need && g.coveragePct >= 60) {
    return ["Vas por encima del aprobado. Mantén el ritmo.", "You are above the pass mark. Keep going."];
  }
  if (needPerDay > 60) {
    return [`Para ver todas las preguntas harían falta ${needPerDay} al día. Es mucho: céntrate en los temas con más peso.`,
      `Seeing every question would take ${needPerDay} a day. That's a lot: focus on the topics that weigh most.`];
  }
  if (needPerDay > 25) {
    return [`Son ${needPerDay} preguntas nuevas al día. Es exigente, pero se puede.`, `${needPerDay} new questions a day. Demanding, but doable.`];
  }
  return [`Con ${needPerDay} preguntas nuevas al día llegas a tiempo.`, `${needPerDay} new questions a day gets you there in time.`];
}

/**
 * Budget split for the daily session, by how close the exam is.
 *
 * These are CUMULATIVE spend thresholds, not slice sizes: each pass runs until
 * total spend passes its mark, so they must ascend. `newMat` is the odd one
 * out — it scales how many new items may be introduced, where 0.15 is normal.
 *
 * In the last week the weakness pass gets the largest share on purpose. By
 * then nothing new will stick, and the things he keeps getting wrong are the
 * only ones still worth moving.
 */
export function mixFor(mode) {
  switch (mode) {
    case "final":  return { review: 0.40, weak: 0.70, theory: 0.98, newMat: 0 };
    case "sprint": return { review: 0.38, weak: 0.62, theory: 0.92, newMat: 0.06 };
    case "steady": return { review: 0.40, weak: 0.60, theory: 0.88, newMat: 0.12 };
    default:       return { review: 0.40, weak: 0.60, theory: 0.85, newMat: 0.15 };
  }
}

/**
 * How far along the path the learner should be allowed to go.
 * Without a goal this is the original sequential gate. With one, the path
 * also opens on a schedule so no topic is still locked on exam day.
 */
export function unlockTarget(states, goal) {
  const total = C.topics.length;
  let sequential = 0;
  for (const s of states) {
    if (s.progress >= 60) sequential = s.n;
    else break;
  }
  sequential = Math.min(total, sequential + 1);
  if (!goal?.set || goal.mode === "past") return sequential;
  if (goal.mode === "sprint" || goal.mode === "final") return total;

  // Open the path in step with the calendar, from the day the goal was set.
  const startIso = goal.startedIso || todayKey();
  const span = Math.max(1, (daysUntil(goal.iso, new Date(startIso)) ?? 1));
  const elapsed = Math.max(0, span - (goal.daysLeft ?? 0));
  const byCalendar = Math.ceil(total * (elapsed / span)) + 1;
  return Math.min(total, Math.max(sequential, byCalendar));
}

/** Topics ranked by how much of the official exam they actually carry. */
export function topicWeight(n) {
  const t = C.topics.find((x) => x.n === n);
  return t?.counts?.official || 0;
}

export function highYieldTopics(limit = 5) {
  return [...C.topics]
    .sort((a, b) => (b.counts?.official || 0) - (a.counts?.official || 0))
    .slice(0, limit)
    .map((t) => t.n);
}
