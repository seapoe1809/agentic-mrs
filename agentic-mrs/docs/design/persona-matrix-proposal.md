<!--
This Source Code Form is subject to the terms of the Mozilla Public License,
v. 2.0. If a copy of the MPL was not distributed with this file, You can
obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
under the terms of the Healthcare Disclaimer in the LICENSE file.
Copyright (C) AgenticMRS contributors.
-->
# Persona button matrix (PROPOSAL) and pharmacist phone access (L-12 design)

TASK-0035 · humanizer · 2026-12-06 · review: ui-tester, owner.

> **PROPOSAL. NOT APPLIED.** Nothing in this file is read by the app or by `make kb-sync`.
> `knowledgebase/ui/buttons.json` stays as it is: `default: 1`, admin row all 1. Every live value stays **1**
> (owner rule, BUG-0012 decision 2026-12-06: "keep superuser for now, attach 1 for all buttons, harden later").
> Applying this matrix hides buttons per role, and it may also need new role assignments. That is a
> **roles/privileges change**, so the owner must approve it first (CLAUDE.md "Human approval required for").
> Buttons are display only. The server's privilege check is the real control (SEC-0484). Hiding a button does not
> replace narrowing the server roles (BUG-0012: today most roles inherit `Privilege Level: High`, about 305 privileges).

## 1. How the split was made (sources)

These rules come from published standards. The texts are quoted from the standards as published. They were not
fetched again online in this run, because this session has no web tool. Check each citation before using it in
anything legal.

| Rule used in the matrix | Source |
|---|---|
| Each role sees only the actions its job needs (least privilege, minimum necessary). | HIPAA Privacy Rule, minimum necessary standard, **45 CFR 164.502(b)**. **45 CFR 164.514(d)(2)**: identify the classes of workforce that need access, the categories of PHI each needs, and the conditions on that access. |
| Access is granted by role, not by person. A person gets the union of their roles' rights. | NIST RBAC model (Sandhu, Ferraiolo, Kuhn 2000), standardised as **ANSI/INCITS 359-2004** (rev. 2012). HIPAA Security Rule **45 CFR 164.308(a)(4)** (information access management) and **164.312(a)(1)** (access control). |
| Incompatible duties are split: whoever charges or configures does not also collect money, and the admin role does not do clinical work. | **NIST SP 800-53 Rev. 5 AC-5** (separation of duties), **AC-6** (least privilege) and **AC-6(2)** (non-privileged access for non-security functions). |
| Healthcare roles are structural (doctor, nurse, clerk, pharmacist…). Each role's permissions are operations on clinical objects (allergy, order, dispense…). | **HL7 Version 3 RBAC Healthcare Permission Catalog** (ANSI/HL7). **ASTM E1986** (information access privileges to health information). **ISO 22600-1/-2** (privilege management and access control). |
| The certified EHR must let each user be authorised for specific actions, with emergency access. | ONC certification criteria **45 CFR 170.315(d)(1)** (authentication, access control, authorization) and **(d)(6)** (emergency access). Emergency access is not built yet. It is a hardening item for the owner and security. |
| Safety information is never hidden. | Humanizer principle (agent file). Every button in `buttons.json` is a **write**. Reading allergies, results and meds is not a button, so a 0 never hides safety facts. |

Practice notes (common practice, not law; the owner may change them): pharmacists document allergies and may give
vaccines (US: every state allows pharmacist immunisation; India: check with the owner). Dispensing doctors (common in
India) and one-person clinics are covered by **assigning the user both roles**. The union rule in `buttons.ts` then
shows them both sets of buttons. So the matrix can stay strict per role.

## 2. Personas → existing O3 roles (from `tests/e2e/personas/personas.json`)

