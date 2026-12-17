// Bellman — shared state and helpers for the web app.
// All page content is built with DOM nodes and textContent: never HTML strings from data.

// Refuse to run inside someone else's page (clickjacking). GitHub Pages can't send the
// frame-ancestors header, so this is enforced here, before anything else loads.
if (window.top !== window.self) {
  document.documentElement.textContent = "Bellman does not run inside another page.";
  try { window.top.location = window.location.href; } catch (_) { /* sandboxed frame: stay blank */ }
  throw new Error("framed");
}
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";
import * as E from "./engine.js";

export { E };
export const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
export const main = () => document.getElementById("main");
export const nav = () => document.getElementById("topnav");

// me: { user, profile, memberships: [membership + agency] }, cur: the membership in use, cfg: its configuration
export const state = { me: null, cur: null, cfg: null, aal: "aal1", reboot: null };

// ------------------------------------------------------------------ DOM
export function h(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") n.addEventListener(k.slice(2), v);
    else if (k === "class") n.className = v;
    else if (k === "value") n.value = v;
    else if (k === "checked") n.checked = !!v;
    else if (k === "selected") n.selected = !!v;
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat(Infinity)) if (k !== null && k !== undefined && k !== false) n.append(k instanceof Node ? k : String(k));
  return n;
}
export const $ = (id) => document.getElementById(id);
export async function q(p) { const { data, error } = await p; if (error) throw new Error(error.message); return data; }
export function show(...nodes) { const m = main(); m.textContent = ""; m.append(...nodes); window.scrollTo(0, 0); }
export function flash(text, kind = "ok") {
  const box = h("div", { class: kind === "ok" ? "flash" : "alert-bad", role: kind === "ok" ? "status" : "alert" }, text);
  main().prepend(box);
  setTimeout(() => box.remove(), kind === "ok" ? 6000 : 12000);
}
export const enc = encodeURIComponent;
export const go = (hash) => { if (location.hash === hash) window.dispatchEvent(new HashChangeEvent("hashchange")); else location.hash = hash; };
export const tag = (text, kind = "") => h("span", { class: "tag " + kind }, text);
export const statusKind = (s) => ({ sent: "ok", partial: "warn", failed: "bad", no_recipient: "warn", missed: "bad", rejected: "bad",
  canceled: "", scheduled: "info", awaiting_approval: "warn", sending: "info" }[s] || "");
export const nice = (s) => String(s || "").replace(/_/g, " ");
export const field = (label, el, wide, help) => h("div", { class: wide ? "wide" : "" }, h("label", { class: "lbl", for: el.id }, label), el,
  help ? h("p", { class: "small muted help" }, help) : null);
export const checkbox = (id, label, on) => h("label", { class: "check" }, h("input", { type: "checkbox", id, checked: on }), label);
export const qs = () => new URLSearchParams(location.hash.split("?")[1] || "");

export async function guard(fn, btn) {
  if (btn) btn.disabled = true;
  try { return await fn(); } catch (e) { flash(e.message || String(e), "bad"); } finally { if (btn) btn.disabled = false; }
}

// ------------------------------------------------------------------ agency, time
export const agency = () => state.cur?.agency;
export const tz = () => agency()?.time_zone || E.TIME_ZONE;
export const when = (ts) => (ts ? E.formatZoned(ts, tz()) : "");
export const role = () => state.cur?.role;
export const isAdmin = () => role() === "admin";
export const canSend = () => role() === "admin" || role() === "dispatcher";
export const canLarge = () => isAdmin() || !!state.cur?.can_send_large;
export const canSchedule = () => isAdmin() || (role() === "dispatcher" && !!state.cur?.can_schedule);
export const sender = () => state.cur?.sender || null;
export const canCad = () => isAdmin() || !!state.cur?.can_cad_import;

// ------------------------------------------------------------------ LIVE / TRAINING / TEST
// live = real groups · training = the agency's Active911 test group only · test = nothing is sent.
// Each person picks a mode per agency; the agency or an admin can lock someone to TRAINING or TEST.
export const MODES = {
  live: { label: "LIVE", note: "Alerts go to the real groups." },
  training: { label: "TRAINING", note: "TRAINING MODE: every alert goes only to the Active911 test group." },
  test: { label: "TEST", note: "TEST MODE: nothing is sent. Alerts are rendered and recorded only." },
};
export function modeLock() {
  const locks = [agency()?.mode_lock, state.cur?.mode_lock];
  return locks.includes("test") ? "test" : locks.includes("training") ? "training" : null;
}
export function allowedModes() {
  const lock = modeLock();
  return lock === "test" ? ["test"] : lock === "training" ? ["training", "test"] : ["live", "training", "test"];
}
export function mode() {
  const saved = prefs.get("mode:" + state.cur?.agency_id);
  const ok = allowedModes();
  return ok.includes(saved) ? saved : ok[0];
}
export function setMode(m) { prefs.set("mode:" + state.cur?.agency_id, m); }
export const modeTag = (m) => h("span", { class: "tag mode-" + m }, MODES[m]?.label || m);

