// Disposable mailbox helper backed by mail.tm (free, no API key).
const BASE = "https://api.mail.tm";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function request(path, { method = "GET", body = null, token = null, retries = 5 } = {}) {
  for (let attempt = 0; ; attempt++) {
    const headers = {};
    if (body !== null) headers["Content-Type"] = "application/json";
    if (token) headers["Authorization"] = `Bearer ${token}`;

    const res = await fetch(`${BASE}${path}`, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
    });

    let data = null;
    try { data = await res.json(); } catch { /* non-json */ }

    if (res.ok && data) return data;
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      const wait = (attempt + 1) * 3_000;
      console.log(`[mail] ${res.status} on ${path}, retrying in ${wait / 1000}s`);
      await sleep(wait);
      continue;
    }
    const errText = data?.hydra?.description || data?.message || (typeof data === "string" ? data : JSON.stringify(data).slice(0, 200));
    throw new Error(`mail.tm ${method} ${path} -> ${res.status}: ${errText}`);
  }
}

function randomString(len = 10) {
  let s = "";
  const chars = "abcdefghijkmnpqrstuvwxyz0123456789";
  for (let i = 0; i < len; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

/** Create a fresh mailbox via mail.tm.
 *  Returns { address, password, token, ... }. */
export async function createMailbox() {
  const domains = await request("/domains?page=1");
  const list = domains["hydra:member"] || domains;
  if (!Array.isArray(list) || !list.length) throw new Error("mail.tm: no domains available");
  const active = list.filter((d) => d.isActive !== false);
  const chosen = (active.length ? active : list)[0];
  const domain = chosen.domain;
  const address = `${randomString(12)}@${domain}`;
  const password = `Tmp!${randomString(16)}`;

  await request("/accounts", { method: "POST", body: { address, password } });
  const auth = await request("/token", { method: "POST", body: { address, password } });

  const token = auth.token;
  return {
    address,
    password,
    token,
    /** List inbox messages. */
    async messages() {
      const res = await request(`/messages?page=1`, { token });
      return res["hydra:member"] || [];
    },
    /** Full message with text/html bodies. */
    async message(id) {
      return request(`/messages/${id}`, { token });
    },
  };
}

/** Pull candidate action links (confirmation/verification) out of an email. */
export function extractLinks(...bodies) {
  const raw = bodies.filter(Boolean).join("\n");
  const urls = raw.match(/https?:\/\/[^\s"'<>\])]+/g) || [];
  const cleaned = urls.map((u) => u.replace(/[.,;:)]+$/, ""));
  const ignore = /unsubscribe|privacy|terms|mailto|facebook|twitter|instagram|linkedin|cookie/i;
  const action = /verif|confirm|activate|token|signup|sign-up|auth|callback|login/i;
  const candidates = cleaned.filter((u) => !ignore.test(u));
  candidates.sort((a, b) => (action.test(b) ? 1 : 0) - (action.test(a) ? 1 : 0));
  return [...new Set(candidates)];
}

/** Extract a verification code from an email body. */
export function extractOtp(text) {
  if (!text) return null;
  const near = text.match(/(?:verification|confirm|otp|one[- ]time|code)[^0-9]{0,40}(\d{4,8})/i);
  if (near) return near[1];
  const six = text.match(/\b(\d{6})\b/);
  if (six) return six[1];
  const any = text.match(/\b(\d{4,8})\b/);
  if (any && !/^20[2-3]\d$/.test(any[1])) return any[1];
  return null;
}

/**
 * Poll the mailbox until an email arrives.
 * Returns { subject, from, text, html, otp, links }.
 */
export async function waitForEmail(mailbox, { timeoutMs = 180_000, intervalMs = 8000, subjectFilter = null, log = console.log } = {}) {
  const started = Date.now();
  const seen = new Set();

  while (Date.now() - started < timeoutMs) {
    let messages;
    try {
      messages = await mailbox.messages();
    } catch (err) {
      log(`[mail] inbox check failed, retrying: ${err.message}`);
      await sleep(intervalMs);
      continue;
    }
    if (!Array.isArray(messages)) {
      await sleep(intervalMs);
      continue;
    }
    for (const m of messages) {
      if (seen.has(m.id)) continue;
      const subject = m.subject ?? "";
      const from = m.from?.address ?? "";
      if (subjectFilter && !subjectFilter.test(subject)) continue;

      const full = await mailbox.message(m.id);
      const asText = (v) => (Array.isArray(v) ? v.join("\n") : (typeof v === "string" ? v : ""));
      const text = asText(full.text);
      const html = asText(full.html);
      const otp = extractOtp(text) ?? extractOtp(html.replace(/<[^>]+>/g, " "));
      const links = extractLinks(text, html);
      seen.add(m.id);

      const age = Math.round((Date.now() - started) / 1000);
      log(`[mail] ${age}s: "${subject}" from ${from}` + (otp ? ` -> code ${otp}` : "") + (links.length ? ` -> ${links.length} links` : ""));
      return { subject, from, text, html, otp, links };
    }
    await sleep(intervalMs);
  }
  throw new Error(`Timed out after ${timeoutMs / 1000}s waiting for email`);
}