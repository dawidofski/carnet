/* Closing a practice exam, however it ends.
 *
 *   finished    handed in, or the clock reached zero with the exam on screen.
 *               Blanks count as wrong, as in the real one.
 *   unfinished  left early, or never come back to before the time was up.
 *               Kept as unfinished: never a pass, never in the averages.
 *
 * The answers given count as study in both cases, at the moment they were
 * given, so days and sittings come out right.
 */
import { C } from "./content.js";
import {
  db, getCard, putCard, logAttempt, bumpSession, loadDraft, clearDraft, capMs, offsetAt,
} from "./db.js";
import { review, gradeFrom } from "./fsrs.js";
import { splitAttempts, classifyError } from "./classify.js";

export const EXAM_MINUTES = 30;
export const EXAM_DRAFT = "exam";
export const maxWrong = () => C.meta?.exam?.maxWrong ?? 3;

export function newExam(questions, now = Date.now()) {
  return {
    ids: questions.map((q) => q.id), answers: {}, ms: {}, when: {}, at: 0,
    startedAt: now, endsAt: now + EXAM_MINUTES * 60000,
  };
}

/** Write one exam to the log. `at` is the moment it ended. */
export async function closeExam(run, { finished, settings, goal = null, at = Date.now() }) {
  const end = Math.max(run.startedAt, Math.min(at, run.endsAt));
  const attempts = [];
  for (const id of run.ids) {
    const q = C.byId.get(id);
    if (!q) continue;                                // left the pool since
    const chosen = run.answers[id];
    const correct = chosen === q.answer;
    const ms = run.ms[id] || 0;
    const ts = run.when?.[id] ?? end;
    const a = {
      ts, itemId: id, itemType: "question", topic: q.topic, correct, ms, hinted: false,
      errorClass: null, grammarId: null, kind: "contextual", fmt: "question", origin: q.origin, exam: true,
    };
    if (chosen == null) { attempts.push({ ...a, unanswered: true, q }); continue; }
    if (!correct) a.errorClass = (await classifyError({ question: q, chosenIndex: chosen, ms, hinted: false })).cls;
    await putCard(review(await getCard("question", id, "contextual"), gradeFrom(correct, ms, false, 19800), ts,
      { retention: settings.retention, horizonDays: goal?.horizonDays ?? null }));
    await logAttempt(a);
    await bumpSession({ xp: correct ? 10 : 0, answered: 1, correct: correct ? 1 : 0 }, ts);
    attempts.push({ ...a, chosen, q });
  }
  const answered = attempts.filter((a) => !a.unanswered);
  const right = answered.filter((a) => a.correct).length;
  const total = run.ids.length;
  const wrong = finished ? total - right : answered.length - right;
  const rec = {
    ts: end, off: offsetAt(end), type: "exam", startedAt: run.startedAt, total, answered: answered.length, wrong,
    finished, incomplete: !finished, passed: finished && wrong <= maxWrong(),
    seconds: Math.round((end - run.startedAt) / 1000), split: splitAttempts(answered),
  };
  await db.events.add(rec);
  // Time looked at, blanks included, with each question capped like everywhere else.
  const looked = run.ids.map((id) => run.ms[id] || 0);
  await bumpSession({
    seconds: Math.round(looked.reduce((n, ms) => n + capMs(ms), 0) / 1000),
    secondsRaw: Math.round(looked.reduce((n, ms) => n + ms, 0) / 1000),
  }, end);
  await clearDraft(EXAM_DRAFT);
  return { ...rec, attempts };
}

/** An exam whose time ran out while the app was closed: it was left early. */
export async function settleExpiredExam(settings, goal = null, now = Date.now()) {
  // Taken out in one go, so it can never be written down twice.
  const run = await db.transaction("rw", db.drafts, async () => {
    const d = await loadDraft(EXAM_DRAFT, { keepOld: true });
    if (!d || d.endsAt > now) return null;
    await clearDraft(EXAM_DRAFT);
    return d;
  });
  if (!run) return null;
  const last = Math.max(run.startedAt, ...Object.values(run.when || {}));
  return closeExam(run, { finished: false, settings, goal, at: last });
}
