/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useNone } from '../hooks/useNone';
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from '../components/leave-button.component';
import { NotConfirmed } from '../components/not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { useTranslation } from '../utils/i18n';
import { Alert } from '../components/alert.component';
import { Avatar, Button, kitStyles } from '../kit/primitives.component';
import { Skeleton } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import type { ContactDetails } from '../resources/patient-details.resource';
import { type PatientPhoto, type PhotoProblem, type PhotoRules, checkPhoto } from '../resources/patient-photo.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { httpStatus } from '../utils/errors';
import { formatDisplayDate } from '../utils/format';
import styles from './patient-chart.scss';

// TASK-0029: tap the patient's avatar -> photo (camera or upload) and the identity details (name/sex/birth, phone,
// address, primary care provider), each one tap from here. Every save is its own explicit tap.

export interface IdentitySheetProps {
  open: boolean;
  onClose: () => void;
  patientUuid: string;
  name: string;
  /** "F · 35 y · 14 Feb 1991 · TEST-000123" */
  meta: string;
  photo: TrackedResult<PatientPhoto | null>;
  contact: TrackedResult<ContactDetails>;
  /** Primary care provider (TASK-0031 contract); undefined = not available on this server. */
  pcp?: TrackedResult<{ name: string } | null>;
  online: boolean;
  rules: PhotoRules;
  canPhoto: boolean;
  canEditName: boolean;
  canEditContact: boolean;
  canEditPcp?: boolean;
  /** Resize + upload; resolves when saved. */
  onSavePhoto: (file: File) => Promise<void>;
  onEditName: () => void;
  onEditContact: () => void;
  onEditPcp?: () => void;
}

function DetailRow({ label, value, action }: { label: string; value: React.ReactNode; action?: React.ReactNode }) {
  return (
    <li className={styles.detailRow}>
      <span>
        <span className={styles.detailLabel}>{label}</span>
        <span className={styles.detailValue}>{value}</span>
      </span>
      {action ?? <span />}
    </li>
  );
}

