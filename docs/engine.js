// Bellman — alert engine (shared by the web page and the `alerts` Edge Function).
//
// Decides which messages an alert produces and renders them. One deterministic pass that
// replaces the Power Automate flow's parallel switches and Terminate steps:
//   1. every active rule for the alert type that matches is sent;
//   2. if a matching rule is marked `stop` (it was followed by a Terminate in the flow),
//      the shared incident rules are skipped (e.g. brush > 5 acres → brush page group only);
//   3. otherwise the shared incident rules run (division page, specialty alert, SRA brush).
//
// Pure functions only: no network, no DOM. Keep docs/js/engine.js and
// supabase/functions/_shared/engine.js identical (scripts/sync-engine.mjs copies it).

// Values the app fills in. The ADMINUSEONLY / ALERTSENDEREMAIL names are the ones the old Cognito
// form used, kept so imported templates work unchanged; new templates can use the short names.
export const SENDER_NAME = "ADMINUSEONLY.SENTBYREFNAME.Label";
export const SENDER_RANK = "ADMINUSEONLY.SENTBYREFRANK.Label";
export const SUBMIT_TIME = "ADMINUSEONLY.FORMSUBMISSIONTIME";
export const SENDER_EMAIL = "ALERTSENDEREMAIL";
export const SYSTEM_TOKENS = {
  SENT_BY_NAME: "Sender's name", SENT_BY_RANK: "Sender's rank or title", SENT_BY_EMAIL: "Sender's login email",
  SENT_TIME: "Time sent, 24-hour (agency time zone)", SENT_DATE: "Date sent, MM/DD/YYYY", AGENCY_NAME: "Agency name",
  [SENDER_NAME]: "Sender's name (Cognito name)", [SENDER_RANK]: "Sender's rank (Cognito name)",
  [SENDER_EMAIL]: "Sender's email (Cognito name)", [SUBMIT_TIME]: "Time sent (Cognito name)", EACH: "Current value in a one-page-per-value rule",
};
export const TIME_ZONE = "America/Los_Angeles";   // default only; each agency sets its own

const TOKEN = /\{\{\s*([^{}]+?)\s*\}\}/g;

/** Values match case-insensitively and ignoring spaces ("IMT 1" == "IMT1"). */
export function matchKey(v) {
  return String(v ?? "").replace(/\s+/g, "").toUpperCase();
}

export function asList(v) {
  if (v === null || v === undefined) return [];
  if (Array.isArray(v)) return v.filter((x) => String(x).trim() !== "");
  return String(v).trim() !== "" ? [v] : [];
}

export function fmt(v) {
  if (Array.isArray(v)) return v.filter((x) => String(x).trim() !== "").join(", ");
  return v === null || v === undefined ? "" : String(v);
}

export function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function conditionOk(c, values) {
  const have = asList(values[c.field]).map(matchKey);
  if ("equals" in c) return have.includes(matchKey(c.equals));
  if ("not_equals" in c) return !have.includes(matchKey(c.not_equals));
  if ("in" in c) return c.in.some((x) => have.includes(matchKey(x)));
  if ("filled" in c) return (have.length > 0) === Boolean(c.filled);
  return false;
}

export function ruleMatches(rule, values) {
  return (rule.when || []).every((c) => conditionOk(c, values));
}

/** Returns [{rule, each}] in send order. */
export function plan(alertType, rules, values) {
  const out = [];
  let stopped = false;
  for (const r of rules) {
    if (r.active === false || r.chain || r.alert_type !== alertType) continue;
    if (!ruleMatches(r, values)) continue;
    if (r.foreach) for (const each of asList(values[r.foreach])) out.push({ rule: r, each });
    else out.push({ rule: r, each: null });
    stopped = stopped || Boolean(r.stop);
  }
  if (!stopped) {
    for (const r of rules) {
      if (r.active !== false && r.chain && ruleMatches(r, values)) out.push({ rule: r, each: null });
    }
  }
  return out;
}

