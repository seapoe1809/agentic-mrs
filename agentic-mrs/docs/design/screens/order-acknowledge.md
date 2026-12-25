# Order acknowledgement (TASK-0066, TASK-0061 cycle 3, PERSONAS.md §7)

"I saw this order and will act on it." It never changes the order. Backend: episodes module 1.3.0 (TASK-0065).
Built in `components/order-ack.component.tsx`, `resources/order-ack.resource.ts`, `screens/orders-to-acknowledge.component.tsx`;
wired into chart Orders, Laboratory, Dispensing and Tasks. Smoother design system (ADR 0004), copy guide §3.

## Who sees it

All four must say yes, otherwise nothing is shown and nothing is asked:
1. persona switch `order.acknowledge` = 1 (`knowledgebase/ui/<persona>.json` `show`; switch default 0 for unmatched users);
2. session privileges `Get Orders` + `AgenticMRS: Acknowledge Orders` (`shell/button-privileges.ts`);
3. a scope from the persona file: `acknowledge_scope_keys` (merge = union of the matched personas whose switch is 1);
4. the module answers: one probe per session, `GET /agenticmrs/orderack?order=00000000-0000-4000-8000-000000000000&limit=1&v=ref` (200 `{"results":[]}` = on, module >= 1.3.0; 404 = older module, off). Sent only when 1-3 pass (no privilege = no request). A 404 is remembered for the browser session per user (sessionStorage), so it is asked once, not on every app load; the browser still prints that one 404 line itself (BUG-0210). A 5xx / no answer is not remembered.

| Persona | Switch | Scope keys | Means |
|---|---|---|---|
| nurse | 1 | `nurse` | any order for patients with a visit at the work location |
| pharmacist | 1 | `pharmacist` | drug order verified |
| lab_tech | 1 | `lab` | test request / specimen received (separate from Start test) |
| clerk | **0 for now** | `clerk` (kept) | referral / follow-up ready to book. Off until a ReferralOrder order type exists and the server filters the clerk scope without core Get Orders (SEC-REVIEW-2026-12-18 R1) |
| admin | 1 | all four | picks the scope on Tasks |
| doctor, midlevel | 0 | none | read-only lines on chart Orders, Medicines and Summary medicines (TASK-0080, 0080b) |

