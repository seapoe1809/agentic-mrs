/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { LeaveButton } from '../components/leave-button.component';
import { useTranslation } from '../utils/i18n';
import { Alert } from '../components/alert.component';
import { SectionError } from '../components/section.component';
import { ChoiceList, Field, SkeletonList } from '../kit/collections.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { Sheet } from '../kit/overlays.component';
import {
  type AttachmentItem,
  type AttachmentProblem,
  type AttachmentRules,
  type UploadFailure,
  attachmentBytesUrl,
  checkAttachment,
  preparePickedFile,
  uploadFailure,
} from '../resources/attachments.resource';
import { UploadFailureAlert } from '../notes-ai/attachments.component';
import type { LabRequest } from '../resources/lab-worklist.resource';
import type { LabTest } from '../resources/orders.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { formatClinicalDateTime } from '../utils/format';
import notesStyles from '../notes-ai/notes-ai.scss';
import styles from './vitals-sections.scss';

// Results: add a result (TASK-0030). Three ways: type it (an ordered test still pending, or any orderable test for an
// outside report), take a photo, or upload a PDF (O3 attachments module, same checks as the server: type + size).
// Every write is the human's own tap on Save results / Upload.

export type AddMode = 'menu' | 'type' | 'photo' | 'pdf';

/**
 * First sheet: how the result arrives. BUG-0211: Take a photo / Upload a PDF only when the session may upload
 * (`canUpload`, shell/button-privileges attachmentUploadAllowed); with only "Type" left the caller skips this sheet.
 */
export function AddResultMenu({
  open,
  onClose,
  onChoose,
  canUpload = true,
}: {
  open: boolean;
  onClose: () => void;
  onChoose: (m: Exclude<AddMode, 'menu'>) => void;
  canUpload?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Sheet open={open} onClose={onClose} title={t('addResult', 'Add a result')}>
      <div className={styles.addChoices}>
        <ChoiceList<Exclude<AddMode, 'menu'>>
          label={t('addResultHow', 'How do you have the result?')}
          value={undefined}
          onChange={onChoose}
          options={[
            { key: 'type', label: t('addResultType', 'Type the values'), sub: t('addResultTypeSub', 'For an ordered test or an outside report') },
            ...(canUpload
              ? [
                  { key: 'photo' as const, label: t('addResultPhoto', 'Take a photo'), sub: t('addResultPhotoSub', 'Of a printed report or film') },
                  { key: 'pdf' as const, label: t('addResultPdf', 'Upload a PDF'), sub: t('addResultPdfSub', 'A report from a lab or hospital') },
                ]
              : []),
          ]}
        />
      </div>
    </Sheet>
  );
}

/** Choose what the typed result is for: a pending order first, else any orderable test. */
export function TypeResultPicker({
  open,
  onClose,
  pending,
  labTests,
  canEnterOrdered,
  onPickOrder,
  onPickTest,
  canUpload = true,
}: {
  open: boolean;
  onClose: () => void;
  pending: TrackedResult<Array<LabRequest>>;
  labTests: TrackedResult<Array<LabTest>>;
  canEnterOrdered: boolean;
  /** BUG-0211: no "take a photo instead" advice for a session that cannot upload. */
  canUpload?: boolean;
  onPickOrder: (r: LabRequest) => void;
  onPickTest: (test: LabTest) => void;
}) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  useEffect(() => {
    if (!open) {
      setQ('');
    }
  }, [open]);
  const matches = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s.length >= 2 ? (labTests.data ?? []).filter((x) => x.display.toLowerCase().includes(s)).slice(0, 30) : [];
  }, [q, labTests.data]);
  const orders = canEnterOrdered ? (pending.data ?? []) : [];
  return (
    <Sheet open={open} onClose={onClose} title={t('typeResultTitle', 'Which test?')}>
      <div style={{ display: 'grid', gap: 12 }}>
        {orders.length ? (
          <ChoiceList<string>
            label={t('pendingOrdersPick', 'Ordered, waiting for a result')}
            value={undefined}
            onChange={(uuid) => {
              const r = orders.find((x) => x.uuid === uuid);
              if (r) {
                onPickOrder(r);
              }
            }}
            options={orders.map((r) => ({
              key: r.uuid,
              label: r.test,
              sub: t('orderedOn', 'Ordered {{when}}', { when: formatClinicalDateTime(r.ordered, t) }),
            }))}
          />
        ) : null}
        <Field
          label={orders.length ? t('otherTest', 'Another test (outside report)') : t('searchTests', 'Search tests')}
          type="search"
          autoComplete="off"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {labTests.error ? (
          <SectionError message={t('testsFailed', "The test list didn't load. Try again.")} onRetry={labTests.retry} error={labTests.error} />
        ) : !labTests.data ? (
          <SkeletonList rows={2} label={t('loadingTests', 'Loading tests')} />
        ) : q.trim().length < 2 ? (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {t('typeToSearch', 'Type at least 2 letters.')}
          </p>
        ) : matches.length ? (
          <ChoiceList<string>
            label={t('matchingTests', 'Matching tests')}
            value={undefined}
            onChange={(uuid) => {
              const x = matches.find((m) => m.uuid === uuid);
              if (x) {
                onPickTest(x);
              }
            }}
            options={matches.map((x) => ({ key: x.uuid, label: x.display, sub: x.panel ? t('panel', 'panel') : undefined }))}
          />
        ) : (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {canUpload
              ? t('noTestMatchResult', 'No test matches "{{q}}". Take a photo or upload the PDF instead.', { q: q.trim(), interpolation: { escapeValue: false } })
              : t('noTestMatchNoUpload', 'No test matches "{{q}}". Check the spelling or try another name.', { q: q.trim(), interpolation: { escapeValue: false } })}
          </p>
        )}
      </div>
    </Sheet>
  );
}

