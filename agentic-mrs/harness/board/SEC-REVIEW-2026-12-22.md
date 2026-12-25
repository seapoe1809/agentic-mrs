# SEC-REVIEW 2026-12-22: episodes 1.7.5 (MarFlushGuard) + phone BUG-0340 / 0341, before the dev deploy

- **Reviewer:** security agent. I wrote none of this code. Live stack not touched. No real PHI seen.
- **Mode:** source review, plus the author's tests and my own probes in a scratch copy (H2; core 2.8.10 and 2.9.0-SNAPSHOT).
- **Product files changed:** SEC comments only (`MarGuard.java`, `PendingOrderController.java`).

| Part | Verdict (dev) |
|---|---|
| Backend 1.7.5 | **GO-WITH-CHANGES**: fix M1 first. As built, a clerk can still make a given dose read as unrecorded |
| Phone BUG-0340 / 0341 | **GO** (one small follow-up, S1) |

## Must fix before the deploy (schema)
**M1. An obs or a provider can be moved out of a dose (P1, SEC-1531).** `MarFlushGuard.java:170` and `:174`
- `isPartOfDose` (`:238`) looks only at the record's current encounter. If the same request moves the record to another
  encounter, the guard no longer sees a dose. Core's `ImmutableObsInterceptor` does not help, because it skips every check
  on an obs that is voided.
- Reproduced with only Add Visits + Edit Visits (the clerk role has both):
  - `POST /visit/{visit}` `{"encounters":[{"uuid":<any note>,"obs":[{"uuid":<Outcome obs of the dose>,"voided":true}]}]}`
    is accepted. The outcome is voided and now sits in the note. `MarServiceImpl.java:1519` skips a dose without an outcome,
    so the slot should read unrecorded and the duplicate check should not find the dose: **risk of a double dose**. (I
    checked the rows, not the due list itself.)
  - The same body with `"encounterProviders":[{"uuid":<provider row>,"encounter":<note>}]` leaves the dose with no giver.
- The outcome case also went through with real commits.
- Fix: refuse when the previous **or** the current encounter is a dose. This version, placed before the existing `Obs`
  branch, worked in my scratch copy: it refused both attacks (the outcome one also with real commits), and
  `MarBypassTest` stayed 32/32 on both cores.

```java
} else if ((entity instanceof Obs || entity instanceof EncounterProvider) && previous != null
        && !same(value(previous, names, "encounter"), value(current, names, "encounter"))
        && (isPartOfDose(entity) || MarServiceImpl.isMarType((Encounter) value(previous, names, "encounter")))) {
    noEdit();
}
```

- Add both cases to `MarBypassTest`.

## Should fix (does not block dev)
| # | Sev | Where | Finding |
|---|---|---|---|
| S1 | P3 | `medicines-due-entry.component.tsx:48` | When the dose rules are not loaded (`configured: false`), the row says "No doses due now." It should say recording is not set up, as the Due screen does. Owner: humanizer |
| S2 | P3 | `MarDao.java:60` | Dose members are joined on `obs_group_id` only. Add `m.encounter_id = g.encounter_id`, so a member in another encounter never counts |
| S3 | P4 | `MarFlushGuard.java` | An order can be saved onto a dose encounter (`POST /order` with the dose uuid; accepted in the test) |
| S4 | P4 | `MarFlushGuard.java` | There is no `onDelete` check. I know of no stock route that deletes a dose this way |
| S5 | P4 | `paediatric-dose.component.tsx:44` | A child with no birth date gets the longer weight limit |

S2 and S3 are in the SEC-1555 tag.

## SEC-1484 is confirmed: P2 to P1 (production blocker, not new in this change)
Any object nested in a stock REST body can be edited without the privilege for it. With only the clerk's visit privileges, my
probe re-dated another patient's ordinary encounter and renamed a Location through `POST /visit/{uuid}`. 1.7.5 protects dose
records only. The general fix is to refuse every key except `uuid` in nested references (servlet filter or REST wrapper).
The owner decides which (ADR).

