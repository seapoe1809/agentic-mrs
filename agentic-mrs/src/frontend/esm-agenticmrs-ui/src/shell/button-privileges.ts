/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { type SessionUserLike, userHasPrivileges } from '../assistant/privileges';
import type { ButtonId } from './buttons';

/**
 * TASK-0057 (humanizer handoff): the ONE map from a phone button to the server privileges its write needs. A button whose
 * privilege the signed-in user lacks is hidden, so nobody types a form the server will refuse with 403 (copy guide 3.7:
 * hide actions the user can never do). Each entry is a list of alternatives; the user needs every privilege of at least
 * one alternative. No entry = always allowed (the server still decides).
 *
 * TASK-0064 v5 / v6 (2026-12-19): every entry now lists what the server checks on the button's WHOLE write path, as read from
 * the deployed omods / core jar: docker/initializer/roles-tools/write-path-privileges.json (service @Authorized, module
 * save handlers and validators, REST conversion reads). So the bedmanagement validator on every visit save (Get
 * Admission Locations + Get Beds), the visit-end bed handler (Assign Beds + Edit Admission Locations), the existing-
 * encounter bed handler on lab results, Get Care Settings / Get Providers on a new order, and so on are all here, and a
 * button never shows for a session whose Save would be refused. shell/button-privileges.test.ts checks this map against
 * that file. Not listed: privileges every login holds through the implicit Authenticated role (Get Locations, Get
 * Encounter Types, Get Order Types, Get Relationships, ...), because GET /session does not list them, so naming them
 * would hide the button from everyone.
 *
 * Display only: nothing is granted; a 403 that still happens on Save keeps the entries and says "You don't have access
 * to … Ask your clinic admin" (patient-summary/edit-common.tsx toSaveError, utils/errors.ts isPermissionDenied).
 *
 * Unknown privileges (signed out, a session without a privilege list, the jest mock) = allowed: never hide on missing
 * data. System Developer always passes (same rule as the framework's userHasAccess).
 *
 * Format note: docker/initializer/roles-tools/dryrun_v4.py reads this file. Keep each `const NAME = [...]` a flat list of
 * strings on one line, and each map entry on one line.
 */
// SEC[P3|AUTHZ|SEC-1307]: (applies to narrowed roles, i.e. the TASK-0057 v3 proposal; while TASK-0057 is rolled back every non-admin holds every write via Privilege Level: High, which is SEC-1271 P1) hiding is display only; the server's Add Encounters / Add Observations (and Edit Encounters / Edit Observations, SEC-1305) are not scoped by encounter type, so a role that holds them for one job can post other clinical encounters over REST: lab tech (Enters Lab Results) a clinician note, vitals or ward admit/transfer/discharge encounter; front desk (Add Observations for the ID photo) any obs. Persona scope therefore rests on this map + the persona matrix. Before production set EncounterType edit/view privileges per type (Initializer encountertypes) or route these writes through module endpoints (owner: setup/schema; roles = human approval)
// ENCOUNTER_CREATE: POST /encounter {obs} (note, vitals, form, immunization, referral, typed result, ward ADT):
// saveEncounter Add Encounters, saveObs Add Observations, REST conversion Get Visits + Get Concepts; v6 (BUG-0228): the
// reply is built through ObsService reads of the new obs (Get Observations; without it 400 "obs on class Encounter")
const NEW_ENCOUNTER = ['Add Encounters', 'Add Observations', 'Get Visits', 'Get Concepts', 'Get Observations'];

// MAR_ADMINISTER (TASK-0074): the dose encounter (ENCOUNTER_CREATE) + the MAR guard's privilege + the reads the sheet stands on
const MAR_ADMINISTER = ['AgenticMRS: Administer Medications', 'Add Encounters', 'Add Observations', 'Get Visits', 'Get Concepts', 'Get Observations', 'Get Orders', 'Get Allergies'];

