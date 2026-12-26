/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import dayjs from 'dayjs';
import { restBaseUrl } from '@openmrs/esm-framework';
import { ending } from './list-currency';
import { openmrsFetch } from '../utils/server-text';
import { useTrackedSWR } from './use-tracked-swr';
import { usernameFallback } from './user-names.resource';
import type { FamilyMember } from './relationships.resource';

// TASK-0048 / ADR 0012: a child's parent or lawful guardian, their phone, and what they consented to. Core mechanisms
// only: relationship (type uuid + side from config, never the relation words), the guardian person's own Telephone
// Number attribute (never copied onto the child), and one person-level consent obs group per decision (no encounter).
// Config: frontend key `guardian`, served from knowledgebase/clinical/guardian-consent.json (status draft).

export interface GuardianOption {
  id: string;
  uuid: string;
  label: string;
}

export interface GuardianConfig {
  status: string;
  childUnderYears: number;
  relationshipTypes: Array<GuardianOption & { guardianSide: 'A' | 'B' }>;
  phoneAttributeType: string;
  consent: {
    groupConcept: string;
    decisionConcept: string;
    scopeConcept: string;
    givenByConcept: string;
    verificationConcept: string;
    noteConcept: string;
    decisions: Array<GuardianOption>;
    scopes: Array<GuardianOption & { dpdpS9Exempt: boolean }>;
    verificationMethods: Array<GuardianOption>;
    defaultVerification: string;
  };
}

const C = (n: string) => `6a1d9e70-0000-4000-8000-0000000000${n}`;

/** Same values as knowledgebase/clinical/guardian-consent.json (used when the served config is missing or broken). */
export const GUARDIAN_DEFAULTS: GuardianConfig = {
  status: 'draft',
  childUnderYears: 18,
  relationshipTypes: [
    { id: 'guardian', uuid: '2b8aaf80-1057-42a0-ac07-939d01f56837', guardianSide: 'A', label: 'Guardian' },
    { id: 'parent', uuid: '8d91a210-c2cc-11de-8d13-0010c6dffd0f', guardianSide: 'A', label: 'Parent' },
  ],
  phoneAttributeType: '14d4f066-15f5-102d-96e4-000c29c2a5d7',
  consent: {
    groupConcept: C('20'),
    decisionConcept: C('10'),
    scopeConcept: C('11'),
    givenByConcept: C('12'),
    verificationConcept: C('13'),
    noteConcept: C('14'),
    decisions: [
      { id: 'given', uuid: C('01'), label: 'Given' },
      { id: 'withdrawn', uuid: C('02'), label: 'Withdrawn' },
      { id: 'refused', uuid: C('03'), label: 'Refused' },
    ],
    scopes: [
      { id: 'care', uuid: C('0a'), label: 'Care and health record', dpdpS9Exempt: true },
      { id: 'messages', uuid: C('0b'), label: 'Messages and reminders', dpdpS9Exempt: false },
      { id: 'sharing', uuid: C('0c'), label: 'Sharing with other providers', dpdpS9Exempt: false },
      { id: 'research-ai', uuid: C('0d'), label: 'Research and AI (de-identified)', dpdpS9Exempt: false },
    ],
    verificationMethods: [
      { id: 'in-person', uuid: C('05'), label: 'Checked in person' },
      { id: 'existing-record', uuid: C('06'), label: 'Existing verified record' },
      { id: 'digital-token', uuid: C('07'), label: 'Digital token' },
      { id: 'other', uuid: C('08'), label: 'Other' },
    ],
    defaultVerification: 'in-person',
  },
};

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {});
const str = (v: unknown, d: string) => (typeof v === 'string' && v ? v : d);
const UUIDISH = /^[0-9a-zA-Z-]{8,}$/;

function options<T extends GuardianOption>(raw: unknown, fallback: Array<T>, extra?: (r: Raw) => Partial<T>): Array<T> {
  if (!Array.isArray(raw)) {
    return fallback;
  }
  const out = raw
    .map(obj)
    .filter((r) => typeof r.id === 'string' && typeof r.uuid === 'string' && UUIDISH.test(r.uuid as string))
    .map((r) => ({ id: r.id as string, uuid: r.uuid as string, label: str(r.label, r.id as string), ...(extra ? extra(r) : {}) }) as T);
  return out.length ? out : fallback;
}

