# Screen spec: Sign in and biometric unlock

Status: **draft** · Owner: humanizer · Build: mobile agent + feature agent (login) · Test: ui-tester (`test-plan.md` §1)

> **HUMAN AND SECURITY APPROVAL REQUIRED.** This screen is **authentication** (CLAUDE.md, "Human approval required for").
> This spec covers **UX only**: layout, copy, taps, and states. It does **not** decide the mechanism (token type, storage, lifetime,
> lockout thresholds, device binding, shared-device policy). Those go to the security agent and an ADR before build.
> Every number marked `{policy}` is a placeholder for the security decision, not a recommendation to build as-is.

## Purpose
Get a clinician from "phone in pocket" to "working" in one biometric gesture, and lock the app quickly and safely when they put it down. Shared ward phones are common, so the person using the app must always be obvious.

## Personas
Doctor, nurse, front desk, biller, lab tech, admin (all staff). **Not** patients (a patient portal is out of scope for this spec).

## Extends
- `@openmrs/esm-login-app`: username/password and location picker (keep its flows, restyle for phone, make the location step a single tap when possible).
- Capacitor shell (`src/mobile/`, mobile agent): a biometric plugin and secure storage (iOS Keychain / Android Keystore). The plugin choice is in the security ADR.
- `@openmrs/esm-styleguide` logo config (already AgenticMRS via `knowledgebase/sync/generated/frontend/agenticmrs-config.json`).

## Screens and data shown (priority order)

### A. Unlock (returning user, biometric enrolled)
1. Who is signing in: **user display name** + role + current location ("Nurse Priya Example · OPD Block A"), so the user can see it is their account on a shared phone.
2. Biometric prompt opens on its own on launch/resume (OS sheet, no app tap).
3. Visible fallbacks: **"Use password"** (secondary button, bottom) and **"Not you? Switch user"** (ghost link).
4. App logo small at the top (hard zone, read-only).

### B. Sign in (first time on this device, or after fallback)
1. Username field (`TextInput size="lg"`, `autocomplete="username"`, autofocus).
2. Password field (`PasswordInput size="lg"`, `autocomplete="current-password"`, show/hide toggle ≥ 48 dp).
3. **"Sign in"**: primary, full width, in the bottom action bar (moves above the keyboard).
4. "Forgot password?" → shows the text "Ask your clinic admin to reset it." (no self-service reset in this phase).

### C. Choose location (only if the user has more than one location)
- A list of location rows (`RadioTile` list, 64 dp rows). **One tap selects and continues** (no extra "Confirm"). The last-used location is listed first and labelled "Last used". It is not auto-selected.
- Search field only if there are more than 8 locations.

### D. Turn on biometric unlock (once, after the first successful sign-in)
- Title: "Unlock faster next time?"
- Body: "Use your fingerprint or face to unlock AgenticMRS on this phone. Your password still works."
- Buttons: **"Turn on"** (primary), **"Not now"** (secondary). This is a deliberate consent tap [J].
- Hidden when policy disables biometrics (e.g. shared-device mode) or the device has no enrolled biometric.

### E. Locked (after inactivity `{policy}` minutes, or app sent to background for `{policy}`)
- Same as A, plus a line: "Locked for safety. Unlock to continue where you left off."
- **Unsaved form data is kept** (encrypted per the security decision) and restored after unlock. This keeps the copy-guide promise "Nothing you entered is lost".
- The app switcher snapshot shows a blank branded screen, not patient data (handoff: mobile + security).

## Actions

