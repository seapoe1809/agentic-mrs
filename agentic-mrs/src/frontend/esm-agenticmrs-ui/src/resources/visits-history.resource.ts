/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCallback, useState } from 'react';
import { useCurrentSWRInfinite } from './list-currency';
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import { wsPath } from './paging';
import { useTrackedSWR } from './use-tracked-swr';

// Visit history (TASK-0026 P1, desktop "Visits" dashboard): a patient's visits, newest first, with their encounters,
// and one encounter's observations on tap. Read only. Existing REST resources: /visit, /encounter.

export interface EncounterRow {
  uuid: string;
  datetime: string;
  type: string;
  providers: Array<string>;
}

export interface VisitRow {
  uuid: string;
  type: string;
  start: string;
  stop?: string;
  location?: string;
  encounters: Array<EncounterRow>;
}

interface RestVisit {
  uuid: string;
  visitType?: { display?: string };
  startDatetime: string;
  stopDatetime?: string | null;
  location?: { display?: string } | null;
  encounters?: Array<{
    uuid: string;
    encounterDatetime: string;
    voided?: boolean;
    encounterType?: { display?: string };
    encounterProviders?: Array<{ provider?: { display?: string } }>;
  }>;
}

interface RestPage<T> {
  results: Array<T>;
  links?: Array<{ rel: string; uri: string }>;
}

export const VISIT_REP =
  'custom:(uuid,visitType:(display),startDatetime,stopDatetime,location:(display),encounters:(uuid,encounterDatetime,voided,encounterType:(display),encounterProviders:(provider:(display))))';

/** "1234 - Dr Name" -> "Dr Name" (REST provider display carries the identifier first). */
const providerName = (d?: string) => (d ?? '').replace(/^\S+\s-\s/, '').trim();

export function mapVisit(v: RestVisit): VisitRow {
  return {
    uuid: v.uuid,
    type: v.visitType?.display ?? '',
    start: v.startDatetime,
    stop: v.stopDatetime ?? undefined,
    location: v.location?.display,
    encounters: (v.encounters ?? [])
      .filter((e) => !e.voided)
      .map((e) => ({
        uuid: e.uuid,
        datetime: e.encounterDatetime,
        type: e.encounterType?.display ?? '',
        providers: (e.encounterProviders ?? []).map((p) => providerName(p.provider?.display)).filter(Boolean),
      }))
      .sort((a, b) => b.datetime.localeCompare(a.datetime)),
  };
}

export interface VisitPages {
  data: Array<VisitRow> | undefined;
  error: Error | undefined;
  isLoading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  loadMore: () => void;
  retry: () => void;
  savedAt?: Date;
  updating?: boolean;
}

/** Visits newest first (active first), one REST page at a time through links[rel=next]. */
export function usePatientVisits(patientUuid: string, pageSize = 10): VisitPages {
  const [savedAt, setSavedAt] = useState<Date | undefined>(undefined);
  const first = `${restBaseUrl}/visit?patient=${patientUuid}&includeInactive=true&limit=${pageSize}&v=${VISIT_REP}`;
  const { data, error, isLoading, isValidating, size, setSize, mutate, updating } = useCurrentSWRInfinite<RestPage<RestVisit>, Error>(
    (index, prev: RestPage<RestVisit> | null) => {
      if (!patientUuid) {
        return null;
      }
      if (index === 0) {
        return first;
      }
      const next = prev?.links?.find((l) => l.rel === 'next')?.uri;
      return next ? wsPath(next) : null;
    },
    (url: string) => openmrsFetch<RestPage<RestVisit>>(url).then((r) => r.data),
    // BUG-0077: the newest page is asked again on every revalidation (screen opened): a reading or visit saved on
    // another phone shows without a reload. Only "Show more" pages stay cached.
    { onSuccess: () => setSavedAt(new Date()), shouldRetryOnError: false, revalidateFirstPage: true },
  );
  const rows = data
    ?.flatMap((p) => p.results ?? [])
    .map(mapVisit)
    .sort((a, b) => Number(Boolean(a.stop)) - Number(Boolean(b.stop)) || b.start.localeCompare(a.start));
  const last = data?.[data.length - 1];
  const loadMore = useCallback(() => {
    setSize(size + 1);
  }, [setSize, size]);
  const retry = useCallback(() => {
    mutate();
  }, [mutate]);
  return {
    data: rows,
    error,
    isLoading: Boolean(patientUuid) && isLoading,
    loadingMore: isValidating && Boolean(data) && size > (data?.length ?? 0),
    hasMore: Boolean(last?.links?.some((l) => l.rel === 'next')),
    loadMore,
    retry,
    savedAt,
    updating,
  };
}

export interface ObsLine {
  uuid: string;
  name: string;
  value: string;
  members?: Array<{ name: string; value: string }>;
}

interface RestObs {
  uuid: string;
  voided?: boolean;
  concept?: { display?: string };
  display?: string;
  value?: unknown;
  groupMembers?: Array<{ concept?: { display?: string }; display?: string; value?: unknown }> | null;
}

/** The server's own display text ("Concept: value"); coded answers and dates come pre-formatted from the server. */
function valueOf(display: string | undefined, concept: string | undefined, value: unknown): string {
  if (display && concept && display.startsWith(`${concept}: `)) {
    return display.slice(concept.length + 2);
  }
  if (value && typeof value === 'object' && 'display' in (value as Record<string, unknown>)) {
    return String((value as { display?: string }).display ?? '');
  }
  return value === null || value === undefined ? '' : String(value);
}

export function mapEncounterObs(raw: { obs?: Array<RestObs> } | undefined): Array<ObsLine> {
  return (raw?.obs ?? [])
    .filter((o) => !o.voided)
    .map((o) => {
      const name = o.concept?.display ?? '';
      const members = o.groupMembers?.length
        ? o.groupMembers.map((m) => ({
            name: m.concept?.display ?? '',
            value: valueOf(m.display, m.concept?.display, m.value),
          }))
        : undefined;
      return { uuid: o.uuid, name, value: members ? '' : valueOf(o.display, name, o.value), members };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export const ENCOUNTER_OBS_REP =
  'custom:(uuid,obs:(uuid,voided,concept:(display),display,value,groupMembers:(concept:(display),display,value)))';

/** Observations of one encounter (loaded when the encounter is opened). */
export function useEncounterObs(encounterUuid: string | undefined) {
  return useTrackedSWR<{ obs?: Array<RestObs> }, Array<ObsLine>>(
    encounterUuid ? `${restBaseUrl}/encounter/${encounterUuid}?v=${ENCOUNTER_OBS_REP}` : null,
    mapEncounterObs,
  );
}