/**
 * Fill {{TOKENS}}. In HTML mode typed values are escaped, and a line made only of tokens
 * that are all empty is dropped (unused channel fields no longer leave blank lines).
 */
export function render(text, values, htmlMode = true) {
  const value = (name) => {
    const v = fmt(values[name.trim()]);
    return htmlMode ? escapeHtml(v) : v;
  };
  if (!htmlMode) return String(text || "").replace(TOKEN, (_, n) => value(n));
  const kept = [];
  for (const line of String(text || "").split("\n")) {
    const names = [...line.matchAll(TOKEN)].map((m) => m[1]);
    if (names.length) {
      const skeleton = line.replace(TOKEN, "");
      const bare = skeleton.replace(/<\/?p>|<br\s*\/?>|&nbsp;|\s/gi, "");
      if (bare === "" && names.every((n) => value(n) === "")) {
        const tags = (skeleton.match(/<\/?p>/gi) || []).join("");
        if (tags) kept.push(tags);
        continue;
      }
    }
    kept.push(line.replace(TOKEN, (_, n) => value(n)));
  }
  return kept.join("\n");
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

export function htmlToText(body) {
  let t = String(body || "").replace(/<br\s*\/?>\s*\n/gi, "\n").replace(/<br\s*\/?>/gi, "\n");
  t = t.replace(/<[^>]+>/g, "");
  t = t.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k in ENTITIES) return ENTITIES[k];
    if (k.startsWith("#x")) return String.fromCodePoint(parseInt(k.slice(2), 16));
    if (k.startsWith("#")) return String.fromCodePoint(parseInt(k.slice(1), 10));
    return m;
  });
  t = t.replace(/ /g, " ").replace(/\n[ \t]+\n/g, "\n\n");
  return t.replace(/^\n+|\n+$/g, "");
}

function zoneParts(date, timeZone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hour12: false, year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(date).map((x) => [x.type, x.value]));
  if (p.hour === "24") p.hour = "00";
  return p;
}
function localTime(now, tz) { const p = zoneParts(now, tz); return `${p.hour}:${p.minute}:${p.second}`; }
function localDate(now, tz) { const p = zoneParts(now, tz); return `${p.month}/${p.day}/${p.year}`; }

/** "2026-12-24T07:30" read as wall-clock time in timeZone → Date (handles daylight saving). */
export function zonedToUtc(local, timeZone = TIME_ZONE) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(local || "").trim());
  if (!m) throw new Error("Enter a date and time.");
  const want = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  let t = want;
  for (let i = 0; i < 3; i++) {
    const p = zoneParts(new Date(t), timeZone);
    const seen = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
    if (seen === want) return new Date(t);
    t += want - seen;
  }
  return new Date(t);   // a time skipped by daylight saving lands just after the jump
}

/** Date → "2026-12-24T07:30" in timeZone (for datetime-local inputs). */
export function utcToZoned(date, timeZone = TIME_ZONE) {
  const p = zoneParts(new Date(date), timeZone);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** Readable time in the agency's zone: "12/24/2026 07:30". */
export function formatZoned(date, timeZone = TIME_ZONE) {
  const p = zoneParts(new Date(date), timeZone);
  return `${p.month}/${p.day}/${p.year} ${p.hour}:${p.minute}`;
}

const DAYS = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
const MONTHS = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER",
  "OCTOBER", "NOVEMBER", "DECEMBER"];

/** Values the app computes: time sent (agency time zone), recall date parts. */
export function derive(values, now = new Date(), timeZone = TIME_ZONE) {
  const v = { ...values };
  if (!v[SUBMIT_TIME]) v[SUBMIT_TIME] = localTime(now, timeZone);
  v.SENT_TIME = v[SUBMIT_TIME];
  v.SENT_DATE = localDate(now, timeZone);
  const d = v["DISPATCHSTAFFING.RECALLDATE"];
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d || ""));
  if (m) {
    const day = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    v["DISPATCHSTAFFING.DAYOFWEEK"] = DAYS[day.getUTCDay()];
    v["DISPATCHSTAFFING.MONTH"] = MONTHS[day.getUTCMonth()];
    v["DISPATCHSTAFFING.DATEOFRECALL"] = String(day.getUTCDate());
    v["DISPATCHSTAFFING.YEAR"] = m[1];
  }
  return v;
}

