/* Study figures for other apps on the phone (Android app only).
 *
 * The page cannot be asked anything while the app is closed, so after every
 * save the rows that changed are handed to Android, which keeps its own copy
 * and works out the answers itself (android/…/Figures.kt). At start the two are
 * compared, and everything is handed over again if they differ.
 */
import { db } from "./db.js";
import { C } from "./content.js";
import { native } from "./native.js";

const DIRTY = "shareDirty";
const TABLES = ["attempts", "sessions", "events", "reviews", "settings"];
const isAnswer = (a) => a.itemType !== "term-intro" && a.fmt !== "chunk";
const nul = (v) => (v === undefined ? null : v);

/* One row each, as Android keeps it. What is not known is null, never 0. */
export const answerRow = (a) => ({
  id: a.id, ts: a.ts, off: a.off ?? -new Date(a.ts).getTimezoneOffset(), correct: !!a.correct, ms: nul(a.ms),
  topic: nul(a.topic), errorClass: nul(a.errorClass), origin: nul(a.origin), type: nul(a.itemType), exam: a.exam === true ? true : null,
});
export const dayRow = (s) => ({
  date: s.date, seconds: nul(s.seconds), secondsRaw: nul(s.secondsRaw), newTerms: nul(s.newTerms), reviews: nul(s.reviews), xp: nul(s.xp),
});
export function examRow(e) {
  const finished = !e.incomplete && e.finished !== false;
  // Only finished exams from before this was recorded are known to be complete.
  const answered = e.answered ?? (finished ? e.total : null);
  const unanswered = answered == null || e.total == null ? null : e.total - answered;
  return {
    id: e.id, ts: e.ts, off: e.off ?? -new Date(e.ts).getTimezoneOffset(), startedAt: nul(e.startedAt), total: nul(e.total), answered, unanswered,
    // The app's own `wrong` counts blanks for a finished exam; here they are apart.
    wrong: e.wrong == null ? null : finished ? e.wrong - (unanswered || 0) : e.wrong,
    passed: finished && e.passed === true, seconds: nul(e.seconds), finished,
  };
}
const cardRow = (r) => ({ key: r.key, due: r.due });
const counts = (r) => typeof r.due === "number" && C.byId.has(r.itemId);

async function everything() {
  const [attempts, sessions, events, reviews] = await Promise.all([
    db.attempts.toArray(), db.sessions.toArray(), db.events.where("type").equals("exam").toArray(), db.reviews.toArray(),
  ]);
  return {
    attempts: attempts.filter(isAnswer).map(answerRow), days: sessions.map(dayRow),
    exams: events.map(examRow), cards: reviews.filter(counts).map(cardRow),
  };
}
async function about() {
  return {
    v: 1, topics: Object.fromEntries(C.topics.map((t) => [t.n, t.title])),
    examDate: (await db.settings.get("examDate"))?.value ?? null,
  };
}
const send = (o) => native.share(JSON.stringify(o));

export async function shareAll() {
  localStorage.setItem(DIRTY, "1");
  if (send({ ...(await about()), full: true, ...(await everything()) })) localStorage.removeItem(DIRTY);
}

/** Hand over the rows with these keys; a key that is gone is said to be gone. */
async function shareSome(keys) {
  const read = async (t) => {
    const ids = [...keys[t]];
    const rows = await db.table(t).bulkGet(ids);
    return { rows: rows.filter(Boolean), gone: ids.filter((_, i) => !rows[i]) };
  };
  const [a, s, e, r] = [await read("attempts"), await read("sessions"), await read("events"), await read("reviews")];
  return send({
    ...(await about()), full: false,
    attempts: a.rows.filter(isAnswer).map(answerRow), days: s.rows.map(dayRow),
    exams: e.rows.filter((x) => x.type === "exam").map(examRow), cards: r.rows.filter(counts).map(cardRow),
    gone: { attempts: a.gone, days: s.gone, exams: e.gone, cards: r.gone },
  });
}

let keys = null, timer = null, busy = Promise.resolve();
const fresh = () => Object.fromEntries(TABLES.map((t) => [t, new Set()]));

/** Send what is waiting now. */
export function flush() {
  clearTimeout(timer);
  timer = null;
  if (!keys) return busy;
  const now = keys;
  keys = null;
  busy = busy.then(async () => {
    const many = TABLES.reduce((n, t) => n + now[t].size, 0) > 400;
    if (many) return shareAll();
    if (await shareSome(now) && !keys) localStorage.removeItem(DIRTY);
  }).catch((err) => console.error("[share]", err));    // DIRTY stays, so the next start sends it all
  return busy;
}

/** Watch the tables, whoever writes to them. Call once, after the content is loaded. */
export async function startSharing() {
  if (!native) return;
  const mark = (table, key) => {
    if (table === "settings" && key !== "examDate") return;
    localStorage.setItem(DIRTY, "1");
    keys = keys || fresh();
    keys[table].add(key);
    clearTimeout(timer);
    timer = setTimeout(flush, 60);
  };
  // Dexie's hooks fire inside the transaction, so wait until it is really saved.
  const watch = (table, key, tx) => { if (key !== undefined) tx.on("complete", () => mark(table, key)); };
  for (const t of TABLES) {
    db.table(t).hook("creating", function (key, _row, tx) {
      if (key !== undefined) watch(t, key, tx);
      else this.onsuccess = (k) => watch(t, k, tx);
    });
    db.table(t).hook("updating", (_c, key, _row, tx) => { watch(t, key, tx); });
    db.table(t).hook("deleting", (key, _row, tx) => { watch(t, key, tx); });
  }
  document.addEventListener("visibilitychange", () => { if (document.hidden) flush(); });

  const has = JSON.parse(native.shared() || "{}");
  const all = await everything();
  const same = ["attempts", "days", "exams", "cards"].every((t) => has[t] === all[t].length);
  // A new phone is told at once that there is nothing yet, so readers get an answer.
  if (!has.given || !same || localStorage.getItem(DIRTY)) await shareAll();
}
