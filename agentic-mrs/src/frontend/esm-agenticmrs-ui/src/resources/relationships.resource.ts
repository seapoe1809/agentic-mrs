/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { ending } from './list-currency';
import { openmrsFetch } from '../utils/server-text';
import { useTrackedSWR } from './use-tracked-swr';
import { saveOnce } from '../utils/client-uuid';
import { namedAs, ownedBy, verifyPerson, verifyRelationship } from './verify.resource';

// Family (TASK-0029): core relationships between two patients, the same REST resource the desktop
// @openmrs/esm-patient-chart "Relationships" widget and registration use. A relationship type reads
// "A is <aIsToB> to B" and "B is <bIsToA> to A" (Parent/Child, Sibling/Sibling…). No new table: family types are
// relationship types (more come from TASK-0031 Initializer). Verified live 2026-12-06 (create, read, void).

export interface RelationshipType {
  uuid: string;
  aIsToB: string;
  bIsToA: string;
}

/** One choice in "This person is the patient's …": the other person is side A or side B of the type. */
export interface RelationOption {
  key: string;
  typeUuid: string;
  /** What the other person is to this patient, e.g. "Parent". */
  label: string;
  otherIs: 'A' | 'B';
}

export interface FamilyMember {
  uuid: string;
  /** What the other person is to this patient ("Parent", "Child", "Sibling"…). */
  relation: string;
  typeUuid: string;
  person: {
    uuid: string;
    name: string;
    identifier?: string;
    gender?: string;
    age?: number;
    dead?: boolean;
    isPatient: boolean;
    /** TASK-0048: the person's own non-voided attributes (the guardian's phone). */
    attributes?: Array<{ uuid?: string; typeUuid: string; value: string }>;
  };
  startDate?: string;
  /** TASK-0048: the side of the relationship type the other person is on (guardian = A). */
  otherIs?: 'A' | 'B';
}

interface RawPerson {
  uuid: string;
  display?: string;
  gender?: string;
  age?: number;
  dead?: boolean;
  isPatient?: boolean;
  attributes?: Array<{ uuid?: string; attributeType?: { uuid?: string }; value?: unknown; voided?: boolean }> | null;
}

interface RawRelationship {
  uuid: string;
  startDate?: string | null;
  endDate?: string | null;
  voided?: boolean;
  relationshipType?: { uuid?: string; aIsToB?: string; bIsToA?: string };
  personA?: RawPerson;
  personB?: RawPerson;
}

// TASK-0048: + the person's attributes (the guardian's phone), so Family and the guardian line share one request
// SEC[P3|PHI-ACCESS|SEC-1199]: TASK-0048 widened this shared read (Family, guardian line, care team) to ALL non-voided person attributes of EVERY related person, on every chart (adults too, via useCareTeam): relatives' and PCP/proxy/specialist clinicians' phones, emails and any other attribute types reach the browser and SWR cache of anyone who opens the chart, although only a child's guardian phone is shown. Data minimisation: fetch attributes only for guardian links of a child (separate read filtered to guardian.phoneAttributeType) (owner: humanizer)
const PERSON = 'uuid,display,gender,age,dead,isPatient,attributes:(uuid,attributeType:(uuid),value,voided)';

const personAttributes = (p: RawPerson) =>
  (p.attributes ?? [])
    .filter((a) => !a.voided && a.attributeType?.uuid && typeof a.value === 'string' && a.value)
    .map((a) => ({ ...(a.uuid ? { uuid: a.uuid } : {}), typeUuid: a.attributeType!.uuid!, value: a.value as string }));
export const RELATIONSHIP_REP = `custom:(uuid,startDate,endDate,voided,relationshipType:(uuid,aIsToB,bIsToA),personA:(${PERSON}),personB:(${PERSON}))`;

/** "10005EX - Asha Example" -> name + identifier (patient display carries the identifier first). */
export function splitDisplay(display = ''): { name: string; identifier?: string } {
  const m = /^(\S+)\s-\s(.+)$/.exec(display.trim());
  return m ? { name: m[2], identifier: m[1] } : { name: display.trim() };
}

// ended = endDate on or before today (a link ended today is no longer current)
const current = (r: RawRelationship, today: string) => !r.voided && (!r.endDate || r.endDate.slice(0, 10) > today);