## SEC-1531: P2 to P1, stays open
- Confirmed on the 1.7.4 code that is live: without the interceptor, 17 of the 32 tests fail, through fhir2 and through nested
  references. A clerk login is enough for the visit route.
- 1.7.5 closes the tested routes except M1. I also checked `/patientdiagnoses`, which the author had not: refused.
- Close it only when a build with M1 is live and the smoke checks below pass.

## What I checked in the flush guard
| Question | Result |
|---|---|
| Forge the approval | No route found. It is set only by `MarGuard`, in package-private methods, and holds the exact objects of the checked dose (a void: the encounter uuid) |
| Reuse, or leak to another request | Not seen. With real commits the thread's approval was empty after a save, a refusal and a void. Un-voiding on the same thread was refused |
| Outlive a rollback | No, by reading: `afterCompletion` runs on commit and on rollback |
| Refusal partly stored | Not seen. The check runs before that flush writes, and the error rolls the transaction back. With real commits, the refused re-date left the dose unchanged and no order behind |
| Flush or commit of the caller's session (SEC-1580/1581) | None. The stored row is read on a separate connection, only for detached encounters |
| Daemon bypass | HL7 messages are processed as daemon. In roles v11 only the admin role holds Add HL7 Inbound Queue and Manage Scheduler. Keep it so (SEC-1555 m) |
| New dose nested in `/visit`, `/order`, `/obs` | Accepted but not stored |
| Ordinary saves | Notes, obs edits, visit end and void pass. The added work is a type check per inserted or changed row, plus one read if the encounter is not loaded yet. Speed not measured |

**Do the tests prove their claims?** Yes for the routes they name: they compare database rows, and they fail without the fix.
They missed M1 because no test moves a record out of a dose. Still not covered: MariaDB, the FHIR servlet, concurrent saves,
patient merge.

## Phone
- The row and its request need the `medicine.administer` switch, its privilege, and Get Orders + Get Observations. Tests show no
  row and no request for a nurse without the privilege, or for a pharmacist. The server checks again.
- No new PHI in storage or logs. Session storage holds only the existing "module missing" flag, keyed by path and user uuid.
- If the weight limits do not load, any weight not from today is flagged. A failed weight read no longer shows "No weight
  recorded".
- Deploy note: the `dist` config on disk has no `paediatric` block yet. `npm run build` writes it. Without it every older
  child weight is flagged.

## Tests I ran
| Run | Result |
|---|---|
| Module tests, core 2.8.10 | api 311 (1 skipped), omod 83, `MarBypassTest` 32: 0 failures |
| `MarBypassTest`, core 2.9.0-SNAPSHOT from the local Maven cache | 32/32. I did not compare that jar with the live one |
| `MarBypassTest` without the interceptor, 2.8.10 | 17 of 32 fail, as the author reported |
| My probes, both cores; real commits on 2.9.0-SNAPSHOT | M1 found; refused with the fix above |
| Phone | tsc clean, jest 1925/1925 (145 suites) |

## Live smoke after the deploy (setup)
Use generated patients only. Run `smoke_v12.py` first; its rows must match the 1.7.4 run. Then, with a fresh dose D (recorded by
the nurse), a Visit Note N and their visit V, read D's `encounter`, `obs` and `encounter_provider` rows by SQL before and after
each call.

