/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { NoneText } from '../components/section.component';
import { useNone } from '../hooks/useNone';
import { NotConfirmed } from '../components/not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { ownedBy, verifyEncounter } from '../resources/verify.resource';
import { saveOnceAndRenew } from '../utils/client-uuid';
import { useClientUuid, useSaveOutcomeCopy } from '../hooks/useClientUuid';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { formatAmount } from '../utils/amount';
import { restBaseUrl, useConfig } from '@openmrs/esm-framework';
import { useTranslation } from '../utils/i18n';
import { useSession } from '../utils/server-text';
import { useOnline } from '../hooks/useOnline';
import { useLeaveGuard } from '../hooks/useLeaveGuard';
import { useReviewMedicines } from '../resources/med-review.resource';
import { dischargeNoteText, saveDischargeNote, useLatestDischarge } from '../resources/discharge-note.resource';
import { ALLERGIES_STAY, useRevalidatePatient } from '../resources/revalidate';
import { formatClinicalDateTime } from '../utils/format';
import type { AgenticConfig } from '../config-schema';
import { EmptyNote, SectionError } from '../components/section.component';
import type { BannerPatient } from '../components/patient-banner-compact.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useTrackedSWR } from '../resources/use-tracked-swr';
import { type RawEncounterProvider, onePersonInRole } from '../resources/encounter-people';
import { parseNoteText } from '../resources/clinical-note.resource';
import { MAR } from '../resources/mar.resource';
import { normaliseCriticalNotification } from '../resources/lab-worklist.resource';
import { type AdtConfig, EMR_CONFIG_REP, mapEmrConfig } from '../resources/ward.resource';
import { usePatientAppointments } from '../resources/appointments.resource';
import { startOfTomorrow } from '../resources/clinical-note.resource';
import { formatDisplayDate } from '../utils/format';
import { formatValueDisplayUnit, labShortName } from '../utils/units';
import {
  ALLERGIES_UNKNOWN_EN,
  PAPER_GAPS,
  type PaperGap,
  PaperGapNote,
  type PaperGaps,
  gapLines,
  gapOf,
  gapText,
  gapsOnScreen,
  usePaperGapWords,
  PatientPrintControls,
  type RxHeader,
  type RxPrescriber,
  allergyLine,
  esc,
  printHtml,
  rxNameParts,
  regNoGapLine,
  useOrdererRecords,
  useRxHeader,
  useRxLines,
} from './patient-instructions.component';
import { HI_GAPS, HI_SUMMARY, type PatientLang, type PatientPrintOptions, printLangAttrs, usePatientPrintOptions } from './patient-language';
import dayjs from 'dayjs';
import { orderName } from './visits.component';
import styles from './chart.scss';

// TASK-0041 #8: Visit summary (and discharge summary) to print or share. Same print frame and header as the take-home
// prescription. Top part in plain words for the patient (grade 6), bottom part in clinical terms for the next
// clinician: diagnoses, vitals, results with flags in words, medicines started / changed / stopped, tests ordered, the
// Plan from the signed note, next visit, clinician (reg. no.), signature line. Read-only: GETs only, nothing written.
// Wording needs clinical sign-off (DEFERRED 2026-12-10). NABH / MoHFW discharge summary elements: diagnosis, course,
// treatment on discharge, follow-up, signature (the "course" is typed by the clinician before printing).

export type Flag = 'normal' | 'high' | 'low' | 'critical-high' | 'critical-low' | 'abnormal';

export interface SummaryValue {
  name: string;
  value: string;
  flag?: Flag;
  /** BUG-0056: the concept's unit, shown after the value ("118 µmol/L"). */
  unit?: string;
  /** BUG-0409: only when the same test was done more than once in the visit: when (ISO), and which test (concept). */
  at?: string;
  repeatOf?: string;
}

export interface VisitSummaryDoc {
  visitUuid: string;
  start: string;
  stop?: string;
  location?: string;
  diagnoses: Array<{ name: string; primary: boolean; confirmed: boolean }>;
  vitals: Array<SummaryValue>;
  results: Array<SummaryValue>;
  started: Array<string>;
  changed: Array<string>;
  stopped: Array<string>;
  tests: Array<string>;
  plan?: string;
  /**
   * The clinician of the visit: the note's author, else the one orderer, else the one provider in the Clinician role.
   * BUG-0400: by encounter role, never the first of a list; several candidates = nobody is named on the paper.
   */
  clinician?: { uuid?: string; name: string };
  /**
   * TASK-0044 #5: medicine name as ordered -> its generic (the order's concept), when they differ. The patient part says
   * "Furosemide (Lasix 20mg)", like the take-home Rx; the clinician part keeps the product as ordered.
   */
  generic?: Record<string, string>;
}

interface RawObs {
  uuid?: string;
  voided?: boolean;
  display?: string;
  obsDatetime?: string;
  concept?: { uuid?: string; display?: string; units?: string | null; conceptClass?: { uuid?: string } | null; datatype?: { uuid?: string } | null };
  value?: unknown;
  interpretation?: string | null;
  order?: { uuid?: string } | null;
  groupMembers?: Array<RawObs> | null;
}
interface RawEnc {
  uuid: string;
  voided?: boolean;
  encounterDatetime?: string;
  encounterType?: { uuid?: string; display?: string };
  encounterProviders?: Array<RawEncounterProvider>;
  diagnoses?: Array<{ display?: string; voided?: boolean; rank?: number; certainty?: string }>;
  orders?: Array<{ uuid: string; display?: string; voided?: boolean; action?: string; orderType?: { display?: string }; concept?: { display?: string }; orderer?: { uuid?: string; display?: string }; instructions?: string | null }>;
  obs?: Array<RawObs>;
}
export interface RawSummaryVisit {
  uuid: string;
  startDatetime: string;
  stopDatetime?: string | null;
  location?: { display?: string } | null;
  encounters?: Array<RawEnc>;
}

const OBS_FIELDS = 'uuid,voided,display,obsDatetime,concept:(uuid,display,units,conceptClass:(uuid),datatype:(uuid)),value,interpretation,order:(uuid)';
export const VISIT_SUMMARY_REP =
  'custom:(uuid,startDatetime,stopDatetime,location:(display),encounters:(uuid,voided,encounterDatetime,encounterType:(uuid,display),encounterProviders:(voided,encounterRole:(uuid),provider:(uuid,display)),diagnoses:(display,voided,rank,certainty),orders:(uuid,display,voided,action,orderType:(display),concept:(display),orderer:(uuid,display),instructions),' +
  `obs:(${OBS_FIELDS},groupMembers:(${OBS_FIELDS},groupMembers:(${OBS_FIELDS})))))`;

/** Worst flag first (BUG-0056: one blood pressure line carries the worse of systolic / diastolic). */
const FLAG_RANK: Array<Flag> = ['critical-high', 'critical-low', 'high', 'low', 'abnormal', 'normal'];
const worse = (a?: Flag, b?: Flag): Flag | undefined => {
  const r = (f?: Flag) => (f ? FLAG_RANK.indexOf(f) : FLAG_RANK.length);
  return r(a) <= r(b) ? a : b;
};

