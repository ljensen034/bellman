// Email sender for the alerts Edge Function. Three ways to send, chosen by EMAIL_PROVIDER:
//   "resend"   — Resend HTTPS API (port 443; needs a verified sending domain)
//   "sendgrid" — SendGrid HTTPS API (port 443; a single verified sender address is enough)
//   "smtp"     — any SMTP server: port 465 (implicit TLS) or 587/2525 (STARTTLS), AUTH PLAIN/LOGIN
// HTTPS APIs are the safe choice from cloud functions: many platforms block outbound SMTP ports.
// The email body is the same HTML the Power Automate "Send an email (V2)" step sent.

const enc = new TextEncoder();
const dec = new TextDecoder();

export function emailConfig(env) {
  const provider = (env("EMAIL_PROVIDER") || "").toLowerCase();
  const from = env("MAIL_FROM") || "";
  const fromName = env("MAIL_FROM_NAME") || "Bellman";
  const missing = [];
  if (!provider) missing.push("EMAIL_PROVIDER");
  if (!from) missing.push("MAIL_FROM");
  if (provider === "resend" && !env("RESEND_API_KEY")) missing.push("RESEND_API_KEY");
  if (provider === "sendgrid" && !env("SENDGRID_API_KEY")) missing.push("SENDGRID_API_KEY");
  if (provider === "smtp") for (const k of ["SMTP_HOST", "SMTP_USER", "SMTP_PASS"]) if (!env(k)) missing.push(k);
  if (provider && !["resend", "sendgrid", "smtp"].includes(provider)) missing.push("EMAIL_PROVIDER (resend, sendgrid or smtp)");
  return { provider, from, fromName, ok: missing.length === 0, missing };
}

