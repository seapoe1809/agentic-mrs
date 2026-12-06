# Test plan: phone screens from TASK-0005 (handoff to ui-tester)

Author: humanizer (author never reviews own work: **ui-tester executes and judges**; a human reviews design direction).
Gates: `harness/gates/e2e.sh` (Playwright), `a11y.sh` (axe, WCAG 2.2 AA), `visual.sh` (visual baselines). They are SKIP today and come in Phase 1.
Data: Synthea / generated patients only. Names in this plan are fictitious placeholders. Fixture names are ui-tester's choice.

## 0. Matrix applied to every spec

| Dimension | Values |
|---|---|
| Viewports | **360 × 800** (Android baseline), **390 × 844** (iPhone baseline). Portrait. Smoke test in landscape on 360 × 800 only |
| Themes | g10 (light), g100 (dark) |
| Text size | 100%, **200%** (browser zoom / root font-size 32 px. On device: OS largest text + `@capacitor/text-zoom`) |
| Network | Online; offline (Playwright `context.setOffline(true)`); slow (3G throttle) for loading states |
| Motion | Default and `prefers-reduced-motion: reduce` |
| Personas | Doctor, nurse, front desk, biller, admin, plus a user with **no** relevant privilege. Roles come from the Persona agent's matrix (not yet written; until then, use test users with explicit privilege sets) |
| Input | Touch (Playwright `hasTouch`); keyboard-only; screen reader spot check (TalkBack / VoiceOver manual, once per release) |

Checks run on every screen and state:
- **AX-1** axe: 0 serious/critical violations (WCAG 2.2 A/AA tags).
- **AX-2** Touch targets: every interactive element's bounding box is ≥ 48 × 48 CSS px, with ≥ 8 px between targets (script: `getBoundingClientRect` over `button, a, input, [role=button], [tabindex]`).
- **AX-3** At 200%: no horizontal scroll (`scrollWidth ≤ clientWidth`); no clipped text (`scrollHeight > clientHeight` on text nodes with `overflow:hidden`); the must-not-truncate fields (name, ID, allergy, medicine, value, unit, money) have no ellipsis.
- **AX-4** Colour is not the only signal: every status element has a text word (query by `data-status` and assert non-empty text).
- **AX-5** Focus is visible on every focusable element, and the focus order matches the spec.
- **TAP-1** Tap count: a Playwright helper counts `tap`/`click` actions on the journey's happy path and asserts ≤ budget in `docs/journeys/tap-budgets.md`.
- **COPY-1** Strings match the spec's copy (snapshot of `translations/en.json` keys used). Patient-voice strings are grade ≤ 6 (when the readability gate exists).
- **VIS-1** Visual baseline for each state × viewport × theme.
- **PHI-1** No PHI in console logs or error details (assert console has no patient name or ID).

## 1. Sign in and biometric unlock (`login-biometric.md`)
Approval note: authentication. **Security agent reviews the results together with ui-tester.** Biometric device tests are manual on a real device until the device farm exists.

