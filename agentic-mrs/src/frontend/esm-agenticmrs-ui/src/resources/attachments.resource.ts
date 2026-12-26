/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { readFresh, saveAndSettle } from '../utils/settle';
import { ending } from './list-currency';
import { isNotConfirmed } from '../utils/settle';
import { withinWindow } from '../utils/client-uuid';
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import { httpStatus, isPermissionDenied, serverMessage } from '../utils/errors';
import { prepareImageForUpload } from '../utils/image';
import { useTrackedSWR } from './use-tracked-swr';

// Patient attachments / scanned records (TASK-0023) through the O3 attachments module REST API, the same calls
// @openmrs/esm-attachments-app makes. Verified live on the dev server 2026-12-04 (synthetic patient 10000D5):
// POST /attachment multipart {fileCaption, patient, file} -> {uuid, comment, obsDatetime}; GET /attachment?patient=
// &includeEncounterless=true -> [{uuid, dateTime, filename, comment, bytesMimeType, bytesContentFamily}];
// GET /attachment/{uuid}/bytes -> the file. The server enforces attachments.allowedFileExtensions (jpeg,jpg,png,pdf),
// attachments.maxUploadFileSize (5 MB) and attachments.allowNoCaption=false; the phone checks the same first.
// BUG-0211 (attachments omod 4.1.0, read 2026-12-19): POST /attachment reads the multipart parts patient, visit, encounter,
// provider, fileCaption, instructions, file (or base64Content); checks size, the file NAME's extension, Tika's content type
// and (images) that ImageIO can read it; then saves an obs (Add Observations) in a NEW "Attachment Upload" encounter when a
// visit is given (Add Encounters), encounterless otherwise. The caption is obs.comment (varchar 255). The gateway in
// front (nginx, no client_max_body_size on /openmrs/) refused bigger bodies with 413 before the server saw them.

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
// SEC[P3|PHI-AT-REST|SEC-1422]: a void keeps the scanned file in /openmrs/data/storage/complex_obs and leaves one more copy with no obs row (ui-tester VERIFY25 note a, VERIFY26 cleanup), so a "deleted" record stays on disk twice and only an admin purge removes the file — define retention / purge of voided complex obs with SEC-0472 before production (owner: setup/schema)
/** TASK-0041 #9: the ONE write of "Delete record" (DELETE /attachment/{uuid} voids the obs; verified live 2026-12-10). */
export function deleteAttachment(uuid: string, patientUuid: string) {
  // a lost reply is read back from the patient's list (a deleted record is not in it); a second tap looks first
  return ending(uuid, saveAndSettle({
    key: `attachment-delete|${uuid}`,
    post: () => openmrsFetch(`${restBaseUrl}/attachment/${uuid}`, { method: 'DELETE' }),
    read: async () => {
      const list = (await readFresh<{ results?: Array<RawAttachment> }>(attachmentsUrl(patientUuid)))?.results;
      if (!Array.isArray(list)) {
        throw new Error('no attachment list in the reply');
      }
      return list;
    },
    done: (list) => Boolean(list) && !list!.some((a) => a.uuid === uuid),
  }));
}

export interface AttachmentRules {
  maxBytes: number;
  mimeTypes: Array<string>;
  /** BUG-0211: photos bigger than this are resized on the phone before upload (absent = maxBytes). */
  photoMaxBytes?: number;
  /** BUG-0211: long side of a resized photo (absent = 2048). */
  photoMaxPx?: number;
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

/**
 * BUG-0211: the file as it will be uploaded: standard type, and a photo resized under the photo limit (see
 * prepareImageForUpload). PDFs and files the browser cannot decode come back unchanged; checkAttachment then decides.
 */
export async function preparePickedFile(file: File, rules: AttachmentRules): Promise<File> {
  const f = normalizeFileType(file) as File;
  if (!f.type.startsWith('image/')) {
    return f;
  }
  return prepareImageForUpload(f, { maxBytes: Math.min(rules.photoMaxBytes ?? rules.maxBytes, rules.maxBytes), maxPx: rules.photoMaxPx ?? 2048 });
}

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

/** BUG-0211: obs.comment holds 255 characters. */
export const CAPTION_MAX = 255;
// the server's XSS filter stores & < > " ' as entities (TASK-0034), so they count as their encoded length
const ENCODED_LENGTH: Record<string, number> = { '&': 5, '<': 4, '>': 4, '"': 6, "'": 6 };

/**
 * BUG-0211: a caption longer than the column (a long description plus the "[Discharge summary 2026-12-02] " prefix, or
 * text with many "&") failed on the server ("Data too long"). Cut it so the STORED text fits, never mid-character.
 */
export function clampCaption(caption: string, max = CAPTION_MAX): string {
  let used = 0;
  let out = '';
  for (const ch of Array.from(caption)) {
    const n = ENCODED_LENGTH[ch] ?? ch.length;
    if (used + n > max) {
      return out.trimEnd();
    }
    used += n;
    out += ch;
  }
  return out;
}

/** BUG-0211: what a refused upload means for the person (copy guide 3.1: never the server's own words). */
export type UploadFailure = 'tooLarge' | 'badFile' | 'forbidden' | 'unknown' | 'failed';

export function uploadFailure(error: unknown): UploadFailure {
  const status = httpStatus(error);
  // 413 = the gateway's body limit (nginx), before the attachments module sees the file
  if (status === 413) {
    return 'tooLarge';
  }
  if (isPermissionDenied(error)) {
    return 'forbidden';
  }
  if (status === 400) {
    const text = serverMessage(error, { raw: true }) ?? '';
    if (/exceeds the maximum size/i.test(text)) {
      return 'tooLarge';
    }
    if (/extension .* is not valid|content type .* is not allowed|invalid content|file name is not valid|detect the file content type/i.test(text)) {
      return 'badFile';
    }
  }
  return isNotConfirmed(error) ? 'unknown' : 'failed';
}

const MIME_BY_EXT: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', pdf: 'application/pdf', heic: 'image/heic', heif: 'image/heif', webp: 'image/webp' };

/**
 * BUG-0211: some phone browsers give a camera or file-picker file an empty type, or "image/jpg". Use the standard type
 * (from the name when the browser gave none) so the checks and the server agree. Same file otherwise.
 */
export function normalizeFileType<F extends Blob & { name?: string; type: string }>(file: F): F | File {
  const ext = (file.name ?? '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
  const type = file.type === 'image/jpg' || file.type === 'image/pjpeg' ? 'image/jpeg' : file.type || MIME_BY_EXT[ext] || '';
  if (type === file.type || typeof File !== 'function') {
    return file;
  }
  return new File([file], file.name ?? 'record', { type });
}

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
  return clampCaption(buildRecordCaption(args.recordType, args.documentDate, args.caption.trim() || defaultCaption(args.file)));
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
