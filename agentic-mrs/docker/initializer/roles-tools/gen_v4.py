# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0064 (cycle 2): native roles per persona, v4 DRAFT generator. Offline only: no HTTP, writes local files.

usage: python3 -I gen_v4.py [--without-pending]
Reads (next to this script): live-roles-pre-v4-20261218.json (admin GET /role?v=full dump = today's live roles),
privs-pre-v4-20261218.json (live privilege catalog). Writes:
  ../roles/agenticmrs-roles.csv.v4-draft   (NOT loadable by Initializer on purpose: suffix .v4-draft)
  effective-v4.json                        (expected effective set per CSV role, for verify.py after apply)
  persona-expectations-v4.json             (per persona login: roles, expected session privileges, must/must-not)
--without-pending writes ../roles/agenticmrs-roles.csv.v4-draft-nopending instead, with every PENDING privilege
removed (for an apply BEFORE the agenticmrs-episodes 1.3.x module that creates them is deployed), and
effective-v4-nopending.json.
Then run dryrun_v4.py for the per-persona button / must-not / BUG-0110..0112 checks.

Model (TASK-0063 "Cycle-2 proposal", O3 / RefApp): persona login -> ONE Organizational role -> stock RefApp
Application roles -> privileges. Direct privileges on the Organizational role only where no stock Application role fits.
Revision 2026-12-18 (SEC-REVIEW 2026-12-18 R1/R2, F6): the pharmacist gets the stock dispense Task privilege directly
instead of inheriting Inventory Dispensing (drops Get Users, SEC-0401) and Add Encounters / Add Observations directly
instead of Enters Vitals (drops Edit Observations); the clerk no longer gets the pending acknowledge privilege
(order.acknowledge is show: 0 for clerk, TASK-0066; no core Get Orders for the clerk). The 7 non-admin stock Application roles get their own
least-privilege lists and stop inheriting Privilege Level: High (SEC-1270/1271). The admin chain (System Developer,
Has Super User Privileges, System Administrator's Application roles) is not changed (owner decision 2026-12-16).
"""
import json, os, sys

H = os.path.dirname(os.path.abspath(__file__))
DUMP = os.path.join(H, 'live-roles-pre-v4-20261218.json')
CATALOG = os.path.join(H, 'privs-pre-v4-20261218.json')
live = {x['display']: x for x in json.load(open(DUMP))['results']}
catalog = {n['name'] for n in json.load(open(CATALOG))}
high = {p['display'] for p in live['Privilege Level: High']['privileges']}
WITHOUT_PENDING = '--without-pending' in sys.argv

# Privileges a module creates later. Listed in the CSV now, ignored by the catalog check; the apply runbook refuses
# to load the CSV until each one exists on the server (or use --without-pending).
ACK = 'AgenticMRS: Acknowledge Orders'
PENDING = {ACK: 'exists after agenticmrs-episodes module 1.3.x deploy (TASK-0065)'}
PENDING_NOTE = f' [{ACK}: {PENDING[ACK]}]'

# ---- privilege groups ----------------------------------------------------------------------------------------------
READ = ["Get Patients", "View Patients", "Get People", "View People", "Get Patient Identifiers", "View Patient Identifiers",
        "Get Visits", "Get Visit Types", "Get Visit Attribute Types", "Get Encounters", "View Encounters",
        "Get Encounter Roles", "Get Observations", "View Observations", "Get Concepts", "View Concepts",
        "Get Concept Sources", "View Concept Sources", "Get Concept Reference Terms", "Get Concept Map Types",
        "Get Concept Attribute Types", "Get Orders", "View Orders", "Get Order Frequencies", "Get Care Settings",
        "Get Order Sets", "Get Order Set Attribute Types", "Get Allergies", "View Allergies", "Get Conditions",
        "Get Problems", "View Problems", "Get Diagnoses", "Get Diagnoses Attribute Types", "Get Notes",
        "Get Patient Programs", "View Patient Programs", "Get Programs", "View Programs", "Get Providers",
        "Get Location Attribute Types", "Get Queues", "Get Queue Entries", "Get Forms", "View Forms",
        "View OrderTemplates", "View Navigation Menu", "Patient Dashboard - View Demographics Section",
        "Patient Dashboard - View Encounters Section", "Patient Dashboard - View Forms Section",
        "Patient Dashboard - View Graphs Section", "Patient Dashboard - View Overview Section",
        "Patient Dashboard - View Patient Summary", "Patient Dashboard - View Regimen Section",
        "Patient Overview - View Allergies", "Patient Overview - View Problem List", "Patient Overview - View Programs",
        "Patient Overview - View Patient Actions",
        # v2 (TASK-0057 corrective): Today appointments, Records tab
        "View Appointments", "View Appointment Services", "View Attachments"]
DEMO = ["Get Patients", "View Patients", "Get People", "View People", "Get Patient Identifiers", "View Patient Identifiers",
        "Get Visits", "Get Visit Types", "Get Visit Attribute Types", "Get Encounters", "View Encounters", "Get Concepts",
        "View Concepts", "Get Providers", "Get Location Attribute Types", "Get Queues", "Get Queue Entries",
        "View Navigation Menu", "Patient Dashboard - View Demographics Section"]
QUEUE_WRITE = ["Manage Queue Entries", "Get Queue Rooms"]
# BUG-0110 / BUG-0112: visit create and saving an EXISTING encounter run the bed-management advice -> Get Admission Locations
GAL = ["Get Admission Locations"]
# BUG-0111: ending a visit (POST /visit/{v} stopDatetime) needs Assign Beds + Edit Admission Locations even for outpatients.
# SEC[P2|AUTHZ|SEC-1352]: (draft v4, not applied; today every non-admin is on Privilege Level: High = SEC-1271 P1) Edit Admission Locations is a ward / bed-layout CONFIGURATION privilege: bedmanagement 7.2.0 setBedLayoutForAdmissionLocation is @Authorized(any of Edit Admission Locations, Manage Locations), so a holder can re-grid any ward over REST (POST /admissionLocation/{uuid} bedLayout; saveAdmissionLocation also needs core Manage Locations downstream, not granted). It is granted through every visit-editing role because VisitWithBedPatientAssignmentSaveHandler calls unAssignBedsInEndedVisit (requireAll Assign Beds + Edit Admission Locations) on EVERY save of a visit that has a stop date, bed or no bed. Doctor / mid-level / nurse also need the pair for ward.discharge (DELETE /beds), so for them it is a real grant; the excess is front desk (Registers Patients) and any direct holder of Writes Clinical Notes (persona-therapist). Fix before production: server-side end-visit / bed-release path with its own narrow check in a module/daemon service (not a session proxy, SEC-1306), then drop it from Registers Patients and Writes Clinical Notes (SEC-REVIEW 2026-12-18; owner: schema/setup; roles = human approval)
# SEC[P3|AUTHZ|SEC-1353]: (draft v4, not applied) Assign Beds + Edit Admission Locations together (bedmanagement assign / unassign / deleteBedPatientAssignment are requireAll on the pair; Assign Beds alone does nothing) let every visit-editing role, incl. front desk and therapist, put any patient in any bed or free any bed over REST (audited; the phone shows ward buttons to doctor / mid-level / nurse only; same class as SEC-1307). Goes away for front desk / therapist with the SEC-1352 fix (SEC-REVIEW 2026-12-18)
VISIT_END = ["Get Admission Locations", "Assign Beds", "Edit Admission Locations"]
PROGRAMS = ["Add Patient Programs", "Edit Patient Programs"]
RELS = ["Add Relationships", "Edit Relationships"]
# SEC[P2|AUTHZ|SEC-1354]: (draft v4, not applied) Add Orders stays on Organizational: Nurse and Organizational: Pharmacist although both persona files list it under must_not_have: until cycle 4 ships Send for cosign (POST /agenticmrs/pendingorder) they could not order at all (their medicine.add / order.new are show: 1). While it is held, a nurse or pharmacist can POST any order type directly, can DISCONTINUE / REVISE any active order (both are new orders under Add Orders; the phone hides stop for them, REST does not), and sets the orderer provider in the request (core does not bind it to the session user, so a prescriber can be named; creator stays the real user), so cosign is cosmetic (PERSONAS.md section 5). Pharmacist half is avoidable now: Edit Orders already covers the fulfiller PATCH, so hiding pharmacist medicine.add / order.new lets Add Orders go (owner decision). Remove it in the SAME release as cycle 4 (SEC-REVIEW 2026-12-18; owner: setup; roles = human approval)
ADD_ORDERS_EXCEPTION = ["Add Orders"]

U_SUMMARY, U_NOTES, U_ALLERGY, U_ADT, U_VITALS, U_EDITENC, U_REG = (
    "Application: Uses Patient Summary", "Application: Writes Clinical Notes", "Application: Records Allergies",
    "Application: Enters ADT Events", "Application: Enters Vitals", "Application: Edits Existing Encounters",
    "Application: Registers Patients")

# uuid, name, description, inherited roles, privileges
STOCK_APP = [
    ("564b560e-3fe8-4829-8be4-68ddb40cf106", U_SUMMARY,
     "Reads the patient chart (TASK-0064 v4: read only, no Privilege Level: High)", [], READ),
    ("93a9c2f8-9296-488f-9451-43667e1c4d7f", U_NOTES, "Writes clinical notes and forms, starts and ends visits (TASK-0064 v4)", [],
     ["Add Encounters", "Edit Encounters", "Add Observations", "Edit Observations", "Add Visits", "Edit Visits",
      "Edit Notes", "Form Entry", "Create Attachments"] + VISIT_END),
    ("2d09a0e2-240a-4dd7-9c3e-9e2cd2cb2d1f", U_ALLERGY, "Records and edits allergies; remove = Organizational role (TASK-0064 v4)", [],
     ["Add Allergies", "Edit Allergies"]),
    ("dc978fe8-b574-4e11-be54-626ae2d28ed8", U_ADT, "Visits, admission, transfer, discharge (TASK-0064 v4)", [],
     ["Add Visits", "Edit Visits", "Add Encounters", "Edit Encounters", "Get Beds"] + VISIT_END),
    # no Create Attachments here (v2 had it): pharmacist and lab tech hold Enters Vitals and show no record.add
    ("eba658df-fa88-4dab-b000-57e1e5cb2e43", U_VITALS, "Enters vitals and new observation encounters (TASK-0064 v4)", [],
     # SEC[P3|AUTHZ|SEC-1305]: (draft v4, not applied; moved here from the superseded v2 gen.py, SEC-REVIEW 2026-12-18 F6) core Edit Observations is not scoped by encounter or obs type, so every holder can edit (void + replace) any obs over REST: here nurse (Enters Vitals) and lab tech (Enters Vitals + Edits Existing Encounters, which also needs Edit Encounters for the lab result save on the order's existing encounter, any encounter editable). The pharmacist no longer holds it (F6: Add Encounters / Add Observations direct, no Enters Vitals). Audited (changedBy / voidedBy), signed-in staff. Fix before production: encounter-type edit privileges (Initializer encountertypes) or a module endpoint for vitals amend / result save (owner: schema/setup; roles = human approval)
     ["Add Encounters", "Add Observations", "Edit Observations"] + GAL),
    ("9873dba9-484f-42c2-a98d-f224bd65117a", U_EDITENC, "Edits existing encounters, e.g. lab results on the order's encounter (TASK-0064 v4)", [],
     ["Edit Encounters", "Edit Observations"] + GAL),
    ("58f60da3-03bd-4b57-bb3c-429b50f6939b", U_REG, "Registers patients, edits demographics, starts and ends visits (TASK-0064 v4)", [],
     DEMO + ["Add Patients", "Edit Patients", "Add People", "Edit People", "Add Patient Identifiers",
             "Edit Patient Identifiers", "Add Visits", "Edit Visits"] + RELS + ["Add Observations"] + QUEUE_WRITE
     + ["View Appointments", "View Appointment Services", "Manage Appointments"] + VISIT_END),
]
DOCTOR_DIRECT = ["App: Service Queues Clinician", "App: Can generate a Visit Summary", "Add Orders", "Edit Orders",
                 "Edit Diagnoses", "Delete Diagnoses", "Edit Conditions", "Delete Conditions", "Add Problems",
                 "Edit Problems", "Remove Problems", "Remove Allergies"] + PROGRAMS + RELS + ["Delete Relationships"] \
                + QUEUE_WRITE + ["Manage Appointments"]
ORG = [
    ("4ef1f0f9-fee6-414b-910d-28e17df345c2", "Organizational: Doctor", "Doctor",
     [U_SUMMARY, U_NOTES, U_ALLERGY, U_ADT], DOCTOR_DIRECT),
    # new: NP / PA / clinical officer. Same as Doctor today (cosign does not exist yet); cycle 4 adds AgenticMRS: Cosign
    # Orders to Doctor only, cycle 5 the "Supervising provider" encounter role. Not inheriting Organizational: Doctor on
    # purpose, so the phone's persona match tells midlevel from doctor.
    ("5c0a1f57-0064-4a10-9a01-000000000002", "Organizational: Mid-level Provider",
     "Mid-level provider (NP / PA / clinical officer): orders directly under a supervising doctor (TASK-0064 v4; supervisor = cycle 5)",
     [U_SUMMARY, U_NOTES, U_ALLERGY, U_ADT], DOCTOR_DIRECT),
    ("2749cd1b-251a-4d8b-bc35-0165f2b1af3e", "Organizational: Nurse", "Nurse" + PENDING_NOTE,
     [U_SUMMARY, U_ALLERGY, U_ADT, U_VITALS],
     ["App: Service Queues Clinician", "App: Can generate a Visit Summary"] + PROGRAMS + RELS + QUEUE_WRITE
     + ["Manage Appointments", "Create Attachments"] + ADD_ORDERS_EXCEPTION + [ACK]),
    # new. R2 (SEC-REVIEW 2026-12-18): Task: stockmanagement.stockItems.dispense DIRECT, not via the stock Inventory
    # Dispensing role, whose parent Inventory Provider Access holds Get Users (SEC-0401). stockmanagement 4.0.0-SNAPSHOT
    # (deployed omod, read 2026-12-18): dispenseStockItems = @Authorized(Task: ...stockItems.dispense); .dispense.qty only
    # guards order-item quantity reads/saves (getOrderItems*/findOrderItems/saveOrderItem) and there is no server-side
    # MedicationDispense hook, so stock deduction is a client POST /stockmanagement/dispenserequest that this distro does
    # not make (enableStockDispense off; the phone posts FHIR MedicationDispense only): .dispense.qty not granted. The
    # phone's dispensing mode (config-schema access.limitedEntries) keys on the Task privilege. F6: Add Encounters + Add
    # Observations (+ Get Admission Locations) direct instead of Enters Vitals: the pharmacist shows note.write /
    # form.fill but no vitals button, so Edit Observations goes. Get/Edit Medication Dispense: fhir2 4.3.0
    # FhirMedicationDispenseDao. Edit Orders: fhir2 FhirMedicationRequestDao.createOrUpdate = Add Orders OR Edit Orders,
    # used by the phone's fulfiller-status PATCH on pause / close / resume; keeps working when cycle 4 drops Add Orders.
    ("5c0a1f57-0064-4a10-9a01-000000000001", "Organizational: Pharmacist",
     "Pharmacist: verifies and dispenses medicine orders (TASK-0064 v4)" + PENDING_NOTE,
     [U_SUMMARY, U_ALLERGY],
     ["Task: stockmanagement.stockItems.dispense", "Get Medication Dispense", "Edit Medication Dispense", "Edit Orders",
      "Add Encounters", "Add Observations"] + GAL + QUEUE_WRITE + ADD_ORDERS_EXCEPTION + [ACK]),
    # exists (TASK-0057, emptied at rollback). Stock roles only now: the TASK-0057 Application: Enters Lab Results stays inert.
    ("5c0a1f57-0057-4a10-9a01-000000000003", "Organizational: Lab Technician",
     "Lab technician: starts lab work and enters results (TASK-0064 v4)" + PENDING_NOTE,
     [U_SUMMARY, U_VITALS, U_EDITENC], ["Edit Orders"] + QUEUE_WRITE + [ACK]),
    # Add Encounters: clerk admin note (note_policy admin only, server-side note-type check = SEC-1307 class).
    # Get Encounter Roles: the note's encounter provider. Cashier: no stock cashier Application role exists.
    # No AgenticMRS: Acknowledge Orders: order.acknowledge is show: 0 for the clerk (TASK-0066, orchestrator 2026-12-18:
    # the clerk does not get core Get Orders, which the button also needs). Re-add both only when TASK-0065 serves the
    # clerk scope (referral / follow-up) without core Get Orders and the persona file shows the button.
    ("fab43ac4-79bc-4f3d-805b-bd3a82ce41e9", "Organizational: Registration Clerk", "Registration Clerk",
     [U_REG], ["App: Service Queues Clerk", "Add Encounters", "Get Encounter Roles", "Create Attachments",
               "Manage Cashier Bills", "View Cashier Bills", "View Cashier Metadata"]),
    # admin chain unchanged: same description, inherited roles (they keep Privilege Level: High) and own privilege; + ACK
    ("2f087f90-9c47-4262-bfce-23c7862e727e", "Organizational: System Administrator", None,
     ["Application: Configures Forms", "Application: Configures Metadata", "Application: Administers System"],
     ["App: Service Queues Clinic Administrator", ACK]),
]
ROLES = STOCK_APP + ORG

# who gets what after apply (by role name; the apply step assigns by role UUID, never by name: RESTWS name trap)
LOGINS = {
    "doctor": ("doctor", ["Organizational: Doctor"]),
    "nurse": ("nurse", ["Organizational: Nurse"]),
    "midlevel": ("midlevel", ["Organizational: Mid-level Provider"]),
    "pharmacist": ("pharmacist", ["Organizational: Pharmacist"]),
    "lab_tech": ("lab_tech", ["Organizational: Lab Technician"]),
    "clerk": ("clerk", ["Organizational: Registration Clerk"]),
    "super_admin": ("admin", ["System Developer", "Organizational: System Administrator"]),
}
# new roles: the roles their login holds today (TASK-0063 mapping), for the "net narrowing" check
TODAY_SOURCE = {"Organizational: Mid-level Provider": ["Organizational: Doctor"],
                "Organizational: Pharmacist": ["Inventory Dispensing", U_SUMMARY]}
FORBID = {"Manage Roles", "Manage Privileges", "Edit User Passwords", "Add Users", "Delete Users",
          "Manage Global Properties", "Manage Modules", "Manage RESTWS", "Manage Providers", "Edit Users", "Get Users",
          "Manage Scheduler"}
# R2: no CSV row inherits a stock Inventory role any more, so no forbidden privilege is accepted on any CSV row.
KNOWN_FORBID = {}
ADMIN_CHAIN = {"Organizational: System Administrator"}


def build_overlay(roles):
    """live dump with the CSV rows applied (Initializer replaces own privileges and inherited roles)."""
    ov = {n: {'own': {p['display'] for p in r.get('privileges') or []},
              'inh': [i['display'] for i in r.get('inheritedRoles') or []]} for n, r in live.items()}
    for _, n, _, inh, pr in roles:
        ov[n] = {'own': set(pr), 'inh': list(inh)}
    return ov


def effective(ov, name, seen=()):
    if name not in ov or name in seen:
        return set()
    s = set(ov[name]['own'])
    for i in ov[name]['inh']:
        s |= effective(ov, i, seen + (name,))
    return s


def all_inherited(ov, name, seen=()):
    out = set()
    for i in ov.get(name, {}).get('inh', []):
        if i not in seen:
            out |= {i} | all_inherited(ov, i, seen + (name,))
    return out


def main():
    roles = ROLES
    if WITHOUT_PENDING:
        roles = [(u, n, d, inh, [p for p in pr if p not in PENDING]) for u, n, d, inh, pr in roles]
    bad = []
    for u, n, d, inh, pr in roles:
        if n in live and live[n]['uuid'] != u:
            bad.append((n, 'uuid differs from live', live[n]['uuid']))
        for p in pr:
            if p not in catalog and p not in PENDING:
                bad.append((n, p, 'not on server'))
            if p in FORBID:
                bad.append((n, p, 'forbidden'))
            # e.g. App: Service Queues *: already on the role today (new roles: on the roles their login holds today)
            had = set().union(*[{x['display'] for x in (live.get(m) or {}).get('privileges') or []}
                                for m in [n] + TODAY_SOURCE.get(n, [])])
            if p not in high and p not in PENDING and p not in had:
                bad.append((n, p, 'not held by Privilege Level: High today (would be a grant, not a narrowing)'))
        for i in inh:
            if i not in live and i not in {x[1] for x in roles}:
                bad.append((n, i, 'inherited role does not exist'))
    ov = build_overlay(roles)
    for _, n, _, _, _ in roles:
        if n in ADMIN_CHAIN:
            continue
        if all_inherited(ov, n) & {"Privilege Level: High", "Privilege Level: Full"}:
            bad.append((n, 'still reaches Privilege Level: High/Full'))
        fb = effective(ov, n) & FORBID
        known = set().union(*[KNOWN_FORBID.get(i, set()) for i in all_inherited(ov, n)] or [set()])
        if fb - known:
            bad.append((n, sorted(fb - known), 'forbidden via inheritance'))
    if bad:
        for b in bad:
            print('BAD', b)
        sys.exit(1)

    def q(s):
        return '"' + s.replace('"', '""') + '"' if (',' in s or '"' in s) else s
    lines = ["Uuid,Void/Retire,Role name,Description,Inherited roles,Privileges,_order:2000"]
    for u, n, d, inh, pr in roles:
        desc = d if d is not None else (live[n].get('description') or '') + PENDING_NOTE
        if WITHOUT_PENDING:
            desc = desc.replace(PENDING_NOTE, '')
        lines.append(",".join([u, "FALSE", q(n), q(desc), q("; ".join(inh)), q("; ".join(dict.fromkeys(pr)))]) + ",")
    out = os.path.join(H, '..', 'roles', 'agenticmrs-roles.csv.v4-draft' + ('-nopending' if WITHOUT_PENDING else ''))
    open(out, 'w').write("\n".join(lines) + "\n")
    print('wrote', os.path.normpath(out), f'({len(roles)} roles)')
    json.dump({n: sorted(effective(ov, n)) for _, n, _, _, _ in roles},
              open(os.path.join(H, 'effective-v4' + ('-nopending' if WITHOUT_PENDING else '') + '.json'), 'w'), indent=1)
    if WITHOUT_PENDING:
        print('wrote effective-v4-nopending.json')
        return
    uuids = {n: r['uuid'] for n, r in live.items()} | {n: u for u, n, _, _, _ in roles}
    # GET /session user.privileges = the assigned roles' effective privileges, WITHOUT the implicit Authenticated /
    # Anonymous roles (calibrated: TASK-0057 v1 session Doctor 85 = effective-v1 85; pharmacist 9). The server still
    # grants Authenticated's 27 on every check (Get Locations, Get Relationships, ...).
    exp = {}
    for login, (pid, rnames) in LOGINS.items():
        s = set()
        for rn in rnames:
            s |= effective(ov, rn)
        exp[login] = {'personaId': pid, 'roles': rnames, 'roleUuids': [uuids[x] for x in rnames],
                      'superuser': 'System Developer' in rnames,
                      'sessionPrivileges': len(s), 'sessionPrivilegesWithoutPending': len(s - set(PENDING)),
                      'privileges': sorted(s), 'pending': sorted(s & set(PENDING))}
    json.dump({'_comment': 'TASK-0064 v4 draft: expected session per persona login after apply (gen_v4.py). '
                           'Checked by dryrun_v4.py (offline) and dryrun_v4.py --live (read-only GET /session).',
               'pending': PENDING, 'implicitAuthenticated': sorted(effective(ov, 'Authenticated')), 'logins': exp},
              open(os.path.join(H, 'persona-expectations-v4.json'), 'w'), indent=1)
    print('wrote effective-v4.json, persona-expectations-v4.json')


if __name__ == '__main__':
    main()
