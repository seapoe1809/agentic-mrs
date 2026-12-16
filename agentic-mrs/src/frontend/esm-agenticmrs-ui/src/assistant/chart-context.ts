/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useMemo } from 'react';
import { fhirBaseUrl, useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { type Bundle, type FhirObservation, entries } from '../resources/fhir-types';
import {
  type ActiveVisit,
  type AllergyItem,
  type ConditionSummary,
  type MedicationSummary,
  type ObservationItem,
  type VitalsSummary,
  mapObservation,
  useActiveMedications,
  useActiveVisit,
  useAllergies,
  useConditions,
  useLatestVitals,
} from '../resources/patient-summary.resource';
import { type AllergyStatus, useAllergyStatus } from '../resources/allergies.resource';
import { type Episode, useEpisodes } from '../resources/episodes.resource';
import { usePatientQueueEntries } from '../resources/queue.resource';
import { type ImmunizationItem, useImmunizations } from '../resources/immunizations.resource';
import type { QueueEntryRow } from '../resources/today.resource';
import { useTrackedSWR } from '../resources/use-tracked-swr';
import type { AssistChart } from './contract';
import { type PatientStay, bedOfPatient, usePatientStay, useWardBeds } from '../resources/ward.resource';
import { type ChartChanges, useChartChanges } from './chart-changes';
import { displayUnit } from '../utils/units';
import { growthApplies, useGrowthTables } from '../chart/growth.component';
import { type GrowthLine, growthLines } from './chart-growth';

/**
 * TASK-0037 chart agent: the chart summary the phone sends with /v1/assist while a chart is open (context.chart).
 * Read by the PHONE through the normal FHIR/REST calls with the user's own session (the gateway never reads the chart,
 * ADR 0006). The gateway answers look-ups ("last potassium?") from it, binds "renew the metformin" to the active order,
 * and flags drug orders against the allergies. A list that has not loaded is left out (unknown); [] = none recorded.
 */
// SEC[P2|PHI-IN-TRANSIT|SEC-0903]: while the chart assistant is open, a summary of THIS chart (allergies, active medicines with order ids, recent lab values, latest vitals, problems, episode, visit, what changed since the last visit (result values, note visit types, order names, dates), patient name/age/sex) is sent to ai-gateway with each message — same channel as SEC-0130 (plain HTTP in dev, SEC-0003); the gateway passes only names (no values) to the model, but with the claude-code engine those names leave the host (SEC-0902). Needs TLS + the data-flow review before real PHI
const LAB_LOOKBACK = 40;

const FLAG: Record<string, string> = {
  H: 'high',
  HH: 'critical high',
  HU: 'high',
  L: 'low',
  LL: 'critical low',
  LU: 'low',
  A: 'abnormal',
  AA: 'critical',
  N: 'normal',
};

const day = (iso?: string) => (iso ? iso.slice(0, 10) : undefined);

/** TASK-0038 #6: rows per list in context.chart.changes (the gateway names 6 and says "and more" past that). */
export const CHANGES_ROWS = 8;
/**
 * The whole chart summary stays well under the gateway's 16 KB request body (server.py MAX_BODY), leaving room for the
 * message. Over it, changes fall back to counts.
 */
export const CHART_BUDGET = 12 * 1024;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * TASK-0038 #6: "what changed since the last visit" for the gateway, from the same lists and window as the phone's own
 * answer (chart-changes.ts). Short rows (name, value, date; note = its visit type only, never its text); a list whose
 * count is only a floor (server has more) or `countsOnly` goes as counts. A list that did not load is left out.
 */
export function changesForGateway(ch: ChartChanges, countsOnly = false): NonNullable<AssistChart['changes']> {
  const out: NonNullable<AssistChart['changes']> = { since: ch.since, byVisit: ch.byVisit };
  const rows = ch.rows ?? {};
  if (ch.results) {
    out.results =
      countsOnly || ch.results.more || !rows.results
        ? { count: ch.results.count, flagged: ch.results.flagged, ...(ch.results.more ? { more: true } : {}) }
        : rows.results.slice(0, CHANGES_ROWS).map((o) => ({
            test: clip(o.name, 60),
            value: clip(String(o.value), 40),
            ...(o.unit ? { unit: o.unit } : {}),
            ...(o.interpretationCode
              ? { flag: FLAG[o.interpretationCode] ?? o.interpretationText ?? o.interpretationCode }
              : {}),
            ...(day(o.effective) ? { date: day(o.effective) } : {}),
          }));
  }
  if (ch.notes) {
    out.notes =
      countsOnly || !rows.notes
        ? { count: ch.notes.count }
        : rows.notes
            .slice(0, CHANGES_ROWS)
            .map((n) => ({
              title: clip(n.visitType ? `${n.visitType} note` : 'Visit note', 60),
              ...(day(n.datetime) ? { date: day(n.datetime) } : {}),
            }));
  }
  if (ch.orders) {
    out.orders =
      countsOnly || !rows.orders
        ? { count: ch.orders.count }
        : rows.orders
            .slice(0, CHANGES_ROWS)
            .map((o) => ({ name: clip(o.name, 60), ...(day(o.activated) ? { date: day(o.activated) } : {}) }));
  }
  return out;
}

export function buildAssistChart(args: {
  name?: string;
  age?: number;
  sex?: string;
  allergies?: Array<AllergyItem>;
  allergyStatus?: AllergyStatus;
  medications?: MedicationSummary;
  labs?: Array<ObservationItem>;
  vitals?: VitalsSummary;
  conditions?: ConditionSummary;
  episodes?: Array<Episode>;
  visit?: ActiveVisit | null;
  changes?: ChartChanges;
  /** TASK-0039 #12/#13: short lab names (knowledgebase) by concept uuid. */
  labNames?: Record<string, string>;
  /** TASK-0039 #13: a child's WHO growth lines; sent as vitals rows so the gateway's look-ups see them. */
  growth?: Array<GrowthLine>;
  /** TASK-0040: the patient's open queue entries (undefined = not loaded; [] = not queued). */
  queue?: Array<QueueEntryRow>;
  /** TASK-0040: vaccine doses on record (undefined = not loaded). */
  immunizations?: Array<ImmunizationItem>;
  /** TASK-0042 #3: the current stay (undefined = not loaded; null = not admitted) and its bed number. */
  stay?: PatientStay | null;
  bed?: string;
}): AssistChart {
  const out: AssistChart = {
    patient: {
      ...(args.name ? { name: args.name } : {}),
      ...(args.age !== undefined ? { age: args.age } : {}),
      ...(args.sex ? { sex: args.sex } : {}),
    },
  };
  if (args.allergies) {
    out.allergies = args.allergies.slice(0, 30).map((a) => ({
      allergen: a.allergen,
      ...(a.severity !== 'unknown' ? { severity: a.severity } : {}),
      ...(a.reactions.length ? { reactions: a.reactions.slice(0, 6) } : {}),
    }));
  }
  if (args.allergyStatus) {
    out.allergyStatus = args.allergyStatus === 'list' ? 'recorded' : args.allergyStatus;
  }
  if (args.medications) {
    out.medications = args.medications.active.slice(0, 30).map((m) => ({
      name: m.name,
      ...(m.dose ? { dose: m.dose } : {}),
      ...(m.route ? { route: m.route } : {}),
      ...(m.frequency ? { frequency: m.frequency } : {}),
      id: m.id, // the active order (FHIR MedicationRequest id = order uuid): "renew the metformin" opens THIS order
    }));
  }
  if (args.labs) {
    // TASK-0039 #13: names and units as the screen shows them ("HbA1c", "µmol/L"), so replies use them too
    out.labs = args.labs.slice(0, LAB_LOOKBACK).map((o) => ({
      test: (o.conceptUuid && args.labNames?.[o.conceptUuid]) || o.name,
      value: o.value,
      ...(o.unit ? { unit: displayUnit(o.unit) } : {}),
      ...(o.interpretationCode
        ? { flag: FLAG[o.interpretationCode] ?? o.interpretationText ?? o.interpretationCode }
        : {}),
      ...(day(o.effective) ? { date: day(o.effective) } : {}),
    }));
  }
  if (args.vitals) {
    const l = args.vitals.latest;
    const rows: AssistChart['vitals'] = [];
    if (l.systolicBloodPressure && l.diastolicBloodPressure) {
      rows.push({
        name: 'BP',
        value: `${l.systolicBloodPressure.value}/${l.diastolicBloodPressure.value}`,
        unit: 'mmHg',
        date: day(l.systolicBloodPressure.effective),
      });
    }
    const named: Array<[keyof typeof l, string]> = [
      ['pulse', 'Pulse'],
      ['temperature', 'Temperature'],
      ['respiratoryRate', 'Respiratory rate'],
      ['oxygenSaturation', 'SpO2'],
      ['weight', 'Weight'],
      ['height', 'Height'],
      ['bmi', 'BMI'],
    ];
    for (const [k, label] of named) {
      const o = l[k];
      if (o) {
        rows.push({
          name: label,
          value: o.value,
          ...(o.unit ? { unit: o.unit } : {}),
          ...(day(o.effective) ? { date: day(o.effective) } : {}),
        });
      }
    }
    for (const g of args.growth ?? []) {
      rows.push({
        name: g.measure,
        value: `centile ${g.centile}, z ${g.z}${g.flag ? `, ${g.flag}` : ''}`,
        ...(g.date ? { date: g.date } : {}),
      });
    }
    out.vitals = rows;
  }
  if (args.conditions) {
    out.conditions = args.conditions.active.slice(0, 30).map((c) => c.name);
  }
  if (args.episodes) {
    const open = args.episodes.find((e) => e.open);
    out.episode = open ? { title: open.title ?? 'Episode', since: open.start } : null;
  }
  if (args.visit !== undefined) {
    out.visit = args.visit
      ? { type: args.visit.type, ...(day(args.visit.started) ? { since: day(args.visit.started) } : {}) }
      : null;
  }
  // SEC[P3|PHI-IN-TRANSIT|SEC-1184]: TASK-0042 adds ward, bed, admission date, day of stay and open transfer/discharge request to the chart context sent to ai-gateway (extends SEC-0903; not listed there). Since TASK-0045 the gateway allow-list (chart_agent.normalise_chart) drops the whole `inpatient` block, so it never reaches the model or the log (verified 2026-12-15); residual = quasi-identifiers sent phone -> gateway for no use (data minimisation). Stop sending it, or tag the gateway and update SEC-0902/0903 if a later task forwards any field to the model
  if (args.stay !== undefined) {
    // TASK-0042 #3: ward, bed, admission date, day of stay, open transfer/discharge request (words only)
    const s = args.stay;
    out.inpatient = s
      ? {
          ...(s.wardName ? { ward: clip(s.wardName, 60) } : {}),
          ...(args.bed ? { bed: clip(args.bed, 20) } : {}),
          ...(day(s.admitted ?? s.since) ? { since: day(s.admitted ?? s.since) } : {}),
          ...(s.day ? { day: s.day } : {}),
          ...(s.request?.type ? { request: s.request.type === 'TRANSFER' ? `transfer to ${s.request.to ?? 'another ward'}` : s.request.type.toLowerCase() } : {}),
        }
      : null;
  }
  if (args.queue) {
    // TASK-0040: newest open entry (a patient is normally in one queue; the newest is where they are now)
    const q = [...args.queue].sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''))[0];
    out.queue = q
      ? {
          ...(q.queue ? { queue: clip(q.queue, 60) } : {}),
          ...(q.status ? { status: clip(q.status, 40) } : {}),
          ...(q.priority ? { priority: clip(q.priority, 40) } : {}),
          ...(day(q.startedAt) ? { since: day(q.startedAt) } : {}),
        }
      : null;
  }
  if (args.immunizations) {
    out.immunizations = args.immunizations.slice(0, 40).map((i) => ({
      vaccine: clip(i.vaccine, 60),
      ...(day(i.date) ? { date: day(i.date) } : {}),
      ...(i.dose ? { dose: i.dose } : {}),
    }));
  }
  if (args.changes) {
    out.changes = changesForGateway(args.changes);
    if (JSON.stringify(out).length > CHART_BUDGET) {
      out.changes = changesForGateway(args.changes, true);
    }
  }
  return out;
}