// ORDER_CREATE: the order basket's new encounter (ENCOUNTER_CREATE) + saveOrder and the order-number seed (Add Orders:
// Edit Orders is not enough for a NEW order), REST conversion Get Care Settings (a session without it gets a 400 that
// wraps the privilege error, TASK-0064 smoke) + Get Providers (orderer)
const NEW_ORDER = ['Add Orders', 'Add Encounters', 'Add Observations', 'Get Visits', 'Get Concepts', 'Get Observations', 'Get Care Settings', 'Get Providers'];
// ORDER_DISCONTINUE: a DISCONTINUE is a new order (NEW_ORDER) + Get Orders for previousOrder
const STOP_ORDER = ['Add Orders', 'Add Encounters', 'Add Observations', 'Get Visits', 'Get Concepts', 'Get Observations', 'Get Care Settings', 'Get Providers', 'Get Orders'];

// VISIT_CREATE: saveVisit Add Visits; bedmanagement VisitWithBedPatientAssignmentValidator on EVERY visit save (requireAll
// Get Admission Locations + Get Beds); core VisitValidator Get Visits + Get Visit Attribute Types; REST Get Visit Types +
// Get Patients
const VISIT_START = ['Add Visits', 'Get Admission Locations', 'Get Beds', 'Get Visits', 'Get Visit Attribute Types', 'Get Visit Types', 'Get Patients'];
// VISIT_END: saveVisit on an existing visit Edit Visits + the same bed validator + VisitValidator (Get Visits, Get
// Encounters, Get Visit Attribute Types) + queue VisitWithQueueEntriesValidator (Get Queue Entries) + bedmanagement
// unAssignBedsInEndedVisit (requireAll Assign Beds + Edit Admission Locations, bed or no bed)
const VISIT_END = ['Edit Visits', 'Get Admission Locations', 'Get Beds', 'Get Visits', 'Get Encounters', 'Get Visit Attribute Types', 'Get Queue Entries', 'Assign Beds', 'Edit Admission Locations'];

// ward admit / transfer / discharge: v6 (BUG-0224) ADT_CONFIG_READ (emrapi admission / transfer / discharge types via
// metadatamapping getMetadataItem View Metadata Via Mapping; inpatient lists Get Visits, Get Encounters, Get Patients,
// Get Concepts) + WARD_READ (Get Admission Locations, Get Beds) + the new ADT encounter (NEW_ENCOUNTER) + BED_ASSIGN
// (assignPatientToBed requireAll Assign Beds + Edit Admission Locations) or, on discharge, BED_UNASSIGN (the same pair).
// Admit / transfer and discharge now need the same set
const WARD_BED = ['View Metadata Via Mapping', 'Get Encounters', 'Get Patients', 'Add Encounters', 'Add Observations', 'Get Observations', 'Get Visits', 'Get Concepts', 'Assign Beds', 'Edit Admission Locations', 'Get Beds', 'Get Admission Locations'];

// lab.enterResults: fulfiller status (updateOrderFulfillerStatus Edit Orders, getOrderByUuid Get Orders) + results into the
// order's EXISTING encounter (Edit Encounters; bedmanagement EncounterWithBedPatientAssignmentSaveHandler requireAll Get
// Admission Locations + Get Beds; saveObs Add Observations, existing obs Get Observations, Get Encounters) + result obs
// (OBS_CREATE Get Concepts, Get Patients)
const LAB_RESULTS = ['Edit Orders', 'Get Orders', 'Edit Encounters', 'Get Admission Locations', 'Get Beds', 'Add Observations', 'Get Encounters', 'Get Observations', 'Get Concepts', 'Get Patients'];

// dispense / substitute / pause / close: POST fhir2 MedicationDispense (Edit Medication Dispense; the prescription read Get
// Orders), the dispense history read (Get Medication Dispense) and the MedicationRequest fulfiller-status PATCH (fhir2
// FhirMedicationRequestDao.createOrUpdate: Add Orders OR Edit Orders, hence two alternatives). The stock-management
// "Task: stockmanagement.stockItems.dispense" alternative is gone: no dispense write path checks it, so on its own it
// showed buttons whose Save the server refused.
const EPISODE_START = ['Add Patient Programs', 'Get Patients', 'Get Patient Program Attribute Types', 'Get Programs', 'Get Patient Programs'];

