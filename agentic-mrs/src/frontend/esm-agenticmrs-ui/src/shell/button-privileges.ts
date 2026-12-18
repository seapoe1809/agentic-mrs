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
 * The names are the privileges the endpoint's service checks (read from the module/core service classes on this stack,
 * 2026-12-17), not persona names, so a role change on the server shows up on the phone with no code change. Display only:
 * nothing is granted; a 403 that still happens on Save keeps the entries and says "You don't have access to … Ask your
 * clinic admin" (patient-summary/edit-common.tsx toSaveError, utils/errors.ts isPermissionDenied).
 *
 * Unknown privileges (signed out, a session without a privilege list, the jest mock) = allowed: never hide on missing
 * data. System Developer always passes (same rule as the framework's userHasAccess).
 */
// Endpoint -> privilege (service class): POST /patient Add Patients; POST /person/{u}[/name|/attribute|/address]
// Edit People; POST /visit Add Visits, POST /visit/{u} Edit Visits; queue-entry / visit-queue-entry Manage Queue Entries
// (queue QueueEntryService); allergy Add/Edit/Remove Allergies (PatientService); condition (problems and "Add diagnoses")
// Edit/Delete Conditions (ConditionService); orders Add Orders; lab fulfiller status Edit Orders; lab results on the
// order's EXISTING encounter Edit Encounters (EncounterServiceImpl: a saved encounter needs Edit, a new one Add); new
// encounters (vitals, notes, forms, typed results, ward, immunization) Add Encounters + Add Observations; programenrollment
// Add/Edit Patient Programs; relationship Add/Edit Relationships (PersonService); attachment Create Attachments
// (AttachmentsService); appointments Manage Appointments or Manage Own Appointments (AppointmentsService); billing Manage
// Cashier Bills; concept Manage Concepts; location Manage Locations; queue create/edit/retire Manage Queues; dispensing = the stock dispense task (pharmacist) or
// Edit Medication Dispense.
// SEC[P3|AUTHZ|SEC-1307]: (applies to narrowed roles, i.e. the TASK-0057 v3 proposal; while TASK-0057 is rolled back every non-admin holds every write via Privilege Level: High, which is SEC-1271 P1) hiding is display only; the server's Add Encounters / Add Observations (and Edit Encounters / Edit Observations, SEC-1305) are not scoped by encounter type, so a role that holds them for one job can post other clinical encounters over REST: lab tech (Enters Lab Results) a clinician note, vitals or ward admit/transfer/discharge encounter; front desk (Add Observations for the ID photo) any obs. Persona scope therefore rests on this map + the persona matrix. Before production set EncounterType edit/view privileges per type (Initializer encountertypes) or route these writes through module endpoints (owner: setup/schema; roles = human approval)
const NEW_ENCOUNTER = ['Add Encounters', 'Add Observations'];

export const BUTTON_PRIVILEGES: Partial<Record<ButtonId, ReadonlyArray<ReadonlyArray<string>>>> = {
  'patient.register': [['Add Patients']],
  'patient.edit': [['Edit People']],
  'patient.photo': [['Add Observations']],
  'contact.edit': [['Edit People']],
  'visit.start': [['Add Visits']],
  'visit.end': [['Edit Visits']],
  'queue.add': [['Manage Queue Entries']],
  'queue.callIn': [['Manage Queue Entries']],
  'queue.callNext': [['Manage Queue Entries']],
  'queue.done': [['Manage Queue Entries']],
  'allergy.add': [['Add Allergies']],
  'allergy.edit': [['Edit Allergies']],
  'allergy.delete': [['Remove Allergies']],
  'diagnosis.add': [['Edit Conditions']],
  'condition.edit': [['Edit Conditions']],
  'condition.delete': [['Edit Conditions']],
  'immunization.add': [NEW_ENCOUNTER],
  'medicine.add': [['Add Orders']],
  'medicine.stop': [['Add Orders']],
  'order.new': [['Add Orders']],
  'order.sign': [['Add Orders']],
  'order.stop': [['Add Orders']],
  'vitals.record': [NEW_ENCOUNTER],
  'vitals.save': [NEW_ENCOUNTER],
  'vitals.addMetric': [['Manage Concepts']],
  'note.write': [NEW_ENCOUNTER],
  'note.save': [NEW_ENCOUNTER],
  'note.aiDraft': [NEW_ENCOUNTER],
  'note.dictate': [NEW_ENCOUNTER],
  'form.fill': [NEW_ENCOUNTER],
  'result.add': [NEW_ENCOUNTER],
  'record.add': [['Create Attachments']],
  // the attachments module has no delete privilege of its own: whoever cannot add a record does not delete one either
  'record.delete': [['Create Attachments']],
  'appointment.book': [['Manage Appointments'], ['Manage Own Appointments']],
  'appointment.checkIn': [['Manage Appointments'], ['Manage Own Appointments']],
  'checkout.takePayment': [['Manage Cashier Bills']],
  'checkout.addItem': [['Manage Cashier Bills']],
  'program.enrol': [['Add Patient Programs']],
  'program.complete': [['Edit Patient Programs']],
  'program.changeState': [['Edit Patient Programs']],
  'episode.start': [['Add Patient Programs']],
  'episode.end': [['Edit Patient Programs']],
  'carePlan.add': [['Add Patient Programs']],
  'lab.start': [['Edit Orders']],
  'lab.decline': [['Edit Orders']],
  'lab.enterResults': [['Edit Orders', 'Edit Encounters', 'Add Observations']],
  'pcp.edit': [['Add Relationships']],
  'proxy.edit': [['Add Relationships']],
  'careTeam.add': [['Add Relationships']],
  'family.link': [['Add Relationships']],
  // "No longer linked" ends the link (POST endDate = Edit Relationships); "Linked by mistake" voids it (server decides)
  'family.unlink': [['Edit Relationships']],
  'ward.admit': [NEW_ENCOUNTER],
  'ward.transfer': [NEW_ENCOUNTER],
  'ward.discharge': [NEW_ENCOUNTER],
  'dispense.dispense': [['Task: stockmanagement.stockItems.dispense'], ['Edit Medication Dispense']],
  'dispense.pause': [['Task: stockmanagement.stockItems.dispense'], ['Edit Medication Dispense']],
  'dispense.close': [['Task: stockmanagement.stockItems.dispense'], ['Edit Medication Dispense']],
  'dispense.substitute': [['Task: stockmanagement.stockItems.dispense'], ['Edit Medication Dispense']],
  'location.add': [['Manage Locations']],
  // TASK-0059: POST /queue, POST /queue/{u}, DELETE /queue/{u} (queue module QueueService: Manage Queues)
  'queue.create': [['Manage Queues']],
  'queue.edit': [['Manage Queues']],
  'queue.retire': [['Manage Queues']],
  // TASK-0062: the referral letter is saved as a visit note (POST /encounter)
  'referral.save': [NEW_ENCOUNTER],
  // TASK-0066: POST / DELETE /agenticmrs/orderack and GET .../pending (episodes module 1.3.0 OrderAckServiceImpl: both)
  'order.acknowledge': [['Get Orders', 'AgenticMRS: Acknowledge Orders']],
};

/** May this user's session do what the button writes? Unknown privileges = yes (the server decides). */
export function buttonAllowed(user: SessionUserLike | undefined | null, id: ButtonId): boolean {
  const need = BUTTON_PRIVILEGES[id];
  if (!need || !user || !Array.isArray(user.privileges)) {
    return true;
  }
  return need.some((all) => userHasPrivileges(user, [...all]));
}
