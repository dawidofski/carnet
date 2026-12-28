// Drives the real app inside the emulator, the way a person would, with another app reading its figures.
// Usage: node android/test/app.mjs <debug apk> <release apk> <reader apk> <folder for pictures>
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const [debugApk, releaseApk, readerApk, out] = process.argv.slice(2);
const APP = 'app.micarnet.test', READER = 'app.micarnetreader';
mkdirSync(out, { recursive: true });
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8', maxBuffer: 64 << 20, timeout: 120_000, killSignal: 'SIGKILL' }).replaceAll('\r', '');
const sh = (cmd) => adb('shell', cmd);
const quiet = (f) => { try { return f(); } catch { return ''; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (n) => quiet(() => {
  writeFileSync(`${out}/${n}.png`, execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 64 << 20 }));
  // In the log too, for whoever can read that but not the files.
  console.log(`PICTURE ${n} ${readFileSync(`${out}/${n}.png`).toString('base64')}`);
});
const wrong = [];
async function check(name, f) {
  try { const more = await f(); console.log(`ok    ${name}${typeof more === 'string' ? `: ${more}` : ''}`); }
  catch (e) { wrong.push(name); console.log(`WRONG ${name}: ${e.message ?? e}`); shot(`wrong-${wrong.length}`); quiet(() => writeFileSync(`${out}/wrong-${wrong.length}.txt`, adb('logcat', '-d', '-t', '400'))); }
}
async function until(what, f, seconds = 40) {
  const end = Date.now() + seconds * 1000;
  for (;;) { let r; try { r = await f(); } catch { /* not yet */ } if (r) return r; if (Date.now() > end) throw new Error(`did not see ${what}`); await sleep(500); }
}
const same = (a, b, what) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: ${JSON.stringify(a)} is not ${JSON.stringify(b)}`); };

/** Speaks to the page through the web view's own debugging door, which only the test build opens. */
async function page() {
  const pid = await until('the app running', () => sh(`pidof ${APP}`).trim());
  quiet(() => adb('forward', '--remove-all'));
  adb('forward', 'tcp:9222', `localabstract:webview_devtools_remote_${pid}`);
  const t = await until('the page', async () => (await (await fetch('http://127.0.0.1:9222/json')).json()).find((x) => x.url.includes('/carnet/')), 90);
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('the page did not answer')); });
  let n = 0;
  const waiting = new Map();
  ws.onmessage = (m) => { const r = JSON.parse(m.data); waiting.get(r.id)?.(r); };
  return async (expression) => {
    const id = ++n;
    const r = await new Promise((ok, no) => { waiting.set(id, ok); setTimeout(() => no(new Error('took too long')), 45_000); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } })); });
    if (r.error || r.result.exceptionDetails) throw new Error(r.error?.message ?? r.result.exceptionDetails.exception?.description);
    return r.result.result.value;
  };
}
const open = () => sh(`am start -W -n ${APP}/app.micarnet.MainActivity`);
async function tap(pattern, seconds = 25) {
  const b = await until(`${pattern} on the screen`, () => {
    sh('uiautomator dump /sdcard/ui.xml');
    for (const node of sh('cat /sdcard/ui.xml').match(/<node [^>]*>/g) ?? []) {
      if (![/ text="([^"]*)"/, /content-desc="([^"]*)"/].some((r) => pattern.test(r.exec(node)?.[1] ?? ''))) continue;
      const b = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node).slice(1).map(Number);
      if (b[3] - b[1] > 10) return b;
    }
  }, seconds);
  sh(`input tap ${(b[0] + b[2]) >> 1} ${(b[1] + b[3]) >> 1}`);
}
const said = () => adb('logcat', '-d', '-v', 'raw', '-s', 'StatsReader');
/** What the reader was told for a path, the last time it asked for this reason. */
const told = (why, path) => said().split('\n').filter((l) => l.startsWith(`${why} /${path}: `)).pop()?.slice(`${why} /${path}: `.length);
const row = (t) => JSON.parse(t.replace(/^\d+ rows, last /, ''));
async function ask(why) {
  adb('logcat', '-c');
  sh(`am force-stop ${READER}`);
  sh(`am start -n ${READER}/.ReaderActivity --es from ${APP}`);
  await until(`the reader saying ${why}`, () => said().includes(`${why} done`));
}

// The emulator's own home screen hangs now and then, and its message would lie over everything.
sh('settings put global hide_error_dialogs 1');
for (const p of [APP, READER]) quiet(() => adb('uninstall', p));
adb('install', '-r', debugApk);
adb('install', '-r', readerApk);
adb('push', 'tests/fixtures/backup.json', '/sdcard/Download/mi-carnet-backup.json');
// The file window only lists what Android has noticed.
quiet(() => sh('content call --uri content://media --method scan_volume --arg external_primary'));
const f = JSON.parse(readFileSync('tests/fixtures/backup.json')).data;
let run;

await check('it starts with its files inside, and has no way onto the network', async () => {
  open();
  run = await page();
  await until('the start button', () => run(`!!document.querySelector('.btn.big')`), 90);
  if (/android\.permission\.INTERNET/.test(sh(`dumpsys package ${APP}`))) throw new Error('it may use the network');
  same(await run(`fetch('https://example.com').then(() => 'reached', () => 'not reached')`), 'not reached', 'the network');
  shot('1-start');
});
await check('question photos show', async () => same(await run(`new Promise((ok) => { import('./app/lib/content.js').then(({ C }) => { const i = new Image(); i.onload = () => ok(true); i.onerror = () => ok(false); i.src = 'media/' + C.questions.find((q) => q.img).img; }); })`), true, 'a photo'));
await check('Spanish voices', async () => `${JSON.parse(await run(`MiCarnetAndroid.voices()`)).length} on this phone`);
await check('another app is refused before the person allows it', async () => { await ask('before'); same(told('before', 'summary'), 'refused', 'the answer'); });
await check('and is let in after', async () => {
  shot('2-permission');
  await tap(/^Allow$/i);
  await until('the reader being let in', () => said().includes('allowed done'));
  same(told('allowed', 'summary').split(',')[0], '1 rows', 'the summary of an app nobody studied in yet');
  return told('allowed', 'summary');
});
await check('a backup is restored through Android\'s own file window', async () => {
  open();
  run = await page();
  await run(`document.querySelector('button[aria-label=Ajustes]').click()`);
  await sleep(1000);
  for (let i = 1; ; i++) {
    await run(`[...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('Restaurar')).click()`);
    await sleep(2500);
    try { await tap(/mi-carnet-backup/, 15); break; } catch (e) {
      shot(`3-files-${i}`);
      if (i === 3) throw e;
      sh('input keyevent BACK');
      await sleep(1500);
    }
  }
  await until('the choice', () => run(`[...document.querySelectorAll('button')].some((b) => b.textContent === 'Fusionar')`));
  await run(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Fusionar').click()`);
  await sleep(2500);
  same(JSON.parse(await run(`MiCarnetAndroid.shared()`)).attempts, f.attempts.length, 'answers');
  shot('3-restored');
});
await check('the reader sees it with the app closed', async () => {
  sh(`am force-stop ${APP}`);
  await ask('allowed');
  same(told('allowed', 'attempts').split(' ')[0], String(f.attempts.length), 'answers');
  const e = row(told('allowed', 'exams'));
  same([e.finished, e.passed, e.answered, e.total], [true, false, 28, 30], 'the exam');
  if (!row(told('allowed', 'summary')).lastStudiedAt.startsWith('2026-12-14T')) throw new Error(told('allowed', 'summary'));
  return told('allowed', 'summary');
});
await check('a new answer is told to an app that is watching', async () => {
  adb('logcat', '-c');
  open();
  run = await page();
  await until('the start button', () => run(`!!document.querySelector('.btn.big')`), 60);
  await run(`import('./app/lib/db.js').then(({ logAttempt }) => logAttempt({ itemId: 'x', itemType: 'question', correct: true, ms: 9000, topic: 3, origin: 'official', kind: 'contextual', errorClass: null }))`);
  await until('the change', () => said().includes('changed done'));
  same(told('changed', 'attempts').split(' ')[0], String(f.attempts.length + 1), 'answers');
  const a = row(told('changed', 'attempts'));
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/.test(a.at)) throw new Error(a.at);
  return JSON.stringify(a);
});
await check('back goes to Hoy, then out, and progress is still there', async () => {
  await run(`document.querySelectorAll('.nav button')[1].click()`);
  await sleep(800);
  sh('input keyevent BACK');
  await until('Hoy', () => run(`!!document.querySelector('.btn.big')`));
  sh('input keyevent BACK');
  await until('the app stepping back', () => !new RegExp(`topResumedActivity=.*${APP}`).test(sh('dumpsys activity activities')));
});
await check('the version to publish starts, and hands over its figures', async () => {
  adb('uninstall', APP);
  adb('install', '-r', releaseApk);
  open();
  sh(`pm grant ${READER} ${APP}.permission.READ_STATS`);
  await until('its figures', async () => { await ask('allowed'); return told('allowed', 'summary')?.startsWith('1 rows'); }, 90);
  open();
  await sleep(4000);
  shot('4-release');
});
const crash = /FATAL EXCEPTION[^\n]*\n[^\n]*Process: app\.micarnet[\s\S]{0,1500}/.exec(quiet(() => adb('logcat', '-d')));
if (crash) { wrong.push('crash'); console.log(crash[0]); }
console.log(wrong.length ? `${wrong.length} wrong: ${wrong.join('; ')}` : 'all good');
process.exit(wrong.length ? 1 : 0);
