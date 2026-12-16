/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { withinWindow } from '../utils/client-uuid';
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
  /** TASK-0041 #9: record type from the caption prefix (absent = not typed, an older upload). */
  type?: RecordType;
  /** TASK-0041 #9: date of the document itself (YYYY-MM-DD) from the caption prefix, when given. */
  documentDate?: string;
  /** TASK-0041 #9: the caption without the "[Type date]" prefix (what people read). */
  text?: string;
}

// ---------------- TASK-0041 #9: record type + document date (caption prefix) ----------------
// The attachments module stores one free-text caption and sets the obs time to the upload time (obsDatetime is
// ignored, verified live 2026-12-10). Until a concept per type exists (schema handoff), the type and the document's
// own date ride at the start of the caption: "[Lab report 2026-12-02] HbA1c from city lab". Desktop shows the same
// readable text. Best guess, logged in DEFERRED (2026-12-10).

export const RECORD_TYPES = ['lab', 'referral', 'discharge', 'id', 'photo', 'other'] as const;
export type RecordType = (typeof RECORD_TYPES)[number];

/** Words stored in the caption (English, the record's language; the UI shows translated labels). */
export const RECORD_TYPE_WORD: Record<RecordType, string> = {
  lab: 'Lab report',
  referral: 'Referral',
  discharge: 'Discharge summary',
  id: 'ID or insurance',
  photo: 'Photo',
  other: 'Other',
};

const PREFIX = /^\[([A-Za-z][A-Za-z ]*?)(?:\s+(\d{4}-\d{2}-\d{2}))?\]\s*/;

export function parseRecordCaption(caption: string): { type?: RecordType; documentDate?: string; text: string } {
  const m = caption.match(PREFIX);
  if (!m) {
    return { text: caption };
  }
  const type = RECORD_TYPES.find((k) => RECORD_TYPE_WORD[k].toLowerCase() === m[1].trim().toLowerCase());
  if (!type) {
    return { text: caption };
  }
  return { type, ...(m[2] ? { documentDate: m[2] } : {}), text: caption.slice(m[0].length) };
}

export function buildRecordCaption(type: RecordType | undefined, documentDate: string | undefined, text: string): string {
  const body = text.trim();
  if (!type) {
    return body;
  }
  return `[${RECORD_TYPE_WORD[type]}${documentDate ? ` ${documentDate}` : ''}]${body ? ` ${body}` : ''}`;
}

// SEC[P2|AUTHZ|SEC-1041]: "Delete record" voids the attachment obs with the server's obs privileges only (buttons are display only); no reason is asked and nothing beyond core's void audit is kept. Review with W-20 (audit) before production
/** TASK-0041 #9: the ONE write of "Delete record" (DELETE /attachment/{uuid} voids the obs; verified live 2026-12-10). */
export function deleteAttachment(uuid: string) {
  return openmrsFetch(`${restBaseUrl}/attachment/${uuid}`, { method: 'DELETE' });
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
    .map((a) => {
      const p = parseRecordCaption(a.comment ?? '');
      return {
        uuid: a.uuid,
        dateTime: a.dateTime,
        filename: a.filename,
        caption: a.comment ?? '',
        mimeType: a.bytesMimeType,
        family: a.bytesContentFamily,
        text: p.text,
        ...(p.type ? { type: p.type } : {}),
        ...(p.documentDate ? { documentDate: p.documentDate } : {}),
      };
    })
    // TASK-0041 #9: newest first by the document's own date when given, else by upload time
    .sort((a, b) => (b.documentDate ?? b.dateTime ?? '').localeCompare(a.documentDate ?? a.dateTime ?? ''));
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
export async function uploadAttachment(args: {
  patientUuid: string;
  file: Blob & { name?: string; type: string };
  caption: string;
  visitUuid?: string;
  signal?: AbortSignal;
  /** TASK-0041 #9: record type and document date, stored as the caption prefix. */
  recordType?: RecordType;
  documentDate?: string;
}) {
  const form = new FormData();
  // TASK-0031 H12: the server accepts a missing caption; the phone always sends one so lists never show a blank row
  form.append('fileCaption', uploadCaption(args));
  form.append('patient', args.patientUuid);
  if (args.visitUuid) {
    form.append('visit', args.visitUuid);
  }
  form.append('file', args.file, uploadName(args.file));
  const res = await openmrsFetch<{ uuid: string }>(`${restBaseUrl}/attachment`, { method: 'POST', body: form, signal: args.signal });
  return res.data;
}

/** The caption the upload sends (record type + document date prefix, or the file name when none was typed). */
export function uploadCaption(args: Pick<Parameters<typeof uploadAttachment>[0], 'recordType' | 'documentDate' | 'caption' | 'file'>): string {
  return buildRecordCaption(args.recordType, args.documentDate, args.caption.trim() || defaultCaption(args.file));
}

/**
 * TASK-0052 (ADR 0014 rule 5): POST /attachment ignores a client id, so after a lost reply the phone LOOKS before it
 * resends: the patient's attachments with the same caption and file name, added within 2 minutes of the tap. A match =
 * saved (not uploaded again).
 */
export async function findSavedAttachment(
  args: Pick<Parameters<typeof uploadAttachment>[0], 'patientUuid' | 'recordType' | 'documentDate' | 'caption' | 'file'>,
  since: number,
): Promise<{ uuid: string } | undefined> {
  const { data } = await openmrsFetch<{ results?: Array<RawAttachment> }>(attachmentsUrl(encodeURIComponent(args.patientUuid)));
  const caption = uploadCaption(args);
  const stem = uploadName(args.file).replace(/\.[^.]*$/, '');
  const hit = (data?.results ?? []).find(
    (a) => (a.comment ?? '') === caption && (!a.filename || a.filename.includes(stem)) && withinWindow(a.dateTime, since, 2 * 60 * 1000),
  );
  return hit ? { uuid: hit.uuid } : undefined;
}
