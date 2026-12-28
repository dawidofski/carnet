// The web side of the Android app, in a real browser with a stand-in for Android.
//   node tests/native.mjs            check
//   node tests/native.mjs --write    also renew what the Kotlin tests read (after changing share.js)
// Needs Playwright with Chromium. The backups were made by the export button of two published versions.
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const KOTLIN = path.join(ROOT, 'android/app/src/test/resources/shared.json');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = createServer((q, r) => {
  const f = path.join(ROOT, decodeURIComponent(q.url.split('?')[0]).replace(/\/$/, '/index.html'));
  if (!f.startsWith(ROOT) || !existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': TYPES[path.extname(f)] ?? 'application/octet-stream' }); r.end(readFileSync(f));
});
await new Promise((ok) => server.listen(0, ok));
const URL_ = `http://localhost:${server.address().port}/`;

let bad = 0;
const is = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) bad++;
  console.log(`${ok ? 'ok   ' : 'WRONG'} ${name}${ok ? '' : `\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`}`);
};

/** Keeps rows as Store.kt does, across reloads. */
const STAND_IN = () => {
  const load = () => JSON.parse(sessionStorage.getItem('phone') || '{"attempts":{},"days":{},"exams":{},"cards":{}}');
  const id = { attempts: 'id', days: 'date', exams: 'id', cards: 'key' };
  window.said = [];
  window.phone = load;
  window.MiCarnetAndroid = {
    share(text) {
      const o = JSON.parse(text), p = o.full ? { attempts: {}, days: {}, exams: {}, cards: {} } : load();
      for (const t in id) { for (const r of o[t] || []) p[t][r[id[t]]] = r; for (const k of o.gone?.[t] || []) delete p[t][k]; }
      p.examDate = o.examDate; p.topics = o.topics;
      sessionStorage.setItem('phone', JSON.stringify(p)); window.said.push(o); return true;
    },
    shared() { const p = load(); return JSON.stringify({ given: !!sessionStorage.getItem('phone'), ...Object.fromEntries(Object.keys(id).map((t) => [t, Object.keys(p[t]).length])) }); },
    voices: () => '[{"voiceURI":"v","name":"v","lang":"es-ES"}]', speak: (n) => setTimeout(() => micarnetAnswer(n, true)), hush() {}, theme() {}, version: () => 'test',
    save(n, name, text) { window.saved = { name, text }; setTimeout(() => micarnetAnswer(n, true)); }, remind: () => true,
  };
};
/** Waits until it is so, however slow the machine; what it then is, is compared by `is`. */
async function until(f, seconds = 30) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) { try { if (await f()) return true; } catch { /* not yet */ } await new Promise((ok) => setTimeout(ok, 100)); }
  return false;
}
const browser = await chromium.launch();
async function phone({ native = true, time } = {}) {
  const c = await browser.newContext({ viewport: { width: 400, height: 860 }, timezoneId: 'Europe/Madrid', serviceWorkers: 'block' });
  const p = await c.newPage();
  p.setDefaultTimeout(8000);
  p.on('pageerror', (e) => { bad++; console.log('WRONG page error', String(e)); });
  if (native) await p.addInitScript(STAND_IN);
  if (time) await p.clock.install({ time: new Date(time) });
  p.start = async () => { await p.goto(URL_); await p.locator('.btn.big').waitFor({ timeout: 40000 }); if (native) await until(() => p.evaluate(() => sessionStorage.getItem('phone') && !localStorage.getItem('shareDirty'))); await p.waitForTimeout(150); };
  p.kept = () => p.evaluate(() => window.phone());
  p.raw = (f) => p.evaluate(f);
  await p.start();
  return p;
}
const settings = (p) => p.locator('button[aria-label=Ajustes]').click();
async function restore(p, file, how) {
  await settings(p);
  const [chooser] = await Promise.all([p.waitForEvent('filechooser'), p.getByRole('button', { name: /^Restaurar/ }).click()]);
  await chooser.setFiles(path.join(ROOT, 'tests/fixtures', file));
  await p.getByRole('button', { name: how }).click();
  await p.getByText('Copia restaurada').waitFor();
  await until(() => p.evaluate(() => !localStorage.getItem('shareDirty')));
}
const read = (f) => JSON.parse(readFileSync(path.join(ROOT, 'tests/fixtures', f)));

