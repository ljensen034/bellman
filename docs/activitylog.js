// Activity log: who did what and when — alerts, scheduling and approvals, failure alarms and
// acknowledgements, sign-ins and mode switches, settings changes with before → after, users.
import { sb, state, h, q, show, tag, when, agency, enc } from "./core.js";

export const CATEGORIES = {
  alerts: "Alerts", queue: "Scheduling & approvals", alarms: "Failures & alarms", settings: "Settings",
  users: "Users & access", session: "Sign-ins & modes", delivery: "Delivery checks",
};
const LABEL = {
  "alert.sent": "Alert sent", "alert.partial": "Alert partly sent", "alert.failed": "Alert failed", "alert.test": "TEST alert (not sent)",
  "alert.duplicate_confirmed": "Sent despite duplicate warning", "alert.large_confirmed": "Large send confirmed", "alert.cad_paste": "Filled from CAD",
  "queue.scheduled": "Scheduled", "queue.approval_requested": "Approval requested", "queue.approved": "Approved", "queue.rejected": "Turned down",
  "queue.canceled": "Scheduled alert canceled", "queue.rescheduled": "Rescheduled", "queue.send_now": "Sent early", "queue.missed": "Missed",
  "queue.interrupted": "Interrupted",
  "alarm.shown": "Failure alarm shown", "alarm.acknowledged": "Failure acknowledged", "alarm.notified": "Supervisors notified",
  "alarm.sound_blocked": "Alarm sound blocked by browser",
  "session.signed_in": "Signed in", "session.mode_changed": "Mode switched",
  "users.invited": "Invited", "users.added": "Added to agency", "agency.created": "Agency created",
  "delivery.test_page": "Test page", "delivery.test_sms": "Test texts", "delivery.snpp_check": "SNPP check",
  "settings.insert": "Added", "settings.update": "Changed", "settings.delete": "Removed", "settings.delivery": "Delivery settings changed",
  "alarm.test": "Failure alarm drill",
};
const PEOPLE_TABLES = ["memberships", "invites", "profiles"];

