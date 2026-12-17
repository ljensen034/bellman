// Agency admin pages: agency settings, delivery, alert types (with a form-field editor), routing rules,
// recipient groups, templates (live preview + Active911 label check), pick lists, senders, users and invites, audit.
import { sb, state, E, h, $, q, show, flash, guard, go, tag, enc, field, checkbox, ask, invoke, loadConfig, isAdmin, when, tz,
  agency, statusKind, nice, qs } from "./core.js";
import { activityPage } from "./activitylog.js";
import { testAlarm } from "./alarm.js";

const TABS = [["", "Overview"], ["agency", "Agency"], ["delivery", "Delivery"], ["types", "Alert types"], ["rules", "Routing rules"],
  ["groups", "Recipient groups"], ["templates", "Templates"], ["lists", "Pick lists"], ["senders", "Senders"], ["users", "Users"], ["activity", "Activity log"]];
const WIDGETS = [["text", "Text"], ["textarea", "Long text"], ["select", "Dropdown"], ["multi", "Checkboxes (several)"], ["checkbox", "Yes / no"], ["date", "Date"]];
const slugId = (s, max = 40) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, max);
// A field name is written for the admin from the label: "Cross streets" on WATER RESCUE -> WATERRESCUE.CROSSSTREETS
const autoPath = (prefix, label) => { const t = (label || "").toUpperCase().replace(/[^A-Z0-9]+/g, "").slice(0, 40); return t ? prefix + "." + t : ""; };
// A first template written from the form's fields: one LABEL: {{field}} line each, then the SENT BY lines.
const genBody = (fields) => "<p>" + fields.map((f) => `${f.label.toUpperCase()}: {{${f.path}}}<br>`).join("\n") +
  "\n<br>\nSENT BY: {{SENT_BY_NAME}}<br>\n{{SENT_BY_RANK}}</p>";
const PACKS = [["career", "Career / combination department — structure fire, vehicle accident, wildland, callback, apparatus, general"],
  ["volunteer", "Volunteer department — emergency callout, duty crew, training, meetings, general"],
  ["basic", "Basic — one General Alert type"]];
// Checkboxes for picking recipient groups (no Ctrl-click).
function groupChecks(c, chosen, label, help) {
  const boxes = c.groupList.filter((g) => g.active || chosen.includes(g.id)).map((g) => {
    const cb = h("input", { type: "checkbox", value: g.id, checked: chosen.includes(g.id) });
    return { cb, el: h("label", { class: "check small" }, cb, " " + g.name + " ", g.has_address ? null : tag("no address", "warn")) };
  });
  const el = h("div", { class: "wide" }, h("div", { class: "lbl" }, label),
    boxes.length ? h("div", { class: "checkgrid" }, boxes.map((b) => b.el)) : h("p", { class: "muted small" }, "No groups yet — add them under Recipient groups first."),
    help ? h("p", { class: "small muted" }, help) : null);
  return { el, values: () => boxes.filter((b) => b.cb.checked).map((b) => b.cb.value), onchange: (fn) => boxes.forEach((b) => { b.cb.addEventListener("change", fn); }) };
}

