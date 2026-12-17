// Failure alarm: when an alert someone sent doesn't fully go out (or their scheduled alert is
// missed or fails), Bellman sounds a repeating tone and shows a popup that only goes away when
// they acknowledge it. Seeing it and acknowledging it are both written to the activity log.
import { sb, state, E, h, q, when, agency, canSend, MODES } from "./core.js";

let timer = null, open = null, audio = null, beepTimer = null, shown = new Set(), soundNoted = false;

// ------------------------------------------------------------------ sound
function tone(ctx, freq, start, len) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = "square"; o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, start);
  g.gain.exponentialRampToValueAtTime(0.25, start + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, start + len);
  o.connect(g).connect(ctx.destination);
  o.start(start); o.stop(start + len + 0.05);
}
function beep() {
  try {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === "suspended") audio.resume().catch(() => {});
    const t = audio.currentTime + 0.02;
    [0, 0.45, 0.9].forEach((d, i) => tone(audio, i % 2 ? 660 : 880, t + d, 0.35));
    return audio.state === "running";
  } catch (_) { return false; }
}
function startSound() {
  stopSound();
  const ok = beep();
  beepTimer = setInterval(beep, 2500);
  return ok;
}
function stopSound() { clearInterval(beepTimer); beepTimer = null; }

// ------------------------------------------------------------------ what needs acknowledging
async function pending() {
  const me = state.me?.user?.id, a = state.cur?.agency_id;
  if (!me || !a || !canSend()) return [];
  const since = new Date(Date.now() - 7 * 86400000).toISOString();
  const [sends, queued] = await Promise.all([
    q(sb.from("sends").select("id, created_at, alert_type, status, mode, followup, send_messages(subject, status, detail, groups)")
      .eq("agency_id", a).eq("user_id", me).in("mode", ["live", "training"]).in("status", ["failed", "partial", "no_recipient"])
      .is("ack_at", null).gte("created_at", since).order("id")),
    q(sb.from("outbox").select("id, updated_at, alert_type, status, mode, summary, detail, send_at")
      .eq("agency_id", a).eq("created_by", me).in("mode", ["live", "training"]).in("status", ["failed", "missed"])
      .is("ack_at", null).gte("created_at", since).order("id")),
  ]);
  return [
    ...sends.map((s) => ({ kind: "send", id: s.id, at: s.created_at, mode: s.mode, title: `${s.followup ? s.followup.toUpperCase() + ": " : ""}${s.alert_type} — ${s.status.replace("_", " ")}`,
      lines: s.send_messages.filter((m) => m.status !== "sent").map((m) => `${m.subject} → ${(m.groups || []).join(", ")}: ${String(m.detail || m.status).slice(0, 220)}`) })),
    ...queued.map((o) => ({ kind: "outbox", id: o.id, at: o.updated_at, mode: o.mode,
      title: `Scheduled ${o.alert_type} — ${o.status}`,
      lines: [o.summary || "", o.detail || ""].filter(Boolean) })),
  ];
}

