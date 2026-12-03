// Full onboarding workflow for ElevenLabs:
//   temp mailbox -> signup (email/password) -> email verification -> sign in
//   -> /app/api/api-keys -> create API key -> save it
//
// Run: npm start
// Reuse the last logged-in browser session: REUSE_SESSION=1 npm start
import { chromium } from "playwright";
import { createMailbox, waitForEmail } from "./mail.mjs";
import fs from "node:fs/promises";
import path from "node:path";

const CONFIG = {
  base: process.env.SITE_URL || "https://elevenlabs.io",
  // Headed only: the CAPTCHA must be solved in a visible browser.
  headless: false,
  reuseSession: process.env.REUSE_SESSION === "1",
  manualSignup: process.env.MANUAL_SIGNUP === "1",
  shotsDir: "shots",
  outDir: "out",
  otpTimeoutMs: Number(process.env.OTP_TIMEOUT_MS || 180_000),
  keepOpenSeconds: Number(process.env.KEEP_OPEN_SECONDS || 0),
};

const log = (...a) => console.log("[flow]", ...a);
let browser;
let page;
let shotIndex = 0;

const bodyText = async () => (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ");

async function shot(name) {
  try {
    const file = path.join(CONFIG.shotsDir, `${String(++shotIndex).padStart(2, "0")}-${name}.png`);
    await page.screenshot({ path: file, fullPage: true });
    log(`screenshot ${file}`);
  } catch { /* ignore */ }
}

async function gotoWithRetry(url, attempts = 3) {
  for (let i = 0; i < attempts; i++) {
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
      return;
    } catch (err) {
      log(`navigation failed (attempt ${i + 1}/${attempts}): ${err.message.split("\n")[0]}`);
      if (i === attempts - 1) throw err;
      await page.waitForTimeout(2500);
    }
  }
}

async function waitForAnyText(texts, timeout = 15_000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const body = (await bodyText()).toLowerCase();
    if (texts.some((t) => body.includes(t.toLowerCase()))) return true;
    await page.waitForTimeout(400);
  }
  return false;
}

async function clickByText(patterns, { timeout = 4000 } = {}) {
  const candidates = page.locator('button:visible, a:visible, [role="button"]:visible');
  const count = await candidates.count();
  for (const pattern of patterns) {
    for (let i = 0; i < count; i++) {
      const el = candidates.nth(i);
      try {
        const text = (await el.innerText({ timeout: 1000 })) || "";
        if (!pattern.test(text)) continue;
        if (!(await el.isEnabled())) continue;
        await el.click({ timeout });
        log(`clicked "${text.trim().replace(/\s+/g, " ").slice(0, 50)}" (${pattern})`);
        return true;
      } catch { /* element changed under us; keep looking */ }
    }
  }
  return false;
}

async function dismissDialogs() {
  // Only dismiss cookie/consent banners, not form submit buttons.
  await clickByText([/accept (all )?cookies/i, /accept all/i, /i agree/i, /got it/i], { timeout: 2000 });
}

async function fillOtp(code) {
  const single = page.locator(
    'input[autocomplete="one-time-code"], input[inputmode="numeric"], input[name*="code" i], input[id*="otp" i], input[placeholder*="code" i]'
  ).first();
  if (await single.count()) {
    await single.fill(code);
    log("entered OTP into single input");
  } else {
    const boxes = page.locator('input[maxlength="1"]');
    const count = await boxes.count();
    if (!count) throw new Error("could not find OTP input fields on the page");
    for (let i = 0; i < count && i < code.length; i++) {
      await boxes.nth(i).fill(code[i]);
    }
    log(`entered OTP into ${Math.min(count, code.length)} boxes`);
  }
  await clickByText([/^verify$|^confirm$|^submit$|^continue$|^sign in$/i], { timeout: 2000 });
  await page.waitForTimeout(2500);
}

async function checkAllCheckboxes() {
  const allCbCount = await page.locator('input[type="checkbox"]').count();
  for (let i = 0; i < allCbCount; i++) {
    try {
      const cb = page.locator('input[type="checkbox"]').nth(i);
      if (await cb.isEnabled() && !(await cb.isChecked())) {
        await cb.check({ timeout: 2000, force: true });
        log("checked terms checkbox");
      }
    } catch { /* keep looking */ }
  }
  const roleCbCount = await page.locator('[role="checkbox"]:visible').count();
  for (let i = 0; i < roleCbCount; i++) {
    try {
      const cb = page.locator('[role="checkbox"]:visible').nth(i);
      if ((await cb.getAttribute("aria-checked")) !== "true") {
        await cb.click({ timeout: 2000 });
        log("checked role=checkbox");
      }
    } catch { /* keep looking */ }
  }
}

