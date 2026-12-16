/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import { useTrackedSWR } from './use-tracked-swr';

// Patient registration on the phone (TASK-0026 P2, wiring W-14; desktop @openmrs/esm-patient-registration-app).
// Same REST calls as the desktop app: the ID comes from the server's idgen auto-generation option for the configured
// identifier type, then POST /patient. Nothing is written until the human taps "Register patient".

export type Sex = 'M' | 'F' | 'O' | 'U';

export interface RegistrationInput {
  givenName: string;
  middleName?: string;
  familyName: string;
  sex: Sex;
  /** Either a date of birth (YYYY-MM-DD)… */
  birthdate?: string;
  /** …or an estimated age: birthdate = today minus the age, marked estimated (as desktop does). */
  ageYears?: number;
  ageMonths?: number;
  phone?: string;
  address?: { address1?: string; cityVillage?: string; stateProvince?: string; country?: string; postalCode?: string };
}

export interface AutoIdOption {
  sourceUuid: string;
  identifierTypeUuid: string;
}

interface RestAutoOption {
  identifierType?: { uuid?: string };
  source?: { uuid?: string };
  automaticGenerationEnabled?: boolean;
}

/** The server's auto-generation option for the identifier type (idgen module). Missing = registration can't run. */
export function useAutoIdOption(identifierTypeUuid: string) {
  return useTrackedSWR<{ results?: Array<RestAutoOption> }, AutoIdOption | null>(
    identifierTypeUuid ? `${restBaseUrl}/idgen/autogenerationoption?v=full` : null,
    (raw) => {
      const o = (raw?.results ?? []).find(
        (x) => x.identifierType?.uuid === identifierTypeUuid && x.automaticGenerationEnabled && x.source?.uuid,
      );
      return o ? { sourceUuid: o.source!.uuid!, identifierTypeUuid } : null;
    },
  );
}

/** Estimated birthdate from age: today minus the years and months (same as desktop registration), flagged as estimated. */
export function estimateBirthdate(years: number, months: number, now: Date = new Date()): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  d.setUTCMonth(d.getUTCMonth() - months);
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return d.toISOString().slice(0, 10);
}

export function buildPatientPayload(
  input: RegistrationInput,
  identifier: string,
  identifierTypeUuid: string,
  locationUuid: string,
  phoneAttributeTypeUuid: string,
  now = new Date(),
) {
  const estimated = !input.birthdate;
  const birthdate = input.birthdate ?? estimateBirthdate(input.ageYears ?? 0, input.ageMonths ?? 0, now);
  const address = Object.fromEntries(
    Object.entries(input.address ?? {})
      .filter(([, v]) => typeof v === 'string' && v.trim())
      .map(([k, v]) => [k, v!.trim()]),
  );
  return {
    person: {
      names: [
        {
          givenName: input.givenName.trim(),
          ...(input.middleName?.trim() ? { middleName: input.middleName.trim() } : {}),
          familyName: input.familyName.trim(),
          preferred: true,
        },
      ],
      gender: input.sex,
      birthdate,
      birthdateEstimated: estimated,
      ...(Object.keys(address).length ? { addresses: [{ ...address, preferred: true }] } : {}),
      ...(input.phone?.trim() && phoneAttributeTypeUuid
        ? { attributes: [{ attributeType: phoneAttributeTypeUuid, value: input.phone.trim() }] }
        : {}),
    },
    identifiers: [{ identifier, identifierType: identifierTypeUuid, location: locationUuid, preferred: true }],
  };
}

/**
 * Registers the patient. Called only from the "Register patient" tap. Two writes, in order: reserve the next ID
 * (idgen), then create the patient. Returns the new patient uuid.
 */
// SEC[P2|PHI-ACCESS|SEC-0485]: phone registration creates a patient record with the session user's privileges only ("Add Patients" checked by the server); no duplicate-merge workflow and no audit beyond core created-by — review duplicate handling and identifier-reservation leaks (a failed POST /patient leaves an unused ID) before production
export async function registerPatient(args: {
  input: RegistrationInput;
  auto: AutoIdOption;
  locationUuid: string;
  phoneAttributeTypeUuid: string;
  /** TASK-0052: the ID reserved on an earlier try of this form (idgen is NOT asked again: each ask uses a number up). */
  identifier?: string;
  /** TASK-0052: client uuid for the patient (= person uuid), minted when the form opens (ADR 0014). */
  uuid?: string;
}): Promise<{ uuid: string; identifier: string }> {
  const identifier = args.identifier ?? (await reserveIdentifier(args.auto));
  return createPatient({ ...args, identifier });
}

/** Write 1 of registration: reserve the next ID (idgen). Keep it in form state for every retry (TASK-0052). */
export async function reserveIdentifier(auto: AutoIdOption): Promise<string> {
  const id = await openmrsFetch<{ identifier: string }>(`${restBaseUrl}/idgen/identifiersource/${auto.sourceUuid}/identifier`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: {},
  });
  return id.data.identifier;
}

