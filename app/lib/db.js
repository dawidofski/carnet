import Dexie from "dexie";
import { newCard } from "./fsrs.js";

export const ABILITIES = ["recognition", "comprehension", "production", "listening", "contextual"];
export const ABILITY_LABEL = {
  recognition: "Reconocer",
  comprehension: "Entender en contexto",
  production: "Escribir",
  listening: "Escuchar",
  contextual: "Usar en el examen",
};
export const ABILITY_EN = {
  recognition: "Recognise", comprehension: "Understand in context",
  production: "Write", listening: "Listen", contextual: "Use in the exam",
};

export const db = new Dexie("micarnet");

db.version(1).stores({
  // content (replaceable, keyed by contentVersion)
  topics: "n, slug",
  terms: "id, topic, difficulty, origin, *conf",
  sentences: "id, topic, block, difficulty",
  questions: "id, topic, origin, kind",
  grammar: "id",
  comprehension: "id, topic",
  lexicon: "w",
  // progress (never destroyed by a content update)
  reviews: "key, itemId, itemType, ability, due, state, lapses",
  attempts: "++id, ts, itemId, itemType, correct, errorClass, topic",
  sessions: "date",
  events: "++id, ts, type",
  settings: "key",
});

// v2 only adds a table; existing progress is untouched.
db.version(2).stores({ drafts: "key" });

export const reviewKey = (itemType, itemId, ability) => `${itemType}:${itemId}:${ability}`;

/* ------------------------------------------------------------------ settings */
const SETTINGS_DEFAULT = {
  dailyMinutes: 10,
  theme: "auto",
  hearts: false,
  retention: 0.9,
  speechRate: 0.95,
  speechVoice: null,
  showEnglish: true,
  sounds: true,
  newPerDay: 8,
  onboarded: false,
  examDate: null,        // yyyy-mm-dd, the day he wants the licence by
  examGoalSetOn: null,   // yyyy-mm-dd, so the path can open on schedule
};

export async function getSettings() {
  const rows = await db.settings.toArray();
  const s = { ...SETTINGS_DEFAULT };
  for (const r of rows) s[r.key] = r.value;
  return s;
}
export async function setSetting(key, value) {
  await db.settings.put({ key, value });
}

/* ------------------------------------------------------------------ seeding */
const FILES = ["topics", "terms", "sentences", "questions", "grammar", "comprehension"];

async function fetchJSON(name) {
  const res = await fetch(new URL(`../data/${name}.json`, import.meta.url));
  if (!res.ok) throw new Error(`cannot load ${name}.json (${res.status})`);
  return res.json();
}

/**
 * Load content into IndexedDB. Only touches content tables — progress is
 * never cleared. Re-runs when contentVersion changes.
 */
export async function seedContent(onProgress = () => {}) {
  const meta = await fetchJSON("meta");
  const current = await db.settings.get("contentVersion");
  if (current && current.value === meta.contentVersion) {
    const n = await db.terms.count();
    if (n > 0) return { seeded: false, meta };
  }
  let step = 0;
  for (const name of FILES) {
    onProgress(name, ++step, FILES.length + 1);
    const rows = await fetchJSON(name);
    await db.table(name).clear();
    await db.table(name).bulkPut(rows);
  }
  onProgress("lexicon", ++step, FILES.length + 1);
  const lex = await fetchJSON("lexicon");
  await db.lexicon.clear();
  await db.lexicon.bulkPut(
    Object.entries(lex).map(([w, v]) => ({ w, en: v[0], note: v[1] || null }))
  );
  await db.settings.put({ key: "contentVersion", value: meta.contentVersion });
  await db.settings.put({ key: "contentMeta", value: meta });
  return { seeded: true, meta };
}

/* ------------------------------------------------------------------ reviews */
export async function getCard(itemType, itemId, ability) {
  const key = reviewKey(itemType, itemId, ability);
  const row = await db.reviews.get(key);
  if (row) return row;
  return { key, itemId, itemType, ability, ...newCard() };
}

export async function putCard(card) {
  await db.reviews.put(card);
}

export async function dueCards(limit = 500, now = Date.now()) {
  return db.reviews.where("due").belowOrEqual(now).limit(limit).toArray();
}

export async function countDue(now = Date.now()) {
  return db.reviews.where("due").belowOrEqual(now).count();
}

/* ------------------------------------------------------------------ attempts */
/** Minutes east of UTC at that moment, here. Kept with each answer, so its day and clock time stay what they were. */
export const offsetAt = (ts = Date.now()) => -new Date(ts).getTimezoneOffset();

/* A question left open is not three hours of study. The raw time stays in `ms`
   and `secondsRaw`; the capped time is what a day's `seconds` adds up. */