Row scope (`scopeForOrder`, the same as the server's rule): drug order → pharmacist, test order → lab, referral order → clerk,
when the user holds that scope; else nurse (any type); else no button. Order types come from config.

## Surfaces

| Where | What | Taps | Reads |
|---|---|---|---|
| Patient chart › Orders (active rows) | `Acknowledge` under the row; "Acknowledged by {name} ({role}) · {time}" per active ack | 1 | `GET ?order=` per row in scope |
| Laboratory (To do, In progress rows) | `Acknowledge` under the row if the order is on the lab pending list; request sheet shows the lines + button | 1 | one `pending?scope=lab&limit=200`; sheet: `GET ?order=` |
| Dispensing (To dispense, Paused rows) | `Acknowledge` under the row (pending list); sheet: Dispense warning | 1 | one `pending?scope=pharmacist&limit=200`; sheet: `GET ?order=` |
| Tasks › Orders to acknowledge | after Critical results. Rows: patient, order · type, STAT, time, ID. Row tap opens the patient's Orders; `Acknowledge` under the row; "Show more (n of N)" | 1 (ack) / 1 (open) | `pending?scope=&location=` 25 per page |

The nurse list always sends the session location. Pharmacist, lab and clerk lists are clinic-wide (no location sent: a
"Pharmacy" session location would filter them to nothing).

## Read-only lines for the ordering clinician (TASK-0080)

Purpose: the doctor / mid-level who placed an order sees who verified, received or picked it up, without asking. Persona:
doctor, midlevel (no `acknowledge_scope_keys`), and any scope holder on a row outside their scope (pharmacist on a test
order). 0 taps. Built as `OrderAckLines` (`components/order-ack.component.tsx`); chart Orders asks
`useOrderAckFeature({ read: true })`.

| Item | Rule |
|---|---|
| Where | Patient chart › Orders, active rows of every group (Medicines, Labs, Other) and rows stopped this session; under "Ordered by …" in the row text, not in the actions area |
| Line | one per active acknowledgement, newest first: "Acknowledged by {name} ({role}) · {time}" (same copy keys `ackByNameRole` / `ackByRole` as the control; the copy has no per-scope verb, so pharmacy and lab use the generic line with the role word) |
| Controls | none: no Acknowledge, no Undo. A row the user's scope covers keeps today's control (button + Undo + lines); a row never shows both |
| Who is asked | the shared availability probe (one per session) is sent for any session holding Get Orders, only from the chart (Orders, Medicines, Summary medicines: TASK-0080b); Tasks, Laboratory and Dispensing still ask nothing for a doctor |
| Reads | one `GET ?order=` per visible active order per chart view, SWR-deduplicated (same URL as the control); none for the Past segment |
| Loading / empty | nothing (no skeleton, no "not acknowledged" text); the row keeps its height |
| Error / offline | nothing, no error line; SWR asks again on the next view |
| Module missing (404) / no Get Orders | nothing at all, no read |
| Voided (undone) | not shown (`mapOrderAcks`) |
| Layout | `kit .small` (`--ink-2`, contrast-checked in light and dark), wraps with `overflow-wrap: anywhere`; the order title is never truncated at 360 px |

TASK-0080b: the same `OrderAckLines` on **chart › Medicines** (active rows incl. inpatient and stopped-this-session rows; none
on Past medicines, so no reads for them) and **Summary › Active medicines** (the shown rows, from load step 2 `secondary`),
under the dosing line. Both use `useOrderAckFeature({ read: true })` (the summary passes `read` = step 2), so the probe and
the per-order `GET ?order=` are the same SWR keys as chart Orders (one request per visible order). Read only on both
screens, for scope holders too: Acknowledge stays on chart Orders and Tasks.

## Tap and outcome

One tap = one POST `{order, scope, uuid}`. The client uuid is minted on the first tap (ADR 0014).

| Outcome | Screen | uuid |
|---|---|---|
| saved | toast "Acknowledged. Saved with your name and the time." + **Undo** (DELETE with the response uuid); row shows the line / "Acknowledged" badge | new for the next intent |
| Undo ok / failed | "Acknowledgement undone. {name} is back on the list." / "Couldn't undo, so the acknowledgement is still saved. Check the connection and try again from the order." | – |
| no answer, 5xx, 401 | "Not confirmed. The server did not answer. Tap Try again. It is sent once, so it will not be recorded twice." Button becomes **Try again** | **same** (re-POST; the server returns the first row) |
| 403 | "Not available for your role." Button goes | – |
| 404 | the control disappears (older module) | – |
| 400 uuid used by another record | "Not saved. The server could not confirm this, so it was not sent again. Check the order, then tap Acknowledge to try once more." | new |
| 400 other | "Not acknowledged. This order can't be acknowledged here. It may have been stopped." | kept |
| offline | "Offline. Connect to acknowledge." Nothing sent | kept |

## Dispense warning (warning, never a block)

In the prescription sheet (view and Dispense steps), for orders that can still be dispensed, when no active pharmacist
acknowledgement exists: warning "Not verified by a pharmacist yet." Body (pharmacist scope): "Check the order, then tap
Acknowledge to record that you verified it. You can still dispense." with **Acknowledge**; other dispensers: "Check the
order before you dispense, or ask a pharmacist to verify it. You can still dispense." Verified: "Acknowledged by {name}
(pharmacist) · {time}". Not known yet (loading, error, feature off): no warning.

## Tasks list states

| State | Copy |
|---|---|
| loading | skeleton, "Loading orders to acknowledge" |
| nurse without work location | "Choose where you are working to see the orders to acknowledge there." + **Choose work location** (More) |
| empty | nurse "No orders waiting to be acknowledged at {location}."; pharmacist "No drug orders waiting to be verified."; lab "No test orders waiting to be marked received."; clerk "No referral or follow-up orders waiting to be booked." (no referral order type: "No referral orders to book. On this server referrals are saved as letters, so this list stays empty until referral orders are set up.") |
| 403 | "Not available for your role." (no Try again) |
| error / offline | "Orders to acknowledge didn't load. Try again." (offline: the shared SectionError offline line) |
| 404 | section hidden |
| admin | chips "Whose orders to acknowledge": Nurse · Pharmacist · Lab · Front desk |

## Accessibility

Buttons are 36 px visual with a 48 px hit area (`kit .sm`); named per order ("Acknowledge Amoxicillin 500 mg", "Try
again: acknowledge …", "Undo acknowledgement of …"). "Acknowledged" uses a badge with an icon and text (not colour only).
Errors use `role="alert"`; the list and warning `role="status"`.