/** BUG-0056: systolic + diastolic as one "138/88 mmHg" value (the way clinicians and patients read it). */
function joinBloodPressure(list: Array<SummaryValue & { conceptUuid?: string }>, bp?: { systolic?: string; diastolic?: string; name: string }) {
  const sys = bp?.systolic ? list.find((v) => v.conceptUuid === bp.systolic) : undefined;
  const dia = bp?.diastolic ? list.find((v) => v.conceptUuid === bp.diastolic) : undefined;
  if (!sys || !dia || !bp) {
    return list;
  }
  const flag = worse(sys.flag, dia.flag);
  const joined = { name: bp.name, value: `${sys.value}/${dia.value}`, ...(sys.unit ? { unit: sys.unit } : {}), ...(flag ? { flag } : {}) };
  return list.flatMap((v) => (v === sys ? [joined] : v === dia ? [] : [v]));
}

const FLAG: Record<string, Flag> = {
  NORMAL: 'normal',
  HIGH: 'high',
  LOW: 'low',
  CRITICALLY_HIGH: 'critical-high',
  CRITICALLY_LOW: 'critical-low',
  CRITICALLY_ABNORMAL: 'critical-high',
  ABNORMAL: 'abnormal',
  OFF_SCALE_HIGH: 'critical-high',
  OFF_SCALE_LOW: 'critical-low',
};

const provider = (d?: string) => (d ?? '').replace(/^\S+\s-\s/, '').trim();

/**
 * TASK-0044 #5: terminology words patients should never read: SNOMED CT semantic tags at the end of a name
 * ("Asthma (disorder)" -> "Asthma"). Display only; the stored name is unchanged.
 */
export function plainName(name: string): string {
  return name
    .replace(/\s*\((?:disorder|finding|procedure|situation|morphologic abnormality|observable entity|regime\/therapy|substance|product|clinical drug|medicinal product|event|qualifier value)\)\s*$/i, '')
    .trim();
}

/** A free-text order is stored under the concept "Other": its typed text is the name (none -> left out). */
const OTHER = /^other$/i;

function obsValue(o: RawObs): string {
  const v = o.value;
  if (v && typeof v === 'object') {
    return String((v as { display?: string }).display ?? '');
  }
  if (typeof v === 'number') {
    return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
  }
  if (typeof v === 'string') {
    return v;
  }
  const d = o.display ?? '';
  return d.includes(':') ? d.slice(d.indexOf(':') + 1).trim() : d;
}

/**
 * BUG-0409: a result's value: text trimmed (line breaks kept), a stored date in words. An entry with no value of its own
 * has only the server's "Name: null" to show: nothing to print.
 */
function resultValue(o: RawObs): string {
  const type = o.concept?.datatype?.uuid;
  if (typeof o.value === 'string') {
    const d = type === DATATYPE_DATE || type === DATATYPE_DATETIME ? dayjs(o.value) : undefined;
    return d?.isValid() ? d.format(type === DATATYPE_DATE ? 'D MMM YYYY' : WHEN) : o.value.replace(/\r\n?/g, '\n').trim();
  }
  // a result is shown as stored: 0.004 must never read 0 (vitals keep their 2 decimals)
  const shown = typeof o.value === 'number' ? formatAmount(o.value) : obsValue(o);
  return (o.value === null || o.value === undefined) && shown === 'null' ? '' : shown;
}

// ---------------- BUG-0409: which entries are results ----------------

/** Fixed uuids of OpenMRS core metadata (the same on every server): never the class name, which can be translated. */
const CLASS = (s: string) => `8d49${s}-c2cc-11de-8d13-0010c6dffd0f`;
/** Test, LabSet. */
const LAB_CLASSES = new Set([CLASS('07b2'), CLASS('2026')]);
/** Question, Finding, Symptom, Symptom/Finding, Diagnosis: what forms, notes and consults are written on. */
const FORM_CLASSES = new Set([CLASS('1e50'), CLASS('1a9a'), CLASS('2954'), CLASS('2b2a'), CLASS('18b0')]);
const DATATYPE_COMPLEX = '8d4a6242-c2cc-11de-8d13-0010c6dffd0f';
const DATATYPE_DATE = '8d4a505e-c2cc-11de-8d13-0010c6dffd0f';
const DATATYPE_DATETIME = '8d4a5af4-c2cc-11de-8d13-0010c6dffd0f';

/** Surely a result: a lab test or lab set, or an entry saved on an order. */
const isLab = (o: RawObs) => LAB_CLASSES.has(o.concept?.conceptClass?.uuid ?? '') || Boolean(o.order?.uuid);
const members = (o: RawObs) => (o.groupMembers ?? []).filter((m) => !m.voided);
const holdsLab = (o: RawObs): boolean => members(o).some((m) => isLab(m) || holdsLab(m));

/**
 * The result entries of one encounter, a result set replaced by its members.
 * - `leaveOut`: concepts that are never results (a group goes with its members).
 * - Text (and a stored file) on a form-type concept is a note, not a result, unless it is on an order, in a lab set or in
 *   the lab results encounter. Anything else stays, with its name: too much on the paper is safer than a lost result.
 * - `labOnly` (a note's own encounter): only what is surely a result.
 */
function resultEntries(list: Array<RawObs>, o: { leaveOut: Set<string>; labEncounter: boolean; labOnly: boolean }, inLab = false): Array<RawObs> {
  return list.flatMap((x) => {
    const group = members(x);
    // left out, removed, or a set whose members were all removed
    if (x.voided || o.leaveOut.has(x.concept?.uuid ?? '') || (x.groupMembers?.length && !group.length)) {
      return [];
    }
    const lab = inLab || isLab(x);
    const form = FORM_CLASSES.has(x.concept?.conceptClass?.uuid ?? '');
    if (group.length && (lab || o.labEncounter || !form || holdsLab(x))) {
      const inside = resultEntries(group, o, lab);
      if (inside.length || o.labOnly || group.every((m) => o.leaveOut.has(m.concept?.uuid ?? ''))) {
        return inside;
      }
    }
    if (!lab && o.labOnly) {
      return [];
    }
    const noteLike = typeof x.value === 'string' || x.concept?.datatype?.uuid === DATATYPE_COMPLEX;
    return form && noteLike && !lab && !o.labEncounter ? [] : [x];
  });
}