export function mapFamily(raw: { results?: Array<RawRelationship> } | undefined, patientUuid: string, exclude: Array<string> = [], now = new Date()): Array<FamilyMember> {
  const today = now.toISOString().slice(0, 10);
  return (raw?.results ?? [])
    .filter((r) => current(r, today) && !exclude.includes(r.relationshipType?.uuid ?? ''))
    .map((r) => {
      const meIsA = r.personA?.uuid === patientUuid;
      const other = (meIsA ? r.personB : r.personA) ?? { uuid: '' };
      // I am A -> the other is B, so the other is "bIsToA" to me; and vice versa.
      const relation = (meIsA ? r.relationshipType?.bIsToA : r.relationshipType?.aIsToB) ?? '';
      const { name, identifier } = splitDisplay(other.display);
      return {
        uuid: r.uuid,
        relation,
        typeUuid: r.relationshipType?.uuid ?? '',
        person: {
          uuid: other.uuid,
          name,
          identifier,
          gender: other.gender,
          age: other.age,
          dead: other.dead,
          isPatient: Boolean(other.isPatient),
          ...(other.attributes?.length ? { attributes: personAttributes(other) } : {}),
        },
        startDate: r.startDate ?? undefined,
        otherIs: meIsA ? ('B' as const) : ('A' as const),
      };
    })
    .filter((m) => m.person.uuid && m.person.uuid !== patientUuid)
    .sort((a, b) => a.relation.localeCompare(b.relation) || a.person.name.localeCompare(b.person.name));
}

export const relationshipsUrl = (patientUuid: string) => `${restBaseUrl}/relationship?person=${patientUuid}&v=${RELATIONSHIP_REP}`;

// SEC[P2|PHI-ACCESS|SEC-0731]: the family list shows linked people's names, IDs and ages to anyone who can open this chart, and each one opens that person's chart; no persona scope, no "break the glass" for sensitive links (e.g. a protected child), no read audit — scope per persona before production
export function useFamily(patientUuid: string, exclude: Array<string> = []) {
  return useTrackedSWR<{ results?: Array<RawRelationship> }, Array<FamilyMember>>(
    patientUuid ? relationshipsUrl(patientUuid) : null,
    (raw) => mapFamily(raw, patientUuid, exclude),
  );
}

// ---------------- care team: PCP, health care proxy, specialists (TASK-0031 H4: relationship types, A = them) ----------------

export interface CareTeamLink {
  uuid: string;
  person: { uuid: string; name: string };
  startDate?: string;
}

export interface CareTeam {
  pcp: CareTeamLink | null;
  proxy: CareTeamLink | null;
  specialists: Array<CareTeamLink>;
}

export interface CareTeamTypes {
  pcp?: string;
  proxy?: string;
  specialist?: string;
}

export function mapCareTeam(raw: { results?: Array<RawRelationship> } | undefined, patientUuid: string, types: CareTeamTypes, now = new Date()): CareTeam {
  const today = now.toISOString().slice(0, 10);
  const of = (typeUuid?: string): Array<CareTeamLink> =>
    !typeUuid
      ? []
      : (raw?.results ?? [])
          .filter((r) => current(r, today) && r.relationshipType?.uuid === typeUuid && r.personB?.uuid === patientUuid && r.personA?.uuid)
          .map((r) => ({ uuid: r.uuid, person: { uuid: r.personA!.uuid, name: splitDisplay(r.personA!.display).name }, startDate: r.startDate ?? undefined }))
          .sort((a, b) => (b.startDate ?? '').localeCompare(a.startDate ?? ''));
  return { pcp: of(types.pcp)[0] ?? null, proxy: of(types.proxy)[0] ?? null, specialists: of(types.specialist) };
}

export function useCareTeam(patientUuid: string, types: CareTeamTypes) {
  return useTrackedSWR<{ results?: Array<RawRelationship> }, CareTeam>(patientUuid ? relationshipsUrl(patientUuid) : null, (raw) =>
    mapCareTeam(raw, patientUuid, types),
  );
}

/** A person who can be linked: a provider (via their person record) or any person in the record. */
export interface PersonPick {
  personUuid: string;
  name: string;
  sub?: string;
}

interface RawProvider {
  uuid: string;
  display?: string;
  retired?: boolean;
  person?: { uuid?: string; display?: string } | null;
}

export function mapProviders(raw: { results?: Array<RawProvider> } | undefined): Array<PersonPick> {
  return (raw?.results ?? [])
    .filter((p) => !p.retired && p.person?.uuid)
    .map((p) => {
      const { name, identifier } = splitDisplay(p.display);
      return { personUuid: p.person!.uuid!, name: p.person?.display || name, sub: identifier };
    });
}

/** Clinicians (providers) by name, for PCP and specialists. Two letters or more. */
export function useProviderSearch(q: string) {
  const s = q.trim();
  return useTrackedSWR<{ results?: Array<RawProvider> }, Array<PersonPick>>(
    s.length >= 2 ? `${restBaseUrl}/provider?q=${encodeURIComponent(s)}&v=custom:(uuid,display,retired,person:(uuid,display))` : null,
    mapProviders,
  );
}

interface RawPersonHit {
  uuid: string;
  display?: string;
  gender?: string;
  age?: number;
  dead?: boolean;
}