| Persona | Column | Role(s) the row would be keyed on | Fit | Problem if applied as is |
|---|---|---|---|---|
| Clinician | Clin | `Organizational: Doctor` | exact | — |
| Nurse | Nurse | `Organizational: Nurse` | exact | — |
| Front desk | FD | `Organizational: Registration Clerk` | exact | Same role as the cashier, so the two rows merge (union). |
| Cashier | Cash | `Organizational: Registration Clerk` (closest) | closest | Same role as front desk. With the union rule, front desk also gets Take payment. |
| Lab tech | Lab | `Application: Uses Patient Summary` (closest) | closest | The therapist has the same role, so the therapist would also get the lab buttons. |
| Pharmacist | Pharm | `Inventory Dispensing` | closest | Stock-module role with **no patient privileges** (no `Get Patients`), so today it gets the L-12 no-access screen. See §4. |
| Therapist | Ther | `Application: Uses Patient Summary` + `Application: Writes Clinical Notes` | closest | Inherits the lab row through `Uses Patient Summary`. |
| Admin (clinic / system) | Admin | `Organizational: System Administrator` | closest | — |
| Superuser (dev only) | — | `System Developer` | exact | Keeps **all 1**. It is a development superuser and should not be assigned to production users (AC-6). |

`buttons.ts` matches persona rows by **directly assigned** role names (session `user.roles`). Inherited roles do not
match. Privileges are inherited, but the button matrix does not use them.

**Owner question (roles/privileges):** cashier, lab tech, therapist and pharmacist have no distinct O3 role. Applying
their columns needs four distinct role names. These could be new `Organizational:` roles built only from existing
privileges, and creating them needs owner approval. Without them, the cashier/front desk and lab/therapist columns
merge. Until then, apply only the clinician, nurse, front desk and admin columns, if the owner wants a partial step.

## 3. The matrix (63 buttons = every id in `knowledgebase/ui/buttons.json`)

1 = show, 0 = hide. "Server check" = the existing O3 privilege the server uses for that write (from the code's SEC
tags, `config-schema.ts` `assistant.toolPrivileges`, and core/module privilege names). Names marked *(verify)* were
not confirmed against the running server in this run. Check them with `GET /ws/rest/v1/privilege?q=…` before applying.

