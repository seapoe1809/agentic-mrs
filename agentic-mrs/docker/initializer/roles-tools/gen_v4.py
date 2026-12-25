# This Source Code Form is subject to the terms of the Mozilla Public License,
# v. 2.0. If a copy of the MPL was not distributed with this file, You can
# obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
# under the terms of the Healthcare Disclaimer in the LICENSE file.
# Copyright (C) AgenticMRS contributors.
"""TASK-0064 (cycle 2): native roles per persona, v4 DRAFT generator. Offline only: no HTTP, writes local files.

usage: python3 -I gen_v4.py [--version v4|v5|v6|v7|v8|v9|v10|v11|v12|v13] [--without-pending]
--version v5 (TASK-0064 v5, 2026-12-19): v4 plus V5_ADD (write-path privileges the v4 apply smoke proved missing, read
from the omods into write-path-privileges.json); every output name below then says v5 instead of v4.
--version v6 (2026-12-19, after ui-tester VERIFY25): v5 plus V6_ADD minus V6_REMOVE (see the v6 block); also needs the
privileges CSV docker/initializer/privileges/agenticmrs-privileges.csv(.v6-draft) for NEW_PRIVS.
--version v7 (2026-12-19, TASK-0067 owner role rules, DRAFT): v6 plus V7_ADD / V7_INHERIT (see the v7 block): the
all-roles read set via Application: Uses Patient Summary, the clerk's writes, the pharmacist's Add Orders. Also checks
READ_BASELINE on every persona login and V7_CLERK_NO_WRITE; approvedGrants = the v7 session minus the v6 model.
--version v8 (2026-12-19, TASK-0070 cycle 4 cosign): v7 plus V8_ADD (see the v8 block): nurse Submit Orders For Cosign,
doctor / mid-level / admin Cosign Orders, admin Cosign Any Order. The four episodes 1.4.0 privileges exist on the server
(PENDING is empty, so the plain .v8-draft is the full variant with AgenticMRS: Acknowledge Orders). Checks V8_RULES;
approvedGrants = the v8 session minus the v7 model.
--version v9 (2026-12-19, TASK-0072 cycle 6 consults): v8 plus V9_ADD (see the v9 block): Request Consults to doctor /
mid-level / admin, Respond To Consults to doctor / mid-level / pharmacist / admin (episodes 1.6.1 config.xml). Checks
V9_RULES; approvedGrants = the v9 session minus the v8 model.
--version v10 (2026-12-20, TASK-0073 cycle 7a order.complete): v9 plus V10_ADD (see the v10 block): Edit Orders to
Organizational: Nurse only (Mark done = POST /order/{uuid}/fulfillerdetails). Checks V10_RULES; approvedGrants = the v10
session minus the v9 model.
--version v11 (2026-12-20, TASK-0074 MAR + BUG-0330, owner-approved): v10 plus V11_ADD (see the v11 block): Administer
Medications to nurse / doctor / mid-level / admin, Correct Medication Administration + Undo Any Order Completion to
admin only (episodes 1.7.2). Checks V11_RULES; approvedGrants = the v11 session minus the v10 model.
--version v12 (2026-12-24, TASK-0077 credentialing, owner-approved 2026-12-24): v11 plus V12_ADD (see the v12 block):
AgenticMRS: View Credentials + Manage Credentials to Organizational: System Administrator ONLY (episodes 1.8.0
config.xml). No role description changes. Checks V12_RULES (every other login holds neither); approvedGrants = the v12
session minus the v11 model.
--version v13 (2026-12-24, TASK-0086 credentialer persona, owner-approved 2026-12-24): v12 plus ONE new CSV row,
Organizational: Credentialer = Application: Uses Patient Summary (read set) + View / Manage Credentials. No other row
changes (v12 rows byte-identical). Checks V13_RULES (credentialer: no write privilege but Manage Credentials) and allows
the credentialing privileges on the admin chain + Credentialer only; approvedGrants = the v13 session minus the v12 model.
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
VERSION = sys.argv[sys.argv.index('--version') + 1] if '--version' in sys.argv else 'v4'
assert VERSION in ('v4', 'v5', 'v6', 'v7', 'v8', 'v9', 'v10', 'v11', 'v12', 'v13'), VERSION
# v6: privileges core checks by literal name but no liquibase changeset creates (not in the catalog, so nobody but a
# superuser can pass the check). Created by docker/initializer/privileges/agenticmrs-privileges.csv (Initializer loads
# privileges before roles). Treated as on the server for the catalog check, exempt from the "held via High" check.
NEW_PRIVS = {'Get Patient Program Attribute Types': '5c0a1f57-0064-4a10-9a02-000000000001'} if VERSION in ('v6', 'v7', 'v8', 'v9', 'v10', 'v11', 'v12', 'v13') else {}
catalog |= set(NEW_PRIVS)

# Privileges a module creates later. Listed in the CSV now, ignored by the catalog check; the apply runbook refuses
# to load the CSV until each one exists on the server (or use --without-pending).
ACK = 'AgenticMRS: Acknowledge Orders'
PENDING = {ACK: 'exists after agenticmrs-episodes module 1.3.x deploy (TASK-0065)'}
PENDING_NOTE = f' [{ACK}: {PENDING[ACK]}]'
# v8 (TASK-0070): agenticmrs-episodes 1.4.0 is deployed. Cosign Orders / Cosign Any Order come from its config.xml;
# Acknowledge Orders / Submit Orders For Cosign from docker/initializer/privileges/agenticmrs-privileges.csv (their
# config.xml descriptions are over core's 250 characters, so core could not create them). Nothing is pending any more.
SUBMIT, COSIGN, COSIGN_ANY = 'AgenticMRS: Submit Orders For Cosign', 'AgenticMRS: Cosign Orders', 'AgenticMRS: Cosign Any Order'
MODULE_PRIVS_V8 = {ACK: '5c0a1f57-0070-4a10-9a02-000000000001', SUBMIT: '5c0a1f57-0070-4a10-9a02-000000000002',
                   COSIGN: 'module config.xml', COSIGN_ANY: 'module config.xml'}
# v9 (TASK-0072): episodes 1.6.1 config.xml creates both consult privileges (descriptions under 250 characters).
REQUEST, RESPOND = 'AgenticMRS: Request Consults', 'AgenticMRS: Respond To Consults'
MODULE_PRIVS_V9 = {REQUEST: 'module config.xml', RESPOND: 'module config.xml'}
if VERSION in ('v8', 'v9', 'v10', 'v11', 'v12', 'v13'):
    PENDING, PENDING_NOTE = {}, ''
    NEW_PRIVS = dict(NEW_PRIVS, **MODULE_PRIVS_V8)
    if VERSION in ('v9', 'v10', 'v11', 'v12', 'v13'):
        NEW_PRIVS = dict(NEW_PRIVS, **MODULE_PRIVS_V9)
    catalog |= set(NEW_PRIVS)
# v11 (TASK-0074 / BUG-0330): episodes 1.7.2. Administer / Correct Medication Administration come from
# docker/initializer/privileges/agenticmrs-privileges.csv; Undo Any Order Completion from the module config.xml.
ADMINISTER, CORRECT, UNDO_ANY = ('AgenticMRS: Administer Medications', 'AgenticMRS: Correct Medication Administration',
                                 'AgenticMRS: Undo Any Order Completion')
MODULE_PRIVS_V11 = {ADMINISTER: '5c0a1f57-0074-4a10-9a02-000000000001', CORRECT: '5c0a1f57-0074-4a10-9a02-000000000002',
                    UNDO_ANY: 'module config.xml'}
if VERSION in ('v11', 'v12', 'v13'):
    NEW_PRIVS = dict(NEW_PRIVS, **MODULE_PRIVS_V11)
    catalog |= set(NEW_PRIVS)
# v12 (TASK-0077): episodes 1.8.0 config.xml creates both credentialing privileges (descriptions under 250 characters).
VIEW_CRED, MANAGE_CRED = 'AgenticMRS: View Credentials', 'AgenticMRS: Manage Credentials'
MODULE_PRIVS_V12 = {VIEW_CRED: 'module config.xml', MANAGE_CRED: 'module config.xml'}
if VERSION in ('v12', 'v13'):
    NEW_PRIVS = dict(NEW_PRIVS, **MODULE_PRIVS_V12)
    catalog |= set(NEW_PRIVS)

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
# SEC[P2|AUTHZ|SEC-1352]: (live in dev since v4/v5/v6, re-checked live by security 2026-12-19: Registration Clerk and persona-therapist hold the pair) Edit Admission Locations is a ward / bed-layout CONFIGURATION privilege: bedmanagement 7.2.0 setBedLayoutForAdmissionLocation is @Authorized(any of Edit Admission Locations, Manage Locations), so a holder can re-grid any ward over REST (POST /admissionLocation/{uuid} bedLayout; saveAdmissionLocation also needs core Manage Locations downstream, not granted). It is granted through every visit-editing role because VisitWithBedPatientAssignmentSaveHandler calls unAssignBedsInEndedVisit (requireAll Assign Beds + Edit Admission Locations) on EVERY save of a visit that has a stop date, bed or no bed. Doctor / mid-level / nurse also need the pair for ward.discharge (DELETE /beds), so for them it is a real grant; the excess is front desk (Registers Patients) and any direct holder of Writes Clinical Notes (persona-therapist). Fix before production: server-side end-visit / bed-release path with its own narrow check in a module/daemon service (not a session proxy, SEC-1306), then drop it from Registers Patients and Writes Clinical Notes (SEC-REVIEW 2026-12-18; owner: schema/setup; roles = human approval)
# SEC[P3|AUTHZ|SEC-1353]: (live in dev, v6, re-checked 2026-12-19) Assign Beds + Edit Admission Locations together (bedmanagement assign / unassign / deleteBedPatientAssignment are requireAll on the pair; Assign Beds alone does nothing) let every visit-editing role, incl. front desk and therapist, put any patient in any bed or free any bed over REST (audited; the phone shows ward buttons to doctor / mid-level / nurse only; same class as SEC-1307). Goes away for front desk / therapist with the SEC-1352 fix (SEC-REVIEW 2026-12-18)
VISIT_END = ["Get Admission Locations", "Assign Beds", "Edit Admission Locations"]
PROGRAMS = ["Add Patient Programs", "Edit Patient Programs"]
RELS = ["Add Relationships", "Edit Relationships"]
# SEC-1354 CLOSED by v6 (applied in dev 2026-12-19, orchestrator decision after VERIFY25 / BUG-0225): Add Orders is off Organizational: Nurse and Organizational: Pharmacist (V6_REMOVE); sign = cosign personas get no order entry on the phone until cycle 4. v4 / v5 (not live) still carry the exception below; never re-apply them without it removed.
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
     # SEC[P3|AUTHZ|SEC-1305]: (live in dev, v6, re-checked 2026-12-19: nurse, lab tech, therapist, doctor / midlevel hold Edit Observations; pharmacist does not; moved here from the superseded v2 gen.py, SEC-REVIEW 2026-12-18 F6) core Edit Observations is not scoped by encounter or obs type, so every holder can edit (void + replace) any obs over REST: here nurse (Enters Vitals) and lab tech (Enters Vitals + Edits Existing Encounters, which also needs Edit Encounters for the lab result save on the order's existing encounter, any encounter editable). The pharmacist no longer holds it (F6: Add Encounters / Add Observations direct, no Enters Vitals). Audited (changedBy / voidedBy), signed-in staff. Fix before production: encounter-type edit privileges (Initializer encountertypes) or a module endpoint for vitals amend / result save (owner: schema/setup; roles = human approval)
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
     # Create Attachments (orchestrator 2026-12-18, owner: Results "Upload" photo / PDF must work): lab_tech shows
     # result.add, which uploads with POST /attachment. attachments 4.1.0 (deployed omod, read 2026-12-18):
     # AttachmentsService.save = @Authorized(Create Attachments), reads = View Attachments (held via Uses Patient
     # Summary); the list read also calls ObsService.getObservations (Get Observations, held).
     # SEC[P3|AUTHZ|SEC-1383]: attachments 4.1.0 REST upload (AttachmentResource.upload -> ComplexObsSaver ->
     # ObsService.saveObs) never calls AttachmentsService.save, so the server checks only Add OR Edit Observations, not
     # Create Attachments: any holder of Add Observations (pharmacist, clerk, every vitals role) can attach a file to any
     # patient over REST; Create Attachments only gates the phone button. Fix before production: a module-side check or
     # an upstream fix (owner: setup/schema; roles = human approval)
     [U_SUMMARY, U_VITALS, U_EDITENC], ["Edit Orders", "Create Attachments"] + QUEUE_WRITE + [ACK]),
    # Add Encounters: clerk admin note (note_policy admin only, server-side note-type check = SEC-1307 class).
    # Get Encounter Roles: the note's encounter provider. Cashier: no stock cashier Application role exists.
    # No AgenticMRS: Acknowledge Orders: order.acknowledge is show: 0 for the clerk (TASK-0066, orchestrator 2026-12-18:
    # the clerk does not get core Get Orders, which the button also needs). Re-add both only when TASK-0065 serves the
    # clerk scope (referral / follow-up) without core Get Orders and the persona file shows the button.
    ("fab43ac4-79bc-4f3d-805b-bd3a82ce41e9", "Organizational: Registration Clerk", "Registration Clerk",
    # View Attachments (orchestrator 2026-12-18): the clerk shows record.add; the follow-up GET /attachment?patient= is
    # AttachmentsService.getAttachments = @Authorized(View Attachments). That read ALSO calls core
    # ObsService.getObservations (Get Observations), which the clerk does not get (clerk clinical reads = owner decision,
    # BUG-0113, minimum necessary): the upload POST works (Add Observations via Registers Patients), the list after it
    # shows "Not available for your role" until that decision.
     [U_REG], ["App: Service Queues Clerk", "Add Encounters", "Get Encounter Roles", "Create Attachments",
               "View Attachments", "Manage Cashier Bills", "View Cashier Bills", "View Cashier Metadata"]),
    # admin chain unchanged: same description, inherited roles (they keep Privilege Level: High) and own privilege; + ACK
    ("2f087f90-9c47-4262-bfce-23c7862e727e", "Organizational: System Administrator", None,
     ["Application: Configures Forms", "Application: Configures Metadata", "Application: Administers System"],
     ["App: Service Queues Clinic Administrator", ACK]),
]
ROLES = STOCK_APP + ORG

# ---- v5 (2026-12-19): corrective additions inside the owner's 2026-12-18 cycle-2 approval -----------------------------
# The v4 apply smoke (TASK-0064 "Apply run") failed with 403 on front desk POST /visit and on the lab tech's result save
# ("Privileges required: Get Beds"). Read from the deployed omods (write-path-privileges.json):
#  - bedmanagement 7.2.0 VisitWithBedPatientAssignmentValidator runs on EVERY Visit save (create, update, end) and calls
#    BedManagementService.getBedPatientAssignmentByVisit = @Authorized(requireAll Get Admission Locations, Get Beds);
#  - bedmanagement EncounterWithBedPatientAssignmentSaveHandler runs on every save of an EXISTING encounter (lab result on
#    the order's encounter, encounter void) and calls getBedPatientAssignmentByEncounter = the same requireAll pair.
# So Get Beds goes next to Get Admission Locations on every stock role that holds Add/Edit Visits or Edit Encounters
# without it today (Enters ADT Events already has it). Get Beds is a read of bed assignments (held by every login via
# Privilege Level: High today, so still a net narrowing). Not added to Enters Vitals / Pharmacist: they only create
# NEW encounters, which the handler skips.
# SEC[P3|PHI-ACCESS|SEC-1400]: (v5, applied in dev 2026-12-19) Get Beds is granted only because bedmanagement's visit validator / encounter save handler read bed assignments as the session user (requireAll Get Admission Locations + Get Beds), but it also lets front desk (Registers Patients), lab tech (Edits Existing Encounters) and any Writes Clinical Notes holder (persona-therapist) read every bed assignment over REST (GET /beds, /admissionLocation?v=full: the ward census, who lies in which bed), beyond any button they show (minimum necessary). Fix before production: the same server-side end-visit / result-save path as SEC-1352 (daemon or proxy-privilege inside a module service, not a session proxy, SEC-1306), or an upstream bedmanagement change that adds a proxy privilege in its handlers; then drop Get Beds from these three roles (owner: setup/schema; roles = human approval)
V5_ADD = {U_REG: ["Get Beds"], U_NOTES: ["Get Beds"], U_EDITENC: ["Get Beds"]}
if VERSION in ('v5', 'v6', 'v7', 'v8', 'v9', 'v10', 'v11', 'v12', 'v13'):
    ROLES = [(u, n, (d.replace('TASK-0064 v4', 'TASK-0064 v5') if d else d), inh, pr + [x for x in V5_ADD.get(n, []) if x not in pr])
             for u, n, d, inh, pr in ROLES]

# ---- v6 (2026-12-19): corrective after ui-tester VERIFY25, inside the owner's 2026-12-18 cycle-2 approval -------------
# Read from the deployed omods / core jar (javap, write-path-privileges.json):
#  - BUG-0222: POST /programenrollment with attributes (episode title, care plan description / goals): REST
#    PatientProgramAttributeResource2_2.setAttributeType -> ProgramAttributeTypeResource2_2.getByUniqueId ->
#    ProgramWorkflowService.getProgramAttributeTypeByUuid = @Authorized("Get Patient Program Attribute Types"). That
#    privilege is not in the DB (core checks it by literal name, no changeset creates it): created by the v6 privileges
#    CSV (NEW_PRIVS). savePatientProgram = Add or Edit Patient Programs (held); the episodes module's
#    SingleOpenEnrollmentValidator uses proxy privileges.
#  - BUG-0224: emrapi 3.5.1 EmrApiProperties.get{Admission,TransferWithinHospital,ExitFromInpatient,TransferRequest}
#    EncounterType / getClinicianEncounterRole -> MetadataMappingService.getMetadataItem = @Authorized("View Metadata
#    Via Mapping") (metadatamapping 2.0.0). Without it GET /emrapi/configuration returns those as null and
#    AdtServiceImpl.getInpatientAdmissions / getInpatientRequests query with null types (0 rows: "Patients 0", "not set
#    up"). Bed reads (GET /admissionLocation, bedLayouts = Get Admission Locations + Get Beds) were already held.
#  - BUG-0228 (orchestrator decision 2026-12-19, DEFERRED): clerk Get Observations. REST representation of the saved
#    encounter (obs), attachment (complex obs) and photo obs needs it (400 / 500 / XML <object/> without it).
#  - BUG-0225 / SEC-1354 (orchestrator decision 2026-12-19): Add Orders OFF nurse and pharmacist now (sign = cosign
#    personas get no order entry on the phone until cycle 4). Pharmacist dispense / pause / close keep working through
#    Edit Orders (fhir2 MedicationRequest PATCH = Add OR Edit Orders) + Edit Medication Dispense.
# SEC[P2|PHI-ACCESS|SEC-1401]: P3 -> P2 by security 2026-12-19 (SEC-REVIEW-2026-12-19: minimum necessary is a required control, and with Get Encounters + Get Patients this is the full clinical record). (v6, dev) clerk Get Observations is core-wide (not scoped by concept / encounter type): front desk can read every obs of every patient over REST (vitals, results, notes), beyond the admin note / record / photo it needs (minimum necessary, 45 CFR 164.502(b)). Granted by orchestrator decision 2026-12-19 because REST builds the response of those saves through Get Observations. Fix before production: a module endpoint for the clerk's admin note / record / photo that returns only the saved uuid, or encounter-type view privileges (owner: setup/schema; roles = human approval)
V6_ADD = {"Organizational: Doctor": ["Get Patient Program Attribute Types", "View Metadata Via Mapping"],
          "Organizational: Mid-level Provider": ["Get Patient Program Attribute Types", "View Metadata Via Mapping"],
          "Organizational: Nurse": ["Get Patient Program Attribute Types", "View Metadata Via Mapping"],
          "Organizational: Registration Clerk": ["Get Observations"]}
V6_REMOVE = {"Organizational: Nurse": ["Add Orders"], "Organizational: Pharmacist": ["Add Orders"]}
if VERSION in ('v6', 'v7', 'v8', 'v9', 'v10', 'v11', 'v12', 'v13'):
    ROLES = [(u, n, (d.replace('TASK-0064 v5', 'TASK-0064 v6') if d else d), inh,
              [x for x in pr if x not in V6_REMOVE.get(n, [])] + [x for x in V6_ADD.get(n, []) if x not in pr])
             for u, n, d, inh, pr in ROLES]
APPROVED_GRANTS = {}  # per login: grants beyond the previous live version, for dryrun_v4.py NARROW
if VERSION == 'v6':
    APPROVED_GRANTS = {'doctor': V6_ADD["Organizational: Doctor"], 'midlevel': V6_ADD["Organizational: Mid-level Provider"],
                       'nurse': V6_ADD["Organizational: Nurse"], 'clerk': V6_ADD["Organizational: Registration Clerk"]}
ROLES_V6 = list(ROLES)  # v7: the previous live version, for the per-login approvedGrants (v7 - v6)

# ---- v7 (2026-12-19): owner role rules, TASK-0067 (DRAFT: apply only after the humanizer's persona files) -------------
# Owner 2026-12-19 (TASK-0067 "Needs human approval: given"): "clerk can upload and read and write observations notes. all
# roles will have read privileges. clerk can also register, assign beds, queues etc. use your judgement. for pharmacist,
# allow medication order privileges."
#  1. Read for all roles: the TASK-0067 section 1 read set on every Organizational persona role, through the stock
#     Application: Uses Patient Summary (it already carries READ; Doctor / Mid-level / Nurse / Pharmacist / Lab Technician
#     inherit it, the Registration Clerk now does too). READ_ALL_ADD = the section 1 reads READ lacks + the metadata reads
#     the phone needs: Get Beds / Get Admission Locations (ward list, bed layout), Get Medication Dispense (dispense
#     history), View Metadata Via Mapping (emrapi ADT config, BUG-0224), Get Patient Program Attribute Types (episode /
#     care plan attributes, BUG-0222; created by the privileges CSV, NEW_PRIVS). Get Relationships, Get Locations, Get
#     Encounter Types, Get Order Types: Authenticated (every login, implicit).
#  2. Clerk: inherits Uses Patient Summary (reads). No new write privilege: humanizer's final clerk.json (orchestrator
#     2026-12-19) says the clerk must NOT hold Edit Observations (record.delete stays 0: DELETE /attachment and any obs
#     edit would reach clinical obs) and its grant list has no Edit Encounters, so the clerk writes NEW notes / obs /
#     uploads only (Add Encounters + Add Observations). Everything else the owner listed is already on Registers Patients / the clerk row:
#     Add / Edit Patients + People + Patient Identifiers, Add / Edit Visits, Add Observations, Assign Beds + Edit
#     Admission Locations + Get Beds (v5), Manage Queue Entries + Get Queue Rooms, Manage Appointments, Add Encounters,
#     Manage / View Cashier Bills, Create / View Attachments. Clinical writes stay off (V7_CLERK_NO_WRITE, checked below).
#  3. Pharmacist: + Add Orders (medication orders; ORDER_CREATE / ORDER_DISCONTINUE). The phone shows New order on the
#     Medicines tab only (order_types: ["drug"], persona file, humanizer).
# No admin-class privilege for anyone (FORBID below, unchanged: Edit Users, Manage Roles / Privileges / Providers / Global
# Properties, Get Users, ...).
# SEC[P2|AUTHZ|SEC-1447]: (v7 draft, TASK-0067) core Add Orders is not scoped by order type: OrderService.saveOrder = @Authorized(any Edit Orders, Add Orders) and getNextOrderNumberSeedSequenceValue = Add Orders for EVERY order type, so the pharmacist can save a lab / test order over REST although the phone shows New order only for drug orders (order_types: ["drug"], display only; smoke_v7 records it as the known display-only limit, write-path-privileges.json display_only_limits). Fix before production: an order save handler / AOP advice in a module that refuses non-drug order types for the pharmacist role, or order-type privileges (OrderType has no privilege field in core 2.x; upstream) (owner: setup/schema; roles = human approval)
# SEC[P2|AUTHZ|SEC-1448]: (v7, TASK-0067) clerk Add Observations + Add Encounters are core-wide (not scoped by encounter / obs type): front desk can create any encounter with any obs over REST (vitals, results, ward ADT, guardian consent SEC-1195) and upload any attachment (SEC-1383), beyond its admin notes and records (owner: "write observations notes"; vitals / results stay clinical writes, display only on the phone). Edit Observations / Edit Encounters are NOT granted (final clerk.json 2026-12-19), so existing obs and encounters stay read-only for the clerk. Fix before production: encounter-type edit privileges (Initializer encountertypes) or a module endpoint for the clerk admin note / record that checks the type (owner: setup/schema; roles = human approval)
# SEC[P2|PHI-ACCESS|SEC-1449]: (v7 draft, TASK-0067) the all-roles read set (owner decision 2026-12-19) gives the Registration Clerk the full clinical record over REST (orders, allergies, conditions, problems, programs, dispense history; obs = SEC-1401) and every persona the ward / bed census (Get Beds + Get Admission Locations), beyond the buttons each one shows (minimum necessary, 45 CFR 164.502(b) / DPDP purpose limitation). Owner-approved for dev. Fix before production: per-persona read scopes on a module read endpoint, or narrow the read set per role after the persona journeys are known (owner: setup/schema; roles + PHI handling = human approval)
# SEC[P3|AUTHZ|SEC-1450]: (v7 draft, TASK-0067) the clerk keeps Edit Visits + the bed pair (Assign Beds + Edit Admission Locations, via Registers Patients) and now uses them for ward admit / transfer / discharge: front desk can end, re-date or re-type any clinical visit and change bed assignments / admission locations over REST (with SEC-1352 / SEC-1353). Fix before production: the end-visit / discharge the clerk needs goes through a narrow server path (owner: setup; roles = human approval)
READ_ALL_ADD = ["Get Beds", "Get Admission Locations", "Get Medication Dispense", "View Metadata Via Mapping",
                "Get Patient Program Attribute Types"]
V7_ADD = {U_SUMMARY: READ_ALL_ADD,
          "Organizational: Pharmacist": ["Add Orders"]}
V7_INHERIT = {"Organizational: Registration Clerk": [U_SUMMARY]}
# TASK-0067 section 1 (checked on every persona login, server set = session + Authenticated)
READ_BASELINE = ["Get Patients", "Get People", "Get Visits", "Get Encounters", "Get Observations", "Get Orders",
                 "Get Allergies", "Get Conditions", "Get Problems", "Get Concepts", "Get Providers", "Get Patient Programs",
                 "Get Relationships", "Get Care Settings", "Get Queue Entries", "Get Queues", "Get Beds",
                 "Get Admission Locations", "View Attachments", "Get Medication Dispense", "View Appointments"]
V7_CLERK_NO_WRITE = ["Edit Observations", "Edit Encounters", "Add Allergies", "Edit Allergies", "Remove Allergies", "Add Orders", "Edit Orders", "Delete Orders",
                     "Edit Conditions", "Delete Conditions", "Add Problems", "Edit Problems", "Remove Problems",
                     "Edit Diagnoses", "Delete Diagnoses", "Edit Medication Dispense",
                     "Task: stockmanagement.stockItems.dispense", "Add Patient Programs", "Edit Patient Programs"]
if VERSION in ('v7', 'v8', 'v9', 'v10', 'v11', 'v12', 'v13'):
    ROLES = [(u, n, (d.replace('TASK-0064 v6', 'TASK-0067 v7') if d else d), inh + [x for x in V7_INHERIT.get(n, []) if x not in inh],
              pr + [x for x in V7_ADD.get(n, []) if x not in pr])
             for u, n, d, inh, pr in ROLES]
# v8: the previous live version (v7 -nopending: no Acknowledge Orders), for the per-login approvedGrants (v8 - v7)
ROLES_V7 = [(u, n, d, inh, [x for x in pr if x != ACK]) for u, n, d, inh, pr in ROLES]

# ---- v8 (2026-12-19): cycle 4 cosign, TASK-0070 (owner asked for cosign 2026-12-19; inside the cycle-2 roles approval) --
# PERSONAS.md section 5, hold until cosigned: the nurse submits, doctor / mid-level cosign, the admin does both.
#  - Nurse: + Submit Orders For Cosign (POST /agenticmrs/pendingorder, own sent list). Get Orders (the list reads need
#    it) is already held through Application: Uses Patient Summary (v7 read set), so it is not added again. Still NO Add
#    Orders (V8_RULES), so the nurse cannot place an order directly (BUG-0225 / SEC-1354 stay closed).
#  - Doctor, Mid-level Provider, System Administrator: + Cosign Orders. They already hold Add Orders and the order-save
#    set (the cosign saves the order encounter as the cosigner). The module lists as cosigners only providers whose user
#    holds Cosign Orders + Add Orders.
#  - System Administrator only: + Cosign Any Order (admin override: cosign / return a request named to another doctor).
#  - Acknowledge Orders (nurse, pharmacist, lab tech, admin, since v4) now exists: the full CSV variant carries it.
V8_ADD = {"Organizational: Nurse": [SUBMIT],
          "Organizational: Doctor": [COSIGN],
          "Organizational: Mid-level Provider": [COSIGN],
          "Organizational: System Administrator": [COSIGN, COSIGN_ANY]}
# login -> (privileges it must hold, privileges it must not hold); checked on the generated model
V8_RULES = {"nurse": ([SUBMIT, "Get Orders", ACK], ["Add Orders", COSIGN, COSIGN_ANY]),
            "doctor": ([COSIGN, "Add Orders", "Get Orders"], [COSIGN_ANY, SUBMIT]),
            "midlevel": ([COSIGN, "Add Orders", "Get Orders"], [COSIGN_ANY, SUBMIT]),
            "pharmacist": ([ACK], [SUBMIT, COSIGN, COSIGN_ANY]),
            "lab_tech": ([ACK], [SUBMIT, COSIGN, COSIGN_ANY, "Add Orders"]),
            "clerk": ([], [SUBMIT, COSIGN, COSIGN_ANY, ACK, "Add Orders"]),
            "super_admin": ([COSIGN, COSIGN_ANY, ACK, "Add Orders"], [])}
if VERSION in ('v8', 'v9', 'v10', 'v11', 'v12', 'v13'):
    ROLES = [(u, n, (d.replace('TASK-0067 v7', 'TASK-0070 v8') if d else d), inh, pr + [x for x in V8_ADD.get(n, []) if x not in pr])
             for u, n, d, inh, pr in ROLES]
ROLES_V8 = list(ROLES)  # v9: the previous live version (v8 full), for the per-login approvedGrants (v9 - v8)

# ---- v9 (2026-12-19): cycle 6 consults, TASK-0072 (PERSONAS.md section 9; inside the owner's persona program) --------
#  - Request Consults (POST /agenticmrs/consult, withdraw, close own): doctor, mid-level, admin (consult.request = 1).
#  - Respond To Consults (accept / decline / answer / close): doctor, mid-level, pharmacist, admin (consult.respond = 1).
#    The answer is a Visit Note saved first through POST /encounter: Add Encounters + Add Observations + Get Encounters,
#    already held by all four (pharmacist: direct since v4 F6). Every requester / responder needs a provider record
#    (checked by the module; the 7 login-* users have one).
#  - Nurse, clerk, lab tech: neither (V9_RULES).
V9_ADD = {"Organizational: Doctor": [REQUEST, RESPOND],
          "Organizational: Mid-level Provider": [REQUEST, RESPOND],
          "Organizational: Pharmacist": [RESPOND],
          "Organizational: System Administrator": [REQUEST, RESPOND]}
NOTE_SET = ["Add Encounters", "Add Observations", "Get Encounters"]
V9_RULES = {"doctor": ([REQUEST, RESPOND] + NOTE_SET, []),
            "midlevel": ([REQUEST, RESPOND] + NOTE_SET, []),
            "pharmacist": ([RESPOND] + NOTE_SET, [REQUEST]),
            "nurse": ([], [REQUEST, RESPOND]),
            "lab_tech": ([], [REQUEST, RESPOND]),
            "clerk": ([], [REQUEST, RESPOND]),
            "super_admin": ([REQUEST, RESPOND], [])}
if VERSION in ('v9', 'v10', 'v11', 'v12', 'v13'):
    ROLES = [(u, n, (d.replace('TASK-0070 v8', 'TASK-0072 v9') if d else d), inh, pr + [x for x in V9_ADD.get(n, []) if x not in pr])
             for u, n, d, inh, pr in ROLES]
ROLES_V9 = list(ROLES)  # v10: the previous live version (v9 full), for the per-login approvedGrants (v10 - v9)

# ---- v10 (2026-12-20): cycle 7a order.complete, TASK-0073 (PERSONAS.md section 8; inside the owner's persona program) --
#  - Nurse: + Edit Orders. Mark done / Undo = POST /order/{uuid}/fulfillerdetails/ (OrderService.updateOrderFulfillerStatus
#    = @Authorized(Edit Orders)); the look-before-resend GET /order/{uuid} = Get Orders (held via Uses Patient Summary).
#    Still NO Add Orders (V8_RULES), so the nurse cannot place an order directly.
#  - Doctor / mid-level / pharmacist / lab tech / admin already hold Edit Orders; clerk: none (V7_CLERK_NO_WRITE).
# SEC[P2|AUTHZ|SEC-1521]: (v10, TASK-0073) core Edit Orders is not scoped by order type or by action: the nurse can set the fulfiller status of ANY order (incl. drug orders, which the phone never offers Mark done on) and, through OrderService.saveOrder = @Authorized(any Edit Orders, Add Orders), reach other order saves over REST (revise / discontinue paths still need an order context the nurse lacks on the phone, display only). smoke_v11 records the nurse completing a drug order as KNOWN. Fix before production: a module advice on updateOrderFulfillerStatus that limits the nurse to lab / other order types at her location, or a module endpoint with its own privilege (owner: setup/schema; roles = human approval)
V10_ADD = {"Organizational: Nurse": ["Edit Orders"]}
V10_RULES = {"nurse": (["Edit Orders", "Get Orders", SUBMIT, ACK], ["Add Orders", COSIGN, COSIGN_ANY, REQUEST, RESPOND]),
             "pharmacist": (["Edit Orders"], [SUBMIT, COSIGN, COSIGN_ANY, REQUEST]),
             "lab_tech": (["Edit Orders"], ["Add Orders", SUBMIT, COSIGN, COSIGN_ANY]),
             "clerk": ([], ["Edit Orders", "Add Orders"]),
             "doctor": (["Edit Orders", "Add Orders", COSIGN, REQUEST, RESPOND], [COSIGN_ANY, SUBMIT]),
             "midlevel": (["Edit Orders", "Add Orders", COSIGN, REQUEST, RESPOND], [COSIGN_ANY, SUBMIT]),
             "super_admin": (["Edit Orders"], [])}
if VERSION in ('v10', 'v11', 'v12', 'v13'):
    ROLES = [(u, n, (d.replace('TASK-0072 v9', 'TASK-0073 v10') if d else d), inh, pr + [x for x in V10_ADD.get(n, []) if x not in pr])
             for u, n, d, inh, pr in ROLES]
ROLES_V10 = list(ROLES)  # v11: the previous live version (v10), for the per-login approvedGrants (v11 - v10)

# ---- v11 (2026-12-20): cycle 7b MAR (TASK-0074, owner decisions Q2 2026-12-19) + BUG-0330 undo override ------------
#  - Administer Medications (dose save = POST /encounter of type Medication administration, whose edit privilege it is;
#    own void <= 24 h = DELETE /encounter/{uuid}, core voidEncounter = Edit Encounters): nurse, doctor, mid-level, admin.
#    The due list GET /agenticmrs/mar needs Get Orders + Get Observations (+ Get Patients for the ward), already held.
#    Own void also needs Edit Encounters + Edit Observations: nurse / doctor / mid-level hold both since v4 (checked below).
#  - Correct Medication Administration (void another person's dose or your own after 24 h): admin only.
#  - Undo Any Order Completion (undo another user's Mark done, or after 24 h): admin only (owner 2026-12-16: admin keeps
#    everything; mirrors Cosign Any Order). Mark done / Undo itself (POST /agenticmrs/order/{uuid}/complete |
#    /undo-complete) = Edit Orders + Get Orders, unchanged since v10.
#  - Pharmacist, lab tech, clerk: none of the three (V11_RULES).
V11_ADD = {"Organizational: Nurse": [ADMINISTER],
           "Organizational: Doctor": [ADMINISTER],
           "Organizational: Mid-level Provider": [ADMINISTER],
           "Organizational: System Administrator": [ADMINISTER, CORRECT, UNDO_ANY]}
VOID_SET = ["Edit Encounters", "Edit Observations", "Get Encounters", "Get Observations", "Get Orders"]
V11_RULES = {"nurse": ([ADMINISTER] + VOID_SET, [CORRECT, UNDO_ANY]),
             "doctor": ([ADMINISTER] + VOID_SET, [CORRECT, UNDO_ANY]),
             "midlevel": ([ADMINISTER] + VOID_SET, [CORRECT, UNDO_ANY]),
             "pharmacist": ([], [ADMINISTER, CORRECT, UNDO_ANY]),
             "lab_tech": ([], [ADMINISTER, CORRECT, UNDO_ANY]),
             "clerk": ([], [ADMINISTER, CORRECT, UNDO_ANY]),
             "super_admin": ([ADMINISTER, CORRECT, UNDO_ANY], [])}
if VERSION in ('v11', 'v12', 'v13'):
    ROLES = [(u, n, (d.replace('TASK-0073 v10', 'TASK-0074 v11') if d else d), inh, pr + [x for x in V11_ADD.get(n, []) if x not in pr])
             for u, n, d, inh, pr in ROLES]
ROLES_V11 = list(ROLES)  # v12: the previous live version (v11), for the per-login approvedGrants (v12 - v11)

# ---- v12 (2026-12-24): staff credentialing, TASK-0077 (owner request + approval in session 2026-12-24: "only accessed
# via admin for now via settings"; a credentialer / clerk persona later is a separate owner decision) ---------------------
#  - View Credentials (every GET /agenticmrs/credentialing/...) and Manage Credentials (every write, upload, AI
#    extraction accept, mailto) to Organizational: System Administrator only. Role descriptions are not changed, so
#    every other CSV row stays byte-identical to v11.
V12_ADD = {"Organizational: System Administrator": [VIEW_CRED, MANAGE_CRED]}
V12_RULES = {login: ([], [VIEW_CRED, MANAGE_CRED]) for login in ("doctor", "nurse", "midlevel", "pharmacist", "lab_tech", "clerk")}
V12_RULES["super_admin"] = ([VIEW_CRED, MANAGE_CRED], [])
if VERSION in ('v12', 'v13'):
    ROLES = [(u, n, d, inh, pr + [x for x in V12_ADD.get(n, []) if x not in pr]) for u, n, d, inh, pr in ROLES]
ROLES_V12 = list(ROLES)  # v13: the previous live version (v12), for the per-login approvedGrants (v13 - v12)

# ---- v13 (2026-12-24): credentialer persona, TASK-0086 (owner 2026-12-24: "build a credentialer access with only order
# privileges in credential db otherwise read only on other areas", read as: writes only inside the credentialing records,
# read-only everywhere else; DEFERRED "2026-12-24 Owner decisions") -----------------------------------------------------
#  - ONE new role, appended (every v12 row stays byte-identical): Organizational: Credentialer inherits the stock
#    Application: Uses Patient Summary (the TASK-0067 read set every persona has: chart + provider list + metadata reads)
#    and holds View + Manage Credentials directly. The module needs nothing else: CredentialingServiceImpl checks only
#    these two and lends Manage Providers / Get Providers for the Provider summary write (SEC-1775); the ai-gateway
#    extract / upload authz asks for the same two (config.yaml features.credential_extract / credentialing_upload).
# SEC[P3|AUTHZ|SEC-1811]: (v13, refs SEC-1775) a non-admin role now holds Manage Credentials, so the proxy Manage Providers in CredentialingServiceImpl.saveProvider (six summary attributes only) is reachable by the credentialer; check the module never widens what it sets there (owner: security/schema)
# SEC[P2|PHI-ACCESS|SEC-1812]: (v13, refs SEC-1449) the credentialer gets the all-roles clinical read set (owner: "read only on other areas"), i.e. every chart over REST although the job needs only the staff records; same class as the clerk's read set. Fix before production with the per-persona read scopes of SEC-1449 (owner: setup/schema; PHI = human approval)
CREDENTIALER = "Organizational: Credentialer"
V13_ROLE = ("5c0a1f57-0086-4a10-9a01-000000000001", CREDENTIALER,
            "Credentialer: staff credentialing records only (licences, DEA, applications, references, documents, AI extract); "
            "reads the chart read-only (TASK-0086 v13)",
            [U_SUMMARY], [VIEW_CRED, MANAGE_CRED])
# credentialer: no write privilege at all except Manage Credentials (prefix rule) + the explicit list below
WRITE_PREFIXES = ("Add ", "Edit ", "Delete ", "Remove ", "Manage ", "Purge ", "Create ", "Assign ", "Task: ", "Form Entry",
                  "App: ", "Upload ", "Import ", "AgenticMRS: ")
V13_ALLOWED_WRITES = {MANAGE_CRED, VIEW_CRED}
V13_MUSTNOT = ["Add Orders", "Edit Orders", "Delete Orders", "Add Encounters", "Edit Encounters", "Add Observations",
               "Edit Observations", "Add Allergies", "Edit Allergies", "Edit Conditions", "Add Patients", "Edit Patients",
               "Add Visits", "Edit Visits", "Create Attachments", "Manage Queue Entries", "Manage Appointments",
               "Add Users", "Edit Users", "Edit User Passwords", "Get Users", "Manage Roles", "Manage Privileges",
               "Manage Providers", "Manage Global Properties", SUBMIT, COSIGN, COSIGN_ANY, ACK, REQUEST, RESPOND,
               ADMINISTER, CORRECT, UNDO_ANY, "Edit Medication Dispense", "Task: stockmanagement.stockItems.dispense"]
V13_RULES = {"credentialer": ([VIEW_CRED, MANAGE_CRED], V13_MUSTNOT)}
if VERSION == 'v13':
    ROLES = ROLES + [V13_ROLE]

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
if VERSION == 'v13':  # TASK-0086: dev login persona-credentialer (personaId credentialer)
    LOGINS["persona-credentialer"] = ("credentialer", [CREDENTIALER])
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
    # v7 (seen on the v7 apply, 2026-12-19): on every backend start the reference application re-syncs Privilege Level:
    # High / Full with the whole catalogue, so the privilege the v6 CSV created reaches them (admin chain only; no
    # non-admin CSV role inherits a privilege level)
    # v8: the same sync gives them the four episodes 1.4.0 privileges (seen live 2026-12-19: Cosign Orders / Cosign Any
    # Order on High + Full after the first 1.4.0 start)
    if VERSION in ('v7', 'v8', 'v9', 'v10', 'v11', 'v12', 'v13'):
        for lvl in ('Privilege Level: High', 'Privilege Level: Full'):
            if lvl in ov:
                ov[lvl]['own'] |= set(NEW_PRIVS)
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
            if p not in high and p not in PENDING and p not in had and p not in NEW_PRIVS:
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
    if VERSION in ('v7', 'v8', 'v9', 'v10', 'v11', 'v12', 'v13'):
        auth = effective(ov, 'Authenticated')
        for login, (_, rnames) in LOGINS.items():
            if 'System Developer' in rnames:
                continue
            s = set().union(*[effective(ov, r) for r in rnames]) | auth
            miss = [x for x in READ_BASELINE if x not in s]
            if miss:
                bad.append((login, miss, 'TASK-0067 section 1 read set not held'))
        clerk = effective(ov, 'Organizational: Registration Clerk')
        if clerk & set(V7_CLERK_NO_WRITE):
            bad.append(('clerk', sorted(clerk & set(V7_CLERK_NO_WRITE)), 'clinical write (TASK-0067: stays off)'))
    if VERSION in ('v8', 'v9', 'v10', 'v11', 'v12', 'v13'):
        for login, (must, mustnot) in V8_RULES.items():
            s = set().union(*[effective(ov, r) for r in LOGINS[login][1]])
            if [x for x in must if x not in s]:
                bad.append((login, [x for x in must if x not in s], 'TASK-0070 v8: must hold'))
            if [x for x in mustnot if x in s]:
                bad.append((login, [x for x in mustnot if x in s], 'TASK-0070 v8: must not hold'))
        holders = sorted(n for _, n, _, _, _ in roles if COSIGN_ANY in effective(ov, n) and n not in ADMIN_CHAIN)
        if holders:
            bad.append((holders, COSIGN_ANY, 'TASK-0070 v8: admin only'))
    if VERSION in ('v9', 'v10', 'v11', 'v12', 'v13'):
        for login, (must, mustnot) in V9_RULES.items():
            s = set().union(*[effective(ov, r) for r in LOGINS[login][1]])
            if [x for x in must if x not in s]:
                bad.append((login, [x for x in must if x not in s], 'TASK-0072 v9: must hold'))
            if [x for x in mustnot if x in s]:
                bad.append((login, [x for x in mustnot if x in s], 'TASK-0072 v9: must not hold'))
    if VERSION in ('v10', 'v11', 'v12', 'v13'):
        for login, (must, mustnot) in V10_RULES.items():
            s = set().union(*[effective(ov, r) for r in LOGINS[login][1]])
            if [x for x in must if x not in s]:
                bad.append((login, [x for x in must if x not in s], 'TASK-0073 v10: must hold'))
            if [x for x in mustnot if x in s]:
                bad.append((login, [x for x in mustnot if x in s], 'TASK-0073 v10: must not hold'))
    if VERSION in ('v12', 'v13'):
        for login, (must, mustnot) in V12_RULES.items():
            s = set().union(*[effective(ov, r) for r in LOGINS[login][1]])
            if [x for x in must if x not in s]:
                bad.append((login, [x for x in must if x not in s], 'TASK-0077 v12: must hold'))
            if [x for x in mustnot if x in s]:
                bad.append((login, [x for x in mustnot if x in s], 'TASK-0077 v12: must not hold'))
        for p in (VIEW_CRED, MANAGE_CRED):
            holders = sorted(n for _, n, _, _, _ in roles if p in effective(ov, n) and n not in ADMIN_CHAIN
                             and not (VERSION == 'v13' and n == CREDENTIALER))
            if holders:
                bad.append((holders, p, 'TASK-0077 v12 / TASK-0086 v13: admin (+ v13 credentialer) only'))
    if VERSION == 'v13':
        for login, (must, mustnot) in V13_RULES.items():
            s = set().union(*[effective(ov, r) for r in LOGINS['persona-credentialer'][1]])
            if [x for x in must if x not in s]:
                bad.append((login, [x for x in must if x not in s], 'TASK-0086 v13: must hold'))
            if [x for x in mustnot if x in s]:
                bad.append((login, [x for x in mustnot if x in s], 'TASK-0086 v13: must not hold'))
            writes = sorted(x for x in s if x.startswith(WRITE_PREFIXES) and x not in V13_ALLOWED_WRITES)
            if writes:
                bad.append((login, writes, 'TASK-0086 v13: credentialer holds a write privilege outside credentialing'))
        # every v12 row unchanged (the v13 change is one appended role)
        if [r for r in roles if r[1] != CREDENTIALER] != [r for r in ROLES_V12]:
            bad.append(('v13', 'a v12 row changed', 'TASK-0086 v13: only the Credentialer row may be added'))
    if VERSION in ('v11', 'v12', 'v13'):
        for login, (must, mustnot) in V11_RULES.items():
            s = set().union(*[effective(ov, r) for r in LOGINS[login][1]])
            if [x for x in must if x not in s]:
                bad.append((login, [x for x in must if x not in s], 'TASK-0074 v11: must hold'))
            if [x for x in mustnot if x in s]:
                bad.append((login, [x for x in mustnot if x in s], 'TASK-0074 v11: must not hold'))
        for p in (CORRECT, UNDO_ANY):
            holders = sorted(n for _, n, _, _, _ in roles if p in effective(ov, n) and n not in ADMIN_CHAIN)
            if holders:
                bad.append((holders, p, 'TASK-0074 v11: admin only'))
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
    out = os.path.join(H, '..', 'roles', f'agenticmrs-roles.csv.{VERSION}-draft' + ('-nopending' if WITHOUT_PENDING else ''))
    open(out, 'w').write("\n".join(lines) + "\n")
    print('wrote', os.path.normpath(out), f'({len(roles)} roles)')
    json.dump({n: sorted(effective(ov, n)) for _, n, _, _, _ in roles},
              open(os.path.join(H, f'effective-{VERSION}' + ('-nopending' if WITHOUT_PENDING else '') + '.json'), 'w'), indent=1)
    if WITHOUT_PENDING:
        print(f'wrote effective-{VERSION}-nopending.json')
        return
    uuids = {n: r['uuid'] for n, r in live.items()} | {n: u for u, n, _, _, _ in roles}
    # GET /session user.privileges = the assigned roles' effective privileges, WITHOUT the implicit Authenticated /
    # Anonymous roles (calibrated: TASK-0057 v1 session Doctor 85 = effective-v1 85; pharmacist 9). The server still
    # grants Authenticated's 27 on every check (Get Locations, Get Relationships, ...).
    exp = {}
    if VERSION in ('v7', 'v8', 'v9', 'v10', 'v11', 'v12', 'v13'):  # v7 - v6 / v8 - v7 / v9 - v8 / v10 - v9 per login (both from this generator's model, not from the live dump)
        ov6 = build_overlay({'v7': ROLES_V6, 'v8': ROLES_V7, 'v9': ROLES_V8, 'v10': ROLES_V9, 'v11': ROLES_V10, 'v12': ROLES_V11, 'v13': ROLES_V12}[VERSION])
        for login, (_, rnames) in LOGINS.items():
            APPROVED_GRANTS[login] = sorted(set().union(*[effective(ov, r) for r in rnames])
                                            - set().union(*[effective(ov6, r) for r in rnames]))
    for login, (pid, rnames) in LOGINS.items():
        s = set()
        for rn in rnames:
            s |= effective(ov, rn)
        exp[login] = {'personaId': pid, 'roles': rnames, 'roleUuids': [uuids[x] for x in rnames],
                      'superuser': 'System Developer' in rnames,
                      'sessionPrivileges': len(s), 'sessionPrivilegesWithoutPending': len(s - set(PENDING)),
                      'privileges': sorted(s), 'pending': sorted(s & set(PENDING)),
                      'approvedGrants': sorted(APPROVED_GRANTS.get(login, []))}
    json.dump({'_comment': f'TASK-0064 {VERSION} draft: expected session per persona login after apply (gen_v4.py{"" if VERSION == "v4" else " --version " + VERSION}). '
                           'Checked by dryrun_v4.py (offline) and dryrun_v4.py --live (read-only GET /session).',
               'pending': PENDING, 'newPrivileges': NEW_PRIVS, 'implicitAuthenticated': sorted(effective(ov, 'Authenticated')), 'logins': exp},
              open(os.path.join(H, f'persona-expectations-{VERSION}.json'), 'w'), indent=1)
    print(f'wrote effective-{VERSION}.json, persona-expectations-{VERSION}.json')


if __name__ == '__main__':
    main()
