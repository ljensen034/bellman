// History (with follow-ups and failure acknowledgement) and the Queue (scheduled + awaiting approval).
import { sb, state, E, h, q, show, flash, guard, go, tag, enc, ask, invoke, loadConfig, statusKind, nice, when, tz, agency,
  canSend, canLarge, isAdmin, qs, field, modeTag, allowedModes } from "./core.js";
import { alertActivity } from "./activitylog.js";

const followTag = (s) => (s.followup ? tag(s.followup === "cancel" ? "CANCEL" : "UPDATE", s.followup === "cancel" ? "bad" : "info") : null);

/** Banner for live alerts that didn't fully send and nobody has acknowledged yet. */
export async function failureBanner() {
  if (!canSend()) return null;
  const since = new Date(Date.now() - 7 * 86400000).toISOString();
  const rows = await q(sb.from("sends").select("id, alert_type, status, created_at").eq("agency_id", state.cur.agency_id)
    .eq("mode", "live").in("status", ["failed", "partial"]).is("ack_at", null).gte("created_at", since).order("id", { ascending: false }).limit(10));
  if (!rows.length) return null;
  return h("div", { class: "alert-bad banner", role: "alert" },
    h("b", {}, `${rows.length} alert${rows.length > 1 ? "s" : ""} didn't fully send. `),
    rows.slice(0, 3).map((r, i) => [i ? " · " : "", h("a", { href: "#/history/" + r.id }, `#${r.id} ${r.alert_type} (${r.status})`)]),
    rows.length > 3 ? " …" : "", " Open one to see who wasn't reached and acknowledge it.");
}

export async function historyView() {
  const c = await loadConfig();
  const p = qs();
  let query = sb.from("sends").select("id, created_at, alert_type, sender_name, mode, status, followup, parent_id, ack_at, approved_by, outbox_id, send_messages(subject)")
    .eq("agency_id", state.cur.agency_id).order("id", { ascending: false }).limit(300);
  if (p.get("type")) query = query.eq("alert_type", p.get("type"));
  if (["live", "training", "test"].includes(p.get("mode"))) query = query.eq("mode", p.get("mode"));
  if (p.get("problems")) query = query.in("status", ["failed", "partial", "no_recipient"]);
  const [rows, banner] = await Promise.all([q(query), failureBanner()]);
  const names = Object.fromEntries(c.types.map((t) => [t.id, t.name]));
  const typeSel = h("select", { "aria-label": "Alert type" }, h("option", { value: "" }, "All alert types"), c.types.map((t) => h("option", { value: t.id }, t.name)));
  typeSel.value = p.get("type") || "";
  const modeSel = h("select", { "aria-label": "Mode" }, h("option", { value: "" }, "All modes"),
    h("option", { value: "live" }, "LIVE only"), h("option", { value: "training" }, "TRAINING only"), h("option", { value: "test" }, "TEST only"));
  modeSel.value = p.get("mode") || "";
  const probSel = h("label", { class: "check" }, h("input", { type: "checkbox", id: "prob", checked: !!p.get("problems") }), "Problems only");
  show(h("div", { class: "stack" }, banner,
    h("div", { class: "row" }, h("div", { class: "grow" }, h("h1", {}, "Send history"),
      h("p", { class: "muted" }, "Every alert, who sent it, where it went, and what the email provider or Active911 answered.")),
      h("form", { class: "row tight", onsubmit: (e) => { e.preventDefault(); go(`#/history?type=${enc(typeSel.value)}&mode=${modeSel.value}${document.getElementById("prob").checked ? "&problems=1" : ""}`); } },
        typeSel, modeSel, probSel, h("button", { class: "btn" }, "Filter"))),
    h("section", { class: "panel tablebox" }, h("table", { class: "hist" },
      h("thead", {}, h("tr", {}, ["Time", "Alert", "Pages", "Sent by", "Mode", "Status"].map((x) => h("th", {}, x)))),
      h("tbody", {}, rows.length ? rows.map((r) => h("tr", { class: "click" + (["failed", "partial"].includes(r.status) && !r.ack_at && r.mode === "live" ? " unacked" : "") },
        h("td", { class: "mono nowrap" }, h("a", { href: "#/history/" + r.id }, when(r.created_at))),
        h("td", {}, names[r.alert_type] || r.alert_type, " ", followTag(r), r.outbox_id ? [" ", tag(r.approved_by ? "approved" : "scheduled", "info")] : null),
        h("td", { class: "mono small" }, r.send_messages.map((m) => m.subject).join(" · ")),
        h("td", {}, r.sender_name), h("td", {}, modeTag(r.mode)),
        h("td", {}, tag(nice(r.status), statusKind(r.status)), r.ack_at ? h("span", { class: "small muted" }, " seen") : null)))
        : h("tr", {}, h("td", { colspan: 6, class: "muted" }, "Nothing sent yet.")))))));
}

