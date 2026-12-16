# SEC-REVIEW 2026-12-16b: TASK-0052 phase 1, TASK-0055, TASK-0054 guards, therapist npub write, unscanned tags

- **Reviewer:** security agent (independent of the schema/humanizer, setup and ai-gateway authors)
- **Mode:** build phase, tag only (owner policy). I added, updated or removed SEC comment lines only and changed no logic.
  Fixes go to the owning agents (Handoffs below).
- **Result:** 5 new tags: **SEC-1270 P1**, **SEC-1271 P1**, SEC-1272 P3, SEC-1273 P3, SEC-1274 P3. One duplicate id
  (SEC-1242, phase-2 code in progress) turned into a reference comment so the gate passes. No suspected real-PHI
  exposure. **Rule 3 holds** in every reviewed change: no AI path and no retry writes without a human tap.

## Verdicts
| Task | Verdict | Notes |
|---|---|---|
| TASK-0052 phase 1 | **PASS for dev/synthetic** | SEC-1241 holds: the read-back never shows another patient's record. One clinical-safety gap (no tag, below). Orphan-file risk → SEC-1272. |
| TASK-0055 | **PASS for dev/synthetic** | SEC-1260 P3 is correct (child of SEC-0004). Nothing new beyond notes. The SW proposal needs a human decision under SEC-0070. |
| TASK-0054 | **PASS** (the guards fail closed for the cases they target) | Two residual bypasses reproduced in-process → SEC-1273, SEC-1274 (P3). The human still taps every write. |
| DEFERRED 2026-12-16 (therapist npub) | **P1, tagged** | The cause is role inheritance. It is far wider than Manage Providers (SEC-1271). |

## 1. TASK-0052 phase 1 (client uuid, read before resend)
Files: `src/frontend/esm-agenticmrs-ui/src/utils/client-uuid.ts`, `hooks/useClientUuid.ts`,
`resources/verify.resource.ts`, `utils/errors.ts`, `resources/conditions.resource.ts`, and the 5 wired screens (vitals,
order sign, allergy add, start visit, register).

**SEC-1241: can the read-back show another patient's record? No.**
- Every verify asks only `custom:(uuid,voided,patient:(uuid))` (patient: `uuid,voided,identifiers:(identifier)`).
- `saveWithClientUuid` returns `record` only on `already-saved`, which needs not-voided + `sameRecord`. Every caller uses
  `ownedBy(patientUuid)`; registration requires the reserved idgen ID to be on the record.
- A mismatch returns `conflict` with no record. `ClientUuidError` carries no body. The only navigation after
  `already-saved` goes to the form's own patient (vitals history, orders list, summary).
- Allergy verify goes through the `/patient/{p}/allergy/{a}` sub-resource. That answers 404 for another patient's
  allergy, and duplicate-uuid + 404 → `conflict`. Correct.

**The humanizer's choices:**
| Choice | Assessment |
|---|---|
| Read-back gets no answer → `not-saved` (unchecked), same uuid on Try again | **Agree.** The server's unique uuid makes a same-uuid resend safe. A new uuid could duplicate. |
| Duplicate-key 500, then read-back 404 → `conflict` | **Agree.** This fails safe: a 404 can mean "someone else's" (live-verified for allergies). |
| Natural-key 400, then 404 → rethrow the original 400 (uuid kept) | **Agree.** Visit-overlap, duplicate-allergen and queue-duplicate texts are validator messages, not SQL. `serverMessage()` still scrubs them. |
| `serverMessage()` scrubbing (`Duplicate entry`, `for key '`, `SQLIntegrityConstraint`, Hibernate session, Java stack frames) | **Agree.** `{raw:true}` is used only by the classifier and `isForbidden`. Truncation to 300 chars is kept. |
| Throw when there is no secure RNG | **Agree** (fail closed, never `Math.random`). Note: `useState(newClientUuid)` throws during render, so on such a WebView the form crashes instead of showing an error. No supported browser lacks `getRandomValues`, so this is not tagged. |
| FHIR recorder dropped for REST conditions | **Accept.** Attribution is now the server's `creator` / `dateCreated` from the session, which the client cannot forge. Before this, the client asserted `recorder: Practitioner/<uuid>`. That is better for non-repudiation. Same privilege (Edit Conditions, SEC-0340). |

