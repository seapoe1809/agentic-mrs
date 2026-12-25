# Screen spec: Set a new password (first sign-in, TASK-0088)

Status: **live since cycle 10 (bundle `803808e5aa27`); refusal-text fix 2026-12-25 built, jest only, not deployed** · Owner: humanizer · Build: humanizer (phone) · Test: ui-tester

> Authentication UX only (CLAUDE.md: authentication needs human approval). This screen does not change how passwords are checked,
> stored or forced. Core decides the rules and does the change. Enforcement on the server is open (SEC-1890, below).

## Purpose
A new staff member signs in with the temporary password the credentialer gave them (credentialing.md §8). Before they see anything
else, they choose their own password. This is the industry norm: NIST SP 800-63B §5.1.1.2 says to change a password that was set by
someone else, and OWASP ASVS V2.1 / V2.5 asks for a forced change of an initial or temporary password. It is also what core does on
the legacy pages (`forcePassword` user property, legacyui `ForcePasswordChangeFilter`).

## Persona
Every staff persona on their first sign-in (doctor, nurse, midlevel, pharmacist, lab tech, clerk, credentialer). It also covers any
login an administrator has marked "change password at next login" in core.

## When it shows
- Signed in, and the session user's `userProperties.forcePassword` is `"true"` (core constant
  `OpenmrsConstants.USER_PROPERTY_CHANGE_PASSWORD`). The session's own user representation carries `userProperties`. Check:
  `needsPasswordChange` in `src/resources/password.resource.ts`.
- It is drawn by `AccessGate` (`src/shell/access-gate.component.tsx`) **in place of the whole app**: no tab bar, no assistant, no
  chart, no "no access" page, no sign-in sheets. It also covers the sign-in page right after the password step, so the work
  location is chosen after the new password.
- After a change succeeds the session is re-read (`GET /session`). Episodes **>= 1.9.4** clears `forcePassword` in the same
  transaction as the change (module `ForcePasswordAdvice`), so once the module version is >= 1.9.4 AND the fresh session for this
  user no longer has the flag, the in-page bypass is dropped and the gate follows the server's session only
  (`serverClearsForcePassword`, `settleAfterPasswordChange`). Fallback: below 1.9.4, an unreadable module version, a failed
  re-read, or a fresh session that still says "true" keep the in-memory bypass for this page (the temporary password no longer
  works, so asking again would trap the user); a reload then asks again until the server clears it.

## Layout (top to bottom; sign-in page look, `screens.scss .loginPage`)
1. Brand mark (top, read only).
2. Small label "Signed in as {person name}", h1 **"Set a new password"**.
3. "You signed in with a temporary password. Choose your own password to carry on."
4. Error alert (critical, `role=alert`) when the server refused; info alert when offline.
5. Card with three 48 px fields (16 px text, no autocorrect or autocapitalise):
   - "Temporary password" (`autocomplete=current-password`, focused on arrival),
   - "New password" (`autocomplete=new-password`),
   - "Type the new password again" (`autocomplete=new-password`),
   - and one ghost toggle **"Show passwords"** / "Hide passwords" (`aria-pressed`) for all three boxes. One toggle, not three, to
     save taps. A hidden username input lets password managers save the new password against the right account.
6. **"Your new password needs"**: one line per rule in force. Each line has a mark (○ not yet, ✓ done) and the words "(done)" /
   "(not yet)" for screen readers, so colour is never the only signal. The lines update as the user types.
   - Rules come from the core global properties `security.passwordMinimumLength`, `…RequiresUpperAndLowerCase`, `…RequiresDigit`,
     `…RequiresNonDigit`, `…CannotMatchUsername`, `…CustomRegex`. They are read with the stock `GET /systemsetting?q=security.password`.
   - That read needs Get Global Properties, which a new staff role may not have. If it can't be read, the screen shows core's
     defaults (8 characters, upper and lower case, a number, not only numbers, not the username) and adds "These are the usual
     rules. If this server asks for something else, it will say so when you save." In that case the phone does not block on the
     rules, and the server decides.
   - If a custom regex is set, a line says "This server also has its own rule. If the password doesn't meet it, you'll be told."
     The phone does not test it, because Java and JS regex differ.
7. Thumb zone: primary **"Save new password"** (lg, block), then ghost **"Sign out"** (lg, block). There is **no skip, no Back
   and no "later"**.

## Actions
- **Save new password**: first the checks on the phone (inline under the field, focus moves to the first problem):
  - "Enter the temporary password you were given.", "Enter a new password.",
  - "The new password must be different from the temporary one.",
  - "The new password does not meet the rules below yet." (only when the rules were read),
  - "The two new passwords don't match. Type it again."

  Then ONE stock `POST /ws/rest/v1/password {oldPassword, newPassword}` (webservices.rest `ChangePasswordController`). A double tap
  sends only once (the button is busy).