export const IDLE_CAP_MS = 180000;
export const capMs = (ms) => Math.min(Math.max(0, ms || 0), IDLE_CAP_MS);
export const spent = (ms) => ({ seconds: Math.round(capMs(ms) / 1000), secondsRaw: Math.round((ms || 0) / 1000) });

export async function logAttempt(a) {
  const ts = a.ts ?? Date.now();
  return db.attempts.add({ ...a, ts, off: offsetAt(ts), msCapped: capMs(a.ms) });
}

/* ------------------------------------------------------------------ sessions */
export function todayKey(d = new Date()) {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 10);
}

/** Add to a day's totals; `at` is the moment it happened. */
export async function bumpSession(patch, at = Date.now()) {
  const date = todayKey(new Date(at));
  return db.transaction("rw", db.sessions, async () => {
    const row = (await db.sessions.get(date)) || {
      date, seconds: 0, secondsRaw: 0, xp: 0, answered: 0, correct: 0, newTerms: 0, reviews: 0,
    };
    for (const k of Object.keys(patch)) row[k] = (row[k] || 0) + patch[k];
    await db.sessions.put(row);
    return row;
  });
}

/**
 * Days recorded before the idle cap: keep their total as `secondsRaw` and take
 * the excess of each stored answer off `seconds`. Exam answers are skipped,
 * because the exam's own duration was counted, not theirs. Runs once per day.
 */
export async function capOldSeconds() {
  const old = (await db.sessions.toArray()).filter((r) => r.secondsRaw == null && r.seconds != null);
  if (!old.length) return 0;
  const over = new Map();
  for (const a of await db.attempts.toArray()) {
    if (a.exam || !(a.ms > IDLE_CAP_MS)) continue;
    const day = todayKey(new Date(a.ts));
    over.set(day, (over.get(day) || 0) + Math.round(a.ms / 1000) - IDLE_CAP_MS / 1000);
  }
  await db.sessions.bulkPut(old.map((r) => ({ ...r, secondsRaw: r.seconds, seconds: Math.max(0, r.seconds - (over.get(r.date) || 0)) })));
  return old.length;
}

/**
 * Streak with freezes, worked out from the days studied, so nothing extra has
 * to be stored. You start with one freeze and earn another every 7 days in a
 * row (2 at most). A missed day uses a freeze; without one the streak ends.
 */
export const MAX_FREEZES = 2;
export function computeStreak(doneDays, today = todayKey()) {
  const done = new Set(doneDays);
  const days = [...done].sort();
  let streak = 0, best = 0, freezes = 1;
  const frozen = [];
  if (days.length) {
    const at = (k) => Date.parse(k + "T00:00:00Z");
    for (let t = at(days[0]); t <= at(today); t += 86400000) {
      const k = new Date(t).toISOString().slice(0, 10);
      if (done.has(k)) {
        streak++;
        best = Math.max(best, streak);
        if (streak % 7 === 0) freezes = Math.min(MAX_FREEZES, freezes + 1);
      } else if (k !== today && streak > 0) {
        if (freezes > 0) { freezes--; frozen.push(k); }
        else streak = 0;
      }
    }
  }
  return { streak, best, freezes, frozen, todayDone: done.has(today) };
}

export async function streakInfo() {
  const rows = await db.sessions.orderBy("date").reverse().toArray();
  const days = rows.filter((r) => r.xp > 0).map((r) => r.date);
  return { ...computeStreak(days), days: days.length, rows };
}

/* ------------------------------------------------------------------ drafts
   A session (or exam) in progress, so closing the app never loses your place.
   Kept out of backups: it is only useful on this device, for a short while. */
export const DRAFT_MAX_AGE = 36 * 3600000;

export async function saveDraft(key, value) {
  await db.drafts.put({ key, ts: Date.now(), v: await draftVersion(), value });
}
export async function loadDraft(key, { keepOld = false } = {}) {
  const row = await db.drafts.get(key);
  if (!row) return null;
  if (keepOld) return row.value;
  if (row.v !== await draftVersion() || Date.now() - row.ts > DRAFT_MAX_AGE) {
    await db.drafts.delete(key);
    return null;
  }
  return row.value;
}
export const clearDraft = (key) => db.drafts.delete(key);
const draftVersion = async () => (await db.settings.get("contentVersion"))?.value ?? 0;

/* ------------------------------------------------------- saved questions */
export async function savedQuestions() {
  return (await db.settings.get("savedQuestions"))?.value || [];
}
export async function toggleSaved(id) {
  return db.transaction("rw", db.settings, async () => {
    const cur = await savedQuestions();
    const on = !cur.includes(id);
    await setSetting("savedQuestions", on ? [...cur, id] : cur.filter((x) => x !== id));
    return on;
  });
}

