# SEC-REVIEW 2026-12-23: episodes 1.7.6 to 1.7.9 (revision chains) and the phone changes of the day

- **Reviewer:** security agent. I wrote none of this code. Live stack not touched. No real PHI seen.
- **Scope:** `git diff HEAD` (1.7.4 baseline) minus the 1.7.5 parts reviewed on 2026-12-22: `MarServiceImpl`, `MarDao`, `MarSchedule`,
  `MarController`, `MarService`; phone `mar.resource.ts`, `medicines-due.component.tsx`, `medicines-history.resource.ts`,
  `orders.resource.ts`, `utils/errors.ts`, `order-new.component.tsx`. Bugs BUG-0350 to 0356 and 0360 to 0364.
- **Method:** source review, plus 4 probe tests in a scratch copy of the module (`MarFixture`, real `MarServiceImpl`, real
  knowledgebase rules, synthetic data). All 4 passed as described below. I also read the live smoke_v13 evidence for 1.7.9.
- **Product files changed:** SEC comments only (`MarGuard.java`, `MarServiceImpl.java`).

| Part | Verdict |
|---|---|
| Backend 1.7.6 to 1.7.9 (live) | **GO.** No new P1 or P2 |
| Phone (bundle `399877b39c3b`) | **GO** |
| Next deploy | Nothing from this review blocks it |

