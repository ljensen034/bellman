// Platform admin: create agencies, turn them on/off, invite their first admin. Agency content
// (templates, Pager IDs, history) stays private to each agency, even from the platform admin.
import { sb, state, h, q, show, flash, guard, field, checkbox, ask, invoke, when, prefs, $ } from "./core.js";
import { activityTable } from "./activitylog.js";

export async function platformView() {
  if (!state.me.profile.platform_admin) return show(h("p", {}, "Platform admin only."));
  const [agencies, members, platformLog] = await Promise.all([q(sb.from("agencies").select("*").order("name")),
    q(sb.from("memberships").select("agency_id, role, active, user_id")),
    q(sb.from("audit").select("*").is("agency_id", null).order("id", { ascending: false }).limit(20)).catch(() => [])]);
  const count = (a, role) => members.filter((m) => m.agency_id === a && m.active && (!role || m.role === role)).length;
  const mine = new Set(state.me.memberships.map((m) => m.agency_id));
  const zones = Intl.supportedValuesOf ? Intl.supportedValuesOf("timeZone") : ["America/Los_Angeles"];
  const name = h("input", { id: "pa-name", placeholder: "e.g. Ventura County Fire" });
  const slug = h("input", { id: "pa-slug", class: "mono", placeholder: "e.g. vcfd" });
  name.addEventListener("input", () => { if (!slug.dataset.touched) slug.value = name.value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40); });
  slug.addEventListener("input", () => { slug.dataset.touched = "1"; });
  const zone = h("select", { id: "pa-tz" }, zones.map((z) => h("option", { value: z }, z.replace(/_/g, " ")))); zone.value = "America/Los_Angeles";
  const doms = h("input", { id: "pa-doms", placeholder: "e.g. vcfd.org (blank = any)" });
  const admin = h("input", { id: "pa-admin", type: "email", placeholder: "their first agency admin" });
  const pack = h("select", { id: "pa-pack" }, [["basic", "Basic — one General Alert type"],
    ["career", "Career / combination department — incidents, callback, apparatus, announcements"],
    ["volunteer", "Volunteer department — callouts, duty crew, training, meetings"],
    ["none", "Empty — they build everything themselves"]].map(([v, l]) => h("option", { value: v }, l)));
  const create = h("button", { class: "btn primary" }, "Create agency");
  show(h("div", { class: "stack" }, h("h1", {}, "Agencies"),
    h("p", { class: "muted" }, "Each agency has its own alert types, templates, recipients, users and history. You see agency names and member counts here, not their content."),
    h("form", { class: "panel stack", onsubmit: (e) => { e.preventDefault(); guard(async () => {
      const r = await invoke({ action: "create_agency", name: name.value, slug: slug.value, time_zone: zone.value, allowed_domains: doms.value,
        admin_email: admin.value.trim() || null, starter: pack.value });
      if (r.error) throw new Error(r.error);
      flash("Agency created." + (r.invite ? " " + r.invite.message : "")); platformView();
    }, create); } }, h("h2", {}, "New agency"),
      h("div", { class: "grid2" }, field("Name", name), field("Short name (used in links; can't change later)", slug), field("Time zone", zone),
        field("Allowed email domains", doms), field("First admin's email (gets an invite)", admin),
        field("Start them with", pack, true, "A starter pack is a set of generic alert types, templates, groups and rules they rename and adjust. More can be loaded later under Admin \u203a Alert types.")), h("div", {}, create)),
    h("section", { class: "panel tablebox" }, h("table", {}, h("thead", {}, h("tr", {}, ["Agency", "Short name", "Admins", "People", "MFA", "Created", ""].map((x) => h("th", {}, x)))),
      h("tbody", {}, agencies.map((a) => h("tr", {}, h("td", {}, h("b", {}, a.name), a.active ? null : h("span", { class: "tag bad" }, " off")),
        h("td", { class: "mono" }, a.slug), h("td", { class: "mono" }, count(a.id, "admin")), h("td", { class: "mono" }, count(a.id)),
        h("td", {}, a.mfa_required ? "required" : "optional"), h("td", { class: "small muted" }, new Date(a.created_at).toLocaleDateString()),
        h("td", { class: "nowrap" },
          h("button", { class: "btn small", onclick: async () => {
            const e = await ask({ title: `Invite an admin to ${a.name}`, ok: "Send invite", input: { label: "Email", type: "email" } });
            if (!e) return;
            const r = await invoke({ action: "invite", agency_id: a.id, email: e, role: "admin", can_send_large: true });
            flash(r.error || r.message, r.error ? "bad" : "ok"); platformView();
          } }, "Invite admin"), " ",
          mine.has(a.id) ? h("button", { class: "btn small", onclick: () => { prefs.set("agency", a.id); state.reboot(); location.hash = "#/send"; } }, "Open") :
            h("button", { class: "btn small", onclick: async () => {
              if (!(await ask({ title: `Join ${a.name} as an admin?`, ok: "Join", body: [h("p", {}, "This shows up in the agency's audit log and user list.")] }))) return;
              const r = await invoke({ action: "invite", agency_id: a.id, email: state.me.user.email, role: "admin", can_send_large: true });
              if (r.error) return flash(r.error, "bad");
              await state.reboot(); platformView();
            } }, "Join"), " ",
          h("button", { class: "btn small " + (a.active ? "danger" : ""), onclick: async () => {
            if (!(await ask({ title: a.active ? `Turn off ${a.name}?` : `Turn ${a.name} back on?`, ok: a.active ? "Turn off" : "Turn on", danger: a.active,
              body: [h("p", {}, a.active ? "Nobody in the agency can sign in to it or send alerts, and its scheduled alerts won't go out." : "")] }))) return;
            await guard(async () => { await q(sb.from("agencies").update({ active: !a.active }).eq("id", a.id)); platformView(); });
          } }, a.active ? "Turn off" : "Turn on"))))))),
    platformLog.length ? h("section", { class: "panel tablebox stack" }, h("h2", {}, "Platform changes"),
      h("p", { class: "muted small" }, "Changes that aren't tied to one agency, like the delivery settings."),
      activityTable(platformLog, { showSend: false })) : null));
}
