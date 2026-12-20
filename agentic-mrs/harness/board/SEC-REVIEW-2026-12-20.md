# SEC-REVIEW 2026-12-20: episodes 1.6.0 internal consults (TASK-0072, ADR 0017), source only

- **Reviewer:** security agent. I did not write any of this code. Schema wrote it.
- **Mode:** source review only. 1.6.0 is built but not deployed, and the live server runs 1.5.2. I sent no requests to the
  live stack. I disassembled the fhir2 4.3.0 Practitioner DAO and translator with `javap` in `/tmp/secrev-20261220/`
  (outside the repo). The only changes to product files are SEC comment lines. Nothing was committed or pushed.
- **Verdict: OK to deploy 1.6.0 in dev. No P1.** I found 1 new P3 (SEC-1503) and 1 new P4 (SEC-1504). The ratings of
  SEC-1500, SEC-1501 and SEC-1502 stay as they are.
- No suspected real-PHI exposure.

## 1. Authz on every transition (`ConsultServiceImpl`)
- **Two layers.** `@Authorized` sits on the service proxy and `requireAll` / `requireRead` runs again in the impl. The
  service is registered in `moduleApplicationContext.xml`, so the AOP check applies.
- **Request.** Needs Request Consults and a non-retired provider. The patient must exist and not be voided. The visit
  must not be voided and must belong to the same person. The target must be exactly one of a service or a consultant:
  - a service must be a non-retired member of the GP set;
  - a consultant must be a non-retired provider whose person has a non-retired user holding Respond, and must not be
    the requester (same person).
- **Accept / decline / answer** go through `requireResponder`, which checks:
  - Respond To Consults;
  - the caller is not the requester (same user);
  - the caller has a provider record;
  - the caller is the assignee's person, or, while a service consult is unassigned, has a non-retired provider whose
    non-voided "Consult service" attribute names the service.
- **The first member takes it: race-safe.** `dao.lock` does `refresh(c, LockOptions.UPGRADE)` (SELECT ... FOR UPDATE)
  before the status and assignee are read. The second member waits, then reads the committed assignee and gets
  400 "already accepted by <name>". A repeat by the same member returns the row unchanged.
  - Decline takes an unassigned service consult too: one member's decline closes it for the whole service. This
    follows ADR 0017 §3. It is a workflow choice, not tagged.
- **Close** works on ANSWERED only. The requester needs Request Consults; anyone else goes through `requireResponder`.
- **Withdraw** is requester-only (same user + Request Consults), from REQUESTED or ACCEPTED.
- **Repeats are idempotent:** accept, decline, answer with the same note, close and withdraw. A repeat still re-checks
  the party, so a third party gets 403, not 200.
- **No admin override exists**, as ADR 0017 says. Super users can act only if they are the assignee, a member, or the
  requester.
- **Cached user state (the BUG-0311 pattern):** not repeated here. Providers, other users, the role closure and
  memberships are read with DB queries on every call. Only the caller's own privileges come from the session copy,
  which is core behaviour platform-wide.
- P4, in SEC-1504 (c): "never the requester" compares users, not persons. A second account of the requester's person
  that is a service member can respond.

## 2. The /answer encounter checks (`checkResponseEncounter`)
**Can a consultant attach another patient's note? No.**
- `samePerson(e.patient, c.patient)` refuses another patient's note.
- A voided note is refused.
- The type must be in GP `noteEncounterTypeUuids` (default Visit Note).
- The note must have been created after the request. `dateCreated` is set by the server and cannot be set over REST.
- One note answers one consult: a non-voided consult already linked to the note gives 400.
- Only the uuid is echoed back (`responseEncounter`). No note content is read or copied.

**Can a consultant attach someone else's note (same patient)? Yes. New SEC-1503, P3 AUTHZ.**
- "Written by me" means creator = me **or any non-voided encounter provider of mine**, and encounter providers can be
  set by the client.
- Doctor and mid-level hold Edit Encounters (`effective-v8.json`). They can add their own provider to a colleague's
  Visit Note through `POST /encounter/{uuid}/encounterprovider` and then link that note. Also, any note writer can name
  the consultant as a provider.
- The consult then shows `answeredBy` = the consultant for a note someone else wrote.
- Why P3: it is the same patient only, and the person attaching it already holds Edit Encounters, which lets them edit
  that note anyway. It is still a misattribution of the consult answer.
- Fix: require creator = caller, or an encounter provider present at creation. Show the note's creator in `rep`.

**Smaller gaps, in SEC-1504 (P4):**
- (a) `response_encounter_id` has no unique key and each lock covers one consult, so two parallel answers to two
  consults can link the same note.
- (e) `encounterDatetime` is not checked, so a backdated note passes. A note voided after linking stays linked.
- (f) An empty `noteEncounterTypeUuids` GP means any encounter type. This fails open, but only an admin can set it.

**Mid-level notes:** the note goes through POST /encounter, so `SupervisorGuard` applies. The fhir2 bypass is still the
known SEC-1481.

## 3. Inputs, search and lists (`ConsultController`, `ConsultDao`)
- **uuid-only references are enforced.** `ref()` refuses anything that is not a String matching
  `^[0-9A-Za-z-]{1,38}$`: objects, numbers, arrays and anything else give 400. This covers path uuids too.
  - `text()` refuses fields that are not strings.
  - `close` must be a JSON Boolean.
  - `onlyFields` runs on every body, including the `{}` bodies of accept and close.
  - The SEC-1483 / SEC-1484 nested-object pattern cannot reach this endpoint, and there is no stock REST resource for
    `Consult`.
