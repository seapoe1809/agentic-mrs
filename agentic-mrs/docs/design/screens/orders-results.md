# Screen spec: Orders and Lab results (read-only)

Status: **built (TASK-0015, W-13; ordering + lab review TASK-0020, W-21), needs ui-tester + human review** · Owner: humanizer · Kit: `../patterns/mobile-kit.md`
Data: connections C-088 (orders), C-090 (results). Code: `src/frontend/esm-agenticmrs-ui/src/chart/`.

## Purpose
Answer "what is this patient on, what was ordered, what came back" on the phone without opening the desktop chart.
TASK-0020 (owner go-ahead 2026-12-04): clinicians place lab and medicine orders and stop active orders here; results are reviewed by test with a trend. Every write is one explicit clinician tap.

## Personas
Doctor, nurse. Reached from the menu → **This patient** → Orders / Results (2 taps from any patient screen), next to
Appointments. Allergies, Medicines, Visits and Open full chart stay as full-chart links (marked ↗).

## Orders (`patient/:uuid/orders`)
Identity card with the allergy badge (safety first), then one section per order type ("Drug Order (2)", "Test Order
(1)"), rows: name · the server's order text (dose, route, frequency, duration) · orderer; right: start date, "until
<auto-expire date>"; non-routine urgency as a badge ("STAT"). Footer info alert: "View only. To place or stop an
order, use the full chart." + link to the chart's orders dashboard (config `orders.chartDashboard`).
API: `GET /order?patient&careSetting=<config orders.careSettingUuid>&status=ACTIVE&limit=100&totalCount=true` + paging,
custom rep with fields common to all order types.

## Lab results (`patient/:uuid/results`)
Identity card + allergy badge, section "Newest first" with meta "Showing 50 of 233". Rows: test name, "Normal 3.5–5.1 ·
Today 08:31" (range from the FHIR `referenceRange`), value + unit on the right, flag badge (icon + word: "Critical high",
"High", "Low") from the backend interpretation via `criticalInterpretationCodes`. "Show more results" fetches the next
FHIR page (`link[next]`), 50 at a time. Footer: "Flags and normal ranges come from the lab system." + link to results
and trends in the full chart.

## States
| State | Orders | Results |
|---|---|---|
| Loading | skeleton "Loading orders" | skeleton "Loading lab results" |
| Empty | "No active orders." | "No lab results recorded for this patient." |
| Error | "Orders didn't load. Try again." | "Lab results didn't load. Try again." |
| Later page failed | "Only part of the list loaded (n shown)." (W-02) | "More results didn't load." + Try again (rows kept) |
| No access (403) | "You don't have access to orders. …" | "You don't have access to lab results. …" |
| Capped | "Showing the first N of M." | n/a (user pages) |

## Not built / handoffs
DiagnosticReport grouping (0 reports in dev), trends/sparklines per test, filters (flagged only would only cover the
loaded pages, so it is left out to avoid a false "none flagged"), acknowledging results (clinical workflow).
Design gallery: `design/orders|-loading|-empty|-error`, `design/results|-loading|-empty|-error`.

## TASK-0020 additions

### Orders: status, Stop, New order
- Each order row adds a status badge (word, never colour only): Active / Received / In progress / Completed / On hold / Problem
  reported / Declined (order `fulfillerStatus`), and a 44 px ghost **Stop** button (aria-label "Stop <name>").
- **Stop** → sheet "Stop this order?": name · dose text, "Reason (optional)", "The order ends now, under your name. It stays in
  the record as stopped." [Keep order] [Stop order (danger)]. Stop order = GET the order (to send the same drug/concept), then ONE
  POST /encounter (type "Order") with `action: DISCONTINUE, previousOrder`. Blocked with the reason when offline, no active visit
  ("Orders are placed in a visit. Start a visit first.") or no provider record.