| # | Button id | Clin | Nurse | FD | Cash | Lab | Pharm | Ther | Admin | Server check (existing O3 privilege) | Why |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | patient.register | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | Add Patients | Registration is a front-desk duty. Nurse = night/emergency registration. One-person clinic: add the Registration Clerk role. |
| 2 | patient.edit | 0 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | Edit Patients, Edit People | Identity (name, sex, birth) changes go through one desk (patient identity integrity). |
| 3 | visit.start | 1 | 1 | 1 | 0 | 0 | 0 | 1 | 0 | Add Visits | Whoever sees or receives the patient. |
| 4 | visit.end | 1 | 1 | 1 | 0 | 0 | 0 | 1 | 0 | Edit Visits | Same as start. |
| 5 | queue.add | 1 | 1 | 1 | 0 | 0 | 0 | 1 | 0 | Manage Queue Entries | Front desk queues, clinicians re-queue. |
| 6 | queue.callIn | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | Manage Queue Entries | The person who sees the patient calls them in. |
| 7 | queue.callNext | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | Manage Queue Entries | Same as call in. |
| 8 | queue.done | 1 | 1 | 1 | 0 | 0 | 0 | 1 | 0 | Manage Queue Entries | Front desk clears patients who leave. |
| 9 | allergy.add | 1 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | Add Allergies *(verify; code says Edit Allergies)* | Clinical staff. The pharmacist records allergies at reconciliation. |
| 10 | diagnosis.add | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | Edit Diagnoses, Add Encounters *(verify)* | Medical diagnosis = prescriber. |
| 11 | immunization.add | 1 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | Add Encounters, Add Observations *(verify, fhir2 Immunization)* | Whoever gives the vaccine. Pharmacist = US practice. |
| 12 | medicine.add | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | Add Orders, Add Encounters | Prescribing = prescriber. |
| 13 | medicine.stop | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | Add Orders (discontinue order) | Prescriber. |
| 14 | contact.edit | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | Edit Patients, Edit People | Anyone in the visit flow who hears a new phone or address. |
| 15 | record.add | 1 | 1 | 1 | 0 | 0 | 0 | 1 | 0 | Add Observations (attachments module) *(verify module privilege)* | Front desk scans referral letters. Clinical staff attach. |
| 16 | vitals.record | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | Add Encounters, Add Observations | The therapist takes BP and HR before exercise. |
| 17 | vitals.save | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | Add Encounters, Add Observations | Same as record. |
| 18 | note.write | 1 | 1 | 0 | 0 | 0 | 1 | 1 | 0 | Add Encounters, Add Observations | Clinical authors (the pharmacist writes intervention notes). |
| 19 | note.save | 1 | 1 | 0 | 0 | 0 | 1 | 1 | 0 | Add Encounters, Add Observations | Same as write. |
| 20 | note.aiDraft | 1 | 1 | 0 | 0 | 0 | 1 | 1 | 0 | Add Encounters (save) + ai-gateway | Same as write. The draft still needs a human save (rule 3). |
| 21 | note.dictate | 1 | 1 | 0 | 0 | 0 | 1 | 1 | 0 | Add Encounters (save) | Same as write. |
| 22 | order.new | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | Add Orders, Add Encounters | CPOE by the prescriber. |
| 23 | order.sign | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | Add Orders, Add Encounters | Prescriber only. The admin does not sign (AC-5/AC-6). |
| 24 | order.stop | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | Add Orders (discontinue) / Edit Orders | Prescriber. |
| 25 | appointment.book | 1 | 1 | 1 | 0 | 0 | 0 | 1 | 0 | Manage Appointments | Front desk, plus clinicians booking follow-ups. |
| 26 | appointment.checkIn | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | Manage Appointments | Reception task. |
| 27 | checkout.takePayment | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 | billing module: Manage Bills *(verify)* | Cash handling sits with one role (AC-5). Blocked while cashier = Registration Clerk. |
| 28 | checkout.addItem | 1 | 1 | 0 | 1 | 0 | 0 | 1 | 0 | billing module: Manage Bills *(verify)* | Charge capture by whoever gave the service. The cashier adds walk-in items. |
| 29 | message.new | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | none in O3 (Nostr key); Get Providers for the directory | Every staff member messages colleagues. |
| 30 | message.send | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | as above | Same. |
| 31 | assistant.open | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | Reads: the user's own read privileges. Writes: `assistant.toolPrivileges` | Each tool write is gated per privilege already. Hidden in L-12 limited mode (§4). |
| 32 | assistant.voice | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | as above | Same. |
| 33 | program.enrol | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | Add Patient Programs *(code SEC-0486 says "Manage Patient Programs"; verify)* | Programme nurses (TB/HIV/ANC) and clinicians. BUG-0012: front desk enrolled a patient. |
| 34 | program.complete | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | Edit Patient Programs | Same. |
| 35 | program.changeState | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | Edit Patient Programs | Same. |
| 36 | lab.start | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | Get Orders, Edit Orders (fulfiller) | Lab bench work. BUG-0012: front desk started a test. Point-of-care nurse: add the lab role. |
| 37 | lab.decline | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | Edit Orders | Lab. |
| 38 | lab.enterResults | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | Add Observations, Edit Orders | Lab (SEC-0488: no verification step yet). |
| 39 | allergy.edit | 1 | 1 | 0 | 0 | 0 | 1 | 0 | 0 | Edit Allergies | Same people as add. |
| 40 | allergy.delete | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | Remove Allergies / Edit Allergies *(verify)* | Voiding safety data = prescriber only (BUG-0012, SEC-0489). |
| 41 | condition.edit | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | Edit Conditions | Problem list = prescriber. |
| 42 | condition.delete | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | Delete Conditions / Edit Conditions *(verify)* | Same (BUG-0012: the therapist deleted a problem). |
| 43 | form.fill | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | Add Encounters + the form's encounter-type edit privilege (SEC-0492) | Clinical forms. |
| 44 | dispense.dispense | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | Edit Medication Dispense (+ Edit Orders for the fulfiller status *(verify)*) | Pharmacist. Dispensing doctor: add Inventory Dispensing. |
| 45 | dispense.pause | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | Edit Medication Dispense | Pharmacist. |
| 46 | dispense.close | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | Edit Medication Dispense | Pharmacist. |
| 47 | dispense.substitute | 0 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | Edit Medication Dispense | Pharmacist. |
| 48 | ward.admit | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | Add Encounters (SEC-0496) | Admitting clinician and ward nurse. |
| 49 | ward.transfer | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | Add Encounters | Same. |
| 50 | ward.discharge | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | Add Encounters (+ bedmanagement bed privilege *(verify)*) | Same. |
| 51 | patient.photo | 0 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | Add Observations (complex obs) | The identification photo is taken at registration or triage. |
| 52 | pcp.edit | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | Add Relationships / Edit Relationships | PCP assignment at registration or by the clinician. |
| 53 | proxy.edit | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | Add/Edit Relationships (+ Add People for a new person) | Whoever receives the proxy document. |
| 54 | careTeam.add | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | Add/Edit Relationships | Clinical staff. |
| 55 | family.link | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | Edit Relationships (SEC-0732) (+ Add People) | A wrong link shows a stranger's chart, so only people who know the family. |
| 56 | family.unlink | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 0 | Delete Relationships / Edit Relationships *(verify)* | A void, so a narrower set. |
| 57 | episode.start | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | Add Patient Programs; module link: Edit Encounters (SEC-0761) | Clinical staff who run the episode. |
| 58 | episode.end | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | Edit Patient Programs | Same. |
| 59 | carePlan.add | 1 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | Add/Edit Patient Programs | Same. |
| 60 | carePlan.aiSummary | 1 | 1 | 0 | 0 | 0 | 1 | 1 | 0 | read privileges + ai-gateway | Clinical summary = clinical roles only (minimum necessary). Display only. |
| 61 | vitals.addMetric | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | Manage Concepts (SEC-0760) | Changes reference data, so it goes through admin governance. Owner may give it to the clinician. |
| 62 | result.add | 1 | 1 | 0 | 0 | 1 | 0 | 0 | 0 | Add Encounters, Add Observations (SEC-0779) | Outside reports: clinical staff and lab. |
| 63 | location.add | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 1 | Manage Locations (SEC-0802) | Configuration = admin. |