// TASK-0070 (cycle 4, episodes module 1.4.0 PendingOrderService): Send for cosign = POST /agenticmrs/pendingorder
// (@Authorized Submit Orders For Cosign; the provider record is checked in the service). Cosign / Edit and cosign /
// Return = POST .../{uuid}/cosign | /return (@Authorized Cosign Orders + Add Orders, requireAll); cosign then saves the
// order encounter as the cosigner (EncounterService / OrderService), so the whole NEW_ORDER set is needed too.
const COSIGN_SUBMIT = ['AgenticMRS: Submit Orders For Cosign'];
const COSIGN_DECIDE = ['AgenticMRS: Cosign Orders', 'Add Orders', 'Add Encounters', 'Add Observations', 'Get Visits', 'Get Concepts', 'Get Observations', 'Get Care Settings', 'Get Providers'];

// TASK-0072 (cycle 6, episodes module 1.6.0 ConsultService): request = "AgenticMRS: Request Consults"; respond = "AgenticMRS:
// Respond To Consults" + the consult note (a visit note, NEW_ENCOUNTER)
const CONSULT_REQUEST = ['AgenticMRS: Request Consults'];
const CONSULT_RESPOND = ['AgenticMRS: Respond To Consults', 'Add Encounters', 'Add Observations', 'Get Visits', 'Get Concepts', 'Get Observations'];

const DISPENSE_EDIT_ORDERS = ['Edit Medication Dispense', 'Get Medication Dispense', 'Get Orders', 'Edit Orders'];
const DISPENSE_ADD_ORDERS = ['Edit Medication Dispense', 'Get Medication Dispense', 'Get Orders', 'Add Orders'];

/**
 * BUG-0211: POST /attachment (attachments omod 4.1.0, read from the classes 2026-12-19). The module declares "Create
 * Attachments" (AttachmentsService.save), but its REST upload does not call that method (SEC-1383): it saves the file as
 * an obs (ObsService: Add Observations; Get Patients, Get Concepts) in a new "Attachment Upload" encounter when a visit is
 * open (EncounterService: Add Encounters; Get Visits, Get Encounter Roles, Get Providers; Get Encounter Types comes with
 * Authenticated). v6 (BUG-0228): the JSON reply is built through ObsService reads (Get Observations; without it the file
 * is stored and the phone gets a 500). Create Attachments stays so the module's own privilege still gates the button.
 *
 * Not here: the record LIST read (View Attachments + Get Observations + Get Encounters). Since v6 every login that can
 * upload also holds Get Observations (the front desk got it, BUG-0228), so its list loads; a role without it still gets
 * "Not available for your role." (notes-ai/attachments.component.tsx AttachmentList).
 */
export const ATTACHMENT_UPLOAD = ['Create Attachments', 'Add Observations', 'Get Observations', 'Add Encounters', 'Get Patients', 'Get Concepts', 'Get Visits', 'Get Encounter Roles', 'Get Providers'];

/**
 * BUG-0223: "Not a patient here? Add as a person" (Family link, the guardian sheet's "Add name and phone", the care
 * team's "Add a new person" / "Add an outside doctor") first creates a person: POST /person (PersonService.savePerson:
 * Add People, the 403 seen live names "Add People,Edit People"; REST Get People), then the relationship (the family.link
 * entry). Clinician roles do not hold Add People (minimum necessary, DEFERRED 2026-12-19), so the option is not offered
 * to them at all, before any typing; linking someone already in the record stays.
 */
export const PERSON_ADD = ['Add People', 'Get People'];