- **Length limits:** question and context max 2048, reasons max 1024, matching the columns. Urgency and status are
  checked against fixed lists.
- P4, in SEC-1504 (b): the client uuid only has to match that pattern, not be a UUID. Short ids can collide, and
  "already used by another record" reveals that a row exists (the same as the pending-order P4).
- **`q=` search: safe.** It reuses `normaliseQuery`, which strips `%`, `_` and `\`, needs at least 2 characters, and
  allows at most 20 results. The HQL in `searchCosignerCandidates` is fixed text with bound values, and role names come
  from the role closure. Every caller already holds Get Providers.
- **All the HQL is fixed text with bound values.** `listHql` is built from fragments chosen by flags only.
  `PendingOrderDao.find` builds the query text from a Java class name in the code. It never uses request text.
- **List scoping:**
  - `assignee=me`: named to one of my providers, or unassigned in one of my services, and never my own requests.
  - `requester=me`: my own requests only. A value other than `me` gives 400.
  - `patient=`: needs the uuid.
  - P4, in SEC-1504 (d) and (g): consults of voided patients stay listed. The service queue is shown to a Request-only
    holder who has the attribute, although they cannot act on it.
- **SEC-1500 stays P3.** Every reader in roles v9 (doctor, mid-level, pharmacist, admin) already holds Get Encounters
  and Get Observations, so they can read the chart (checked in `effective-v8.json`). There is no cross-patient listing.
  This is the same reasoning as the SEC-1460 re-rate.
- **Service membership comes from a provider attribute.**
  - Writing it over stock REST goes through `ProviderService.saveProvider`, which needs Manage Providers.
  - The fhir2 Practitioner DAO interface is `@Authorized` Manage Providers (javap). The translator writes only the
    telecom attribute type, so fhir2 cannot set "Consult service".
  - Manage Providers is held by admin logins only (roles v6-v8 closure).
  - Membership changes are recorded only in core's creator / changed_by columns. There is no module event. This goes
    with SEC-1502, not tagged.
- **Errors** use the `clean()` envelope (no stack trace). The new globalproperties XML also sets
  `enableStackTraceDetails=false` (SEC-1421).

## 4. kb-sync additions
- `check_consult_services` checks:
  - uuids (regex, no duplicates), kebab-case ids, SNOMED ids are digits only;
  - the CSV set members are exactly the active services, in order;
  - the urgency ids are exactly the server enum;
  - `max` is between 1 and 50;
  - the config.xml GP defaults match the knowledgebase (`gp_default` uses `re.escape`).
- The generated `attributetypes/agenticmrs-consult-services.csv` is written with `csv.writer`, which handles quoting.
  The output I checked was 1 row, ConceptDatatype, 0..10.
- The frontend `consult` config is written with `json.dumps` and holds labels only. The phone renders them as React
  text.
- **Nothing injectable** beyond the repo trust boundary. The input is reviewed repo JSON, and the file is `draft`
  pending clinical sign-off.
- Note: ConceptDatatype allows any concept as a value. Admins set it, so this is not tagged.

## 5. PHI tables
- `agenticmrs_consult` and `agenticmrs_consult_event` are both classified PHI in `catalog.yaml` `pending_deploy` and in
  `seed-tables.yaml`, with retention notes (TBD, SEC-1501).
- The changeSets are additive with MARK_RAN, add FKs to core tables, and alter nothing in core.

## 6. Re-rates and new tags
| Id | Old -> new | Note |
|---|---|---|
| SEC-1500 | P3 kept | the readers already read the chart; own lists; `?patient=` needs the uuid |
| SEC-1501 | P2 kept | free text, no retention, no field-level encryption |
| SEC-1502 | P2 kept | reads are not audited; events are plain rows; membership edits are not module-audited |
| **SEC-1503** | **P3 new** AUTHZ, `checkResponseEncounter` | a consultant can link a colleague's same-patient note through a client-set encounter provider |
| **SEC-1504** | **P4 new** INPUT, `checkResponseEncounter` | (a)-(g) hygiene: double-link race, client uuid shape, same-person requester, voided patients, encounterDatetime / later void, empty note-type GP, Request-only queue view |

## 7. Register and gates
- `make register`: **146 open (P1 2, P2 88, P3 46, P4 10)**. sec-tags: 146 tags, 0 problems.
- `KB_SYNC_OUT=/tmp/secrev-20261220/kbsync make gates`: **7 pass, 4 skip, 0 fail** (schema-drift PASS, 259 tables).
- The threat model `docs/security/threat-models/platform.md` has a new §13l.

## Handoffs
- **schema:**
  - SEC-1503: creator-only authorship, plus the note creator in `rep`;
  - SEC-1504: a unique key on `response_encounter_id` (a non-destructive changeSet), a UUID-shape client uuid,
    the same-person requester check, refusing voided patients, and the encounterDatetime check.
  - None of these blocks the dev deploy.
- **setup:** deploy 1.6.0 as planned in TASK-0072. Add to the smoke, as a negative test: answer with another patient's
  encounter (expect 400), and a second member accepting after the first (expect 400).
- **ui-tester:** in the consult verify, add as doctor: add yourself as encounter provider to a colleague's Visit Note,
  then `/answer` with it. Today this is expected to succeed, which documents SEC-1503.