export async function adminView(parts) {
  if (!isAdmin()) return show(h("p", {}, "Agency admins only."));
  const [sec, id] = [parts[0] || "", parts[1] ? decodeURIComponent(parts[1]) : null];
  const c = await loadConfig(true);
  const A = state.cur.agency_id;
  const ag = agency();
  const page = (title, ...body) => show(h("nav", { class: "subnav", "aria-label": "Admin" }, TABS.map(([k, l]) =>
    h("a", { href: "#/admin" + (k ? "/" + k : ""), class: k === sec ? "on" : "" }, l))), h("div", { class: "stack" }, h("h1", {}, title), ...body));
  const tname = Object.fromEntries(c.templates.map((t) => [t.id, t.subject]));
  const fieldLabel = new Map();
  for (const t of c.types) for (const f of t.fields) if (!fieldLabel.has(f.path)) fieldLabel.set(f.path, f.label);
  const condSentence = (w) => (w || []).length
    ? w.map((x) => `${fieldLabel.get(x.field) || x.field} ${"equals" in x ? "is" : "is not"} ${x.equals ?? x.not_equals}`).join(" and ") : "always";
  const typeName = Object.fromEntries(c.types.map((t) => [t.id, t.name]));
  const grp = (gid) => c.groups[gid]?.name || gid;
  const reloadAgency = async () => { await state.reboot(false); };

  // ---------------------------------------------------------------- overview
  if (sec === "") {
    const used = new Set(c.rules.filter((r) => r.active).flatMap((r) => [...r.to, ...r.bcc]));
    const missing = c.groupList.filter((g) => g.active && used.has(g.id) && !g.has_address);
    const needs = c.types.filter((t) => t.status === "needs_template");
    const status = await invoke({ action: "status" });
    const todo = [];
    if (!c.status.has_test_pager) todo.push(["No Active911 test group Pager ID, so test sends are off.", "#/admin/delivery"]);
    if (!c.status.has_failure_contacts) todo.push(["Nobody is set to be told when an alert fails to send.", "#/admin/agency"]);
    if (!ag.mfa_required) todo.push(["Two-step sign-in is optional for this agency.", "#/admin/agency"]);
    if (status.overdue) todo.push([`${status.overdue} scheduled alert(s) are overdue — the scheduler (cron job) may not be running.`, "#/queue"]);
    if (status.email && !status.email.ok) todo.push(["Email isn't set up: " + status.email.missing.join(", "), "#/admin/delivery"]);
    if (!c.types.length) todo.push(["No alert types yet. Start with one.", "#/admin/types"]);
    return page(`${ag.name} — admin`,
      todo.length ? h("div", { class: "alert-warn stack" }, todo.map(([t, href]) => h("div", {}, t, " ", h("a", { href }, "Fix")))) : h("div", { class: "flash" }, "Setup looks complete."),
      h("div", { class: "row" },
        h("section", { class: "panel grow stack" }, h("h2", {}, `Groups used by rules with no Pager ID or email (${missing.length})`),
          h("p", { class: "muted small" }, "Alerts routed only to these groups reach no one."),
          h("table", {}, h("tbody", {}, missing.map((g) => h("tr", { class: "click" }, h("td", {}, h("a", { href: "#/admin/groups/" + enc(g.id) }, g.name))))))),
        h("section", { class: "panel grow stack" }, h("h2", {}, `Alert types without a template (${needs.length})`),
          h("table", {}, h("tbody", {}, needs.map((t) => h("tr", { class: "click" }, h("td", {}, h("a", { href: "#/admin/types/" + enc(t.id) }, t.name)),
            h("td", { class: "mono small" }, t.sent_12mo ? `${t.sent_12mo} in 12 mo` : ""))))))));
  }

  // ---------------------------------------------------------------- agency settings
  if (sec === "agency") {
    const secrets = (await q(sb.from("agency_secrets").select("*").eq("agency_id", A).maybeSingle())) || { failure_emails: [] };
    const zones = (Intl.supportedValuesOf ? Intl.supportedValuesOf("timeZone") : [ag.time_zone]);
    const i = (idv, v, attrs = {}) => h("input", { id: idv, value: v ?? "", ...attrs });
    const name = i("name", ag.name), from = i("from", ag.mail_from_name || "", { placeholder: ag.name });
    const zone = h("select", { id: "tz" }, zones.map((z) => h("option", { value: z }, z.replace(/_/g, " ")))); zone.value = ag.time_zone;
    const doms = i("doms", (ag.allowed_domains || []).join(", "), { placeholder: "e.g. springfieldfd.gov (blank = any)" });
    const thr = i("thr", ag.large_send_threshold, { type: "number", min: 0 }), miss = i("miss", ag.missed_after_minutes, { type: "number", min: 1, max: 1440 });
    const up = i("up", ag.update_prefix), cx = i("cx", ag.cancel_prefix);
    const femails = h("textarea", { id: "femails", rows: 3, placeholder: "one address per line" }); femails.value = (secrets.failure_emails || []).join("\n");
    const fpid = i("fpid", secrets.failure_pager_id || "", { class: "mono", placeholder: "optional Pager ID of a supervisors' Active911 group" });
    const sms = h("textarea", { id: "sms", rows: 3, placeholder: "one phone number per line, e.g. (310) 555-0100" }); sms.value = (secrets.sms_numbers || []).join("\n");
    const dupw = i("dupw", ag.duplicate_window_minutes ?? 15, { type: "number", min: 0, max: 1440 });
    const inch = i("inch", ag.incident_hours ?? 24, { type: "number", min: 1, max: 720 });
    const save = h("button", { class: "btn primary" }, "Save");
    return page("Agency settings", h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); guard(async () => {
      const emails = femails.value.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
      for (const m of emails) if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(m)) throw new Error(`"${m}" isn't an email address.`);
      let p = fpid.value.trim(); if (p.includes("@")) p = p.split("@")[0];
      if (p && !/^[A-Za-z0-9._-]+$/.test(p)) throw new Error("A Pager ID is letters, numbers, dots, dashes and underscores only.");
      if (!up.value.trim() || !cx.value.trim()) throw new Error("Update and cancel prefixes can't be blank.");
      const phones = sms.value.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean).map((x) => {
        const d = x.replace(/[^\d]/g, "");
        const n = x.startsWith("+") && d.length >= 8 ? "+" + d : d.length === 10 ? "+1" + d : d.length === 11 && d[0] === "1" ? "+" + d : null;
        if (!n) throw new Error(`"${x}" isn't a phone number.`);
        return n;
      });
      if (phones.length > 10) throw new Error("Keep the text-message list to 10 people or fewer.");
      await q(sb.from("agencies").update({ name: name.value.trim(), mail_from_name: from.value.trim() || null, time_zone: zone.value,
        duplicate_window_minutes: Math.min(Math.max(Number(dupw.value) || 0, 0), 1440), incident_hours: Math.min(Math.max(Number(inch.value) || 24, 1), 720),
        mfa_required: $("mfa").checked, allowed_domains: doms.value.split(/[\s,;]+/).filter(Boolean), large_send_threshold: Number(thr.value) || 0,
        missed_after_minutes: Math.min(Math.max(Number(miss.value) || 15, 1), 1440), update_prefix: up.value, cancel_prefix: cx.value }).eq("id", A));
      await q(sb.from("agency_secrets").upsert({ agency_id: A, failure_emails: emails, failure_pager_id: p || null, sms_numbers: phones }));
      flash("Agency settings saved."); await reloadAgency();
    }, save); } },
    h("section", { class: "panel grid2" }, h("h2", { class: "wide" }, "Agency"), field("Name", name), field("Name on the email From line", from),
      field("Time zone (times on alerts and schedules)", zone), field("Allowed email domains for invites", doms),
      h("div", { class: "wide" }, checkbox("mfa", "Require an authenticator app (two-step sign-in) for everyone", ag.mfa_required))),
    h("section", { class: "panel grid2" }, h("h2", { class: "wide" }, "Safety"),
      field("Large send: alerts that page this many groups or more need approval or a typed confirmation (0 = off)", thr),
      field("Skip a scheduled alert that is more than this many minutes late", miss),
      field("Warn about a possible duplicate when the same alert is sent again within this many minutes (0 = off)", dupw),
      field("Incident board: show incidents from the last this many hours", inch),
      h("p", { class: "small muted wide" }, "Who may send or approve large alerts is set per person under Users.")),
    h("section", { class: "panel grid2" }, h("h2", { class: "wide" }, "Follow-ups"),
      field("Update subject starts with", up), field("Cancel subject starts with", cx),
      h("p", { class: "small muted wide" }, "Keep these to text Active911 won't confuse with a new incident. Include the trailing space.")),
    h("section", { class: "panel grid2" }, h("h2", { class: "wide" }, "When an alert fails"),
      field("Email these people when any live or scheduled alert doesn't fully send (the sender is always told)", femails, true),
      field("Also page this Active911 group", fpid, true),
      field("Last resort: text these people the alert itself when it reaches none of its groups by email or SNPP (needs Twilio, see Delivery)", sms, true),
      h("p", { class: "small muted wide" }, "Use Admin › Delivery › Send a test failure alert to check it.")),
    h("div", {}, save)));
  }

  // ---------------------------------------------------------------- delivery
  if (sec === "delivery") {
    const secrets = (await q(sb.from("agency_secrets").select("*").eq("agency_id", A).maybeSingle())) || {};
    const status = await invoke({ action: "status" });
    const pid = h("input", { id: "tp", class: "mono", type: "password", autocomplete: "off", value: secrets.test_pager_id || "" });
    const method = h("select", { id: "method" },
      [["email", "Email only — HTML email to the group's alert address"], ["email_then_snpp", "Email, and SNPP page if the email provider fails (recommended)"],
       ["snpp", "SNPP page only"], ["snpp_then_email", "SNPP page, and email any group whose page fails"], ["both", "Both email and SNPP page every time"]]
        .map(([v, l]) => h("option", { value: v }, l)));
    method.value = ag.delivery_method;
    const lock = h("select", { id: "lock" }, [["", "Normal — LIVE, TRAINING and TEST allowed"], ["training", "TRAINING only — everything goes to the test group"],
      ["test", "TEST only — nothing is sent"]].map(([v, l]) => h("option", { value: v }, l)));
    lock.value = ag.mode_lock || "";
    const save = h("button", { class: "btn primary" }, "Save");
    const btn = (label, fn, cls = "btn") => { const b = h("button", { type: "button", class: cls, onclick: () => guard(() => fn(b), b) }, label); return b; };
    const out = h("div", { class: "hidden" });
    const say = (ok, text) => { out.className = ok ? "flash" : "alert-bad"; out.textContent = text; };
    const em = status.email || {}, sn = status.snpp || {};
    const platformPanels = state.me.profile.platform_admin ? await deliverySettingsPanels() : null;
    return page("Delivery", h("div", { class: "row" },
      h("section", { class: "panel grow stack" }, h("h2", {}, "How alerts are sent"),
        status.error ? h("div", { class: "alert-bad" }, "Couldn't reach the alerts function: " + status.error) : h("div", { class: "kv" },
          h("div", {}, "Email"), h("div", {}, em.ok ? `${em.provider} · from ${em.from}` : tag("not set up: " + (em.missing || []).join(", "), "warn")),
          h("div", {}, "SNPP"), h("div", { class: "mono" }, sn.via === "relay" ? `relay ${sn.relay}` + (sn.ok ? "" : " (secret missing)") : `${sn.host}:${sn.port} direct`),
          h("div", {}, "Text messages"), h("div", {}, status.sms?.ok ? `Twilio · ${status.sms.numbers} number(s) on the agency list` : tag("not set up" + (status.sms?.missing?.length ? ": " + status.sms.missing.join(", ") : ""), "warn")),
          h("div", {}, "Scheduler"), h("div", {}, status.cron ? (status.overdue ? tag(`${status.overdue} overdue`, "bad") : "ok") : tag("CRON_SECRET not set", "warn")),
          h("div", {}, "Dry run"), h("div", {}, status.dry_run ? tag("ON — nothing is delivered", "warn") : "off")),
        h("p", { class: "small muted" }, "Provider keys, the SNPP relay and the scheduler secret are server secrets shared by all agencies (see the setup guide)."),
        h("div", { class: "actions" },
          btn("Check SNPP connection", async () => { const r = await invoke({ action: "probe_snpp" }); say(!r.error && r.ok, r.error || (r.ok ? "Reached Active911: " : "Can't reach SNPP: ") + (r.detail || "")); }),
          btn("Test email to test group", async () => { const r = await invoke({ action: "test_page", channel: "email" }); say(!r.error && r.ok, r.error || r.detail); }, "btn testbtn"),
          btn("Test SNPP page to test group", async () => { const r = await invoke({ action: "test_page", channel: "snpp" }); say(!r.error && r.ok, r.error || r.detail); }, "btn testbtn"),
          btn("Send a test failure alert", async () => { const r = await invoke({ action: "test_failure" }); say(!r.error && r.ok, r.error || r.detail); }),
          btn("Send test text messages", async () => { const r = await invoke({ action: "test_sms" }); say(!r.error && r.ok, r.error || r.detail); }),
          h("button", { type: "button", class: "btn", onclick: () => testAlarm() }, "Sound the failure alarm (drill)")),
        out),
      h("section", { class: "panel grow" }, h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); guard(async () => {
        let v = pid.value.trim(); if (v.includes("@")) v = v.split("@")[0];
        if (v && !/^[A-Za-z0-9._-]+$/.test(v)) throw new Error("A Pager ID is letters, numbers, dots, dashes and underscores only.");
        await q(sb.from("agencies").update({ delivery_method: method.value, mode_lock: lock.value || null, subject_first_line: $("subj1").checked }).eq("id", A));
        await q(sb.from("agency_secrets").upsert({ agency_id: A, test_pager_id: v || null }));
        flash("Delivery settings saved."); await reloadAgency();
      }, save); } }, h("h2", {}, "Settings"),
        field("Active911 groups are reached by", method, false, "Email-only recipients (people) are always emailed."),
        field("Active911 test group Pager ID (or its alert email address)", pid),
        field("Agency mode", lock, false, "Locks everyone in the agency. Each person can still pick TRAINING or TEST themselves."),
        checkbox("subj1", "SNPP pages: put the subject on the first line", ag.subject_first_line),
        h("div", {}, save)))),
      platformPanels);
  }

  // ---------------------------------------------------------------- alert types
  if (sec === "types" && !id) {
    const packBtn = h("button", { class: "btn", onclick: () => guard(async () => {
      const sel = h("select", { id: "pack" }, PACKS.map(([v, l]) => h("option", { value: v }, l)));
      if (!(await ask({ title: "Load a starter pack?", ok: "Load the pack", body: [
        h("p", {}, "Adds a set of generic alert types, templates, groups and routing rules to rename and adjust. Nothing you already have is changed, and loading a pack twice adds nothing."),
        sel, h("p", { class: "small muted" }, "The new groups start without Pager IDs — fill those in under Recipient groups.")] }))) return;
      await q(sb.rpc("seed_pack", { p_agency: A, p_pack: sel.value }));
      sb.rpc("log_event", { p_agency: A, p_action: "settings.starter_pack", p_summary: `Loaded the ${sel.value} starter pack`, p_detail: {} }).then(() => {}, () => {});
      flash("Pack loaded. Rename anything you like, then put Pager IDs on the new groups.");
      await loadConfig(true); adminView(["types"]);
    }, packBtn) }, "Load a starter pack");
    return page("Alert types",
      h("div", { class: "row" },
        h("p", { class: "muted grow" }, "An alert type is one form on the Send page: its questions, who it goes to, and what the page says."),
        packBtn, h("a", { class: "btn primary", href: "#/admin/types/new" }, "+ New alert type")),
      h("section", { class: "panel tablebox" }, h("table", {},
        h("thead", {}, h("tr", {}, ["Alert type", "Category", "Status", "Fields", "Rules", "Key"].map((x) => h("th", {}, x)))),
        h("tbody", {}, c.types.map((t) => h("tr", { class: "click" }, h("td", {}, h("a", { href: "#/admin/types/" + enc(t.id) }, t.name)),
          h("td", {}, t.category), h("td", {}, tag(nice(t.status), { active: "ok", needs_template: "warn" }[t.status] || "")),
          h("td", { class: "mono" }, t.fields.length), h("td", { class: "mono" }, c.rules.filter((r) => r.alert_type === t.id && r.active).length),
          h("td", { class: "mono" }, t.shortcut ? "F" + t.shortcut : "")))))));
  }

  // New alert type wizard: name it, add the questions, tick who gets it — Bellman writes the
  // field names, the template and the routing rule itself.
  if (sec === "types" && id === "new") {
    const name = h("input", { id: "wz-name", placeholder: "e.g. Water Rescue" });
    const cat = h("input", { id: "wz-cat", list: "wz-cats", placeholder: "e.g. Incidents" });
    const cats = h("datalist", { id: "wz-cats" }, [...new Set(c.types.map((t) => t.category).filter(Boolean))].map((x) => h("option", { value: x })));
    const listOpts = [["", "—"], ...c.listRows.map((L) => [L.id, L.name])];
    let rows = [{ label: "Location", widget: "text" }, { label: "Details", widget: "textarea", required: true }];
    const body = h("tbody", {});
    const draw = () => {
      body.textContent = "";
      rows.forEach((f, i) => {
        const set = (k) => (e) => { f[k] = e.target.type === "checkbox" ? e.target.checked : e.target.value; };
        const sel = (opts, v, k, label) => { const el = h("select", { "aria-label": label, onchange: set(k) }, opts.map(([a, b]) => h("option", { value: a }, b))); el.value = v || ""; return el; };
        body.append(h("tr", {},
          h("td", {}, h("input", { value: f.label || "", "aria-label": "Question / label", placeholder: "e.g. Address", oninput: set("label") })),
          h("td", {}, sel(WIDGETS, f.widget || "text", "widget", "Input")),
          h("td", {}, sel(listOpts, f.list, "list", "Pick list")),
          h("td", { class: "center" }, h("input", { type: "checkbox", checked: !!f.required, "aria-label": "Required", onchange: set("required") })),
          h("td", { class: "nowrap" },
            h("button", { type: "button", class: "btn small", "aria-label": "Move up", disabled: i === 0, onclick: () => { [rows[i - 1], rows[i]] = [rows[i], rows[i - 1]]; draw(); } }, "↑"),
            h("button", { type: "button", class: "btn small", "aria-label": "Move down", disabled: i === rows.length - 1, onclick: () => { [rows[i + 1], rows[i]] = [rows[i], rows[i + 1]]; draw(); } }, "↓"),
            h("button", { type: "button", class: "btn small danger", "aria-label": "Remove field", onclick: () => { rows.splice(i, 1); draw(); } }, "✕"))));
      });
    };
    draw();
    const to = groupChecks(c, [], "Send it to these groups", "Conditions (\u201conly when\u2026\u201d) can be added later under Routing rules.");
    const create = h("button", { class: "btn primary" }, "Create alert type");
    return page("New alert type", h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); guard(async () => {
      const nm = name.value.trim();
      if (!nm) throw new Error("Name it first.");
      const tid = nm.toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim().slice(0, 60);
      if (c.types.some((t) => t.id === tid)) throw new Error("There's already an alert type with that name.");
      const prefix = tid.replace(/[^A-Z0-9]/g, "").slice(0, 20) || "ALERT";
      const paths = new Set();
      const fields = rows.filter((f) => f.label && f.label.trim()).map((f) => {
        let path = autoPath(prefix, f.label), n = 2;
        while (paths.has(path)) path = autoPath(prefix, f.label) + n++;
        paths.add(path);
        const out = { path, label: f.label.trim(), widget: f.widget || "text" };
        if (["select", "multi"].includes(out.widget)) {
          if (!f.list) throw new Error(`"${out.label}" is a ${out.widget === "multi" ? "checkbox" : "dropdown"} question and needs a pick list (make one under Pick lists).`);
          out.list = f.list;
        }
        if (f.required) out.required = true;
        return out;
      });
      if (!fields.length) throw new Error("Add at least one question.");
      const groups = to.values();
      let tplId = slugId(nm, 40) || "t" + Date.now().toString(36);
      if (c.templates.some((t) => t.id === tplId)) tplId += "-" + Date.now().toString(36).slice(-4);
      await q(sb.from("alert_types").insert({ agency_id: A, id: tid, name: nm, category: cat.value.trim() || null,
        status: groups.length ? "active" : "needs_template", fields, tracks_incident: $("wz-trk").checked, sort: c.types.length }));
      await q(sb.from("templates").insert({ agency_id: A, id: tplId, subject: tid, body: genBody(fields), source: "wizard" }));
      if (groups.length) await q(sb.from("rules").insert({ agency_id: A, id: tplId + "-1", alert_type: tid, template: tplId,
        when: [], to: groups, bcc: [], stop: false, chain: false, active: true, sort: c.rules.length, source: "wizard" }));
      flash(groups.length ? "Created — it's live. Try it on the Send page in TEST mode first." : "Created. Pick who gets it under Routing rules to make it live.");
      await loadConfig(true); go("#/admin/types/" + enc(tid));
    }, create); } },
      cats,
      h("section", { class: "panel grid2" }, h("h2", { class: "wide" }, "1. What is it?"),
        field("Name", name), field("Category (groups the Send page list)", cat)),
      h("section", { class: "panel tablebox stack" }, h("div", { class: "row tight" }, h("h2", { class: "grow" }, "2. The questions on the form"),
        h("button", { type: "button", class: "btn small", onclick: () => { rows.push({ widget: "text" }); draw(); } }, "+ Add a question")),
        h("table", { class: "fieldtable" }, h("thead", {}, h("tr", {}, ["Question / label", "Answered with", "Pick list (for dropdowns and checkboxes)", "Required", ""].map((x) => h("th", {}, x)))), body),
        h("p", { class: "small muted" }, "Bellman writes the first page template from these questions — change its wording any time under Templates.")),
      h("section", { class: "panel stack" }, h("h2", {}, "3. Who gets it?"), to.el,
        h("div", {}, checkbox("wz-trk", "Show it on the incident board (updates, cancel and close)", false))),
      h("div", {}, create)));
  }

  if (sec === "types") {
    const t = c.types.find((x) => x.id === id);
    if (!t) return page("Not found");
    const name = h("input", { id: "name", value: t.name }), cat = h("input", { id: "cat", value: t.category || "" });
    const status = h("select", { id: "status" }, ["active", "needs_template", "retired"].map((s) => h("option", { value: s }, nice(s))));
    status.value = t.status;
    const key = h("input", { id: "key", value: t.shortcut || "", type: "number", min: 1, max: 9 });
    const dedupeBoxes = t.fields.map((f) => {
      const cb = h("input", { type: "checkbox", value: f.path, checked: (t.dedupe_fields || []).includes(f.path) });
      return { cb, el: h("label", { class: "check small" }, cb, " " + f.label) };
    });
    const dedupe = h("div", { class: "wide" }, h("div", { class: "lbl" }, "Duplicate check: it's a repeat when these answers match a recent alert (none ticked = every answer)"),
      h("div", { class: "checkgrid" }, dedupeBoxes.map((b) => b.el)));
    let rows = t.fields.map((f) => ({ ...f, _old: true }));
    const body = h("tbody", {});
    const listOpts = [["", "—"], ...c.listRows.map((L) => [L.id, L.name])];
    const prefix = t.id.replace(/[^A-Z0-9]/g, "").slice(0, 20) || "ALERT";
    const draw = () => {
      body.textContent = "";
      rows.forEach((f, i) => {
        const set = (k) => (e) => { f[k] = e.target.type === "checkbox" ? e.target.checked : e.target.value; };
        const sel = (opts, v, k, label) => { const s = h("select", { "aria-label": label, onchange: set(k) }, opts.map(([a, b]) => h("option", { value: a }, b))); s.value = v || ""; return s; };
        const showField = sel([["", "always"], ...rows.filter((x) => x !== f && x.path).map((x) => [x.path, x.label || x.path])], f.show_if?.field, "_sf", "Shown when field");
        showField.onchange = (e) => { f.show_if = e.target.value ? { field: e.target.value, in: f.show_if?.in || [] } : null; draw(); };
        const ctrl = rows.find((x) => x.path === f.show_if?.field);
        const ctrlItems = ctrl && ctrl.list ? c.lists[ctrl.list] || [] : [];
        const showIn = h("input", { "aria-label": "Shown when value is", placeholder: "value, value", value: (f.show_if?.in || []).join(", "),
          list: ctrlItems.length ? "sidl-" + i : null,
          disabled: !f.show_if, onchange: (e) => { if (f.show_if) f.show_if.in = e.target.value.split(",").map((x) => x.trim()).filter(Boolean); } });
        const showDl = ctrlItems.length ? h("datalist", { id: "sidl-" + i }, ctrlItems.map((v) => h("option", { value: v }))) : null;
        const pathEl = f._old ? h("span", { class: "mono small" }, f.path) : h("input", { class: "mono", value: f.path || "", "aria-label": "Field name (written for you)",
          placeholder: "fills in from the label", oninput: (e) => { f._pathTouched = true; f.path = e.target.value.toUpperCase().replace(/[^A-Z0-9_.]/g, ""); e.target.value = f.path; } });
        body.append(h("tr", {},
          h("td", {}, h("input", { value: f.label || "", "aria-label": "Label", oninput: (e) => { f.label = e.target.value;
            if (!f._old && !f._pathTouched) { f.path = autoPath(prefix, f.label); pathEl.value = f.path; } } })),
          h("td", {}, pathEl),
          h("td", {}, sel(WIDGETS, f.widget || "text", "widget", "Input")),
          h("td", {}, sel(listOpts, f.list, "list", "Pick list")),
          h("td", { class: "center" }, h("input", { type: "checkbox", checked: !!f.required, "aria-label": "Required", onchange: set("required") })),
          h("td", { class: "center" }, h("input", { type: "checkbox", checked: !!f.strict, "aria-label": "Only list values", onchange: set("strict") })),
          h("td", {}, showField, showIn, showDl),
          h("td", {}, h("input", { "aria-label": "CAD labels", placeholder: "LOC, LOCATION", value: (f.cad_labels || []).join(", "),
            title: "Labels in pasted CAD text that fill this field. A /pattern/ uses its first group.",
            oninput: (e) => { f.cad_labels = e.target.value.split(/,(?![^/]*\/)/).map((x) => x.trim()).filter(Boolean); } })),
          h("td", { class: "nowrap" },
            h("button", { type: "button", class: "btn small", "aria-label": "Move up", disabled: i === 0, onclick: () => { [rows[i - 1], rows[i]] = [rows[i], rows[i - 1]]; draw(); } }, "↑"),
            h("button", { type: "button", class: "btn small", "aria-label": "Move down", disabled: i === rows.length - 1, onclick: () => { [rows[i + 1], rows[i]] = [rows[i], rows[i + 1]]; draw(); } }, "↓"),
            h("button", { type: "button", class: "btn small danger", "aria-label": "Remove field", onclick: () => { rows.splice(i, 1); draw(); } }, "✕"))));
      });
    };
    draw();
    const save = h("button", { class: "btn primary" }, "Save alert type");
    const rules = c.rules.filter((r) => r.alert_type === t.id);
    return page(t.name, h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); guard(async () => {
      const paths = new Set();
      const fields = rows.map((f) => {
        if (!f.path || !/^[A-Z0-9_]+(\.[A-Z0-9_]+)*$/.test(f.path)) throw new Error(`Give field "${f.label || "?"}" a label first — the name fills in from it.`);
        if (paths.has(f.path)) throw new Error(`Two fields are named ${f.path}.`);
        if (!f.label?.trim()) throw new Error(`Field ${f.path} needs a label.`);
        if (["select", "multi"].includes(f.widget) && !f.list) throw new Error(`"${f.label}" needs a pick list.`);
        paths.add(f.path);
        const out = { path: f.path, label: f.label.trim(), widget: f.widget || "text" };
        for (const k of ["list", "default", "help", "section"]) if (f[k]) out[k] = f[k];
        if (f.required) out.required = true;
        if (f.strict) out.strict = true;
        if (f.show_if?.field && f.show_if.in?.length) out.show_if = { field: f.show_if.field, in: f.show_if.in };
        if (f.cad_labels?.length) out.cad_labels = f.cad_labels;
        return out;
      });
      const sc = Number(key.value);
      if (sc && c.types.some((x) => x.id !== t.id && x.shortcut === sc)) throw new Error(`F${sc} is already used by another alert type.`);
      if (status.value === "active" && !rules.some((r) => r.active)) throw new Error("Add a routing rule before making it active.");
      await q(sb.from("alert_types").update({ name: name.value.trim(), category: cat.value.trim() || null, status: status.value,
        shortcut: sc >= 1 && sc <= 9 ? sc : null, fields, tracks_incident: $("trk").checked,
        dedupe_fields: dedupeBoxes.filter((b) => b.cb.checked).map((b) => b.cb.value).filter((p) => paths.has(p)) }).eq("agency_id", A).eq("id", t.id));
      flash("Saved."); adminView(["types", t.id]);
    }, save); } },
      h("section", { class: "panel grid2" }, field("Name", name), field("Category (groups the list on the Send page)", cat), field("Status", status),
        field("Shortcut key (1–9 = F1–F9, blank for none)", key),
        h("div", {}, checkbox("trk", "Show on the incident board (updates, cancel and close)", t.tracks_incident)),
        dedupe),
      h("section", { class: "panel tablebox stack" }, h("div", { class: "row tight" }, h("h2", { class: "grow" }, "Form fields"),
        h("button", { type: "button", class: "btn small", onclick: () => { rows.push({ path: prefix + ".", label: "", widget: "text" }); draw(); } }, "+ Add field")),
        h("p", { class: "small muted" }, "Field names are written for you from the label, and templates use them as {{FIELD NAME}}. A name can't change after saving, because templates and rules refer to it."),
        h("table", { class: "fieldtable" }, h("thead", {}, h("tr", {}, ["Label", "Field name (written for you)", "Input", "Pick list", "Required", "List only", "Shown when", "CAD labels", ""].map((x) => h("th", {}, x)))), body)),
      h("div", {}, save)),
    h("section", { class: "panel tablebox stack" }, h("div", { class: "row tight" }, h("h2", { class: "grow" }, "Routing rules"),
      h("a", { class: "btn small", href: `#/admin/rules/new?type=${enc(t.id)}` }, "+ Add rule")),
      h("p", { class: "muted small" }, "Every matching rule sends. If a matching rule is marked stop, the shared incident rules are skipped."),
      h("table", {}, h("tbody", {}, rules.length ? rules.map((r) => h("tr", { class: "click" },
        h("td", { class: "small" }, h("a", { href: "#/admin/rules/" + enc(r.id) }, condSentence(r.when))),
        h("td", { class: "mono small" }, h("a", { href: "#/admin/templates/" + enc(r.template) }, tname[r.template])), h("td", { class: "small" }, r.to.map(grp).join(", ")),
        h("td", {}, r.stop ? "stop" : ""), h("td", {}, r.active ? "on" : "off"))) : h("tr", {}, h("td", { class: "muted" }, "No rules yet."))))));
  }

  // ---------------------------------------------------------------- rules
  if (sec === "rules" && !id) {
    const at = qs().get("type") || "";
    const rules = c.rules.filter((r) => !at || (at === "__shared__" ? r.chain : r.alert_type === at));
    const sel = h("select", { "aria-label": "Alert type", onchange: () => go(`#/admin/rules?type=${enc(sel.value)}`) },
      h("option", { value: "" }, "All"), h("option", { value: "__shared__" }, "Shared incident rules"),
      c.types.filter((t) => t.status !== "retired").map((t) => h("option", { value: t.id }, t.name)));
    sel.value = at;
    return page("Routing rules", h("div", { class: "row" }, h("p", { class: "muted grow" }, "Which template pages which groups, and when."),
      sel, h("a", { class: "btn primary", href: `#/admin/rules/new?type=${enc(at)}` }, "+ New rule")),
    h("section", { class: "panel tablebox" }, h("table", {}, h("thead", {}, h("tr", {}, ["Rule", "Alert type", "When", "Subject", "To", "Stop", "On"].map((x) => h("th", {}, x)))),
      h("tbody", {}, rules.map((r) => h("tr", { class: "click" }, h("td", { class: "mono small" }, h("a", { href: "#/admin/rules/" + enc(r.id) }, r.id)),
        h("td", {}, r.chain ? "Shared incident" : typeName[r.alert_type] || r.alert_type),
        h("td", { class: "small" }, condSentence(r.when)), h("td", { class: "mono small" }, tname[r.template]),
        h("td", { class: "small" }, r.to.map((g) => [grp(g), c.groups[g] && !c.groups[g].has_address ? [" ", tag("no address", "warn")] : null, h("br")])),
        h("td", {}, r.stop ? "yes" : ""), h("td", {}, r.active ? "on" : "off")))))));
  }

  if (sec === "rules") {
    const isNew = id.startsWith("new");
    const p = qs();
    const r = isNew ? { id: null, alert_type: p.get("type") === "__shared__" ? null : p.get("type"), chain: p.get("type") === "__shared__",
      when: [], template: "", to: [], bcc: [], stop: false, foreach: null, active: true, sort: 5000 } : c.rules.find((x) => x.id === id);
    if (!r) return page("Not found");
    const scope = h("select", { id: "scope" }, h("option", { value: "__shared__" }, "Shared incident rule (any alert with incident fields)"),
      c.types.map((t) => h("option", { value: t.id }, t.name)));
    scope.value = r.chain ? "__shared__" : r.alert_type || "";
    const tpl = h("select", { id: "tpl" }, h("option", { value: "" }, "Select…"), c.templates.map((t) => h("option", { value: t.id }, `${t.subject} (${t.id})`)));
    tpl.value = r.template;
    // The fields a condition can look at: the chosen alert type's, or every active type's for a shared rule.
    const fieldsFor = () => {
      const ts = scope.value && scope.value !== "__shared__" ? c.types.filter((t) => t.id === scope.value) : c.types.filter((t) => t.status !== "retired");
      const seen = new Map();
      for (const t of ts) for (const f of t.fields) if (!seen.has(f.path)) seen.set(f.path, f);
      return [...seen.values()];
    };
    let conds = (r.when || []).map((x) => ({ field: x.field, not: !("equals" in x), value: String(x.equals ?? x.not_equals ?? "") }));
    const condBox = h("div", { class: "stack tight wide" });
    const sentence = h("p", { class: "small muted wide", id: "rule-sentence" });
    const to = groupChecks(c, r.to, "Page these groups");
    const bcc = groupChecks(c, r.bcc, "Also page, without the others seeing (Bcc)");
    const say = () => {
      const subj = tpl.selectedOptions[0] && tpl.value ? tname[tpl.value] : "…";
      const who = to.values().map(grp).concat(bcc.values().map(grp)).join(", ") || "…";
      const when2 = conds.filter((x) => x.field).map((x) => `${fieldLabel.get(x.field) || x.field} ${x.not ? "is not" : "is"} ${x.value || "…"}`).join(" and ");
      sentence.textContent = `This rule sends \u201c${subj}\u201d to ${who}` + (when2 ? ` when ${when2}.` : " every time.");
    };
    const drawConds = () => {
      const fs = fieldsFor();
      condBox.textContent = "";
      conds.forEach((cd, i) => {
        const extra = cd.field && !fs.some((f) => f.path === cd.field) ? [h("option", { value: cd.field }, cd.field)] : [];
        const fsel = h("select", { "aria-label": "Field" }, h("option", { value: "" }, "Pick a field…"),
          fs.map((f) => h("option", { value: f.path }, f.label)), extra);
        fsel.value = cd.field || "";
        fsel.onchange = () => { cd.field = fsel.value; drawConds(); };
        const osel = h("select", { "aria-label": "Is or is not" }, h("option", { value: "is" }, "is"), h("option", { value: "not" }, "is not"));
        osel.value = cd.not ? "not" : "is";
        osel.onchange = () => { cd.not = osel.value === "not"; say(); };
        const f = fs.find((x) => x.path === cd.field);
        const items = f && f.list ? c.lists[f.list] || [] : [];
        const vin = h("input", { "aria-label": "Value", value: cd.value ?? "", list: items.length ? "cdl-" + i : null,
          placeholder: items.length ? "pick or type an answer" : "the answer to match",
          oninput: (e) => { cd.value = e.target.value; say(); } });
        const dl = items.length ? h("datalist", { id: "cdl-" + i }, items.map((v) => h("option", { value: v }))) : null;
        condBox.append(h("div", { class: "row tight condrow" }, h("span", { class: "muted small cword" }, i ? "and" : "when"),
          fsel, osel, vin, dl,
          h("button", { type: "button", class: "btn small danger", "aria-label": "Remove condition", onclick: () => { conds.splice(i, 1); drawConds(); } }, "✕")));
      });
      condBox.append(h("div", {}, h("button", { type: "button", class: "btn small", id: "add-cond",
        onclick: () => { conds.push({ field: "", not: false, value: "" }); drawConds(); } },
        conds.length ? "+ and…" : "+ Only when an answer matches…")));
      say();
    };
    scope.addEventListener("change", drawConds);
    tpl.addEventListener("change", say);
    to.onchange(say); bcc.onchange(say);
    drawConds();
    const eachOpts = fieldsFor().filter((f) => f.widget === "multi");
    const each = h("select", { id: "each" }, h("option", { value: "" }, "No — one page covers them all"),
      eachOpts.map((f) => h("option", { value: f.path }, f.label)),
      r.foreach && !eachOpts.some((f) => f.path === r.foreach) ? h("option", { value: r.foreach }, r.foreach) : null);
    each.value = r.foreach || "";
    const sort = h("input", { id: "sort", value: r.sort, type: "number" });
    const save = h("button", { class: "btn primary" }, "Save rule");
    const del = isNew ? null : h("button", { type: "button", class: "btn danger", onclick: async () => {
      if (!(await ask({ title: "Delete this rule?", ok: "Delete", danger: true }))) return;
      await guard(async () => { await q(sb.from("rules").delete().eq("agency_id", A).eq("id", r.id)); flash("Rule deleted."); go("#/admin/rules"); });
    } }, "Delete rule");
    return page(isNew ? "New rule" : "Rule: " + (tname[r.template] || r.id), h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); guard(async () => {
      if (!tpl.value) throw new Error("Pick a template.");
      const when2 = conds.filter((cd) => cd.field).map((cd) => {
        if (!String(cd.value ?? "").trim()) throw new Error("Give every condition an answer to match, or remove the empty row.");
        return cd.not ? { field: cd.field, not_equals: String(cd.value).trim() } : { field: cd.field, equals: String(cd.value).trim() };
      });
      const chain = scope.value === "__shared__";
      const row = { alert_type: chain ? null : scope.value, chain, when: when2, template: tpl.value,
        to: to.values(), bcc: bcc.values(),
        stop: $("stop").checked, active: $("active").checked, foreach: each.value || null, sort: Number(sort.value) || 0 };
      if (!row.to.length && !row.bcc.length) throw new Error("Tick at least one group to page.");
      if (isNew) {
        row.id = "r" + Date.now().toString(36); row.source = "admin"; row.agency_id = A;
        await q(sb.from("rules").insert(row)); flash("Rule added."); go("#/admin/rules/" + row.id);
      } else { await q(sb.from("rules").update(row).eq("agency_id", A).eq("id", r.id)); flash("Rule saved."); }
    }, save); } },
      h("section", { class: "panel grid2" }, sentence,
        field("Applies to", scope), field("The page it sends (template)", tpl),
        h("div", { class: "wide" }, h("div", { class: "lbl" }, "Only when (no conditions = every time this alert type is sent)"), condBox),
        to.el),
      h("details", { class: "panel" }, h("summary", {}, "Advanced"),
        h("div", { class: "grid2" }, bcc.el,
          field("Send one page per ticked answer of", each, false, "For checkbox questions: each ticked answer gets its own page to the groups above."),
          field("Order (rules run lowest first)", sort),
          checkbox("stop", "Stop: skip shared incident rules when this one sends", r.stop))),
      h("div", { class: "row tight" }, h("div", {}, checkbox("active", "Rule is on", r.active)), h("div", { class: "toolbar grow" }, save, del))));
  }

  // ---------------------------------------------------------------- groups
  if (sec === "groups" && !id) {
    const used = {};
    c.rules.forEach((r) => [...r.to, ...r.bcc].forEach((g) => { used[g] = (used[g] || 0) + 1; }));
    return page("Recipient groups", h("div", { class: "row" }, h("p", { class: "muted grow" },
      "Active911 groups (Pager ID = the part of the group's alert email address before the @) and email recipients. Keys are masked here."),
      h("a", { class: "btn primary", href: "#/admin/groups/new" }, "+ New group")),
    h("section", { class: "panel tablebox" }, h("table", {}, h("thead", {}, h("tr", {}, ["Group", "Kind", "Reached by", "Key / address", "Rules", "On"].map((x) => h("th", {}, x)))),
      h("tbody", {}, c.groupList.map((g) => h("tr", { class: "click" }, h("td", {}, h("a", { href: "#/admin/groups/" + enc(g.id) }, g.name)),
        h("td", {}, g.kind), h("td", {}, g.channels ? g.channels.replace("+", " + ").replace("snpp", "SNPP") : ""),
        h("td", {}, g.has_address ? h("span", { class: "mask" }, g.masked) : tag("none", "warn")),
        h("td", { class: "mono" }, used[g.id] || 0), h("td", {}, g.active ? "on" : "off")))))));
  }

  if (sec === "groups") {
    const isNew = id === "new";
    const g = isNew ? { id: null, name: "", kind: "active911", active: true, notes: "" } : c.groups[id];
    if (!g) return page("Not found");
    const secret = isNew ? null : await q(sb.from("group_secrets").select("pager_id, email").eq("agency_id", A).eq("group_id", id).maybeSingle());
    const mail = h("input", { id: "mail", type: "email", class: "mono", autocomplete: "off", value: secret?.email || "" });
    const name = h("input", { id: "name", value: g.name }), notes = h("input", { id: "notes", value: g.notes || "" });
    const kind = h("select", { id: "kind" }, ["active911", "email"].map((k) => h("option", { value: k }, k))); kind.value = g.kind;
    const pid = h("input", { id: "pid", type: "password", class: "mono", autocomplete: "off", value: secret?.pager_id || "", placeholder: "e.g. ab12345-xxxxxxxx" });
    const reveal = h("button", { type: "button", class: "btn small", onclick: () => { pid.type = pid.type === "password" ? "text" : "password"; } }, "Show / hide");
    const save = h("button", { class: "btn primary" }, "Save group");
    const rules = isNew ? [] : c.rules.filter((r) => [...r.to, ...r.bcc].includes(id));
    return page(g.name || "New group", h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); guard(async () => {
      if (!name.value.trim()) throw new Error("Name is required.");
      let v = pid.value.trim();
      if (v.includes("@")) v = v.split("@")[0];
      if (v && !/^[A-Za-z0-9._-]+$/.test(v)) throw new Error("A Pager ID is letters, numbers, dots, dashes and underscores only.");
      const m = mail.value.trim().toLowerCase();
      if (m && !/^[^@\s;,]+@[^@\s;,]+\.[a-z]{2,}$/.test(m)) throw new Error("Enter one email address.");
      let gid = g.id;
      if (isNew) {
        gid = "g-" + slugId(name.value);
        if (c.groups[gid]) gid += "-" + Date.now().toString(36).slice(-4);
        await q(sb.from("groups").insert({ agency_id: A, id: gid, name: name.value.trim(), kind: kind.value, active: $("on").checked, notes: notes.value }));
      } else await q(sb.from("groups").update({ name: name.value.trim(), kind: kind.value, active: $("on").checked, notes: notes.value }).eq("agency_id", A).eq("id", gid));
      if (v || m) await q(sb.from("group_secrets").upsert({ agency_id: A, group_id: gid, pager_id: v || null, email: m || null }));
      else await q(sb.from("group_secrets").delete().eq("agency_id", A).eq("group_id", gid));
      flash("Group saved."); go("#/admin/groups");
    }, save); } }, h("section", { class: "panel grid2" }, field("Name", name), field("Kind", kind),
      h("div", { class: "wide" }, h("label", { class: "lbl", for: "pid" }, "Active911 Pager ID (or paste the whole @alert.active911.com address)"),
        h("div", { class: "row tight" }, h("div", { class: "grow" }, pid), reveal)),
      field("Email address (for people, or an Active911 group at a different address)", mail, true,
        "Active911 groups with a Pager ID are emailed at <PagerID>@alert.active911.com automatically; leave this blank for them."),
      field("Notes", notes, true), checkbox("on", "Group is on", g.active)), h("div", {}, save)),
    rules.length ? h("section", { class: "panel tablebox" }, h("h2", {}, "Rules that page this group"), h("table", {}, h("tbody", {}, rules.map((r) =>
      h("tr", { class: "click" }, h("td", {}, h("a", { href: "#/admin/rules/" + enc(r.id) }, r.id)), h("td", {}, r.chain ? "Shared incident" : typeName[r.alert_type]),
        h("td", { class: "small" }, condSentence(r.when)), h("td", { class: "mono small" }, tname[r.template])))))) : null);
  }

  // ---------------------------------------------------------------- templates
  if (sec === "templates" && !id) {
    const add = h("button", { class: "btn primary", onclick: () => guard(async () => {
      const tid = "t" + Date.now().toString(36);
      await q(sb.from("templates").insert({ agency_id: A, id: tid, subject: "NEW ALERT", source: "admin",
        body: "<p>LOCATION: {{SECTION.FIELD}}<br>\n<br>\nSENT BY: {{SENT_BY_NAME}}<br>\n{{SENT_BY_RANK}}</p>" }));
      go("#/admin/templates/" + tid);
    }, add) }, "+ New template");
    return page("Templates", h("div", { class: "row" }, h("p", { class: "muted grow" }, "What each page says. Active911 may parse the labels, so change them with care."), add),
      h("section", { class: "panel tablebox" }, h("table", {}, h("thead", {}, h("tr", {}, ["Subject", "ID", "Rules", "Last changed"].map((x) => h("th", {}, x)))),
        h("tbody", {}, c.templates.map((t) => h("tr", { class: "click" }, h("td", { class: "mono" }, h("a", { href: "#/admin/templates/" + enc(t.id) }, t.subject)),
          h("td", { class: "mono small" }, t.id), h("td", { class: "mono" }, c.rules.filter((r) => r.template === t.id).length),
          h("td", { class: "small muted" }, t.updated_at ? when(t.updated_at) + " · " + (t.updated_by || "") : "")))))));
  }

  if (sec === "templates") return templateEditor(c, id, page, typeName);

  // ---------------------------------------------------------------- lists
  if (sec === "lists" && !id) {
    const nm = h("input", { id: "nl", placeholder: "e.g. Divisions" });
    const add = h("button", { class: "btn primary" }, "Add list");
    return page("Pick lists", h("p", { class: "muted" }, "Dropdown, checkbox and suggestion choices on the alert forms."),
      h("form", { class: "panel row tight", onsubmit: (e) => { e.preventDefault(); guard(async () => {
        if (!nm.value.trim()) throw new Error("Name it first.");
        const lid = slugId(nm.value, 30) || "list";
        if (c.listRows.some((L) => L.id === lid)) throw new Error("A list with that name exists.");
        await q(sb.from("lists").insert({ agency_id: A, id: lid, name: nm.value.trim() })); go("#/admin/lists/" + enc(lid));
      }, add); } }, h("div", { class: "grow" }, field("New list", nm)), add),
      h("section", { class: "panel tablebox" }, h("table", {}, h("thead", {}, h("tr", {}, ["List", "ID", "Items"].map((x) => h("th", {}, x)))),
        h("tbody", {}, c.listRows.map((L) => h("tr", { class: "click" }, h("td", {}, h("a", { href: "#/admin/lists/" + enc(L.id) }, L.name)),
          h("td", { class: "mono small" }, L.id), h("td", { class: "mono" }, (c.lists[L.id] || []).length)))))));
  }

  if (sec === "lists") {
    const L = c.listRows.find((x) => x.id === id);
    if (!L) return page("Not found");
    const name = h("input", { id: "name", value: L.name });
    const items = h("textarea", { id: "items", class: "code" }); items.value = (c.lists[id] || []).join("\n");
    const count = h("span", { class: "muted small" });
    const recount = () => { const n = items.value.split("\n").filter((l) => l.trim()).length; count.textContent = n + (n === 1 ? " item" : " items"); };
    items.addEventListener("input", recount); recount();
    const sortBtn = h("button", { type: "button", class: "btn small", onclick: () => {
      items.value = [...new Set(items.value.split("\n").map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).join("\n");
      recount();
    } }, "Sort A to Z");
    const usedBy = c.types.filter((t) => t.status !== "retired").flatMap((t) => t.fields.filter((f) => f.list === id).map((f) => `${t.name} · ${f.label}`));
    const save = h("button", { class: "btn primary" }, "Save list");
    return page(L.name, h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); guard(async () => {
      const seen = new Set(), vals = [];
      for (const l of items.value.split("\n")) { const v = l.replace(/\s+/g, " ").trim(); if (v && !seen.has(v.toUpperCase())) { seen.add(v.toUpperCase()); vals.push(v); } }
      await q(sb.from("lists").update({ name: name.value.trim() }).eq("agency_id", A).eq("id", id));
      await q(sb.from("list_items").delete().eq("agency_id", A).eq("list_id", id));
      if (vals.length) await q(sb.from("list_items").insert(vals.map((value, sort) => ({ agency_id: A, list_id: id, value, sort }))));
      flash(`Saved ${vals.length} items.`); await loadConfig(true);
    }, save); } }, h("div", { class: "row" },
      h("section", { class: "panel grow stack" }, field("List name", name),
        field("Items, one per line, in display order (paste a column from a spreadsheet)", items),
        h("div", { class: "row tight" }, sortBtn, count)),
      h("section", { class: "panel grow stack" }, h("h2", {}, "Used by"), usedBy.length ? usedBy.map((u) => h("p", { class: "small" }, u)) : h("p", { class: "muted small" }, "Not used by any form field."),
        h("p", { class: "small muted" }, "For routing fields a value only pages someone if a routing rule matches it."))), h("div", {}, save)));
  }

  // ---------------------------------------------------------------- senders
  if (sec === "senders") {
    const rows = await q(sb.from("senders").select("*").eq("agency_id", A).order("active", { ascending: false }).order("name"));
    const row = (s) => {
      const n = h("input", { value: s?.name || "", "aria-label": "Name", placeholder: "Name as printed (e.g. B PETERS)" });
      const r = h("input", { value: s?.rank || "", "aria-label": "Rank", placeholder: "Rank or title" });
      const m = h("input", { value: s?.email || "", "aria-label": "Email", placeholder: "Login email (links the account)" });
      const on = h("input", { type: "checkbox", checked: s ? s.active : true });
      const b = h("button", { class: "btn small" }, s ? "Save" : "Add");
      return h("form", { class: "inline-form", onsubmit: (e) => { e.preventDefault(); guard(async () => {
        const v = { name: n.value.trim().toUpperCase(), rank: r.value.trim().toUpperCase(), email: m.value.trim().toLowerCase() || null, active: on.checked };
        if (!v.name) throw new Error("Name is required.");
        if (s) await q(sb.from("senders").update(v).eq("id", s.id).eq("agency_id", A)); else { await q(sb.from("senders").insert({ ...v, agency_id: A })); adminView(["senders"]); }
        flash("Saved " + v.name + ".");
      }, b); } }, n, r, m, h("label", { class: "check" }, on, "On"), b);
    };
    return page("Senders", h("p", { class: "muted" }, "Names and ranks printed on SENT BY lines."),
      h("section", { class: "panel stack" }, h("h2", {}, "Add a sender"), row(null)), h("section", { class: "panel stack" }, rows.map(row)));
  }

  // ---------------------------------------------------------------- users and invites
  if (sec === "users") {
    const [users, senders, invites] = await Promise.all([q(sb.from("agency_users").select("*").eq("agency_id", A).order("email")),
      q(sb.from("senders").select("id, name, rank").eq("agency_id", A).eq("active", true).order("name")),
      q(sb.from("invites").select("*").eq("agency_id", A).is("accepted_at", null).order("created_at", { ascending: false }))]);
    const em = h("input", { id: "inv-email", type: "email", placeholder: ag.allowed_domains?.length ? "name@" + ag.allowed_domains[0] : "name@agency.gov" });
    const rl = h("select", { id: "inv-role" }, [["dispatcher", "Dispatcher — sends alerts"], ["admin", "Agency admin — everything"], ["viewer", "Viewer — history only"]].map(([v, l]) => h("option", { value: v }, l)));
    const inv = h("button", { class: "btn primary" }, "Send invite");
    const roleSel = (v) => { const s = h("select", { "aria-label": "Role" }, ["dispatcher", "admin", "viewer"].map((r) => h("option", { value: r }, r))); s.value = v; return s; };
    return page("Users", h("form", { class: "panel stack", onsubmit: (e) => { e.preventDefault(); guard(async () => {
      const r = await invoke({ action: "invite", email: em.value.trim(), role: rl.value, can_send_large: $("inv-large").checked, can_schedule: $("inv-sched").checked,
        can_cad_import: $("inv-cad").checked });
      if (r.error) throw new Error(r.error);
      flash(r.message); adminView(["users"]);
    }, inv); } }, h("h2", {}, "Invite someone"),
      h("div", { class: "grid2" }, field("Email", em), field("Role", rl),
        checkbox("inv-large", "Can send and approve large alerts", false), checkbox("inv-sched", "Can schedule alerts", true),
        checkbox("inv-cad", "Can paste incident text from CAD", false)),
      h("div", {}, inv), h("p", { class: "small muted" }, "They get an email with a link to set a password" + (ag.mfa_required ? " and an authenticator app." : "."))),
    invites.length ? h("section", { class: "panel stack" }, h("h2", {}, "Invited, not signed up yet"), h("table", {}, h("tbody", {}, invites.map((i) => h("tr", {},
      h("td", {}, i.email), h("td", {}, i.role), h("td", { class: "small muted" }, "invited " + when(i.created_at) + " by " + (i.invited_by || "")),
      h("td", {}, h("button", { class: "btn small", onclick: () => guard(async () => {
        const r = await invoke({ action: "invite", email: i.email, role: i.role, can_send_large: i.can_send_large, can_schedule: i.can_schedule });
        flash(r.error || r.message, r.error ? "bad" : "ok");
      }) }, "Resend"), " ", h("button", { class: "btn small danger", onclick: () => guard(async () => {
        await q(sb.from("invites").delete().eq("id", i.id)); adminView(["users"]);
      }) }, "Withdraw"))))))) : null,
    h("section", { class: "panel stack" }, h("h2", {}, `People (${users.length})`), users.map((u) => {
      const sel = h("select", { "aria-label": "SENT BY name" }, h("option", { value: "" }, "No SENT BY name"), senders.map((s) => h("option", { value: s.id }, `${s.name} — ${s.rank}`)));
      sel.value = u.sender_id || "";
      const role = roleSel(u.role);
      const large = h("input", { type: "checkbox", checked: u.can_send_large }), sched = h("input", { type: "checkbox", checked: u.can_schedule });
      const cad = h("input", { type: "checkbox", checked: u.can_cad_import });
      const lockSel = h("select", { "aria-label": "Mode lock" }, [["", "Any mode"], ["training", "TRAINING only"], ["test", "TEST only"]].map(([v, l]) => h("option", { value: v }, l)));
      lockSel.value = u.mode_lock || "";
      const on = h("input", { type: "checkbox", checked: u.active });
      const b = h("button", { class: "btn small" }, "Save");
      const rm = h("button", { type: "button", class: "btn small danger", onclick: async () => {
        if (!(await ask({ title: `Remove ${u.email} from ${ag.name}?`, ok: "Remove", danger: true, body: [h("p", {}, "Their history stays. They can be invited again.")] }))) return;
        await guard(async () => { await q(sb.from("memberships").delete().eq("agency_id", A).eq("user_id", u.user_id)); adminView(["users"]); });
      } }, "Remove");
      return h("form", { class: "user-form", onsubmit: (e) => { e.preventDefault(); guard(async () => {
        if (u.user_id === state.me.user.id && role.value !== "admin") throw new Error("You can't remove your own admin role.");
        await q(sb.from("memberships").update({ role: role.value, sender_id: sel.value ? Number(sel.value) : null, active: on.checked,
          can_send_large: large.checked, can_schedule: sched.checked, can_cad_import: cad.checked, mode_lock: lockSel.value || null }).eq("agency_id", A).eq("user_id", u.user_id));
        flash("Saved " + u.email + ".");
      }, b); } }, h("div", {}, h("b", {}, u.email), h("div", { class: "small muted" }, "since " + new Date(u.created_at).toLocaleDateString())),
        sel, role, lockSel, h("label", { class: "check small" }, large, "Large sends"), h("label", { class: "check small" }, sched, "Schedule"),
        h("label", { class: "check small" }, cad, "CAD paste"),
        h("label", { class: "check small" }, on, "Active"), h("div", { class: "nowrap" }, b, " ", u.user_id === state.me.user.id ? null : rm));
    })));
  }

  // ---------------------------------------------------------------- activity log
  if (sec === "activity" || sec === "audit") return activityPage(page);
  show(h("p", {}, "Not found."));
}

