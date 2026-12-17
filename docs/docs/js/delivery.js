// Delivery of rendered messages to recipient groups by email and/or SNPP, with fallbacks.
// Shared by the alerts Edge Function and the tests; no network code here — the caller passes a
// transport: { email(to[], bcc[], message) -> detail, page(pagerId, text) -> detail }.
import { pageText } from "./engine.js";

export const METHODS = ["email", "email_then_snpp", "snpp", "snpp_then_email", "both"];

/** Active911 groups are emailed at <PagerID>@alert.active911.com unless they have their own address. */
export const emailOf = (t) => t.email || (t.kind === "active911" && t.pager_id ? `${t.pager_id}@alert.active911.com` : null);

/**
 * Deliver one message to its targets. Every target must get through on at least one channel for
 * the message to count as sent.
 *   email            email only
 *   email_then_snpp  email; if the provider refuses, SNPP page the Active911 groups instead
 *   snpp             SNPP only (email-only recipients are still emailed)
 *   snpp_then_email  SNPP; groups whose page fails are emailed
 *   both             email and SNPP
 * targets: [{ name, kind, pager_id, email, bcc }]
 * Returns { status: sent|partial|failed|no_recipient, detail, channel, failed: [names] }.
 */
export async function deliver(m, targets, method, subjectFirst, transport) {
  const reached = new Set();
  const notes = [];
  const used = new Set();
  const viaEmail = [], viaSnpp = [];
  for (const t of targets) {
    const snppOk = t.kind === "active911" && !!t.pager_id;
    const mailOk = !!emailOf(t);
    if (!snppOk && !mailOk) { notes.push(`${t.name}: no Pager ID or email`); continue; }
    if (!snppOk) { viaEmail.push(t); continue; }
    if (method === "snpp" || method === "snpp_then_email") viaSnpp.push(t);
    else if (method === "both") { viaSnpp.push(t); if (mailOk) viaEmail.push(t); }
    else if (mailOk) viaEmail.push(t); else viaSnpp.push(t);
  }
  const sendMail = async (list, label) => {
    const to = list.filter((t) => !t.bcc).map(emailOf);
    const bcc = list.filter((t) => t.bcc).map(emailOf);
    try {
      const d = await transport.email(to, bcc, m);
      list.forEach((t) => reached.add(t.name)); used.add("email");
      notes.push(`${label}: ${d}`);
      return true;
    } catch (e) { notes.push(`${label} failed: ${e.message}`); return false; }
  };
  if (viaEmail.length && !(await sendMail(viaEmail, "Email")) && method === "email_then_snpp") {
    for (const t of viaEmail) if (t.kind === "active911" && t.pager_id && !viaSnpp.includes(t)) viaSnpp.push(t);
  }
  if (viaSnpp.length) {
    const text = pageText(m, subjectFirst);
    const out = await Promise.allSettled(viaSnpp.map((t) => transport.page(t.pager_id, text)));
    const retry = [];
    out.forEach((o, i) => {
      const t = viaSnpp[i];
      if (o.status === "fulfilled") { reached.add(t.name); used.add("snpp"); notes.push(`${t.name} SNPP: ${o.value}`); }
      else {
        notes.push(`${t.name} SNPP failed: ${o.reason?.message ?? o.reason}`);
        if (emailOf(t) && !reached.has(t.name)) retry.push(t);
      }
    });
    if (retry.length && method === "snpp_then_email") await sendMail(retry, "Email fallback");
  }
  const reachable = [...new Set(targets.filter((t) => (t.kind === "active911" && t.pager_id) || emailOf(t)).map((t) => t.name))];
  const status = !reachable.length ? "no_recipient" : reached.size === 0 ? "failed"
    : reached.size < reachable.length ? "partial" : "sent";
  return { status, detail: notes.join(" | "), channel: [...used].join("+") || null,
    failed: reachable.filter((n) => !reached.has(n)) };
}

/** Overall status for a send from its message results. */
export function overall(results) {
  if (!results.length) return "failed";
  const bad = results.filter((r) => r.status !== "sent");
  if (!bad.length) return "sent";
  return bad.length < results.length || results.some((r) => r.status === "partial") ? "partial" : "failed";
}
