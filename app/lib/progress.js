/* Exam-readiness estimate and the weekly summary. Pure functions over the log. */
import { C } from "./content.js";
import { finishedExams, db } from "./db.js";

const WEEK = 7 * 86400000;

/**
 * Expected score out of 30 as of time `at`: the last three finished exams if
 * there are any, otherwise accuracy on official questions, held back while
 * few different ones have been seen. `enough` says whether to trust it.
 */
export function estimateAt(attempts, exams, at = Date.now()) {
  const done = exams.filter((e) => e.ts <= at).sort((a, b) => a.ts - b.ts).slice(-3);
  const off = attempts.filter((a) => a.origin === "official" && a.ts <= at);
  const right = off.filter((a) => a.correct).length;
  const seen = new Set(off.map((a) => C.alias.get(a.itemId) || a.itemId)).size;
  const acc = off.length ? right / off.length : 0;
  const share = done.length
    ? done.reduce((s, e) => s + (e.total - e.wrong) / e.total, 0) / done.length
    : acc * (0.6 + 0.4 * Math.min(1, seen / 250));
  return { score: Math.round(share * 30), enough: done.length > 0 || off.length >= 20, seen, answered: off.length, right };
}

export async function weekSummary(now = Date.now()) {
  const [attempts, exams, sessions] = await Promise.all([
    db.attempts.toArray(), finishedExams(), db.sessions.toArray(),
  ]);
  const cur = estimateAt(attempts, exams, now);
  const before = estimateAt(attempts, exams, now - WEEK);
  const real = attempts.filter((a) => a.ts > now - WEEK && a.itemType !== "term-intro" && a.fmt !== "chunk");
  const days = sessions.filter((s) => s.xp > 0 && Date.parse(s.date + "T12:00:00") > now - WEEK);
  return {
    score: cur.enough ? cur.score : null,
    change: cur.enough && before.enough ? cur.score - before.score : null,
    days: days.length, answered: real.length,
    accuracy: real.length ? Math.round((real.filter((a) => a.correct).length / real.length) * 100) : 0,
    newWords: days.reduce((n, s) => n + (s.newTerms || 0), 0),
  };
}