| # | Login | Call | Expect |
|---|---|---|---|
| 1 | clerk | `POST /visit/V` `{"encounters":[{"uuid":D,"encounterDatetime":<3 h earlier>}]}` | 400, rows unchanged |
| 2 | clerk | the same with `"encounterType":<Visit Note>`, then with `"voided":true` | 400, unchanged |
| 3 | clerk | `POST /visit/V` `{"encounters":[{"uuid":N,"obs":[{"uuid":<Outcome obs of D>,"voided":true}]}]}` | 400, unchanged (M1) |
| 4 | clerk | `POST /visit/V` `{"encounters":[{"uuid":N,"encounterProviders":[{"uuid":<provider row of D>,"encounter":N}]}]}` | 400, unchanged (M1) |
| 5 | doctor | `POST /order`, a test order with `"encounter":{"uuid":D,"encounterDatetime":<3 h earlier>}` | 400, unchanged, no new order |
| 6 | doctor | FHIR `POST /ws/fhir2/R4/Encounter` of the dose type; `PUT /Encounter/D` re-dated; `POST /Observation` into D | error, no new row, unchanged |
| 7 | nurse | `GET /agenticmrs/mar?patient=` after 1-6 | the slot still reads given |
| 8 | nurse | two Givens for one slot at the same time | one 201, one 400 `duplicate` |
| 9 | nurse, doctor | record a dose, mark it entered in error; edit a note; edit an obs (`probe_obsedit.py`) | work as before |
| 10 | clerk | end visit V | 200 |
| 11 | nurse, pharmacist | phone summary | nurse: row opens Medicines › Due; pharmacist: no row and no `/mar` request |
| 12 | nurse | child with an old weight; served UI config | old-weight warning; config has `paediatric.weightMaxAgeDays` |

- In 1-6 a 403 does not count as a pass: the call did not reach the guard. Use a login that has the privilege.
- If any row changes in 1-6, or 9-10 fail: put 1.7.4 back and report.

## Register
`make register`: 155 open (P1 4, P2 90, P3 50, P4 11), 0 problems. P1 went from 2 to 4 because of SEC-1531 and SEC-1484. Threat
model updated: `docs/security/threat-models/platform.md` §13n and §14.

## Handoffs
- **schema:** M1 and its two tests; then S2-S4. **setup:** deploy after M1, then the smoke checks. **humanizer:** S1, S5.
- **owner:** how to block nested edits (SEC-1484) before production.

---
# Addendum 2026-12-22: recheck after the M1 fix, and the phone follow-up

| Part | Verdict (dev) |
|---|---|
| Backend 1.7.5, rebuilt | **GO**, after the two pre-checks below |
| Phone (BUG-0340, 0341, 0342, S1, S5) | **GO**, with one open follow-up (S6) |

SEC-1531 stays open at P1 until the live checks pass. SEC-1484 stays P1 for production.

## Backend
**Artifact.** `agenticmrsepisodes-1.7.5.omod`, sha256 `9b938bed7ad37b4d5ef61e45491a0cc2ba7a0e7349e2d3a8a39943a8ef40e580`, matches the
reported hash. I compiled the current source and compared it with the omod: classes and packaged configuration are identical.
(I have since edited one SEC comment in `MarGuard.java`; no rebuild needed.)

**M1 is fixed.** I ran my probes with the api classes taken from the omod. With real commits, a clerk can no longer take the
outcome or the giver out of a dose, and the due list itself still reads "given" afterwards.