Count of 1s per column (out of 63): Clin 49 · Nurse 41 · FD 19 · Cash 6 · Lab 8 · Pharm 16 · Ther 24 · Admin 6.
Superuser (`System Developer`): all 63 = 1.

### What applying it would look like (later, after owner approval)
`buttons.json` `personas[]` gets one row per column. The `admin` row changes from "System Developer + System
Administrator, all 1" to two rows: `superuser` (System Developer, all 1, dev only) and `admin` (System Administrator,
the Admin column). `default` stays 1 until every staff role has a row. After that it becomes 0 (deny by default,
AC-3), and that switch is a separate owner decision. Then run `make kb-check` and `make kb-sync`. The ui-tester
re-runs `12-personas.spec.ts` and the BUG-0012 spec. The server roles must also be narrowed (BUG-0012 option 2), or
the buttons only hide what the server still allows.

## 4. Pharmacist phone access (L-12) — built 2026-12-09 (TASK-0035)

**As built (differences from the design below):**
- Live check 2026-12-09: role `Inventory Dispensing` holds `Get Users`, `Get Locations`, `Get Concepts` and stock
  management `App:`/`Task:` privileges, including `Task: stockmanagement.stockItems.dispense`. It has no `Get Patients`,
  `Get Encounters`, `Get Orders` or `Get Allergies`. The FHIR worklist read answers **500** with OperationOutcome
  "Privileges required: Get Encounters" (not 403), so `utils/errors.ts isForbidden()` treats 401/403 and that text as
  "no access".
