/* The Android app around this page, when there is one. In a browser `native` is
   null and everything here does nothing. See android/ and docs/reading-from-another-app.md. */
export const native = globalThis.MiCarnetAndroid || null;

const waiting = new Map();
let n = 0;
// Android answers through this: native.xyz(id, …) → micarnetAnswer(id, value).
globalThis.micarnetAnswer = (id, value) => { const w = waiting.get(id); waiting.delete(id); w?.(value); };

/** Ask Android something that takes a while. */
export function ask(method, ...args) {
  return new Promise((ok) => {
    const id = ++n;
    waiting.set(id, ok);
    native[method](id, ...args);
  });
}
