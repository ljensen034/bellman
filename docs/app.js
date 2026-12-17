// Bellman — start-up, navigation and routing (GitHub Pages + Supabase).
import { sb, state, h, q, show, flash, nav, prefs, drafts, isAdmin, canSend, canLarge, agency, MODES, allowedModes, mode, setMode } from "./core.js";
import { loginView, passwordView, mfaChallengeView, mfaEnrollView, accountView } from "./auth.js";
import { sendView } from "./send.js";
import { historyView, historyDetail, queueView } from "./activity.js";
import { adminView } from "./admin.js";
import { platformView } from "./platform.js";
import { boardView, statusView } from "./board.js";
import { startWatch, stopWatch } from "./alarm.js";

// Invite and password-reset links land here with tokens in the address; ask for a password first.
let needPassword = /type=(invite|recovery)/.test(location.hash) ? (/type=invite/.test(location.hash) ? "welcome" : "reset") : null;

async function loadMe() {
  const { data } = await sb.auth.getSession();
  if (!data.session) { state.me = null; return false; }
  const uid = data.session.user.id;
  const [profile, memberships] = await Promise.all([
    q(sb.from("profiles").select("*").eq("user_id", uid).maybeSingle()),
    q(sb.from("memberships").select("*, agency:agencies(*), sender:senders(name, rank)").eq("user_id", uid).eq("active", true)),
  ]);
  state.me = { user: data.session.user, profile, memberships: memberships.filter((m) => m.agency?.active).sort((a, b) => a.agency.name.localeCompare(b.agency.name)) };
  const want = prefs.get("agency");
  state.cur = state.me.memberships.find((m) => m.agency_id === want) || state.me.memberships[0] || null;
  if (state.cfg && state.cfg.agency_id !== state.cur?.agency_id) state.cfg = null;
  return true;
}

/** Load the user and run every sign-in step (password, MFA) before showing pages. */
async function boot(routeAfter = true) {
  try {
    if (!(await loadMe())) return loginView();
    if (needPassword) { const w = needPassword === "welcome"; needPassword = null; return passwordView(w); }
    if (!state.me.profile) return noAccess("This account isn't set up.");
    const { data: aal } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
    const factors = ((await q(sb.auth.mfa.listFactors())).totp || []).filter((f) => f.status === "verified");
    state.aal = aal?.currentLevel || "aal1";
    if (factors.length && state.aal !== "aal2") return mfaChallengeView(factors);
    const mfaNeeded = state.me.profile.platform_admin || state.me.memberships.some((m) => m.agency.mfa_required);
    if (mfaNeeded && !factors.length) return mfaEnrollView({ required: true });
    if (state.aal === "aal2" || !mfaNeeded) await loadMe();   // memberships' sender names need MFA to read
    if (!state.cur && !state.me.profile.platform_admin) return noAccess("You aren't a member of any agency yet. Ask your agency admin for an invite.");
    if (state.cur) {
      startWatch();
      const k = "signed:" + state.me.user.id + ":" + state.cur.agency_id;
      try {
        if (!sessionStorage.getItem(k)) {
          sessionStorage.setItem(k, "1");
          sb.rpc("log_event", { p_agency: state.cur.agency_id, p_action: "session.signed_in",
            p_summary: `Signed in (${state.aal === "aal2" ? "with authenticator code" : "password only"})`,
            p_detail: { aal: state.aal, agent: navigator.userAgent.slice(0, 160) } }).then(() => {}, () => {});
        }
      } catch (_) { /* storage off */ }
    }
    if (routeAfter) await route();
    else renderNav();
  } catch (e) {
    show(h("div", { class: "alert-bad" }, "Couldn't load: " + e.message), h("p", {}, h("button", { class: "btn", onclick: () => location.reload() }, "Try again")));
  }
}
state.reboot = boot;

function noAccess(text) {
  nav().classList.add("hidden");
  show(h("section", { class: "panel stack login" }, h("h1", {}, "No access"), h("p", {}, text),
    h("button", { class: "btn", onclick: async () => { await sb.auth.signOut(); location.reload(); } }, "Sign out")));
}

let queueCount = 0;
async function countQueue() {
  if (!state.cur || !canLarge()) { queueCount = 0; return; }
  const rows = await q(sb.from("outbox").select("id").eq("agency_id", state.cur.agency_id).eq("status", "awaiting_approval").neq("created_by", state.me.user.id));
  queueCount = rows.length;
}