// ------------------------------------------------------------------ the popup
async function showAlarm(items, isTest = false) {
  const key = isTest ? "test-" + Date.now() : items.map((i) => i.kind + i.id).join(",");
  if (open && open.dataset.key === key) return;
  closeAlarm(false);
  const soundOk = startSound();
  const d = h("dialog", { class: "alarm", "aria-labelledby": "alarm-h", "data-key": key });
  const ack = h("button", { type: "button", class: "btn danger big" }, isTest ? "Acknowledge (ends the test)" : items.length > 1 ? `Acknowledge all ${items.length}` : "Acknowledge");
  const enable = soundOk ? null : h("button", { type: "button", class: "btn small", onclick: () => { beep(); enable.remove(); } }, "Turn on the alarm sound");
  d.append(...[
    h("div", { class: "alarm-h" }, h("span", { class: "alarm-icon", "aria-hidden": "true" }, "!"),
      h("h2", { id: "alarm-h" }, isTest ? "TEST — the failure alarm looks and sounds like this" : items.length > 1 ? `${items.length} of your alerts didn't go out` : "Your alert didn't go out")),
    isTest ? h("p", {}, "No alert has failed. When one of your alerts doesn't fully go out, this popup and sound stay until you acknowledge them.")
      : h("p", {}, "Some or all groups were NOT reached. Supervisors on the failure list have been told. Check the details and resend by another way if it's still needed."),
    h("ul", { class: "alarm-list" }, items.map((i) => h("li", {},
      h("b", {}, i.title), " ", i.mode !== "live" ? h("span", { class: "tag mode-" + i.mode }, MODES[i.mode].label) : null,
      h("div", { class: "small muted" }, when(i.at)),
      i.lines.map((l) => h("div", { class: "small mono" }, l)),
      i.kind === "send" ? h("a", { href: "#/history/" + i.id, onclick: () => closeAlarm(false) }, "Open details")
        : i.kind === "outbox" ? h("a", { href: "#/queue", onclick: () => closeAlarm(false) }, "Open the queue") : null))),
    enable,
    h("div", { class: "actions" }, ack)].filter(Boolean));
  d.addEventListener("cancel", (e) => e.preventDefault());   // Esc doesn't dismiss it
  ack.onclick = async () => {
    ack.disabled = true;
    try {
      for (const i of items) {
        if (i.kind === "test") continue;
        await q(sb.rpc(i.kind === "send" ? "ack_send" : "ack_outbox", i.kind === "send" ? { p_send: i.id } : { p_id: i.id }));
      }
      closeAlarm(!isTest);
    } catch (e) { ack.disabled = false; ack.textContent = "Couldn't save — try again"; }
  };
  document.body.append(d);
  d.showModal();
  open = d;
  document.title = "⚠ ALERT FAILED — Bellman";
  for (const i of items) {
    if (isTest || shown.has(i.kind + i.id)) continue;
    shown.add(i.kind + i.id);
    sb.rpc("log_event", { p_agency: state.cur.agency_id, p_action: "alarm.shown", p_summary: `Failure alarm shown for ${i.kind === "send" ? "alert" : "scheduled alert"} #${i.id}: ${i.title}`,
      p_detail: { kind: i.kind, id: i.id }, p_send: i.kind === "send" ? i.id : null }).then(() => {}, () => {});
  }
  if (!soundOk && !soundNoted) {
    soundNoted = true;
    sb.rpc("log_event", { p_agency: state.cur.agency_id, p_action: "alarm.sound_blocked", p_summary: "The browser blocked the alarm sound until the page is clicked", p_detail: {} }).then(() => {}, () => {});
  }
}
function closeAlarm(acked) {
  stopSound();
  if (open) { open.close(); open.remove(); open = null; }
  document.title = "Bellman";
  if (acked) check();
}

/** Look now (after a send) and every 20 seconds after that. */
export async function check() {
  try {
    const items = await pending();
    if (items.length) await showAlarm(items); else if (open) closeAlarm(false);
  } catch (_) { /* offline: try again next time */ }
}
export function startWatch() {
  clearInterval(timer);
  timer = setInterval(check, 20000);
  check();
  // browsers only allow sound after the person has interacted with the page once
  const unlock = () => { try { audio ||= new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch (_) { /* no audio */ } };
  window.addEventListener("pointerdown", unlock, { once: true });
  window.addEventListener("keydown", unlock, { once: true });
}
export function stopWatch() { clearInterval(timer); closeAlarm(false); }

/** The Delivery page's drill button: the real popup and sound, no failed alert behind it. */
export function testAlarm() {
  showAlarm([{ kind: "test", id: 0, at: new Date().toISOString(), mode: "live",
    title: "EXAMPLE ALERT — failed", lines: ["EXAMPLE ALERT → Group A, Group B: Email failed: refused (503) | SNPP failed: timed out"] }], true);
  sb.rpc("log_event", { p_agency: state.cur.agency_id, p_action: "alarm.test", p_summary: "Sounded the failure alarm as a test (Admin › Delivery)",
    p_detail: {} }).then(() => {}, () => {});
}
