// Incident board (open incidents with their updates; update, cancel or close) and the Status page
// (a read-only wall display for the dispatch floor that refreshes itself).
import { sb, state, E, h, q, show, flash, guard, tag, ask, loadConfig, when, tz, agency, canSend, mode, modeTag, MODES,
  allowedModes, statusKind, nice } from "./core.js";
import { cancelAlert } from "./activity.js";

const ago = (ts) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(ts)) / 60000));
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min ago` : `${Math.floor(m / 1440)} d ago`;
};

/** Open incidents for a mode, newest activity first, each with its follow-ups and headline facts. */
async function loadIncidents(c, md, { closedToo = false } = {}) {
  const ag = agency();
  const ids = c.types.filter((t) => t.tracks_incident).map((t) => t.id);
  if (!ids.length) return { open: [], closed: [], noTypes: true };
  const since = new Date(Date.now() - ag.incident_hours * 3600000).toISOString();
  const base = () => sb.from("sends").select("id, created_at, alert_type, sender_name, values, status, mode, closed_at, closed_by, send_messages(subject)")
    .eq("agency_id", ag.id).eq("mode", md).is("parent_id", null).in("alert_type", ids);
  const [open, closed] = await Promise.all([
    q(base().is("closed_at", null).gte("created_at", since).order("id", { ascending: false }).limit(60)),
    closedToo ? q(base().gte("closed_at", new Date(Date.now() - 86400000).toISOString()).order("closed_at", { ascending: false }).limit(20)) : [],
  ]);
  const roots = [...open, ...closed];
  const kids = roots.length ? await q(sb.from("sends").select("id, parent_id, created_at, followup, sender_name, note, status")
    .in("parent_id", roots.map((r) => r.id)).order("id")) : [];
  const types = Object.fromEntries(c.types.map((t) => [t.id, t]));
  const shape = (r) => {
    const t = types[r.alert_type] || { fields: [] };
    const k = kids.filter((x) => x.parent_id === r.id);
    const vals = E.cleanValues(t, r.values || {});
    const keyPaths = [...(t.dedupe_fields || []), ...t.fields.map((f) => f.path)];
    const facts = [];
    for (const p of keyPaths) {
      const f = t.fields.find((x) => x.path === p);
      const v = E.fmt(vals[p]);
      if (!f || !v || v === "NO" || facts.some((x) => x[0] === f.label)) continue;
      facts.push([f.label, v]);
      if (facts.length === 4) break;
    }
    const last = k.length ? k[k.length - 1].created_at : r.created_at;
    return { ...r, type: t, kids: k, facts, last, subject: r.send_messages?.[0]?.subject || t.name };
  };
  return { open: open.map(shape).sort((a, b) => (a.last < b.last ? 1 : -1)), closed: closed.map(shape) };
}

export async function boardView() {
  const c = await loadConfig();
  const ag = agency();
  const md = mode();
  const { open, closed, noTypes } = await loadIncidents(c, md, { closedToo: true });
  const card = (r) => {
    const fresh = Date.now() - Date.parse(r.last) < 30 * 60000;
    const canAct = canSend() && allowedModes().includes(r.mode);
    return h("article", { class: "incident" + (fresh ? " fresh" : "") },
      h("div", { class: "row tight" }, h("div", { class: "grow" }, h("div", { class: "inc-type" }, r.type.name || r.alert_type), h("div", { class: "mono inc-subj" }, r.subject)),
        r.status !== "sent" ? tag(nice(r.status), statusKind(r.status)) : null),
      r.facts.length ? h("dl", { class: "facts" }, r.facts.map(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])) : null,
      h("p", { class: "small muted" }, `Started ${when(r.created_at)} by ${r.sender_name}`,
        r.kids.length ? ` · ${r.kids.length} update${r.kids.length > 1 ? "s" : ""}, last ${ago(r.last)}` : ` · ${ago(r.created_at)}`),
      r.kids.length ? h("ul", { class: "thread-mini" }, r.kids.slice(-3).map((k) => h("li", { class: "small" }, tag(k.followup === "cancel" ? "CANCEL" : "UPDATE", k.followup === "cancel" ? "bad" : "info"),
        ` ${when(k.created_at).slice(-5)} ${k.sender_name}`, k.note ? ` — ${k.note}` : ""))) : null,
      h("div", { class: "toolbar" },
        canAct ? h("a", { class: "btn small primary", href: `#/send?update=${r.id}` }, "Send update") : null,
        canAct ? h("button", { class: "btn small danger", onclick: () => cancelAlert(r, () => boardView()) }, "Cancel") : null,
        canSend() ? h("button", { class: "btn small", onclick: async () => {
          if (!(await ask({ title: "Close this incident?", ok: "Close", body: [h("p", {}, "It comes off the board. Nothing is sent.")] }))) return;
          await guard(async () => { await q(sb.rpc("close_incident", { p_send: r.id })); flash("Incident closed."); boardView(); });
        } }, "Close") : null,
        h("a", { class: "btn small", href: "#/history/" + r.id }, "Details")));
  };
  show(h("div", { class: "stack" },
    h("div", { class: "row tight" }, h("div", { class: "grow" }, h("h1", {}, "Incident board ", md !== "live" ? modeTag(md) : null),
      h("p", { class: "muted" }, `Open incidents from the last ${ag.incident_hours} hours in ${MODES[md].label} mode. Cancel or Close takes one off the board.`)),
      h("button", { class: "btn", onclick: () => boardView() }, "Refresh")),
    noTypes ? h("div", { class: "alert-warn" }, "No alert types are set to show on the board. An admin can turn this on per alert type under Admin › Alert types.") : null,
    open.length ? h("div", { class: "board" }, open.map(card)) : noTypes ? null : h("p", { class: "panel muted" }, "No open incidents."),
    closed.length ? h("details", { class: "panel" }, h("summary", {}, `Closed in the last 24 hours (${closed.length})`),
      h("table", {}, h("tbody", {}, closed.map((r) => h("tr", {}, h("td", { class: "mono small nowrap" }, when(r.created_at)),
        h("td", {}, h("a", { href: "#/history/" + r.id }, r.type.name || r.alert_type)), h("td", { class: "mono small" }, r.subject),
        h("td", { class: "small muted" }, `closed ${when(r.closed_at).slice(-5)} by ${r.closed_by || ""}`),
        h("td", {}, canSend() ? h("button", { class: "btn small", onclick: () => guard(async () => { await q(sb.rpc("reopen_incident", { p_send: r.id })); boardView(); }) }, "Reopen") : null))))))
      : null));
  clearInterval(state.timer);
  state.timer = setInterval(() => { if (location.hash.startsWith("#/board") && !document.querySelector("dialog[open]")) boardView(); }, 60000);
}