export function mapVisitSummary(
  v: RawSummaryVisit,
  cfg: {
    noteEncounterTypeUuid?: string;
    noteConceptUuid?: string;
    /** Encounter roles of an author / ordering clinician ("Clinician"). */
    clinicianRoleUuids?: Array<string | undefined>;
    sectionConceptUuids?: Array<string>;
    /** TASK-0044 #5: the BMI concept: its value is a category, never "critical / urgent" (TASK-0039 #14 rule). */
    bmiConceptUuid?: string;
    /** BUG-0056: knowledgebase short lab names (concept uuid -> "HbA1c"); else the concept name without a bracketed unit. */
    labNames?: Record<string, string>;
    bloodPressure?: { systolic?: string; diastolic?: string; name: string };
    /**
     * BUG-0404: concepts whose entries are not test results (`notResultConcepts`). By uuid only: never by name, value or
     * encounter type, so a result filed in an admission encounter, or one whose name reads like an admission, stays.
     */
    notResultConceptUuids?: Array<string | undefined>;
    /** BUG-0409: the encounter type of typed lab results (config results.encounterTypeUuid). */
    labEncounterTypeUuid?: string;
  },
): VisitSummaryDoc {
  const encs = (v.encounters ?? []).filter((e) => !e.voided);
  const isVitals = (e: RawEnc) => /vital/i.test(e.encounterType?.display ?? '');
  const isNote = (e: RawEnc) => (cfg.noteEncounterTypeUuid && e.encounterType?.uuid === cfg.noteEncounterTypeUuid) || /note/i.test(e.encounterType?.display ?? '');
  const skip = new Set([cfg.noteConceptUuid, ...(cfg.sectionConceptUuids ?? [])].filter(Boolean) as Array<string>);
  const notResult = new Set((cfg.notResultConceptUuids ?? []).filter(Boolean) as Array<string>);
  const toValue = (o: RawObs) => ({
    name: labShortName(o.concept!.display!, o.concept?.uuid, cfg.labNames),
    value: obsValue(o),
    ...(o.concept?.uuid ? { conceptUuid: o.concept.uuid } : {}),
    ...(typeof o.value === 'number' && o.concept?.units ? { unit: o.concept.units } : {}),
    ...(o.interpretation && FLAG[o.interpretation]
      ? { flag: cfg.bmiConceptUuid && o.concept?.uuid === cfg.bmiConceptUuid ? notCritical(FLAG[o.interpretation]) : FLAG[o.interpretation] }
      : {}),
  });
  // vitals: one value per name, no text (unchanged by BUG-0409)
  const vitalValues = (list: Array<RawEnc>) =>
    list
      .flatMap((e) => e.obs ?? [])
      .filter((o) => !o.voided && !skip.has(o.concept?.uuid ?? '') && o.concept?.display && typeof o.value !== 'string')
      .map(toValue)
      .filter((x, i, all) => x.value && all.findIndex((y) => y.name === x.name) === i);
  /**
   * BUG-0409: every result of the visit. Tests stay in the order they are first met; one test (by concept, never by name)
   * done more than once: each value with its time, newest first, equal times both shown.
   */
  const resultValues = (list: Array<RawEnc>): Array<SummaryValue> => {
    const seen = new Set<string>();
    const tests = new Map<string, Array<{ v: ReturnType<typeof toValue>; full: string; at?: string }>>();
    for (const e of list) {
      const entries = resultEntries(e.obs ?? [], {
        leaveOut: new Set([...skip, ...notResult]),
        labEncounter: Boolean(cfg.labEncounterTypeUuid) && e.encounterType?.uuid === cfg.labEncounterTypeUuid,
        labOnly: isNote(e),
      });
      for (const o of entries) {
        if (!o.concept?.display || (o.uuid && seen.has(o.uuid))) {
          continue;
        }
        if (o.uuid) {
          seen.add(o.uuid);
        }
        const v = { ...toValue(o), value: resultValue(o) };
        if (v.value) {
          const key = o.concept.uuid ?? `name:${o.concept.display}`;
          tests.set(key, [...(tests.get(key) ?? []), { v, full: o.concept.display, at: o.obsDatetime ?? e.encounterDatetime }]);
        }
      }
    }
    // two different tests with one short name: their full names, so they never read as one test done twice
    const shared = (key: string, name: string) => [...tests].some(([k, rows]) => k !== key && rows[0].v.name === name);
    const time = (at?: string) => (at && dayjs(at).isValid() ? dayjs(at).valueOf() : -Infinity);
    return [...tests].flatMap(([key, rows]) =>
      rows
        .map((r) => {
          const { conceptUuid: _c, ...v } = shared(key, r.v.name) ? { ...r.v, name: r.full } : r.v;
          return rows.length > 1 ? { ...v, repeatOf: key, ...(r.at ? { at: r.at } : {}) } : v;
        })
        .sort((a, b) => ('repeatOf' in a && 'repeatOf' in b && time(a.at) !== time(b.at) ? time(b.at) - time(a.at) : 0)),
    );
  };
  const strip = (list: Array<SummaryValue & { conceptUuid?: string }>): Array<SummaryValue> => list.map(({ conceptUuid: _c, ...v }) => v);
  const orders = encs.flatMap((e) => (e.orders ?? []).filter((o) => !o.voided));
  const drug = (o: (typeof orders)[number]) => /drug/i.test(o.orderType?.display ?? '');
  const nameOf = (o: (typeof orders)[number]) => {
    const n = orderName(o);
    return OTHER.test(n) ? (o.instructions ?? '').trim().slice(0, 120) : n;
  };
  const names = (list: typeof orders) => Array.from(new Set(list.map(nameOf).filter(Boolean)));
  const generic: Record<string, string> = {};
  for (const o of orders.filter(drug)) {
    const n = nameOf(o);
    const g = o.concept?.display?.trim();
    if (n && g && g.toLowerCase() !== n.toLowerCase() && !OTHER.test(g)) {
      generic[n] = g;
    }
  }
  const noteEnc = encs.find(isNote);
  const noteObs = noteEnc?.obs?.find((o) => !o.voided && typeof o.value === 'string' && (!cfg.noteConceptUuid || o.concept?.uuid === cfg.noteConceptUuid));
  const plan = typeof noteObs?.value === 'string' ? parseNoteText(noteObs.value).sections.plan : undefined;
  const roles = cfg.clinicianRoleUuids ?? [];
  const orderers = new Map(orders.filter((o) => o.orderer?.display).map((o) => [o.orderer!.uuid ?? o.orderer!.display!, o.orderer!]));
  const orderer = orderers.size === 1 ? [...orderers.values()][0] : undefined;
  // a note that names people but no single author: no name (an orderer would then stand under somebody else's plan)
  const who = noteEnc?.encounterProviders?.some((p) => p.provider && !p.voided)
    ? onePersonInRole(noteEnc.encounterProviders, roles)
    : orderers.size
      ? orderer && { uuid: orderer.uuid, name: provider(orderer.display) }
      : onePersonInRole(encs.flatMap((e) => e.encounterProviders ?? []), roles);
  return {
    visitUuid: v.uuid,
    start: v.startDatetime,
    ...(v.stopDatetime ? { stop: v.stopDatetime } : {}),
    ...(v.location?.display ? { location: v.location.display } : {}),
    diagnoses: encs
      .flatMap((e) => e.diagnoses ?? [])
      .filter((d) => !d.voided && d.display)
      .map((d) => ({ name: d.display!, primary: d.rank === 1, confirmed: d.certainty === 'CONFIRMED' }))
      .filter((d, i, all) => all.findIndex((x) => x.name === d.name) === i)
      .sort((a, b) => Number(b.primary) - Number(a.primary)),
    vitals: strip(joinBloodPressure(vitalValues(encs.filter(isVitals)), cfg.bloodPressure)),
    results: resultValues(encs.filter((e) => !isVitals(e))),
    started: names(orders.filter((o) => drug(o) && (o.action === 'NEW' || o.action === 'RENEW'))),
    changed: names(orders.filter((o) => drug(o) && o.action === 'REVISE')),
    stopped: names(orders.filter((o) => drug(o) && o.action === 'DISCONTINUE')),
    tests: names(orders.filter((o) => !drug(o) && o.action !== 'DISCONTINUE')),
    ...(plan ? { plan } : {}),
    ...(who?.name ? { clinician: { ...(who.uuid ? { uuid: who.uuid } : {}), name: who.name } } : {}),
    ...(Object.keys(generic).length ? { generic } : {}),
  };
}

/** BMI: "critical-high" -> "high", "critical-low" -> "low" (a category, not an emergency). */
function notCritical(f: Flag): Flag {
  return f === 'critical-high' ? 'high' : f === 'critical-low' ? 'low' : f;
}

/**
 * BUG-0404: what the app or the ward writes as obs that is not a test result: the admission / transfer request (the
 * server's own disposition concepts, GET emrapi/configuration), a recorded medicine dose, and "the critical result was
 * told to".
 */