/** msg: {to: [addr], bcc: [addr], subject, html, fromName?}. Returns a short detail string or throws. */
export async function sendEmail(msg, env, io = {}) {
  const c0 = emailConfig(env);
  // Each agency can show its own name on the From line; the address stays the verified one.
  const c = { ...c0, fromName: String(msg.fromName || c0.fromName).replace(/[\r\n<>"]/g, "").slice(0, 80) || c0.fromName };
  if (!c.ok) throw new Error("Email is not set up: missing " + c.missing.join(", "));
  const to = [...new Set(msg.to.filter(Boolean))];
  const bcc = [...new Set((msg.bcc || []).filter((a) => a && !to.includes(a)))];
  if (!to.length && !bcc.length) throw new Error("No email recipients.");
  const doFetch = io.fetch || fetch;
  if (c.provider === "resend") {
    const r = await doFetch("https://api.resend.com/emails", {
      method: "POST", headers: { Authorization: "Bearer " + env("RESEND_API_KEY"), "Content-Type": "application/json" },
      body: JSON.stringify({ from: `${c.fromName} <${c.from}>`, to: to.length ? to : [c.from], bcc: bcc.length ? bcc : undefined,
        subject: msg.subject, html: msg.html }),
    });
    const body = await r.text();
    if (!r.ok) throw new Error(`Resend refused (${r.status}): ${body.slice(0, 200)}`);
    return "Accepted by Resend " + (safeJson(body).id || "");
  }
  if (c.provider === "sendgrid") {
    const p = { to: (to.length ? to : [c.from]).map((email) => ({ email })) };
    if (bcc.length) p.bcc = bcc.map((email) => ({ email }));
    const r = await doFetch("https://api.sendgrid.com/v3/mail/send", {
      method: "POST", headers: { Authorization: "Bearer " + env("SENDGRID_API_KEY"), "Content-Type": "application/json" },
      body: JSON.stringify({ personalizations: [p], from: { email: c.from, name: c.fromName }, subject: msg.subject,
        content: [{ type: "text/html", value: msg.html }], tracking_settings: { click_tracking: { enable: false },
          open_tracking: { enable: false } } }),
    });
    if (r.status !== 202 && !r.ok) throw new Error(`SendGrid refused (${r.status}): ${(await r.text()).slice(0, 200)}`);
    return "Accepted by SendGrid " + (r.headers.get("x-message-id") || "");
  }
  return await smtpSend({
    host: env("SMTP_HOST"), port: Number(env("SMTP_PORT") || 465), secure: (env("SMTP_SECURE") || "").toLowerCase(),
    user: env("SMTP_USER"), pass: env("SMTP_PASS"), from: c.from, fromName: c.fromName,
    to, bcc, subject: msg.subject, html: msg.html, timeoutMs: Number(env("SMTP_TIMEOUT_MS") || 20000),
  }, io);
}

function safeJson(s) { try { return JSON.parse(s); } catch (_) { return {}; } }

// ------------------------------------------------------------------ MIME
function b64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
function encodeHeader(v) {
  return /^[\x20-\x7e]*$/.test(v) ? v : "=?UTF-8?B?" + b64(enc.encode(v)) + "?=";
}
export function buildMime({ from, fromName, to, subject, html, date = new Date(), id }) {
  const body = b64(enc.encode(html)).replace(/.{1,76}/g, "$&\r\n");
  const domain = from.split("@")[1] || "localhost";
  return [
    `From: ${encodeHeader(fromName)} <${from}>`,
    `To: ${(to.length ? to : [from]).join(", ")}`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${date.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${id || crypto.randomUUID()}@${domain}>`,
    "MIME-Version: 1.0",
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "", body,
  ].join("\r\n");
}

// ------------------------------------------------------------------ SMTP client
// io.connect({hostname, port, tls}) -> conn ; io.startTls(conn, {hostname}) -> conn
// conn: read(Uint8Array) -> Promise<number|null>, write(Uint8Array), close()
export async function smtpSend(o, io = {}) {
  const deadline = Date.now() + (o.timeoutMs || 20000);
  const implicit = o.secure ? o.secure === "tls" : o.port === 465;
  const connect = io.connect || ((a) => (a.tls ? Deno.connectTls({ hostname: a.hostname, port: a.port })
    : Deno.connect({ hostname: a.hostname, port: a.port })));
  const startTls = io.startTls || ((conn, a) => Deno.startTls(conn, { hostname: a.hostname }));
  let conn = await timed(connect({ hostname: o.host, port: o.port, tls: implicit }), deadline);
  let buf = "";
  const readReply = async () => {
    // multi-line replies: "250-..." continues, "250 ..." ends
    const lines = [];
    for (;;) {
      while (!buf.includes("\n")) {
        const chunk = new Uint8Array(4096);
        const n = await timed(conn.read(chunk), deadline);
        if (n === null || n === 0) throw new Error("SMTP connection closed.");
        buf += dec.decode(chunk.subarray(0, n));
      }
      const i = buf.indexOf("\n");
      const line = buf.slice(0, i).replace(/\r$/, "");
      buf = buf.slice(i + 1);
      lines.push(line);
      if (line[3] !== "-") return { code: parseInt(line.slice(0, 3), 10), text: lines.join(" | ") };
    }
  };
  const send = (s) => timed(conn.write(enc.encode(s + "\r\n")), deadline);
  const cmd = async (s, ok, what) => {
    if (s !== null) await send(s);
    const r = await readReply();
    if (!ok.includes(r.code)) throw new Error(`SMTP ${what} refused: ${r.text}`);
    return r;
  };
  try {
    await cmd(null, [220], "greeting");
    let ehlo = await cmd("EHLO lacc-bellman", [250], "EHLO");
    if (!implicit && o.secure !== "none") {
      if (!/STARTTLS/i.test(ehlo.text)) throw new Error("SMTP server doesn't offer STARTTLS; use port 465 or SMTP_SECURE=tls.");
      await cmd("STARTTLS", [220], "STARTTLS");
      conn = await timed(startTls(conn, { hostname: o.host }), deadline);
      buf = "";
      ehlo = await cmd("EHLO lacc-bellman", [250], "EHLO");
    }
    if (o.user) {
      if (/AUTH[ =][^|]*PLAIN/i.test(ehlo.text)) {
        await cmd("AUTH PLAIN " + b64(enc.encode(`\0${o.user}\0${o.pass}`)), [235], "login");
      } else {
        await cmd("AUTH LOGIN", [334], "login");
        await cmd(b64(enc.encode(o.user)), [334], "login");
        await cmd(b64(enc.encode(o.pass)), [235], "login");
      }
    }
    await cmd(`MAIL FROM:<${o.from}>`, [250], "sender");
    for (const r of [...o.to, ...(o.bcc || [])]) await cmd(`RCPT TO:<${r}>`, [250, 251], `recipient ${r}`);
    await cmd("DATA", [354], "DATA");
    const mime = buildMime({ from: o.from, fromName: o.fromName, to: o.to, subject: o.subject, html: o.html });
    await send(mime.split("\r\n").map((l) => (l.startsWith(".") ? "." + l : l)).join("\r\n") + "\r\n.");
    const done = await cmd(null, [250], "message");
    try { await send("QUIT"); } catch (_) { /* ignore */ }
    return `Accepted by ${o.host}: ${done.text}`;
  } finally {
    try { conn.close(); } catch (_) { /* ignore */ }
  }
}

function timed(p, deadline) {
  const ms = deadline - Date.now();
  if (ms <= 0) return Promise.reject(new Error("SMTP timed out."));
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error("SMTP timed out.")), ms); })])
    .finally(() => clearTimeout(t));
}
