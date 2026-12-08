/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { Alert } from './alert.component';
import { SectionError } from './section.component';
import { Button, Label, kitStyles } from '../kit/primitives.component';
import { ChoiceList, SkeletonList } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { showToast } from '../kit/overlays.component';
import { type VisitType, startVisit, useRefreshVisits, useVisitTypes } from '../resources/visit.resource';
import { httpStatus } from '../utils/errors';
import { formatClinicalDateTime } from '../utils/format';
import { useShowButton } from '../shell/buttons';

type WriteError = 'forbidden' | 'failed' | null;

function useWriteErrorText() {
  const { t } = useTranslation();
  return (e: WriteError, what: 'start' | 'end') =>
    e === 'forbidden'
      ? what === 'start'
        ? t('noStartVisitAccess', "You don't have access to start visits. Ask your clinic admin if you need it.")
        : t('noEndVisitAccess', "You don't have access to end visits. Ask your clinic admin if you need it.")
      : what === 'start'
        ? t('visitNotStarted', "The visit didn't start. Check your connection and try again.")
        : t('visitNotEnded', "The visit didn't end. Check your connection and try again.");
}

/**
 * "Start a visit?" (W-08, J4.6, vitals-capture.md): visit type picker (config default pre-selected), at the
 * session location. One tap on "Start visit" creates it. Nothing happens until that tap.
 */