/* ------------------------------------------------------------------ exams
   Only finished exams count. Older versions recorded an exam abandoned after
   one question as "30 of 30, passed"; those are marked once and ignored. */
export async function finishedExams() {
  return (await db.events.where("type").equals("exam").toArray()).filter((e) => !e.incomplete);
}
/** Every exam, the unfinished ones too. */
export async function allExams() {
  return db.events.where("type").equals("exam").toArray();
}
export async function repairOldExams() {
  const all = (await db.events.where("type").equals("exam").toArray()).sort((a, b) => a.ts - b.ts);
  if (!all.some((e) => e.answered == null && e.incomplete == null)) return 0;
  const asked = (await db.attempts.where("itemType").equals("question").toArray()).map((a) => a.ts);
  let marked = 0, prev = 0;
  for (const e of all) {
    if (e.answered == null && e.incomplete == null) {
      const from = Math.max(prev, e.ts - 3 * 3600000);
      const n = asked.filter((t) => t > from && t <= e.ts).length;
      const incomplete = n < e.total || (e.seconds != null && e.seconds < e.total * 2);
      await db.events.update(e.id, { incomplete });
      if (incomplete) marked++;
    }
    prev = e.ts;
  }
  return marked;
}

/* ------------------------------------------------------------------ backup */
const PROGRESS_TABLES = ["reviews", "attempts", "sessions", "events", "settings"];

const DEVICE_ONLY = ["contentVersion", "contentMeta", "preImportSnapshot", "persistState"];

export async function exportBackup() {
  const out = {
    format: "micarnet-backup",
    version: 1,
    exported: new Date().toISOString(),
    data: {},
  };
  for (const t of PROGRESS_TABLES) out.data[t] = await db.table(t).toArray();
  // Belongs to this device, and the snapshot would nest a second backup inside.
  out.data.settings = out.data.settings.filter((r) => !DEVICE_ONLY.includes(r.key));
  out.counts = Object.fromEntries(Object.entries(out.data).map(([k, v]) => [k, v.length]));
  return out;
}

export function validateBackup(obj) {
  const errs = [];
  if (!obj || typeof obj !== "object") errs.push("Not a JSON object.");
  else {
    if (obj.format !== "micarnet-backup") errs.push("Not a Mi Carnet backup file.");
    if (typeof obj.version !== "number") errs.push("Missing version.");
    if (obj.version > 1) errs.push(`Backup version ${obj.version} is newer than this app understands.`);
    if (!obj.data || typeof obj.data !== "object") errs.push("Missing data block.");
    else {
      for (const t of PROGRESS_TABLES) {
        if (obj.data[t] && !Array.isArray(obj.data[t])) errs.push(`${t} is not a list.`);
      }
      const r = obj.data.reviews || [];
      if (r.length && !r.every((x) => x && typeof x.key === "string")) {
        errs.push("reviews rows are missing their key.");
      }
    }
  }
  return { ok: errs.length === 0, errors: errs };
}

/** Compare a backup against what is stored now, without writing anything. */
export async function diffBackup(obj) {
  const d = {};
  for (const t of PROGRESS_TABLES) {
    const incoming = obj.data[t] || [];
    const existing = await db.table(t).count();
    let dup = 0;
    if (t === "reviews") {
      const keys = new Set((await db.reviews.toCollection().primaryKeys()).map(String));
      dup = incoming.filter((x) => keys.has(String(x.key))).length;
    } else if (t === "sessions") {
      const keys = new Set((await db.sessions.toCollection().primaryKeys()).map(String));
      dup = incoming.filter((x) => keys.has(String(x.date))).length;
    } else if (t === "settings") {
      const keys = new Set((await db.settings.toCollection().primaryKeys()).map(String));
      dup = incoming.filter((x) => keys.has(String(x.key))).length;
    }
    d[t] = { incoming: incoming.length, existing, duplicates: dup, new: incoming.length - dup };
  }
  return d;
}

/**
 * Import a backup. mode "replace" wipes progress first; mode "merge" keeps
 * whichever review row was reviewed more recently. A snapshot of the current
 * state is always stored first so an import can be undone.
 */