export async function invoke(body) {
  const { data, error } = await sb.functions.invoke("alerts", { body: { agency_id: state.cur?.agency_id, ...body } });
  if (!error) return data;
  try { const j = await error.context.json(); return { ...j, _status: error.context.status }; } catch (_) { return { error: error.message }; }
}

export async function loadConfig(force = false) {
  if (state.cfg && !force && state.cfg.agency_id === state.cur.agency_id) return state.cfg;
  const a = state.cur.agency_id;
  const [types, rules, templates, groups, items, lists, status] = await Promise.all([
    q(sb.from("alert_types").select("*").eq("agency_id", a).order("sort")),
    q(sb.from("rules").select("*").eq("agency_id", a).order("sort")),
    q(sb.from("templates").select("*").eq("agency_id", a).order("subject")),
    q(sb.from("groups_public").select("*").eq("agency_id", a).order("name")),
    q(sb.from("list_items").select("list_id, value, sort").eq("agency_id", a).order("sort").limit(20000)),
    q(sb.from("lists").select("*").eq("agency_id", a).order("name")),
    q(sb.from("agency_status").select("*").eq("agency_id", a).maybeSingle()),
  ]);
  const listItems = {};
  for (const i of items) (listItems[i.list_id] ||= []).push(i.value);
  state.cfg = { agency_id: a, types, rules, templates, groups: Object.fromEntries(groups.map((g) => [g.id, g])), groupList: groups,
    lists: listItems, listRows: lists, status: status || {} };
  return state.cfg;
}

// ------------------------------------------------------------------ dialogs
/**
 * ask({ title, body: [nodes], ok, cancel, danger, typed: "text the user must type", input: {label, value, multiline} })
 * Resolves true / the input value, or false when canceled.
 */
export function ask({ title, body = [], ok = "OK", cancel = "Cancel", danger = false, typed = null, input = null }) {
  return new Promise((resolve) => {
    const d = h("dialog", { "aria-labelledby": "dlg-h" });
    const typedBox = typed ? h("input", { id: "dlg-typed", type: "text", autocomplete: "off", spellcheck: "false" }) : null;
    const inputBox = input ? (input.multiline ? h("textarea", { id: "dlg-in", rows: 3 }) : h("input", { id: "dlg-in", type: input.type || "text" })) : null;
    if (inputBox) inputBox.value = input.value || "";
    const yes = h("button", { type: "button", class: "btn " + (danger ? "danger" : "primary"), disabled: !!typed }, ok);
    const no = h("button", { type: "button", class: "btn" }, cancel);
    if (typedBox) typedBox.addEventListener("input", () => { yes.disabled = typedBox.value.trim().toUpperCase() !== String(typed).toUpperCase(); });
    d.append(...[h("h2", { id: "dlg-h" }, title), ...[body].flat(),
      typedBox ? field(`Type ${typed} to confirm`, typedBox) : null, inputBox ? field(input.label, inputBox) : null,
      h("div", { class: "actions" }, no, yes)].filter(Boolean));
    const done = (v) => { d.close(); d.remove(); resolve(v); };
    yes.onclick = () => done(inputBox ? inputBox.value : true);
    no.onclick = () => done(false);
    d.addEventListener("cancel", (e) => { e.preventDefault(); done(false); });
    document.body.append(d);
    d.showModal();
    (typedBox || inputBox || yes).focus();
  });
}

// ------------------------------------------------------------------ fast entry: drafts kept in this browser
const draftKey = (type) => `draft:${state.cur?.agency_id}:${state.me?.user?.id}:${type}`;
export const drafts = {
  get(type) { try { return JSON.parse(localStorage.getItem(draftKey(type)) || "null"); } catch (_) { return null; } },
  set(type, v) { try { localStorage.setItem(draftKey(type), JSON.stringify(v)); } catch (_) { /* storage off */ } },
  clear(type) { try { localStorage.removeItem(draftKey(type)); } catch (_) { /* storage off */ } },
};
drafts.clearAll = () => { try { Object.keys(localStorage).filter((k) => k.startsWith("draft:")).forEach((k) => localStorage.removeItem(k)); } catch (_) { /* storage off */ } };
export const prefs = {
  get(k, d = null) { try { return localStorage.getItem("pref:" + k) ?? d; } catch (_) { return d; } },
  set(k, v) { try { localStorage.setItem("pref:" + k, v); } catch (_) { /* storage off */ } },
};
