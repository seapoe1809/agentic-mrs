/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useMemo } from 'react';
import useSWR from 'swr';
import { restBaseUrl, useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { openmrsFetch, useSession } from '../utils/server-text';
import { NOT_FOR_ROLE, httpStatus } from '../utils/errors';
import { readAllowed } from '../shell/button-privileges';
import type { SessionUserLike } from '../assistant/privileges';
import { type PagedResult, usePagedSWR } from './paging';
import { ackBase } from './results.resource';
import { type CriticalResultRow, useCriticalResultsToday } from './today.resource';

// TASK-0040: the shift's critical-result worklist = critical results NOBODY has acknowledged yet, across patients, for
// the current location (and its child locations), from the agenticmrsepisodes module
// (GET agenticmrs/criticalresult?unacknowledged=true&location=…&windowHours=…&totalCount=true; schema handoff in
// TASK-0040). The server decides what is critical (obs interpretation computed from the reference range) and what is
// acknowledged; the phone only groups rows (one per patient + test) and leaves out vital signs, which are confirmed when
// they are recorded and have no Acknowledge step in the chart (Results shows lab tests). An older server without the
// module (404) falls back to the FHIR scan of every lab result in the window (W-01), which cannot see acknowledgements.
// SEC[P2|AUTHZ|SEC-1071]: the cross-patient list is open to any user with "Get Observations" (no care-team / location scope on the server; the phone's location filter is a view filter only). Needs server-side scoping with the persona matrix before production

/** One row of the worklist: the newest unacknowledged critical value of one test of one patient. */
export interface CriticalWorkRow extends CriticalResultRow {
  /** Patient identifier from the server's "identifier - name" display. */
  patientId?: string;
  /** Unacknowledged critical values of this test in the window (1 = just this one). */
  count: number;
}

interface RawWorkRow {
  uuid: string;
  patient?: { uuid?: string; display?: string } | null;
  obs?: {
    uuid?: string;
    display?: string;
    concept?: { uuid?: string; display?: string } | null;
    value?: unknown;
    obsDatetime?: string;
  } | null;
  interpretation?: string | null;
}

/** Module interpretation (core Obs.Interpretation) -> the FHIR code the phone's flag words use. */
const INTERP: Record<string, string> = {
  CRITICALLY_HIGH: 'HH',
  CRITICALLY_LOW: 'LL',
  CRITICALLY_ABNORMAL: 'AA',
};

/** "10007A2 - Test Scenario-Triage" -> id + name. */
export function splitPatientDisplay(display: string | undefined): { id?: string; name: string } {
  const d = (display ?? '').trim();
  const i = d.indexOf(' - ');
  return i > 0 ? { id: d.slice(0, i), name: d.slice(i + 3) } : { name: d };
}

function valueText(v: unknown): string {
  if (v === null || v === undefined) {
    return '';
  }
  if (typeof v === 'object') {
    const o = v as { display?: string; name?: { display?: string } };
    return o.display ?? o.name?.display ?? '';
  }
  return String(v);
}

/**
 * Module rows -> one row per patient + test (newest first). `exclude` = concept uuids left out (vital signs).
 * `names` = knowledgebase short lab names; `units` = concept uuid -> unit (looked up once per test).
 */
export function mapWorklist(
  raw: Array<RawWorkRow>,
  exclude: ReadonlySet<string>,
  names?: Record<string, string>,
  units?: Record<string, string>,
): Array<CriticalWorkRow> {
  const groups = new Map<string, CriticalWorkRow>();
  const sorted = [...raw].sort((a, b) => (b.obs?.obsDatetime ?? '').localeCompare(a.obs?.obsDatetime ?? ''));
  for (const r of sorted) {
    const concept = r.obs?.concept?.uuid ?? '';
    const patientUuid = r.patient?.uuid ?? '';
    if (!patientUuid || (concept && exclude.has(concept))) {
      continue;
    }
    const key = `${patientUuid}|${concept || r.obs?.concept?.display || r.uuid}`;
    const have = groups.get(key);
    if (have) {
      have.count += 1;
      continue;
    }
    const who = splitPatientDisplay(r.patient?.display ?? undefined);
    const code = INTERP[(r.interpretation ?? '').toUpperCase()] ?? 'AA';
    groups.set(key, {
      id: r.obs?.uuid ?? r.uuid,
      name: (concept && names?.[concept]) || r.obs?.concept?.display || '',
      value: valueText(r.obs?.value),
      ...(concept && units?.[concept] ? { unit: units[concept] } : {}),
      interpretationCode: code,
      ...(r.obs?.obsDatetime ? { effective: r.obs.obsDatetime } : {}),
      ...(concept ? { conceptUuid: concept } : {}),
      patientUuid,
      patientName: who.name,
      ...(who.id ? { patientId: who.id } : {}),
      count: 1,
    });
  }
  return Array.from(groups.values());
}

/** Units of the tests on the list (the module row has the value only): one concept read per test, cached. */
function useConceptUnits(conceptUuids: Array<string>): Record<string, string> | undefined {
  const key = Array.from(new Set(conceptUuids.filter(Boolean))).sort().join(',');
  const { data } = useSWR<Record<string, string>>(key ? `amrs-concept-units:${key}` : null, async () => {
    const out: Record<string, string> = {};
    await Promise.all(
      key.split(',').map(async (u) => {
        try {
          const r = await openmrsFetch<{ units?: string | null }>(
            `${restBaseUrl}/concept/${encodeURIComponent(u)}?v=custom:(uuid,units)`,
          );
          if (r?.data?.units) {
            out[u] = r.data.units;
          }
        } catch {
          // the value is shown without a unit rather than not at all
        }
      }),
    );
    return out;
  });
  return data;
}

export interface WorklistResult extends PagedResult<Array<CriticalWorkRow>> {
  /** 'ack' = the module's unacknowledged list; 'scan' = FHIR fallback (no acknowledgements known). */
  source: 'ack' | 'scan' | undefined;
}

/**
 * TASK-0042 #10: `category=laboratory` (module 1.2.1, TASK-0043) makes the server leave out vital signs and BMI, so they no
 * longer use the page budget. Module 1.2.0 ignores the parameter (the client-side vitals filter stays as the fallback);
 * a server that refuses it (400) is asked again without it.
 */
export function criticalWorklistUrl(base: string, hours: number, location?: string, labOnly = true): string {
  return (
    `${base}/criticalresult?unacknowledged=true&windowHours=${hours}&limit=100&totalCount=true&v=default` +
    (labOnly ? '&category=laboratory' : '') +
    (location ? `&location=${encodeURIComponent(location)}` : '')
  );
}

/**
 * Unacknowledged critical results across patients (Today tile, Tasks list, row flags). `location` = the session
 * location (and its children) or undefined for every location.
 */
export function useCriticalWorklist({ location }: { location?: string } = {}): WorklistResult {
  const config = useConfig<AgenticConfig>();
  const hours = config?.lab?.criticalWindowHours ?? 72;
  const maxPages = config?.paging?.criticalResultsMaxPages ?? 50;
  const base = ackBase(config?.criticalAck?.path);
  const exclude = useMemo(() => new Set(Object.values(config?.vitals ?? {}).filter(Boolean) as Array<string>), [config?.vitals]);
  // BUG-0227: a session without Get Observations does not ask (403 every time, on Today and Tasks); the result says
  // "refused for this role" (NOT_FOR_ROLE): "Not available for your role.", never "didn't load"
  const allowed = readAllowed(useSession()?.user as SessionUserLike | undefined, 'results.critical');
  const labOnly = usePagedSWR<RawWorkRow, Array<RawWorkRow>>(allowed ? criticalWorklistUrl(base, hours, location) : null, 'rest', maxPages, (items) => items);
  const refused = httpStatus(labOnly.error) === 400;
  const plain = usePagedSWR<RawWorkRow, Array<RawWorkRow>>(
    refused ? criticalWorklistUrl(base, hours, location, false) : null,
    'rest',
    maxPages,
    (items) => items,
  );
  const served = refused ? plain : labOnly;
  const noModule = httpStatus(served.error) === 404;
  const scan = useCriticalResultsToday(
    config?.criticalInterpretationCodes ?? ['HH', 'LL', 'AA'],
    undefined,
    maxPages,
    hours,
    noModule,
  );
  const units = useConceptUnits((served.data ?? []).map((r) => r.obs?.concept?.uuid ?? ''));
  const names = config?.labDisplayNames;
  const rows = useMemo(
    () => (served.data ? mapWorklist(served.data, exclude, names, units) : undefined),
    [served.data, exclude, names, units],
  );
  if (noModule) {
    return {
      ...scan,
      data: scan.data?.map((o) => ({ ...o, count: 1, name: (o.conceptUuid && names?.[o.conceptUuid]) || o.name })),
      source: scan.data ? 'scan' : undefined,
    };
  }
  if (!allowed) {
    return { ...served, data: undefined, error: NOT_FOR_ROLE, source: undefined };
  }
  return { ...served, data: rows, source: rows ? 'ack' : undefined };
}