// ------------------------------------------------------------------ template editor with live preview
async function templateEditor(c, id, page, typeName) {
  const A = state.cur.agency_id;
  const ag = agency();
  const t = c.templates.find((x) => x.id === id);
  if (!t) return page("Not found");
  const usedRules = c.rules.filter((r) => r.template === id);
  const types = usedRules.length ? c.types.filter((x) => usedRules.some((r) => r.alert_type === x.id || r.chain))
    : c.types.filter((x) => x.status !== "retired");
  const fieldMap = new Map();
  for (const ty of types) for (const f of ty.fields) if (!fieldMap.has(f.path)) fieldMap.set(f.path, f.label);
  const recent = types.length ? await q(sb.from("sends").select("id, created_at, alert_type, values, sender_name").eq("agency_id", A)
    .in("alert_type", types.map((x) => x.id)).is("followup", null).order("id", { ascending: false }).limit(8)) : [];

  const subj = h("input", { id: "subj", class: "mono", value: t.subject });
  const body = h("textarea", { id: "body", class: "code", spellcheck: "false" }); body.value = t.body;
  const source = h("select", { id: "src", "aria-label": "Preview with" }, h("option", { value: "" }, "Sample values"),
    recent.map((s) => h("option", { value: s.id }, `#${s.id} ${typeName[s.alert_type] || s.alert_type} · ${when(s.created_at)}`)));
  const pageOut = h("pre", {});
  const mail = h("iframe", { title: "Email preview", sandbox: "", class: "mailframe" });
  const lint = h("div", { class: "alert-warn hidden" });
  const tokens = h("div", { class: "chips" });
  const insert = (tok) => {
    const s = body.selectionStart ?? body.value.length, e = body.selectionEnd ?? s;
    body.value = body.value.slice(0, s) + `{{${tok}}}` + body.value.slice(e);
    body.focus(); body.selectionStart = body.selectionEnd = s + tok.length + 4; refresh();
  };
  tokens.append(
    ...[...fieldMap].map(([p, l]) => h("button", { type: "button", class: "chip", title: p, onclick: () => insert(p) }, l)),
    ...Object.entries(E.SYSTEM_TOKENS).filter(([k]) => !k.includes(".") && k !== "ALERTSENDEREMAIL").map(([k, l]) => h("button", { type: "button", class: "chip sys", title: l, onclick: () => insert(k) }, k)));

  function sampleValues() {
    const s = recent.find((x) => String(x.id) === source.value);
    if (s) return { values: s.values, sender: s.sender_name };
    const names = [...new Set([...body.value.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g), ...subj.value.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map((m) => m[1]))];
    return { values: Object.fromEntries(names.map((n) => [n, `[${(fieldMap.get(n) || n.split(".").pop()).toUpperCase()}]`])), sender: "J DOE" };
  }
  function refresh() {
    const { values, sender } = sampleValues();
    const v = E.derive({ ...values }, new Date(), ag.time_zone);
    Object.assign(v, { SENT_BY_NAME: sender, SENT_BY_RANK: v.SENT_BY_RANK || "CAPTAIN", AGENCY_NAME: ag.name,
      [E.SENDER_NAME]: sender, [E.SENDER_RANK]: v[E.SENDER_RANK] || "CAPTAIN" });
    const html = E.render(body.value, v, true);
    const m = { subject: E.render(subj.value, v, false), html, text: E.htmlToText(html) };
    pageOut.textContent = E.pageText(m, ag.subject_first_line);
    mail.srcdoc = `<!doctype html><meta charset="utf-8"><body>${html}</body>`;
    const w = E.lintTemplate(t.body, body.value, [...fieldMap.keys()]);
    lint.textContent = ""; lint.classList.toggle("hidden", !w.length);
    if (w.length) lint.append(h("ul", { class: "problems" }, w.map((x) => h("li", {}, x))));
  }
  body.addEventListener("input", refresh); subj.addEventListener("input", refresh); source.addEventListener("change", refresh);
  refresh();
  const save = h("button", { class: "btn primary" }, "Save template");
  return page("Template " + t.id, h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); guard(async () => {
    if (!subj.value.trim() || !body.value.trim()) throw new Error("Subject and body are both required.");
    const w = E.lintTemplate(t.body, body.value, [...fieldMap.keys()]);
    if (w.length && !(await ask({ title: "Save with warnings?", ok: "Save anyway", body: [h("ul", { class: "problems" }, w.map((x) => h("li", {}, x)))] }))) return;
    await q(sb.from("templates").update({ subject: subj.value.trim(), body: body.value.replace(/\r\n/g, "\n"),
      updated_at: new Date().toISOString(), updated_by: state.me.user.email }).eq("agency_id", A).eq("id", t.id));
    t.body = body.value; flash("Template saved. It applies to the next alert sent."); refresh();
  }, save); } }, h("div", { class: "tpl" },
    h("section", { class: "panel stack" }, field("Subject (first line of the page)", subj),
      field("Body — fields go in {{FIELD NAME}}", body),
      h("div", {}, h("div", { class: "lbl" }, "Insert a field"), tokens),
      h("div", {}, h("button", { type: "button", class: "btn small", onclick: () => {
        const missing = [...fieldMap].filter(([pth]) => !body.value.includes(`{{${pth}}}`));
        if (!missing.length) return flash("Every form field is already in the template.");
        const at = body.selectionStart ?? body.value.length;
        const lines = missing.map(([pth, l]) => `${l.toUpperCase()}: {{${pth}}}<br>`).join("\n");
        body.value = body.value.slice(0, at) + lines + body.value.slice(at);
        refresh();
      } }, "Add the form's missing fields"),
      h("p", { class: "small muted" }, "Lines that hold only fields that are all empty are left out. Typed values are escaped automatically."))),
    h("section", { class: "panel stack" }, h("div", { class: "row tight" }, h("h2", { class: "grow" }, "Live preview"), source),
      lint, h("div", { class: "lbl" }, "SNPP page / Active911 text"), h("div", { class: "msg" }, pageOut),
      h("div", { class: "lbl" }, "Email"), mail,
      h("h3", {}, "Used by"), usedRules.length ? Object.entries(usedRules.reduce((acc, r) => {
        const k = r.chain ? "__shared__" : r.alert_type; (acc[k] ||= []).push(r); return acc; }, {})).map(([k, rs]) =>
        h("p", { class: "small" }, h("a", { href: "#/admin/rules?type=" + enc(k) }, k === "__shared__" ? "Shared incident rules" : typeName[k] || k),
          ` · ${rs.length} rule${rs.length > 1 ? "s" : ""}`)) : h("p", { class: "small muted" }, "No rules use this template yet."))),
  h("div", {}, save)));
}