/** Served `guardian` config -> a complete, typed config. Anything missing or malformed falls back to the defaults. */
export function normaliseGuardian(raw: unknown): GuardianConfig {
  const r = obj(raw);
  const c = obj(r.consent);
  const d = GUARDIAN_DEFAULTS;
  const age = Number(r.childUnderYears);
  return {
    status: str(r.status, d.status),
    childUnderYears: Number.isFinite(age) && age > 0 ? age : d.childUnderYears,
    relationshipTypes: options(r.relationshipTypes, d.relationshipTypes, (x) => ({ guardianSide: x.guardianSide === 'B' ? 'B' : 'A' })),
    phoneAttributeType: str(r.phoneAttributeType, d.phoneAttributeType),
    consent: {
      groupConcept: str(c.groupConcept, d.consent.groupConcept),
      decisionConcept: str(c.decisionConcept, d.consent.decisionConcept),
      scopeConcept: str(c.scopeConcept, d.consent.scopeConcept),
      givenByConcept: str(c.givenByConcept, d.consent.givenByConcept),
      verificationConcept: str(c.verificationConcept, d.consent.verificationConcept),
      noteConcept: str(c.noteConcept, d.consent.noteConcept),
      decisions: options(c.decisions, d.consent.decisions),
      // the knowledgebase writes dpdp_s9_exempt; accept both spellings
      scopes: options(c.scopes, d.consent.scopes, (x) => ({ dpdpS9Exempt: Boolean(x.dpdpS9Exempt ?? x.dpdp_s9_exempt) })),
      verificationMethods: options(c.verificationMethods, d.consent.verificationMethods),
      defaultVerification: str(c.defaultVerification, d.consent.defaultVerification),
    },
  };
}

/** Under `childUnderYears` on the day (DPDP s.2(f): under 18). No birth date = not treated as a child. */
export function isChild(birthDate: string | undefined, underYears: number, now = new Date()): boolean {
  if (!birthDate || !dayjs(birthDate).isValid()) {
    return false;
  }
  return dayjs(now).diff(dayjs(birthDate), 'year') < underYears;
}

// ---------------- who is the guardian ----------------

export interface Guardian {
  relationshipUuid: string;
  /** Config type id ("guardian", "parent"): the label is translated by id, never from the server words. */
  typeId: string;
  /** Mother / Father for Parent from the guardian's sex (v3 MTH / FTH), else the type. */
  role: 'guardian' | 'mother' | 'father' | 'parent' | 'other';
  configLabel: string;
  person: FamilyMember['person'];
  phone?: { uuid?: string; value: string };
}

/**
 * Guardian rows: a current link (started on or before today, not ended, not voided: mapFamily already drops ended and
 * voided ones) whose type uuid is in the config and where the guardian is the other person on the configured side.
 * Dead guardians are left out.
 */
export function guardiansOf(family: Array<FamilyMember> | undefined, cfg: GuardianConfig, now = new Date()): Array<Guardian> {
  const today = now.toISOString().slice(0, 10);
  return (family ?? [])
    .filter((m) => !m.person.dead && (!m.startDate || m.startDate.slice(0, 10) <= today))
    .flatMap((m) => {
      const type = cfg.relationshipTypes.find((t) => t.uuid === m.typeUuid);
      if (!type || (m.otherIs && m.otherIs !== type.guardianSide)) {
        return [];
      }
      const sex = (m.person.gender ?? '').charAt(0).toUpperCase();
      const role: Guardian['role'] =
        type.id === 'parent' ? (sex === 'F' ? 'mother' : sex === 'M' ? 'father' : 'parent') : type.id === 'guardian' ? 'guardian' : 'other';
      const phone = (m.person.attributes ?? []).find((a) => a.typeUuid === cfg.phoneAttributeType && a.value);
      return [{ relationshipUuid: m.uuid, typeId: type.id, role, configLabel: type.label, person: m.person, ...(phone ? { phone: { uuid: phone.uuid, value: phone.value } } : {}) }];
    });
}

/** Digits and a leading + only, for a tel: link. */
export const telHref = (phone: string) => `tel:${phone.trim().replace(/(?!^\+)[^\d]/g, '')}`;

// ---------------- link / unlink / phone (each only from an explicit Save tap) ----------------

const json = { 'Content-Type': 'application/json' };