- On 200: `refetchCurrentUser()` refreshes the session (and one `GET /module/agenticmrsepisodes` for the version, in parallel), a toast says "Password changed. Use it next time you sign in.", and the app
  goes on to **Today** (`replace`). On the sign-in page the sign-in flow goes on instead (work location, supervising doctor for a
  midlevel, then Today).
- **Sign out**: the normal sign-out (memory wiped, O3 logout). It does not ask first, because there is nothing to lose.

## Server refusals (core messages, matched and never shown raw: `passwordErrorKind`)
Live shape (VERIFY45, episodes 1.9.4): every refusal is a 400 whose body is the serialized Java exception. The text is in a
**top-level `message`**; there is no `error` object. Only `password.resource.ts` (`refusalText`) reads that field, and only to pick
one of the lines below. The shared `serverMessage` does not read it, because other screens show what it returns (BUG-0396).
Confirmed live: wrong old, same as old, too short, upper / lower case, number, same as username. From core's source only (the
current server rules never reach them): at least one non digit character, custom regex, admin password locked. Core translates
some of these texts (Hindi, Spanish) when that is the user's language; a text we don't match gets the "anything else" line.

| Core says | Shown |
|---|---|
| Old password is not correct / Passwords don't match | On the field and in the alert: "The temporary password is wrong. Enter it again, exactly as you were given it." That field is cleared and focused. |
| New password is the same as old password | "The new password must be different from the temporary one." |
| … at least {n} characters long / choose a longer password | "Password not changed. Use at least {n} characters." / "Password not changed. Use a longer password." |
| upper- and lower-case | "Password not changed. Use both upper- and lower-case letters." |
| at least one number | "Password not changed. Add at least one number." |
| at least one non digit character | "Password not changed. Add at least one letter." |
| choose a stronger password (same as username / system id) | "Password not changed. Choose a stronger one that is not your username." |
| choose a different password (custom regex) | "Password not changed. It doesn't meet this server's own rule. Try a different password." |
| admin password is locked | "This account's password can't be changed here. Ask your system administrator." |
| 401 | "Your sign-in ended, so the password was not changed. Sign out, then sign in again with the temporary password." |
| 403 | "Your account can't change its password here. Ask your system administrator." |
| no answer | "Can't reach the server, so the password was not changed. Check the Wi-Fi or mobile data, then try again." |
| anything else | "Password not changed. Try again. If it keeps failing, ask your system administrator." |

## States
- **Loading:** the form shows at once with the default rules. The server's rules replace them when the read answers.
- **Offline:** info alert "You need a connection to change your password." and Save is disabled. Sign out still works.
- **Error:** see the table. What was typed stays, except a wrong temporary password, which is cleared.
- **Empty:** not applicable.

## Privacy and security
- Passwords live only in this screen's React state, from typing until the change succeeds (then cleared) or the page closes.
  They are never put in storage, the URL, logs, analytics or the assistant. The test checks local storage, session storage, the
  URL and the console. SEC-1891 (P3): JS strings can't be wiped.
- **SEC-1898 (P3, LOGGING):** the server's refusal carries a Java stack trace (about 23 kB) to the client. The phone ignores it; the
  server should send a plain error body (schema). Tag only.
- **SEC-1890 (P2, AUTHN):** this is a display gate only. Deploy cycle 9 found that the server does not refuse REST calls while
  `forcePassword` is `"true"`, because legacyui's filter skips `/ws`. A REST client with the temporary password keeps its role's
  access. A server check is needed (schema / security, TASK-0088 handoff).

## Tap count (journey J1.5, `docs/journeys/tap-budgets.md`)
Arrive (0, temporary box focused) → type → keyboard Next (0) → type → Next (0) → type → **Save new password (1)**, or Enter on the
keyboard (0). That is **1 tap** plus typing, then the normal J1.3 location tap.

## Components
`Field`, `Card`, `Button` (`kit/`), `Alert`, `showToast`, `BrandMark`, `useStandalonePage` (`shell/standalone-page.ts`, which hides the stock O3 chrome as the sign-in page does).
Code: `src/screens/set-password.component.tsx`, `src/resources/password.resource.ts`, gate in `src/shell/access-gate.component.tsx`.
Tests: `src/task-0088-first-password.test.tsx` (35).

## For ui-tester (after a bundle + deploy)
Use a ZZ synthetic staff login added by super_admin (credentialing §8) at 390 light and 360 dark:
- the step shows before Today, the tab bar and the assistant, and nothing else is reachable (deep link to a chart: still the step);
- a wrong temporary password, a too-short password and a mismatch each show their message;
- success goes to the location step, then Today;
- reload after success: check whether it asks again, which tells you whether the server cleared `forcePassword` (schema handoff);
- Sign out works; axe is clean; the password is not in local storage, session storage or the URL.
Afterwards, retire the test login.