export function notResultConcepts(adt: AdtConfig | undefined, criticalNotification: unknown): Array<string | undefined> {
  return [
    adt?.dispositionSet,
    adt?.dispositionConcept,
    adt?.admissionLocationConcept,
    adt?.transferLocationConcept,
    MAR.group,
    normaliseCriticalNotification(criticalNotification)?.groupConcept,
  ];
}

/** `settled`: the disposition concepts are known, or can't be read (then nothing is left out by them). */
export function useVisitSummaryDoc(visitUuid: string | undefined) {
  const config = useConfig<AgenticConfig>();
  const { t } = useTranslation();
  // same key as the ward screens (useAdtConfig), so an open ward does not ask twice
  const adt = useTrackedSWR<Parameters<typeof mapEmrConfig>[0], AdtConfig>(visitUuid ? `${restBaseUrl}/emrapi/configuration?v=${EMR_CONFIG_REP}` : null, mapEmrConfig);
  const cfg = {
    notResultConceptUuids: notResultConcepts(adt.data, config?.criticalNotification),
    labNames: config?.labDisplayNames,
    bloodPressure: { systolic: config?.vitals?.systolicBloodPressure, diastolic: config?.vitals?.diastolicBloodPressure, name: t('vsBloodPressure', 'Blood pressure') },
    labEncounterTypeUuid: config?.results?.encounterTypeUuid,
    noteEncounterTypeUuid: config?.visitNote?.encounterTypeUuid,
    noteConceptUuid: config?.visitNote?.noteConceptUuid,
    clinicianRoleUuids: [config?.visitNote?.encounterRoleUuid, config?.orders?.encounterRoleUuid],
    bmiConceptUuid: config?.vitals?.bmi,
    sectionConceptUuids: Object.values((config?.visitNote as { sectionConcepts?: Record<string, string> } | undefined)?.sectionConcepts ?? {}).filter(Boolean),
  };
  const doc = useTrackedSWR<RawSummaryVisit, VisitSummaryDoc>(visitUuid ? `${restBaseUrl}/visit/${visitUuid}?v=${VISIT_SUMMARY_REP}` : null, (raw) => mapVisitSummary(raw, cfg));
  return { ...doc, settled: !visitUuid || Boolean(adt.data || adt.error) };
}

export type SummaryWords = Record<
  | 'title'
  | 'dischargeTitle'
  | 'forYou'
  | 'cameOn'
  | 'admitted'
  | 'found'
  | 'newMeds'
  | 'changedMeds'
  | 'stoppedMeds'
  | 'tests'
  | 'yourResults'
  | 'comeBack'
  | 'comeSooner'
  | 'forClinician'
  | 'diagnoses'
  | 'vitals'
  | 'results'
  | 'medicines'
  | 'started'
  | 'changed'
  | 'stopped'
  | 'testsOrdered'
  | 'plan'
  | 'course'
  | 'homeMeds'
  | 'homeMedsPatient'
  | 'nextVisit'
  | 'clinician'
  | 'regNo'
  | 'signature'
  | 'allergies'
  | 'noAllergies'
  | 'none'
  | 'primary'
  | 'provisional'
  | 'printedBy'
  | 'date'
  | 'cameOnChild'
  | 'admittedChild'
  | 'comeSoonerChild'
  | 'homeMedsHead'
  | 'allergiesUnknown',
  string
> &
  Record<Flag, string> & { gaps?: Record<PaperGap, string> };

/** TASK-0044 #5/#6/#7/#9 options for the patient part. */
export interface PatientPartOptions {
  /** Under 12 y: the paper speaks to the parent ("Your child came to…"). */
  child?: boolean;
  /** Discharge: each medicine to take at home with its plain instruction ("FUROSEMIDE: Take 2 tablets…"). */
  homePlain?: Array<string>;
  /** 'hi': dates as 07/12/2026 (no English month names in a Hindi sentence). */
  lang?: PatientLang;
}

const capFirst = (x: string) => (x ? x[0].toUpperCase() + x.slice(1) : x);

/** The time on a paper: always the full date (copy guide 5), never "Today". */
const WHEN = 'D MMM YYYY HH:mm';
const flagged = (v: SummaryValue) => Boolean(v.flag && v.flag !== 'normal');

/** "HbA1c 7.4, high" (flag in words: never colour only); a repeated test ends with its time: "(24 Dec 2026 08:10)". */
export const valueLine = (v: SummaryValue, w: Record<Flag, string>, lang?: PatientLang) => {
  const at = v.at && dayjs(v.at).isValid() ? ` (${dayjs(v.at).format(lang === 'hi' ? 'DD/MM/YYYY HH:mm' : WHEN)})` : '';
  return `${v.name} ${formatValueDisplayUnit(v.value, v.unit)}${flagged(v) ? `, ${w[v.flag!]}` : ''}${at}`;
};

/** The plain-words part for the patient (short sentences, everyday words). */
export function patientLines(
  doc: VisitSummaryDoc,
  h: Pick<RxHeader, 'clinic' | 'nextVisit' | 'gaps'>,
  w: SummaryWords,
  discharge?: { admitted: string; discharged: string; homeMeds?: Array<string> },
  opts: PatientPartOptions = {},
): Array<string> {
  const fill = (s: string, vars: Record<string, string>) => s.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? '');
  // BUG-0409: a repeated test with any flag is given whole, so an old high value never stands without the newer one
  const toKnow = doc.results.filter((r) => flagged(r) || (r.repeatOf && doc.results.some((x) => x.repeatOf === r.repeatOf && flagged(x))));
  // TASK-0044 #5: generic first ("Furosemide (Lasix 20mg)"), no terminology tags
  const med = (n: string) => plainName(doc.generic?.[n] ? `${capFirst(doc.generic[n])} (${n})` : n);
  const meds = (list: Array<string>) => list.map(med).join(', ');
  // TASK-0042 #5: on a discharge summary the patient reads the WHOLE list to take at home; TASK-0044 #6: with how to
  // take each one when the instructions are loaded, else the names
  const home = discharge?.homeMeds?.map((m) => m.split(' · ')[0]).filter(Boolean) ?? [];
  const homeLines = discharge && opts.homePlain?.length ? [w.homeMedsHead, ...opts.homePlain.map((l) => `• ${l}`)] : home.length ? [fill(w.homeMedsPatient, { list: home.join(', ') })] : [];
  const day = (iso: string) => (opts.lang === 'hi' ? dayjs(iso).format('DD/MM/YYYY') : formatDisplayDate(iso));
  return [
    discharge
      ? fill(opts.child ? w.admittedChild : w.admitted, { from: discharge.admitted, to: discharge.discharged })
      : fill(opts.child ? w.cameOnChild : w.cameOn, { date: day(doc.start), clinic: h.clinic ?? '' }),
    ...gapLines(h.gaps, w, ['record']),
    doc.diagnoses.length ? fill(w.found, { list: doc.diagnoses.map((d) => plainName(d.name)).join(', ') }) : '',
    ...homeLines,
    ...(discharge ? gapLines(h.gaps, w, ['medicines', 'medicinesSome', 'howToTake']) : []),
    doc.started.length ? fill(w.newMeds, { list: meds(doc.started) }) : '',
    doc.changed.length ? fill(w.changedMeds, { list: meds(doc.changed) }) : '',
    doc.stopped.length ? fill(w.stoppedMeds, { list: meds(doc.stopped) }) : '',
    doc.tests.length ? fill(w.tests, { list: doc.tests.map(plainName).join(', ') }) : '',
    toKnow.length ? fill(w.yourResults, { list: toKnow.map((r) => valueLine(r, w, opts.lang).replace(/\s*\n\s*/g, ' ')).join('; ') }) : '',
    h.nextVisit ? fill(w.comeBack, { date: h.nextVisit }) : '',
    ...gapLines(h.gaps, w, ['nextVisit']),
    opts.child ? w.comeSoonerChild : w.comeSooner,
  ].filter(Boolean);
}