// SEC[P2|PHI-ACCESS|SEC-1193]: linking a guardian, changing a guardian's phone and unlinking rely on the server's Edit Relationships / Edit People privileges only; nobody checks that the clinician verified who the guardian is, a non-patient guardian's name and phone are new PII written from the phone, and there is no protected-child / restricted-guardian rule — scope per persona and review with security before production
export async function linkGuardian(
  childUuid: string,
  guardianPersonUuid: string,
  type: GuardianConfig['relationshipTypes'][number],
  startDate: string,
  uuid?: string, // TASK-0052: client uuid (ADR 0014)
) {
  const guardianIsA = type.guardianSide === 'A';
  return openmrsFetch(`${restBaseUrl}/relationship`, {
    method: 'POST',
    headers: json,
    body: {
      ...(uuid ? { uuid } : {}),
      personA: guardianIsA ? guardianPersonUuid : childUuid,
      relationshipType: type.uuid,
      personB: guardianIsA ? childUuid : guardianPersonUuid,
      startDate,
    },
  });
}

export type UnlinkReason = 'ended' | 'mistake';

/** "No longer their guardian" ends the link today (history kept); "Linked by mistake" voids it with the reason. */
export async function unlinkGuardian(relationshipUuid: string, reason: UnlinkReason, today: string) {
  if (reason === 'ended') {
    return ending(relationshipUuid, openmrsFetch(`${restBaseUrl}/relationship/${relationshipUuid}`, { method: 'POST', headers: json, body: { endDate: today } }));
  }
  return ending(relationshipUuid, openmrsFetch(`${restBaseUrl}/relationship/${relationshipUuid}?reason=${encodeURIComponent('Linked by mistake')}`, { method: 'DELETE' }));
}

/** Add (no attribute yet) or change the guardian's own Telephone Number attribute. */
export async function saveGuardianPhone(personUuid: string, value: string, phoneAttributeType: string, attributeUuid?: string) {
  if (attributeUuid) {
    return openmrsFetch(`${restBaseUrl}/person/${personUuid}/attribute/${attributeUuid}`, { method: 'POST', headers: json, body: { value: value.trim() } });
  }
  return openmrsFetch(`${restBaseUrl}/person/${personUuid}/attribute`, {
    method: 'POST',
    headers: json,
    body: { attributeType: phoneAttributeType, value: value.trim() },
  });
}

// ---------------- consent: one obs group per decision, newest per scope wins ----------------

export interface ConsentRecord {
  obsUuid: string;
  scopeId: string;
  decisionId: string;
  givenBy?: string;
  verificationId?: string;
  note?: string;
  at: string;
  /** BUG-0065: the username; `recordedByUuid` is resolved to the person's name by the screen. */
  recordedBy?: string;
  recordedByUuid?: string;
}

interface RawMember {
  concept?: { uuid?: string };
  value?: unknown;
}

interface RawConsentGroup {
  uuid: string;
  obsDatetime?: string;
  voided?: boolean;
  auditInfo?: { creator?: { uuid?: string; display?: string } | null; dateCreated?: string };
  groupMembers?: Array<RawMember> | null;
}

export const CONSENT_REP = 'custom:(uuid,obsDatetime,voided,auditInfo:(creator:(uuid,display),dateCreated),groupMembers:(concept:(uuid),value:(uuid,display)))';

export const consentUrl = (childUuid: string, groupConcept: string) =>
  `${restBaseUrl}/obs?patient=${childUuid}&concept=${groupConcept}&v=${CONSENT_REP}`;

const valueUuid = (v: unknown) => (typeof v === 'string' ? v : typeof obj(v).uuid === 'string' ? (obj(v).uuid as string) : undefined);
const valueText = (v: unknown) => (typeof v === 'string' ? v : typeof obj(v).display === 'string' ? (obj(v).display as string) : undefined);

/** Newest non-voided group per scope (by decision time, then entry time). Unknown answers are ignored. */
export function mapConsent(raw: { results?: Array<RawConsentGroup> } | undefined, cfg: GuardianConfig): Record<string, ConsentRecord> {
  const c = cfg.consent;
  const byUuid = (list: Array<GuardianOption>, uuid?: string) => list.find((o) => o.uuid === uuid)?.id;
  const groups = (raw?.results ?? [])
    .filter((g) => !g.voided)
    .map((g) => {
      const m = (concept: string) => (g.groupMembers ?? []).find((x) => x.concept?.uuid === concept)?.value;
      const scopeId = byUuid(c.scopes, valueUuid(m(c.scopeConcept)));
      const decisionId = byUuid(c.decisions, valueUuid(m(c.decisionConcept)));
      if (!scopeId || !decisionId) {
        return null;
      }
      const rec: ConsentRecord = {
        obsUuid: g.uuid,
        scopeId,
        decisionId,
        givenBy: valueText(m(c.givenByConcept)),
        verificationId: byUuid(c.verificationMethods, valueUuid(m(c.verificationConcept))),
        note: valueText(m(c.noteConcept)),
        at: g.obsDatetime ?? g.auditInfo?.dateCreated ?? '',
        recordedBy: usernameFallback(g.auditInfo?.creator?.display),
        ...(g.auditInfo?.creator?.uuid ? { recordedByUuid: g.auditInfo.creator.uuid } : {}),
      };
      return { rec, created: g.auditInfo?.dateCreated ?? '' };
    })
    .filter((x): x is { rec: ConsentRecord; created: string } => Boolean(x))
    .sort((a, b) => Date.parse(b.rec.at) - Date.parse(a.rec.at) || Date.parse(b.created) - Date.parse(a.created));
  const out: Record<string, ConsentRecord> = {};
  for (const { rec } of groups) {
    if (!out[rec.scopeId]) {
      out[rec.scopeId] = rec;
    }
  }
  return out;
}