export const BUTTON_PRIVILEGES: Partial<Record<ButtonId, ReadonlyArray<ReadonlyArray<string>>>> = {
  // PATIENT_CREATE: savePatient Add Patients, the person Add People, idgen generateIdentifier Edit Patient Identifiers
  'patient.register': [['Add Patients', 'Add People', 'Edit Patient Identifiers']],
  'patient.edit': [['Edit People']],
  // OBS_CREATE: Add Observations + REST Get Concepts, Get Patients; v6 (BUG-0228) the reply's obs read Get Observations
  'patient.photo': [['Add Observations', 'Get Concepts', 'Get Patients', 'Get Observations']],
  'contact.edit': [['Edit People']],
  'visit.start': [VISIT_START],
  'visit.end': [VISIT_END],
  // QUEUE_ADD: POST /visit-queue-entry saveQueueEntry Manage Queue Entries + getQueueByUuid Get Queues + the visit Get Visits
  'queue.add': [['Manage Queue Entries', 'Get Queues', 'Get Visits']],
  // QUEUE_TRANSITION: getQueueEntryByUuid Get Queue Entries + getQueueByUuid Get Queues + transitionQueueEntry
  'queue.callIn': [['Manage Queue Entries', 'Get Queue Entries', 'Get Queues']],
  'queue.callNext': [['Manage Queue Entries', 'Get Queue Entries', 'Get Queues']],
  // QUEUE_END: saveQueueEntry {endedAt} on an existing entry
  'queue.done': [['Manage Queue Entries', 'Get Queue Entries']],
  // ALLERGY_SAVE: saveAllergy (Add or Edit Allergies) + getAllergyByUuid Get Allergies + REST Get Patients, Get Concepts
  'allergy.add': [['Add Allergies', 'Get Allergies', 'Get Patients', 'Get Concepts']],
  'allergy.edit': [['Edit Allergies', 'Get Allergies', 'Get Patients', 'Get Concepts']],
  // ALLERGY_VOID: voidAllergy Remove Allergies + getPatientByUuid / getAllergies
  'allergy.delete': [['Remove Allergies', 'Get Allergies', 'Get Patients']],
  'diagnosis.add': [['Edit Conditions']],
  'condition.edit': [['Edit Conditions']],
  'condition.delete': [['Edit Conditions']],
  'immunization.add': [NEW_ENCOUNTER],
  'medicine.add': [NEW_ORDER],
  'medicine.stop': [STOP_ORDER],
  'order.new': [NEW_ORDER],
  'order.sign': [NEW_ORDER],
  'order.stop': [STOP_ORDER],
  'vitals.record': [NEW_ENCOUNTER],
  'vitals.save': [NEW_ENCOUNTER],
  'vitals.addMetric': [['Manage Concepts']],
  'note.write': [NEW_ENCOUNTER],
  'note.save': [NEW_ENCOUNTER],
  'note.aiDraft': [NEW_ENCOUNTER],
  'note.dictate': [NEW_ENCOUNTER],
  'form.fill': [NEW_ENCOUNTER],
  // typing a result (the sheet always offers "Type"); its Take a photo / Upload a PDF options also need ATTACHMENT_UPLOAD
  // (attachmentUploadAllowed), so a session without them gets the typed form only
  'result.add': [NEW_ENCOUNTER],
  'record.add': [ATTACHMENT_UPLOAD],
  // ATTACHMENT_VOID: DELETE /attachment voidObs Edit Observations. The attachments module has no delete privilege of its
  // own: whoever cannot add a record does not delete one either (Create Attachments stays)
  'record.delete': [['Create Attachments', 'Edit Observations']],
  'appointment.book': [['Manage Appointments'], ['Manage Own Appointments']],
  'appointment.checkIn': [['Manage Appointments'], ['Manage Own Appointments']],
  'checkout.takePayment': [['Manage Cashier Bills']],
  'checkout.addItem': [['Manage Cashier Bills']],
  // PROGRAM_ENROL: savePatientProgram (Add or Edit Patient Programs) + REST Get Patients
  'program.enrol': [['Add Patient Programs', 'Get Patients']],
  // PROGRAM_UPDATE: savePatientProgram + the enrolment read Get Patient Programs
  'program.complete': [['Edit Patient Programs', 'Get Patient Programs']],
  'program.changeState': [['Edit Patient Programs', 'Get Patient Programs']],
  // PROGRAM_ENROL_ATTRS (v6, BUG-0222): PROGRAM_ENROL + the episode title / care plan as program attributes
  // (getProgramAttributeTypeByUuid Get Patient Program Attribute Types), getProgramByUuid Get Programs, the
  // SingleOpenEnrollmentValidator read Get Patient Programs
  'episode.start': [EPISODE_START],
  'episode.end': [['Edit Patient Programs', 'Get Patient Programs']],
  'carePlan.add': [EPISODE_START],
  // ORDER_FULFILLER: updateOrderFulfillerStatus Edit Orders + getOrderByUuid Get Orders
  'lab.start': [['Edit Orders', 'Get Orders']],
  'lab.decline': [['Edit Orders', 'Get Orders']],
  'lab.enterResults': [LAB_RESULTS],
  // RELATIONSHIP_SAVE (+ RELATIONSHIP_END for replace): saveRelationship (Add or Edit Relationships) + REST Get People
  'pcp.edit': [['Add Relationships', 'Get People']],
  'proxy.edit': [['Add Relationships', 'Get People']],
  'careTeam.add': [['Add Relationships', 'Get People']],
  'family.link': [['Add Relationships', 'Get People']],
  // "No longer linked" ends the link (POST endDate: saveRelationship, Edit Relationships); "Linked by mistake" voids it
  // (DELETE /relationship: voidRelationship, Delete Relationships). The sheet offers both, so both are needed
  'family.unlink': [['Edit Relationships', 'Delete Relationships']],
  'ward.admit': [WARD_BED],
  'ward.transfer': [WARD_BED],
  'ward.discharge': [WARD_BED],
  'dispense.dispense': [DISPENSE_EDIT_ORDERS, DISPENSE_ADD_ORDERS],
  'dispense.pause': [DISPENSE_EDIT_ORDERS, DISPENSE_ADD_ORDERS],
  'dispense.close': [DISPENSE_EDIT_ORDERS, DISPENSE_ADD_ORDERS],
  'dispense.substitute': [DISPENSE_EDIT_ORDERS, DISPENSE_ADD_ORDERS],
  'location.add': [['Manage Locations']],
  // TASK-0059: POST /queue, POST /queue/{u}, DELETE /queue/{u} (queue module QueueService: Manage Queues)
  'queue.create': [['Manage Queues']],
  'queue.edit': [['Manage Queues']],
  'queue.retire': [['Manage Queues']],
  // TASK-0062: the referral letter is saved as a visit note (POST /encounter)
  'referral.save': [NEW_ENCOUNTER],
  // TASK-0066: POST / DELETE /agenticmrs/orderack and GET .../pending (episodes module 1.3.0 OrderAckServiceImpl: both)
  'order.acknowledge': [['Get Orders', 'AgenticMRS: Acknowledge Orders']],
  // TASK-0070: Send for cosign (a cosign persona's New order also needs only this, shell/buttons.ts)
  'order.submitForCosign': [COSIGN_SUBMIT],
  // TASK-0079: Request stop = a DISCONTINUE line in the same pending order (write-path-privileges.json order.requestStop,
  // cycle 8 setup); useShowButton checks this entry plus the Send for cosign module probe
  'order.requestStop': [COSIGN_SUBMIT],
  'order.cosign': [COSIGN_DECIDE],
  // TASK-0070: the pending-order lists (GET ?cosigner=me / ?submitter=me): Get Orders + Submit or Cosign
  'nav.cosignInbox': [['Get Orders', 'AgenticMRS: Cosign Orders'], ['Get Orders', 'AgenticMRS: Submit Orders For Cosign']],
  // TASK-0071: GET /agenticmrs/supervisor/candidates needs Add Orders (SupervisorService.searchCandidates); GET / POST
  // /me/supervisor need only a sign-in
  'supervisor.select': [['Add Orders']],
  // TASK-0072: POST /agenticmrs/consult (ConsultService @Authorized Request Consults; the provider record is checked in
  // the service). Respond = POST .../{uuid}/accept | decline | answer | close (Respond To Consults); the answer is a note
  // saved through POST /encounter first (NEW_ENCOUNTER), so a responder who cannot save the note sees no buttons
  'consult.request': [CONSULT_REQUEST],
  'consult.respond': [CONSULT_RESPOND],
  // TASK-0073: POST /order/{uuid}/fulfillerdetails/ (OrderService.updateOrderFulfillerStatus @Authorized Edit Orders) and
  // the look-before-resend GET /order/{uuid} (Get Orders). The nurse lacks Edit Orders until roles v10: hidden till then
  'order.complete': [['Edit Orders', 'Get Orders']],
  // TASK-0074: one dose = POST /encounter (type Medication administration, NEW_ENCOUNTER) through the MAR guard
  // (MarServiceImpl: AgenticMRS: Administer Medications, also the type's edit privilege) + the due list it opens from
  // (GET /agenticmrs/mar: Get Orders + Get Observations) + the allergy soft stop on the sheet (Get Allergies)
  'medicine.administer': [MAR_ADMINISTER],
};