/** Anyone in the record (patients, relatives, staff), as the desktop relationships widget searches: for the proxy. */
export function usePersonSearch(q: string) {
  const s = q.trim();
  return useTrackedSWR<{ results?: Array<RawPersonHit> }, Array<PersonPick>>(
    s.length >= 3 ? `${restBaseUrl}/person?q=${encodeURIComponent(s)}&v=custom:(uuid,display,gender,age,dead)` : null,
    (raw) =>
      (raw?.results ?? [])
        .filter((p) => !p.dead)
        .map((p) => ({ personUuid: p.uuid, name: p.display ?? '', sub: [p.gender, p.age !== undefined ? `${p.age} y` : ''].filter(Boolean).join(' · ') })),
  );
}

/**
 * Set "A is <role> to the patient" (PCP, proxy, specialist). For a single-holder role (PCP, proxy) the current link is
 * ended today first (TASK-0031 H4: POST endDate, history kept), so there is one at a time. Only from the Save tap.
 */
export async function setCareTeamLink(args: { patientUuid: string; personUuid: string; typeUuid: string; replace?: string; startDate: string; uuid?: string }) {
  if (args.replace) {
    await openmrsFetch(`${restBaseUrl}/relationship/${args.replace}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: { endDate: args.startDate } });
  }
  return openmrsFetch(`${restBaseUrl}/relationship`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: {
      ...(args.uuid ? { uuid: args.uuid } : {}), // TASK-0052: client uuid (ADR 0014)
      personA: args.personUuid,
      personB: args.patientUuid,
      relationshipType: args.typeUuid,
      startDate: args.startDate,
    },
  });
}

export function mapRelationshipTypes(raw: { results?: Array<RelationshipType & { retired?: boolean }> } | undefined, exclude: Array<string> = []): Array<RelationshipType> {
  return (raw?.results ?? [])
    .filter((r) => !r.retired && !exclude.includes(r.uuid))
    .map(({ uuid, aIsToB, bIsToA }) => ({ uuid, aIsToB, bIsToA }));
}

export function useRelationshipTypes(enabled: boolean, exclude: Array<string> = []) {
  return useTrackedSWR<{ results?: Array<RelationshipType & { retired?: boolean }> }, Array<RelationshipType>>(
    enabled ? `${restBaseUrl}/relationshiptype?v=custom:(uuid,aIsToB,bIsToA,retired)` : null,
    (raw) => mapRelationshipTypes(raw, exclude),
  );
}

/** Choices for "This person is the patient's …": one per side; a symmetric type (Sibling/Sibling) gives one. */
export function relationOptions(types: Array<RelationshipType>): Array<RelationOption> {
  const out: Array<RelationOption> = [];
  for (const t of types) {
    out.push({ key: `${t.uuid}:A`, typeUuid: t.uuid, label: t.aIsToB, otherIs: 'A' });
    if (t.bIsToA && t.bIsToA !== t.aIsToB) {
      out.push({ key: `${t.uuid}:B`, typeUuid: t.uuid, label: t.bIsToA, otherIs: 'B' });
    }
  }
  return out;
}

export function buildRelationshipPayload(patientUuid: string, otherUuid: string, opt: RelationOption, startDate: string) {
  return {
    personA: opt.otherIs === 'A' ? otherUuid : patientUuid,
    personB: opt.otherIs === 'A' ? patientUuid : otherUuid,
    relationshipType: opt.typeUuid,
    startDate,
  };
}

/** ONE POST /relationship, only from the "Link" tap. The caller revalidates both charts (useRevalidatePatient). */
// SEC[P3|AUTHZ|SEC-0732]: linking two patients relies on the server's "Edit Relationships" privilege only; no second check that the clinician knows both people, and a wrong link shows a stranger's chart under Family — review with the persona matrix before production
export async function addRelationship(patientUuid: string, otherUuid: string, opt: RelationOption, startDate: string, uuid?: string) {
  const body = buildRelationshipPayload(patientUuid, otherUuid, opt, startDate);
  return openmrsFetch(`${restBaseUrl}/relationship`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: uuid ? { uuid, ...body } : body, // TASK-0052: client uuid (ADR 0014)
  });
}

// ---------------- TASK-0034: "create a person" (outside PCP, a relative or proxy who is not a patient here) ----------------
// Core person only (POST /person, as the desktop relationships widget's "create new person"): no patient record, no ID,
// no new data model. Then the existing relationship type links them (PCP, proxy, or a family type).

export type PersonSex = 'F' | 'M' | 'O' | 'U';

export interface NewPersonInput {
  givenName: string;
  familyName: string;
  sex: PersonSex | '';
  /** Optional: an age in years ("45") or a year of birth ("1980"). */
  ageOrYear?: string;
  phone?: string;
}

export type NewPersonProblem = 'given' | 'family' | 'sex' | 'ageOrYear';

/** Age or year of birth -> estimated birthdate (YYYY-MM-DD); undefined = empty; null = not a valid age or year. */
export function birthdateFromAgeOrYear(raw: string | undefined, now = new Date()): string | undefined | null {
  const s = (raw ?? '').trim();
  if (!s) {
    return undefined;
  }
  if (!/^\d{1,4}$/.test(s)) {
    return null;
  }
  const n = Number(s);
  const year = now.getFullYear();
  if (n <= 120) {
    const d = new Date(Date.UTC(year, now.getMonth(), now.getDate()));
    d.setUTCFullYear(year - n);
    return d.toISOString().slice(0, 10);
  }
  if (n >= 1900 && n <= year) {
    return `${n}-01-01`;
  }
  return null;
}

export function newPersonProblems(input: NewPersonInput, now = new Date()): Partial<Record<NewPersonProblem, true>> {
  const p: Partial<Record<NewPersonProblem, true>> = {};
  if (!input.givenName.trim()) {
    p.given = true;
  }
  if (!input.familyName.trim()) {
    p.family = true;
  }
  if (!input.sex) {
    p.sex = true;
  }
  if (birthdateFromAgeOrYear(input.ageOrYear, now) === null) {
    p.ageOrYear = true;
  }
  return p;
}

export const newPersonName = (input: NewPersonInput) => `${input.givenName.trim()} ${input.familyName.trim()}`.trim();

export function buildPersonPayload(input: NewPersonInput, phoneAttributeTypeUuid: string | undefined, now = new Date()) {
  const birthdate = birthdateFromAgeOrYear(input.ageOrYear, now);
  const phone = input.phone?.trim();
  return {
    names: [{ givenName: input.givenName.trim(), familyName: input.familyName.trim(), preferred: true }],
    gender: input.sex,
    ...(birthdate ? { birthdate, birthdateEstimated: true } : {}),
    ...(phone && phoneAttributeTypeUuid ? { attributes: [{ attributeType: phoneAttributeTypeUuid, value: phone }] } : {}),
  };
}

/** ONE POST /person, only from the sheet's "Add and save/link" tap. Returns the new person (to link next). */
// SEC[P3|PHI-ACCESS|SEC-0842]: anyone who can set a PCP/proxy or link family can create person records (server "Add People" only); no duplicate check against existing non-patient persons and no audit beyond core created-by — add duplicate search and review with the persona matrix before production
export async function createPerson(
  input: NewPersonInput,
  phoneAttributeTypeUuid: string | undefined,
  now = new Date(),
  uuid?: string, // TASK-0052: client uuid (ADR 0014)
): Promise<{ uuid: string; name: string }> {
  const body = buildPersonPayload(input, phoneAttributeTypeUuid, now);
  const res = await openmrsFetch<{ uuid: string }>(`${restBaseUrl}/person`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: uuid ? { uuid, ...body } : body,
  });
  return { uuid: res.data?.uuid ?? uuid ?? '', name: newPersonName(input) };
}

/** Unlink = void the relationship (DELETE without purge), only from the confirm tap. */
export async function removeRelationship(uuid: string) {
  return ending(uuid, openmrsFetch(`${restBaseUrl}/relationship/${uuid}`, { method: 'DELETE' }));
}

// ---------------- TASK-0052 (ADR 0014): the same writes with client uuids, read back by uuid after a lost reply ----------------

/** createPerson with its client uuid; a lost reply is found by uuid (and the name this form sent). */
export async function createPersonOnce(input: NewPersonInput, phoneAttributeTypeUuid: string | undefined, uuid: string) {
  await saveOnce({
    uuid,
    post: () => createPerson(input, phoneAttributeTypeUuid, new Date(), uuid),
    verify: verifyPerson,
    sameRecord: namedAs(input.givenName, input.familyName),
  });
  return { uuid, name: newPersonName(input) };
}

/** setCareTeamLink with its client uuid (ending the replaced link again on a retry resends the same date: harmless). */
export async function setCareTeamLinkOnce(args: Parameters<typeof setCareTeamLink>[0] & { uuid: string }) {
  return saveOnce({ uuid: args.uuid, post: () => setCareTeamLink(args), verify: verifyRelationship(args.patientUuid), sameRecord: ownedBy(args.patientUuid) });
}

/** addRelationship with its client uuid. */
export async function addRelationshipOnce(patientUuid: string, otherUuid: string, opt: RelationOption, startDate: string, uuid: string) {
  return saveOnce({
    uuid,
    post: () => addRelationship(patientUuid, otherUuid, opt, startDate, uuid),
    verify: verifyRelationship(patientUuid),
    sameRecord: ownedBy(patientUuid),
  });
}