- Config: the full-app rule stays `access.requiredPrivileges` (unchanged); limited entries are a separate list,
  `access.limitedEntries`, so old config keeps working without a compatibility branch. The dispensing entry is keyed
  on the verified privilege `Task: stockmanagement.stockItems.dispense`, not on the role name (SEC-0961).
- Worklist forbidden: the status chips are hidden too (nothing to filter), not shown without counts.
- Code: `src/shell/app-access.ts` (new), `access-gate`, `app-shell` (TabBar), `nav-drawer`, `screens/dispensing`.
  Tests: `shell/app-access.test.ts`, `access-gate.test.tsx`, `nav.test.tsx`, `screens/dispensing.test.tsx`; e2e
  `specs/humanizer-t35-pharmacist.spec.ts`, `specs/12-personas.spec.ts` (pharmacist out of `NO_APP`).
- Result today: the pharmacist lands on Dispensing with "You don't have access to prescriptions." until the owner
  picks a pharmacist role (option (b) recommended). No role or privilege was changed.


### Why the pharmacist sees "no access" today
- `src/frontend/esm-agenticmrs-ui/src/root.component.tsx` wraps **every** route in `<AccessGate>`.
- `src/frontend/esm-agenticmrs-ui/src/shell/access-gate.component.tsx` shows `NoAccessView` when
  `!userHasPrivileges(user, config.access.requiredPrivileges)`.
- `config-schema.ts` `access.requiredPrivileges` defaults to `['Get Patients']` (all of them required).
  `assistant/access.ts` `userHasPrivileges` passes only with every listed privilege, or with the `System Developer` role.
- The `Inventory Dispensing` role (stockmanagement module) has no `Get Patients`. Seen live 2026-12-04:
  `12-personas.spec.ts` puts `pharmacist` in `NO_APP`. So the whole app, including `/dispensing`, is replaced by
  "You don't have access to this app".

### What must be checked live first (blocked this run: no docker/curl)
1. As admin: `GET /ws/rest/v1/role?q=Inventory%20Dispensing&v=full` → its `privileges` and `inheritedRoles`. The dev DB
   also has "Stock Management Base Role" and "Inventory Provider Access" (SEC-0401 note).
2. As `persona-pharmacist`: `GET /ws/rest/v1/session?v=custom:(user:(roles,privileges))`, then the worklist read
   `GET /ws/fhir2/R4/Encounter?_query=encountersWithMedicationRequests&date=ge…`.

**Expected honest outcome:** the role has no `Get Patients`, and almost certainly no `Get Encounters` / `Get Orders`,
so the server will refuse the worklist read (403). The change below then lands the pharmacist on **Dispensing with a
plain "You don't have access to prescriptions" message**, not on the whole-app block. That meets the acceptance
criterion ("screens it cannot read show a plain message") and keeps the server as the authority. **It does not by
itself let the pharmacist dispense.** Real dispensing work needs an owner decision on the role, one of:
- (a) give `persona-pharmacist` an extra existing role with chart read, for example `Application: Uses Patient
  Summary`. This is over-broad: it inherits `Privilege Level: High` (BUG-0012).
- (b) a new `Organizational: Pharmacist` role built from existing privileges: Get Patients, Get Encounters, Get Visits,
  Get Orders, Get Allergies, Get Concepts, Get Providers, Get Medication Dispense, Edit Medication Dispense, Edit Orders
  (fulfiller status) *(names to verify)*. This is least privilege, and it is the recommended option.

Either option is a roles/privileges change, so the owner decides. No role is changed in this task.

