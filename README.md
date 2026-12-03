# ElevenLabs signup → API key harness

Automates the full signup-to-API-key journey on `elevenlabs.io` for onboarding/testing your own site:

- creates a disposable **mail.tm** mailbox,
- signs up with the normal email form (never Google/SSO),
- waits for **you** to solve any CAPTCHA in the visible browser,
- follows the email verification link and signs in,
- skips through ElevenLabs onboarding,
- opens **Developers → API Keys** and creates a key with endpoint permissions enabled,
- saves the one-time `sk_...` secret.

> **Headed only — do not run headless.** The CAPTCHA must be solved manually, so the browser has to stay visible. Running with `HEADLESS=1` cannot clear the CAPTCHA and will time out.

## What it does, step by step

1. **New mailbox** — creates a fresh account on mail.tm and prints the address/password.
2. **Open signup** — launches Chromium and opens `https://elevenlabs.io/app/sign-up`.
3. **Accept cookies** — dismisses the cookie banner only.
4. **Fill the form** — enters the temp email + a generated strong password, ticks the terms checkbox, and clicks the black **Sign up** button (explicitly ignoring “Sign up with Google/SSO”).
5. **CAPTCHA** — if ElevenLabs shows a challenge, the script waits up to **10 minutes** for you to solve and submit it in the visible browser. It logs `still waiting for CAPTCHA solve...` every 30s. Once the page says *“We've sent a verification link”*, it continues automatically.
6. **Email verification** — polls the mail.tm inbox, opens the “Verify your email for ElevenLabs” link, and signs in.
7. **Second sign-in** — ElevenLabs sometimes shows *“Almost there! Please sign in once more…”*; the script fills the credentials again and submits.
8. **Onboarding** — selects the platform (ElevenCreative) and clicks **Continue**, then clicks **Skip/Continue** through the profile questions until the app loads.
9. **API keys page** — opens `https://elevenlabs.io/app/developers/api-keys`.
10. **Create key** — clicks **Create Key**, names the key, and enables **all endpoint permissions** (clicks every `Access`/`Write` option in the dialog).
11. **Capture secret** — clicks **Create Key** (confirming the “No Permissions Selected” warning if it appears), reads the one-time `sk_...` key, and saves it.
12. **Save output** — writes `out/api_key.txt` and `out/.env`.

## Requirements

- Node 18+ (uses built-in `fetch`).
- Playwright's Chromium browser. `npm install` installs the package; run `npx playwright install chromium` once if the browser is missing.
- Internet access to `elevenlabs.io` and `api.mail.tm`.

## How to use

```bash
# 1. Install
npm install
npx playwright install chromium   # only needed the first time

# 2. Run — a visible browser opens; solve the CAPTCHA there
npm start
```

When the run finishes, the key is printed and written to `out/`.

> Always run headed (`npm start`). The browser window must stay visible so you can solve the CAPTCHA; the script waits, then continues automatically.

### Reuse an existing account (skip signup)

```bash
REUSE_SESSION=1 npm start
```

This signs back into the account saved in `out/session.json` and creates another API key on that same account. It does **not** create a new account.

### Force a brand-new account

Delete the saved session and run again:

```bash
rm -f out/session.json
npm start
```

### Options

| Variable | Default | Meaning |
| --- | --- | --- |
| `HEADLESS` | — | **Ignored.** The script always launches headed so you can solve the CAPTCHA. |
| `SITE_URL` | `https://elevenlabs.io` | Base site URL. |
| `OTP_TIMEOUT_MS` | `180000` | How long to wait for the verification email. |
| `REUSE_SESSION` | `0` | `1` = reuse `out/session.json` instead of signing up again. |
| `KEEP_OPEN_SECONDS` | `0` | Leave the browser open after finishing. |

## Output

- `out/api_key.txt` — the new ElevenLabs API key (`sk_...`).
- `out/.env` — `ELEVENLABS_API_KEY`, `ELEVENLABS_ACCOUNT_EMAIL`, `SOURCE_URL`.
- `out/session.json` — saved browser session for `REUSE_SESSION=1`.
- `shots/` — screenshots of every step (useful when the UI changes).
- Console — the temp account email/password.

`out/`, `shots/`, and `node_modules/` are git-ignored, so secrets and screenshots are never committed.

## Notes / limitations

- The CAPTCHA is manual by design; the script waits and continues once you solve it.
- Signup uses email + password and explicitly avoids the Google/SSO buttons.
- Verification is a link; the script follows it and handles the extra “sign in once more” step.
- Onboarding is completed by skipping optional questions; the API key does not depend on profile details.
- Endpoint permissions are enabled automatically; the “No Permissions Selected” warning is confirmed if it appears.
- The `sk_` key is shown only once, so the script captures it before closing the dialog.
- ElevenLabs may flag repeated free signups from the same IP/VPN as “unusual activity” and disable Free Tier access. That is a site-side anti-abuse check, not a bug in the harness.
- Selectors are live-site dependent; if the UI changes, check the screenshots in `shots/` and adjust `src/index.mjs`.

## Verify a key

```bash
KEY=$(cat out/api_key.txt)
curl -s -o /dev/null -w "%{http_code}\n" -H "xi-api-key: $KEY" https://api.elevenlabs.io/v1/user
# 200 = valid key
```