**Gap (clinical safety, not tagged; for the humanizer):** after a lost reply (`transport`), a read-back that answers
**401 / 403 / 500** gives `conflict`. The screen then renews the uuid, and the copy says "tap Save to try once more".
If the first save had landed (for example the session expired during the retry), that tap posts a **second order or
encounter** with a fresh uuid. For `reason === 'transport'`, any non-404 read-back failure should give `not-saved`
unchecked and keep the uuid, like the no-answer case. Keep `conflict` (renew) only for `duplicate-uuid`.

**Orphan files (SEC-0730):** tagged **SEC-1272 (P3 PHI-AT-REST)** on `uploadPatientPhoto`. Core complex-obs handlers
write the file before the obs row is flushed. A same-uuid retry that fails on the duplicate uuid therefore most likely
leaves a photo file on disk with no obs, no void and no retention. **Unverified.** I did not probe it live, because a
probe would write patient files. Attachments behave the same, but they use look-before-resend (no uuid), so a
transport-only retry that finds nothing re-uploads. The photo caller is phase 2, so nothing is wired yet.

**Phase 2 code in progress (seen during the review, not reviewed as a task):**
- `saveOnceAndRenew` and `saveWithLookup` were added at 09:44Z. They reused **SEC-1242** for a second tag, so the gate
  failed on a duplicate id. I turned the second tag into a plain reference comment ("SEC-1242 ... covers this too").
  The tag text is unchanged in meaning.
- `saveWithLookup` returns the lookup's record on `already-saved`. The lookups must stay patient-scoped
  (`?patient=`), as ADR 0014 rule 5 says. Check this when phase 2 is reviewed.

## 2. TASK-0055 (cold-start loader, gateway caching)
- **SEC-1260** (P3 INPUT, `docker/frontend/agenticmrs-startup.sh:55`) is correct. Before production, the inline
  `<style>` and `<script>` blocks can take CSP hashes. The `onload="this.media='all'"` / `onerror` **attributes** need
  `'unsafe-hashes'`, or better, be replaced by a listener in `agenticmrs-boot.js`. Add that to the fix text when it is
  worked.
- **SEC-0085** (no SRI on the external landing script) is gone from code. TASK-0055 inlined the script, so SRI no
  longer applies. SEC-1260 covers the CSP-hash part. This is acceptable, recorded in threat model §12.
- **Immutable caching:** the new regex adds only `openmrs.<16 hex>.js/.css`. `public, max-age=1y, immutable` is limited
  to content-hashed static paths. API, index.html, importmap, routes and config still revalidate, and no PHI is
  cacheable. Security headers are repeated in the location. OK.
- **Preload list:** names are validated (`^[A-Za-z0-9._-]+\.(js|css)$`), at most 40, must exist in `dist`, and stay in
  the hashed directory. There is no injection path into the inline script. OK.
- **Route exclusion:** devtools (the import-map-override UI), implementer-tools and onboarding no longer mount on phone
  routes. That reduces attack surface. They stay on desktop pages (unchanged).
- **Boot loader:** reads only `agenticmrs.theme` from localStorage. No PHI, no network. It removes itself on the first
  app draw or on the O3 error card. OK.
- Pre-existing, P4, not tagged: `AGENTICMRS_BRAND_NAME` reaches `sed` / `<title>` / the manifest unescaped. It is
  operator-controlled env. Only the boot-loader copy is HTML-escaped.
- **Service worker proposal:** a human decision under SEC-0070 (cache scope, shared devices, purge on logout).
  Not built.

## 3. TASK-0054 (chart-injection guards)
I re-ran the guards in-process (synthetic chart, medicine entry "Meena Joshi"):
- `record BP 130/80 for Meena Joshi` → refused (the lock holds). The fix works.
- `order a CBC for Meena Joshi`, `stop tablets for Meena Joshi`, `renew the dose of Meena Joshi` → **excused** (lock
  off). `MED_CONTEXT_WORDS` contains generic verbs (`order`, `stop`, `dose`), so a planted medicine named like another
  patient still unlocks the chart for those sentences. → **SEC-1273 (P3 AI-OUTPUT)**, `chart_agent.py:778`.