/** Recent lab results (FHIR, newest first): same query shape as the summary's critical-results check. */
export function useRecentLabs(patientUuid: string) {
  return useTrackedSWR<Bundle<FhirObservation>, Array<ObservationItem>>(
    patientUuid
      ? `${fhirBaseUrl}/Observation?patient=${patientUuid}&category=laboratory&_sort=-date&_count=${LAB_LOOKBACK}&_summary=data`
      : null,
    (bundle) => entries(bundle).map(mapObservation),
  );
}

/** The chart summary for the open chart; '' (no chart, or the sheet closed) loads nothing. */
export function useAssistChart(
  patientUuid: string,
  patient?: { name?: string; birthDate?: string; gender?: string },
): AssistChart | undefined {
  const config = useConfig<AgenticConfig>();
  const allergies = useAllergies(patientUuid);
  const allergyStatus = useAllergyStatus(patientUuid);
  const meds = useActiveMedications(
    patientUuid,
    config?.highAlertMedicationConceptUuids ?? [],
    config?.paging?.listMaxPages,
  );
  const labs = useRecentLabs(patientUuid);
  const vitals = useLatestVitals(patientUuid, config?.vitals ?? ({} as AgenticConfig['vitals']));
  const conditions = useConditions(patientUuid);
  const episodes = useEpisodes(patientUuid, config?.patientChart ?? {});
  const visit = useActiveVisit(patientUuid);
  // TASK-0040: queue state (same SWR key as the summary's queue chip: no extra fetch when the summary is open)
  const queue = usePatientQueueEntries(patientUuid);
  // TASK-0040: doses on record (same key as Immunizations / the summary section)
  const immunizations = useImmunizations(patientUuid);
  // TASK-0042 #3: same keys as the summary's Inpatient line (no extra fetch when the summary is open)
  const stay = usePatientStay(patientUuid);
  const stayBeds = useWardBeds(stay.data?.wardUuid, Boolean(stay.data?.wardUuid));
  const bed = stay.data ? bedOfPatient(stayBeds.data, patientUuid)?.number : undefined;
  // TASK-0038 #6: same lists (and SWR keys) the sheet already loads for its own "what changed" answer: no extra fetch
  const changes = useChartChanges(patientUuid, Boolean(patientUuid));
  // TASK-0039 #13: WHO growth lines for children (tables load only for a child's chart)
  const child = Boolean(patientUuid) && growthApplies(patient);
  const tables = useGrowthTables(child);
  const growth = useMemo(
    () => (child ? growthLines(tables.data, patient, vitals.data) : []),
    [child, tables.data, patient?.birthDate, patient?.gender, vitals.data],
  );
  const age = useMemo(() => {
    const b = patient?.birthDate ? new Date(patient.birthDate) : undefined;
    if (!b || Number.isNaN(b.getTime())) {
      return undefined;
    }
    const now = new Date();
    let a = now.getUTCFullYear() - b.getUTCFullYear();
    if (
      now.getUTCMonth() < b.getUTCMonth() ||
      (now.getUTCMonth() === b.getUTCMonth() && now.getUTCDate() < b.getUTCDate())
    ) {
      a -= 1;
    }
    return a >= 0 && a <= 130 ? a : undefined;
  }, [patient?.birthDate]);
  return useMemo(
    () =>
      patientUuid
        ? buildAssistChart({
            name: patient?.name,
            age,
            sex: patient?.gender,
            allergies: allergies.data,
            allergyStatus: allergyStatus.data,
            medications: meds.data,
            labs: labs.data,
            vitals: vitals.data,
            conditions: conditions.data,
            episodes: episodes.data,
            visit: visit.data,
            changes,
            labNames: config?.labDisplayNames,
            growth,
            queue: queue.error ? undefined : queue.data,
            immunizations: immunizations.error ? undefined : immunizations.data,
            stay: stay.error ? undefined : stay.data,
            bed,
          })
        : undefined,
    [
      patientUuid,
      patient?.name,
      patient?.gender,
      age,
      allergies.data,
      allergyStatus.data,
      meds.data,
      labs.data,
      vitals.data,
      conditions.data,
      episodes.data,
      visit.data,
      changes,
      config?.labDisplayNames,
      growth,
      queue.data,
      queue.error,
      immunizations.data,
      immunizations.error,
      stay.data,
      stay.error,
      bed,
    ],
  );
}