| Action | Where | Control | Result |
|---|---|---|---|
| Unlock with biometric | Auto on open | OS prompt | Home (today's list) or the screen the user was on |
| Use password | Bottom action bar | `Button kind="secondary" size="lg"` | Screen B |
| Switch user | Below the name | `Button kind="ghost"` | Confirm "Sign out Priya Example? Unsaved work on this phone will be discarded." → B |
| Sign in | Bottom action bar | `Button kind="primary" size="lg"` | C or D or home |
| Sign out | More tab → bottom of the list (never in the easy zone) | `Button kind="danger--ghost"` + confirm | B |

## Tap budget (see `docs/journeys/tap-budgets.md` J1)

| Step | Budget | Justification |
|---|---|---|
| Returning unlock | 0 taps + 1 biometric | — |
| Biometric fallback | 2 | Fallback must be explicit |
| First sign-in | 4 | 1 extra tap [J] = consent to biometric enrolment |

## States

| State | What shows | Copy |
|---|---|---|
| Loading (checking session) | Logo + `InlineLoading` under it, no skeleton | "Checking your sign-in…" (only after 300 ms) |
| Biometric failed (1–2 times) | OS handles the retry, app stays on A | "Not recognised. Try again." |
| Biometric failed `{policy}` times | Switch to B automatically, `InlineNotification kind="warning"` | "Fingerprint not recognised. Sign in with your password." |
| Biometric changed on device (new finger/face enrolled) | Treat as not enrolled → B, then D | "Your phone's fingerprint or face settings changed. Sign in with your password to turn unlock back on." |
| Wrong password | Inline error on the password field, username kept | "Username or password is wrong. Try again." (does not say which one) |
| Account locked (`{policy}` attempts) | `InlineNotification kind="error"` | "Too many tries. Your account is locked for {n} minutes, or ask your clinic admin." |
| Empty: user has no locations | Error notification on C | "Your account has no work location. Ask your clinic admin to add one." |
| Error: server unreachable (online) | `InlineNotification kind="error"` + "Try again" | "Can't reach the server. Check the Wi-Fi or mobile data, then try again." |
| Offline, previously signed in on this device | Unlock is allowed **only if** the security policy allows offline unlock; banner shows offline | "Offline. You can see patients saved on this phone. New data syncs when you're back online." |
| Offline, never signed in on this device | B with button disabled and the reason next to it | "You need a connection to sign in the first time on this phone." |
| Permission denied (user has no app privilege) | Full-screen message + "Sign out" | "Your account can't use the mobile app. Ask your clinic admin." |
| Session expired while working | E (Locked) | "You were signed out for safety. Unlock to continue. Nothing you entered is lost." |

## Accessibility
- The biometric prompt is OS-native, so it is accessible by default. Fallback is always reachable by screen reader and keyboard.
- Password field: paste allowed (password managers). `autocomplete` attributes as above (WCAG 3.3.8 Accessible Authentication: no cognitive tests, no CAPTCHA).
- Focus order: name → Use password → Switch user. On B: username → password → Sign in.
- 200% text: name and role wrap. Buttons stack (primary at the bottom).

## Components
Carbon: `TextInput`, `PasswordInput`, `Button`, `RadioTile`/`TileGroup`, `InlineNotification`, `InlineLoading`.
O3: `esm-login-app` (login + location picker), `esm-styleguide` logo. New: biometric gate inside the Capacitor shell (mobile agent).

## Security notes for the security agent (not decided here)
Biometric unlock releases a locally stored credential/token. Decide: what is stored, re-auth interval with password (`{policy}` days),
inactivity lock time, background lock time, offline unlock yes/no and how long, shared-device mode, failed-attempt limits, audit events
(sign-in, unlock, switch user, lockout), and app-switcher snapshot blanking. Track as SEC tags in code when built.

## Implementation notes (TASK-0011, 2026-12-03)
Built: screens **B** (sign in) and **C** (choose location) only, at `${openmrsSpaBase}agenticmrs/login`, on the existing O3
session login (`refetchCurrentUser` with username/password, then `setSessionLocation`). One location → picked automatically
(J1.4). Phones are sent here from the O3 login by `docker/frontend/agenticmrs-phone-redirect.js`. **Not built** (needs the
security ADR): A unlock, D biometric enrolment, E lock on inactivity, lockout copy. Nothing about biometrics is shown.

## L-12: no access to the app (built 2026-12-04, humanizer)
A signed-in user without the configured **existing** O3 privileges (config `access.requiredPrivileges`, default
`["Get Patients"]`, which every phone screen needs; the "System Developer" role always passes) sees a full-screen card instead of the app:
"You don't have access to this app" · "Your account can't open patient records here." · "Ask your clinic admin to add the
access you need, then sign in again." · "Signed in as {name}" · **Sign out** (the only action). This is a display gate only:
nothing is granted or removed, and the server checks every request (SEC-0483). With today's personas, two are gated: the
"Authenticated only" control and the Inventory Dispensing (pharmacist) role. The owner decides whether pharmacists need a phone
screen (DEFERRED).