export function isVisible(field, values) {
  const c = field.show_if;
  if (!c) return true;
  const have = asList(values[c.field]).map(matchKey);
  return c.in.some((x) => have.includes(matchKey(x)));
}

/** Human-readable problems with the form values. listItems = {listId: [values]} */
export function validate(alert, values, listItems) {
  const problems = [];
  for (const f of alert.fields) {
    if (!isVisible(f, values)) continue;
    const v = values[f.path];
    if (f.required && asList(v).length === 0) problems.push(`${f.label} is required.`);
    if (f.strict && f.list && asList(v).length) {
      const allowed = new Set((listItems[f.list] || []).map(matchKey));
      if (allowed.size) {
        const bad = asList(v).filter((x) => !allowed.has(matchKey(x)));
        if (bad.length) problems.push(`${f.label}: "${bad[0]}" is not in the list.`);
      }
    }
  }
  return problems;
}

/** Keep only the alert's fields, drop hidden ones, trim text. */
export function cleanValues(alert, values) {
  const out = {};
  for (const f of alert.fields) {
    if (!isVisible(f, values)) continue;
    const v = values[f.path];
    if (f.widget === "multi") out[f.path] = asList(v).map((x) => String(x).trim());
    else if (f.widget === "checkbox") out[f.path] = ["YES", "ON", "TRUE", "1"].includes(String(v).toUpperCase()) ? "YES" : "NO";
    else out[f.path] = v === null || v === undefined ? "" : String(v).trim();
  }
  return out;
}

/** A follow-up's note, added as the last paragraph. */
function withNote(html, note) {
  const n = String(note || "").trim();
  return n ? `${html}\n<p>NOTE: ${escapeHtml(n).replace(/\r?\n/g, "<br>\n")}</p>` : html;
}

/**
 * Plan and render every message for an alert.
 * groups: {id: {id, name, address|pager_id|has_address}} — "deliverable" means at least one
 * recipient group has somewhere to send.
 * opts: { timeZone, agencyName, followup: { kind: "update", prefix, note } }
 * Returns {messages, warnings}.
 */
export function buildMessages(alert, rules, templates, groups, values, sender, now, opts = {}) {
  let vals = cleanValues(alert, values);
  vals = derive(vals, now, opts.timeZone || TIME_ZONE);
  vals[SENDER_NAME] = vals.SENT_BY_NAME = sender.name || "";
  vals[SENDER_RANK] = vals.SENT_BY_RANK = sender.rank || "";
  vals[SENDER_EMAIL] = vals.SENT_BY_EMAIL = sender.email || "";
  vals.AGENCY_NAME = opts.agencyName || "";
  const fu = opts.followup || null;
  const tmap = Object.fromEntries(templates.map((t) => [t.id, t]));
  const has = (g) => Boolean(g.pager_id || g.address || g.has_address);
  const messages = [];
  const warnings = [];
  for (const { rule, each } of plan(alert.id, rules, vals)) {
    const t = tmap[rule.template];
    if (!t) { warnings.push(`Rule ${rule.id} points to a missing template.`); continue; }
    const v = each === null ? vals : { ...vals, EACH: each };
    const to = (rule.to || []).map((id) => groups[id]).filter(Boolean);
    const bcc = (rule.bcc || []).map((id) => groups[id]).filter(Boolean);
    const empty = [...to, ...bcc].filter((g) => !has(g)).map((g) => g.name);
    if (empty.length) warnings.push(`No recipient for: ${empty.join(", ")}.`);
    const html = withNote(render(t.body, v, true), fu?.note);
    const subject = (fu?.prefix || "") + render(t.subject, v, false);
    messages.push({
      rule: rule.id, template: t.id, subject, html, text: htmlToText(html),
      to: to.map((g) => ({ id: g.id, name: g.name })), bcc: bcc.map((g) => ({ id: g.id, name: g.name })),
      deliverable: [...to, ...bcc].some(has),
    });
  }
  if (alert.status === "needs_template") {
    warnings.push("This alert type has no template yet. An admin needs to add one before it can be sent.");
  } else if (!messages.length) {
    warnings.push("These choices don't match any routing rule, so nothing would be sent.");
  }
  return { messages, warnings };
}

