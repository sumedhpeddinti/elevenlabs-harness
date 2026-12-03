# ElevenLabs signup → API key flow

Automates the signup-to-API-key journey on `elevenlabs.io` for testing your own site:

1. Creates a disposable mailbox via **mail.tm**.
2. Opens a real Chrome tab at `https://elevenlabs.io/app/sign-up`.
3. Accepts cookies, fills the temp email + a generated password, and clicks the normal email **Sign up** button (never Google/SSO).
4. If a CAPTCHA appears, waits for you to solve it in the visible browser, then continues automatically once the page shows "We've sent a verification link".
5. Polls the mail.tm inbox, follows the verification link, and signs in (ElevenLabs sometimes asks you to sign in once more after verification).
6. Skips through the onboarding questions (platform selection, profile, etc.) until it reaches the app.
7. Opens **Developers → API Keys**, clicks **Create Key**, enables the endpoint permissions, and confirms **Create Key**.
8. Captures the one-time secret (`sk_...`) before closing the dialog and saves it to `out/api_key.txt` and `out/.env`.

> The CAPTCHA step is manual by design: the script opens a real (headed) Chrome window and waits for you to solve it. Use `HEADLESS=0` (the default).

## Requirements

- Node 18+ (uses built-in `fetch`), Google Chrome installed.
- Internet access to `elevenlabs.io` and `api.mail.tm`.

## Run

```bash
npm install          # installs playwright (uses system Chrome, no browser download)
npm start            # headed Chrome by default
HEADLESS=1 npm start # headless
```

Optional environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `HEADLESS` | `0` | Set `1` for headless Chrome. |
| `SITE_URL` | `https://elevenlabs.io` | Base site URL. |
| `OTP_TIMEOUT_MS` | `180000` | How long to wait for the confirmation email. |
| `REUSE_SESSION` | `0` | `1` = reuse `out/session.json` instead of signing up again. |
| `KEEP_OPEN_SECONDS` | `0` | Leave the browser open after finishing. |

## Creating a key from a different account

Each **fresh run** (without `REUSE_SESSION`) creates a brand-new ElevenLabs account:

- A new disposable mail.tm mailbox is generated, and the script signs up with it.
- A new `out/session.json` is written for that new account.
- To force a new account on the next run, **delete `out/session.json`** (or just don't set `REUSE_SESSION=1`).

`REUSE_SESSION=1` does **not** create a new account; it signs back into the account saved in `out/session.json` and just creates another API key on that same account.

> ElevenLabs may flag repeated free-account signups from the same IP/VPN as "unusual activity" and disable Free Tier access. If that happens, use a different network or a paid account. This is a site-side anti-abuse check, not a bug in the flow.

## Output

- `out/api_key.txt` — the new ElevenLabs API key (`sk_...`).
- `out/.env` — `ELEVENLABS_API_KEY`, `ELEVENLABS_ACCOUNT_EMAIL`, `SOURCE_URL`.
- `out/session.json` — saved browser session for `REUSE_SESSION=1`.
- `shots/` — screenshots of every step (useful when the UI changes).

The temp account's email/password are printed to the console.

## Notes / limitations

- ElevenLabs may use email + password or social login; this flow uses email + password and explicitly avoids the Google/SSO buttons.
- Verification is a **link** now; the script follows it and handles the extra "sign in once more" step.
- Onboarding is completed by skipping optional questions; the API key does not depend on profile details.
- The secret `sk_` key is shown only once, so the script captures it before closing the dialog.
- Endpoint permissions are enabled automatically; a "No Permissions Selected" warning is confirmed if it appears.
- Selectors are live-site dependent; if the UI changes, check the screenshots in `shots/` and adjust `src/index.mjs`.