export async function importBackup(obj, mode = "merge") {
  const v = validateBackup(obj);
  if (!v.ok) throw new Error(v.errors.join(" "));
  const snapshot = await exportBackup();
  await db.settings.put({ key: "preImportSnapshot", value: snapshot });

  await db.transaction("rw", PROGRESS_TABLES.map((t) => db.table(t)), async () => {
    if (mode === "replace") {
      for (const t of PROGRESS_TABLES) {
        if (t === "settings") {
          const keep = await db.settings.bulkGet(["contentVersion", "contentMeta", "preImportSnapshot"]);
          await db.settings.clear();
          await db.settings.bulkPut(keep.filter(Boolean));
        } else {
          await db.table(t).clear();
        }
      }
    }
    for (const t of PROGRESS_TABLES) {
      const rows = obj.data[t] || [];
      if (!rows.length) continue;
      if (t === "attempts" || t === "events") {
        // The same file read twice must not count every answer twice.
        const same = (r) => `${r.ts}|${r.itemId ?? r.type}|${r.kind ?? ""}`;
        const here = new Set((await db.table(t).toArray()).map(same));
        const add = rows.filter((r) => !here.has(same(r)) && here.add(same(r)));
        await db.table(t).bulkAdd(add.map(({ id, ...r }) => r));
      } else if (t === "sessions" && mode === "merge") {
        // A day known on both sides keeps the larger of each figure.
        const existing = await db.sessions.bulkGet(rows.map((r) => r.date));
        await db.sessions.bulkPut(rows.map((r, i) => {
          const out = { ...existing[i], ...r };
          for (const k of Object.keys(existing[i] || {})) {
            if (typeof existing[i][k] === "number") out[k] = Math.max(existing[i][k], r[k] ?? 0);
          }
          return out;
        }));
      } else if (t === "reviews" && mode === "merge") {
        const existing = await db.reviews.bulkGet(rows.map((r) => r.key));
        const win = rows.filter((r, i) => !existing[i] || (r.last || 0) > (existing[i].last || 0));
        await db.reviews.bulkPut(win);
      } else if (t === "settings") {
        await db.settings.bulkPut(rows.filter((r) => !DEVICE_ONLY.includes(r.key)));
      } else {
        await db.table(t).bulkPut(rows);
      }
    }
  });
  // An older backup may hold false exam passes and uncapped days.
  await repairOldExams();
  await capOldSeconds();
  return { restoredFrom: obj.exported, mode };
}

export async function undoImport() {
  const snap = await db.settings.get("preImportSnapshot");
  if (!snap) throw new Error("No snapshot available.");
  await importBackup(snap.value, "replace");
  await db.settings.delete("preImportSnapshot");
}

export async function wipeProgress() {
  for (const t of ["reviews", "attempts", "sessions", "events", "drafts"]) await db.table(t).clear();
  const keep = ["contentVersion", "contentMeta"];
  const rows = await db.settings.toArray();
  await db.settings.bulkDelete(rows.map((r) => r.key).filter((k) => !keep.includes(k)));
}

export async function storageEstimate() {
  if (!navigator.storage?.estimate) return null;
  const e = await navigator.storage.estimate();
  return { usage: e.usage || 0, quota: e.quota || 0 };
}

/* ------------------------------------------------------- persistent storage
   Without this the browser is allowed to evict IndexedDB under storage
   pressure, which would silently wipe every review. Chrome and Safari decide
   from engagement heuristics and usually grant it without a prompt; Firefox
   shows a permission prompt. So we do NOT ask on the very first paint — we
   wait until there is progress worth protecting, which is also when the
   heuristics are most likely to say yes and when a prompt makes sense. */

const PERSIST_KEY = "persistState";
const RETRY_AFTER = 7 * 86400000;
const MAX_AUTO_ASKS = 4;

export async function persistenceState() {
  if (!navigator.storage?.persisted) return { supported: false, granted: false };
  try {
    return { supported: true, granted: await navigator.storage.persisted() };
  } catch {
    return { supported: false, granted: false };
  }
}

/**
 * Ask the browser to keep this site's data.
 * Self-throttling: retries at most once a week, and gives up asking by itself
 * after a few refusals. `force: true` (the Settings button) ignores both.
 */
export async function ensurePersistence({ force = false, minReviews = 5 } = {}) {
  if (!navigator.storage?.persist) return { supported: false, granted: false, asked: false };
  let already = false;
  try {
    already = await navigator.storage.persisted();
  } catch {
    return { supported: false, granted: false, asked: false };
  }
  if (already) return { supported: true, granted: true, asked: false };

  const rec = (await db.settings.get(PERSIST_KEY))?.value || { asks: 0, last: 0 };
  if (!force) {
    if (await db.reviews.count() < minReviews) {
      return { supported: true, granted: false, asked: false, reason: "no-data-yet" };
    }
    if (Date.now() - (rec.last || 0) < RETRY_AFTER) {
      return { supported: true, granted: false, asked: false, reason: "asked-recently" };
    }
    if ((rec.asks || 0) >= MAX_AUTO_ASKS) {
      return { supported: true, granted: false, asked: false, reason: "gave-up" };
    }
  }

  let granted = false;
  try {
    granted = await navigator.storage.persist();
  } catch {
    granted = false;
  }
  await db.settings.put({
    key: PERSIST_KEY,
    value: { asks: (rec.asks || 0) + 1, last: Date.now(), granted },
  });
  return { supported: true, granted, asked: true };
}