/** TASK-0070: the admin override (cosign or return anyone's pending order, not only those naming you). */
export const COSIGN_ANY_ORDER = 'AgenticMRS: Cosign Any Order';

/** May this user's session do what the button writes? Unknown privileges = yes (the server decides). */
export function buttonAllowed(user: SessionUserLike | undefined | null, id: ButtonId): boolean {
  const need = BUTTON_PRIVILEGES[id];
  if (!need || !user || !Array.isArray(user.privileges)) {
    return true;
  }
  return need.some((all) => userHasPrivileges(user, [...all]));
}

/** BUG-0223: may this session add a relative / proxy / outside doctor as a new person? Same rules as buttonAllowed. */
export function personAddAllowed(user: SessionUserLike | undefined | null): boolean {
  if (!user || !Array.isArray(user.privileges)) {
    return true;
  }
  return userHasPrivileges(user, [...PERSON_ADD]);
}

/**
 * Reads, not writes (catalogue entries and Today tiles with no switch of their own): the privileges the server checks
 * on the read behind them. A session without them does not send the request (no 403 in the console on every visit) and
 * the screen says "Not available for your role." or leaves the entry out, never "didn't load" (copy guide 3.7).
 * - BUG-0226 instructions.open ("For the patient"): built from the patient's orders (GET /order needs Get Orders + Get
 *   Care Settings; the FHIR MedicationRequest read Get Orders). Roles v7 (TASK-0067, owner 2026-12-19: read for all
 *   roles) gives every persona both, the front desk included, so the entry shows for it again; a session without them
 *   (roles v6 and older) still has it hidden on purpose, not by a load failure.
 * - BUG-0227 bills.pending (Today "To bill", Tasks bills): GET /billing/bill needs View Cashier Bills.
 * - BUG-0227 results.critical (Today "Critical results", Tasks list): GET /agenticmrs/criticalresult needs Get Observations.
 * - TASK-0072 consults.read (Consults for me, My consult requests, the chart's Consults): Request or Respond To Consults.
 * - TASK-0074 mar.read (chart Medicines › Due, dose history): GET /agenticmrs/mar?patient= needs Get Orders + Get
 *   Observations; mar.ward (ward Medicines chip, Tasks "Medicines due") adds Get Patients (MarController).
 * - TASK-0083 supervisor.signed (More › Signed under my supervision): GET /agenticmrs/supervisor/signed needs Get
 *   Encounters (SupervisorServiceImpl.getSignedUnderMySupervision).
 */
