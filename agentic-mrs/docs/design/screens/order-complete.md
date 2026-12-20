# Mark order done (TASK-0073, TASK-0061 cycle 7a, PERSONAS.md §8)

"I carried out this order." The order's fulfiller status becomes COMPLETED through the episodes module 1.7.1
(BUG-0330), which also records who / when in an append-only event. Live 1.6.1 has no endpoint: Mark done is hidden.
Built in `components/order-complete.component.tsx` and `resources/order-complete.resource.ts`; wired into chart Orders
(`chart/chart-lists.component.tsx`). Smoother design system (ADR 0004), copy guide §3.11.

## Purpose and persona

A nurse finishes a nursing or procedure order (dressing change, wound check, a bedside test) and records it from the
order row, one-handed, in one tap. Second user: the admin. Everyone who reads the chart sees "Done by {name} · {time}".

## Who sees the button

All must say yes, otherwise there is no button (the Done-by line still shows):
0. the module endpoint answers: `GET /agenticmrs/order/{uuid}/completion` of one order on the list (first COMPLETED
   non-drug row, else the first eligible row) = 200. A 404 (module older than 1.7.1) or 403 is remembered for the
   browser session (one request, BUG-0210 pattern): no button and no Done-by line.
1. persona switch `order.complete` = 1: nurse 1, admin 1; doctor, mid-level, pharmacist, lab tech, clerk 0 (the persona
   files' `proposed_show`, moved to `show`). Switch default 0 for unmatched users.
2. session privileges `Edit Orders` + `Get Orders` (`shell/button-privileges.ts`). **The nurse has no Edit Orders until
   roles v10**, so she sees nothing until then.
3. the persona's `order_policy.order_types` covers the row's group (tests -> `lab`, other orders -> `other`); a drug-only
   persona never sees it (`persona-policy.ts` BUTTON_ORDER_TYPES).
4. the row is eligible (`completeEligible`):

| Row | Mark done? | Why |
|---|---|---|
| Drug order (Meds) | never | completed by Dispense (pharmacist) and, later, Medicine given (`medicine.administer`, MAR design pending). A nurse "done" on a drug order would hide it from Dispensing. |
| Other order (nursing / procedure, CIEL 5622 "Other" + words) | while not closed: none, RECEIVED, IN_PROGRESS | the main use |
| Test order (Labs) | only before the lab starts it: none, RECEIVED | bedside / point-of-care tests. Once the bench says In progress the lab owns it (Laboratory › Enter results); results still go in through Laboratory or Add result. |
| COMPLETED, DECLINED, EXCEPTION, ON_HOLD | no | someone finished, refused or paused it |
| stopped on this screen | no | – |

Tasks › Orders to acknowledge rows have no Mark done: the pending list carries no order type or fulfiller status, and a
row tap already opens the patient's Orders (2 taps from Tasks to Mark done).

## Data shown

Under the row, with the other row actions: **Mark done** (secondary, small, ≥ 48 px target), then "Done by {name} ·
{time}" once done, from the server's event (`event.user.display` + `event.date`, shown as clinical date-time "Today
10:42"), never from comment text. Shown only when the server says `done` (the latest step is a Mark done AND the order
still reads COMPLETED); a test the lab bench completed has no event and shows no Done-by line. **Undo** (ghost, small)
sits next to the line only while `canUndo` (own Mark done within 24 h, or the admin-only undo-any privilege). The status
badge already reads "Completed" (icon + word).

## Tap budget

| Step | Taps |
|---|---|
| Patient chart › Orders › Mark done | **1** (no sheet) |
| Undo | 1 (in the toast, 8 s, paused while hovered or focused; or next to the Done-by line while `canUndo`) |

No comment sheet. Findings go where they already go (nursing note, vitals); asking for an optional note on every tap costs
a tap for the rare case. Revisit if nurses ask for it (DEFERRED 2026-12-19 TASK-0073).

## Write (episodes 1.7.1, BUG-0330 contract)

