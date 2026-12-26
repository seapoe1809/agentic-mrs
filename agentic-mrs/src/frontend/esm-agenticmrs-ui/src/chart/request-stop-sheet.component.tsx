/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from '../components/leave-button.component';
import { NotConfirmed } from '../components/not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { useTranslation } from '../utils/i18n';
import { usePatientByUuid } from '../utils/server-text';
import { Alert } from '../components/alert.component';
import { ChipChoices } from '../components/chip-pick.component';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import { CosignerPicker } from '../components/cosigner-picker.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { Field } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import { type Cosigner, STOP_REASON_MAX, type StopRequestErrorKind, stopRequestError } from '../resources/pending-order.resource';

// TASK-0079 (cycle 8b, docs/design/screens/cosign.md "Request stop"): the nurse asks a doctor to stop an active order.
// One sheet: the order, a reason (chips + Other, required), the cosigning doctor (pre-filled as on Send for cosign) and
// Send for cosign. Nothing stops until the doctor cosigns. The write itself is the caller's (chart/use-stop-order.ts).

/** Reason chips (the words are sent as the order's stop reason). "Other" asks for the nurse's own words. */
export const STOP_REASONS = ['refused', 'sideEffect', 'notNeeded', 'duplicate', 'other'] as const;
export type StopReasonKey = (typeof STOP_REASONS)[number];

export interface RequestStopSheetProps {
  open: boolean;
  /** The order's name and its dosing / order line (as on the row). */
  title?: string;
  line?: string;
  online: boolean;
  /** Uuid of the order to stop. */
  item?: string;
  /** Why it cannot be sent now (no visit, no provider record). */
  blocked?: string;
  path?: string;
  visitUuid?: string;
  onClose: () => void;
  /** The Send for cosign tap. Resolves when the server has the request; rejects with its error. */
  onSend: (reason: string, cosigner: Cosigner) => Promise<void>;
  /** 400 stopNotActive: the order ended meanwhile (reload the list). */
  onStale?: () => void;
}

