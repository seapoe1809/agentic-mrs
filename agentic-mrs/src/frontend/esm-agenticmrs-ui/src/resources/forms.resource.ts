/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { restBaseUrl } from '@openmrs/esm-framework';
import { useTrackedSWR } from './use-tracked-swr';
import { type SessionUserLike, userHasPrivileges } from '../assistant/privileges';

// Clinical forms (TASK-0026 P6; desktop @openmrs/esm-patient-forms-app "Clinical forms"). Existing REST only:
//   GET /form                          forms on the server (same custom rep and filter as the desktop list)
//   GET /encounter?patient=&fromdate=  the patient's recent encounters, for "last filled"
// Filling and saving are done by the server's own form engine (@openmrs/esm-form-engine-app, extension
// `react-form-engine-widget` in `form-widget-slot`), which reads the schema from /o3/forms/{uuid} and POSTs the
// encounter itself. The phone writes nothing here. Form content (questions, rules, validation) comes from the server.

export interface FormRow {
  uuid: string;
  name: string;
  version?: string;
  encounterType?: string;
  /** The patient's latest encounter for this form (ISO), within the "recent" window. */
  lastFilled?: string;
}

interface RestForm {
  uuid: string;
  name?: string;
  display?: string;
  version?: string;
  published?: boolean;
  retired?: boolean;
  encounterType?: { uuid?: string; name?: string; display?: string; editPrivilege?: { display?: string; name?: string } | null } | null;
  resources?: Array<{ name?: string; dataType?: string }>;
}

interface RestEncounter {
  uuid: string;
  encounterDatetime?: string;
  voided?: boolean;
  form?: { uuid?: string } | null;
}

export const FORM_REP =
  'custom:(uuid,name,display,version,published,retired,encounterType:(uuid,name,editPrivilege:(display)),resources:(name,dataType))';
export const formsUrl = () => `${restBaseUrl}/form?v=${FORM_REP}&limit=100`;
export const recentFormEncountersUrl = (patientUuid: string, fromIso: string) =>
  `${restBaseUrl}/encounter?patient=${patientUuid}&fromdate=${fromIso}&v=custom:(uuid,encounterDatetime,voided,form:(uuid))&limit=100`;

/** The engine renders O3 JSON schemas only (HTML Form Entry forms need the desktop). */
const JSON_SCHEMA = /AmpathJsonSchema/i;

/**
 * Same rules as the desktop list: published, not retired, not a component (name contains "component"),
 * and the user may edit the form's encounter type (its edit privilege, or System Developer). Plus: the form has an O3
 * JSON schema, because the phone has no HTML Form Entry. Alphabetical, as desktop's default order.
 */
export function mapForms(raw: { results?: Array<RestForm> } | undefined, user?: SessionUserLike | null): Array<FormRow> {
  return (raw?.results ?? [])
    .filter((f) => f.published && !f.retired && !/component/i.test(f.name ?? f.display ?? ''))
    .filter((f) => (f.resources ?? []).some((r) => JSON_SCHEMA.test(r.dataType ?? '')))
    .filter((f) => {
      const priv = f.encounterType?.editPrivilege?.display ?? f.encounterType?.editPrivilege?.name;
      return !priv || userHasPrivileges(user ?? undefined, [priv]);
    })
    .map((f) => ({
      uuid: f.uuid,
      name: f.name ?? f.display ?? '',
      version: f.version,
      encounterType: f.encounterType?.name ?? f.encounterType?.display,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** formUuid → latest encounterDatetime among the patient's (non-voided) encounters. */
export function lastFilledByForm(raw: { results?: Array<RestEncounter> } | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of raw?.results ?? []) {
    const f = e.form?.uuid;
    if (!f || e.voided || !e.encounterDatetime) {
      continue;
    }
    if (!out[f] || new Date(e.encounterDatetime) > new Date(out[f])) {
      out[f] = e.encounterDatetime;
    }
  }
  return out;
}

export function withLastFilled(forms: Array<FormRow>, last: Record<string, string> | undefined): Array<FormRow> {
  return forms.map((f) => (last?.[f.uuid] ? { ...f, lastFilled: last[f.uuid] } : f));
}

// SEC[P3|AUTHZ|SEC-0492]: the form list hides forms whose encounter type edit privilege the cached session lacks (desktop does the same); this is display only — the encounter POST is checked by the server. Review with the persona matrix (BUG-0012) before production
export function useForms(user: SessionUserLike | null | undefined) {
  return useTrackedSWR<{ results?: Array<RestForm> }, Array<FormRow>>(formsUrl(), (raw) => mapForms(raw, user));
}

export function useRecentFormEncounters(patientUuid: string, days: number, now: Date = new Date()) {
  const from = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  return useTrackedSWR<{ results?: Array<RestEncounter> }, Record<string, string>>(
    patientUuid ? recentFormEncountersUrl(patientUuid, from) : null,
    lastFilledByForm,
  );
}
