// Minimal SNPP level 2 client (RFC 1861) for Active911.
// Active911: server snpp.active911.com, port 444, no password, Pager ID = the part of the
// group's alert email address before the @. Paging happens in real time, so the server may
// take several seconds to answer SEND: keep the timeout at 20 s or more.
//
// Works with any connection object that has read(Uint8Array) -> Promise<number|null>,
// write(Uint8Array) -> Promise<number> and close() — i.e. a Deno.Conn. Tests pass a Node adapter.

const enc = new TextEncoder();
const dec = new TextDecoder();

/** SNPP carries plain 7-bit text: map common typographic characters, drop the rest. */
export function toAscii(s) {
  return String(s)
    .replace(/[‘’‛′]/g, "'").replace(/[“”″]/g, '"')
    .replace(/[–—−]/g, "-").replace(/…/g, "...").replace(/[   ]/g, " ")
    .replace(/\r\n?/g, "\n").replace(/[^\x09\x0A\x20-\x7E]/g, "?");
}

class LineReader {
  constructor(conn) { this.conn = conn; this.buf = ""; }
  async line(deadline) {
    while (!this.buf.includes("\n")) {
      const chunk = new Uint8Array(1024);
      const n = await withDeadline(this.conn.read(chunk), deadline);
      if (n === null || n === 0) throw new Error("Connection closed by the SNPP server.");
      this.buf += dec.decode(chunk.subarray(0, n));
    }
    const i = this.buf.indexOf("\n");
    const out = this.buf.slice(0, i).replace(/\r$/, "");
    this.buf = this.buf.slice(i + 1);
    return out;
  }
}

function withDeadline(promise, deadline) {
  const ms = deadline - Date.now();
  if (ms <= 0) return Promise.reject(new Error("SNPP timed out."));
  let timer;
  return Promise.race([promise, new Promise((_, rej) => {
    timer = setTimeout(() => rej(new Error("SNPP timed out.")), ms);
  })]).finally(() => clearTimeout(timer));
}

/**
 * Send one page. Returns the server's final reply text. Throws on any non-success reply.
 * connect: async () => conn
 */
export async function sendPage(connect, pagerId, message, { timeoutMs = 30000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  const conn = await withDeadline(connect(), deadline);
  const r = new LineReader(conn);
  const log = [];
  const write = (s) => withDeadline(conn.write(enc.encode(s + "\r\n")), deadline);
  const expect = async (codes, what) => {
    const line = await r.line(deadline);
    log.push(line);
    const code = parseInt(line.slice(0, 3), 10);
    if (!codes.includes(code)) throw new Error(`SNPP ${what} refused: ${line}`);
    return line;
  };
  try {
    await expect([220], "greeting");
    await write("PAGE " + pagerId.trim());
    await expect([250], "PAGE");
    await write("DATA");
    await expect([354], "DATA");
    const body = toAscii(message).split("\n").map((l) => (l.startsWith(".") ? "." + l : l));
    for (const l of body) await write(l);
    await write(".");
    await expect([250], "message");
    await write("SEND");
    const done = await expect([250, 860, 960], "SEND");
    try { await write("QUIT"); await r.line(Math.min(deadline, Date.now() + 2000)); } catch (_) { /* ignore */ }
    return done;
  } finally {
    try { conn.close(); } catch (_) { /* ignore */ }
  }
}

/**
 * Connect, read the server's greeting and hang up without paging anyone. Proves the host can
 * reach the SNPP server. Returns the greeting line.
 */
export async function probe(connect, { timeoutMs = 10000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  const started = Date.now();
  const conn = await withDeadline(connect(), deadline);
  try {
    const line = await new LineReader(conn).line(deadline);
    if (!line.startsWith("220")) throw new Error(`Unexpected SNPP greeting: ${line}`);
    try { await withDeadline(conn.write(enc.encode("QUIT\r\n")), deadline); } catch (_) { /* ignore */ }
    return `${line} (${Date.now() - started} ms)`;
  } finally {
    try { conn.close(); } catch (_) { /* ignore */ }
  }
}

// ------------------------------------------------------------------ SNPP relay (HTTPS → SNPP)
// When the host running the Edge Function can't open port 444, a small relay (Cloudflare Worker
// or a tiny VM) does the SNPP part. Requests are signed with a shared secret:
//   X-Relay-Time: unix ms   X-Relay-Signature: hex HMAC-SHA256(secret, time + "." + body)
// and are refused if more than 60 s old, so a captured request can't be replayed later.

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(text)));
}

function sameText(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** Relay side: true if the request is signed with the secret and fresh. */
export async function verifyRelay(secret, time, signature, body, now = Date.now(), maxAgeMs = 60000) {
  if (!secret || secret.length < 32) return false;
  const t = Number(time);
  if (!Number.isFinite(t) || Math.abs(now - t) > maxAgeMs) return false;
  return sameText(await hmacHex(secret, `${t}.${body}`), String(signature || "").toLowerCase());
}

/** Edge Function side: page through the relay. Returns the relay's detail text; throws on failure. */
export async function relayPage(url, secret, pagerId, message, { timeoutMs = 30000, fetchFn = fetch } = {}) {
  return relayCall(url, secret, { action: "page", pager_id: pagerId, message: toAscii(message), timeout_ms: timeoutMs - 3000 },
    { timeoutMs, fetchFn });
}

export async function relayProbe(url, secret, { timeoutMs = 15000, fetchFn = fetch } = {}) {
  return relayCall(url, secret, { action: "probe" }, { timeoutMs, fetchFn });
}

async function relayCall(url, secret, payload, { timeoutMs, fetchFn }) {
  const body = JSON.stringify(payload);
  const time = String(Date.now());
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  let res;
  try {
    res = await fetchFn(url, { method: "POST", signal: ctl.signal, body, headers: { "Content-Type": "application/json",
      "X-Relay-Time": time, "X-Relay-Signature": await hmacHex(secret, `${time}.${body}`) } });
  } catch (e) {
    throw new Error(ctl.signal.aborted ? "SNPP relay timed out." : `SNPP relay unreachable: ${e.message}`);
  } finally { clearTimeout(timer); }
  const out = await res.json().catch(() => ({}));
  if (!res.ok || !out.ok) throw new Error(out.error ? `SNPP relay: ${out.error}` : `SNPP relay refused (${res.status})`);
  return `${out.detail} (via relay)`;
}

/** Shared request handler for the relays. connectFn() opens the TCP connection to the SNPP server. */
export async function handleRelay({ secret, time, signature, body, connectFn, now = Date.now() }) {
  if (!(await verifyRelay(secret, time, signature, body, now))) return { status: 401, json: { ok: false, error: "Not signed." } };
  let p;
  try { p = JSON.parse(body); } catch (_) { return { status: 400, json: { ok: false, error: "Bad JSON." } }; }
  try {
    if (p.action === "probe") return { status: 200, json: { ok: true, detail: await probe(connectFn) } };
    if (p.action !== "page") return { status: 400, json: { ok: false, error: "Unknown action." } };
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(String(p.pager_id || ""))) return { status: 400, json: { ok: false, error: "Bad Pager ID." } };
    if (typeof p.message !== "string" || !p.message.trim() || p.message.length > 8000) return { status: 400, json: { ok: false, error: "Bad message." } };
    const ms = Math.min(Math.max(Number(p.timeout_ms) || 25000, 5000), 55000);
    return { status: 200, json: { ok: true, detail: await sendPage(connectFn, p.pager_id, p.message, { timeoutMs: ms }) } };
  } catch (e) {
    return { status: 502, json: { ok: false, error: e.message || String(e) } };
  }
}