function RequestStopSheetBody({ open, title, line, online, blocked, path, visitUuid, onClose, onSend, onStale }: RequestStopSheetProps) {
  const { t } = useTranslation();
  const [key, setKey] = useState<StopReasonKey | undefined>(undefined);
  const [other, setOther] = useState('');
  const [cosigner, setCosigner] = useState<Cosigner | null>(null);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ kind: StopRequestErrorKind; detail?: string } | null>(null);
  const inFlight = useRef(false);
  const words: Record<StopReasonKey, string> = {
    refused: t('stopReasonRefused', 'Patient refused'),
    sideEffect: t('stopReasonSideEffect', 'Side effect'),
    notNeeded: t('stopReasonNotNeeded', 'No longer needed'),
    duplicate: t('stopReasonDuplicate', 'Ordered twice'),
    other: t('other', 'Other'),
  };
  const reason = key === 'other' ? other.trim() : key ? words[key] : '';
  // BUG-0420: which patient, as on Return, Withdraw and Give dose. The sheet opens on this patient's chart only (Orders,
  // Medicines, Summary), whose route names the patient; the read is the chart's own cached one.
  const { patientUuid } = useParams();
  const { patient } = usePatientByUuid(open ? patientUuid : undefined);
  const patientName = patient ? displayName(patient as BannerPatient) : '';
  const offline = !online ? t('offlineStopRequest', 'Offline. Connect to send a stop request.') : undefined;
  const note = offline ?? blocked;

  const [unsure, setUnsure] = useState(false); // the reply was lost and nothing could be read back
  const reset = () => {
    setKey(undefined);
    setOther('');
    setTried(false);
    setError(null);
  };
  const close = () => {
    if (!inFlight.current) {
      reset(); // BUG-0475: closed while sending: this order opened again still says "Sending…"
    }
    onClose();
  };
  const send = async () => {
    if (inFlight.current || note) {
      return;
    }
    setTried(true);
    if (!reason || !cosigner) {
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await onSend(reason.slice(0, STOP_REASON_MAX), cosigner);
      inFlight.current = false;
      reset();
      onClose();
    } catch (e) {
      setUnsure(isNotConfirmed(e));
      const err = stopRequestError(e);
      setError(err);
      if (err.kind === 'notActive') {
        onStale?.();
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const errorTitle = !error
    ? undefined
    : error.kind === 'duplicate'
      ? t('stopRequestDuplicate', 'Not sent. A stop request for this order is already waiting for cosign. See Awaiting cosign above the orders.')
      : error.kind === 'notActive'
        ? t('stopRequestNotActive', 'Not sent. This order is no longer active, so there is nothing to stop. The list is reloading.')
        : error.kind === 'forbidden'
          ? t('stopRequestForbidden', "You don't have access to ask for a stop. Ask your clinic admin if you need it.")
          : error.kind === 'conflict'
            ? t('stopRequestConflict', 'Not sent. The server could not confirm it, so it was not sent again. Check Tasks, Sent for cosign, then try once more.')
            : error.kind === 'refused'
              ? error.detail
                ? t('sendCosignRefused', 'Not sent. The server said: {{detail}}', { detail: error.detail, interpolation: { escapeValue: false } })
                : t('stopRequestRefusedPlain', 'Not sent. The server refused it. Check the order and the cosigning doctor, then try again.')
              : t('stopRequestFailed', 'Not sent. The server did not respond. Try again: it is sent once, so it is never sent twice.');

  return (
    <Sheet
      open={open}
      onClose={close}
      title={t('requestStop', 'Request stop')}
      kicker={patientName || undefined}
      footer={
        <>
          <LeaveButton saving={busy} onLeave={close}>
            {t('keepOrder', 'Keep order')}
          </LeaveButton>
          <Button variant="primary" onClick={() => void send()} disabled={busy || Boolean(note)}>
            {busy ? t('sendingCosign', 'Sending…') : t('sendForCosign', 'Send for cosign')}
          </Button>
        </>
      }
    >
      {open ? (
        <div style={{ display: 'grid', gap: 12 }}>
          <p style={{ margin: 0 }}>
            <b>{title}</b>
            {line ? <span className={kitStyles.small}> · {line}</span> : null}
          </p>
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {t('stopRequestHint', 'The order stays active until the doctor cosigns. Nothing changes before that.')}
          </p>
          <ChipChoices<StopReasonKey>
            label={t('stopRequestWhy', 'Why stop it?')}
            options={STOP_REASONS.map((k) => ({ key: k, label: words[k] }))}
            value={key}
            onChange={(k) => {
              setKey(k);
              setError(null);
            }}
            error={tried && !key ? t('stopRequestChooseReason', 'Choose a reason.') : undefined}
          />
          {key === 'other' ? (
            <Field
              label={t('cosignReturnReason', 'Reason (required)')}
              value={other}
              onChange={(e) => setOther(e.target.value)}
              maxLength={STOP_REASON_MAX}
              disabled={busy}
              error={tried && !other.trim() ? t('stopRequestWriteReason', 'Write the reason.') : undefined}
            />
          ) : null}
          <div data-testid="cosign-box">
            <CosignerPicker
              path={path}
              visitUuid={visitUuid}
              online={online}
              value={cosigner}
              onChange={(c) => setCosigner(c)}
              error={tried && !cosigner ? t('cosignChooseWho', 'Choose who cosigns.') : undefined}
              disabled={busy}
            />
          </div>
          {note ? <Alert level="warning" role="status" title={note} /> : null}
          {errorTitle && unsure ? <NotConfirmed safeAgain /> : errorTitle ? <Alert level="critical" role="alert" title={errorTitle} /> : null}
        </div>
      ) : null}
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const RequestStopSheet = perOpening(RequestStopSheetBody, (p) => ({ open: p.open, item: p.item }));