### Smallest code change (for the feature build; humanizer owns these shell files)
**Idea:** the gate stops being all-or-nothing. It gets an ordered list of **entry points**. Each entry point is a
landing screen and the existing privileges or role names that open it. A user who passes the first entry gets the
full app (same as today). A user who passes only a later entry gets **limited mode**: only that entry's routes plus
More/Settings, and every other path redirects to the entry's landing screen. A user who passes none gets the
unchanged `NoAccessView`. Nothing is granted. Every screen still calls the same REST/FHIR endpoints, and the server
decides.

**Config** (`config-schema.ts`, `access`):
```
entries: Array<{ path: string; routes: string[]; privileges?: string[]; roles?: string[] }>
default: [
  { path: '/today',      routes: ['*'],           privileges: ['Get Patients'] },       // full app = today's rule
  { path: '/dispensing', routes: ['/dispensing'], roles: ['Inventory Dispensing'] },    // pharmacist (best guess, see DEFERRED)
]
```
An entry matches when the user has **all** of its `privileges` **and** (no `roles`, or **any** of its `roles`).
`System Developer` always matches the first entry. If `access.requiredPrivileges` is set and `entries` is not (old
config), the gate behaves exactly as today: `[{ path: '/today', routes: ['*'], privileges: requiredPrivileges }]`.
The dispensing entry uses the **role name** only because the role's privilege names were not verified this run. After
the live check, switch it to a dispensing privilege the role really holds, if there is one. Privileges are the O3
norm (framework `userHasAccess`).

**Files.**
| File | Change |
|---|---|
| `src/frontend/esm-agenticmrs-ui/src/config-schema.ts` | add `access.entries` (+ type). Keep `requiredPrivileges` for old config. |
| `src/frontend/esm-agenticmrs-ui/src/shell/app-access.ts` (new, NOTICE header) | pure `appAccess(user, accessConfig) → { mode: 'full' \| 'limited' \| 'none', entry?, allowed(path) }` + hook `useAppAccess()`. The shell needs it in three places, so it lives in one file. |
| `src/frontend/esm-agenticmrs-ui/src/shell/access-gate.component.tsx` | use `useAppAccess()`: `none` → `NoAccessView` (unchanged). `limited` + path not allowed → `<Navigate to={entry.path} replace />`. Allowed always: `/more`, `/settings`, `/login`. Update the SEC-0483 text. |
| `src/frontend/esm-agenticmrs-ui/src/shell/app-shell.component.tsx` | `TabBar` in limited mode: entry screen (label = its title, e.g. "Dispensing") + More. No Today/Patients/Tasks, no Assistant pill (its tools read patients). The account menu, including **Full system**, stays as it is. |
| `src/frontend/esm-agenticmrs-ui/src/shell/nav-drawer.component.tsx` | limited mode: list only the allowed items (Dispensing). No "This patient" group (no patient routes are allowed). |
| `src/frontend/esm-agenticmrs-ui/src/screens/dispensing.component.tsx` | worklist 403 → `Alert` warning "You don't have access to prescriptions. Ask your clinic admin if you need it." with no Try again (retrying cannot help), and chips without counts. Allergy 403 in the sheet → warning "You can't see this patient's allergies. Check them before you dispense." with no retry. Missing patient name (no Get Patients) → "Patient details not available" instead of a blank line. |
| `src/frontend/esm-agenticmrs-ui/src/screens/login.component.tsx` | no change: after sign-in it goes to `/today`, and the gate redirects to the entry. |

**Behaviour, pharmacist (role Inventory Dispensing only), 390×844:**
1. Sign in → location → `/today` → redirected (replace) to `/dispensing`. 0 extra taps. Back does not loop.
2. The bottom bar shows Dispensing · More. The menu shows Dispensing and Sign out. The account menu shows Dark mode,
   Settings and account, Full system.
3. If the server allows the reads, the user gets the worklist as specified in `screens/dispensing-wards.md`. If not,
   the screen says "You don't have access to prescriptions. Ask your clinic admin if you need it." It shows no red
   error and no retry loop.