/**
 * Cancel an alert that already went out: the same messages, to the same groups, with the cancel
 * prefix on the subject and an optional note. sent: [{subject, body_html, body_text, group_ids, groups}]
 */
export function cancelMessages(sent, groups, prefix = "CANCELED: ", note = "") {
  return sent.map((m, i) => {
    const html = withNote(m.body_html || `<p>${escapeHtml(m.body_text || "").replace(/\n/g, "<br>\n")}</p>`, note);
    const ids = m.group_ids || [];
    const to = ids.map((id) => groups[id]).filter(Boolean);
    return { rule: `cancel-${i + 1}`, template: null, subject: prefix + (m.subject || ""), html, text: htmlToText(html),
      to: to.map((g) => ({ id: g.id, name: g.name })), bcc: [],
      deliverable: to.some((g) => Boolean(g.pager_id || g.address || g.has_address)) };
  });
}

/** Distinct recipient groups across all messages (for the large-send check). */
export function countGroups(messages) {
  return new Set(messages.flatMap((m) => [...m.to, ...m.bcc].map((g) => g.id))).size;
}

/** Text in front of a {{TOKEN}} on each line, e.g. "INCIDENT TYPE:" — what Active911 parses. */
export function templateLabels(body) {
  const out = [];
  for (const line of htmlToText(String(body || "").replace(TOKEN, "\u0000")).split("\n")) {
    const i = line.indexOf("\u0000");
    if (i > 0) { const label = line.slice(0, i).trim(); if (label) out.push(label); }
  }
  return out;
}

/**
 * Warnings for a template edit: labels Active911 may parse that were changed or removed, and
 * {{fields}} that no alert type using this template has.
 * knownFields: field paths of the alert types that use the template (empty = don't check).
 */
export function lintTemplate(before, after, knownFields = []) {
  const warnings = [];
  const was = templateLabels(before), now = new Set(templateLabels(after));
  const gone = [...new Set(was.filter((l) => !now.has(l)))];
  if (gone.length) warnings.push(`Label${gone.length > 1 ? "s" : ""} changed or removed: ${gone.join(" · ")}. Active911 parsing rules that look for ${gone.length > 1 ? "them" : "it"} will stop matching.`);
  if (knownFields.length) {
    const known = new Set([...knownFields, ...Object.keys(SYSTEM_TOKENS)]);
    const unknown = [...new Set([...String(after || "").matchAll(TOKEN)].map((m) => m[1].trim()).filter((n) => !known.has(n)))];
    if (unknown.length) warnings.push(`No form field named ${unknown.map((u) => "{{" + u + "}}").join(", ")}; ${unknown.length > 1 ? "they" : "it"} will always be blank.`);
  }
  const opens = (String(after).match(/<p>/gi) || []).length, closes = (String(after).match(/<\/p>/gi) || []).length;
  if (opens !== closes) warnings.push(`Unbalanced paragraphs: ${opens} <p> and ${closes} </p>.`);
  return warnings;
}

/** The text paged to Active911 over SNPP: subject on the first line (setting), then the body. */
export function pageText(message, subjectFirstLine = true) {
  return subjectFirstLine ? `${message.subject}\n${message.text}` : message.text;
}