export async function historyDetail(id) {
  const c = await loadConfig();
  const ag = agency();
  const s = await q(sb.from("sends").select("*").eq("id", id).eq("agency_id", state.cur.agency_id).maybeSingle());
  if (!s) return show(h("p", {}, "Not found."));
  const [msgs, kids, parent] = await Promise.all([
    q(sb.from("send_messages").select("*").eq("send_id", id).order("id")),
    q(sb.from("sends").select("id, created_at, followup, sender_name, status").eq("parent_id", id).order("id")),
    s.parent_id ? q(sb.from("sends").select("id, created_at, alert_type, sender_name").eq("id", s.parent_id).maybeSingle()) : null,
  ]);
  const act = await alertActivity([s.id, ...kids.map((k) => k.id)]).catch(() => null);
  const alert = c.types.find((t) => t.id === s.alert_type);
  const labels = Object.fromEntries((alert?.fields || []).map((f) => [f.path, f.label]));
  const vals = Object.entries(s.values || {}).filter(([, v]) => E.fmt(v));
  const canceled = kids.some((k) => k.followup === "cancel");
  const actions = [];
  if (canSend()) {
    if (alert?.status === "active" && !s.followup) actions.push(h("a", { class: "btn small", href: `#/send?from=${s.id}` }, "Use again"));
    const modeOk = allowedModes().includes(s.mode);
    if (modeOk && s.followup !== "cancel" && alert?.status === "active" && !canceled) {
      const root = s.followup ? s.parent_id : s.id;
      actions.push(h("a", { class: "btn small", href: `#/send?update=${root}` }, "Send update"));
    }
    if (modeOk && !s.parent_id && !canceled && msgs.some((m) => (m.group_ids || []).length)) {
      actions.push(h("button", { class: "btn small danger", onclick: () => cancelAlert(s) }, "Cancel this alert"));
    }
    if (!s.parent_id && alert?.tracks_incident && !canceled) {
      actions.push(s.closed_at
        ? h("button", { class: "btn small", onclick: () => guard(async () => { await q(sb.rpc("reopen_incident", { p_send: s.id })); historyDetail(id); }) }, "Reopen on board")
        : h("button", { class: "btn small", onclick: () => guard(async () => { await q(sb.rpc("close_incident", { p_send: s.id })); flash("Closed on the incident board."); historyDetail(id); }) }, "Close incident"));
    }
    if (["failed", "partial"].includes(s.status) && s.mode === "live" && !s.ack_at) {
      actions.push(h("button", { class: "btn small", onclick: () => guard(async () => {
        await q(sb.rpc("ack_send", { p_send: s.id })); flash("Marked as seen."); historyDetail(id);
      }) }, "Acknowledge problem"));
    }
  }
  show(h("div", { class: "stack" }, h("div", {}, h("a", { href: "#/history" }, "History"), ` / #${s.id}`),
    h("div", { class: "row tight" }, h("h1", { class: "grow" }, alert?.name || s.alert_type, " ", followTag(s)),
      modeTag(s.mode), tag(nice(s.status), statusKind(s.status))),
    s.closed_at ? h("p", { class: "small muted" }, `Closed on the incident board by ${s.closed_by || "a cancel"} at ${when(s.closed_at)}.`) : null,
    actions.length ? h("div", { class: "toolbar" }, actions) : null,
    s.ack_at ? h("p", { class: "small muted" }, `Problem acknowledged by ${s.ack_by} at ${when(s.ack_at)}.`) : null,
    parent || kids.length ? h("section", { class: "panel thread" }, h("h2", {}, "Thread"),
      parent ? h("p", {}, "Follow-up to ", h("a", { href: "#/history/" + parent.id }, `#${parent.id}`), ` (${when(parent.created_at)}, ${parent.sender_name})`) : null,
      kids.map((k) => h("p", {}, followTag(k), " ", h("a", { href: "#/history/" + k.id }, `#${k.id}`), ` ${when(k.created_at)} by ${k.sender_name} `,
        tag(nice(k.status), statusKind(k.status))))) : null,
    h("div", { class: "row" },
      h("section", { class: "panel grow stack" }, h("h2", {}, "Form values"),
        h("div", { class: "kv" }, h("div", {}, "Sent"), h("div", { class: "mono" }, when(s.created_at)), h("div", {}, "Sent by"),
          h("div", {}, `${s.sender_name} (${s.user_email})`),
          s.approved_by ? [h("div", {}, "Approved by"), h("div", {}, s.approved_by)] : null,
          s.outbox_id ? [h("div", {}, "From queue"), h("div", {}, h("a", { href: "#/queue" }, "#" + s.outbox_id))] : null,
          s.note ? [h("div", {}, "Note"), h("div", {}, s.note)] : null,
          vals.map(([k, v]) => [h("div", {}, labels[k] || k), h("div", {}, E.fmt(v))])),
        (s.warnings || []).length ? h("div", { class: "alert-warn" }, s.warnings.map((w) => h("p", {}, w))) : null),
      h("section", { class: "grow stack" }, msgs.map((m) => h("article", { class: "msg" },
        h("div", { class: "msg-h" }, h("div", {}, h("div", { class: "mono" }, m.subject), h("div", { class: "to" }, "To: " + (m.groups || []).join(", "))),
          h("span", {}, m.channel ? tag(m.channel.replace("snpp", "SNPP").replace("+", " + "), "info") : null, " ", tag(nice(m.status), statusKind(m.status)))),
        h("pre", {}, m.body_text), h("div", { class: "msg-h small muted detail" }, m.detail))))), act));

}

