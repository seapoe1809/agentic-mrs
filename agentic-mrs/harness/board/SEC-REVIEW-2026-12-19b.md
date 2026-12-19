# SEC-REVIEW 2026-12-19b: cycle 4 cosign (TASK-0070) + order acknowledgement (TASK-0065/0066), live on episodes 1.4.1 + roles v8

- **Reviewer:** security agent, independent of schema, humanizer, setup and ui-tester (the authors).
- **Mode:** build phase, tag only. On the live stack I ran GETs only, plus requests built to fail before any write:
  validation 400s, 404s on random uuids, 403s. Script: `/tmp/secrev-20261219b/probe.py` (outside the repo). It reads
  credentials from `tests/e2e/.personas.local` through curl's stdin and never prints them. Read-only SQL was limited to
  counts and uuids. VERIFY28 ran at the same time, and I did not touch its 4 PENDING rows apart from GETs. After the run:
  0 pending rows for my probe patient, 0 by persona-nurse, 0 acks, and `agenticmrs.lastCosigner` unchanged by me.
  Product files: SEC comment lines only. Nothing committed or pushed.
- **Verdict: OK for dev, with changes needed before cosign leaves dev: 2 new P2 (SEC-1473, SEC-1474), no P1.** The
  authorization core is sound and enforced on the server. The gap is basket integrity, i.e. what the cosigner signs vs
  what the cosigner sees. It is cheap to fix in the next module bump (schema).
- No suspected real-PHI exposure. The data is Synthea or generated.

## 1. Code review (episodes module as deployed: 1.4.1)
Files: `PendingOrderController`, `PendingOrderServiceImpl`, `BasketJson`, `PendingOrderDao`, `OrderAckServiceImpl`,
`OrderAckResource`, `OrderAckPendingController`.

**Authz: correct, checked twice.** Each endpoint is guarded by `@Authorized` on the service interface and again by a
`requireAll` in the impl.
- Reads need Get Orders + (Submit or Cosign).
- Submit needs Submit Orders For Cosign + a provider record.
- Cosign / return need Cosign Orders + Add Orders + a provider record. The caller must also be the named cosigner's
  person or hold Cosign Any Order.
- Self-cosign is refused: same user = 403 at cosign, same person = 400 at submit.
- Withdraw is submitter-only, while PENDING.
- The inbox / sent lists are forced to `me`. `?cosigner=doctor` = 400.

**Orderer and patient: correct.** `BasketJson.forCosign` drops uuid / orderer / patient / encounter / dates /
orderNumber, forces the orderer to the acting provider and the patient / visit to the row's, and rebuilds the encounter
providers. The service then re-checks orderer + patient on every built order before the save. `onlyFields` is applied
on every body, so `orderer` in a body = 400.

**Concurrency / idempotency: correct.**
- `SELECT … FOR UPDATE` (refresh with `LockOptions.UPGRADE`) runs before the status check.
- A repeat cosign returns `alreadyCosigned`.
- Encounter + row + events are saved in one transaction (an APIException rolls everything back).
- A client uuid reused by another user (or for another patient) = 400.
- P4: two parallel first submits with the same uuid would hit the DB unique key (500, not 200).

