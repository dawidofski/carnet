/* Checking typed answers.
   A typed answer is judged on the word, not on its typography: case, spacing,
   punctuation and a leading article never make it wrong. Missing accents are
   accepted but reported, so the learner always sees the correct spelling. A
   single slip in a longer word counts as right-but-hard rather than wrong. */

const ARTICLES_ES = /^(el|la|los|las|un|una|unos|unas|lo)\s+/;
const ARTICLES_EN = /^(the|a|an|to)\s+/;

const stripAccents = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");

/** Lowercase, no punctuation, single spaces. Accents kept. */
export function tidy(s) {
  return (s || "").toLowerCase().normalize("NFC")
    .replace(/[¿?¡!.,;:«»"“”()[\]{}…]/g, " ")
    .replace(/\s+/g, " ").trim();
}

function variants(s, lang) {
  const t = tidy(s);
  const art = lang === "en" ? ARTICLES_EN : ARTICLES_ES;
  const out = new Set([t, t.replace(art, "")]);
  return [...out].filter(Boolean);
}

/** Edit distance, capped — only "is it at most 1?" is ever asked. */
function within1(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/**
 * The accepted senses of an English gloss like "device, piece of equipment"
 * or "to give way (to)": each comma/semicolon/slash part, without notes in
 * brackets, with and without a leading "to"/"the".
 */
export function englishSenses(gloss) {
  return (gloss || "")
    .replace(/\([^)]*\)/g, " ")
    .split(/[,;/]| or /)
    .map((p) => p.trim())
    .filter(Boolean);
}

/**
 * Compare a typed answer against the accepted forms.
 * Returns { ok, exact, best, note, grade } where grade is "good" | "hard" | "wrong".
 */
export function checkTyped(typed, accepted, lang = "es") {
  const given = (accepted || []).filter(Boolean);
  // An English gloss lists several senses; any one of them is a right answer.
  const list = lang === "en" ? [...new Set([...given, ...given.flatMap(englishSenses)])] : given;
  const best = list[0] || "";
  const mine = variants(typed, lang);
  if (!mine.length) return { ok: false, exact: false, best, note: null, grade: "wrong" };

  for (const a of list) {
    const theirs = variants(a, lang);
    if (mine.some((m) => theirs.includes(m))) {
      return { ok: true, exact: true, best: a, note: null, grade: "good" };
    }
  }
  for (const a of list) {
    const theirs = variants(a, lang).map(stripAccents);
    if (mine.map(stripAccents).some((m) => theirs.includes(m))) {
      return {
        ok: true, exact: false, best: a, grade: "good",
        note: `Correcto. Con tildes se escribe «${a}».`,
      };
    }
  }
  for (const a of list) {
    const theirs = variants(a, lang).map(stripAccents);
    const hit = mine.map(stripAccents).some((m) =>
      theirs.some((t) => t.length >= 5 && within1(m, t)));
    if (hit) {
      return {
        ok: true, exact: false, best: a, grade: "hard",
        note: `Casi perfecto: se escribe «${a}».`,
      };
    }
  }
  return { ok: false, exact: false, best, note: null, grade: "wrong" };
}