/** TASK-0044 #7: the patient-part words in Hindi (draft, patient-language.ts); clinician words stay English. */
export function summaryWordsHindi(w: SummaryWords): SummaryWords {
  const keys: Array<Exclude<keyof SummaryWords, 'gaps'>> = [
    'title',
    'dischargeTitle',
    'forYou',
    'cameOn',
    'cameOnChild',
    'admitted',
    'admittedChild',
    'found',
    'newMeds',
    'changedMeds',
    'stoppedMeds',
    'tests',
    'yourResults',
    'comeBack',
    'comeSooner',
    'comeSoonerChild',
    'homeMedsPatient',
    'homeMedsHead',
    'allergies',
    'allergiesUnknown',
    'normal',
    'high',
    'low',
    'critical-high',
    'critical-low',
    'abnormal',
  ];
  const out = { ...w };
  for (const k of keys) {
    if (HI_SUMMARY[k]) {
      out[k] = HI_SUMMARY[k];
    }
  }
  out.noAllergies = HI_SUMMARY.noKnownAllergies;
  out.gaps = { ...PAPER_GAPS, ...w.gaps, ...HI_GAPS };
  return out;
}

/** Printable page (A4). Every value HTML-escaped. */
export function visitSummaryHtml(
  doc: VisitSummaryDoc,
  h: RxHeader,
  w: SummaryWords,
  opts: {
    discharge?: { admitted: string; discharged: string; course?: string; homeMeds?: Array<string> };
    /** TASK-0044 #7: words of the patient part (title, "For you", allergy box); default = `w`. */
    patientWords?: SummaryWords;
    print?: Partial<PatientPrintOptions>;
    patient?: PatientPartOptions;
  } = {},
): string {
  const pw = opts.patientWords ?? w;
  const la = printLangAttrs(opts.print);
  const pr: RxPrescriber | undefined = h.prescribers?.[0];
  const list = (k: string, items: Array<string>) => (items.length ? `<p class="p"><b>${esc(k)}:</b> ${esc(items.join(', '))}</p>` : '');
  const sec = (k: string, body: string) => (body ? `<h2>${esc(k)}</h2>${body}` : '');
  const vals = (items: Array<SummaryValue>) => (items.length ? `<ul>${items.map((v) => `<li>${esc(valueLine(v, w))}</li>`).join('')}</ul>` : `<p class="p">${esc(w.none)}</p>`);
  const results = vals(doc.results).replace('<ul>', '<ul class="r">'); // text results keep their line breaks
  const title = opts.discharge ? pw.dischargeTitle : pw.title;
  // BUG-0545: what did not load is said where it belongs, for the clinician too
  const gap = (keys: Array<PaperGap>) => gapLines(h.gaps, w, keys).map((l) => `<p class="p"><b>${esc(l)}</b></p>`).join('');
  return `<!doctype html><html lang="${la.lang}"><head><meta charset="utf-8"><title>${esc(title)} - ${esc(h.patientName)}</title><style>
@page{size:A4;margin:14mm}body{font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",sans-serif;color:#000;background:#fff;margin:0}
h1{font-size:20px;margin:8px 0 4px}h2{font-size:16px;margin:12px 0 4px}header{border-bottom:2px solid #000;padding-bottom:8px;margin-bottom:10px}
.c{font-weight:700;font-size:16px;margin:0}.p{margin:3px 0}.m{margin:0;font-size:13px}.a{border:2px solid #000;padding:6px 8px;margin:8px 0;font-weight:700}
.y{border:1px solid #000;padding:8px 10px;margin:8px 0}.y p{margin:4px 0;font-size:16px}ul{margin:2px 0 2px 18px;padding:0}li,.y p{overflow-wrap:anywhere}.r li{white-space:pre-line}
.s{margin-top:32px;border-top:1px solid #000;width:60%;padding-top:4px}footer{margin-top:14px;font-size:12px}${la.extraCss}
</style></head><body><header>${h.clinic ? `<p class="c">${esc(h.clinic)}</p>` : ''}${pr?.name ? `<p class="p"><b>${esc(pr.name)}</b>${pr.qualification ? `, ${esc(pr.qualification)}` : ''}</p>${pr.registration || pr.notLoaded ? `<p class="m">${esc(w.regNo)}: ${esc(pr.registration ?? gapText(w, 'regNo'))}${pr.authority ? ` (${esc(pr.authority)})` : ''}</p>` : ''}` : ''}
<h1>${esc(title)}</h1><p class="p"><b>${esc(h.patientName)}</b>${h.patientId ? ` · ${esc(h.patientId)}` : ''}${h.ageSex ? ` · ${esc(h.ageSex)}` : ''}</p><p class="p">${esc(w.date)}: ${esc(opts.discharge ? `${opts.discharge.admitted} – ${opts.discharge.discharged}` : formatDisplayDate(doc.start))}${doc.location ? ` · ${esc(doc.location)}` : ''}</p></header>
<p class="a">${esc(allergyLine(h, pw))}</p>
<section class="y"><h2>${esc(pw.forYou)}</h2>${patientLines(doc, h, pw, opts.discharge, opts.patient)
    .map((l) => `<p>${esc(l)}</p>`)
    .join('')}</section>
<h2>${esc(w.forClinician)}</h2>
${gap(['record'])}
${list(w.diagnoses, doc.diagnoses.map((d) => [d.name, d.primary ? w.primary : '', d.confirmed ? '' : w.provisional].filter(Boolean).join(', ')))}
${opts.discharge?.course?.trim() ? sec(w.course, `<p class="p">${esc(opts.discharge.course.trim()).replace(/\n/g, '<br>')}</p>`) : opts.discharge ? sec(w.course, gap(['course'])) : ''}
${sec(w.vitals, vals(doc.vitals))}${sec(w.results, results)}
${opts.discharge ? sec(w.homeMeds, `${opts.discharge.homeMeds?.length ? `<ul>${opts.discharge.homeMeds.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>` : ''}${gap(['medicines', 'medicinesSome'])}`) : ''}
${doc.started.length || doc.changed.length || doc.stopped.length ? sec(w.medicines, `${list(w.started, doc.started)}${list(w.changed, doc.changed)}${list(w.stopped, doc.stopped)}`) : ''}
${list(w.testsOrdered, doc.tests)}${doc.plan ? sec(w.plan, `<p class="p">${esc(doc.plan).replace(/\n/g, '<br>')}</p>`) : ''}
${h.nextVisit ? `<p class="p"><b>${esc(w.nextVisit)}: ${esc(h.nextVisit)}</b></p>` : ''}${gap(['nextVisit'])}
<p class="s">${esc(w.signature)}${pr?.name ? `<br>${esc(pr.name)}` : ''}</p>${h.printedBy ? `<footer>${esc(w.printedBy)} ${esc(h.printedBy.name)}, ${esc(h.printedBy.date)}</footer>` : ''}</body></html>`;
}