export function categoryOf(r) {
  const a = r.action || "settings." + String(r.op || "").toLowerCase();
  if (a.startsWith("settings.")) return PEOPLE_TABLES.includes(r.tbl) ? "users" : "settings";
  const p = a.split(".")[0];
  return { alert: "alerts", queue: "queue", alarm: "alarms", session: "session", users: "users", agency: "users", delivery: "delivery" }[p] || "settings";
}
const kindOf = (a) => (/failed|missed|interrupted|blocked|rejected/.test(a) ? "bad" : /partial|duplicate|large|shown|notified/.test(a) ? "warn" : /sent|acknowledged|approved/.test(a) ? "ok" : "info");
const fmtVal = (v) => (v === null || v === undefined || v === "" ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** The expandable details of one entry. */
function details(r) {
  const d = r.detail || {};
  const a = r.action || "";
  if (a === "settings.update" || (!a && r.op === "UPDATE")) {
    return h("table", { class: "diff" }, h("thead", {}, h("tr", {}, h("th", {}, "Setting"), h("th", {}, "Before"), h("th", {}, "After"))),
      h("tbody", {}, Object.entries(d).map(([k, v]) => h("tr", {}, h("td", { class: "mono" }, k),
        Array.isArray(v) ? [h("td", { class: "mono" }, fmtVal(v[0])), h("td", { class: "mono" }, fmtVal(v[1]))] : h("td", { colspan: 2 }, fmtVal(v))))));
  }
  if (Array.isArray(d.messages)) {
    return h("div", { class: "stack tight" },
      h("div", { class: "small" }, [d.mode && `Mode: ${String(d.mode).toUpperCase()}`, d.method && `Delivery: ${d.method}`, d.sender && `SENT BY: ${d.sender}`,
        d.approved_by && `Approved by ${d.approved_by}`, d.parent_id && `Follow-up to #${d.parent_id}`, d.outbox_id && `From queue #${d.outbox_id}`,
        d.note && `Note: ${d.note}`].filter(Boolean).join(" · ")),
      d.messages.map((m) => h("div", { class: "small" }, tag(m.status, kindOf("alert." + m.status)), " ", h("span", { class: "mono" }, m.subject), ` → ${(m.to || []).join(", ")}`,
        m.channel ? ` via ${m.channel}` : "", m.not_reached?.length ? h("div", { class: "bad-text" }, "Not reached: " + m.not_reached.join(", ")) : null,
        m.detail ? h("div", { class: "muted mono" }, m.detail) : null)));
  }
  const entries = Object.entries(d).filter(([k]) => k !== "agent");
  if (!entries.length) return h("p", { class: "small muted" }, "No further details.");
  return h("dl", { class: "facts" }, entries.map(([k, v]) => [h("dt", {}, k.replace(/_/g, " ")),
    h("dd", { class: "mono small" }, Array.isArray(v) ? v.map(fmtVal).join(", ") || "—" : fmtVal(v))]));
}

/** A list of entries; click one to see its details. */
export function activityTable(rows, { showSend = true } = {}) {
  return h("table", { class: "activity" }, h("thead", {}, h("tr", {}, ["Time", "Who", "What", "Details"].map((x) => h("th", {}, x)))),
    h("tbody", {}, rows.length ? rows.flatMap((r) => {
      const more = h("tr", { class: "hidden activity-more" }, h("td", { colspan: 4 }, details(r)));
      const a = r.action || "settings." + String(r.op || "").toLowerCase();
      const label = LABEL[a] || a;
      return [h("tr", { class: "click", tabindex: 0, onclick: () => more.classList.toggle("hidden"),
          onkeydown: (e) => { if (e.key === "Enter") more.classList.toggle("hidden"); } },
        h("td", { class: "mono small nowrap" }, when(r.at)),
        h("td", { class: "small" }, r.user_email || "Bellman"),
        h("td", { class: "nowrap" }, tag(label, kindOf(a)), r.tbl && a.startsWith("settings.") ? h("div", { class: "small muted" }, r.tbl.replace(/_/g, " ")) : null),
        h("td", { class: "small" }, r.summary || `${r.op} ${r.tbl} ${r.row_id || ""}`,
          showSend && r.send_id ? [" ", h("a", { href: "#/history/" + r.send_id, onclick: (e) => e.stopPropagation() }, "#" + r.send_id)] : null)),
        more];
    }) : h("tr", {}, h("td", { colspan: 4, class: "muted" }, "Nothing logged yet."))));
}

const PERIODS = { "1": "Last 24 hours", "7": "Last 7 days", "30": "Last 30 days", "90": "Last 90 days", "365": "Last year" };

export async function activityPage(page) {
  const A = state.cur.agency_id;
  const p = new URLSearchParams(location.hash.split("?")[1] || "");
  const days = PERIODS[p.get("days")] ? p.get("days") : "7";
  const cat = CATEGORIES[p.get("cat")] ? p.get("cat") : "";
  const person = p.get("who") || "";
  const text = (p.get("q") || "").trim();
  let query = sb.from("audit").select("*").eq("agency_id", A).gte("at", new Date(Date.now() - Number(days) * 86400000).toISOString())
    .order("id", { ascending: false }).limit(2000);
  if (person) query = query.eq("user_email", person);
  let rows = await q(query);
  if (cat) rows = rows.filter((r) => categoryOf(r) === cat);
  if (text) { const t = text.toUpperCase(); rows = rows.filter((r) => `${r.summary} ${r.user_email} ${r.action} ${r.tbl}`.toUpperCase().includes(t)); }
  const users = await q(sb.from("agency_users").select("email").eq("agency_id", A).order("email"));
  const sel = (id, label, opts, val) => { const s = h("select", { id, "aria-label": label }, opts.map(([v, l]) => h("option", { value: v }, l))); s.value = val; return s; };
  const dSel = sel("f-days", "Period", Object.entries(PERIODS), days);
  const cSel = sel("f-cat", "Kind", [["", "Everything"], ...Object.entries(CATEGORIES)], cat);
  const wSel = sel("f-who", "Person", [["", "Everyone"], ...users.map((u) => [u.email, u.email]), ["Bellman", "Bellman (automatic)"]], person);
  const qBox = h("input", { id: "f-q", type: "search", placeholder: "Search", value: text });
  const counts = Object.fromEntries(Object.keys(CATEGORIES).map((k) => [k, rows.filter((r) => categoryOf(r) === k).length]));
  const csv = () => {
    // Quote for CSV, and keep spreadsheet apps from running a cell that starts with = + - or @ as a formula.
    const esc = (v) => { let t = String(v ?? "").replace(/"/g, '""'); if (/^[=+\-@\t]/.test(t)) t = "'" + t; return `"${t}"`; };
    const lines = [["time", "who", "kind", "action", "summary", "alert", "details"].join(","),
      ...rows.map((r) => [r.at, r.user_email || "Bellman", CATEGORIES[categoryOf(r)], r.action || r.op, r.summary, r.send_id || "", JSON.stringify(r.detail || {})].map(esc).join(","))];
    const a = h("a", { href: URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" })), download: `bellman-activity-${agency().slug}-${new Date().toISOString().slice(0, 10)}.csv` });
    document.body.append(a); a.click(); a.remove();
  };
  return page("Activity log",
    h("p", { class: "muted" }, "Everything done in this agency: alerts and their results, scheduling and approvals, failure alarms and who acknowledged them, sign-ins and mode switches, and every settings change with what it was before. Click a row for details."),
    h("form", { class: "panel row tight", onsubmit: (e) => { e.preventDefault();
      location.hash = `#/admin/activity?days=${dSel.value}&cat=${cSel.value}&who=${enc(wSel.value)}&q=${enc(qBox.value)}`; } },
      dSel, cSel, wSel, h("div", { class: "grow" }, qBox), h("button", { class: "btn" }, "Show"),
      h("button", { type: "button", class: "btn", onclick: csv, disabled: !rows.length }, "Download CSV")),
    h("div", { class: "chips" }, Object.entries(CATEGORIES).map(([k, l]) => h("a", { class: "chip" + (cat === k ? " on" : ""),
      href: `#/admin/activity?days=${days}&cat=${k}&who=${enc(person)}` }, `${l} ${counts[k] || 0}`))),
    rows.length >= 2000 ? h("p", { class: "small muted" }, "Showing the newest 2,000 entries. Narrow the period or kind to see older ones.") : null,
    h("section", { class: "panel tablebox" }, activityTable(rows)));
}

/** Entries about one alert and its follow-ups, for its history page. */
export async function alertActivity(ids) {
  const rows = await q(sb.from("audit").select("*").in("send_id", ids).order("id"));
  return rows.length ? h("section", { class: "panel tablebox stack" }, h("h2", {}, "Activity"), activityTable(rows, { showSend: ids.length > 1 })) : null;
}
