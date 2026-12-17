// Send Alert: pick a type, fill the form (or reuse a recent alert / preset / draft), preview exactly
// what Active911 receives, then send now, schedule, or request approval for a large send.
import { check as checkFailures } from "./alarm.js";
import { sb, state, E, h, $, q, show, flash, guard, go, tag, enc, field, ask, invoke, loadConfig, drafts, qs, when, tz,
  agency, canLarge, canSchedule, sender, isAdmin, canCad, mode, allowedModes, MODES, modeTag } from "./core.js";

const SECTION = { INCIDENTINFORMATION: "Incident", BRUSHINFORMATION: "Brush",
  ISTHEREACOMMUNICATIONSPLANISSUED: "Communications plan", CMPCH: "Communications plan" };
const sectionOf = (f) => f.section || (f.path === "INCIDENTINFORMATION.SPECIALTYNOTES" ? "Specialty alert" : SECTION[f.path.split(".")[0]] || "Details");
const KNOWN_ORDER = ["Incidents", "Emergency", "Staffing & duty", "Staffing", "Fleet & health", "Fleet", "Events"];

function pickSenderView() {
  const sel = h("select", { id: "sender" }, h("option", { value: "" }, "Select…"));
  q(sb.from("senders").select("id, name, rank").eq("agency_id", state.cur.agency_id).eq("active", true).order("name")).then((rows) =>
    rows.forEach((s) => sel.append(h("option", { value: s.id }, `${s.name} — ${s.rank}`))));
  const btn = h("button", { class: "btn primary" }, "Save");
  show(h("section", { class: "panel stack narrow" }, h("h1", {}, "Who's sending?"),
    h("p", { class: "muted" }, "Every alert ends with a SENT BY line. Pick your name once; an admin can change it later."),
    h("form", { class: "row", onsubmit: (e) => { e.preventDefault(); guard(async () => {
      if (!sel.value) throw new Error("Pick your name.");
      await q(sb.rpc("set_my_sender", { p_agency: state.cur.agency_id, p_sender_id: Number(sel.value) }));
      await state.reboot();
    }, btn); } }, h("div", { class: "grow" }, h("label", { class: "lbl", for: "sender" }, "Your name and rank"), sel), btn),
    h("p", { class: "small muted" }, "Not listed? Ask an agency admin to add you under Admin › Senders.")));
}