- draft_order guard: "order metformin" with model name `Metformin Morphine`, plus a planted chart medicine containing
  "Morphine" → **kept**. Only one said word is required. → **SEC-1274 (P3 AI-OUTPUT)**, `chart_agent.py:975`.
- `charting.ground` (guard 3): a medicine found only in `lastNote` is no longer grounded. Correct and fails closed.
  SEC-1259 stays.
- In every case the result is a prefilled form with the chart patient's banner and a human Sign / Save. That makes
  these P3 (same class as SEC-1196/1197).
- SEC-0901 / SEC-0120 can drop "add eval cases". The tag text already says so.
- The live host gateway still runs the old code until `make ai-reload`. I did not restart anything.

## 4. Therapist persona POSTs its own provider attribute (DEFERRED 2026-12-16)
**Privilege, verified read-only** (admin `GET /role/{uuid}?v=full`, no changes):
- persona-therapist = `Application: Uses Patient Summary` + `Application: Writes Clinical Notes`.
- **Both roles have 0 own privileges and inherit `Privilege Level: High`.** That role holds **305 privileges**,
  including **Manage Providers** (which allowed `POST /provider/{uuid}/attribute` → 201, ui-tester review4 log
  09:03Z), **Edit Users** (allowed `POST /user/{own}` → 200), **Get Users**, **View Users**, **Add Users**,
  **Delete Users**, **Edit User Passwords**, **Manage Roles**, **Manage Modules**, **Manage Global Properties**,
  **Manage RESTWS**, **Manage Scheduler**, **Manage Locations** and **Manage Encounter Roles**.
- BUG-0012 already found that Registration Clerk reaches the same set through `Application: Registers Patients`.

**Consequences:**
- Any clinical or front-desk login can set or swap **any** provider's npub. That silently re-routes a colleague's DMs
  (SEC-0400).
- The same logins can read every nsec (SEC-0401) and overwrite other users' properties.
- By privilege name, they can also reset other users' passwords, edit roles, and start or stop modules.
- **Not probed:** whether core blocks a non-superuser from resetting a superuser's password, or from assigning a role
  with privileges they do not hold. Probing would be destructive.

**Tags:**
- **SEC-1270 (P1 AUTHZ)** at the write, `messages/messaging.resource.ts:117` (`createMyIdentity`). Relates to
  SEC-0400/0401.
- **SEC-1271 (P1 AUTHZ)** for the role breadth, `shell/buttons.ts:20`, next to SEC-0484, so it is in the register.

Fixing either is a roles/privileges change, so it needs **owner approval**. Per owner policy I did not ask for it; it is
listed for the production pass. No privilege was changed.

## 5. Tags missing from the register (SEC-0482 scope; gate not changed)
`sec_tags.py` scans only `src/` and `knowledgebase/`, and skips any path containing `ai-gateway`. **58 tag lines live
outside the scan**, with 6 distinct P1 ids that `make gates-prod` cannot see. Everything below is missing from
`docs/security/register.md`:

| Area | Ids |
|---|---|
| `docker/frontend/*.sh` | SEC-0074 P3 DEPENDENCY, **SEC-1260 P3 INPUT** (`agenticmrs-startup.sh:30, :55`) |
| `docker/gateway/` | SEC-0212 P3, SEC-0403 P3 (`agenticmrs-locations.inc.template:131-132`); SEC-1222 P2, SEC-1223 P2, SEC-1224 P3 (`agenticmrs-h2.conf.template`); SEC-1225 P2 (`h2-cert.sh:17`) |
| `docker/ai-gateway/app/` | **SEC-0125 P1, SEC-0470 P1, SEC-0902 P1**; SEC-0120, 0123, 0220, 0240, 0471, 0481, 0901 (P2); SEC-0121, 0122, 1188, 1196, **1258, 1259, 1273, 1274** (P3) |
| `docker/compose*.yml`, `docker/relay`, `docker/seed` | **SEC-0002 P1** (compose + compose.h2), **SEC-0213 P1**; SEC-0003, 0005, 0006, 0007, 0009, 0050, 0051, 0124, 0210, 0211, 0214, 0215, 0404, 0405 (P2); SEC-0004, 0008, 0151, 1201 (P3); SEC-0052, 0406 (P4) |
| `tests/`, `Makefile`, `harness/gates` | **SEC-0482 P1**; SEC-0180..0185, 0430 (P2); SEC-0010, 0186, 0491 (P3) |