export function useSummaryWords(): SummaryWords {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const gaps = usePaperGapWords();
  return {
    gaps,
    title: t('vsTitle', 'Visit summary'),
    dischargeTitle: t('vsDischargeTitle', 'Discharge summary'),
    forYou: t('vsForYou', 'For you'),
    cameOn: t('vsCameOn', 'You came to {{clinic}} on {{date}}.'),
    admitted: t('vsAdmitted', 'You stayed with us from {{from}} to {{to}}.'),
    found: t('vsFound', 'What we found: {{list}}.'),
    newMeds: t('vsNewMeds', 'New medicines: {{list}}.'),
    changedMeds: t('vsChangedMeds', 'We changed: {{list}}. Take them the new way.'),
    stoppedMeds: t('vsStoppedMeds', 'Stop taking: {{list}}.'),
    tests: t('vsTests', 'Tests we asked for: {{list}}.'),
    yourResults: t('vsYourResults', 'Results to know about: {{list}}.'),
    comeBack: t('vsComeBack', 'Come back on {{date}}.'),
    comeSooner: t('vsComeSooner', 'Come back sooner if you feel worse. Bring this paper and your medicines.'),
    forClinician: t('vsForClinician', 'For the next doctor or nurse'),
    diagnoses: t('diagnosesLabel', 'Diagnoses'),
    vitals: t('vitalsWord', 'Vitals'),
    results: t('vsResults', 'Results'),
    medicines: t('medicines', 'Medicines'),
    started: t('vsStarted', 'Started'),
    changed: t('vsChanged', 'Changed'),
    stopped: t('vsStopped', 'Stopped'),
    testsOrdered: t('vsTestsOrdered', 'Tests ordered'),
    plan: t('vsPlan', 'Plan'),
    course: t('vsCourse', 'Course in hospital'),
    homeMeds: t('vsHomeMeds', 'Medicines to take at home'),
    homeMedsPatient: t('vsHomeMedsPatient', 'Medicines to take at home: {{list}}.'),
    nextVisit: t('rxNextVisit', 'Next visit'),
    clinician: t('vsClinician', 'Clinician'),
    regNo: t('rxRegNo', 'Reg. No.'),
    signature: t('vsSignature', 'Signature and stamp'),
    allergies: t('rxAllergies', 'Allergies'),
    // TASK-0044 #4: "No known allergies" only when recorded; else "not checked yet" (allergyLine)
    noAllergies: t('rxNoKnownAllergies', 'No known allergies'),
    allergiesUnknown: t('rxAllergiesNotChecked', ALLERGIES_UNKNOWN_EN),
    cameOnChild: t('vsCameOnChild', 'Your child came to {{clinic}} on {{date}}.'),
    admittedChild: t('vsAdmittedChild', 'Your child stayed with us from {{from}} to {{to}}.'),
    comeSoonerChild: t('vsComeSoonerChild', "Come back sooner if your child gets worse. Bring this paper and your child's medicines."),
    homeMedsHead: t('vsHomeMedsHead', 'Medicines to take at home:'),
    // printed and shared too: a list that is older than a save says nothing about "none"
    none: none.unsure ? t('vsNotConfirmed', 'Not confirmed (still loading)') : t('vsNone', 'None recorded'),
    primary: t('primaryWord', 'primary'),
    provisional: t('provisionalWord', 'provisional'),
    printedBy: t('rxPrintedBy', 'Printed by'),
    date: t('rxDate', 'Date'),
    normal: t('flagNormalWord', 'normal'),
    high: t('flagHighWord', 'high'),
    low: t('flagLowWord', 'low'),
    'critical-high': t('flagCritHighWord', 'very high, urgent'),
    'critical-low': t('flagCritLowWord', 'very low, urgent'),
    abnormal: t('flagAbnormalWord', 'not normal'),
  };
}

/**
 * The sheet: preview on the phone, Print or save PDF (the print frame), Share (plain text). `discharge` turns it into
 * a discharge summary (dates + a "Course in hospital" box + "Medicines to take at home"). TASK-0042 #5: printing saves
 * nothing; "Save to chart" (explicit tap) keeps it as a visit note titled "Discharge summary", and the next open
 * prefills the course from the newest saved one of this visit.
 */