export async function sendView() {
  if (!sender()) return pickSenderView();
  const c = await loadConfig();
  const ag = agency();
  const params = qs();
  const live = c.types.filter((t) => t.status !== "retired");
  const most = live.filter((t) => t.shortcut).sort((a, b) => a.shortcut - b.shortcut);
  const cats = {};
  live.filter((t) => !t.shortcut).forEach((t) => (cats[t.category || "Other"] ||= []).push(t));
  const order = [...KNOWN_ORDER.filter((k) => cats[k]), ...Object.keys(cats).filter((k) => !KNOWN_ORDER.includes(k) && k !== "Other").sort(),
    ...(cats.Other ? ["Other"] : [])];
  const hasTest = !!c.status.has_test_pager;
  const threshold = ag.large_send_threshold || 0;

  // follow-up / reuse
  let parent = null, initial = null;
  if (params.get("update")) {
    parent = await q(sb.from("sends").select("*").eq("id", Number(params.get("update"))).eq("agency_id", ag.id).maybeSingle());
    if (!parent) flash("Original alert not found.", "bad");
    else initial = parent.values;
  } else if (params.get("from")) {
    const src = await q(sb.from("sends").select("alert_type, values").eq("id", Number(params.get("from"))).eq("agency_id", ag.id).maybeSingle());
    if (src) { initial = src.values; params.set("type", src.alert_type); }
  }

  const md = parent ? parent.mode : mode();   // follow-ups go out in the original alert's mode
  const blocked = !allowedModes().includes(md);
  let alert = null, timer = null, last = null, clientKey = null, busy = false, sentJson = null, recentSame = [];

  // ---------------------------------------------------------------- left: types + recent
  const typeBtn = (t) => h("button", { type: "button", class: "type" + (t.status !== "active" ? " dim" : ""), "data-id": t.id,
    onclick: () => choose(t.id) }, h("span", {}, t.name), t.shortcut ? h("kbd", {}, "F" + t.shortcut) : null,
    t.status !== "active" ? tag("no template", "warn") : null);
  const find = h("input", { id: "find", type: "search", placeholder: "Search alert types", autocomplete: "off",
    oninput: () => { const s = find.value.trim().toUpperCase();
      document.querySelectorAll(".type").forEach((b) => b.classList.toggle("hidden", !!s && !b.textContent.toUpperCase().includes(s))); } });
  const recentBox = h("div", {});
  const types = h("section", { class: "panel types", "aria-label": "Alert types" }, h("label", { class: "lbl", for: "find" }, "Alert type"), find,
    parent ? null : recentBox,
    most.length ? [h("div", { class: "grp" }, "MOST USED"), most.map(typeBtn)] : null,
    order.map((k) => [h("div", { class: "grp" }, k.toUpperCase()), cats[k].map(typeBtn)]),
    live.length ? null : h("p", { class: "muted small" }, isAdmin() ? "No alert types yet. Add one under Admin › Alert types." : "No alert types yet."));
  if (!parent) loadRecent(recentBox);

  // ---------------------------------------------------------------- middle: form
  const fields = h("div", { class: "fields", id: "fields", oninput: changed, onchange: changed });
  const title = h("h1", {}), sub = h("p", { class: "muted small" });
  const presetSel = h("select", { id: "preset", "aria-label": "Preset", onchange: () => applyPreset() }, h("option", { value: "" }, "Presets…"));
  const presetBar = h("div", { class: "toolbar" }, presetSel,
    canCad() ? h("button", { type: "button", class: "btn small", onclick: cadPaste }, "Paste from CAD") : null,
    h("button", { type: "button", class: "btn small", onclick: savePreset }, "Save as preset"),
    h("button", { type: "button", class: "btn small", onclick: deletePreset, id: "preset-del", disabled: true }, "Delete preset"),
    h("button", { type: "button", class: "btn small", onclick: clearForm }, "Clear form"));
  const note = h("textarea", { id: "note", rows: 2, placeholder: "Optional — added at the end as NOTE: …" });
  const followBox = parent ? h("div", { class: "alert-info stack" },
    h("div", {}, h("b", {}, "Update to alert #" + parent.id), " sent " + when(parent.created_at) + " by " + parent.sender_name + ". ",
      `Subjects start with "${ag.update_prefix.trim()}". Change what's different and add a note. `,
      parent.mode !== "live" ? ["It goes out in ", modeTag(parent.mode), " mode, like the original. "] : null,
      " ", h("a", { href: "#/history/" + parent.id }, "View original")),
    field("Note", note)) : null;

  // schedule
  const schedOn = h("input", { type: "checkbox", id: "sched-on", onchange: () => { schedAt.disabled = !schedOn.checked; preview(); } });
  const schedAt = h("input", { type: "datetime-local", id: "sched-at", disabled: true, onchange: () => preview() });
  schedAt.value = E.utcToZoned(new Date(Date.now() + 15 * 60000), tz());
  const schedBox = canSchedule() ? h("div", { class: "schedule" },
    h("label", { class: "check" }, schedOn, "Schedule for later"), schedAt, h("span", { class: "small muted" }, tz().replace(/_/g, " "))) : null;

  const form = h("form", { class: "stack hidden", autocomplete: "off", onsubmit: (e) => e.preventDefault() },
    h("div", {}, h("button", { type: "button", class: "btn small phone-only", onclick: () => { layout.classList.remove("chosen"); window.scrollTo(0, 0); } }, "‹ Change alert type"),
      title, sub), followBox, parent ? null : presetBar, fields, schedBox,
    h("div", { class: "sender" }, "SENT BY: ", sender().name, " · ", sender().rank));
  const empty = h("div", {}, h("h1", {}, "Pick an alert type"),
    h("p", { class: "muted" }, most.length ? `Choose from the list, or press F1–F${most.length} for the most used alerts.` : "Choose from the list."),
    h("p", { class: "small muted" }, "Ctrl+Enter sends in the mode shown at the top: LIVE, TRAINING (test group only) or TEST (nothing sent)."));

  // ---------------------------------------------------------------- right: preview + send
  const problems = h("div", { class: "alert-bad hidden" }), warnings = h("div", { class: "alert-warn hidden" });
  const list = h("div", { class: "stack" }, h("p", { class: "muted" }, "What Active911 will receive appears here as you type."));
  const count = h("span", { class: "small muted" });
  const bLive = h("button", { type: "button", class: "btn primary send-" + md, disabled: true, onclick: () => submit() }, "Send alert");
  const result = h("div", { class: "hidden" });

  const layout = h("div", { class: "send" }, types,
    h("section", { class: "panel stack", "aria-label": "Alert form" }, empty, form),
    h("section", { class: "stack preview", "aria-label": "Preview and send" },
      h("div", { class: "panel stack" }, h("div", { class: "row tight" }, h("h2", { class: "grow" }, "Preview"), count), problems, warnings, list),
      h("div", { class: "actions sendbar" }, md !== "live" ? modeTag(md) : null, bLive), result));
  show(layout);

  // ---------------------------------------------------------------- form building
  function input(f, i, val) {
    const id = "f" + i;
    const wrap = h("div", { "data-path": f.path, class: f.widget === "textarea" || f.widget === "multi" ? "wide" : "" });
    if (f.widget === "checkbox") return h("div", { "data-path": f.path }, h("label", { class: "check" },
      h("input", { type: "checkbox", id, name: f.path, checked: String(val).toUpperCase() === "YES" }), f.label));
    if (f.widget === "multi") {
      const chosen = Array.isArray(val) ? val.map(E.matchKey) : [];
      wrap.append(h("fieldset", { class: "checks" }, h("legend", { class: "lbl" }, f.label, f.required ? h("span", { class: "req" }, " *") : null),
        (c.lists[f.list] || []).map((o, j) => h("label", { class: "check" },
          h("input", { type: "checkbox", name: f.path, value: o, id: id + "_" + j, checked: chosen.includes(E.matchKey(o)) }), o))));
      return wrap;
    }
    wrap.append(h("label", { class: "lbl", for: id }, f.label, f.required ? h("span", { class: "req", "aria-hidden": "true" }, " *") : null));
    const opts = f.list ? c.lists[f.list] || [] : [];
    let el;
    if (f.widget === "select") el = h("select", { id, name: f.path }, h("option", { value: "" }, "Select…"), opts.map((o) => h("option", { value: o }, o)));
    else if (f.widget === "textarea") el = h("textarea", { id, name: f.path, rows: 3 });
    else if (f.widget === "date") el = h("input", { id, name: f.path, type: "date" });
    else {
      el = h("input", { id, name: f.path, type: "text", spellcheck: "false" });
      if (opts.length) { wrap.append(h("datalist", { id: id + "_l" }, opts.map((o) => h("option", { value: o })))); el.setAttribute("list", id + "_l"); }
    }
    el.value = Array.isArray(val) ? val.join(", ") : val ?? "";
    if (f.widget === "select" && val && !opts.some((o) => o === val)) el.append(h("option", { value: val, selected: true }, val));
    wrap.append(el);
    if (f.help) wrap.append(h("p", { class: "small muted help" }, f.help));
    return wrap;
  }
  function raw() {
    const v = {};
    for (const f of alert.fields) {
      const ns = document.getElementsByName(f.path);
      if (!ns.length) continue;
      if (f.widget === "multi") v[f.path] = [...ns].filter((n) => n.checked).map((n) => n.value);
      else if (f.widget === "checkbox") v[f.path] = ns[0].checked ? "YES" : "NO";
      else v[f.path] = ns[0].value;
    }
    return v;
  }
  function visibleValues() {
    const v = raw(), out = {};
    for (const f of alert.fields) if (E.isVisible(f, v) && v[f.path] !== undefined) out[f.path] = v[f.path];
    return out;
  }
  function applyVisibility() {
    const v = raw();
    for (const f of alert.fields) document.querySelector(`[data-path="${CSS.escape(f.path)}"]`)?.classList.toggle("hidden", !E.isVisible(f, v));
    const kids = [...fields.children];
    kids.forEach((k, i) => {
      if (!k.classList.contains("section-h")) return;
      let any = false;
      for (let j = i + 1; j < kids.length && !kids[j].classList.contains("section-h"); j++) if (!kids[j].classList.contains("hidden")) { any = true; break; }
      k.classList.toggle("hidden", !any);
    });
  }
  function changed() {
    applyVisibility(); clearTimeout(timer);
    timer = setTimeout(() => {
      preview();
      const v = raw();
      if (alert && !parent && JSON.stringify(v) !== sentJson) drafts.set(alert.id, v);   // don't keep what was just sent
    }, 250);
  }
  function fill(values) {
    fields.textContent = "";
    let lastSec = null;
    alert.fields.forEach((f, i) => {
      const sec = sectionOf(f);
      if (sec !== lastSec && i > 0) fields.append(h("div", { class: "section-h" }, sec));
      lastSec = sec;
      fields.append(input(f, i, values?.[f.path] ?? f.default ?? ""));
    });
    applyVisibility(); preview();
  }

  async function choose(id, values = null) {
    const t = c.types.find((x) => x.id === id);
    if (!t) return flash("That alert type isn't available.", "bad");
    alert = t;
    sentJson = null;
    clientKey = crypto.randomUUID();
    document.querySelectorAll(".type").forEach((b) => b.classList.toggle("on", b.dataset.id === id));
    empty.classList.add("hidden"); form.classList.remove("hidden"); result.classList.add("hidden");
    title.textContent = alert.name;
    const draft = values ? null : drafts.get(alert.id);
    sub.textContent = alert.status === "active" ? (draft && !parent ? "Restored your unsent draft." : "") : "No template yet — preview only.";
    fill(values || draft || {});
    loadPresets();
    loadRecentSame();
    layout.classList.add("chosen");   // phones: hide the type list while filling in the form
    if (innerWidth < 760) window.scrollTo(0, 0);
  }
  function clearForm() { if (!alert) return; drafts.clear(alert.id); sub.textContent = ""; presetSel.value = ""; fill({}); }

  // ---------------------------------------------------------------- presets
  let presets = [];
  async function loadPresets() {
    if (parent || !alert) return;
    presets = await q(sb.from("presets").select("*").eq("agency_id", ag.id).eq("alert_type", alert.id).order("name"));
    presetSel.textContent = "";
    presetSel.append(h("option", { value: "" }, presets.length ? `Presets (${presets.length})…` : "No presets yet"),
      ...presets.map((p) => h("option", { value: p.id }, p.name + (p.shared ? "" : " (just me)"))));
    $("preset-del").disabled = true;
  }
  function applyPreset() {
    const p = presets.find((x) => String(x.id) === presetSel.value);
    $("preset-del").disabled = !p || !(p.created_by === state.me.user.id || isAdmin());
    if (p) { fill(p.values); sub.textContent = `Filled from preset "${p.name}".`; }
  }
  async function savePreset() {
    if (!alert) return;
    const name = await ask({ title: "Save as preset", body: [h("p", { class: "muted" }, "Saves what's in the form now so anyone in your agency can fill it in one click.")],
      ok: "Save", input: { label: "Preset name", value: "" } });
    if (!name || !name.trim()) return;
    await guard(async () => {
      await q(sb.from("presets").insert({ agency_id: ag.id, alert_type: alert.id, name: name.trim(), values: visibleValues(),
        created_by: state.me.user.id, shared: true }));
      flash(`Preset "${name.trim()}" saved.`); await loadPresets();
    });
  }
  async function deletePreset() {
    const p = presets.find((x) => String(x.id) === presetSel.value);
    if (!p || !(await ask({ title: `Delete preset "${p.name}"?`, ok: "Delete", danger: true }))) return;
    await guard(async () => { await q(sb.from("presets").delete().eq("id", p.id)); flash("Preset deleted."); await loadPresets(); });
  }

  // ---------------------------------------------------------------- preview
  function listItems(box, items) {
    box.textContent = "";
    box.classList.toggle("hidden", !items.length);
    if (items.length) box.append(h("ul", { class: "problems" }, items.map((t) => h("li", {}, t))));
  }
  function sendAtIso() {
    if (!schedBox || !schedOn.checked) return null;
    return E.zonedToUtc(schedAt.value, tz()).toISOString();
  }
  function preview() {
    if (!alert) return;
    const values = visibleValues();
    const { messages, warnings: w } = E.buildMessages(alert, c.rules, c.templates, c.groups, values,
      { name: sender().name, rank: sender().rank, email: state.me.user.email }, new Date(),
      { timeZone: tz(), agencyName: ag.name, followup: parent ? { kind: "update", prefix: ag.update_prefix, note: note.value } : null });
    const p = E.validate(alert, values, c.lists);
    let sched = null;
    try { sched = sendAtIso(); if (sched && Date.parse(sched) < Date.now() + 60000) p.push("Pick a send time at least a minute from now."); }
    catch (e) { p.push(e.message); }
    const groupCount = E.countGroups(messages.filter((m) => m.deliverable));
    const large = md === "live" && threshold > 0 && groupCount >= threshold;
    const dup = !parent && md !== "test" ? E.findDuplicate(alert, values, recentSame) : null;
    if (dup) w.unshift(`Possible duplicate: the same ${alert.name} went out at ${when(dup.created_at).slice(-5)} (#${dup.id}, ${dup.sender_name}).`);
    if (md === "training" && !hasTest) p.push("TRAINING mode needs the test group Pager ID (Admin › Delivery).");
    if (blocked) p.push(`Your account can't send in ${MODES[md].label} mode.`);
    last = { messages, groupCount, large, sched, dup };
    list.textContent = "";
    for (const m of messages) list.append(h("article", { class: "msg" },
      h("div", { class: "msg-h" }, h("div", { class: "to" }, "To: " + (m.to.map((g) => g.name).join(", ") || "—") +
        (m.bcc.length ? ` · +${m.bcc.length} more` : "")), m.deliverable ? null : tag("No address", "warn")),
      h("pre", {}, E.pageText(m, ag.subject_first_line))));
    if (!messages.length) list.append(h("p", { class: "muted" }, "Nothing would be sent with these choices."));
    count.textContent = "";
    if (messages.length) count.append(`${messages.length} message${messages.length > 1 ? "s" : ""} · ${groupCount} group${groupCount === 1 ? "" : "s"} `,
      large ? tag("large send", "warn") : "");
    listItems(warnings, w); listItems(problems, p);
    const ready = alert.status === "active" && messages.length && !p.length;
    const what = parent ? "update" : "alert";
    bLive.textContent = md === "test" ? (sched ? `Schedule test (nothing is sent)` : `Run test — nothing is sent`)
      : md === "training" ? (sched ? `Schedule ${what} to test group` : `Send ${what} to test group`)
      : large && !canLarge() ? (sched ? "Schedule — needs approval" : "Request approval")
      : sched ? `Schedule ${what}` : `Send ${what}`;
    bLive.disabled = busy || !(ready && (md !== "live" || messages.some((m) => m.deliverable)));
  }
  if (parent) note.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(preview, 250); });

  // ---------------------------------------------------------------- send
  function report(kind, text, link) {
    result.className = kind === "ok" ? "flash" : kind === "warn" ? "alert-warn" : "alert-bad";
    result.textContent = text;
    if (link) result.append(" ", h("a", { href: link[0] }, link[1]));
    result.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
  async function confirmLive() {
    const { messages, groupCount, large, sched } = last;
    const lines = messages.filter((m) => m.deliverable).map((m) => h("li", { class: "mono small" }, `${m.subject} → ${m.to.map((g) => g.name).join(", ")}`));
    const head = sched ? `Schedule for ${E.formatZoned(sched, tz())} (${tz().replace(/_/g, " ")})` : "Send now";
    if (large && !canLarge()) {
      return ask({ title: "This alert needs approval", ok: sched ? "Schedule and request approval" : "Request approval",
        body: [h("p", {}, `It pages ${groupCount} groups. Alerts to ${threshold} or more groups need approval from someone allowed to send large alerts.`),
          h("ul", { class: "confirm-list" }, lines), h("p", { class: "small muted" }, "Approvers see it on the Queue page. You'll get an email if it's turned down.")] });
    }
    if (large) {
      return ask({ title: `Large send: ${groupCount} groups`, ok: sched ? "Schedule" : "Send now", typed: String(groupCount),
        body: [h("p", {}, head + ". This pages a lot of people. Check the list before you confirm."), h("ul", { class: "confirm-list" }, lines)] });
    }
    return ask({ title: sched ? "Schedule this alert?" : parent ? "Send this update live?" : "Send this alert live?", ok: sched ? "Schedule" : "Send now",
      body: [h("p", { class: "muted" }, head), h("ul", { class: "confirm-list" }, lines)] });
  }
  async function submit() {
    if (busy || !alert || !last || bLive.disabled) return;
    if (last.dup && !(await ask({ title: "Send it again?", ok: "Send anyway", danger: true, cancel: "Don't send",
      body: [h("p", {}, `The same ${alert.name} went out at ${when(last.dup.created_at)} (#${last.dup.id}) by ${last.dup.sender_name}.`),
        h("p", { class: "small muted" }, "If this is a new incident or new information, send it anyway. To add to the earlier alert, use Send update from its history page.")] }))) return;
    if (md === "live" && !(await confirmLive())) return;
    if (md === "training" && !(await ask({ title: last.sched ? "Schedule for the test group?" : "Send to the test group?", ok: last.sched ? "Schedule" : "Send",
      body: [h("p", {}, "TRAINING mode: this goes only to the Active911 test group, not to the groups shown in the preview.")] }))) return;
    busy = true; bLive.disabled = true;
    report("ok", md === "test" ? "Recording the test…" : last.sched ? "Scheduling…" : md === "training" ? "Paging the test group…" : "Sending to Active911… SNPP pages can take up to 20 seconds.");
    const body = { action: "send", alert_type: alert.id, values: visibleValues(), mode: md, confirm: md === "live",
      confirm_large: md === "live" && last.large && canLarge(), confirm_duplicate: !!last.dup, client_key: clientKey, send_at: last.sched,
      parent_id: parent?.id || null, note: parent ? note.value.trim() : null };
    let r = await invoke(body);
    if (r.needs_large_confirm) {   // threshold changed since the page loaded
      if (await ask({ title: `Large send: ${r.group_count} groups`, typed: String(r.group_count), ok: "Send" })) r = await invoke({ ...body, confirm_large: true });
    }
    if (r.needs_duplicate_confirm) {   // someone else sent it a moment ago
      if (await ask({ title: "Send it again?", ok: "Send anyway", danger: true, cancel: "Don't send", body: [h("p", {}, r.error)] }))
        r = await invoke({ ...body, confirm_duplicate: true });
      else r = { error: "Not sent: possible duplicate." };
    }
    busy = false;
    if (r.error) { report("bad", r.error + (r.problems ? " " + r.problems.join(" ") : "")); preview(); return; }
    clientKey = crypto.randomUUID();
    if (r.mode !== "test" || r.outbox_id) sentJson = JSON.stringify(raw());
    if (r.outbox_id) {
      report(r.status === "awaiting_approval" ? "warn" : "ok", r.message, ["#/queue", "Open the queue"]);
      if (!parent) drafts.clear(alert.id);
      preview(); return;
    }
    const bad = r.results.filter((x) => x.status !== "sent");
    const label = r.mode === "training" ? "Sent to the test group" : parent ? "Update sent" : "Alert sent";
    if (r.mode === "test") report("ok", `TEST recorded: ${r.results.length} message(s) rendered, nothing sent.`, ["#/history/" + r.send_id, "View in history"]);
    else if (!bad.length) report("ok", `${label}: ${r.results.length} message(s) via ${[...new Set(r.results.map((x) => x.channel))].join(", ")}.`, ["#/history/" + r.send_id, "View in history"]);
    else report("bad", `${label} with problems: ` + bad.map((x) => `${x.subject} — ${x.detail}`).join("; ") +
      " Supervisors on the failure list were alerted.", ["#/history/" + r.send_id, "View in history"]);
    if (r.mode !== "test" && !parent) drafts.clear(alert.id);
    if (r.status === "failed" || r.status === "partial" || r.status === "no_recipient") checkFailures();
    loadRecentSame();
  }

  // ---------------------------------------------------------------- duplicates and CAD paste
  async function loadRecentSame() {
    if (!alert || parent || md === "test" || !ag.duplicate_window_minutes) { recentSame = []; preview(); return; }
    const since = new Date(Date.now() - ag.duplicate_window_minutes * 60000).toISOString();
    recentSame = await q(sb.from("sends").select("id, created_at, values, sender_name").eq("agency_id", ag.id).eq("alert_type", alert.id)
      .eq("mode", md).is("followup", null).gte("created_at", since).order("id", { ascending: false }).limit(20)).catch(() => []);
    preview();
  }
  async function cadPaste() {
    if (!alert) return flash("Pick an alert type first.", "bad");
    const text = await ask({ title: "Paste from CAD", ok: "Fill the form",
      body: [h("p", { class: "muted small" }, "Paste the incident text. Lines like LOCATION: 123 MAIN ST fill the matching fields. Check every value before sending.")],
      input: { label: "CAD text", multiline: true } });
    if (!text || !String(text).trim()) return;
    const r = E.parseCad(text, alert, c.lists);
    if (!r.filled.length) return flash("Nothing in that text matched this form's fields. An admin can add CAD labels under Admin › Alert types.", "bad");
    fill({ ...raw(), ...r.values });
    sb.rpc("log_event", { p_agency: ag.id, p_action: "alert.cad_paste", p_summary: `Filled ${r.filled.length} field(s) of ${alert.name} from CAD text`,
      p_detail: { filled: r.filled.map((x) => x.label), skipped: r.skipped.map((x) => x.label) } }).then(() => {}, () => {});
    sub.textContent = `Filled ${r.filled.length} field${r.filled.length > 1 ? "s" : ""} from CAD: ${r.filled.map((x) => x.label).join(", ")}.` +
      (r.skipped.length ? ` Not filled: ${r.skipped.map((x) => `${x.label} "${x.value}" (${x.why})`).join("; ")}.` : "") + " Check before sending.";
  }

  document.onkeydown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); submit(); return; }
    const m = /^F([1-9])$/.exec(e.key);
    if (!m || parent) return;
    const t = most.find((x) => x.shortcut === Number(m[1]));
    if (t) { e.preventDefault(); choose(t.id); }
  };

  async function loadRecent(box) {
    const rows = await q(sb.from("sends").select("id, alert_type, values, created_at, followup").eq("agency_id", ag.id)
      .eq("user_id", state.me.user.id).is("followup", null).order("id", { ascending: false }).limit(40));
    const seen = new Set(), pick = [];
    for (const r of rows) {
      const k = r.alert_type + JSON.stringify(r.values);
      if (seen.has(k) || !c.types.some((t) => t.id === r.alert_type && t.status === "active")) continue;
      seen.add(k); pick.push(r);
      if (pick.length === 5) break;
    }
    if (!pick.length) return;
    const name = Object.fromEntries(c.types.map((t) => [t.id, t.name]));
    box.append(h("div", { class: "grp" }, "SEND AGAIN"), ...pick.map((r) => {
      const hint = Object.values(r.values).map(E.fmt).find((v) => v && v !== "NO" && v !== "YES") || "";
      return h("button", { type: "button", class: "type recent", title: "Fill the form with this alert's values",
        onclick: () => choose(r.alert_type, r.values) }, h("span", {}, name[r.alert_type], h("small", {}, hint.slice(0, 40))), h("small", { class: "mono" }, when(r.created_at).slice(0, 5)));
    }));
  }

  if (parent) choose(parent.alert_type, initial);
  else if (params.get("type")) choose(params.get("type"), initial);
}