| ID | Case | Expect |
|---|---|---|
| L-01 | First sign-in, single location | ≤ 3 taps to home. Enrolment prompt shown once |
| L-02 | First sign-in, several locations | ≤ 4 taps. Last-used is labelled, not preselected. One tap selects and continues |
| L-03 | Returning unlock (mock biometric success) | 0 app taps. Lands on the previous screen |
| L-04 | Biometric fails to the policy limit | Falls back to password with the spec message |
| L-05 | Wrong password | Generic message (doesn't say which field). Username kept |
| L-06 | Account locked | Lock message, no further attempts possible |
| L-07 | Server unreachable | Error + retry. No spinner forever |
| L-08 | Offline, never signed in | Sign-in disabled, reason shown next to the button |
| L-09 | Offline, previously signed in | Behaviour matches the security policy (pending ADR). Mark the test pending until then |
| L-10 | Inactivity lock mid-form | Locked screen. After unlock the form entries are restored |
| L-11 | Switch user | Confirm sheet. After switch, no previous user's data is visible (check list, recents, cached chart) |
| L-12 | User without app privilege | Permission-denied screen + Sign out only |
| L-13 | App switcher snapshot (device, manual) | No patient data visible |
| L-14 | Password field | `autocomplete` correct, paste allowed, show/hide toggle ≥ 48 px |

## 2. Patient list and search (`patient-list-search.md`)
| ID | Case | Expect |
|---|---|---|
| P-01 | Nurse opens Today | Default segment = My queue. Rows show name, sex·age·DOB, ID, status |
| P-02 | Front desk opens Today | Default segment = Appointments |
| P-03 | Patient in list → chart | 1 tap (TAP-1) |
| P-04 | Search by name / ID / phone last 4 | Results as you type, ≤ 2 taps. Phone match shows the masked phone only |
| P-05 | Two patients with the same name | Both rows distinguishable without opening (DOB + ID visible) |
| P-06 | Patient with allergies / critical result | Row shows icon **and** word ("Allergies", "Critical result") |
| P-07 | No match | Empty copy + "Register new patient" only if privileged |
| P-08 | > 50 matches | Narrowing notice |
| P-09 | Scan ID (mock camera) | Match shown, chart **not** opened automatically. 2 taps |
| P-10 | Offline | Cached list, offline banner with time. Search limited, with the spec message |
| P-11 | Error loading queue | Error above the cached list. Pull to refresh retries |
| P-12 | No search privilege | Permission message, no search field |
| P-13 | Row accessible name | Order: name, sex, age, ID, status, safety flags |
| P-14 | Bottom-docked search with keyboard open (390 × 844) | Field visible above the keyboard. Results not hidden by the keyboard |
| P-15 | No phone, address or national ID in list rows | Assert absent |

## 3. Patient summary (`patient-summary.md`)
| ID | Case | Expect |
|---|---|---|
| S-01 | Patient with 2 allergies, 1 critical K⁺, 5 medicines | Allergies, critical result and first 3 medicines visible **without scroll or tap** at 360 × 800, 100% |
| S-02 | 6 allergies incl. 3 severe | All severe visible. "View all 6 allergies" shown |
| S-03 | No known allergies vs not recorded | Two different visuals and texts. "Record" action only on not recorded |
| S-04 | Allergies API fails, others succeed | Non-dismissible safety error with retry. Other sections still render |
| S-05 | Slow safety strip (throttle) | Safety skeleton + "Loading allergies and alerts…" after 3 s |
| S-06 | Critical result acknowledge (doctor) | 1 tap. The row updates. The button is not shown to personas without the privilege |
| S-07 | Abnormal and critical vitals | Icon + word + token colour. Greyscale screenshot still distinguishable (VIS with `filter: grayscale(1)`) |
| S-08 | Primary action by persona/state | Nurse with no vitals today → "Record vitals". Doctor → "Write note". Front desk with visit ready for checkout → "Checkout" |
| S-09 | Front desk persona | Clinical sections hidden per matrix. Safety strip per matrix decision (pending) |
| S-10 | Offline cached patient | "Saved at" stamp on sections. Critical-results caveat text |
| S-11 | Offline, patient not cached | Spec message + back |
| S-12 | No chart privilege | Banner + permission message only |
| S-13 | 200% text | Banner sticky only if ≤ 25% viewport, else name chip in top bar. Vitals as list. No truncation |
| S-14 | Screen reader | Landmarks and h2 headings present. Critical result announced once |
| S-15 | Deceased patient | Tag shown. Write actions limited |

## 4. Vitals capture (`vitals-capture.md`)
| ID | Case | Expect |
|---|---|---|
| V-01 | Full set, normal values | 2 taps total (open + save). First field autofocused. Keyboard Next walks the fields in spec order |
| V-02 | BMI | Computed, read-only, updates when weight/height change |
| V-03 | Height prefilled for adult | Marked "From {date}". Editable. Other fields **not** prefilled |
| V-04 | Abnormal value | "High"/"Low" word + icon. Save allowed |
| V-05 | Critical value | Critical check shown. Save blocked until checked. +1 tap |
| V-06 | Outside absolute range | Field error. Save blocked |
| V-07 | Systolic ≤ diastolic | Error/warning per the clinical rule (pending handoff) |
| V-08 | Empty save | "Enter at least one vital sign." Focus moves to the first field |
| V-09 | Cancel with entries | Discard confirm. "Keep editing" keeps the values |
| V-10 | Server error on save | Entries kept. Error message. Retry works |
| V-11 | Offline save | Queued, "Waiting to sync" tag on summary. Syncs when back online (toast) |
| V-12 | No active visit | Start-visit sheet before the form |
| V-13 | Nurse vs front desk | Front desk: no entry point. Direct URL → permission message |
| V-14 | Keyboard open (360 × 800 and 390 × 844) | "Save vitals" visible above the keyboard. No field hidden behind the bar when focused |
| V-15 | 200% text | BP stacks. Bar still usable |
| V-16 | Inputs | `inputmode="decimal"`. Unit is in the accessible name. Steppers hidden |
| V-17 | Ranges come from concept config | Change a concept range in the test fixture → flag changes with no code change (guards against hard-coding) |

## 5. Checkout (`checkout.md`)
Approval note: billing/money. **Human approval and payments-agent review are needed before any live gateway test.** Use sandbox/regtest only.

| ID | Case | Expect |
|---|---|---|
| C-01 | OPD new visit, cash, no modifiers | ≤ 4 taps to receipt (TAP-1) |
| C-02 | Maths line | Every line shows "{u} units × {sym}{R} = {sym}{amount}" with values matching KB config. Total = Σu × R |
| C-03 | **No hard-coded prices** | Change `unit-rates.json` rate in the test env → `make kb-reload` → the screen shows the new rate/amounts with no code change. Repeat with `active_currency` USD ↔ INR (symbol and grouping change: en-IN lakh grouping vs en-US) |
| C-04 | Units from KB | Change a code's units in a test KB → reflected |
| C-05 | Add modifier | +2 taps. Only `active` modifiers valid for the visit setting are listed (outpatient visit: PR-MAJ, MOD-ASST and MOD-ICU **not** listed) |
| C-06 | Inactive mode/modifier | Set `active:false` in the test KB → not offered |
| C-07 | Payment modes | Listed in KB order, active only. No mode preselected |
| C-08 | Cash overpay / underpay | Change to give / balance due shown correctly |
| C-09 | Split payment | Two partial payments → receipt lists both, balance 0 |
| C-10 | UPI pending → received (mock webhook) | Patient view status updates without a tap. Staff view shows received |
| C-11 | UPI failed | Error copy, back to mode chooser |
| C-12 | Bitcoin invoice (BTCPay regtest mock) | QR + fiat amount + countdown. Expiry → "Make a new code" |
| C-13 | Double tap on Confirm payment | Exactly one payment recorded (check the backend/ledger) |
| C-14 | Server error on confirm | "Don't take money again" message. No auto-retry |
| C-15 | Price mismatch fixture | Line error. "Confirm items" disabled |
| C-16 | Missing rate config | Blocking error, no amounts rendered |
| C-17 | Offline | Bill read-only. All modes disabled with the reason shown |
| C-18 | AI-suggested item (Phase 3 fixture) | Tagged "AI suggestion", unchecked until a human ticks it. Never included in the total before that |
| C-19 | Permissions | Front desk: can collect, cannot edit items (if matrix says so). No billing privilege: no Checkout entry, direct URL → message |
| C-20 | Patient view | Patient-voice copy (grade ≤ 6). No chart data shown. Amount and payee also shown as text next to the QR |
| C-21 | 200% text | Item rows stack. Totals stay grouped. Amounts never truncated or abbreviated |
| C-22 | Screen reader | Maths line read as a sentence with currency in words |
| C-23 | KB not approved (non-prod) | "Test use only" banner visible |

## 6. Reporting
Defects → `harness/board/BUG-NNNN.md` (link the case ID). Results → the ui-tester section of the monthly report.
Tap-budget failures go back to humanizer (spec change, or a justification added to `docs/journeys/tap-budgets.md`). Humanizer does not mark them passed.