4. Typing `/patient/<uuid>/summary` or `/today` in the URL → redirected to `/dispensing`. This is navigation only. The
   server would refuse those reads anyway.
5. Dispense / Pause / Close / Substitute: the buttons follow `buttons.json` (all 1 today), and the server checks
   `Edit Medication Dispense` (SEC-0494). A 403 on save shows the existing "You don't have access to dispense…".

Unchanged: users with `Get Patients` or `System Developer` (full app, `/dispensing` reachable from the menu),
`persona-noaccess` (NoAccessView), and signed-out users (login screen).

**Copy (new strings).** `noPrescriptionsAccess`: "You don't have access to prescriptions. Ask your clinic admin if you
need it." · `dispAllergiesForbidden`: "You can't see this patient's allergies. Check them before you dispense." ·
`dispPatientUnknown`: "Patient details not available". Reading level: plain, with standard clinical terms.

**Tests to write (jest, before any live check).**
- `shell/app-access.test.ts`: pure function. Full via privilege. Full via System Developer. Limited via role. None.
  Old config (`requiredPrivileges` only) behaves exactly as before. All of `privileges` AND any of `roles`. Empty
  `entries` → full (no gate).
- `shell/access-gate.test.tsx` (extend): pharmacist at `/today` → renders the `/dispensing` route, no NoAccessView.
  At `/patient/x/summary` → `/dispensing`. At `/more` and `/settings` → allowed. Keep the 4 existing tests green
  (no-access, Get Patients, System Developer, signed out).
- `shell/nav.test.tsx` / `t28-shell.test.tsx`: limited-mode tab bar = Dispensing + More, no Assistant button. The
  drawer has no Today/Patients/Tasks/Queue and no "This patient". Full system is still in the account menu.
- `screens/dispensing.test.tsx`: worklist error with status 403 → access alert, no "Try again", no "didn't load".
  Allergies 403 → forbidden warning, no retry. Other errors keep today's text. Missing patient name → "Patient
  details not available".
- e2e (ui-tester owns `tests/e2e/`, handoff): `12-personas.spec.ts` takes `pharmacist` out of `NO_APP`, expects
  heading "Dispensing" and either rows or the access message, 0 "didn't load", 0 writes. Live check at 390×844 with
  the synthetic `persona-pharmacist` only.

**SEC tags (at implementation; get ids with `harness/gates/sec-tags.sh --next-id`).**
- Update **SEC-0483** (access-gate): "UI-only entry gate from the cached session's privileges/role names; limited
  mode is navigation only, the REST/FHIR checks are the real control; the dispensing entry is keyed on a role name
  until a dispensing privilege is verified. Review `access.entries` against the persona matrix before production."
- New **SEC[P3|AUTHZ|SEC-NNNN]** on the `entries` default in `config-schema.ts`: "entry by role name 'Inventory
  Dispensing' is display routing only; role names are editable by admins and are not privileges; switch to a verified
  privilege before production."
- Keep **SEC-0493** (worklist scope: every patient's orders from the last 90 days, no pharmacy-location filter). Once
  a pharmacist can read the worklist, its scope is wider than minimum necessary (45 CFR 164.502(b)). Raising it to P2
  is a security decision, so it is noted here and not changed.
- Keep **SEC-0494** (dispense relies on Edit Medication Dispense only).
- No client-side bypass: the gate never adds a privilege, never calls an endpoint the screen would not call anyway,
  and never turns a 403 into success.

**Tap budget.** Sign-in to worklist: same as the clinician's sign-in to Today. There is no extra tap: the redirect
replaces Today.
**States.** Loading, empty, error, offline: as in `dispensing-wards.md`. New: forbidden (worklist) and forbidden
(allergies).
**Components.** Existing only: AppShell, TabBar, NavDrawer, Alert, SectionError, Navigate (react-router).