async function clickSignUpButton() {
  await page.waitForTimeout(3000);
  const diag = await page.locator("button:visible, a:visible, [role='button']:visible").evaluateAll((els) =>
    els.map((e) => ({
      text: (e.innerText || "").trim().replace(/\s+/g, " "),
      tag: e.tagName,
      type: e.type,
      class: e.className,
      disabled: e.disabled
    }))
  );
  log("visible buttons before signup click:", JSON.stringify(diag, null, 2));
  const candidates = page.locator("button:visible, a:visible, [role='button']:visible");
  const count = await candidates.count();
  // Prefer the primary submit button (type=submit, dark) over any other "Sign up" control.
  const matches = [];
  for (let i = 0; i < count; i++) {
    const el = candidates.nth(i);
    try {
      const text = (await el.innerText({ timeout: 1000 })) || "";
      const trimmed = text.trim().replace(/\s+/g, " ");
      if (!/^sign up$/i.test(trimmed)) continue;
      if (/with|google|sso/i.test(trimmed)) continue;
      if (!(await el.isEnabled())) continue;
      const type = await el.evaluate((e) => e.type || "");
      matches.push({ el, type, isSubmit: type === "submit" });
    } catch { /* keep looking */ }
  }
  matches.sort((a, b) => (b.isSubmit ? 1 : 0) - (a.isSubmit ? 1 : 0));
  for (const m of matches) {
    try {
      const html = await m.el.evaluate(e => e.outerHTML);
      log(`TARGET button HTML: ${html}`);
      await m.el.click({ timeout: 10000 });
      log(`clicked "Sign up" (exact match, submit=${m.isSubmit})`);
      return true;
    } catch { /* keep looking */ }
  }
  return false;
}

async function clickSignInButton() {
  await page.waitForTimeout(3000);
  const diag = await page.locator("button:visible, a:visible, [role='button']:visible").evaluateAll((els) =>
    els.map((e) => (e.innerText || "").trim().replace(/\s+/g, " "))
  );
  log("visible buttons before signin click:", JSON.stringify(diag));
  const candidates = page.locator("button:visible, a:visible, [role='button']:visible");
  const count = await candidates.count();
  const matches = [];
  for (let i = 0; i < count; i++) {
    const el = candidates.nth(i);
    try {
      const text = (await el.innerText({ timeout: 1000 })) || "";
      const trimmed = text.trim().replace(/\s+/g, " ");
      if (!/^sign in$/i.test(trimmed)) continue;
      if (/with|google|sso/i.test(trimmed)) continue;
      if (!(await el.isEnabled())) continue;
      const type = await el.evaluate((e) => e.type || "");
      matches.push({ el, isSubmit: type === "submit" });
    } catch { /* keep looking */ }
  }
  matches.sort((a, b) => (b.isSubmit ? 1 : 0) - (a.isSubmit ? 1 : 0));
  for (const m of matches) {
    try {
      await m.el.click({ timeout: 10000 });
      log(`clicked "Sign in" (exact match, submit=${m.isSubmit})`);
      return true;
    } catch { /* keep looking */ }
  }
  return false;
}

async function navigateAwayFromSignUp() {
  let submitted = false;
  try {
    log("NAV: waiting for URL change");
    await page.waitForURL((u) => !u.toString().includes("/app/sign-up"), { timeout: 10_000 });
    submitted = true;
    log("navigated away from sign-up to:", page.url());
  } catch (e) {
    log("NAV: no url change:", e.message.split("\n")[0]);
    const body = await bodyText().catch(() => "");
    if (/verify your email|check your email|verification link|sent a verification|confirmation link|account already exists/i.test(body)) {
      submitted = true;
      log("signup submitted (email verification required or account exists)");
    } else {
      // may need manual action (captcha)
    }
  }
  if (!submitted) {
    log("==============================================");
    log("MANUAL ACTION REQUIRED:");
    log("  ElevenLabs is showing a CAPTCHA / blocking auto-signup.");
    log("  Please complete the signup manually in this browser:");
    log("    1. Finish the CAPTCHA and submit the form.");
    log("    2. Verify your email (check your mail.tm inbox).");
    log("    3. Sign in with the same credentials.");
    log("  Once you're logged in (URL leaves /app/sign-up), this script will continue.");
    log("==============================================");
    const deadline = Date.now() + 600_000;
    let lastLog = 0;
    while (Date.now() < deadline) {
      try {
        const url = page.url();
        const body = await bodyText();
        if ((!url.includes("/app/sign-up") && !url.includes("/app/sign-in") && !url.includes("/login"))
            || /verify your email|check your email|verification link|sent a verification|confirmation link|account already exists/i.test(body)) {
          submitted = true;
          log("manual signup complete, URL is now:", url);
          break;
        }
        await page.waitForTimeout(3000);
        const elapsed = Math.round((Date.now() - (deadline - 600_000)) / 1000);
        if (elapsed - lastLog >= 30) {
          lastLog = elapsed;
          log(`still waiting for CAPTCHA solve... ${elapsed}s (up to 600s)`);
        }
      } catch (err) {
        log("page closed/crashed:", err.message.split("\n")[0]);
        break;
      }
    }
    if (!submitted) {
      throw new Error("timed out waiting for manual signup to complete");
    }
  }
}

