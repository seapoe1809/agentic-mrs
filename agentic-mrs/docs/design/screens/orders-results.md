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
Identity card with the shared allergy chip (safety first; Allergy state, below), then one section per order type ("Drug Order (2)", "Test Order
(1)"), rows: name · the server's order text (dose, route, frequency, duration) · orderer; right: start date, "until
<auto-expire date>"; non-routine urgency as a badge ("STAT"). Footer info alert: "View only. To place or stop an
order, use the full chart." + link to the chart's orders dashboard (config `orders.chartDashboard`).
API: `GET /order?patient&careSetting=<config orders.careSettingUuid>&status=ACTIVE&limit=100&totalCount=true` + paging,
custom rep with fields common to all order types.
TASK-0073: active test / other rows can carry **Mark done** (1 tap, Undo in the toast) and "Done by {name} · {time}"; the rep
now reads `fulfillerComment`. Spec: `order-complete.md`.

## Lab results (`patient/:uuid/results`)
Identity card + the shared allergy chip (Allergy state, below), section "Newest first" with meta "Showing 50 of 233". Rows: test name, "Normal 3.5–5.1 ·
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
Persona: physician. Components: AppShell, PatientHeader (allergy badge), Segmented, Field, ChoiceList, ChipPick / ChipChoices
(`components/chip-pick.component.tsx`: 48 px chips + "More" = the phone's own picker with every server option), SwitchRow,
Card, Alert, BottomActionBar, NoActiveVisit (purpose "order").
- Segmented **Labs · Sets · Meds · Other · Refer**. A tab tap puts the search box in focus. Moving to another tab with a
  finished order on the form puts it in the basket (toast "<name> added to the basket.", basket list below the form).
- Lab test: "Search tests" (2+ letters) filters the members of config `orders.labOrderablesConceptSetUuid` (O3 "Tests
  Orderability", 332 on dev); panels say "panel". Then Urgency Routine · STAT, Instructions (optional).
- Medicine (BUG-0078): "Search medicines" = GET /drug?q (formulary). Picking a product fills, only where empty: dose unit and
  dispensing unit = the product's dosage form when the server lists it as a unit (CIEL "Tablet" is both), route = the
  knowledgebase row form -> route (`knowledgebase/clinical/order-defaults.json`, draft; Tablet/Capsule -> Oral). A line says
  "Filled in from the medicine (Tablet): dose unit, route, dispensing unit. Check them." The dose field gets the focus.
  No dose, frequency or duration is ever chosen for the clinician. (BUG-0388: when the form is not a dose unit, the dose
  unit comes from a single-amount strength, "500mg" -> Milligram. The live Amoxicillin 500mg is a Tablet, so it gives Tablet.)
- **Dose notice** (BUG-0397; **draft rule, not clinically approved**, DEFERRED "BUG-0397"): under Unit and on the review
  card, when the unit is the medicine's own dosage form, the strength is a single amount other than 1, and the dose number =
  the strength number. Warning, `role="status"`: "500 tablets per dose?" / "This medicine is 500 mg per tablet. Check the dose
  and unit." Buttons **Change to 1 Tablet** and, if the server lists the strength's unit, **Change to 500 Milligram** (1 tap
  each; 0 extra taps to ignore it). It never blocks Add another, Review, Sign, Send or Cosign, and nothing changes without a
  tap. Also after a template or "Common doses" chip. Display only on Order for cosign (`cosign.md`). Component `components/dose-check.component.tsx`, rule
  `strengthTypedAsCount` (`resources/order-defaults.ts`).
  - After a tap: "Dose changed to 1 Tablet. Check the quantity to dispense too." takes the focus. A quantity worked out from
    the old dose is never kept: it is worked out again (7500 -> 15), or left empty when it cannot be (Milligram dose, Tablet
    dispensed). From the review the empty case opens the form at Quantity, toast "Dose changed to 500 Milligram. Enter the
    quantity to dispense." Any other typed quantity is kept.
  - Renewed orders, requests to cosign and order-set medicines arrive without strength and form: one read
    `GET /drug/{uuid}` each. If it fails there is no notice (nothing is said, nothing is blocked).
- Unit, Route, How often, Unit (duration), Unit (dispensing): chips for the knowledgebase shortlist of the server's options
  (e.g. Once daily · Twice daily · Thrice daily · Every six hours) + "More…" with every option. "For how long": chips 3 / 5 / 7
  days + "Other" (number + unit). Knowledgebase order sentences (none until clinical sign-off) show as "Common doses (tap to
  fill in)" chips, never pre-selected. Quantity to dispense is worked out while the clinician has not typed one, only when the
  dose is counted in the dispensing unit: dose × times a day (GET /orderfrequency frequencyPerDay) × days, rounded up; hint
  "Worked out: 1 × 3 a day × 5 days. Check it."; a typed quantity is never replaced. Allergy alert, already-active note and
  the paediatric weight line are unchanged.
- Docked footer: nothing on the form → [Cancel] [Review order]; an order on the form → [Add another] [Review N orders]
  (leaving = back chevron, asks first). Missing values are named under their field ("Enter the dose.", "Choose a route.").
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
| Lab + tablet, one Sign (J6, budget 12): Orders, New order, focus search, test, Meds, product, how often, how long, Review, Sign | **10** (+ typing; was 25) |
| Same with "Add another" instead of the tab switch | 11 |
| Stop an order | 2 (Stop, Stop order) |

#### Order templates on the New order form (TASK-0084, spec `order-templates.md`)
- After the clinician picks a medicine, a test, or opens **Other**, the active admin-built templates for that item show as
  chips under **"Templates (tap to fill in)"**, A-Z, **before** the knowledgebase "Common doses" chips. Nothing is
  pre-selected, even when there is one template.
- A tap fills the fields the template holds (filled and empty ones, same as a sentence chip): medicine = dose, unit, route,
  how often, how long, quantity (else worked out as usual), as needed + reason, instructions; test = urgency, instructions;
  Other = the order words, urgency. A line says "Filled in from the template "<name>": dose, unit, … Check them." The chip
  shows as chosen (moss + tick) only while the form still holds its values; any field stays editable.
- Never on Renew / Change dose lines (they start from the active order). Review -> Sign (or Send for cosign / Cosign) is
  unchanged; allergy alert + override reason, already-active note and basket checks run exactly as without a template. The
  order does not reference the template (a template retired meanwhile cannot block signing). No dose-range check exists
  today and none is added.
- Picks are fetched per item (`GET /ordertemplates/orderTemplate?drug=` or `?concept=`); a template retired in Settings is
  gone from the next pick list. No templates / load error = no chips (the form works as before).

| Step | Taps |
|---|---|
| Lab + tablet with a template (J6T): Orders, New order, focus search, test, Meds, product, template chip, Review, Sign | **9** (+ typing) |

#### Ordering turned off by an administrator (TASK-0085, ADR 0022 draft; episodes >= 1.9.1)
- On open, New order (Sign, Send for cosign, Edit and cosign) reads `GET /agenticmrs/ordering/status` (only when the
  module answers >= 1.9.1; nothing on older servers). **0 taps** to see why:
  - `canOrder: false`: a critical banner under the patient header, word "Ordering off", title "You can't sign new
    orders" / "You can't send orders for cosign" / "You can't cosign orders now", then "Your clinic marked you not
    credentialed for ordering." or "Your clinic deactivated your provider record.", "Reason: {reason}", "Stopping
    an order still works." (send: "Request stop still works."), "To turn ordering back on, ask your clinic admin." Sign / Send for cosign / Cosign are off; the action-bar note repeats the title
    and why. Stop and Request stop on the order rows are unchanged (DISCONTINUE is never refused). Save referral (a
    note) is unchanged.
  - Licence / DEA notices (`licenceExpired`, `licenceExpiring`, `deaExpired`, `deaExpiring`): an info note "Your licence
    expired on 30 Nov 2026. … This doesn't stop ordering. When it is renewed, ask your clinic admin to update your record." Never blocks.
- The server stays the authority. Every guard code on Sign / Send for cosign / Cosign shows the server's own sentence
  (it names the provider); without one, the phone's: `providerNotCredentialed` "Order not signed. Your clinic
  marked you not credentialed for ordering. …", `providerDeactivated` "… deactivated your provider record. …",
  `supervisorNotPrivileged` "Order not signed. Your supervising doctor can't sign orders now (set by your clinic).
  Choose another supervising doctor. …" (the supervisor is asked again), `submitterNotPrivileged` "Not sent. Your
  clinic turned off ordering for you. Request stop still works. …", `cosignerNotPrivileged` "Not sent. The
  cosigner you chose can't cosign orders now …" (send) / "Not cosigned. … The order is still waiting for cosign; you can
  return it." (cosign). Never "The server refused it". After a refusal the status is read again so the banner shows.
- Cosign screen (`/cosign/:uuid`): the same banner for the signed-in cosigner when the request has new orders; Cosign and
  Edit and cosign off, **Return still works**. A stop-only request can still be cosigned (stopping never adds risk). A
  cosign 200 with `warnings` (`submitterNotPrivileged`) shows the success toast and the warning as a second toast, not
  an error. Edit and cosign shows the warning the same way.
- Components: `Alert` (critical / info), `BottomActionBar` note. Copy and codes: `resources/ordering-status.resource.ts`.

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

## BUG-0077 (2026-12-15): Results is always fresh
- Opening Results asks the server for the newest page again (it was reused from the cache: a result saved on another
  phone showed only after a reload). Coming back to the app (focus, at most every 10 s) or reconnecting asks again.
- An empty list from the cache is never read as "No lab results recorded": the screen shows the loading skeleton until
  the server answers. Rows already on screen stay, with "Checking for new results…" above them.
- The empty state has "Check again" next to "Add a result".

## TASK-0089 (2026-12-25): New order
- **Allergy state** is always said: header chip on every step; in full on Review; problems (failed, not recorded, could not be checked) above the form too. It blocks nothing (owner decision). The chip names every severe
  allergy, then the others while they fit, then "+2 more". Review lists all.
- **Ordering off:** Review order is off with "Ordering is off for you."; Refer and Request a consult still work (the server blocks orders only).
- **Review** names the supervising doctor, with Change, when one is recorded on the order.
- **Large-count dose notice (DRAFT, not clinically approved):** more than `large_count_notice.max_per_dose` (knowledgebase/clinical/order-defaults.json, 10) of the medicine's own counted form:
  "1000 tablets per dose is 500,000 mg. Check the dose." No correction is offered, nothing is blocked. The strength notice wins when both match.
- **Amounts** are shown exactly as ordered (BUG-0407, `utils/amount.ts`).

## BUG-0415 to 0421 (2026-12-25): New order
- **Result first:** "Order signed." and the Orders list as soon as the server has confirmed. Until the new list arrives Orders says it is loading; it never shows the old list as current.
- **Each step opens at its top**, focus on the heading. A field that must be filled in next keeps the focus.
- **Refused Sign / Send:** in the docked bar above the buttons, plain words, role alert.
- **Large text:** a value that does not fit beside its label goes under it.
- The referral form field is "Refer to".