function IdentitySheetBody(props: IdentitySheetProps) {
  const { open, onClose, name, meta, photo, contact, pcp, online, rules, onSavePhoto } = props;
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const cameraRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [problem, setProblem] = useState<PhotoProblem | null>(null);
  const [state, setState] = useState<'idle' | 'saving' | 'failed' | 'unknown' | 'forbidden'>('idle');

  useEffect(() => {
    if (!open) {
      setFile(null);
      setProblem(null);
      setState('idle');
    }
  }, [open]);
  useEffect(() => {
    if (file && typeof URL.createObjectURL === 'function') {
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
    // size is checked after resizing (a camera photo is shrunk on the phone); only the type is checked here
    const p = checkPhoto({ type: f.type, size: f.size || 1 }, { ...rules, maxBytes: Number.MAX_SAFE_INTEGER });
    setProblem(p);
    setState('idle');
    setFile(p ? null : f);
  };
  const save = async () => {
    if (!file) {
      setProblem('empty');
      return;
    }
    setState('saving');
    try {
      await onSavePhoto(file);
      onClose();
    } catch (e) {
      if ((e as Error)?.message === 'photo-too-big') {
        setProblem('size');
        setState('idle');
      } else {
        setState(httpStatus(e) === 403 ? 'forbidden' : isNotConfirmed(e) ? 'unknown' : 'failed');
      }
    }
  };
  const problemText: Record<PhotoProblem, string> = {
    type: t('photoType', 'Only photos (JPG or PNG) can be used.'),
    size: t('photoSize', 'This photo is larger than {{mb}} MB. Take it again.', { mb: Math.round(rules.maxBytes / 1048576) }),
    empty: t('photoEmpty', 'Take a photo or choose one first.'),
  };
  const c = contact.data;
  const address = c
    ? [c.address.address1, c.address.address2, [c.address.cityVillage, c.address.stateProvince, c.address.postalCode].filter(Boolean).join(', '), c.address.country]
        .filter(Boolean)
        .join(' · ')
    : '';
  const saving = state === 'saving';
  const current = photo.data;

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={t('patientPhotoAndDetails', 'Photo and details')}
      footer={
        file ? (
          <>
            <LeaveButton saving={saving} onLeave={onClose} onClick={() => setFile(null)}>
              {t('cancel', 'Cancel')}
            </LeaveButton>
            <Button variant="primary" onClick={save} disabled={saving || !online}>
              {saving ? t('saving', 'Saving…') : t('savePhoto', 'Save photo')}
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>{t('done', 'Done')}</Button>
        )
      }
    >
      <div className={styles.formGrid}>
        <div className={styles.photoRow}>
          {preview ? (
            <img src={preview} alt={t('newPhotoOf', 'New photo of {{name}}', { name })} className={styles.photoBig} />
          ) : current ? (
            <img src={current.src} alt={t('photoOf', 'Photo of {{name}}', { name })} className={styles.photoBig} />
          ) : photo.isLoading ? (
            <Skeleton width={112} height={112} radius="28px" />
          ) : (
            <Avatar name={name} toneKey={props.patientUuid} size="lg" className={styles.photoInitials} />
          )}
          <div style={{ display: 'grid', gap: 6 }}>
            <p style={{ margin: 0, fontWeight: 600, overflowWrap: 'anywhere' }}>{name}</p>
            <p className={kitStyles.small} style={{ margin: 0 }}>
              {meta}
            </p>
            {current?.dateTime && !preview ? (
              <p className={kitStyles.small} style={{ margin: 0 }}>
                {t('photoTaken', 'Photo from {{date}}', { date: formatDisplayDate(current.dateTime) })}
              </p>
            ) : null}
          </div>
        </div>
        {props.canPhoto ? (
          <div className={styles.photoActions}>
            <Button variant="moss" onClick={() => cameraRef.current?.click()} disabled={saving}>
              {current || preview ? t('retakePhoto', 'Take new photo') : t('takePhoto', 'Take photo')}
            </Button>
            <Button onClick={() => fileRef.current?.click()} disabled={saving}>
              {t('uploadPhoto', 'Upload photo')}
            </Button>
            <input ref={cameraRef} type="file" accept="image/*" capture="user" hidden data-testid="photo-camera" onChange={(e) => pick(e.target.files?.[0])} />
            <input ref={fileRef} type="file" accept={rules.mimeTypes.join(',')} hidden data-testid="photo-file" onChange={(e) => pick(e.target.files?.[0])} />
          </div>
        ) : null}
        {file ? <p className={kitStyles.small}>{t('photoReview', 'Check it is the right person, then tap Save photo.')}</p> : null}
        {!online && props.canPhoto ? <p className={kitStyles.small}>{t('photoOffline', 'Offline. Connect to save a photo.')}</p> : null}
        {photo.error && !current ? <p className={kitStyles.small}>{t('photoFailed', "The photo didn't load.")}</p> : null}
        {problem ? <Alert level="warning" role="alert" title={problemText[problem]} /> : null}
        {state === 'unknown' ? <NotConfirmed safeAgain /> : null}
        {state === 'failed' ? <Alert level="critical" role="alert" title={t('photoNotSaved', 'Photo not saved. The server did not respond. Try again.')} /> : null}
        {state === 'forbidden' ? (
          <Alert level="critical" role="alert" title={t('photoForbidden', "You don't have access to change the photo. Ask your clinic admin.")} />
        ) : null}

        <ul className={styles.detailList} aria-label={t('patientDetails', 'Patient details')}>
          <DetailRow
            label={t('nameSexBirth', 'Name, sex and birth')}
            value={name}
            action={
              props.canEditName ? (
                <Button size="sm" variant="ghost" onClick={props.onEditName} aria-label={t('editNameSexBirth', 'Edit name, sex and birth')}>
                  {t('edit', 'Edit')}
                </Button>
              ) : undefined
            }
          />
          <DetailRow
            label={t('phone', 'Phone')}
            value={contact.error && !c ? t('notLoaded', "Didn't load") : !c ? '…' : c.phone || none.say(t('notRecorded', 'Not recorded'))}
            action={
              props.canEditContact && c ? (
                <Button size="sm" variant="ghost" onClick={props.onEditContact} aria-label={t('editPhoneAddress', 'Edit phone and address')}>
                  {c.phone ? t('edit', 'Edit') : t('add', 'Add')}
                </Button>
              ) : undefined
            }
          />
          <DetailRow
            label={t('address', 'Address')}
            value={contact.error && !c ? t('notLoaded', "Didn't load") : !c ? '…' : address || none.say(t('notRecorded', 'Not recorded'))}
          />
          {pcp ? (
            <DetailRow
              label={t('primaryCareProvider', 'Primary care provider')}
              value={pcp.error && pcp.data === undefined ? t('notLoaded', "Didn't load") : pcp.data === undefined ? '…' : pcp.data?.name || none.say(t('notRecorded', 'Not recorded'))}
              action={
                props.canEditPcp && props.onEditPcp && pcp.data !== undefined ? (
                  <Button size="sm" variant="ghost" onClick={props.onEditPcp} aria-label={t('changePcp', 'Change primary care provider')}>
                    {pcp.data ? t('change', 'Change') : t('add', 'Add')}
                  </Button>
                ) : undefined
              }
            />
          ) : null}
        </ul>
      </div>
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const IdentitySheet = perOpening(IdentitySheetBody, (p) => ({ open: p.open }));