/** Navigate directly to the API Keys page. */
async function completeElevenLabsOnboarding() {
  if (!page.url().includes("/onboarding")) return;
  log("completing platform onboarding");
  // Loop through all onboarding steps (platform selection, profile, etc.)
  // until we leave /onboarding or reach the API keys page.
  const deadline = Date.now() + 300_000;
  let steps = 0;
  while (Date.now() < deadline && page.url().includes("/onboarding")) {
    steps++;
    log("onboarding step", steps, "URL:", page.url());
    await page.waitForTimeout(2000);
    await dismissDialogs();

    // Select a platform card if present and none selected (click first).
    const platformCards = page.locator('button:visible, [role="button"]:visible, a:visible').filter({ hasText: /ElevenCreative|ElevenAgents/i });
    if (await platformCards.count()) {
      try { await platformCards.first().click({ timeout: 3000 }); log("selected platform"); } catch { /* already selected */ }
      await page.waitForTimeout(800);
    }

    // Check the age confirmation checkbox if present.
    await checkAllCheckboxes();

    // Click Continue / Next / Submit / Done.
    if (!(await clickByText([/^continue$/i, /^next$/i, /^submit$/i, /^done$/i, /^finish$/i, /^get started$/i, /^skip$/i, /^skip for now$/i], { timeout: 5000 }))) {
      // Maybe a sign-in is required mid-onboarding.
      if (page.url().includes("/app/sign-in") || page.url().includes("/login")) {
        log("mid-onboarding sign-in required");
        try {
          if (mailbox?.address) await page.locator('input[type="email"], input#email').first().fill(mailbox.address);
          if (mailbox?.password) await page.locator('input[type="password"], input#password').first().fill(mailbox.password);
        } catch { /* ignore */ }
        await checkAllCheckboxes();
        await dismissDialogs();
        if (!(await clickSignInButton())) {
          await clickByText([/^continue$/i, /^verify$/i, /^submit$/i], { timeout: 5000 });
        }
        await page.waitForTimeout(5000);
        continue;
      }
      log("no continue button found; waiting");
      await page.waitForTimeout(3000);
      continue;
    }
    await page.waitForTimeout(4000);
    log("after continue, URL:", page.url());
  }
  log("onboarding complete, URL:", page.url());
}

async function openProfileApiKeys() {
  await completeElevenLabsOnboarding();
  const url = new URL("/app/api/api-keys", CONFIG.base).href;
  log("opening API keys page:", url);
  await gotoWithRetry(url);
  await page.waitForTimeout(4000);
  await shot("api-keys-page");
  log("api keys URL:", page.url());
  log("api keys text:", (await bodyText()).slice(0, 800));

  const buttons = await page.locator("button:visible, a:visible").evaluateAll((els) =>
    els.map((e) => (e.innerText || "").trim().replace(/\s+/g, " ").slice(0, 50)).filter(Boolean)
  );
  log("buttons on api keys page:", JSON.stringify([...new Set(buttons)].slice(0, 50)));
}

