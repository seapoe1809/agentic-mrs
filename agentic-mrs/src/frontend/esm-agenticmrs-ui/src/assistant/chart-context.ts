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
import { useTrackedSWR } from '../resources/use-tracked-swr';
import type { AssistChart } from './contract';

/**
 * TASK-0037 chart agent: the chart summary the phone sends with /v1/assist while a chart is open (context.chart).
 * Read by the PHONE through the normal FHIR/REST calls with the user's own session (the gateway never reads the chart,
 * ADR 0006). The gateway answers look-ups ("last potassium?") from it, binds "renew the metformin" to the active order,
 * and flags drug orders against the allergies. A list that has not loaded is left out (unknown); [] = none recorded.
 */
// SEC[P2|PHI-IN-TRANSIT|SEC-0903]: while the chart assistant is open, a summary of THIS chart (allergies, active medicines with order ids, recent lab values, latest vitals, problems, episode, visit, patient name/age/sex) is sent to ai-gateway with each message — same channel as SEC-0130 (plain HTTP in dev, SEC-0003); the gateway passes only names (no values) to the model, but with the claude-code engine those names leave the host (SEC-0902). Needs TLS + the data-flow review before real PHI
const LAB_LOOKBACK = 40;

const FLAG: Record<string, string> = { H: 'high', HH: 'critical high', HU: 'high', L: 'low', LL: 'critical low', LU: 'low', A: 'abnormal', AA: 'critical', N: 'normal' };

const day = (iso?: string) => (iso ? iso.slice(0, 10) : undefined);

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
}): AssistChart {
  const out: AssistChart = { patient: { ...(args.name ? { name: args.name } : {}), ...(args.age !== undefined ? { age: args.age } : {}), ...(args.sex ? { sex: args.sex } : {}) } };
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
    out.labs = args.labs.slice(0, LAB_LOOKBACK).map((o) => ({
      test: o.name,
      value: o.value,
      ...(o.unit ? { unit: o.unit } : {}),
      ...(o.interpretationCode ? { flag: FLAG[o.interpretationCode] ?? o.interpretationText ?? o.interpretationCode } : {}),
      ...(day(o.effective) ? { date: day(o.effective) } : {}),
    }));
  }
  if (args.vitals) {
    const l = args.vitals.latest;
    const rows: AssistChart['vitals'] = [];
    if (l.systolicBloodPressure && l.diastolicBloodPressure) {
      rows.push({ name: 'BP', value: `${l.systolicBloodPressure.value}/${l.diastolicBloodPressure.value}`, unit: 'mmHg', date: day(l.systolicBloodPressure.effective) });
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
        rows.push({ name: label, value: o.value, ...(o.unit ? { unit: o.unit } : {}), ...(day(o.effective) ? { date: day(o.effective) } : {}) });
      }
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
    out.visit = args.visit ? { type: args.visit.type, ...(day(args.visit.started) ? { since: day(args.visit.started) } : {}) } : null;
  }
  return out;
}

/** Recent lab results (FHIR, newest first): same query shape as the summary's critical-results check. */
function useRecentLabs(patientUuid: string) {
  return useTrackedSWR<Bundle<FhirObservation>, Array<ObservationItem>>(
    patientUuid ? `${fhirBaseUrl}/Observation?patient=${patientUuid}&category=laboratory&_sort=-date&_count=${LAB_LOOKBACK}&_summary=data` : null,
    (bundle) => entries(bundle).map(mapObservation),
  );
}

/** The chart summary for the open chart; '' (no chart, or the sheet closed) loads nothing. */
export function useAssistChart(patientUuid: string, patient?: { name?: string; birthDate?: string; gender?: string }): AssistChart | undefined {
  const config = useConfig<AgenticConfig>();
  const allergies = useAllergies(patientUuid);
  const allergyStatus = useAllergyStatus(patientUuid);
  const meds = useActiveMedications(patientUuid, config?.highAlertMedicationConceptUuids ?? [], config?.paging?.listMaxPages);
  const labs = useRecentLabs(patientUuid);
  const vitals = useLatestVitals(patientUuid, config?.vitals ?? ({} as AgenticConfig['vitals']));
  const conditions = useConditions(patientUuid);
  const episodes = useEpisodes(patientUuid, config?.patientChart ?? {});
  const visit = useActiveVisit(patientUuid);
  const age = useMemo(() => {
    const b = patient?.birthDate ? new Date(patient.birthDate) : undefined;
    if (!b || Number.isNaN(b.getTime())) {
      return undefined;
    }
    const now = new Date();
    let a = now.getUTCFullYear() - b.getUTCFullYear();
    if (now.getUTCMonth() < b.getUTCMonth() || (now.getUTCMonth() === b.getUTCMonth() && now.getUTCDate() < b.getUTCDate())) {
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
          })
        : undefined,
    [patientUuid, patient?.name, patient?.gender, age, allergies.data, allergyStatus.data, meds.data, labs.data, vitals.data, conditions.data, episodes.data, visit.data],
  );
}