// SEC[P2|PHI-ACCESS|SEC-1194]: anyone who can open the child's chart reads the guardian consent (who gave it, the note); no persona scope or read audit. The record is advisory only: messages, sharing and AI do not check it (SEC-1192) — scope the read before production
export function useConsent(childUuid: string, cfg: GuardianConfig) {
  return useTrackedSWR<{ results?: Array<RawConsentGroup> }, Record<string, ConsentRecord>>(
    childUuid ? consentUrl(childUuid, cfg.consent.groupConcept) : null,
    (raw) => mapConsent(raw, cfg),
  );
}

export interface ConsentInput {
  scopeId: string;
  decisionId: string;
  givenBy: string;
  verificationId: string;
  note?: string;
}

const restTime = (d: Date) => d.toISOString().replace('Z', '+0000');

/** Only uuids from the config lists (core does not check coded answers); null = an id that is not in the config. */
export function buildConsentPayload(childUuid: string, input: ConsentInput, cfg: GuardianConfig, now = new Date()) {
  const c = cfg.consent;
  const scope = c.scopes.find((o) => o.id === input.scopeId);
  const decision = c.decisions.find((o) => o.id === input.decisionId);
  const verification = c.verificationMethods.find((o) => o.id === input.verificationId);
  if (!scope || !decision || !verification || !input.givenBy) {
    return null;
  }
  const at = restTime(now);
  const member = (concept: string, value: string) => ({ person: childUuid, concept, obsDatetime: at, value });
  const note = input.note?.trim();
  return {
    person: childUuid,
    concept: c.groupConcept,
    obsDatetime: at,
    groupMembers: [
      member(c.decisionConcept, decision.uuid),
      member(c.scopeConcept, scope.uuid),
      member(c.givenByConcept, input.givenBy),
      member(c.verificationConcept, verification.uuid),
      ...(note ? [member(c.noteConcept, note)] : []),
    ],
  };
}

/** ONE POST /obs (no encounter), only from the Save tap. Withdraw = a new record, never an edit. */
// SEC[P2|PHI-ACCESS|SEC-1195]: any user with Add Observations can record a guardian's consent for any child; no check that the "given by" person is a current guardian at the server, and the note is free text PHI — scope writers and review before production
export async function recordConsent(childUuid: string, input: ConsentInput, cfg: GuardianConfig, now = new Date(), uuid?: string) {
  const body = buildConsentPayload(childUuid, input, cfg, now);
  if (!body) {
    throw new Error('consent: answer not in the config lists');
  }
  // TASK-0052: client uuid on the obs group (ADR 0014)
  return openmrsFetch(`${restBaseUrl}/obs`, { method: 'POST', headers: json, body: uuid ? { uuid, ...body } : body });
}

/** "Given by" is a person uuid with no FK: resolve it; a missing or voided person = "guardian record removed". */
// SEC[P4|INPUT|SEC-1198]: personUuid here is the consent "given by" obs value, free text that any Add Observations user can write (core does not check it), and it goes into the URL path without a uuid check or encodeURIComponent ("../patient/<uuid>" would show another record's display name as the consent giver). GET only, same session; validate as a uuid and encode (owner: humanizer)
export function usePersonDisplay(personUuid: string | undefined) {
  return useTrackedSWR<{ uuid?: string; display?: string; voided?: boolean }, { name?: string; removed: boolean }>(
    personUuid ? `${restBaseUrl}/person/${personUuid}?v=custom:(uuid,display,voided)` : null,
    (raw) => (raw?.voided || !raw?.display ? { removed: true } : { name: raw.display, removed: false }),
  );
}