export type ReadId = 'instructions.open' | 'bills.pending' | 'results.critical' | 'consults.read' | 'mar.read' | 'mar.ward' | 'supervisor.signed';
export const READ_PRIVILEGES: Record<ReadId, ReadonlyArray<ReadonlyArray<string>>> = {
  'instructions.open': [['Get Orders', 'Get Care Settings']],
  'bills.pending': [['View Cashier Bills']],
  'results.critical': [['Get Observations']],
  // TASK-0072: GET /agenticmrs/consult* (lists, one consult, services, consultants): Request OR Respond To Consults
  'consults.read': [['AgenticMRS: Request Consults'], ['AgenticMRS: Respond To Consults']],
  'mar.read': [['Get Orders', 'Get Observations']],
  'mar.ward': [['Get Orders', 'Get Observations', 'Get Patients']],
  'supervisor.signed': [['Get Encounters']],
};

/** May this session make the read? Unknown privileges (signed out, no list, the jest mock) = yes: never hide on missing data. */
export function readAllowed(user: SessionUserLike | undefined | null, id: ReadId): boolean {
  if (!user || !Array.isArray(user.privileges)) {
    return true;
  }
  return READ_PRIVILEGES[id].some((all) => userHasPrivileges(user, [...all]));
}

/**
 * BUG-0211: may this session upload a photo / PDF (Results "Take a photo" / "Upload a PDF")? Same rules as buttonAllowed:
 * unknown privileges = yes, System Developer = yes. Display only; the server decides.
 */
export function attachmentUploadAllowed(user: SessionUserLike | undefined | null): boolean {
  if (!user || !Array.isArray(user.privileges)) {
    return true;
  }
  return userHasPrivileges(user, [...ATTACHMENT_UPLOAD]);
}
