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

// Patient attachments / scanned records (TASK-0023) through the O3 attachments module REST API, the same calls
// @openmrs/esm-attachments-app makes. Verified live on the dev server 2026-12-04 (synthetic patient 10000D5):
// POST /attachment multipart {fileCaption, patient, file} -> {uuid, comment, obsDatetime}; GET /attachment?patient=
// &includeEncounterless=true -> [{uuid, dateTime, filename, comment, bytesMimeType, bytesContentFamily}];
// GET /attachment/{uuid}/bytes -> the file. The server enforces attachments.allowedFileExtensions (jpeg,jpg,png,pdf),
// attachments.maxUploadFileSize (5 MB) and attachments.allowNoCaption=false; the phone checks the same first.

export interface AttachmentItem {
  uuid: string;
  dateTime?: string;
  filename?: string;
  caption: string;
  mimeType?: string;
  /** IMAGE | OTHER (PDF) */
  family?: string;
}

export interface AttachmentRules {
  maxBytes: number;
  mimeTypes: Array<string>;
}

export const ATTACHMENT_MIME_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf' };

interface RawAttachment {
  uuid: string;
  dateTime?: string;
  filename?: string;
  comment?: string;
  bytesMimeType?: string;
  bytesContentFamily?: string;
}

export function mapAttachments(raw: { results?: Array<RawAttachment> } | undefined): Array<AttachmentItem> {
  return (raw?.results ?? [])
    .map((a) => ({ uuid: a.uuid, dateTime: a.dateTime, filename: a.filename, caption: a.comment ?? '', mimeType: a.bytesMimeType, family: a.bytesContentFamily }))
    .sort((a, b) => (b.dateTime ?? '').localeCompare(a.dateTime ?? ''));
}

export const attachmentsUrl = (patientUuid: string) => `${restBaseUrl}/attachment?patient=${patientUuid}&includeEncounterless=true`;

/** Patient's attachments, newest first. The key contains the patient uuid, so useRevalidatePatient() refreshes it. */
export function useAttachments(patientUuid: string) {
  return useTrackedSWR<{ results?: Array<RawAttachment> }, Array<AttachmentItem>>(patientUuid ? attachmentsUrl(patientUuid) : null, mapAttachments);
}

/** Same-origin URL of the file (the session cookie authorises it; nothing is cached by the app). */
export const attachmentBytesUrl = (uuid: string) => `${window.openmrsBase ?? '/openmrs'}${restBaseUrl}/attachment/${uuid}/bytes`.replace(/\/{2,}/g, '/');

export type AttachmentProblem = 'type' | 'size' | 'empty' | 'caption';

/** Client-side checks before upload (the server checks again). */
export function checkAttachment(file: { type: string; size: number } | null, caption: string, rules: AttachmentRules): AttachmentProblem | null {
  if (!file || file.size === 0) {
    return 'empty';
  }
  if (!rules.mimeTypes.includes(file.type)) {
    return 'type';
  }
  if (file.size > rules.maxBytes) {
    return 'size';
  }
  if (!caption.trim()) {
    return 'caption';
  }
  return null;
}

/** File name the server accepts: its extension check reads the name, so it must match the real type. */
export function uploadName(file: { name?: string; type: string }): string {
  const ext = ATTACHMENT_MIME_EXT[file.type] ?? 'bin';
  const base = (file.name ?? '').replace(/\.[^.]*$/, '').replace(/[^\w.-]+/g, '_').slice(0, 60) || 'record';
  return `${base}.${ext}`;
}

/** Caption sent when none was typed: the cleaned file name ("record.pdf" if it has none). */
export const defaultCaption = (file: { name?: string; type: string }) => uploadName(file);

/**
 * ONE POST /attachment (multipart). Called only from the human's Upload tap. The caller revalidates lists
 * (useRevalidatePatient, BUG-0001).
 */
// SEC[P2|PHI-AT-REST|SEC-0472]: scanned records/photos are PHI files stored by the attachments module on the server file system (complex obs) — no malware scan beyond the module's denied-names list, no encryption at rest, and the phone camera may keep its own copy in the gallery; review storage, scanning and retention before production
export async function uploadAttachment(args: { patientUuid: string; file: Blob & { name?: string; type: string }; caption: string; visitUuid?: string; signal?: AbortSignal }) {
  const form = new FormData();
  // TASK-0031 H12: the server accepts a missing caption; the phone always sends one so lists never show a blank row
  form.append('fileCaption', args.caption.trim() || defaultCaption(args.file));
  form.append('patient', args.patientUuid);
  if (args.visitUuid) {
    form.append('visit', args.visitUuid);
  }
  form.append('file', args.file, uploadName(args.file));
  const res = await openmrsFetch<{ uuid: string }>(`${restBaseUrl}/attachment`, { method: 'POST', body: form, signal: args.signal });
  return res.data;
}
