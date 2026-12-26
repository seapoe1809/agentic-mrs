/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { RowWaitBadge } from '../components/row-wait.component';
import { useEnded } from '../resources/list-currency';
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from '../components/leave-button.component';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { NotConfirmed } from '../components/not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { useDiscardGuard } from '../components/discard-guard.component';
import { useLookBeforeResend } from '../hooks/useClientUuid';
import React, { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { Alert } from '../components/alert.component';
import { Button, buttonClass, kitStyles } from '../kit/primitives.component';
import { ChipFilter, Field, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { NoneText, SectionError, SectionNoAccess } from '../components/section.component';
import {
  type AttachmentItem,
  type AttachmentProblem,
  type RecordType,
  type UploadFailure,
  RECORD_TYPES,
  attachmentBytesUrl,
  checkAttachment,
  preparePickedFile,
  uploadAttachment,
  uploadFailure,
  findSavedAttachment,
} from '../resources/attachments.resource';
import { formatCalendarDate } from '../utils/calendar-date';
import { todayIso } from '../patient-summary/edit-common';
import chartStyles from '../chart/chart.scss';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { httpStatus, isPermissionDenied } from '../utils/errors';
import { formatClinicalDateTime, formatDisplayDate } from '../utils/format';
import styles from './notes-ai.scss';

/** TASK-0041 #9: record type labels (translated; the caption stores the English word). */
export function useRecordTypeLabel() {
  const { t } = useTranslation();
  const words: Record<RecordType, string> = {
    lab: t('recordTypeLab', 'Lab report'),
    referral: t('recordTypeReferral', 'Referral'),
    discharge: t('recordTypeDischarge', 'Discharge summary'),
    id: t('recordTypeId', 'ID or insurance'),
    photo: t('recordTypePhoto', 'Photo'),
    other: t('recordTypeOther', 'Other'),
  };
  return (k: RecordType) => words[k];
}

const LAST_TYPE_KEY = 'amrs.recordType';
function lastRecordType(): RecordType {
  try {
    const v = window.localStorage.getItem(LAST_TYPE_KEY) as RecordType | null;
    return v && (RECORD_TYPES as ReadonlyArray<string>).includes(v) ? v : 'lab';
  } catch {
    return 'lab';
  }
}

export function useAttachmentRules() {
  const config = useConfig<AgenticConfig>();
  return {
    maxBytes: Math.round((config.notesAi?.attachmentMaxMb ?? 5) * 1024 * 1024),
    mimeTypes: config.notesAi?.attachmentTypes ?? ['image/jpeg', 'image/png', 'application/pdf'],
    // BUG-0211: photos are resized on the phone to this before upload
    photoMaxBytes: Math.round((config.notesAi?.photoUploadMaxMb ?? 0.9) * 1024 * 1024),
    photoMaxPx: config.notesAi?.photoUploadMaxPx ?? 2048,
  };
}

/**
 * BUG-0211: why an upload was refused, in plain words (copy guide 3.1: what happened, then what to do; never the
 * server's own text). Shared by Records and Results.
 */
export function UploadFailureAlert({ failure }: { failure: string }) {
  const { t } = useTranslation();
  const title: Partial<Record<string, string>> = {
    tooLarge: t('attachTooLarge', 'Not uploaded. The file is too large. Take the photo again, or split the PDF into smaller files.'),
    badFile: t('attachBadFile', 'Not uploaded. The file could not be read. Save it again as a JPG, PNG or PDF, then try again.'),
    failed: t('attachFailed', 'Not uploaded. The server did not accept the file. Try again.'),
    forbidden: t('attachForbidden', "You don't have access to add records. Ask your clinic admin."),
  };
  if (failure === 'unknown') {
    return <NotConfirmed safeAgain />;
  }
  return title[failure] ? <Alert level="critical" role="alert" title={title[failure]!} /> : null;
}

/**
 * Add a scanned record or photo (TASK-0023): camera or file -> caption -> ONE upload tap (O3 attachments API). The
 * upload is its own explicit human action, separate from Save note.
 */
export function AttachSheet({
  open,
  onClose,
  patientUuid,
  visitUuid,
  online,
  onUploaded,
}: {
  open: boolean;
  onClose: () => void;
  patientUuid: string;
  visitUuid?: string;
  online: boolean;
  onUploaded: () => void | Promise<void>;
}) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const rules = useAttachmentRules();
  const [file, setFile] = useState<File | null>(null);
  const [caption, setCaption] = useState('');
  const [problem, setProblem] = useState<AttachmentProblem | null>(null);
  // BUG-0211: 'preparing' = a photo is being resized; failures are mapped to plain words (uploadFailure)
  const [state, setState] = useState<'idle' | 'preparing' | 'uploading' | UploadFailure>('idle');
  const [preview, setPreview] = useState<string | null>(null);
  const [recordType, setRecordType] = useState<RecordType>(lastRecordType);
  const [docDate, setDocDate] = useState('');
  const typeLabel = useRecordTypeLabel();
  const cameraRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const capId = useId();
  const today = todayIso();

  useEffect(() => {
    if (!open) {
      setFile(null);
      setCaption('');
      setProblem(null);
      setState('idle');
      setDocDate('');
    } else {
      setRecordType(lastRecordType());
    }
  }, [open]);
  useEffect(() => {
    if (file && file.type.startsWith('image/') && typeof URL.createObjectURL === 'function') {
      const u = URL.createObjectURL(file);
      setPreview(u);
      return () => URL.revokeObjectURL(u);
    }
    setPreview(null);
  }, [file]);

  const pick = async (picked: File | undefined) => {
    if (!picked) {
      return;
    }
    setState('preparing');
    const f = await preparePickedFile(picked, rules);
    const p = checkAttachment(f, 'x', rules);
    setProblem(p);
    setFile(p ? null : f);
    setState('idle');
  };
  const look = useLookBeforeResend();
  const upload = async () => {
    const p = checkAttachment(file, caption, rules);
    setProblem(p);
    if (p || !file || (docDate && docDate > today)) {
      return;
    }
    setState('uploading');
    try {
      // TASK-0052 (ADR 0014 rule 5): an attachment cannot take a client id: after a lost reply, look before uploading again
      const up = { patientUuid, file, caption, visitUuid, recordType, documentDate: docDate || undefined };
      await atSpot({ what: t('addRecord', 'Add scanned record or photo'), record: `/patient/${encodeURIComponent(patientUuid)}/records`, typed: caption }, async (spot) => {
      const res = await look.run({ post: () => uploadAttachment(up), lookup: (since) => findSavedAttachment(up, since) });
      try {
        window.localStorage.setItem(LAST_TYPE_KEY, recordType);
      } catch {
        // private mode: the default stays "Lab report"
      }
      await onUploaded();
      spot.toast(res.outcome === 'already-saved' ? t('savedFirstTry', 'Saved. It reached the server the first time.') : t('recordUploaded', 'Record added to the patient.'));
      spot.leave(onClose);
      });
    } catch (e) {
      setState(uploadFailure(e));
    }
  };
  const problemText: Record<AttachmentProblem, string> = {
    type: t('attachType', 'Only photos (JPG, PNG) and PDF files can be added.'),
    size: t('attachSize', 'This file is larger than {{mb}} MB. Take the photo again at a lower resolution, or split the PDF.', { mb: Math.round(rules.maxBytes / 1048576) }),
    empty: t('attachEmpty', 'Take a photo or choose a file first.'),
    caption: t('attachCaption', 'Add a short description, e.g. "Referral letter from district hospital".'),
  };
  const accept = rules.mimeTypes.join(',');
  // TASK-0051 handoff: a picked file or a typed description asks before X / Back / Cancel throws it away
  const guard = useDiscardGuard(open && state !== 'uploading' && Boolean(file || caption.trim()), onClose);
  return (
    <>
    <Sheet
      open={open}
      onClose={guard.requestClose}
      title={t('addRecord', 'Add scanned record or photo')}
      footer={
        <>
          <LeaveButton saving={state === 'uploading'} onLeave={guard.requestClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="primary" onClick={upload} disabled={!online || state === 'uploading' || state === 'preparing' || !file}>
            {state === 'uploading' ? t('uploading', 'Uploading…') : t('upload', 'Upload')}
          </Button>
        </>
      }
    >
      <div className={styles.attachPick}>
        <Button variant="moss" onClick={() => cameraRef.current?.click()} disabled={state === 'uploading' || state === 'preparing'}>
          {t('takePhoto', 'Take photo')}
        </Button>
        <Button onClick={() => fileRef.current?.click()} disabled={state === 'uploading' || state === 'preparing'}>
          {t('chooseFile', 'Choose file')}
        </Button>
        <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden data-testid="attach-camera" onChange={(e) => pick(e.target.files?.[0])} />
        <input ref={fileRef} type="file" accept={accept} hidden data-testid="attach-file" onChange={(e) => pick(e.target.files?.[0])} />
      </div>
      {file ? (
        <p className={kitStyles.small}>
          {preview ? <img src={preview} alt="" className={styles.attachPreview} /> : null}
          {file.name} · {(file.size / 1024).toFixed(0)} KB
        </p>
      ) : null}
      {/* TASK-0041 #9: what kind of record, and the date on the paper (not the upload time) */}
      <p className={styles.attachLabel} id={`${capId}-type`}>
        {t('recordType', 'Type of record')}
      </p>
      <ChipFilter<RecordType>
        wrap
        label={t('recordType', 'Type of record')}
        value={recordType}
        onChange={setRecordType}
        options={RECORD_TYPES.map((k) => ({ key: k, label: typeLabel(k) }))}
      />
      <Field
        label={t('recordDocDate', 'Date on the document (optional)')}
        type="date"
        max={today}
        value={docDate}
        onChange={(e) => setDocDate(e.target.value)}
        error={docDate && docDate > today ? t('dateFuture', "The date can't be in the future.") : undefined}
        disabled={state === 'uploading'}
      />
      <label htmlFor={capId} className={styles.attachLabel}>
        {t('recordCaption', 'Description')}
      </label>
      <input
        id={capId}
        className={styles.attachCaption}
        value={caption}
        onChange={(e) => setCaption(e.target.value)}
        maxLength={200}
        placeholder={t('recordCaptionPh', 'e.g. ECG from 2 Dec, referral letter, wound photo')}
      />
      <p className={kitStyles.small}>{t('attachNote', 'Uploads to the patient record now, separate from the note. Visible to everyone who can open this chart.')}</p>
      {!online ? <p className={kitStyles.small}>{t('attachOffline', 'Offline. Connect to upload.')}</p> : null}
      {problem ? <Alert level="warning" role="alert" title={problemText[problem]} /> : null}
      {state === 'preparing' ? <p className={kitStyles.small} role="status">{t('attachPreparing', 'Preparing the photo…')}</p> : null}
      <UploadFailureAlert failure={state} />
    </Sheet>
    {guard.prompt}
    </>
  );
}

/**
 * TASK-0041 #9: the record opened INSIDE the app (no new browser tab: in the phone app there is no way back from one).
 * Image: fits the width, pinch to zoom (the container allows it). PDF: the browser's own viewer in a frame. "Share"
 * hands the file to the phone's share sheet; "Open in another app" downloads it so the phone offers its PDF / photo
 * apps. Delete (when allowed) voids it after a confirm ("recorded in error" wording, as Problems).
 */
function RecordViewerSheetBody({
  record,
  onClose,
  onDelete,
  online = true,
}: {
  record: AttachmentItem | null;
  onClose: () => void;
  /** Absent = no Delete. One DELETE per confirm tap. */
  onDelete?: (a: AttachmentItem) => Promise<void>;
  online?: boolean;
}) {
  const { t } = useTranslation();
  const typeLabel = useRecordTypeLabel();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<'failed' | 'unknown' | 'forbidden' | null>(null);
  useEffect(() => {
    setConfirming(false);
    setFailed(null);
  }, [record]);
  if (!record) {
    return null;
  }
  const url = attachmentBytesUrl(record.uuid);
  const image = record.family === 'IMAGE' || record.mimeType?.startsWith('image/');
  const pdf = !image && (record.mimeType === 'application/pdf' || /\.pdf$/i.test(record.filename ?? ''));
  // navigator.pdfViewerEnabled (HTML standard): false on Android Chrome / WebView and in headless browsers
  const inlinePdf = (navigator as Navigator & { pdfViewerEnabled?: boolean }).pdfViewerEnabled === true;
  const title = record.text || record.caption || record.filename || t('record', 'Record');
  const nav = navigator as Navigator & {
    share?: (d: { title?: string; files?: Array<File> }) => Promise<void>;
    canShare?: (d: { files?: Array<File> }) => boolean;
  };
  const canShareFiles = typeof nav.share === 'function' && typeof nav.canShare === 'function';
  // SEC[P2|PHI-IN-TRANSIT|SEC-1042]: "Share" hands a scanned record (PHI file) to the phone's share sheet, chosen by the user; no audit entry is written and the receiving app is outside our control. Same policy need as SEC-0960 (shared Rx) before real PHI
  const share = async () => {
    try {
      const res = await fetch(url, { credentials: 'same-origin' });
      const blob = await res.blob();
      const file = new File([blob], record.filename || `record.${pdf ? 'pdf' : 'jpg'}`, { type: blob.type || record.mimeType });
      if (nav.canShare?.({ files: [file] })) {
        await nav.share!({ title, files: [file] });
      } else {
        showToast(t('recordShareUnsupported', "This phone can't share files from here. Use Open in another app."), 'warning');
      }
    } catch (e) {
      if ((e as { name?: string })?.name !== 'AbortError') {
        showToast(t('recordShareFailed', "Couldn't share. Try Open in another app."), 'warning');
      }
    }
  };
  const del = async () => {
    if (!onDelete || busy) {
      return;
    }
    setBusy(true);
    setFailed(null);
    try {
      await onDelete(record);
      onClose();
    } catch (e) {
      setFailed(httpStatus(e) === 403 ? 'forbidden' : isNotConfirmed(e) ? 'unknown' : 'failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open
      full
      onClose={onClose}
      kicker={[record.type ? typeLabel(record.type) : undefined, record.documentDate ? formatCalendarDate(record.documentDate) : undefined]
        .filter(Boolean)
        .join(' · ') || undefined}
      title={title}
      footer={
        confirming ? (
          <>
            <LeaveButton saving={busy} onLeave={onClose} onClick={() => setConfirming(false)}>
              {t('cancel', 'Cancel')}
            </LeaveButton>
            <Button variant="danger" onClick={del} disabled={busy || !online}>
              {busy ? t('saving', 'Saving…') : t('recordDelete', 'Delete record')}
            </Button>
          </>
        ) : (
          <>
            {canShareFiles ? <Button onClick={share}>{t('rxShare', 'Share')}</Button> : null}
            <a className={buttonClass('primary')} href={url} download={record.filename || undefined} data-testid="record-open-other">
              {t('recordOpenOther', 'Open in another app')}
            </a>
          </>
        )
      }
    >
      <div className={chartStyles.t41aViewer} data-testid="record-viewer">
        {image ? (
          <div className={chartStyles.t41aZoom}>
            <img src={url} alt={title} />
          </div>
        ) : pdf && inlinePdf ? (
          <iframe src={url} title={title} className={chartStyles.t41aPdf} />
        ) : pdf ? (
          // phones (Android Chrome / WebView) cannot show a PDF inside a page: say so, and offer the phone's viewer
          <div className={chartStyles.t41aPdfCard} data-testid="record-pdf-card">
            <span className={styles.pdfTile} aria-hidden="true">
              PDF
            </span>
            <p className={kitStyles.small} style={{ margin: 0 }}>
              {t('recordPdfPhone', 'This phone opens PDF files in its own viewer. Tap Open in another app.')}
            </p>
          </div>
        ) : (
          <p className={kitStyles.small}>{t('recordNoPreview', 'No preview for this file. Use Open in another app.')}</p>
        )}
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {[
            record.dateTime ? t('recordUploadedOn', 'Added {{date}}', { date: formatDisplayDate(record.dateTime) }) : undefined,
            record.filename,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {pdf && inlinePdf ? (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {t('recordPdfHint', "If the PDF stays blank, use Open in another app.")}
          </p>
        ) : null}
        {onDelete && !confirming ? (
          <Button variant="ghost" onClick={() => setConfirming(true)} disabled={!online}>
            {t('recordDeleteDots', 'Delete record…')}
          </Button>
        ) : null}
        {confirming ? (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {t(
              'recordDeleteQ',
              'Delete this record from the chart? Do this only if it was added in error (wrong patient, wrong file). It stays in the audit history.',
            )}
          </p>
        ) : null}
        {failed === 'unknown' ? (
          <NotConfirmed safeAgain />
        ) : failed === 'forbidden' ? (
          <Alert level="critical" role="alert" title={t('recordDeleteForbidden', "You don't have access to delete records. Ask your clinic admin.")} />
        ) : failed ? (
          <Alert level="critical" role="alert" title={t('recordDeleteFailed', 'Not deleted. Try again.')} />
        ) : null}
      </div>
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const RecordViewerSheet = perOpening(RecordViewerSheetBody, (p) => ({ open: Boolean(p.record), item: p.record?.uuid }));

/**
 * Thumbnails (images) or PDF tiles, newest first. TASK-0041 #9: tap opens the record in the in-app viewer (never a
 * new tab); the caption shows on up to 2 lines with the type and the document date.
 */
export function AttachmentList({
  result,
  limit,
  onDelete,
  online,
  items: given,
}: {
  result: TrackedResult<Array<AttachmentItem>>;
  limit?: number;
  /** TASK-0041 #9: Delete in the viewer (Records screen). */
  onDelete?: (a: AttachmentItem) => Promise<void>;
  online?: boolean;
  /** TASK-0041 #9: an already filtered list (type chips); default = all of `result`. */
  items?: Array<AttachmentItem>;
}) {
  const { t } = useTranslation();
  const typeLabel = useRecordTypeLabel();
  const [open, setOpen] = useState<AttachmentItem | null>(null);
  const ended = useEnded(result.readAt); // BUG-0478
  if (result.error && !result.data && isPermissionDenied(result.error)) {
    // TASK-0064 v5: GET /attachment needs View Attachments + Get Observations + Get Encounters. Front desk may upload
    // (Add record stays) but not read clinical obs (parked owner decision BUG-0113): one grey line, no Try again
    return <SectionNoAccess />;
  }
  if (result.error && !result.data) {
    return <SectionError message={t('recordsFailed', "Records didn't load. Try again.")} onRetry={result.retry} error={result.error} />;
  }
  if (!result.data) {
    return <SkeletonList rows={1} label={t('loadingRecords', 'Loading records')} />;
  }
  if (!result.data.length) {
    return <p className={kitStyles.small}><NoneText>{t('noRecords', 'No scanned records or photos yet.')}</NoneText></p>;
  }
  const all = given ?? result.data;
  const items = limit ? all.slice(0, limit) : all;
  return (
    <>
      <ul className={styles.thumbs} aria-label={t('records', 'Records')}>
        {items.map((a) => {
          const url = attachmentBytesUrl(a.uuid);
          const image = a.family === 'IMAGE' || a.mimeType?.startsWith('image/');
          const name = a.text || a.caption || a.filename || '';
          const meta = [
            a.type ? typeLabel(a.type) : undefined,
            a.documentDate ? formatCalendarDate(a.documentDate) : a.dateTime ? formatClinicalDateTime(a.dateTime, t) : undefined,
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <li key={a.uuid}>
              <button
                type="button"
                className={`${styles.thumb} ${chartStyles.t41aThumbBtn}`}
                onClick={() => setOpen(a)}
                disabled={Boolean(ended(a.uuid))}
                aria-haspopup="dialog"
                aria-label={t('openRecord', 'Open {{name}}', { name: [name, meta].filter(Boolean).join(', ') })}
              >
                {image ? <img src={url} alt="" loading="lazy" /> : <span className={styles.pdfTile}>PDF</span>}
                <span className={chartStyles.t41aThumbCap}>{name}</span>
                {meta ? <span className={kitStyles.small}>{meta}</span> : null}
                {ended(a.uuid) ? <RowWaitBadge wait="saved" /> : null}
              </button>
            </li>
          );
        })}
      </ul>
      <RecordViewerSheet record={open} onClose={() => setOpen(null)} onDelete={onDelete} online={online} />
    </>
  );
}