/** Write 2 of registration: POST /patient with the reserved ID (and the client uuid as patient = person uuid). */
export async function createPatient(args: {
  input: RegistrationInput;
  auto: AutoIdOption;
  locationUuid: string;
  phoneAttributeTypeUuid: string;
  identifier: string;
  uuid?: string;
}): Promise<{ uuid: string; identifier: string }> {
  const body = buildPatientPayload(
    args.input,
    args.identifier,
    args.auto.identifierTypeUuid,
    args.locationUuid,
    args.phoneAttributeTypeUuid,
  );
  const res = await openmrsFetch<{ uuid: string }>(`${restBaseUrl}/patient`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: args.uuid ? { uuid: args.uuid, ...body, person: { uuid: args.uuid, ...body.person } } : body,
  });
  return { uuid: res.data?.uuid ?? args.uuid ?? '', identifier: args.identifier };
}

export interface PossibleMatch {
  uuid: string;
  name: string;
  meta: string;
}

/** Possible existing records with the same name (shown, never blocking): GET /patient?q=<given family>. */
export function usePossibleMatches(givenName: string, familyName: string) {
  const q = `${givenName.trim()} ${familyName.trim()}`.trim();
  return useTrackedSWR<
    {
      results?: Array<{ uuid: string; display?: string; person?: { gender?: string; age?: number; display?: string } }>;
    },
    Array<PossibleMatch>
  >(
    givenName.trim().length >= 2 && familyName.trim().length >= 2
      ? `${restBaseUrl}/patient?q=${encodeURIComponent(q)}&limit=5&v=custom:(uuid,display,person:(display,gender,age))`
      : null,
    (raw) =>
      (raw?.results ?? []).map((r) => ({
        uuid: r.uuid,
        name: r.person?.display ?? r.display ?? '',
        meta: [
          r.person?.gender,
          r.person?.age !== undefined ? `${r.person.age} y` : undefined,
          (r.display ?? '').split(' - ')[0],
        ]
          .filter(Boolean)
          .join(' · '),
      })),
  );
}

// ---------------- edit name, sex, birth (TASK-0026 P2b; desktop "Edit patient details") ----------------

export interface PersonDetails {
  uuid: string;
  nameUuid?: string;
  givenName: string;
  middleName?: string;
  familyName: string;
  sex: Sex | '';
  birthdate?: string;
  birthdateEstimated: boolean;
}

interface RestPerson {
  uuid: string;
  gender?: string;
  birthdate?: string | null;
  birthdateEstimated?: boolean;
  preferredName?: { uuid?: string; givenName?: string; middleName?: string | null; familyName?: string };
}

export const PERSON_REP =
  'custom:(uuid,gender,birthdate,birthdateEstimated,preferredName:(uuid,givenName,middleName,familyName))';

export function mapPerson(p: RestPerson): PersonDetails {
  const g = (p.gender ?? '').toUpperCase();
  return {
    uuid: p.uuid,
    nameUuid: p.preferredName?.uuid,
    givenName: p.preferredName?.givenName ?? '',
    middleName: p.preferredName?.middleName ?? undefined,
    familyName: p.preferredName?.familyName ?? '',
    sex: (['M', 'F', 'O', 'U'].includes(g) ? g : '') as Sex | '',
    birthdate: p.birthdate ? p.birthdate.slice(0, 10) : undefined,
    birthdateEstimated: Boolean(p.birthdateEstimated),
  };
}

export function usePersonDetails(patientUuid: string) {
  return useTrackedSWR<RestPerson, PersonDetails>(
    patientUuid ? `${restBaseUrl}/person/${patientUuid}?v=${PERSON_REP}` : null,
    mapPerson,
  );
}

/**
 * Saves changed name / sex / birth. Called only from "Save changes"; only what changed is sent: the preferred
 * name (POST /person/{uuid}/name/{nameUuid}) and/or the person (POST /person/{uuid}).
 */
export async function updatePersonDetails(
  before: PersonDetails,
  input: RegistrationInput,
  now = new Date(),
): Promise<number> {
  let writes = 0;
  const name = {
    givenName: input.givenName.trim(),
    middleName: input.middleName?.trim() ?? '',
    familyName: input.familyName.trim(),
  };
  if (
    before.nameUuid &&
    (name.givenName !== before.givenName ||
      name.middleName !== (before.middleName ?? '') ||
      name.familyName !== before.familyName)
  ) {
    await openmrsFetch(`${restBaseUrl}/person/${before.uuid}/name/${before.nameUuid}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: name,
    });
    writes++;
  }
  const birthdate = input.birthdate ?? estimateBirthdate(input.ageYears ?? 0, input.ageMonths ?? 0, now);
  // an unchanged birthdate keeps its estimated flag; a newly typed date is exact; an age is estimated
  const birthdateEstimated = input.birthdate
    ? input.birthdate === before.birthdate
      ? before.birthdateEstimated
      : false
    : true;
  if (input.sex !== before.sex || birthdate !== before.birthdate || birthdateEstimated !== before.birthdateEstimated) {
    await openmrsFetch(`${restBaseUrl}/person/${before.uuid}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { gender: input.sex, birthdate, birthdateEstimated },
    });
    writes++;
  }
  return writes;
}
