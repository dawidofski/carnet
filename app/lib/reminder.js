/* A daily reminder as a repeating calendar event. The app has no server, so it
   cannot send notifications itself; the phone's own calendar can. */
const pad = (n) => String(n).padStart(2, "0");
const TITLE = "🚦 Mi Carnet: 2 minutos de español";

function slot(time) {
  const [h, m] = time.split(":").map(Number);
  const a = new Date();
  a.setHours(h, m, 0, 0);
  if (a < new Date()) a.setDate(a.getDate() + 1);
  const f = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
  return [f(a), f(new Date(a.getTime() + 10 * 60000))];
}

export function icsFor(time, url) {
  const [from, to] = slot(time);
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Mi Carnet//ES", "BEGIN:VEVENT",
    "UID:mi-carnet-daily@local", `DTSTAMP:${new Date().toISOString().replace(/[-:]|\.\d+/g, "")}`,
    `DTSTART:${from}`, `DTEND:${to}`, "RRULE:FREQ=DAILY", `SUMMARY:${TITLE}`, `DESCRIPTION:${url}`, `URL:${url}`,
    "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${TITLE}`, "TRIGGER:PT0M", "END:VALARM",
    "END:VEVENT", "END:VCALENDAR", ""].join("\r\n");
}

export function googleLink(time, url) {
  const [from, to] = slot(time);
  return "https://calendar.google.com/calendar/render?" + new URLSearchParams({
    action: "TEMPLATE", text: TITLE, dates: `${from}/${to}`, recur: "RRULE:FREQ=DAILY", details: url,
  });
}

/** In the Android app: the phone's own calendar opens with the event filled in. */
export function openCalendar(native, time) {
  const [h, m] = time.split(":").map(Number);
  const a = new Date();
  a.setHours(h, m, 0, 0);
  if (a < new Date()) a.setDate(a.getDate() + 1);
  return native.remind(TITLE, a.getTime());
}

/** Share sheet where files can be shared (iPhone), otherwise a download. */
export async function addToCalendar(time, url) {
  const file = new File([icsFor(time, url)], "mi-carnet.ics", { type: "text/calendar" });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === "AbortError") return; }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
