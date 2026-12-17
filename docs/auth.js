// Sign-in, password, authenticator-app (TOTP) MFA, and the Account page.
import { sb, state, h, show, flash, guard, q, field, nav } from "./core.js";

const reboot = () => state.reboot();

export function loginView() {
  nav().classList.add("hidden");
  const email = h("input", { id: "email", type: "email", required: true, autocomplete: "username" });
  const pw = h("input", { id: "pw", type: "password", required: true, autocomplete: "current-password" });
  const btn = h("button", { class: "btn primary" }, "Sign in");
  const form = h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); guard(async () => {
    const { error } = await sb.auth.signInWithPassword({ email: email.value.trim(), password: pw.value });
    if (error) throw new Error(error.message === "Invalid login credentials" ? "Wrong email or password." : error.message);
    await reboot();
  }, btn); } },
  field("Email", email), field("Password", pw), btn,
  h("button", { type: "button", class: "linkbtn", onclick: () => guard(async () => {
    if (!email.value.includes("@")) throw new Error("Enter your email first.");
    await q(sb.auth.resetPasswordForEmail(email.value.trim(), { redirectTo: location.origin + location.pathname }));
    flash("If that account exists, a reset link is on its way.");
  }) }, "Forgot password"));
  show(h("section", { class: "panel stack login" }, h("h1", {}, "Sign in"),
    h("p", { class: "muted small" }, "Accounts are by invitation from your agency's admin."), form));
}

export function passwordView(welcome = false) {
  nav().classList.add("hidden");
  const pw = h("input", { id: "npw", type: "password", autocomplete: "new-password", minlength: 12, required: true });
  const pw2 = h("input", { id: "npw2", type: "password", autocomplete: "new-password", minlength: 12, required: true });
  const btn = h("button", { class: "btn primary" }, "Set password");
  show(h("section", { class: "panel stack login" }, h("h1", {}, welcome ? "Welcome — choose a password" : "Choose a new password"),
    h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); guard(async () => {
      if (pw.value.length < 12) throw new Error("Use at least 12 characters.");
      if (pw.value !== pw2.value) throw new Error("The two passwords don't match.");
      await q(sb.auth.updateUser({ password: pw.value }));
      history.replaceState(null, "", location.pathname + "#/send");
      flash("Password set.");
      await reboot();
    }, btn); } }, field("New password (12+ characters)", pw), field("Same password again", pw2), btn)));
}

/** A second step at sign-in: the 6-digit code from the authenticator app. */
export function mfaChallengeView(factors) {
  nav().classList.add("hidden");
  const code = h("input", { id: "code", inputmode: "numeric", autocomplete: "one-time-code", pattern: "[0-9]{6}", maxlength: 6, required: true });
  const pick = factors.length > 1 ? h("select", { id: "factor" }, factors.map((f) => h("option", { value: f.id }, f.friendly_name || "Authenticator"))) : null;
  const btn = h("button", { class: "btn primary" }, "Verify");
  show(h("section", { class: "panel stack login" }, h("h1", {}, "Authenticator code"),
    h("p", { class: "muted" }, "Open your authenticator app and enter the 6-digit code for the Bellman."),
    h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); guard(async () => {
      const factorId = pick ? pick.value : factors[0].id;
      await q(sb.auth.mfa.challengeAndVerify({ factorId, code: code.value.trim() }));
      await reboot();
    }, btn); } }, pick ? field("Device", pick) : null, field("Code", code), btn,
      h("button", { type: "button", class: "linkbtn", onclick: async () => { await sb.auth.signOut(); location.reload(); } }, "Sign out"))));
  code.focus();
}

