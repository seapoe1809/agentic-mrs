# Journey tap budgets

Status: **draft, needs human approval** (TASK-0005) · Set by: humanizer · Verified by: ui-tester (Playwright tap counter)
Full journeys (flows, episode-of-care rules) are owned by the Patient Journey agent (Phase 1). This file holds only the
**tap budgets** that screen specs reference. A spec may not go over its budget unless this file records the reason.

## Counting rules

1. A **tap** is one discrete touch on a control: button, row, tab, chip, checkbox, picker option, or focusing a field **by touch**.
2. **Not counted:** typing characters, the keyboard "Next"/"Done" key moving between fields, scrolling, the OS biometric gesture itself (counted separately as **B**), and system permission prompts that appear once per install.
3. Budgets start from the **previous step's end screen**. They assume a phone at 360 × 800, text 100%, a returning user, and the happy path.
4. **Safety info = 0 taps.** Allergies, critical results, active medicines and patient flags must be visible on arrival without a tap (scrolling is allowed only for medicines beyond the first 3).
5. Every tap above the minimum needs a written **justification** (safety, legal/consent, money confirmation, or human-in-the-loop for AI per CLAUDE.md rule 3). Those taps are marked **[J]**.
6. ui-tester fails a journey when measured taps > budget, or when safety info needs a tap.

## J1 Unlock / sign in (spec: `docs/design/screens/login-biometric.md`)

| Step | Budget | Notes |
|---|---|---|
| J1.1 Returning user, biometric enrolled: open app → home | **0 taps + 1 B** | Biometric prompt opens by itself on launch/resume |
| J1.2 Biometric fails 3× → password fallback | 1 tap ("Use password") + typing + 1 tap ("Sign in") = **2** | Fallback is always visible, not hidden |
| J1.3 First sign-in on a device (username, password, location) | **4 taps** | Focus username (1), "Sign in" (1), pick location (1), "Turn on fingerprint/Face ID" or "Not now" (1) **[J]** consent to biometric enrolment |
| J1.4 Location already remembered | J1.3 minus 1 = **3** | Location picker skipped when the user has only one location |

## J2 Find a patient (spec: `patient-list-search.md`)

| Step | Budget | Notes |
|---|---|---|
| J2.1 Patient is in today's list (queue / appointments / my visits) | **1 tap** | Tap the row |
| J2.2 Search by name, ID or phone | **2 taps** + typing | Tap search (1), tap result (1). Results appear as you type (no "Search" button) |
| J2.3 Scan ID card / QR | **2 taps + camera** | Scan icon (1), tap the confirmed match (1) **[J]**: the scan result is shown for two-identifier confirmation, never opened automatically |
| J2.4 Similar names (two identifiers) | 0 extra | DOB/age + ID shown in every row, so no extra tap is needed to tell patients apart |

## J3 Review patient safety summary (spec: `patient-summary.md`)

| Step | Budget | Notes |
|---|---|---|
| J3.1 See allergies, critical results, flags, active medicines, latest vitals | **0 taps** | Above the fold at 360 × 800 / 100% text (medicines: first 3 above the fold, rest by scroll) |
| J3.2 Open full detail of one item | 1 tap | Optional |
| J3.3 Acknowledge a critical result | **1 tap [J]** | A clinician acknowledgement is a deliberate, logged act (clinical logic owned elsewhere) |

## J4 Record vitals (spec: `vitals-capture.md`)

| Step | Budget | Notes |
|---|---|---|
| J4.1 Summary → vitals form | **1 tap** | "Record vitals" in the bottom action bar |
| J4.2 Enter BP, HR, temp, RR, SpO₂, weight, height | **0 taps** (typing + keyboard Next) | Focus lands on the first field automatically. BMI is computed, not typed |
| J4.3 Save | **1 tap** | "Save vitals" |
| J4.4 Value in the critical range | **+1 tap [J]** | Confirm "Value is correct" in the inline check. This guards against typos in critical values |
| J4.5 Value outside the absolute range | 0 extra (blocked) | Must re-type. Cannot be saved |
| J4.6 No active visit | **+1 tap [J]** | "Start visit": an encounter needs a visit (O3 visit config). Front desk check-in normally starts it, so this is the exception path |
| **Total happy path** | **2 taps** | |

## J5 Checkout (spec: `checkout.md`)

| Step | Budget | Notes |
|---|---|---|
| J5.1 Patient summary or visit end → checkout | **1 tap** | "Checkout" (front desk lands on it from the checkout queue row: 1 tap) |
| J5.2 Review the bill (work-unit code pre-selected from visit/episode rules) | **1 tap [J]** "Confirm items" | Human confirmation is required: no automated path may finalise billing (CLAUDE.md rule 3) |
| J5.3 Add a modifier | **+2 taps each** | "Add modifier" (1), pick from list (1) |
| J5.4 Choose payment mode | **1 tap** | Last-used mode is not preselected, so that money goes the intended way |
| J5.5 Collect: cash | **1 tap** "Confirm payment" (+ typing amount tendered, prefilled with the balance) | |
| J5.5 Collect: UPI / Bitcoin | **1 tap** "Show code to patient", then 0 (status updates automatically) | Plus "Check again" if the webhook is late (+1, not counted in budget) |
| J5.6 Receipt | **0 taps** (shown automatically) · +1 to share/print | |
| **Total happy path (no modifiers, cash)** | **4 taps** | |

## J6 Order a lab test + a medicine, sign once (spec: `orders-results.md` "New order"; TASK-0050 step 11, BUG-0078)

| Step | Budget | Notes |
|---|---|---|
| J6.1 Chart → Orders → New order | **2 taps** | |
| J6.2 Lab: focus search (1), pick the test (1) | **2 taps** + typing | |
| J6.3 Medicine: Meds tab (1; the lab goes in the basket, search has the focus), pick the product (1) | **2 taps** + typing | Dose unit, dispensing unit (the product's form) and route (knowledgebase form -> route) are filled in; the dose field has the focus |
| J6.4 Dose (typing) + how often (1 chip) + how long (1 chip) | **2 taps** | Quantity worked out (dose × times a day × days), editable. A knowledgebase order sentence chip fills dose + how often in 1 tap |
| J6.5 Review (1) → Sign (1) | **2 taps [J]** | CPOE signature: human confirmation (CLAUDE.md rule 3) |
| **Total** | **12 taps** (measured 10; 11 with the docked "Add another" instead of the tab switch) | Was 25 (BUG-0078). Test: `src/chart/bug-0078-order-taps.test.tsx` |

## J0 Full outpatient visit, nurse + doctor + front desk, one-handed

Unlock (0 + B) → find (1–2) → summary (0) → vitals (2) → checkout (4) = **7–8 taps** plus typing, without notes and orders.
Notes and results will get budgets when the Patient Journey agent writes those journeys; orders: J6.

## Change log

| Date | Change | Approved by |
|---|---|---|
| 2026-12-03 | Initial budgets J0–J5 | pending |