// ------------------------------------------------------------------ wall display
export async function statusView() {
  const c = await loadConfig();
  const ag = agency();
  const names = Object.fromEntries(c.types.map((t) => [t.id, t.name]));
  const since = new Date(Date.now() - 12 * 3600000).toISOString();
  const [inc, recent, queue, problems] = await Promise.all([
    loadIncidents(c, "live"),
    q(sb.from("sends").select("id, created_at, alert_type, status, followup, sender_name, send_messages(subject)").eq("agency_id", ag.id).eq("mode", "live")
      .gte("created_at", since).order("id", { ascending: false }).limit(25)),
    q(sb.from("outbox").select("id, send_at, status, alert_type, summary, mode").eq("agency_id", ag.id).in("status", ["scheduled", "awaiting_approval"]).order("send_at")),
    q(sb.from("sends").select("id, created_at, alert_type, status").eq("agency_id", ag.id).eq("mode", "live").in("status", ["failed", "partial"])
      .is("ack_at", null).gte("created_at", new Date(Date.now() - 7 * 86400000).toISOString()).order("id", { ascending: false })),
  ]);
  const clock = h("div", { class: "wall-clock mono" });
  const tick = () => { clock.textContent = E.formatZoned(new Date(), tz()).slice(-5); };
  tick();
  const fs = h("button", { class: "btn small", onclick: () => {
    if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.().catch(() => {});
  } }, "Full screen");
  document.body.classList.add("wall");
  show(h("div", { class: "wall-grid" },
    h("header", { class: "wall-head" }, h("div", { class: "grow" }, h("div", { class: "wall-agency" }, ag.name), h("div", { class: "small muted" },
      `Bellman status · LIVE alerts only · updated ${E.formatZoned(new Date(), tz()).slice(-5)} · refreshes every 30 seconds`)), clock, fs,
      h("a", { class: "btn small", href: "#/board" }, "Exit")),
    problems.length ? h("section", { class: "wall-problems" }, h("b", {}, `${problems.length} alert${problems.length > 1 ? "s" : ""} didn't fully send: `),
      problems.slice(0, 4).map((p, i) => [i ? " · " : "", `#${p.id} ${names[p.alert_type] || p.alert_type} (${p.status}) ${when(p.created_at).slice(-5)}`])) : null,
    h("section", { class: "wall-col" }, h("h2", {}, `Open incidents (${inc.open.length})`),
      inc.open.length ? inc.open.map((r) => h("div", { class: "wall-inc" + (Date.now() - Date.parse(r.last) < 30 * 60000 ? " fresh" : "") },
        h("div", { class: "wall-inc-type" }, r.type.name || r.alert_type), h("div", { class: "mono" }, r.subject),
        r.facts.slice(0, 3).map(([k, v]) => h("div", { class: "small" }, h("span", { class: "muted" }, k + ": "), v)),
        h("div", { class: "small muted" }, `${when(r.created_at).slice(-5)} · ${r.kids.length ? `${r.kids.length} update(s), last ${ago(r.last)}` : ago(r.created_at)}`)))
        : h("p", { class: "muted" }, "None.")),
    h("section", { class: "wall-col" }, h("h2", {}, "Last 12 hours"),
      recent.length ? h("table", { class: "wall-table" }, h("tbody", {}, recent.map((r) => h("tr", {},
        h("td", { class: "mono" }, when(r.created_at).slice(-5)),
        h("td", {}, names[r.alert_type] || r.alert_type, r.followup ? [" ", tag(r.followup.toUpperCase(), r.followup === "cancel" ? "bad" : "info")] : null,
          h("div", { class: "small muted mono" }, (r.send_messages[0]?.subject || ""))),
        h("td", {}, r.status === "sent" ? "" : tag(nice(r.status), statusKind(r.status))))))) : h("p", { class: "muted" }, "No alerts.")),
    h("section", { class: "wall-col" }, h("h2", {}, "Queue"),
      queue.length ? queue.map((o) => h("div", { class: "wall-q" }, h("div", { class: "mono" }, o.send_at ? when(o.send_at) : "when approved"),
        h("div", {}, names[o.alert_type] || o.alert_type, " ", o.status === "awaiting_approval" ? tag("needs approval", "warn") : null, o.mode !== "live" ? [" ", modeTag(o.mode)] : null)))
        : h("p", { class: "muted" }, "Nothing scheduled."))));
  clearInterval(state.timer);
  let n = 0;
  state.timer = setInterval(() => {
    if (!location.hash.startsWith("#/status")) return clearInterval(state.timer);
    tick();
    if (++n % 3 === 0) statusView().catch(() => {});   // every 30 s
  }, 10000);
}