// ------------------------------------------------------------------ CAD paste
const labelKey = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/**
 * Fill an alert form from text copied out of CAD. Each field is matched by its CAD labels
 * (field.cad_labels: ["LOC", "LOCATION"], or a /regex/ whose first group is the value), its form
 * label, or the last part of its name, against lines shaped "LABEL: value" or "LABEL = value".
 * Dropdowns and checkboxes only take values from their pick lists.
 * Returns { values, filled: [{field, label, value}], skipped: [{field, label, value, why}] }.
 */
export function parseCad(text, alert, lists = {}) {
  const lines = String(text || "").replace(/\r/g, "").split("\n");
  const pairs = [];
  for (const line of lines) {
    const m = /^\s*([A-Za-z][A-Za-z0-9 #/().&_-]{0,40}?)\s*[:=]\s*(.*?)\s*$/.exec(line);
    if (m && m[2]) pairs.push([labelKey(m[1]), m[2]]);
  }
  const values = {}, filled = [], skipped = [];
  for (const f of alert.fields || []) {
    const cands = [...(f.cad_labels || []), f.label, f.path.split(".").pop()];
    let raw = null;
    for (const c of cands) {
      const re = /^\/(.+)\/([a-z]*)$/.exec(String(c).trim());
      if (re) {
        try { const hit = new RegExp(re[1], re[2].includes("i") ? re[2] : re[2] + "i").exec(text); if (hit) { raw = (hit[1] ?? hit[0]).trim(); break; } }
        catch (_) { /* a bad pattern is ignored */ }
        continue;
      }
      const k = labelKey(c);
      const p = k && pairs.find(([lk]) => lk === k);
      if (p) { raw = p[1]; break; }
    }
    if (raw === null || raw === "") continue;
    const opts = f.list ? lists[f.list] || [] : [];
    const pick = (v) => opts.find((o) => matchKey(o) === matchKey(v));
    if (f.widget === "checkbox") {
      const yes = /^(y|yes|true|x|1)$/i.test(raw), no = /^(n|no|false|0)$/i.test(raw);
      if (yes || no) { values[f.path] = yes ? "YES" : "NO"; filled.push({ field: f.path, label: f.label, value: values[f.path] }); }
      else skipped.push({ field: f.path, label: f.label, value: raw, why: "not yes or no" });
    } else if (f.widget === "multi") {
      const parts = raw.split(/[,;/]+|\s{2,}/).map((x) => x.trim()).filter(Boolean);
      const words = parts.length > 1 ? parts : raw.split(/\s+/);
      const got = [...new Set(words.map(pick).filter(Boolean))];
      const missed = words.filter((w) => !pick(w));
      if (got.length) { values[f.path] = got; filled.push({ field: f.path, label: f.label, value: got.join(", ") }); }
      if (missed.length) skipped.push({ field: f.path, label: f.label, value: missed.join(", "), why: "not in the pick list" });
    } else if (f.widget === "select") {
      const o = pick(raw);
      if (o) { values[f.path] = o; filled.push({ field: f.path, label: f.label, value: o }); }
      else skipped.push({ field: f.path, label: f.label, value: raw, why: "not in the pick list" });
    } else {
      values[f.path] = f.strict && opts.length ? pick(raw) || raw : raw;
      filled.push({ field: f.path, label: f.label, value: values[f.path] });
    }
  }
  return { values, filled, skipped };
}

/** Same rule as the server: a repeat of the key fields (or of every value) in the same mode. */
export function findDuplicate(alert, values, recent) {
  const key = (v) => matchKey(fmt(v ?? ""));
  const mine = cleanValues(alert, values || {});
  const fields = Array.isArray(alert.dedupe_fields) ? alert.dedupe_fields : [];
  if (fields.length) {
    if (!fields.some((f) => key(mine[f]))) return null;
    return recent.find((r) => fields.every((f) => key(cleanValues(alert, r.values || {})[f]) === key(mine[f]))) || null;
  }
  const sig = (o) => JSON.stringify(Object.keys(o).sort().map((k) => [k, key(o[k])]));
  const s = sig(mine);
  return recent.find((r) => sig(cleanValues(alert, r.values || {})) === s) || null;
}
