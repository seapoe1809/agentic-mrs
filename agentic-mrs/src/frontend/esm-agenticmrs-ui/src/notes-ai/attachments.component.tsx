/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { Alert } from '../components/alert.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { SectionError } from '../components/section.component';
import {
  type AttachmentItem,
  type AttachmentProblem,
  attachmentBytesUrl,
  checkAttachment,
  uploadAttachment,
} from '../resources/attachments.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { httpStatus } from '../utils/errors';
import { formatClinicalDateTime } from '../utils/format';
import styles from './notes-ai.scss';

export function useAttachmentRules() {
  const config = useConfig<AgenticConfig>();
  return {
    maxBytes: Math.round((config.notesAi?.attachmentMaxMb ?? 5) * 1024 * 1024),
    mimeTypes: config.notesAi?.attachmentTypes ?? ['image/jpeg', 'image/png', 'application/pdf'],
  };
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
  const rules = useAttachmentRules();
  const [file, setFile] = useState<File | null>(null);
  const [caption, setCaption] = useState('');
  const [problem, setProblem] = useState<AttachmentProblem | null>(null);
  const [state, setState] = useState<'idle' | 'uploading' | 'failed' | 'forbidden'>('idle');
  const [preview, setPreview] = useState<string | null>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const capId = useId();

  useEffect(() => {
    if (!open) {
      setFile(null);
      setCaption('');
      setProblem(null);
      setState('idle');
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

  const pick = (f: File | undefined) => {
    if (!f) {
      return;
    }
    const p = checkAttachment(f, 'x', rules);
    setProblem(p);
    setFile(p ? null : f);
  };
  const upload = async () => {
    const p = checkAttachment(file, caption, rules);
    setProblem(p);
    if (p || !file) {
      return;
    }
    setState('uploading');
    try {
      await uploadAttachment({ patientUuid, file, caption, visitUuid });
      await onUploaded();
      showToast(t('recordUploaded', 'Record added to the patient.'));
      onClose();
    } catch (e) {
      setState(httpStatus(e) === 403 ? 'forbidden' : 'failed');
    }
  };
  const problemText: Record<AttachmentProblem, string> = {
    type: t('attachType', 'Only photos (JPG, PNG) and PDF files can be added.'),
    size: t('attachSize', 'This file is larger than {{mb}} MB. Take the photo again at a lower resolution, or split the PDF.', { mb: Math.round(rules.maxBytes / 1048576) }),
    empty: t('attachEmpty', 'Take a photo or choose a file first.'),
    caption: t('attachCaption', 'Add a short description, e.g. "Referral letter from district hospital".'),
  };
  const accept = rules.mimeTypes.join(',');
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('addRecord', 'Add scanned record or photo')}
      footer={
        <>
          <Button onClick={onClose} disabled={state === 'uploading'}>
            {t('cancel', 'Cancel')}
          </Button>
          <Button variant="primary" onClick={upload} disabled={!online || state === 'uploading' || !file}>
            {state === 'uploading' ? t('uploading', 'Uploading…') : t('upload', 'Upload')}
          </Button>
        </>
      }
    >
      <div className={styles.attachPick}>
        <Button variant="moss" onClick={() => cameraRef.current?.click()} disabled={state === 'uploading'}>
          {t('takePhoto', 'Take photo')}
        </Button>
        <Button onClick={() => fileRef.current?.click()} disabled={state === 'uploading'}>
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
      <label htmlFor={capId} className={styles.attachLabel}>
        {t('recordCaption', 'Description')}
      </label>
      <input
        id={capId}
        className={styles.attachCaption}
        value={caption}
        onChange={(e) => setCaption(e.target.value)}
        maxLength={255}
        placeholder={t('recordCaptionPh', 'e.g. ECG from 2 Dec, referral letter, wound photo')}
      />
      <p className={kitStyles.small}>{t('attachNote', 'Uploads to the patient record now, separate from the note. Visible to everyone who can open this chart.')}</p>
      {!online ? <p className={kitStyles.small}>{t('attachOffline', 'Offline. Connect to upload.')}</p> : null}
      {problem ? <Alert level="warning" role="alert" title={problemText[problem]} /> : null}
      {state === 'failed' ? <Alert level="critical" role="alert" title={t('attachFailed', 'Not uploaded. The server did not accept the file. Try again.')} /> : null}
      {state === 'forbidden' ? <Alert level="critical" role="alert" title={t('attachForbidden', "You don't have access to add records. Ask your clinic admin.")} /> : null}
    </Sheet>
  );
}

/** Thumbnails (images) or PDF tiles, newest first; tap opens the full file in a new tab. */
export function AttachmentList({ result, limit }: { result: TrackedResult<Array<AttachmentItem>>; limit?: number }) {
  const { t } = useTranslation();
  if (result.error && !result.data) {
    return <SectionError message={t('recordsFailed', "Records didn't load. Try again.")} onRetry={result.retry} />;
  }
  if (!result.data) {
    return <SkeletonList rows={1} label={t('loadingRecords', 'Loading records')} />;
  }
  if (!result.data.length) {
    return <p className={kitStyles.small}>{t('noRecords', 'No scanned records or photos yet.')}</p>;
  }
  const items = limit ? result.data.slice(0, limit) : result.data;
  return (
    <ul className={styles.thumbs} aria-label={t('records', 'Records')}>
      {items.map((a) => {
        const url = attachmentBytesUrl(a.uuid);
        const image = a.family === 'IMAGE' || a.mimeType?.startsWith('image/');
        return (
          <li key={a.uuid}>
            <a href={url} target="_blank" rel="noopener noreferrer" className={styles.thumb} aria-label={t('openRecord', 'Open {{name}}', { name: a.caption || a.filename || '' })}>
              {image ? <img src={url} alt="" loading="lazy" /> : <span className={styles.pdfTile}>PDF</span>}
              <span className={styles.thumbCap}>{a.caption || a.filename}</span>
              {a.dateTime ? <span className={kitStyles.small}>{formatClinicalDateTime(a.dateTime, t)}</span> : null}
            </a>
          </li>
        );
      })}
    </ul>
  );
}