/** Set up an authenticator app (required when the agency asks for MFA). */
export async function mfaEnrollView({ required = true, onDone = reboot } = {}) {
  if (required) nav().classList.add("hidden");
  const all = (await q(sb.auth.mfa.listFactors())).all || [];
  for (const f of all.filter((x) => x.status !== "verified")) await sb.auth.mfa.unenroll({ factorId: f.id });
  const name = "Authenticator " + new Date().toISOString().slice(0, 10) + " " + Math.random().toString(36).slice(2, 6);
  const data = await q(sb.auth.mfa.enroll({ factorType: "totp", friendlyName: name, issuer: "Bellman" }));
  const code = h("input", { id: "code", inputmode: "numeric", autocomplete: "one-time-code", pattern: "[0-9]{6}", maxlength: 6, required: true });
  const btn = h("button", { class: "btn primary" }, "Turn on");
  const secret = h("code", { class: "mono secret" }, data.totp.secret);
  show(h("section", { class: "panel stack login" }, h("h1", {}, "Set up two-step sign-in"),
    required ? h("p", {}, "Your agency requires an authenticator app for the Bellman.") : null,
    h("ol", { class: "steps" },
      h("li", {}, "Install an authenticator app on your phone (Microsoft Authenticator, Google Authenticator, 1Password, Authy…)."),
      h("li", {}, "Scan this code with it:", h("div", { class: "qr" }, h("img", { src: data.totp.qr_code, alt: "QR code for your authenticator app", width: 180, height: 180 })),
        h("details", {}, h("summary", { class: "small" }, "Can't scan? Enter this key instead"), secret)),
      h("li", {}, "Enter the 6-digit code the app shows.")),
    h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); guard(async () => {
      await q(sb.auth.mfa.challengeAndVerify({ factorId: data.id, code: code.value.trim() }));
      flash("Two-step sign-in is on.");
      await onDone();
    }, btn); } }, field("Code", code), btn,
      required ? h("button", { type: "button", class: "linkbtn", onclick: async () => { await sb.auth.signOut(); location.reload(); } }, "Sign out") : null)));
}

export async function accountView() {
  const factors = (await q(sb.auth.mfa.listFactors())).totp || [];
  const pw = h("input", { id: "npw", type: "password", autocomplete: "new-password", minlength: 12 });
  const save = h("button", { class: "btn primary" }, "Change password");
  const mships = state.me.memberships;
  show(h("div", { class: "stack narrow" }, h("h1", {}, "Your account"),
    h("section", { class: "panel stack" }, h("h2", {}, state.me.user.email),
      h("div", { class: "kv" }, ...mships.flatMap((m) => [h("div", {}, m.agency.name), h("div", {}, m.role,
        m.can_send_large ? " · can send/approve large alerts" : "", m.can_schedule || m.role === "admin" ? " · can schedule" : "",
        m.sender ? ` · SENT BY ${m.sender.name}` : "")])),
      state.me.profile.platform_admin ? h("p", { class: "small muted" }, "You're the platform admin.") : null),
    h("section", { class: "panel stack" }, h("h2", {}, "Two-step sign-in"),
      factors.length ? h("table", {}, h("tbody", {}, factors.map((f) => h("tr", {}, h("td", {}, f.friendly_name || "Authenticator"),
        h("td", { class: "small muted" }, "added " + new Date(f.created_at).toLocaleDateString()),
        h("td", {}, factors.length > 1 || !mships.some((m) => m.agency.mfa_required) ? h("button", { class: "btn small", onclick: () => guard(async () => {
          await q(sb.auth.mfa.unenroll({ factorId: f.id })); await sb.auth.refreshSession(); accountView();
        }) }, "Remove") : h("span", { class: "small muted" }, "required")))))) : h("p", { class: "muted" }, "Not set up."),
      h("div", {}, h("button", { class: "btn", onclick: () => guard(() => mfaEnrollView({ required: false, onDone: async () => { await reboot(); location.hash = "#/account"; } })) },
        factors.length ? "Add another device" : "Set up an authenticator app"))),
    h("section", { class: "panel" }, h("form", { class: "stack", onsubmit: (e) => { e.preventDefault(); guard(async () => {
      if (pw.value.length < 12) throw new Error("Use at least 12 characters.");
      await q(sb.auth.updateUser({ password: pw.value })); pw.value = ""; flash("Password changed.");
    }, save); } }, h("h2", {}, "Password"), field("New password (12+ characters)", pw), h("div", {}, save)))));
}
