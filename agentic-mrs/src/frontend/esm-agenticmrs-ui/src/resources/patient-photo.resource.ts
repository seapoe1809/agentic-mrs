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

// Patient photo (TASK-0029): the O3 convention, so the desktop banner shows the same photo. The photo is a complex obs
// of the "Patient Identification Photo" concept (O3 default 736e8771-…, config patientPhoto.conceptUuid), created the
// way @openmrs/esm-patient-registration-app does it: POST /obs multipart {patient, file, json:{person, concept,
// groupMembers, obsDatetime}}; read the newest with GET /obs?patient=&concept= (as esm-styleguide usePatientPhoto) and
// GET /obs/{uuid}/value for the bytes. Verified live 2026-12-06 on a Synthea patient (created, read back, voided).

export interface PatientPhoto {
  obsUuid: string;
  /** Same-origin URL of the image (the session cookie authorises it). */
  src: string;
  dateTime?: string;
}

interface RawPhotoObs {
  uuid: string;
  obsDatetime?: string;
  voided?: boolean;
}

export const photoValueUrl = (obsUuid: string) =>
  `${window.openmrsBase ?? '/openmrs'}${restBaseUrl}/obs/${obsUuid}/value`.replace(/\/{2,}/g, '/');

export function mapPhoto(raw: { results?: Array<RawPhotoObs> } | undefined): PatientPhoto | null {
  const newest = (raw?.results ?? [])
    .filter((o) => !o.voided)
    .sort((a, b) => (b.obsDatetime ?? '').localeCompare(a.obsDatetime ?? ''))[0];
  return newest ? { obsUuid: newest.uuid, src: photoValueUrl(newest.uuid), dateTime: newest.obsDatetime } : null;
}

export const patientPhotoUrl = (patientUuid: string, conceptUuid: string) =>
  `${restBaseUrl}/obs?patient=${patientUuid}&concept=${conceptUuid}&v=custom:(uuid,obsDatetime,voided)`;

// SEC[P2|PHI-ACCESS|SEC-0729]: the patient photo is a facial image (biometric-grade PHI) shown to every phone user who can open the chart and fetched by URL with the session cookie; no persona restriction, no view audit, and the browser may cache the image — restrict per persona and set no-store before production
export function usePatientPhoto(patientUuid: string, conceptUuid: string | undefined) {
  return useTrackedSWR<{ results?: Array<RawPhotoObs> }, PatientPhoto | null>(
    patientUuid && conceptUuid ? patientPhotoUrl(patientUuid, conceptUuid) : null,
    mapPhoto,
  );
}

export interface PhotoRules {
  maxBytes: number;
  mimeTypes: Array<string>;
}

export type PhotoProblem = 'type' | 'size' | 'empty';

export function checkPhoto(file: { type: string; size: number } | null, rules: PhotoRules): PhotoProblem | null {
  if (!file || file.size === 0) {
    return 'empty';
  }
  if (!rules.mimeTypes.includes(file.type)) {
    return 'type';
  }
  return file.size > rules.maxBytes ? 'size' : null;
}

/** "YYYY-MM-DDTHH:mm:ss.SSS+0000", the date format the REST obs resource accepts. */
export const restDateTime = (d: Date) => d.toISOString().replace('Z', '+0000');

/**
 * ONE multipart POST /obs. Called only from the "Save photo" tap. A new photo is a new obs; the newest one is shown and
 * older ones stay in the record (as on desktop). The caller revalidates (useRevalidatePatient, BUG-0001).
 */
// SEC[P2|PHI-AT-REST|SEC-0730]: patient photos are stored as complex obs files on the server file system (no encryption at rest, no malware scan) and the camera app may keep a copy in the phone gallery; review storage and retention with SEC-0472 before production
// SEC[P3|PHI-AT-REST|SEC-1272]: TASK-0052 same-uuid retry of this multipart complex obs: core's complex-obs handler writes the image file before the obs row is flushed, so a retry rejected as duplicate uuid most likely leaves an orphan photo file in the complex_obs directory with no obs, no void and no retention (unverified, not probed live); the uuid is now wired (TASK-0052 phase 2, summary photo), so add an orphan-file sweep / write-after-insert to the SEC-0730 storage review before production (attachments retry by look-before-resend, no second file)
export async function uploadPatientPhoto(args: {
  patientUuid: string;
  conceptUuid: string;
  file: Blob & { name?: string; type: string };
  now?: Date;
  signal?: AbortSignal;
  /** TASK-0052: client uuid, inside the json part (ADR 0014). */
  uuid?: string;
}) {
  const form = new FormData();
  form.append('patient', args.patientUuid);
  const ext = args.file.type === 'image/png' ? 'png' : 'jpg';
  form.append('file', args.file, `patient-photo.${ext}`);
  form.append(
    'json',
    JSON.stringify({
      ...(args.uuid ? { uuid: args.uuid } : {}),
      person: args.patientUuid,
      concept: args.conceptUuid,
      groupMembers: [],
      obsDatetime: restDateTime(args.now ?? new Date()),
    }),
  );
  const res = await openmrsFetch<{ uuid: string }>(`${restBaseUrl}/obs`, { method: 'POST', body: form, signal: args.signal });
  return res.data;
}