/** Create an API key from /app/api/api-keys. */
async function claimKey() {
  let loaded = await waitForAnyText(["api key", "create"], 30_000);
  if (!loaded) {
    log("API keys section still loading; reloading");
    await page.reload({ waitUntil: "domcontentloaded", timeout: 45_000 });
    loaded = await waitForAnyText(["api key", "create"], 30_000);
  }
  if (!loaded) throw new Error("API keys section never finished loading");

  await clickByText([/^create key$/i, /^add api key$/i, /^create api key$/i, /^generate api key$/i, /^add key$/i, /create key/i], { timeout: 5000 });
  // Wait for a dialog/modal to actually open.
  let dialogOpened = false;
  for (let i = 0; i < 20; i++) {
    const hasDialog = await page.locator('dialog, [role="dialog"], [role="alertdialog"]').count();
    const hasNameInput = await page.locator('input[placeholder*="name" i], input[name*="name" i], input[id*="name" i], input[placeholder*="key" i]').count();
    if (hasDialog || hasNameInput) { dialogOpened = true; break; }
    await page.waitForTimeout(500);
  }
  log("dialog opened:", dialogOpened);
  await shot("create-key-dialog");
  if (!dialogOpened) {
    // Maybe the dialog didn't open; dump buttons.
    const btns = await page.locator('button:visible').evaluateAll((els) => els.map((e) => (e.innerText||"").trim()).filter(Boolean));
    log("buttons after create click:", JSON.stringify(btns));
    await shot("create-key-dialog-missing");
    throw new Error("create-key dialog did not open");
  }

  const nameInput = page.locator('input[placeholder*="name" i], input[name*="name" i], input[id*="name" i], input[placeholder*="key" i]').first();
  if (await nameInput.count()) {
    await nameInput.fill(`auto-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  }

  const dialog = page.locator('dialog, [role="dialog"], [role="alertdialog"]').first();
  const scope = (await dialog.count()) ? dialog : page;

  // Enable all endpoint permissions. Each row is a segmented control of
  // role="tab" buttons: "No Access", "Access" (or "No Access", "Read", "Write").
  // Clicking "Access"/"Write" selects the maximum permission for that row.
  const tabs = scope.locator('button[role="tab"]');
  const tabCount = await tabs.count();
  let enabled = 0;
  for (let i = 0; i < tabCount; i++) {
    const el = tabs.nth(i);
    try {
      const txt = (await el.innerText({ timeout: 1000 })).trim();
      if (!/^(access|write|full access)$/i.test(txt)) continue;
      const selected = await el.getAttribute("aria-selected");
      if (selected === "true") continue;
      await el.click({ timeout: 2500 });
      enabled++;
      await page.waitForTimeout(120);
    } catch { /* keep going */ }
  }
  log("enabled permissions on", enabled, "controls (of", tabCount, "tabs)");
  await shot("key-permissions-enabled");

  // Click the dialog's submit button (not the background "Create Key").
  let submitted = false;
  if (await dialog.count()) {
    const dlgBtns = dialog.locator('button:visible').filter({ hasText: /^create key$/i });
    if (await dlgBtns.count()) {
      await dlgBtns.last().click({ timeout: 5000 });
      log("clicked dialog Create Key");
      submitted = true;
    }
  }
  if (!submitted) {
    await clickByText([/^create key$/i, /^create$/i, /^generate$/i, /^confirm$/i], { timeout: 5000 });
  }

  // Handle the "No Permissions Selected" confirmation modal.
  if (await waitForAnyText(["no permissions selected"], 3000) && /no permissions selected/i.test(await bodyText())) {
    log("confirming no-permissions warning");
    const warn = page.locator('[role="alertdialog"], [role="dialog"]').filter({ hasText: /no permissions selected/i }).first();
    if (await warn.count()) {
      await warn.getByRole("button", { name: /^create key$/i }).last().click({ timeout: 5000 }).catch(() => {});
    } else {
      await clickByText([/^create key$/i], { timeout: 5000 });
    }
    await page.waitForTimeout(2000);
  }

  if (!(await waitForAnyText(["sk_", "copy", "only shown once", "this is the only time", "created"], 15_000))) {
    await shot("key-not-shown");
    log("after create:", (await bodyText()).slice(0, 500));
    throw new Error("key was created but the secret dialog did not appear");
  }
  await shot("key-created");
  log("key dialog:", (await bodyText()).slice(0, 500));
}

/** Pull the ElevenLabs API key out of inputs, code blocks, page text or clipboard. */
async function extractKey() {
  const keyish = /(?:^|[^A-Za-z0-9])(sk_[A-Za-z0-9]{20,})/;

  for (const v of await page.locator("input").evaluateAll((els) => els.map((e) => e.value))) {
    const m = v && v.match(keyish);
    if (m) return m[1];
  }

  const body = await bodyText();
  const fromText = body.match(keyish);
  if (fromText) return fromText[1];

  const generic = (body.match(/\b[A-Za-z0-9_\-.]{28,}\b/g) || []).filter(
    (t) => /[A-Za-z]/.test(t) && /\d/.test(t) && !/^https?/i.test(t)
  );
  if (generic.length) {
    log("no sk_ prefixed key found; using the first long token-like string");
    return generic[0];
  }

  try {
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    const m = copied && (copied.match(keyish) || [copied]);
    if (m) return m[1];
  } catch { /* clipboard not permitted */ }

  return null;
}

async function saveKeyAndExit(mailbox) {
  const key = await extractKey();
  if (!key) {
    await shot("key-not-found");
    await fs.writeFile(path.join(CONFIG.outDir, "api-board.txt"), await page.locator("body").innerText());
    throw new Error("could not find the API key on the page (page text saved to out/api-board.txt)");
  }

  await fs.writeFile(path.join(CONFIG.outDir, "api_key.txt"), key + "\n");
  await fs.writeFile(
    path.join(CONFIG.outDir, ".env"),
    `ELEVENLABS_API_KEY=${key}\nELEVENLABS_ACCOUNT_EMAIL=${mailbox?.address ?? ""}\nSOURCE_URL=${page.url()}\n`
  );

  log("==============================================");
  log("ELEVENLABS API KEY:", key.slice(0, 6) + "…" + key.slice(-4), `(${key.length} chars)`);
  log("saved to out/api_key.txt and out/.env");
  if (mailbox) log("account:", mailbox.address, "| password:", mailbox.password);
  log("==============================================");

  if (CONFIG.keepOpenSeconds > 0) {
    log(`leaving browser open for ${CONFIG.keepOpenSeconds}s`);
    await page.waitForTimeout(CONFIG.keepOpenSeconds * 1000);
  }
}

async function main() {
  await fs.mkdir(CONFIG.shotsDir, { recursive: true });
  await fs.mkdir(CONFIG.outDir, { recursive: true });

  const statePath = path.join(CONFIG.outDir, "session.json");
  const haveState = CONFIG.reuseSession && (await fs.stat(statePath).catch(() => null));

  let mailbox = null;
  if (!haveState) {
    log("creating temp mailbox...");
    mailbox = await createMailbox();
    log("mailbox:", mailbox.address);
  } else {
    log("reusing saved session", statePath);
  }

  if (process.env.HEADLESS === "1") {
    log("HEADLESS=1 ignored — the CAPTCHA needs a visible browser; launching headed.");
  }
  browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({
    viewport: { width: 1366, height: 900 },
    storageState: haveState ? statePath : undefined,
    permissions: ["clipboard-read", "clipboard-write"],
  });
  page = await context.newPage();
  page.setDefaultTimeout(12_000);

  log("opening", CONFIG.base + "/app/sign-up");
  await page.goto(CONFIG.base + "/app/sign-up", { waitUntil: "domcontentloaded", timeout: 45_000 });
  await page.waitForTimeout(1500);
  await shot("signup-page");

  await dismissDialogs();

  if (haveState) {
    await page.waitForTimeout(3000);
    await shot("session-reused");
    log("session URL:", page.url());
    await openProfileApiKeys();
    await claimKey();
    await saveKeyAndExit(mailbox);
    return;
  }

  // Fill signup form: email + password (NOT Google).
  await page.waitForSelector('input[type="email"], input#email, input[name="email"]', { timeout: 25_000 });
  await page.locator('input[type="email"], input#email, input[name="email"]').first().fill(mailbox.address);
  const pw = page.locator('input[type="password"], input#password, input[name="password"]').first();
  await pw.fill(mailbox.password);
  await shot("signup-filled");
  log("filled signup form (email + password)");

  // Wait for buttons to fully load/hydrate before clicking anything.
  await page.waitForTimeout(3000);

  await checkAllCheckboxes();
  await page.waitForTimeout(500);
  await dismissDialogs();

  // Terms/checkboxes are handled by checkAllCheckboxes above.
  // (Removed risky empty-text button click: it could hit the password
  //  show/hide toggle or other controls.)

  await clickSignUpButton();
  await navigateAwayFromSignUp();
  await dismissDialogs();

  const afterSignupUrl = page.url();
  const loggedInAlready = !afterSignupUrl.includes("/app/sign-up")
    && !afterSignupUrl.includes("/app/sign-in")
    && !afterSignupUrl.includes("/login");

  if (loggedInAlready) {
    await shot("after-signup");
    log("after manual signup, logged in:", afterSignupUrl);
  } else {
    await waitForAnyText(["welcome", "dashboard", "voice lab", "verify your email", "verify your email for"], 30_000);
    await page.waitForTimeout(800);
    await shot("after-signup");
    log("after signup:", (await bodyText()).slice(0, 400));

    // If an account already exists with this email, ElevenLabs shows that message.
    // Fall back to signing in instead.
    const body = await bodyText();
    if (/account already exists/i.test(body) || page.url().includes("/app/sign-in") || page.url().includes("/login")) {
      log("switching to sign-in flow");
      if (!page.url().includes("/app/sign-in") && !page.url().includes("/login")) {
        await clickSignInButton();
        await page.waitForTimeout(2000);
      }
      // Fill credentials and sign in.
      await page.locator('input[type="email"], input#email').first().fill(mailbox.address);
      await page.locator('input[type="password"], input#password').first().fill(mailbox.password);
      await checkAllCheckboxes();
      await dismissDialogs();
      await clickSignInButton();
      await page.waitForTimeout(5000);
      await shot("after-login");
    } else {
      // ElevenLabs sends a confirmation email; follow the verification link.
      const email = await waitForEmail(mailbox, { timeoutMs: Math.min(CONFIG.otpTimeoutMs, 120_000), log }).catch(() => {
        log("no confirmation email within 120s; proceeding assuming direct login");
        return null;
      });

      if (email) {
        log("email subject:", email.subject);
        const link = email.links.find((u) => /verif|confirm|activate|token|auth|signup|sign-up/i.test(u)) || email.links[0];
        if (link) {
          log("following confirmation link:", link);
          await gotoWithRetry(link);
          await page.waitForTimeout(3000);
          await shot("after-confirm-link");
          log("after confirm link URL:", page.url());

          if (await page.locator('input[type="password"]').count()) {
            log("sign-in form shown; logging in");
            await page.locator('input[type="email"], input#email').first().fill(mailbox.address);
            await page.locator('input[type="password"], input#password').first().fill(mailbox.password);
            await checkAllCheckboxes();
            await dismissDialogs();
            await clickSignInButton();
            await page.waitForTimeout(5000);
            await shot("after-login");
          }
        } else if (email.otp) {
          log("no link found; entering code", email.otp);
          await fillOtp(email.otp);
        }
      }
    }
  }

  await page.waitForTimeout(2500);
  await shot("post-auth");
  log("after auth:", (await bodyText()).slice(0, 300), "| URL:", page.url());

  // ElevenLabs sometimes requires signing in again after email verification
  // ("Almost there! Please sign in once more..."). Handle that loop.
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!(page.url().includes("/app/sign-up") || page.url().includes("/app/sign-in") || page.url().includes("/login"))) break;
    await dismissDialogs();
    await page.waitForTimeout(1500);
    const body = await bodyText();
    if (!/almost there|email verification|verify your email|sign in/i.test(body)) break;
    log("re-sign-in attempt", attempt + 1);
    try {
      await page.locator('input[type="email"], input#email').first().fill(mailbox.address);
      await page.locator('input[type="password"], input#password').first().fill(mailbox.password);
    } catch { /* fields may not exist */ }
    await checkAllCheckboxes();
    await dismissDialogs();
    if (!(await clickSignInButton())) {
      log("no exact Sign in button; trying Continue/Verify/Submit");
      if (!(await clickByText([/^continue$/i, /^verify$/i, /^submit$/i], { timeout: 5000 }))) {
        log("no submit button found; stopping re-sign-in retries");
        break;
      }
    }
    await page.waitForTimeout(5000);
    await shot(`post-auth-retry-${attempt + 1}`);
    log("after re-sign-in:", (await bodyText()).slice(0, 200), "| URL:", page.url());
  }

  if (page.url().includes("/app/sign-up") || page.url().includes("/app/sign-in") || page.url().includes("/login")) {
    await dismissDialogs();
    await page.waitForTimeout(2000);
    if (page.url().includes("/app/sign-up") || page.url().includes("/app/sign-in") || page.url().includes("/login")) {
      await shot("still-on-signup");
      throw new Error("still on the sign-up/sign-in page after authentication");
    }
  }
  log("logged in, URL:", page.url());

  await context.storageState({ path: statePath });
  log("saved session to", statePath);

  await openProfileApiKeys();
  await claimKey();
  await saveKeyAndExit(mailbox);
}

main()
  .catch(async (err) => {
    console.error("[flow] FAILED:", err.message);
    await shot("failure-state");
    process.exitCode = 1;
  })
  .finally(async () => {
    if (browser) await browser.close().catch(() => {});
  });