- FAB **New order** → `patient/:uuid/orders/new`. Footer: "To change a dose, stop the order and place a new one. Order sets and
  other order types are in the full chart."

### New order (`patient/:uuid/orders/new`)
Persona: physician. Components: AppShell, PatientHeader (allergy badge), Segmented, Field, ChoiceList, native `<select>` (48 px,
16 px text), SwitchRow, Card, Alert, BottomActionBar, NoActiveVisit (purpose "order").
- Segmented **Lab test · Medicine**.
- Lab test: "Search tests" (2+ letters) filters the members of config `orders.labOrderablesConceptSetUuid` (O3 "Tests
  Orderability", 332 on dev); panels say "panel". Then Urgency Routine · STAT, Instructions (optional).
- Medicine: "Search medicines" = GET /drug?q (formulary); then Dose + Unit, Route, How often, For + Unit, Quantity to dispense +
  Unit (the server requires outpatient quantity), As needed (PRN), Instructions. Options come only from GET /orderentryconfig.
  Nothing is pre-filled from clinical rules and no quantity is computed.
- [Cancel] [Review order] → missing values named under their field ("Enter the dose.", "Choose a route.").
- **Review card** "Check before you sign": allergies alert (if any), Patient, Test/Medicine, every value, Visit; "Sign order places
  it now, under your name, in this visit." [Edit] [**Sign order**]. Sign order = ONE POST /encounter (type "Order", active visit,
  orderer = session provider, encounter role Clinician) with one `testorder`/`drugorder` (payload verified on the dev server).
- States: no visit → NoActiveVisit sheet opens on arrival ("Start a visit to place an order?"), Sign disabled; no provider →
  "Your account has no provider record, so you cannot sign orders. Ask your clinic admin."; offline → "Offline. Connect to sign the
  order."; test list loading/error; no match "No orderable test matches "x". Only tests set up for ordering are listed."; sign
  400 → "Order not signed. The server refused it: <server message>", 403 → "You don't have access to place orders…", other →
  "Order not signed. The server did not respond. Your entries are kept. Try again." Saved → toast "Order signed.", back to Orders.
- **Assistant `draft_order`** (one_tap): opens this form with the words matched to the server's own test/drug/option names
  ("mg"→Milligram, "tds"→Thrice daily …; display matching only). Unmatched values stay empty. Alert "Draft from Assistant: check
  every value". The assistant never signs: the Sign order tap is the one write.

| Step | Taps |
|---|---|
| Orders → New order → pick test → Review order → Sign order | 4 (+ search typing) |
| Medicine | 4 + 6 picks/typing (each value is a clinical choice) |
| Stop an order | 2 (Stop, Stop order) |

### Lab review (Results)
- Section "By test · flagged first" with chips **All tests (n)** · **Flagged only (m)**. One row per test: name; "Normal 3.5–5.1 ·
  Critical < 2.5 or > 6.5 · Today 08:31"; latest value + unit; "3 results"; flag badge (icon + word); "2 earlier flagged"; mini
  sparkline of the last `results.trendCount` (6) values (decorative; the values are read out in the row label). Tap → history
  (date · value · flag) under the row.
- Ranges and flags: FHIR `referenceRange` (normal + "treatment" = critical) and `interpretation`, which the server computes from
  concept reference ranges generated from `knowledgebase/labs/reference-ranges.json` by kb_sync (conceptreferencerange). The phone
  never stores or types a range.
- "Flagged only" while older pages are not loaded: warning "Checked the N newest results. Older results are not checked yet."
  (never a silent "none"). Empty flagged list: "No flagged tests in the latest results." "Show older results" loads the next
  FHIR page (100).
- **Assistant `review_labs`** (auto, read): opens Results with Flagged only on (`?flagged=1`).
- **Mark reviewed: not built.** O3 has no result-acknowledgement mechanism (obs are immutable; a comment edit voids and recreates
  the result). Parked in `harness/board/DEFERRED.md` (with W-19).

