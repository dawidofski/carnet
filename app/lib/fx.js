/* Small sounds (made on the fly, no files) and a short vibration where the
   phone supports it. Never throws: feedback is a nicety, not a requirement. */
let ctx = null, on = true;

export const setSounds = (v) => { on = v !== false; };

function tone(freq, at, len, vol = 0.07) {
  const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + at;
  o.type = "sine";
  o.frequency.value = freq;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vol, t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  o.connect(g).connect(ctx.destination);
  o.start(t);
  o.stop(t + len + 0.02);
}

const TUNES = {
  right: [[660, 0, 0.12], [880, 0.09, 0.18]],
  wrong: [[260, 0, 0.16], [210, 0.12, 0.22]],
  done: [[523, 0, 0.16], [659, 0.12, 0.16], [784, 0.24, 0.16], [1047, 0.36, 0.34]],
};
const BUZZ = { right: 12, wrong: [28, 40, 28], done: [18, 50, 18, 50, 40] };

export function play(name) {
  if (!on) return;
  try { navigator.vibrate?.(BUZZ[name]); } catch {}
  try {
    ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === "suspended") ctx.resume();
    for (const [f, at, len] of TUNES[name]) tone(f, at, len);
  } catch {}
}
