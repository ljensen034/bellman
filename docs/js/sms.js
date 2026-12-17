// Text-message fallback through Twilio, used by the alerts Edge Function when an alert can't be
// delivered by email or SNPP. Env: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_FROM
// (a Twilio number, +1…) or TWILIO_MESSAGING_SERVICE_SID.

export function smsConfig(env) {
  const g = (k) => (typeof env === "function" ? env(k) : env[k]) || "";
  const sid = g("TWILIO_ACCOUNT_SID"), token = g("TWILIO_AUTH_TOKEN");
  const from = g("TWILIO_FROM"), service = g("TWILIO_MESSAGING_SERVICE_SID");
  const missing = [];
  if (!sid) missing.push("TWILIO_ACCOUNT_SID");
  if (!token) missing.push("TWILIO_AUTH_TOKEN");
  if (!from && !service) missing.push("TWILIO_FROM or TWILIO_MESSAGING_SERVICE_SID");
  return { ok: !missing.length, missing, sid, token, from, service, provider: "twilio" };
}

/** +1 310 555 0100, (310) 555-0100, 3105550100 → +13105550100 (US numbers); other +country numbers kept. */
export function normalizePhone(raw) {
  const s = String(raw || "").trim();
  const digits = s.replace(/[^\d]/g, "");
  if (s.startsWith("+") && digits.length >= 8 && digits.length <= 15) return "+" + digits;
  if (digits.length === 10) return "+1" + digits;
  if (digits.length === 11 && digits.startsWith("1")) return "+" + digits;
  return null;
}

/** Plain ASCII, at most 1,200 characters (about 8 SMS segments). */
export function smsText(text) {
  const t = String(text || "").replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/[\u2013\u2014]/g, "-")
    .replace(/[^\x09\x0A\x0D\x20-\x7E]/g, "").replace(/\n{3,}/g, "\n\n").trim();
  return t.length > 1200 ? t.slice(0, 1197) + "..." : t;
}

/** Send one text. Returns Twilio's message id; throws with Twilio's error otherwise. */
export async function sendSms(to, body, env, fetchFn = fetch) {
  const c = smsConfig(env);
  if (!c.ok) throw new Error("Text messages aren't set up: " + c.missing.join(", "));
  const num = normalizePhone(to);
  if (!num) throw new Error(`"${to}" isn't a phone number.`);
  const form = new URLSearchParams({ To: num, Body: smsText(body) });
  if (c.service) form.set("MessagingServiceSid", c.service); else form.set("From", c.from);
  const res = await fetchFn(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(c.sid)}/Messages.json`, {
    method: "POST", body: form.toString(),
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: "Basic " + btoa(`${c.sid}:${c.token}`) },
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Twilio refused (${res.status}): ${out.message || "unknown error"}`);
  return out.sid || "queued";
}
