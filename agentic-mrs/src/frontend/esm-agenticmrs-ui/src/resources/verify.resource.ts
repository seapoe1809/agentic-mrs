/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';

// TASK-0052 / ADR 0014: read-backs by client uuid, run only after a save whose outcome is unknown. Each asks for the
// least it needs (uuid, voided, owning patient), so a record that turns out to be another patient's shows nothing.

/** What a read-back returns: enough to decide "saved", never shown. */
export interface VerifiedRecord {
  uuid: string;
  voided?: boolean;
  patient?: { uuid?: string } | null;
  identifiers?: Array<{ identifier?: string }>;
}

const OWNER_REP = 'custom:(uuid,voided,patient:(uuid))';

async function read(url: string): Promise<VerifiedRecord> {
  const { data } = await openmrsFetch<VerifiedRecord>(url);
  return data;
}

const enc = encodeURIComponent;

/** GET /encounter/{uuid}: vitals, notes, orders, ward, typed results. */
export const verifyEncounter = (uuid: string) => read(`${restBaseUrl}/encounter/${enc(uuid)}?v=${OWNER_REP}`);

/** GET /visit/{uuid}: start visit. */
export const verifyVisit = (uuid: string) => read(`${restBaseUrl}/visit/${enc(uuid)}?v=${OWNER_REP}`);

/**
 * GET /patient/{p}/allergy/{uuid}. Verified live 2026-12-16: the server answers 404 when the allergy belongs to another
 * patient (sub-resource parent check), so a 404 after a duplicate-uuid reply is a conflict (client-uuid.ts).
 */
export const verifyAllergy = (patientUuid: string) => (uuid: string) =>
  read(`${restBaseUrl}/patient/${enc(patientUuid)}/allergy/${enc(uuid)}?v=${OWNER_REP}`);

/** GET /condition/{uuid}: problems (coded and free text). */
export const verifyCondition = (uuid: string) => read(`${restBaseUrl}/condition/${enc(uuid)}?v=${OWNER_REP}`);

/** GET /patient/{uuid} with its identifiers: registration (the kept idgen identifier must be on it). */
export const verifyPatient = (uuid: string) =>
  read(`${restBaseUrl}/patient/${enc(uuid)}?v=custom:(uuid,voided,identifiers:(identifier))`);

/** sameRecord for patient-owned records. */
export const ownedBy = (patientUuid: string) => (r: VerifiedRecord) => r?.patient?.uuid === patientUuid;

// ---------------- TASK-0052 phase 2 read-backs ----------------

/** GET /obs/{uuid}: standalone obs (consent, critical notification, patient photo, lab values). Owner = obs.person. */
export const verifyObs = async (uuid: string): Promise<VerifiedRecord> => {
  const { data } = await openmrsFetch<{ uuid: string; voided?: boolean; person?: { uuid?: string } | null }>(
    `${restBaseUrl}/obs/${enc(uuid)}?v=custom:(uuid,voided,person:(uuid))`,
  );
  return { uuid: data.uuid, voided: data.voided, patient: { uuid: data.person?.uuid } };
};

/** GET /programenrollment/{uuid}: programs, episodes of care, care plans. */
export const verifyEnrolment = (uuid: string) => read(`${restBaseUrl}/programenrollment/${enc(uuid)}?v=${OWNER_REP}`);

/** GET /agenticmrs/medreview/{uuid} (our module; default rep carries patient as a ref). */
export const verifyMedReview = (uuid: string) => read(`${restBaseUrl}/agenticmrs/medreview/${enc(uuid)}`);

/** GET /queue-entry/{uuid}: add to queue (the nested queue entry's uuid). */
export const verifyQueueEntry = (uuid: string) => read(`${restBaseUrl}/queue-entry/${enc(uuid)}?v=${OWNER_REP}`);

/**
 * GET /relationship/{uuid}. Owner = whichever side is the patient (guardian, family, care team links are made from the
 * patient's chart): normalised so `ownedBy(patient)` works.
 */
export const verifyRelationship = (patientUuid: string) => async (uuid: string): Promise<VerifiedRecord> => {
  const { data } = await openmrsFetch<{ uuid: string; voided?: boolean; personA?: { uuid?: string } | null; personB?: { uuid?: string } | null }>(
    `${restBaseUrl}/relationship/${enc(uuid)}?v=custom:(uuid,voided,personA:(uuid),personB:(uuid))`,
  );
  const mine = data?.personA?.uuid === patientUuid || data?.personB?.uuid === patientUuid;
  return { uuid: data.uuid, voided: data.voided, patient: { uuid: mine ? patientUuid : undefined } };
};

/** GET /person/{uuid}: a new person (guardian, family member, care team). No patient owns it: matched by name. */
export const verifyPerson = async (uuid: string): Promise<VerifiedRecord & { display?: string }> => {
  const { data } = await openmrsFetch<{ uuid: string; voided?: boolean; display?: string }>(
    `${restBaseUrl}/person/${enc(uuid)}?v=custom:(uuid,voided,display)`,
  );
  return { uuid: data.uuid, voided: data.voided, display: data.display };
};

/** sameRecord for a new person: the read-back's name has the given and family names this form sent. */
export const namedAs = (given?: string, family?: string) => (r: { display?: string }) => {
  const d = (r?.display ?? '').toLowerCase();
  return [given, family].filter((x): x is string => Boolean(x?.trim())).every((x) => d.includes(x.trim().toLowerCase()));
};