/** Send CANCELED: to every group the original alert reached. Used by History and the incident board. */
export async function cancelAlert(sendRow, after) {
  const ag = agency();
  const messages = await q(sb.from("send_messages").select("subject, groups").eq("send_id", sendRow.id).order("id"));
  const subj = messages.map((m) => h("li", { class: "mono small" }, `${ag.cancel_prefix}${m.subject} → ${(m.groups || []).join(", ")}`));
  const n = await ask({ title: "Send a cancel?", ok: "Send cancel", danger: true,
    body: [h("p", {}, "Every group that got this alert gets the same message again, with the subject starting ", h("b", {}, ag.cancel_prefix.trim()), ". ",
      sendRow.mode !== "live" ? ["It goes out in ", modeTag(sendRow.mode), " mode, like the original."] : null),
      h("ul", { class: "confirm-list" }, subj)], input: { label: "Note (optional, e.g. why it's canceled)", multiline: true } });
  if (n === false) return;
  const r = await invoke({ action: "cancel_alert", parent_id: sendRow.id, note: String(n).trim(), confirm: true, client_key: crypto.randomUUID() });
  if (r.error) return flash(r.error, "bad");
  flash(r.status === "sent" || r.status === "skipped" ? "Cancel sent." : `Cancel ${r.status}. Check the details.`, r.status === "failed" || r.status === "partial" ? "bad" : "ok");
  if (after) after(r); else go("#/history/" + r.send_id);
}