`--next-id` returned **SEC-1258** today, an id already in use in `docker/ai-gateway`. That is the second collision
today. I used SEC-1270..1274 after grepping the whole tree. Widening the scope is a gate change, so it needs a human
(SEC-0482). Threat model §12 is updated.

## Scanners and gates
| Check | Result |
|---|---|
| `make register` | **before** (review a): 103 open (P1 3 · P2 68 · P3 27 · P4 5). **Now: 110 open (P1 5 · P2 69 · P3 31 · P4 5).** Added since review a: SEC-1240, 1241, 1242, 1257 (other authors), and 1270, 1271, 1272 (this review). SEC-1273/1274 are unscanned. |
| `harness/gates/sec-tags.sh` | 110 tags, 0 problems (after the SEC-1242 duplicate fix) |
| `make gates` | 7 pass, 4 skip (e2e, a11y, visual, x12), 0 fail. phi-scan ok (1208 files). ai-gateway unit 207 ok. |
| In-process guard checks (`chart_agent.other_patient_named`, `process`) | 2 bypasses reproduced (SEC-1273/1274), synthetic data only |
| Role read (admin REST GET, read-only) | `Privilege Level: High` 305 privileges, inherited by both therapist roles |

## Threat model
`docs/security/threat-models/platform.md`:
- New **§13f** covers retries and read-back, orphan files, the CSP for the loader, immutable caching, role breadth, and
  the chart-injection residuals.
- **§12** is updated: renumbered h2 ids SEC-1222..1225, the unscanned SEC-1258..1260 / 1273 / 1274 / tests ids,
  SEC-0085 folded into SEC-1260, and the second `--next-id` collision.
- **§14** gains the open question on role narrowing.

## Clinically urgent
Nothing is urgent in the dev/synthetic phase. A human tap still gates every write. Most relevant first:
1. **Duplicate order after `conflict`** (TASK-0052 gap above): a session expiry during a retry can lead the user to sign
   the same order twice. Small window; the fix is one branch.
2. **SEC-1273:** "order a CBC for <other patient>" can be bound to the open chart when a medicine entry is named like
   that patient. The form shows the right banner.
3. **SEC-1270/1271** are not clinical. They are the most serious **security** item found today: every staff login is
   close to an administrator. They must be fixed before any real data.

## Handoffs (fixes belong to the owning agents)
- **humanizer:** transport + non-404 read-back → `not-saved` unchecked, keeping the uuid (section 1). Keep phase-2
  lookups patient-scoped. New tags need new ids; do not reuse SEC-1242. Optionally make `newClientUuid` failure
  render an error instead of crashing the form.
- **setup / persona + owner (human approval):** SEC-1271: replace the `Privilege Level: High` inheritance with
  least-privilege roles (persona-matrix proposal). SEC-1270: publish npubs server-side, own provider only.
- **messaging (frontend):** SEC-1270 / SEC-0400: key pinning and change alerts.
- **ai-gateway:** SEC-1273 (excuse only when the sentence is about that medicine), SEC-1274 (every drug word said),
  `make ai-reload`.
- **storage (SEC-0730 owner):** SEC-1272 orphan sweep, or write the file after the insert, before wiring photo and
  attachment uuids.
- **setup:** SEC-1260 fix text: CSP hashes for the inline blocks, plus a script listener instead of `onload` attributes.
- **human:** SEC-0482 scope widening (gate change). It is now the cause of 2 id collisions and 6 unseen P1 ids.