// ------------------------------------------------------------------ platform delivery settings
// Shown to the platform admin only. Values save server-side; saved keys are never shown back in
// full, and a blank secret field keeps what's already saved.
async function deliverySettingsPanels() {
  const d = await invoke({ action: "delivery_get" });
  if (d.error) return h("div", { class: "alert-bad" }, "Couldn't load the delivery settings: " + d.error);
  const src = (k) => (d.sources?.[k] === "app" ? "saved here" : d.sources?.[k] === "secret" ? "from a function secret" : "not set");
  const out = h("div", { class: "hidden" });
  const say = (ok, text) => { out.className = ok ? "flash" : "alert-bad"; out.textContent = text; };
  const F = {};
  const inp = (key, label, attrs = {}, help = null) => {
    const el = h("input", { id: "ds-" + key, autocomplete: "off", spellcheck: "false", ...attrs });
    F[key] = el;
    return field(label + " — " + src(key), el, attrs.wide, help);
  };
  const secret = (key, label, placeholder) => inp(key, label, { type: "password", class: "mono", placeholder:
    d.sources?.[key] ? "saved — leave blank to keep it" : placeholder }, null);

  const provider = h("select", { id: "ds-provider" }, ["resend", "sendgrid", "smtp"].map((v) => h("option", { value: v }, v)));
  provider.value = ["resend", "sendgrid", "smtp"].includes(d.email.provider) ? d.email.provider : "resend";
  F.EMAIL_PROVIDER = provider;
  const smtpBox = h("div", { class: "grid2 wide" },
    inp("SMTP_HOST", "SMTP server", { value: d.email.smtp.host || "" }),
    inp("SMTP_PORT", "Port (465 TLS, 587 STARTTLS)", { value: d.email.smtp.port || "" }),
    inp("SMTP_USER", "User name", { value: d.email.smtp.user || "" }),
    secret("SMTP_PASS", "Password", "the mailbox or relay password"));
  const showSmtp = () => smtpBox.classList.toggle("hidden", provider.value !== "smtp");
  provider.onchange = showSmtp;
  showSmtp();

  const saveBtn = (keys, label = "Save") => {
    const b = h("button", { type: "button", class: "btn primary" }, label);
    b.onclick = () => guard(async () => {
      const values = {};
      for (const k of keys) values[k] = F[k].value;
      const r = await invoke({ action: "delivery_set", values });
      if (r.error) throw new Error(r.error);
      say(true, r.message + " It applies to the next alert sent. Use the test buttons above to check it.");
      for (const k of keys) if (F[k].type === "password") F[k].value = "";
    }, b);
    return b;
  };

  return h("div", { class: "stack" },
    h("h2", {}, "Platform delivery settings"),
    h("p", { class: "muted small" }, "Only you (the platform admin) see this section. These settings are shared by every agency, are stored server-side, and win over the matching function secrets. Saved keys are shown masked and can't be read back."),
    out,
    h("section", { class: "panel grid2" }, h("h3", { class: "wide" }, "Email"),
      field("Provider — " + src("EMAIL_PROVIDER"), provider),
      inp("MAIL_FROM", "From address (verified with the provider)", { type: "email", value: d.email.from || "" }),
      inp("MAIL_FROM_NAME", "From name when an agency has none", { value: d.email.from_name || "" }),
      secret("RESEND_API_KEY", "Resend API key" + (d.email.resend_key ? " (" + d.email.resend_key + ")" : ""), "re_…"),
      secret("SENDGRID_API_KEY", "SendGrid API key" + (d.email.sendgrid_key ? " (" + d.email.sendgrid_key + ")" : ""), "SG.…"),
      smtpBox,
      h("div", { class: "wide" }, saveBtn(["EMAIL_PROVIDER", "MAIL_FROM", "MAIL_FROM_NAME", "RESEND_API_KEY", "SENDGRID_API_KEY",
        "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS"], "Save email settings"))),
    h("section", { class: "panel grid2" }, h("h3", { class: "wide" }, "Text messages (Twilio)"),
      inp("TWILIO_ACCOUNT_SID", "Account SID" + (d.sms.account_sid ? " (" + d.sms.account_sid + ")" : ""), { class: "mono", placeholder: "AC…" }),
      secret("TWILIO_AUTH_TOKEN", "Auth token", "from the Twilio console"),
      inp("TWILIO_FROM", "Twilio phone number", { class: "mono", value: d.sms.from || "", placeholder: "+13105550100" }),
      inp("TWILIO_MESSAGING_SERVICE_SID", "Messaging service SID (instead of a number)" + (d.sms.messaging_service_sid ? " (" + d.sms.messaging_service_sid + ")" : ""), { class: "mono", placeholder: "MG… (optional)" }),
      h("p", { class: "small muted wide" }, "Who gets the texts is per agency, under Admin › Agency."),
      h("div", { class: "wide" }, saveBtn(["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM", "TWILIO_MESSAGING_SERVICE_SID"], "Save Twilio settings"))),
    h("section", { class: "panel grid2" }, h("h3", { class: "wide" }, "SNPP (Active911 paging)"),
      inp("SNPP_HOST", "SNPP server", { class: "mono", value: d.snpp.host || "" }),
      inp("SNPP_PORT", "Port", { value: d.snpp.port || "" }),
      inp("SNPP_TIMEOUT_MS", "Timeout in milliseconds", { value: d.snpp.timeout_ms || "" }),
      inp("SNPP_RELAY_URL", "Relay address (blank = connect directly)", { class: "mono", value: d.snpp.relay_url || "", placeholder: "https://…workers.dev" }),
      secret("SNPP_RELAY_SECRET", "Relay secret" + (d.snpp.relay_secret ? " (" + d.snpp.relay_secret + ")" : ""), "32+ random characters"),
      h("p", { class: "small muted wide" }, "After saving, use Check SNPP connection above. Clearing the relay address switches back to connecting directly."),
      h("div", { class: "wide" }, saveBtn(["SNPP_HOST", "SNPP_PORT", "SNPP_TIMEOUT_MS", "SNPP_RELAY_URL", "SNPP_RELAY_SECRET"], "Save SNPP settings"))),
    h("p", { class: "small muted" }, d.updated_at ? `Last changed ${when(d.updated_at)} by ${d.updated_by}.` : "Nothing saved here yet: the function secrets are in use."));
}