| Change | Could it break something? | Result |
|---|---|---|
| S2: members count only in the dose's own encounter | Hide a real dose | Not for doses recorded through the module: it sets the dose's encounter on every member, and the due list read "given". A dose damaged earlier would stop counting, hence pre-check A |
| S3: no order on a dose | Block ordering | No. Accepted: an order on another encounter, a new note with an order in it, stopping an order that has doses, purging an order. The phone always puts orders in a new encounter; the full system's order basket uses today's Order-type encounter or a new one (read from the image's code) |
| S4: no delete of a dose | Break entered in error, purge, merge | Entered in error works (it voids, it does not delete). Purging an ordinary obs, order or encounter works; purging a dose is refused, as before. Merge not run: it saves encounters rather than deleting them, so S4 should not matter, but moving a dose to another patient was already refused before 1.7.5 |

**Tests**
| Run | Core | Result |
|---|---|---|
| api 311 (1 skipped), omod 83, `MarBypassTest` 44 | 2.8.10 | 0 failures |
| My probes, with and without real commits | 2.8.10 | as expected |
| `MarBypassTest` 44, my probes, real commits | the author's copy of the live core jar (manifest build 5c0f16) | 0 failures, as expected |

- I did not check that copy against the running container (no live probes). Setup can: sha256 `6e888e26c905…`.
- My first review used the Maven 2.9.0-SNAPSHOT, which is a different build. This addendum does not rely on it.
- Still not covered: MariaDB, the FHIR servlet, concurrent saves, patient merge.

## Phone
I ran tsc (clean) and the full jest suite (1940/1940, 146 suites), and tried failed, hanging and offline refreshes on each screen.

| State after a good, empty list | Summary row | Due screen | Ward Medicines | Tasks |
|---|---|---|---|---|
| Refresh fails | "didn't load" | old-list notice | old-list notice | old-list notice |
| Offline | "Can't check doses due" | own offline line | **"No medicines due…", no time** | **"No doses due now…", no time** |
| Refresh hangs | "Checking doses…" | **old list, no notice** | **same as offline** | **same as offline** |
| Rules not loaded | "Not set up yet" | says so | hidden | hidden |

- **S6 (P3, humanizer): the bold cells still read as "nothing due".** Refreshing pauses offline, so no error arrives and no notice
  shows. The app's general offline banner is on screen, but it gives no time. A hanging request shows nothing until it fails. Fix:
  show the notice whenever the list is older than two refreshes, or the phone is offline, as the summary row already does. It is
  not worse than what is live, so it does not block dev.
- **Load times** (`mar.resource.ts:396`): kept in memory only, as request address (contains the patient or ward uuid) and time.
  No names or medicines, and the reads wrote nothing to browser storage. They are **not** cleared on patient change, but each is
  looked up by its own address, so one patient's time cannot show on another. Sign-out loads a new page, which drops them.
  Signing in again on the "Sign in again" sheet does not; that is harmless, as the time still belongs to the list on screen.
- P4: the time is stored before the answer is read, so an unreadable answer would make the old list look newer. Store it after.
- **Recording is unchanged.** The save code was not touched. Recording from an old list still goes through the server checks,
  which refuse a duplicate.
- S1 and S5 are fixed.

## For the owner: no birth date means no weight check (S2, clinical safety)
Confirmed in `MarServiceImpl.java:873`: when the patient has no birth date, `checkPaediatric` returns at once. So a child without
one gets no "weight missing" or "weight too old" stop, **not even for a high-alert medicine**, where the server otherwise refuses
the dose. The due list also leaves out its child warning, so the phone shows no weight line. This is older than 1.7.5. I did not
check how many patients have no birth date. Decide what should happen, for example ask for the birth date, or treat the age as
unknown and require a weight for high-alert medicines. Nothing was changed: this is clinical logic.

## Changes to the smoke list
**Before the deploy (read-only SQL). Both should be 0; if not, stop and report.**
- **A.** Live members outside their dose's encounter (S2 would stop counting them):
  `select count(*) from obs g join concept c on c.concept_id = g.concept_id join obs m on m.obs_group_id = g.obs_id where c.uuid = '3a7d0174-0000-4000-8000-000000000100' and g.voided = 0 and m.voided = 0 and (m.encounter_id is null or m.encounter_id <> g.encounter_id)`
- **B.** Orders already on a dose encounter (stopping one from the full system reuses that encounter and would be refused):
  `select count(*) from orders o join encounter e on e.encounter_id = o.encounter_id join encounter_type t on t.encounter_type_id = e.encounter_type where t.uuid = '5c0a1f57-0074-4a10-9a01-000000000001' and o.voided = 0`

**After the deploy, keep 1-12 and add:**

| # | Login | Call | Expect |
|---|---|---|---|
| 13 | doctor | `POST /order`, a test order with `"encounter":"D"` | 400, no new order |
| 14 | doctor | sign a new medicine order, renew it, stop an order that has doses; phone and full system | work as before |
| 15 | nurse | Due, ward Medicines, Tasks: block `/agenticmrs/mar` in the browser, wait 60 s | "Couldn't refresh. This is the last list from HH:MM." on all three; Try again clears it |

## Handoffs
- **setup:** pre-checks A and B, deploy, smoke 1-15. **humanizer:** S6 and the P4 above. **owner:** the birth-date decision.