`POST /agenticmrs/order/{uuid}/complete {"uuid": <client v4 uuid>}` (no comment from the phone). The answer is read, not
the 2xx: saved only when it says `done` and `fulfillerStatus` COMPLETED; the toast offers Undo only when `canUndo`.

Undo: `POST /agenticmrs/order/{uuid}/undo-complete {"event": <uuid of the Mark done>}`. The server restores the exact
earlier status and comment (null included) and refuses when the order changed since; undone only when the answer no
longer reads done.

Duplicate-safe (ADR 0014): Try again after an unknown outcome sends the same client uuid; the server returns the first
event and writes nothing. If it answers `alreadyDone`, the phone reads `/completion`: our own event = saved.

## States

| State | Screen |
|---|---|
| loading / empty / list error | the Orders list's own states (unchanged) |
| saving | button reads "Saving…", disabled |
| saved | toast "Marked done. Saved with your name and the time." + **Undo**; button goes, Done-by line appears; lists reload |
| Undo ok | "Undone. {name} is not marked done." |
| Undo 400 `changedSince` | "Changed since, not undone. Someone updated this order after it was marked done. Check the order." |
| Undo 400 `nothingToUndo` | "Nothing to undo. This order is no longer marked done." |
| Undo 403 | "Not undone. Only the person who marked it done can undo it, within 24 hours." |
| Undo no answer | "Undo not confirmed. The server did not answer. Tap Undo on the order to try again." (a repeat returns the same UNDONE event) |
| Undo other refusal | "Couldn't undo, so the order is still marked done. The list was reloaded: check the order." |
| no answer, 5xx, 401 | alert "Not confirmed. The server did not answer. Tap Try again. It is sent once, so it will not be recorded twice." Button becomes **Try again** (primary) |
| 403 | "Not available for your role." Button goes |
| 400 `drugOrder` | "Not marked done. Medicines are completed by Dispense or the medicine round, not here." |
| 400 `notActive` | "Not marked done. This order is stopped or expired. The list was reloaded." |
| 400 `alreadyDone` | "Already marked done by someone else. The list was reloaded." |
| 400 `invalid` | "Not marked done. The server could not accept the request. Tap Mark done to try again." (a new uuid) |
| 404 / other refusal | "Not marked done. This order may have been stopped or changed. The list was reloaded: check the order." The list reloads |
| module older than 1.7.1 | no button, no Done-by line |
| offline | "Offline. Connect to mark this done." Nothing sent |

## Components

`Button` (kit), `Alert` (role=alert under the button), toast with action (`showToast`), `ListRow` `extra` slot (same
slot as Stop / Acknowledge). Reuses the order-ack row pattern (components/order-ack.component.tsx).

## Accessibility

Accessible names "Mark {order} done", "Try again: mark {order} done", "Undo mark done for {order}". Status is icon + word.
The alert is announced (role=alert). No colour-only signal.

## Security notes

- SEC-1520 closed on the phone (BUG-0330): the Done-by line is the server's event, not client text.
- SEC-1521 (P2, AUTHZ) stays for the stock `POST /order/{uuid}/fulfillerdetails` path: any Edit Orders holder can still
  set any order's fulfiller status there (no event). The module path refuses drug / inactive orders server-side.
- SEC-1561 (P3, AUDIT, module): event rows are not tamper-evident; the stock path writes no event.

## Handoffs

- setup (roles v10): add `Edit Orders` to `Organizational: Nurse` (admin already has it). Backup, smoke (`POST
  /agenticmrs/order/{uuid}/complete` as the nurse persona on a synthetic "Other" order = 200, then Undo = 200 and the
  status reads back as before), rollback ready. Deploy episodes 1.7.1 first (live 1.6.1 hides the button). Re-run
  `dryrun_v4.py --live` (the button map now has `order.complete` -> ORDER_COMPLETE).
- ui-tester: nurse after v10 (button on Other + unstarted test rows, none on drug rows), doctor (Done-by line only),
  pharmacist (none), offline, Undo.