function renderNav() {
  const n = nav();
  n.classList.remove("hidden");
  n.textContent = "";
  const cur = location.hash.split("/")[1]?.split("?")[0] || "send";
  const link = (k, label, extra) => h("a", { href: "#/" + k, class: cur === k ? "on" : "" }, label, extra || null);
  const ag = agency();
  const ms = state.me.memberships;
  document.getElementById("agency-name").textContent = ag ? ag.name : "Platform";
  const m = ag ? mode() : "live";
  document.body.classList.remove("mode-live", "mode-training", "mode-test");
  document.body.classList.add("mode-" + m);
  let bar = document.getElementById("modebar");
  if (!bar) { bar = h("div", { id: "modebar", class: "modebar", role: "status" }); document.querySelector(".top").after(bar); }
  bar.textContent = ag && m !== "live" && canSend() ? MODES[m].note : "";
  bar.classList.toggle("hidden", !(ag && m !== "live" && canSend()));
  n.append(...[
    ag && canSend() ? link("send", "Send Alert") : null,
    ag ? link("queue", "Queue", queueCount ? h("span", { class: "badge", "aria-label": `${queueCount} waiting for approval` }, String(queueCount)) : null) : null,
    ag ? link("board", "Board") : null,
    ag ? link("history", "History") : null,
    ag ? link("status", "Status") : null,
    ag && isAdmin() ? link("admin", "Admin") : null,
    state.me.profile.platform_admin ? link("platform", "Agencies") : null,
    ms.length > 1 ? (() => {
      const s = h("select", { class: "agency-pick", "aria-label": "Agency", onchange: () => {
        prefs.set("agency", s.value); state.cfg = null; history.replaceState(null, "", location.pathname + "#/"); boot();
      } },
        ms.map((m) => h("option", { value: m.agency_id }, m.agency.name)));
      s.value = state.cur?.agency_id || "";
      return s;
    })() : null,
    ag && canSend() ? h("div", { class: "modes", role: "radiogroup", "aria-label": "Sending mode" }, allowedModes().map((m) =>
      h("button", { type: "button", role: "radio", "aria-checked": String(m === mode()), class: "mode-btn mode-" + m + (m === mode() ? " on" : ""),
        title: MODES[m].note, onclick: () => {
          if (m === mode()) return;
          const from = mode();
          setMode(m);
          sb.rpc("log_event", { p_agency: state.cur.agency_id, p_action: "session.mode_changed", p_summary: `Switched from ${MODES[from].label} to ${MODES[m].label}`,
            p_detail: { from, to: m } }).then(() => {}, () => {});
          route();
        } }, MODES[m].label))) : null,
    link("account", state.me.user.email.split("@")[0]),
    h("button", { class: "linkbtn", onclick: async () => { stopWatch(); drafts.clearAll(); await sb.auth.signOut(); state.me = null; state.cfg = null; loginView(); } }, "Sign out"),
  ].filter(Boolean));
}

async function route() {
  if (!state.me) return loginView();
  if (/access_token=|type=(invite|recovery|signup|magiclink)/.test(location.hash)) history.replaceState(null, "", location.pathname + "#/send");
  const parts = (location.hash.replace(/^#\/?/, "").split("?")[0] || "").split("/");
  let page = parts[0] || (state.cur ? (canSend() ? "send" : "history") : "platform");
  if (!state.cur && !["platform", "account"].includes(page)) page = "platform";
  if (page === "send" && !canSend()) page = "history";
  document.onkeydown = null;
  clearInterval(state.timer);
  document.body.classList.remove("wall");
  await countQueue().catch(() => {});
  renderNav();
  try {
    if (page === "send") return await sendView();
    if (page === "queue") return await queueView();
    if (page === "history") return parts[1] ? await historyDetail(Number(parts[1])) : await historyView();
    if (page === "board") return await boardView();
    if (page === "status") return await statusView();
    if (page === "admin") return await adminView(parts.slice(1));
    if (page === "account") return await accountView();
    if (page === "platform") return await platformView();
    location.hash = "#/send";
  } catch (e) { flash(e.message, "bad"); }
}

window.addEventListener("hashchange", () => { if (state.me) route().catch((e) => flash(e.message, "bad")); });
sb.auth.onAuthStateChange((evt) => {
  if (evt === "PASSWORD_RECOVERY") { needPassword = "reset"; setTimeout(() => passwordView(false), 0); }
  if (evt === "SIGNED_OUT") { state.me = null; state.cfg = null; drafts.clearAll(); }
});
boot();