## Answers to the questions asked
| Question | Answer |
|---|---|
| Can a user record on, or read, another patient's order by naming an earlier order uuid (`obs.order`, `slots[].order`)? | **No.** `earlierSlotHead` returns early when the named order's patient is not the encounter's patient. R1 (`checkPatientAndVisit`) then refuses with "This order belongs to another patient.", and the message has no order number. The chain walk stops at another patient or another drug concept. Shape (b) searches only the encounter patient's active orders. `checkEarlierSlot` checks both the head and the earlier order again. Probes: shape (a) Not given, shape (a) late Given and shape (b) Not given on another patient's chain are all refused with that message. A link from my order to another patient's order is not followed (lineage 1). Naming my own stopped order of another drug is refused (`orderNotActive`). `slots[].order` is only ever set from the patient's own chain |
| Are the chain depth and the 72 h limit enforced on the server? | **Yes.** `CHAIN_MAX_DEPTH` = 10 and `MAX_PERIOD_HOURS` = 72 are server constants in `lineage`. The client cannot change them. Late entry is checked on the dose time (`checkTime`) and, for a carried slot, also on the slot time (`checkEarlierSlot`). The due-list period stays at most 72 h, and the default look-back is capped at 60 h |
| Races around the renewal | SEC-1590 and SEC-1591 (P3) are correct as tagged. The 1.7.9 take-over adds no new race: every path locks the head row before the locking records read, so two saves for one taken-over slot run one after the other. Shape (b) locks the earlier order and then the head, while shape (a) locks only the head, so the lock order cannot deadlock. A deadlock would fail closed anyway |
| Do the guards flush or commit the caller's session? | **No.** The new DAO reads (`getDrugOrdersSince`, `previousDrugOrder`) are FlushMode MANUAL. The records read is the existing MANUAL SQL. I found no new `flush()` or commit in the MAR path. Only one thing is new: shape (b) runs `refresh(UPGRADE)` on the head order. That throws away unsaved changes to that order in the caller's session, but a dose request cannot carry an order change (MarFlushGuard refuses it), so nothing is lost today |
| Do error messages leak another patient's data? | **No.** The new messages (duplicate "on the earlier order ORD-n", PRN limit, `doseMismatch` with the dose text, `orderNotActive` for as-needed or take-over, "entered in error") name only orders of the same chain. The chain is always the encounter patient's. The patient check runs before any of them |
| Can the phone's 1.7.7 fallback `GET /order/{uuid}` be pointed at any order? | Only through the server's own due list (`slots[].order`, the patient's chain). The uuid is URL-encoded and the view is a fixed custom rep. Stock REST already lets a Get Orders holder read any order, so this adds no exposure. The answer is used only to show and send a dose, and the server checks that dose against the order it stores on. On 1.7.8 and later the read never runs, because every slot has an `orderNumber`. It can be removed (P4, no tag) |
| Does the label-token binding still hold when the phone names the earlier order? | **Yes, with one audit gap (SEC-1593, P4).** The token is checked against the order the client named and the encounter patient. Every path where the stored order differs from the named one stays inside the same chain (same patient, same drug concept). The compare uses the stored order's drug facts, so a wrong product still fails. What is missing: the stored label (obs 118) does not record which order the photo was taken for |
| PHI in logs | None. No logging was added in the module or the phone. The phone writes nothing new to browser storage |

## Findings
| # | Sev | SEC | Where | Finding | Owner |
|---|---|---|---|---|---|
| F1 | P3 | SEC-1594 (new) | `MarGuard.java:48` | **SEC-1531 is closed.** `MarFlushGuard` has been live since 1.7.5, and smoke_v13 passed 34/34 on 1.7.5 and on 1.7.9 (`tests/e2e/artifacts/setup-task0074-1.7.9/compare-v12-v13-vs-1.7.8.txt`: 0 rows differ). The guard files have not changed since my 12-22 recheck. Not yet tested live: fhir2 DELETE of a dose, patient merge with doses, and two nested edits of one dose at the same time. fhir2 refusals answer 500, and the OperationOutcome carries `HAPI-0389 ... org.openmrs.api.ValidationException` (internal class names) | schema (+ setup: add to smoke_v13) |
| F2 | P4 | SEC-1592 (new) | `MarServiceImpl.java:1049` (`lineage`) | The walk follows any `previousOrder` link, whatever the child's action. My probe: a NEW order with a previousOrder gets lineage 2. A prescriber could therefore attach a stopped order's missed slots and doses to a new order, although the javadoc says REVISE / RENEW only. The walk also runs one query per step: the ward list and the shape (b) save can run up to 10 reads per active order | schema |
| F3 | P4 | SEC-1593 (new) | `MarServiceImpl.java` `labelCheck` | The label token is bound to the named order, while the dose may be stored on another order of the chain. The stored label does not say which order the photo was for | schema |
| F4 | P3 | SEC-1590, SEC-1591 (existing) | `MarServiceImpl.java` | Confirmed as tagged. Severity unchanged | schema |
| F5 | P4 | none | `mar.resource.ts` `useSlotOrderDose` | Dead fallback on 1.7.8 and later (see above). Remove it when 1.7.7 can no longer come back through a rollback | humanizer |

Also checked, nothing found:
- `checkEarlierSlot` still applies R1 to the head. A voided earlier order is refused.
- Given is allowed only for a dose time while the earlier order was active. A Not given or Held "now" is limited to the
  late-entry window.
- BUG-0362: no slot is carried onto, or recorded through, an as-needed head.
- The take-over skips `isSlot` only when the slot was proven to be an earlier order's slot that is still in its window.
- The due list now reads the records of same-drug orders that ended in the last 24 h. It uses them only for the
  `SAME_DRUG_OTHER_ORDER` flag and returns none of them.
- Phone BUG-0353 to 0355: more fields read (`asNeededCondition`, inpatient orders); `asNeededCondition` is copied into a renewed order, through the existing order save. No new endpoint. `isAlreadyActiveOrder`
  only matches the text and never shows it.

## Bug files
None needed. F1 to F3 are tagged and in the register. If the owner wants F2 fixed before the DRAFT chain rule is signed
off, open a schema bug with "follow only REVISE / RENEW children", because it changes which doses count (clinical logic).

## Register
`make register`: 159 open (P1 3, P2 90, P3 53, P4 13), 0 problems. P1 went from 4 to 3 because SEC-1531 is closed.
`sec-tags.sh`: 0 problems. `phi-scan.sh`: ok (2306 files).
Threat model: `docs/security/threat-models/platform.md` §13n row updated, new §13o (revision chains).
Note: the packaged copy `src/distro/agentic-mrs/...MarGuard.java` still has the old SEC-1531 tag. The register does not scan
it. It will be refreshed on the next publish.

## What blocks production (unchanged by this review)
SEC-1484 (P1, nested-reference writes in stock REST, owner decision through an ADR), SEC-0216 and SEC-0219 (P1, Nostr), plus
the 90 open P2.

## Handoffs
- **schema:** SEC-1592, SEC-1593, SEC-1594 (map fhir2 refusals to 400).
- **setup:** add fhir2 DELETE of a dose and patient merge to smoke_v13.
- **humanizer:** F5, when 1.7.7 can no longer come back.
- **owner:** the DRAFT chain rules (DEFERRED 2026-12-23) are clinical sign-off items, not security items.