/** Photo or PDF of a result: file -> what it is -> ONE Upload tap. The server re-checks type and size. */
export function UploadResultSheet({
  mode,
  onClose,
  online,
  rules,
  onUpload,
}: {
  mode: 'photo' | 'pdf' | null;
  onClose: () => void;
  online: boolean;
  rules: AttachmentRules;
  onUpload: (file: File, description: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [file, setFile] = useState<File | null>(null);
  const [what, setWhat] = useState('');
  const [problem, setProblem] = useState<AttachmentProblem | null>(null);
  // BUG-0211: 'preparing' = a photo is being resized; failures are plain words (uploadFailure), never server text
  const [state, setState] = useState<'idle' | 'preparing' | 'uploading' | UploadFailure>('idle');
  const [preview, setPreview] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const open = mode !== null;
  const turn = useRef(0); // each opening of the sheet
  // a photo is an image; a PDF is a PDF (the server's allowed types narrow both)
  const modeRules: AttachmentRules = {
    ...rules,
    mimeTypes: rules.mimeTypes.filter((m) => (mode === 'pdf' ? m === 'application/pdf' : m.startsWith('image/'))),
  };

  useEffect(() => {
    turn.current += 1;
    if (!open) {
      setFile(null);
      setWhat('');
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

  const pick = async (picked: File | undefined) => {
    if (!picked) {
      return;
    }
    setState('preparing');
    // BUG-0211: a camera photo (2-6 MB) is resized under the photo limit first; a PDF is checked as it is
    const f = await preparePickedFile(picked, modeRules);
    const p = checkAttachment(f, 'x', modeRules);
    setProblem(p);
    setFile(p ? null : f);
    setState('idle');
  };
  const upload = async () => {
    const p = checkAttachment(file, what, modeRules);
    setProblem(p);
    if (p || !file || !online) {
      return;
    }
    setState('uploading');
    const mine = turn.current;
    try {
      await onUpload(file, what.trim());
      if (turn.current === mine) {
        onClose(); // BUG-0450: not a sheet opened again meanwhile
      }
    } catch (e) {
      if (turn.current === mine) {
        setState(uploadFailure(e));
      }
    }
  };
  const mb = Math.round(rules.maxBytes / 1048576);
  const problemText: Record<AttachmentProblem, string> = {
    type: mode === 'pdf' ? t('resultPdfType', 'Choose a PDF file.') : t('resultPhotoType', 'Only photos (JPG, PNG) can be added here. For a PDF use Upload a PDF.'),
    size: t('attachSize', 'This file is larger than {{mb}} MB. Take the photo again at a lower resolution, or split the PDF.', { mb }),
    empty: mode === 'pdf' ? t('resultPdfEmpty', 'Choose the PDF first.') : t('resultPhotoEmpty', 'Take the photo first.'),
    caption: t('resultWhat', 'Say what the result is, e.g. "Chest X-ray report" or "CBC from City Lab".'),
  };
  const accept = modeRules.mimeTypes.join(',');
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={mode === 'pdf' ? t('resultPdfTitle', 'Upload a result PDF') : t('resultPhotoTitle', 'Photo of a result')}
      footer={
        <>
          <LeaveButton saving={state === 'uploading'} onLeave={onClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="primary" onClick={upload} disabled={!online || state === 'uploading' || state === 'preparing' || !file}>
            {state === 'uploading' ? t('uploading', 'Uploading…') : t('upload', 'Upload')}
          </Button>
        </>
      }
    >
      <div style={{ display: 'grid', gap: 10 }}>
        <div className={styles.uploadPick}>
          <Button variant="moss" onClick={() => inputRef.current?.click()} disabled={state === 'uploading' || state === 'preparing'}>
            {mode === 'pdf' ? t('choosePdf', 'Choose PDF') : file ? t('retakePhoto', 'Take again') : t('takePhoto', 'Take photo')}
          </Button>
          {mode === 'photo' ? (
            <input ref={inputRef} type="file" accept={accept} capture="environment" hidden data-testid="result-file" onChange={(e) => pick(e.target.files?.[0])} />
          ) : (
            <input ref={inputRef} type="file" accept={accept} hidden data-testid="result-file" onChange={(e) => pick(e.target.files?.[0])} />
          )}
        </div>
        {file ? (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {preview ? <img src={preview} alt="" className={styles.preview} /> : null}
            {file.name} · {(file.size / 1024).toFixed(0)} KB
          </p>
        ) : (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {mode === 'pdf'
              ? t('resultPdfLimits', 'PDF up to {{mb}} MB.', { mb })
              : t('resultPhotoLimits', 'JPG or PNG up to {{mb}} MB.', { mb })}
          </p>
        )}
        <Field
          label={t('resultWhatLabel', 'What is it?')}
          value={what}
          onChange={(e) => setWhat(e.target.value)}
          maxLength={200}
          autoComplete="off"
          hint={t('resultWhatHint', 'e.g. Chest X-ray report, CBC from City Lab, 3 Dec')}
        />
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {t('resultUploadNote', 'Added to the patient record now and listed under Results. The values are not read from the file: type them too if they should be flagged.')}
        </p>
        {!online ? <p className={kitStyles.small}>{t('attachOffline', 'Offline. Connect to upload.')}</p> : null}
        {state === 'preparing' ? (
          <p className={kitStyles.small} role="status" style={{ margin: 0 }}>
            {t('attachPreparing', 'Preparing the photo…')}
          </p>
        ) : null}
        {problem ? <Alert level="warning" role="alert" title={problemText[problem]} /> : null}
        <UploadFailureAlert failure={state} />
      </div>
    </Sheet>
  );
}

/** Photos / PDFs added as results, newest first; tap opens the file (same-origin, session cookie). */
export function ResultFiles({ files, prefix }: { files: Array<AttachmentItem>; prefix: string }) {
  const { t } = useTranslation();
  const strip = (c: string) => c.replace(new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:?\\s*`, 'i'), '');
  return (
    <ul className={notesStyles.thumbs} aria-label={t('resultFiles', 'Result files')}>
      {files.map((a) => {
        const url = attachmentBytesUrl(a.uuid);
        const image = a.family === 'IMAGE' || a.mimeType?.startsWith('image/');
        const name = strip(a.caption) || a.filename || '';
        return (
          <li key={a.uuid}>
            <a href={url} target="_blank" rel="noopener noreferrer" className={notesStyles.thumb} aria-label={t('openRecord', 'Open {{name}}', { name, interpolation: { escapeValue: false } })}>
              {image ? <img src={url} alt="" loading="lazy" /> : <span className={notesStyles.pdfTile}>PDF</span>}
              <span className={notesStyles.thumbCap}>{name}</span>
              {a.dateTime ? <span className={kitStyles.small}>{formatClinicalDateTime(a.dateTime, t)}</span> : null}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

/** A stand-in request for a typed result without an order (the results sheet needs a test and a patient). */
export function standaloneRequest(test: LabTest, patientUuid: string, patientName: string): LabRequest {
  return { uuid: '', test: test.display, conceptUuid: test.uuid, patientUuid, patientName, ordered: '', status: 'todo' };
}