// ------------------------------------------------------------------ queue
export async function queueView() {
  const c = await loadConfig();
  const names = Object.fromEntries(c.types.map((t) => [t.id, t.name]));
  const rows = await q(sb.from("outbox").select("*").eq("agency_id", state.cur.agency_id).order("id", { ascending: false }).limit(200));
  const waiting = rows.filter((r) => r.status === "awaiting_approval").sort((a, b) => (a.send_at || "") < (b.send_at || "") ? -1 : 1);
  const sched = rows.filter((r) => ["scheduled", "sending"].includes(r.status)).sort((a, b) => (a.send_at < b.send_at ? -1 : 1));
  const done = rows.filter((r) => !["scheduled", "sending", "awaiting_approval"].includes(r.status)).slice(0, 30);
  const mine = (r) => r.created_by === state.me.user.id;

  const act = async (action, r, extra = {}, msg = "Done.") => {
    const out = await invoke({ action, id: r.id, ...extra });
    if (out.error) return flash(out.error, "bad");
    flash(out.results ? `Sent: ${out.status}.` : msg, out.status && out.status !== "sent" && out.results ? "bad" : "ok");
    queueView();
  };
  const what = (r) => h("td", {}, h("div", {}, names[r.alert_type] || r.alert_type, " ", r.followup ? tag(r.followup.toUpperCase(), "info") : null,
    r.mode !== "live" ? [" ", modeTag(r.mode)] : null),
    h("div", { class: "small muted mono" }, r.summary || ""));
  const groupsCell = (r) => h("td", { class: "mono" }, r.group_count ?? "");
  const time = (r) => h("td", { class: "mono nowrap" }, r.send_at ? when(r.send_at) : "as soon as approved");

  const waitingRows = waiting.map((r) => h("tr", {}, time(r), what(r), groupsCell(r), h("td", {}, r.created_email),
    h("td", { class: "nowrap" }, canLarge() && !mine(r) ? [
      h("button", { class: "btn small primary", onclick: async () => {
        const ok = await ask({ title: `Approve: ${r.group_count} groups`, typed: String(r.group_count), ok: r.send_at && Date.parse(r.send_at) > Date.now() ? "Approve" : "Approve and send",
          body: [h("p", {}, `Requested by ${r.created_email}.`), h("p", { class: "mono small" }, r.summary)] });
        if (ok) act("outbox_approve", r, {}, "Approved.");
      } }, "Approve"), " ",
      h("button", { class: "btn small", onclick: async () => {
        const n = await ask({ title: "Turn down this alert?", ok: "Turn down", danger: true, input: { label: "Why (emailed to the requester)", multiline: true } });
        if (n !== false) act("outbox_reject", r, { note: n }, "Turned down.");
      } }, "Turn down")] : h("span", { class: "small muted" }, mine(r) ? "waiting for someone else" : "needs an approver"),
    mine(r) || isAdmin() ? [" ", h("button", { class: "btn small", onclick: async () => {
      if (await ask({ title: "Withdraw this request?", ok: "Withdraw", danger: true })) act("outbox_cancel", r, {}, "Withdrawn.");
    } }, "Withdraw")] : null)));

  const schedRows = sched.map((r) => h("tr", {}, time(r), what(r), groupsCell(r), h("td", {}, r.created_email, r.approved_by ? h("div", { class: "small muted" }, "approved by " + r.approved_by) : null),
    h("td", { class: "nowrap" }, r.status === "sending" ? tag("sending", "info") : mine(r) || isAdmin() ? [
      h("button", { class: "btn small", onclick: async () => {
        const v = await ask({ title: "New send time", ok: "Reschedule", input: { label: `Date and time (${tz().replace(/_/g, " ")})`, type: "datetime-local", value: E.utcToZoned(r.send_at, tz()) } });
        if (v) await guard(() => act("outbox_reschedule", r, { send_at: E.zonedToUtc(v, tz()).toISOString() }, "Rescheduled."));
      } }, "Reschedule"), " ",
      h("button", { class: "btn small", onclick: async () => {
        if (await ask({ title: "Send it now?", ok: "Send now", body: [h("p", { class: "mono small" }, r.summary)] })) act("outbox_send_now", r);
      } }, "Send now"), " ",
      h("button", { class: "btn small danger", onclick: async () => {
        if (await ask({ title: "Cancel this scheduled alert?", ok: "Cancel it", cancel: "Keep it", danger: true })) act("outbox_cancel", r, {}, "Canceled.");
      } }, "Cancel")] : null)));

  const table = (head, body, empty) => h("section", { class: "panel tablebox" }, h("table", {},
    h("thead", {}, h("tr", {}, head.map((x) => h("th", {}, x)))),
    h("tbody", {}, body.length ? body : h("tr", {}, h("td", { colspan: head.length, class: "muted" }, empty)))));
  show(h("div", { class: "stack" },
    h("div", {}, h("h1", {}, "Queue"), h("p", { class: "muted" }, `Scheduled alerts and alerts waiting for approval. Times are ${tz().replace(/_/g, " ")}.`)),
    h("h2", {}, `Waiting for approval (${waiting.length})`),
    table(["Send", "Alert", "Groups", "Requested by", ""], waitingRows, "Nothing waiting."),
    h("h2", {}, `Scheduled (${sched.length})`),
    table(["Send at", "Alert", "Groups", "Scheduled by", ""], schedRows, "Nothing scheduled."),
    h("h2", {}, "Recently finished"),
    table(["When", "Alert", "Groups", "By", "Result"], done.map((r) => h("tr", {}, time(r), what(r), groupsCell(r), h("td", {}, r.created_email),
      h("td", {}, tag(nice(r.status), statusKind(r.status)), r.send_id ? [" ", h("a", { href: "#/history/" + r.send_id }, "#" + r.send_id)] : null,
        r.detail && !r.send_id ? h("div", { class: "small muted" }, r.detail) : null,
        r.decided_note ? h("div", { class: "small muted" }, "Note: " + r.decided_note) : null))), "Nothing yet.")));
}