export function VisitSummarySheet({
  open,
  onClose,
  patientUuid,
  patient,
  visitUuid,
  discharge,
  routed,
}: {
  open: boolean;
  onClose: () => void;
  patientUuid: string;
  patient?: BannerPatient;
  visitUuid?: string;
  discharge?: { admitted: string; discharged: string };
  /** TASK-0051 part 2: opened by the URL (`summary?open=…`): system Back is a route change (guarded below). */
  routed?: boolean;
}) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const w = useSummaryWords();
  // TASK-0044 #7: language + large print of the patient part (this page load only)
  const [popts, setPopts] = usePatientPrintOptions();
  const pw = popts.lang === 'hi' ? summaryWordsHindi(w) : w;
  // TASK-0044 #9: under 12 y the paper speaks to the parent
  const birthDate = (patient as (BannerPatient & { birthDate?: string }) | undefined)?.birthDate;
  const child = isYoungChild(birthDate);
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const online = useOnline();
  const revalidate = useRevalidatePatient();
  const doc = useVisitSummaryDoc(open ? visitUuid : undefined);
  const { header: base, retryGaps } = useRxHeader(patientUuid, patient, open);
  const clinicianUuid = doc.data?.clinician?.uuid;
  const records = useOrdererRecords(clinicianUuid ? [clinicianUuid] : [], open);
  const [course, setCourse] = useState('');
  // TASK-0042 #5: discharge only: the full list of medicines to take at home (active drug orders at discharge) and
  // the newest saved discharge summary of this visit (prefills the course once; Save to chart is an explicit tap)
  const isDischarge = Boolean(discharge);
  const home = useReviewMedicines(patientUuid, config?.orders?.careSettingUuid, config?.orders?.drugOrderTypeUuid, open && isDischarge);
  // TASK-0044 #6: how to take each home medicine, in the patient's words (same builder as "For the patient")
  const rx = useRxLines(patientUuid, open && isDischarge, popts.lang);
  const homePlain = useMemo(
    () => (rx.data ?? []).map((l) => `${rxNameParts(l).generic}: ${l.instruction}`),
    [rx.data],
  );
  // BUG-0545: the two reads are of the same orders: one of them is enough for the list; without both the paper says so
  const homeMeds = useMemo(() => (home.data ? home.data.map((m) => [m.name, m.line].filter(Boolean).join(' · ')) : homePlain), [home.data, homePlain]);
  const medGaps: PaperGaps = !isDischarge
    ? {}
    : {
        ...gapOf(home.data || !rx.data ? home : rx, 'medicines', 'medicinesSome'),
        ...(rx.data ? gapOf(rx, 'medicinesSome') : home.data?.length ? gapOf(rx, 'howToTake') : {}),
      };
  const partOpts: PatientPartOptions = { child, lang: popts.lang, ...(homePlain.length ? { homePlain } : {}) };
  const saved = useLatestDischarge(patientUuid, visitUuid, config?.visitNote, open && isDischarge);
  const prefilled = useRef(false);
  useEffect(() => {
    if (!open) {
      prefilled.current = false;
      return;
    }
    if (!prefilled.current && saved.data?.course) {
      prefilled.current = true;
      setCourse((c) => c || saved.data!.course);
    }
  }, [open, saved.data]);
  const [saving, setSaving] = useState(false);
  // BUG-0449: this note had no client uuid either: a second tap after a lost reply stored a second summary
  const [noteUuid, renewNote, noteIds] = useClientUuid(`${patientUuid}|${visitUuid}`);
  const outcome = useSaveOutcomeCopy();
  const [saveFailed, setSaveFailed] = useState<false | 'unknown' | 'failed'>(false);
  const [justSaved, setJustSaved] = useState<string | null>(null);
  const savedCourse = justSaved ?? saved.data?.course ?? '';
  const busy = useRef(false);
  // TASK-0051 part 2: typed hospital course not yet saved to the chart is not lost by X, scrim tap, drag-down, Escape
  // or system Back: they ask first ("Discard the hospital course?"), as a note does (BUG-0068). Printing saves nothing,
  // so printed-but-unsaved text still asks. A reload / tab close asks through the browser's own prompt.
  const unsaved = open && isDischarge && !saving && Boolean(course.trim()) && course.trim() !== savedCourse.trim();
  const [askDiscard, setAskDiscard] = useState(false);
  const leaveGuard = useLeaveGuard(unsaved, { onBack: () => setAskDiscard(true) });
  const requestClose = () => (unsaved ? setAskDiscard(true) : onClose());
  const keepEditing = () => {
    leaveGuard.stay();
    setAskDiscard(false);
  };
  const discardCourse = () => {
    setAskDiscard(false);
    setCourse('');
    leaveGuard.leave(onClose);
  };
  useEffect(() => {
    if (!open) {
      setAskDiscard(false);
    }
  }, [open]);
  const canSave = isDischarge && Boolean(visitUuid) && Boolean(config?.visitNote?.encounterTypeUuid) && online && !saving && Boolean(course.trim()) && course.trim() !== savedCourse.trim();
  const saveToChart = async () => {
    if (!canSave || !doc.data || !discharge || busy.current) {
      return;
    }
    busy.current = true;
    setSaving(true);
    setSaveFailed(false);
    try {
      await atSpot({ what: t('leftDischargeNote', 'Discharge summary'), record: `/patient/${encodeURIComponent(patientUuid)}/notes`, typed: course }, async (spot) => {
      const edited = noteIds.editedSinceFirstTry(course.trim());
      const res = await saveOnceAndRenew(renewNote, {
        uuid: noteUuid,
        post: () => saveDischargeNote({
          patientUuid,
          visitUuid: visitUuid!,
          cfg: config.visitNote,
          text: dischargeNoteText({
            course,
            homeMedicines: homeMeds,
            medicinesNote: gapLines(medGaps, {}, ['medicines', 'medicinesSome'])[0],
            diagnoses: doc.data.diagnoses.map((d) => d.name),
            admitted: discharge.admitted,
            discharged: discharge.discharged,
          }),
          locationUuid: session?.sessionLocation?.uuid,
          providerUuid: session?.currentProvider?.uuid,
          uuid: noteUuid,
          obsUuid: noteIds.child,
        }),
        verify: verifyEncounter,
        sameRecord: ownedBy(patientUuid),
      });
      if (!(res.outcome === 'already-saved' && edited)) {
        setJustSaved(course.trim());
      }
      saved.retry();
      revalidate(patientUuid, ALLERGIES_STAY);
      outcome.on(spot).announce(res.outcome, edited, t('vsDischargeSaved', 'Discharge summary saved to the chart.'));
      });
    } catch (e) {
      setSaveFailed(isNotConfirmed(e) ? 'unknown' : 'failed');
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  const appts = usePatientAppointments(open ? patientUuid : '');
  const next = (appts.data ?? [])
    .filter((a) => new Date(a.start).getTime() >= startOfTomorrow() && !/cancel/i.test(a.status))
    .sort((a, b) => a.start.localeCompare(b.start))[0];
  const header: RxHeader = useMemo(() => {
    const rec = clinicianUuid ? records.data?.[clinicianUuid] : undefined;
    const pr = doc.data?.clinician ? [{ ...(clinicianUuid ? { uuid: clinicianUuid } : {}), ...rec, name: rec?.name || doc.data.clinician.name, ...(clinicianUuid && !rec ? { notLoaded: true } : {}) }] : [];
    const me = base.prescriber?.name;
    return {
      ...base,
      prescribers: pr,
      ...(next ? { nextVisit: formatDisplayDate(next.start) } : {}),
      ...(me && me !== pr[0]?.name ? { printedBy: { name: me, date: base.date } } : {}),
    };
  }, [base, doc.data, records.data, clinicianUuid, next]);
  const { diagnoses: _own, ...baseGaps } = base.gaps ?? {}; // the diagnoses come with the visit itself
  const paper: RxHeader = {
    ...header,
    gaps: {
      ...baseGaps,
      ...(doc.data ? gapOf(doc, 'record') : {}),
      ...medGaps,
      ...(isDischarge && visitUuid && config?.visitNote?.encounterTypeUuid && !course.trim() ? gapOf(saved, 'course') : {}),
    },
  };
  const said = gapLines(gapsOnScreen(paper.gaps), pw, ['record', 'allergies', 'allergiesSome', 'course', 'medicines', 'medicinesSome', 'howToTake', 'nextVisit']).concat(regNoGapLine(header.prescribers, pw));
  const retryAll = () => {
    retryGaps();
    [home, rx, saved].forEach((r) => (isDischarge && r.error ? r.retry() : undefined));
    if (header.prescribers?.some((x) => x.notLoaded)) {
      records.retry();
    }
  };
  const ready = Boolean(doc.data) && doc.settled && !records.isLoading && (!isDischarge || (!home.isLoading && !rx.isLoading));
  const dis = discharge ? { ...discharge, homeMeds } : undefined;
  const print = () =>
    doc.data &&
    printHtml(
      visitSummaryHtml(doc.data, paper, w, {
        ...(dis ? { discharge: { ...dis, course } } : {}),
        patientWords: pw,
        print: popts,
        patient: partOpts,
      }),
    );
  // SEC[P2|PHI-IN-TRANSIT|SEC-1044]: "Share" hands the visit summary (diagnoses, results, medicines) to the phone's share sheet, chosen by the user; no audit entry. Same policy need as SEC-0960 before real PHI
  const share = async () => {
    if (!doc.data) {
      return;
    }
    const text = [`${discharge ? pw.dischargeTitle : pw.title} - ${header.patientName}`, allergyLine(paper, pw), ...patientLines(doc.data, paper, pw, dis, partOpts)].join('\n');
    const nav = navigator as Navigator & { share?: (d: { title?: string; text?: string }) => Promise<void> };
    try {
      if (typeof nav.share === 'function') {
        await nav.share({ title: w.title, text });
      } else {
        await navigator.clipboard.writeText(text);
        showToast(t('rxCopied', 'Copied. Paste it into a message to the patient.'));
      }
    } catch (e) {
      if ((e as { name?: string })?.name !== 'AbortError') {
        showToast(t('rxShareFailed', "Couldn't share. Use Print or save PDF instead."), 'warning');
      }
    }
  };
  const d = doc.data;
  return (
    <>
      <Sheet
        open={open}
        onClose={requestClose}
        routed={routed}
        full
        kicker={header.patientName}
        title={discharge ? w.dischargeTitle : w.title}
        footer={
          <>
            <Button onClick={share} disabled={!ready}>
              {t('rxShare', 'Share')}
            </Button>
            <Button variant="primary" onClick={print} disabled={!ready}>
              {t('rxPrint', 'Print or save PDF')}
            </Button>
          </>
        }
      >
        <div className={styles.rx} data-testid="visit-summary">
          {doc.error ? (
            <SectionError message={t('vsFailed', "The visit didn't load. Try again.")} onRetry={doc.retry} error={doc.error} />
          ) : !d || !doc.settled ? (
            <SkeletonList rows={3} label={t('vsLoading', 'Loading the visit')} />
          ) : (
            <>
              {ready && said.length ? <PaperGapNote lines={said} lang={popts.lang} onRetry={retryAll} /> : null}
              <PatientPrintControls value={popts} onChange={setPopts} />
              <Card className={styles.rxCard}>
                <p className={styles.rxName} lang={popts.lang}>
                  {pw.forYou}
                </p>
                <p className={kitStyles.small} lang={popts.lang} data-testid="vs-allergy-line">
                  {allergyLine({ ...paper, gaps: gapsOnScreen(paper.gaps) }, pw)}
                </p>
                {patientLines(d, header, pw, dis, partOpts).map((l) => (
                  <p key={l} className={styles.rxInstruction} lang={popts.lang} style={{ overflowWrap: 'anywhere', ...(popts.large ? { fontSize: '1.25em' } : {}) }}>
                    {l}
                  </p>
                ))}
              </Card>
              {discharge ? (
                <div className={styles.t42aDischargeBox} data-testid="discharge-course">
                  <label className={kitStyles.small} style={{ display: 'grid', gap: 6 }}>
                    {w.course}
                    <textarea
                      value={course}
                      onChange={(e) => setCourse(e.target.value)}
                      rows={4}
                      className={styles.t41aCourse}
                      placeholder={t('vsCoursePh', 'What happened in hospital, treatment given, condition at discharge.')}
                    />
                  </label>
                  <p className={kitStyles.small} role="status">
                    {saved.data
                      ? t('vsDischargeSavedAt', 'Saved to the chart {{when}}.', { when: formatClinicalDateTime(saved.data.datetime, t), interpolation: { escapeValue: false } })
                      : saved.data === null
                        ? t('vsDischargeNotSaved', 'Not saved to the chart yet. Printing does not save it.')
                        : ''}
                  </p>
                  {saveFailed === 'unknown' ? <NotConfirmed safeAgain /> : null}
                  {saveFailed === 'failed' ? <p className={kitStyles.small} role="alert">{t('vsDischargeSaveFailed', 'Not saved. Check your connection and try again.')}</p> : null}
                  {!online ? <p className={kitStyles.small}>{t('vsDischargeOffline', 'Offline. Connect to save to the chart.')}</p> : null}
                  <Button variant="secondary" onClick={saveToChart} disabled={!canSave} data-testid="discharge-save">
                    {saving ? t('saving', 'Saving…') : t('vsDischargeSave', 'Save to chart')}
                  </Button>
                </div>
              ) : null}
              {discharge ? (
                <Card className={styles.rxCard}>
                  <p className={styles.rxName}>{w.homeMeds}</p>
                  {home.error ? (
                    <SectionError message={t('vsHomeMedsFailed', "Medicines didn't load. Try again.")} onRetry={home.retry} error={home.error} />
                  ) : !home.data ? (
                    <SkeletonList rows={2} label={t('vsHomeMedsLoading', 'Loading medicines')} />
                  ) : homeMeds.length ? (
                    <ul className={kitStyles.small} style={{ margin: 0, paddingLeft: 18 }} aria-label={w.homeMeds}>
                      {homeMeds.map((m) => (
                        <li key={m}>{m}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className={kitStyles.small}><NoneText>{t('vsHomeMedsNone', 'No active medicines. The patient goes home without medicines from this clinic.')}</NoneText></p>
                  )}
                </Card>
              ) : null}
              <Card className={styles.rxCard}>
                <p className={styles.rxName}>{w.forClinician}</p>
                <p className={kitStyles.small}>
                  <b>{w.diagnoses}:</b> {d.diagnoses.length ? d.diagnoses.map((x) => [x.name, x.primary ? w.primary : '', x.confirmed ? '' : w.provisional].filter(Boolean).join(', ')).join(' · ') : w.none}
                </p>
                <p className={kitStyles.small}>
                  <b>{w.vitals}:</b> {d.vitals.length ? d.vitals.map((v) => valueLine(v, w)).join(' · ') : w.none}
                </p>
                <p className={kitStyles.small} style={{ whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>
                  <b>{w.results}:</b> {d.results.length ? d.results.map((v) => valueLine(v, w)).join(' · ') : w.none}
                </p>
                {d.started.length ? (
                  <p className={kitStyles.small}>
                    <b>{w.started}:</b> {d.started.join(', ')}
                  </p>
                ) : null}
                {d.changed.length ? (
                  <p className={kitStyles.small}>
                    <b>{w.changed}:</b> {d.changed.join(', ')}
                  </p>
                ) : null}
                {d.stopped.length ? (
                  <p className={kitStyles.small}>
                    <b>{w.stopped}:</b> {d.stopped.join(', ')}
                  </p>
                ) : null}
                {d.tests.length ? (
                  <p className={kitStyles.small}>
                    <b>{w.testsOrdered}:</b> {d.tests.join(', ')}
                  </p>
                ) : null}
                {d.plan ? (
                  <p className={kitStyles.small} style={{ whiteSpace: 'pre-wrap' }}>
                    <b>{w.plan}:</b> {d.plan}
                  </p>
                ) : null}
                {header.prescribers?.[0]?.name ? (
                  <p className={kitStyles.small}>
                    <b>{w.clinician}:</b> {header.prescribers[0].name}
                    {header.prescribers[0].registration ? ` · ${w.regNo} ${header.prescribers[0].registration}` : ''}
                  </p>
                ) : null}
              </Card>
              {!d.diagnoses.length && !d.vitals.length && !d.results.length && !d.started.length && !d.tests.length ? (
                <EmptyNote>{t('vsEmpty', 'Little was recorded in this visit. The summary prints what there is.')}</EmptyNote>
              ) : null}
            </>
          )}
        </div>
      </Sheet>
      {/* outside the summary sheet: a portal still bubbles React events (Escape) to its React parent */}
      <Sheet
        open={askDiscard}
        onClose={keepEditing}
        title={t('vsDiscardCourseQ', 'Discard the hospital course?')}
        footer={
          <>
            <Button onClick={keepEditing}>{t('keepEditing', 'Keep editing')}</Button>
            <Button variant="danger" onClick={discardCourse} data-testid="discharge-discard">
              {t('discard', 'Discard')}
            </Button>
          </>
        }
      >
        <p className={kitStyles.small}>{t('vsDiscardCourseNote', 'The text you typed is not saved to the chart. Printing does not save it.')}</p>
      </Sheet>
    </>
  );
}

/** TASK-0044 #9: under 12 years (best guess, DEFERRED 2026-12-15): the visit paper is read by a parent. */
export function isYoungChild(birthDate: string | undefined, now: Date = new Date()): boolean {
  if (!birthDate || !dayjs(birthDate).isValid()) {
    return false;
  }
  return dayjs(now).diff(dayjs(birthDate), 'year') < 12;
}

/** Cross-lane entry (TASK-0041 Lane B "Finish visit", ward discharge): a button that opens the sheet. */
export function VisitSummaryButton({
  patientUuid,
  patient,
  visitUuid,
  discharge,
  label,
}: {
  patientUuid: string;
  patient?: BannerPatient;
  visitUuid: string;
  discharge?: { admitted: string; discharged: string };
  label?: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)} aria-haspopup="dialog">
        {label ?? (discharge ? t('vsDischargeTitle', 'Discharge summary') : t('vsPrintVisitSummary', 'Visit summary'))}
      </Button>
      <VisitSummarySheet open={open} onClose={() => setOpen(false)} patientUuid={patientUuid} patient={patient} visitUuid={visitUuid} discharge={discharge} />
    </>
  );
}