export function StartVisitSheet({
  open,
  onClose,
  purpose,
  patientName,
  locationName,
  visitTypes,
  defaultVisitTypeUuid,
  online,
  onStart,
}: {
  open: boolean;
  onClose: () => void;
  /** Why a visit is needed here ("to record vitals"), shown in the title. */
  purpose?: 'vitals' | 'note' | 'order' | 'form' | 'general';
  patientName?: string;
  locationName?: string;
  visitTypes: TrackedResult<Array<VisitType>>;
  defaultVisitTypeUuid?: string;
  online: boolean;
  onStart: (visitTypeUuid: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const errText = useWriteErrorText();
  const types = visitTypes.data ?? [];
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<WriteError>(null);
  const typeKey = types.map((v) => v.uuid).join(',');
  useEffect(() => {
    if (open) {
      setError(null);
    }
  }, [open]);
  useEffect(() => {
    if (open) {
      const ids = typeKey ? typeKey.split(',') : [];
      setPicked((p) => p ?? (defaultVisitTypeUuid && ids.includes(defaultVisitTypeUuid) ? defaultVisitTypeUuid : ids.length === 1 ? ids[0] : undefined));
    }
  }, [open, typeKey, defaultVisitTypeUuid]);

  const title =
    purpose === 'vitals'
      ? t('startVisitForVitals', 'Start a visit to record vitals?')
      : purpose === 'note'
        ? t('startVisitForNote', 'Start a visit to write a note?')
        : purpose === 'order'
          ? t('startVisitForOrder', 'Start a visit to place an order?')
          : purpose === 'form'
            ? t('startVisitForForm', 'Start a visit to fill a form?')
            : t('startVisitQ', 'Start a visit?');
  const reason = !online
    ? t('offlineStartVisit', 'Offline. Connect to start a visit.')
    : !locationName
      ? t('noLocationStartVisit', 'Choose your work location on More first. Visits are started at your location.')
      : !picked
        ? t('pickVisitType', 'Pick a visit type.')
        : undefined;

  const start = async () => {
    if (!picked || reason) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onStart(picked);
      onClose();
    } catch (e) {
      setError(httpStatus(e) === 403 ? 'forbidden' : 'failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      kicker={patientName}
      title={title}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('cancel', 'Cancel')}
          </Button>
          <Button variant="primary" onClick={start} disabled={busy || Boolean(reason)}>
            {busy ? t('starting', 'Starting…') : t('startVisit', 'Start visit')}
          </Button>
        </>
      }
    >
      <p className={kitStyles.small}>
        {locationName
          ? t('visitStartsNowAt', 'The visit starts now at {{location}}. Vitals and notes are saved to it.', { location: locationName })
          : t('visitStartsNow', 'The visit starts now. Vitals and notes are saved to it.')}
      </p>
      {error ? <Alert level="critical" role="alert" title={errText(error, 'start')} /> : null}
      {visitTypes.error ? (
        <SectionError message={t('visitTypesFailed', "Visit types didn't load. Try again.")} onRetry={visitTypes.retry} />
      ) : !visitTypes.data ? (
        <SkeletonList rows={3} label={t('loadingVisitTypes', 'Loading visit types')} />
      ) : types.length === 0 ? (
        <Alert level="warning" title={t('noVisitTypes', 'No visit types are set up. Ask your clinic admin.')} />
      ) : (
        <>
          <Label as="p">{t('visitType', 'Visit type')}</Label>
          <ChoiceList label={t('visitType', 'Visit type')} options={types.map((v) => ({ key: v.uuid, label: v.name }))} value={picked} onChange={setPicked} />
        </>
      )}
      {reason && reason !== t('pickVisitType', 'Pick a visit type.') ? <Alert level="info" role="status" title={reason} /> : null}
    </Sheet>
  );
}

/** "End this visit?" confirm (W-08). Destructive-ish: the danger button is never bottom-right of the screen. */
export function EndVisitSheet({
  open,
  onClose,
  visit,
  patientName,
  online,
  onEnd,
}: {
  open: boolean;
  onClose: () => void;
  visit: { type: string; started?: string } | null | undefined;
  patientName?: string;
  online: boolean;
  onEnd: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const errText = useWriteErrorText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<WriteError>(null);
  useEffect(() => {
    if (open) {
      setError(null);
    }
  }, [open]);
  const end = async () => {
    setBusy(true);
    setError(null);
    try {
      await onEnd();
      onClose();
    } catch (e) {
      setError(httpStatus(e) === 403 ? 'forbidden' : 'failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={open}
      onClose={onClose}
      kicker={patientName}
      title={t('endVisitQ', 'End this visit?')}
      footer={
        <>
          <Button variant="danger" onClick={end} disabled={busy || !online}>
            {busy ? t('ending', 'Ending…') : t('endVisit', 'End visit')}
          </Button>
          <Button variant="primary" onClick={onClose} disabled={busy}>
            {t('keepVisitOpen', 'Keep visit open')}
          </Button>
        </>
      }
    >
      {visit ? (
        <p className={kitStyles.small}>
          {t('endVisitBody', '{{type}}, started {{when}}. After it ends, new vitals and notes need a new visit.', {
            type: visit.type,
            when: formatClinicalDateTime(visit.started, t),
          })}
        </p>
      ) : null}
      {!online ? <Alert level="info" role="status" title={t('offlineEndVisit', 'Offline. Connect to end the visit.')} /> : null}
      {error ? <Alert level="critical" role="alert" title={errText(error, 'end')} /> : null}
    </Sheet>
  );
}

export interface VisitStartProps {
  visitTypes: TrackedResult<Array<VisitType>>;
  defaultVisitTypeUuid?: string;
  locationName?: string;
  onStart: (visitTypeUuid: string) => Promise<void>;
}

/** TASK-0027 item 6: a patient recorded as deceased (FHIR deceasedBoolean / deceasedDateTime). */
export function isDeceased(p: unknown): boolean {
  const x = p as { deceasedBoolean?: boolean; deceasedDateTime?: string } | null | undefined;
  return Boolean(x?.deceasedBoolean || x?.deceasedDateTime);
}

/** No "Start visit" for a deceased patient (research §7c; O3 does the same). Notes and Bill stay available. */
export function unlessDeceased(p: unknown, visitStart: VisitStartProps): VisitStartProps | undefined {
  return isDeceased(p) ? undefined : visitStart;
}

/** Container wiring for the sheet: visit types, config default, session location, the POST, a toast. */
export function useVisitStart(patientUuid: string): VisitStartProps {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const visitTypes = useVisitTypes();
  const location = session?.sessionLocation;
  const refresh = useRefreshVisits();
  return {
    visitTypes,
    defaultVisitTypeUuid: config.visit?.defaultVisitTypeUuid,
    locationName: location?.display,
    onStart: async (visitTypeUuid) => {
      await startVisit({ patientUuid, visitTypeUuid, locationUuid: location!.uuid });
      await refresh(patientUuid);
      showToast(t('visitStartedToast', 'Visit started.'));
    },
  };
}

/**
 * "No active visit" (W-08): says why, offers "Start visit". With autoOpen the sheet opens once on arrival, so
 * starting costs one tap (J4.6 budget +1). The user can cancel and still read the screen.
 */
export function NoActiveVisit({
  purpose,
  patientName,
  online,
  visitStart,
  autoOpen = false,
}: {
  purpose: 'vitals' | 'note' | 'order' | 'form';
  patientName?: string;
  online: boolean;
  visitStart?: VisitStartProps;
  autoOpen?: boolean;
}) {
  const { t } = useTranslation();
  const show = useShowButton();
  // visit.start = 0 for this persona: say why, but offer no Start visit (button or auto-opened sheet)
  const canStart = Boolean(visitStart) && show('visit.start');
  const [open, setOpen] = useState(Boolean(autoOpen && canStart && online));
  return (
    <>
      <Alert
        level="warning"
        title={t('noActiveVisit', 'No active visit')}
        actions={
          canStart ? (
            <Button variant="moss" onClick={() => setOpen(true)}>
              {t('startVisit', 'Start visit')}
            </Button>
          ) : undefined
        }
      >
        {purpose === 'vitals'
          ? t('needVisitBodyPhone', 'Vitals are saved to the current visit. Start a visit, then save.')
          : purpose === 'order'
            ? t('needVisitOrderBodyPhone', 'Orders are placed in the current visit. Start a visit, then sign.')
            : purpose === 'form'
              ? t('needVisitFormBodyPhone', 'Forms are saved to the current visit. Start a visit, then fill the form.')
              : t('needVisitNoteBodyPhone', 'Notes are saved to the current visit. Start a visit, then save.')}
      </Alert>
      {visitStart ? (
        <StartVisitSheet
          open={open}
          onClose={() => setOpen(false)}
          purpose={purpose}
          patientName={patientName}
          online={online}
          locationName={visitStart.locationName}
          visitTypes={visitStart.visitTypes}
          defaultVisitTypeUuid={visitStart.defaultVisitTypeUuid}
          onStart={visitStart.onStart}
        />
      ) : null}
    </>
  );
}