const tests = {
  async import() {
    const p = await phone({ time: '2026-12-15T10:00:00+01:00' });
    await restore(p, 'backup.json', 'Fusionar');
    const f = read('backup.json').data;
    const has = () => p.evaluate(async () => { const { db } = await import('/app/lib/db.js'); return { attempts: await db.attempts.toArray(), reviews: await db.reviews.toArray(), sessions: await db.sessions.toArray(), events: await db.events.toArray() }; });
    const bare = (l) => l.map(({ id, ...r }) => r);
    let db = await has();
    is('import: every answer is back as it was', bare(db.attempts), bare(f.attempts));
    is('import: every review card is back', db.reviews, f.reviews);
    is('import: the exam is back', bare(db.events).map((e) => [e.ts, e.wrong, e.total, e.answered]), f.events.map((e) => [e.ts, e.wrong, e.total, e.answered]));
    is('import: days keep their figures', db.sessions.map((s) => [s.date, s.secondsRaw, s.xp, s.newTerms, s.reviews]), f.sessions.map((s) => [s.date, s.seconds, s.xp, s.newTerms, s.reviews]));
    // One question was left open for three hours that day.
    const over = f.attempts.filter((a) => a.ms > 180000 && new Date(a.ts).getUTCDate() === 11).reduce((n, a) => n + Math.round(a.ms / 1000) - 180, 0);
    is('import: idle time is taken off an old day', db.sessions[1].seconds, f.sessions[1].seconds - over);
    is('import: and that left a believable figure', over > 10000 && db.sessions[1].seconds < 600, true);
    const kept = await p.kept();
    is('import: Android has every row', [kept.attempts, kept.days, kept.exams].map((x) => Object.keys(x).length), [f.attempts.length, f.sessions.length, f.events.length]);
    if (process.argv.includes('--write')) writeFileSync(KOTLIN, JSON.stringify({ v: 1, full: true, topics: kept.topics, examDate: kept.examDate, ...Object.fromEntries(['attempts', 'days', 'exams', 'cards'].map((t) => [t, Object.values(kept[t])])) }, null, 1) + '\n');
    const k = JSON.parse(readFileSync(KOTLIN));
    is('import: what the Kotlin tests read is what is handed over', ['attempts', 'days', 'exams'].map((t) => k[t]), ['attempts', 'days', 'exams'].map((t) => Object.values(kept[t])));

    await p.start();
    is('start: nothing is sent when Android is up to date', await p.evaluate(() => window.said.length), 0);
    await restore(p, 'backup.json', 'Fusionar');
    db = await has();
    is('import: the same file twice adds nothing', [db.attempts.length, db.events.length, db.sessions.map((s) => s.secondsRaw)], [f.attempts.length, f.events.length, f.sessions.map((s) => s.seconds)]);

    await settings(p);
    await p.getByRole('button', { name: /^Descargar/ }).click();
    await until(() => p.evaluate(() => !!window.saved));
    const saved = await p.evaluate(() => window.saved);
    const back = JSON.parse(saved.text);
    is('export: Android is given the file, with everything and nothing of this phone', [/^mi-carnet-backup-.*\.json$/.test(saved.name), back.data.attempts.length, back.data.settings.some((s) => /content|Snapshot/.test(s.key))], [true, f.attempts.length, false]);
  },
  async importOld() {
    const p = await phone({ time: '2026-12-15T10:00:00+01:00' });
    is('old backup: it holds a false pass', read('backup-before-exam-fix.json').data.events.map((e) => [e.passed, e.wrong]), [[true, 0]]);
    await restore(p, 'backup-before-exam-fix.json', 'Reemplazar');
    const e = Object.values((await p.kept()).exams);
    is('old backup: the exam left after one answer is unfinished, not a pass', e.map((x) => [x.finished, x.passed, x.answered]), [[false, false, null]]);
    await p.start();
    is('old backup: the content is still there afterwards', await p.evaluate(async () => (await import('/app/lib/content.js')).C.questions.length > 1000), true);
  },
  async live() {
    const p = await phone({ time: '2026-12-15T10:00:00+01:00' });
    is('a new phone: Android is told at once, before any answer', await p.evaluate(() => [window.said.length, window.said[0]?.full, window.said[0]?.attempts.length]), [1, true, 0]);
    await p.locator('.btn.big').click();
    let answered = 0, idle = false;
    const left = () => p.locator('.player .bar i').getAttribute('style');
    for (let n = 0; n < 14 && answered < 4; n++) {
      const was = await left(), question = await p.locator('.body .opt').count() > 0;
      const wait = question && answered === 1 && !idle ? (idle = true, 3600e3) : 20e3;
      await p.clock.setSystemTime(new Date(await p.evaluate(() => Date.now()) + wait));
      if (question) { await p.locator('.body .opt').first().click(); await p.locator('.feedback .btn.block').click(); answered++; } else await p.locator('.body .btn.primary.block').first().click();
      await until(async () => await left() !== was);
    }
    await until(async () => Object.keys((await p.kept()).attempts).length === 4 && await p.evaluate(() => !localStorage.getItem('shareDirty')));
    const k = await p.kept(), day = k.days['2026-12-15'], a = Object.values(k.attempts);
    is('answers reach Android while studying', a.length, 4);
    is('idle time: raw is kept, the day counts at most 180 s', [day.secondsRaw - day.seconds > 3300, day.secondsRaw > 3600, day.seconds < 480], [true, true, true]);
    is('idle time: both are on the answer', await p.evaluate(async () => { const { db } = await import('/app/lib/db.js'); return (await db.attempts.toArray()).map((x) => x.msCapped === Math.min(x.ms, 180000) && x.off === 60); }), [true, true, true, true]);
    await p.evaluate(async () => { const { db } = await import('/app/lib/db.js'); await db.attempts.update(1, { correct: true }); await db.settings.put({ key: 'examDate', value: '2027-03-01' }); });
    await until(async () => (await p.kept()).examDate);
    const after = await p.kept();
    is('a changed answer and the exam date reach Android', [after.attempts[1].correct, after.examDate], [true, '2027-03-01']);
    await p.evaluate(async () => (await import('/app/lib/db.js')).wipeProgress());
    await until(async () => !Object.keys((await p.kept()).attempts).length && !(await p.kept()).examDate);
    const none = await p.kept();
    is('deleting all progress empties Android too', [none.attempts, none.days, none.exams, none.cards, none.examDate].map((x) => (x ? Object.keys(x).length : x)), [0, 0, 0, 0, null]);
    // A save that never arrived, as when the app is killed at that moment.
    await p.evaluate(async () => { const { db } = await import('/app/lib/db.js'); MiCarnetAndroid.share = () => false; await db.sessions.put({ date: '2026-12-01', xp: 5, seconds: 9 }); });
    await p.waitForTimeout(300);
    await p.start();
    is('what did not arrive is sent at the next start', Object.keys((await p.kept()).days), ['2026-12-01']);
    is('back: from another tab to Hoy, then out', [await p.evaluate(() => { document.querySelectorAll('.nav button')[2].click(); return new Promise((ok) => setTimeout(() => ok(micarnetBack()), 200)); }), (await p.waitForTimeout(200), await p.evaluate(() => micarnetBack()))], [true, false]);
  },
  async exams() {
    const p = await phone({ time: '2026-12-15T10:00:00+01:00' });
    const exam = () => p.evaluate(() => document.querySelectorAll('.nav button')[3].click());
    const right = async (n) => { for (let i = 0; i < n; i++) {
      const k = await p.evaluate(async () => { const { C } = await import('/app/lib/content.js'); const t = document.querySelector('.exam-run .q-prompt').textContent.trim(), os = [...document.querySelectorAll('.exam-run .opt span:last-child')].map((e) => e.textContent).join(); return C.questions.find((q) => q.q.trim() === t && q.options.join() === os).answer; });
      await p.clock.setSystemTime(new Date(await p.evaluate(() => Date.now()) + 10e3));
      await p.locator('.exam-run .opt').nth(k).click(); const at = await p.locator('.exam-run .tiny').innerText(); await p.locator('.exam-foot .primary').click(); await until(async () => await p.locator('.sheet').count() || await p.locator('.exam-run .tiny').innerText() !== at); } };
    const all = async () => Object.values((await p.kept()).exams).map((e) => [e.finished, e.passed, e.answered, e.wrong, e.unanswered, e.total]);
    await exam(); await p.getByText('Empezar examen').click(); await right(2);
    await p.locator('.exam-run header .btn').click(); await p.getByText('Salir · Leave').click(); await until(async () => (await all()).length === 1 && await p.evaluate(() => !localStorage.getItem('shareDirty')));
    is('exam left early: unfinished, never a pass', await all(), [[false, false, 2, 0, 28, 30]]);
    is('exam left early: its answers count, when they were given', Object.values((await p.kept()).attempts).map((a) => a.ts).reduce((x, y) => y - x) >= 10000, true);
    is('exam left early: not in the averages, but in the list', [await p.evaluate(async () => (await (await import('/app/lib/db.js')).finishedExams()).length), /Sin terminar/.test(await p.locator('main').innerText())], [0, true]);

    await p.getByText('Empezar examen').click(); await right(3);
    await p.clock.runFor(31 * 60e3); await until(async () => { await p.clock.runFor(500); return (await all()).length === 2; });
    is('time is up on screen: the exam ends by itself', [await p.locator('.exam-run').count(), (await all())[1]], [0, [true, false, 3, 0, 27, 30]]);
    is('its length is the 30 minutes', Object.values((await p.kept()).exams)[1].seconds, 1800);

    await p.getByText('Otro · Again').click(); await right(4);
    await p.goto('about:blank'); await p.clock.setSystemTime(new Date(await p.evaluate(() => Date.now()) + 5 * 86400e3)); await p.start();
    is('time is up while the app was closed: unfinished', (await all())[2], [false, false, 4, 0, 26, 30]);
    is('and it is dated when it was last worked on', new Date(Object.values((await p.kept()).exams)[2].ts).getUTCDate(), 15);
    await exam(); await p.getByText('Empezar examen').click(); await right(30); await p.locator('.sheet .primary').click(); await until(async () => (await all()).length === 4);
    is('a finished exam can be passed', (await all())[3], [true, true, 30, 0, 0, 30]);
  },
  async browserVersion() {
    const p = await phone({ native: false });
    is('without Android the web version starts and shares nothing', [await p.locator('.btn.big').count(), await p.evaluate(() => localStorage.length)], [1, 0]);
  },
};
await Promise.all(Object.entries(tests).map(([n, f]) => f().catch((e) => { bad++; console.log(`WRONG ${n} stopped: ${String(e).split('\n').slice(0, 3).join(' ')}`); })));
await browser.close();
server.close();
console.log(bad ? `${bad} wrong` : 'all good');
process.exit(bad ? 1 : 0);