**q= search: safe.** `%`, `_` and `\` are stripped, then a minimum of 2 / maximum of 50 chars and a maximum of 20 rows.
HQL uses bound parameters only. The fixed fragments are chosen by an enum, and no request text is concatenated. The
live quote probe `lo' or '1'='1` = 200 with 0 rows.

**Error messages:** no stack traces. The module's `clean()` envelope was checked on every probe, including the
anonymous 401. The messages echo only the caller's own input, or core's order message to the cosigner.

### Findings
| Id | Sev | Cat | Where | Finding |
|---|---|---|---|---|
| **SEC-1473** | **P2 new** | INPUT | `BasketJson.java` (validate, order loop) | Order-level keys are not allow-listed. Every REST-creatable order property passes into the signed order: `fulfillerStatus`, `fulfillerComment` (REST 2.2), `accessionNumber`, `orderType`, `scheduledDate` + urgency, `commentToFulfiller`, `orderReason`, `dosingType` FreeText + `dosingInstructions`, `brandName`, `dispenseAsWritten`, `specimenSource`, `laterality` (javap of `OrderResource1_10`, `OrderResource2_2`, `Drug/TestOrderSubclassHandler1_10` in webservices.rest 3.6.0). The phone's one-tap Cosign shows only `describeBasket()` lines (name, dose, route, frequency, duration, PRN, instructions). So the cosigner can sign, for example, a test order already marked COMPLETED, or a free-text dose they never saw. |
| **SEC-1474** | **P2 new** | AUTHZ | `BasketJson.java` (REVISE check) | `previousOrder` is only checked for presence. Core 2.9.0-SNAPSHOT (the live jar, sha256 = my copy) `OrderServiceImpl.saveOrder` stops a REVISE's previous order after matching orderable / order type / care setting / class. It never checks the patient. A nurse (no Add Orders, cannot stop orders) can submit, for patient A, a REVISE of drug X whose previousOrder is **patient B's** active drug-X order. The line reads "REVISE <drug>", and the cosign then stops B's medicine under the doctor's name. It needs an authenticated submitter, a hand-made REST body and the cosigner's tap, and it is fully attributable, so P2 (not P1). It is a privilege escalation for the nurse only: Add Orders holders can already discontinue any order. |
| P4 | hygiene | | | `uuid … is already used by another record` confirms that a pending uuid exists. 401 / 403 bodies list the required privileges (stock REST). `?patient=` and the inbox still list PENDING rows of **voided** patients (VERIFY28's), and cosign does not re-check that the patient is voided. A second user account of the same person is not detected at cosign (submit checks the person). `pending-order.resource.ts:30` says "not deployed yet". |

**In-flight work, not reviewed:** TASK-0071 (mid-level supervising provider) is being edited in the same module files on
top of 1.4.1: new `SupervisorService` / `SupervisorServiceImpl`, a third encounter provider at cosign, and
`BasketJson.addEncounterProvider`. My comment edits apply cleanly next to it. **It needs its own security review before
deploy.**

## 2. Live probes (episodes 1.4.1, roles v8)
- Anonymous `/pendingorder`, `/cosigners`, `/orderack/pending`: 401, no stack trace.
- **Reads (SEC-1460):** `GET ?patient=` and `GET /{uuid}` = 200 with basket + note + events for nurse, persona-nurse,
  doctor and mid-level, including **non-parties** (persona-nurse, doctor and mid-level on a nurse → admin-cashier row).
  Pharmacist / lab_tech / clerk / therapist = 403, noaccess = 403. Limit 100000 is capped to 200.
- **Cosigner search:** `q=lo` / `LO` return 3 eligible rows. `%%`, `_o`, `l%`, `\\` = 400 (fewer than 2 letters left).
  The quote probe returns 0 rows. `limit=1000` is capped to 20. Pharmacist = 403, clerk `default` = 403.
- **Submit validation (live patient, each 400 before the save):** these all return 400: `diagnoses` / `form` at the top
  level, non-empty obs, DISCONTINUE, REVISE without previousOrder, `referralorder`, an order for another patient,
  `basket.patient` ≠ `patient`, no orders, 51 orders, unknown visit / location / cosigner, self as cosigner, a note over
  1024 chars, `orderer` in the body, a basket that is not an object. Pharmacist / doctor submit = 403.
- **Decide on unknown rows:** cosign / return / withdraw = 404. Pharmacist = 403. `orderer` in a cosign body = 400
  before load.
- **Order ack:** nurse and lab_tech `POST scope=pharmacist` on a test order = 400 "the pharmacist scope acknowledges drug
  orders only", i.e. **the privilege passes for the pharmacist scope** (SEC-1372 is live; I did not POST on a drug
  order because that would write). Nurse and lab_tech read the clinic-wide pharmacist list (19), and the pharmacist reads
  `scope=nurse` for any location it names (SEC-1370 is live). Clerk / doctor pending = 403. Clerk / therapist
  `GET ?order=` = 200 (Get Orders, by design).

## 3. Re-rates and tag checks
| Id | Old -> new | Reason |
|---|---|---|
| SEC-1460 | **P2 -> P3** | The readers are nurse / doctor / mid-level / admin only, who already read every patient's real orders and chart through core. There is no cross-patient listing: own lists only, and `?patient=` needs the uuid. It follows B3 chart scoping. |
| SEC-1470 | **P2 -> P3** | The phone side of SEC-1460. The sign-out cache drop stays in the text. |
| SEC-1420 | **P3 -> P4** | Server-side cosign is live and the nurse has no Add Orders (closure checked). What is left is the roles-verify gate (SEC-1271). |
| SEC-1461 / 1472 | P2 kept | Cosign Any Order is held only by Privilege Level High / Full + the 5 admin roles (and the System Developer superusers). There is still no reason, no flag and no notice. |
| SEC-1462 | P2 kept | Basket JSON is kept forever. VERIFY28's voided-patient rows show the retention gap. |
| SEC-1463 | P2 kept | Reads are not audited, and the events are plain rows. |
| SEC-1471 | P2 kept | One decision with SEC-0320 (TASK-0069 K3 / F1). |
| SEC-1370 / 1381 | P2 kept, text: confirmed live | This is cross-patient listing that core Get Orders does not give. |
| SEC-1372 / 1380 | P2 kept, text: confirmed live | A nurse can forge a "pharmacist" verification that suppresses the Dispense warning. |
| SEC-1371 | P2 kept | No change. |

## 4. Roles v8 (read-only REST closure over 34 roles / 20 users, `/tmp/secrev-20261219b/check.py`)
- Only the admin chain reaches Privilege Level High / Full. No persona login (doctor, nurse, mid-level, pharmacist,
  lab_tech, clerk, therapist, test clinicians) holds any admin-class privilege (Edit Users, Get Users, Manage Roles /
  Privileges / Providers / GP / Modules / Scheduler ...). Authenticated holds none.
- **Nurse (nurse, persona-nurse): no Add Orders.** It holds Submit + Get Orders + Acknowledge, and no Cosign / Cosign
  Any.
- **Cosign Any Order: admin only** (super_admin, persona-clinicadmin via System Administrator; admin / persona-sysadmin
  as superusers).
- Cosign Orders: doctor / mid-level / test clinicians / admins. All of them hold Add Orders.
- Note: the **pharmacist holds Add Orders** (granted back in v7, TASK-0067; SEC-1447 P2, out of scan). The pharmacist is
  not an eligible cosigner (no Cosign Orders).

## 5. TASK-0069 additions
New section **V8** (K1-K5):
- K1: basket integrity (SEC-1473 / 1474).
- K2: admin override reason + flag + notice + `?cosigner=any` (SEC-1461 / 1472).
- K3: e-signature at cosign, decided with SEC-0320. CMS PIM ch. 3 §3.3.2.4 accepts an authenticated electronic
  signature. DEA EPCS 21 CFR 1311 requires 2FA for controlled substances.
- K4: read scoping re-rates, with SEC-1370 / 1381 / 1372 / 1380 confirmed live.
- K5: basket retention, voided-patient rows, read audit and tamper-evident events (SEC-1462 / 1463).

## 6. Register and gates
- `make register`: **137 open (P1 2, P2 86, P3 42, P4 7)**. sec-tags: 137 tags, 0 problems.
- `KB_SYNC_OUT=/tmp/secrev-20261219b/kbsync make gates`: **7 pass, 4 skip, 0 fail** (schema-drift PASS, 259 tables).
- The threat model `docs/security/threat-models/platform.md` has a new §13j (cosign + order ack).

## Handoffs
- **schema:** SEC-1473 + SEC-1474 in the next episodes bump (allow-list the order keys, check `previousOrder` at submit
  and at cosign, show "replaces" and every clinical field in `lines`; tests for a cross-patient REVISE and a smuggled
  fulfillerStatus). Later: K2 server half, K5. Then send TASK-0071 to security review before deploy.
- **humanizer:** show the full lines / "replaces" once the server sends them. Fix the stale "not deployed" comment in
  `pending-order.resource.ts`.
- **owner:** K3, the e-signature policy for Sign + Cosign (authentication = human approval).
