/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { isSaveConflict } from '../utils/client-uuid';
import { useKeyedClientUuids, useSaveOutcomeCopy } from '../hooks/useClientUuid';
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useSession } from '../utils/server-text';
import { Alert } from '../components/alert.component';
import { SectionError } from '../components/section.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { ChoiceList, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { keyMentions, useRevalidate } from '../resources/revalidate';
import {
  type AdtConfig,
  type PatientStay,
  type Ward,
  AdmitAfterRequestFailed,
  adtSupport,
  requestAdmission,
  useAdtConfig,
  useWards,
} from '../resources/ward.resource';
import { OfflineNote, type SaveError, SaveErrorAlert, toSaveError } from '../patient-summary/edit-common';
import styles from './chart.scss';

// TASK-0042 #7 (Lane A): admission can start on the phone. Patient menu "Admit to ward…" (or the assistant's "admit"
// target) opens this sheet: pick the ward (chips), then ONE tap: "Request admission" (the ward admits from its Requests
// tab, as a desktop disposition does) or, for users with ward.admit, "Admit now" (request + admission, 2 calls on the
// one tap). Needs an active visit. The ADMIT disposition and the admission-location concept come from this server's
// emrapi configuration; when they are missing the sheet says so and offers no write.

export interface AdmitSheetViewProps {
  open: boolean;
  onClose: () => void;
  patientName?: string;
  hasVisit: boolean | undefined;
  stay: PatientStay | null | undefined;
  wards: { data?: Array<Ward>; error?: Error; retry: () => void };
  config: { data?: AdtConfig; error?: Error; retry: () => void };
  online: boolean;
  canAdmitNow: boolean;
  onSave: (ward: Ward, now: boolean) => Promise<void>;
  /** TASK-0051 handoff: opened by the URL (`?open=admit`): system Back drops the query, which closes it. */
  routed?: boolean;
}

/** Presentational sheet (tests drive this; AdmitSheet below wires the data). */
export function AdmitSheetView({
  open,
  onClose,
  patientName,
  hasVisit: liveHasVisit,
  stay: liveStay,
  wards,
  config,
  online,
  canAdmitNow,
  onSave,
  routed,
}: AdmitSheetViewProps) {
  const { t } = useTranslation();
  const [to, setTo] = useState<string | undefined>();
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);
  const busy = useRef(false);
  // BUG-0240: the caller revalidates the inpatient list before the sheet closes, so `stay` turns non-null for THIS
  // admission while the sheet is still on screen. Freeze what the content depends on (stay, visit) when a save starts
  // and keep it frozen until the sheet opens again; a failed save unfreezes (a retry must see fresh facts).
  const [frozen, setFrozen] = useState<{ stay: PatientStay | null | undefined; hasVisit: boolean | undefined } | null>(null);
  useEffect(() => {
    if (open) {
      busy.current = false;
      setTo(undefined);
      setTouched(false);
      setError(null);
      setSaving(false);
      setFrozen(null);
    }
  }, [open]);
  const stay = frozen ? frozen.stay : liveStay;
  const hasVisit = frozen ? frozen.hasVisit : liveHasVisit;
  const support = adtSupport(config.data);
  const blocked = !config.data
    ? undefined
    : !support.request
      ? t('admitNotSetUp', 'Admission requests are not set up on this server. Ask your system admin to turn them on (admit disposition).')
      : stay
        ? t('admitAlreadyIn', '{{name}} is already admitted to {{ward}}. Use Transfer on the ward instead.', {
            name: patientName ?? '',
            ward: stay.wardName ?? '',
            interpolation: { escapeValue: false },
          })
        : hasVisit === false
          ? t('admitNeedsVisit', 'This patient has no active visit. Start a visit first, then admit.')
          : undefined;
  const ready = Boolean(config.data && wards.data && hasVisit !== undefined && stay !== undefined);
  const save = async (now: boolean) => {
    setTouched(true);
    const w = wards.data?.find((x) => x.uuid === to);
    if (!w || busy.current || !online || blocked) {
      return;
    }
    busy.current = true;
    setFrozen({ stay, hasVisit });
    setSaving(true);
    setError(null);
    try {
      await onSave(w, now);
      // saved: stay locked and frozen ("Saving…" until the sheet is gone; a second tap must not write again, and the
      // refreshed inpatient list must not turn into "already admitted"); reopening unlocks
      onClose();
    } catch (e) {
      setError(toSaveError(e));
      busy.current = false;
      setSaving(false);
      setFrozen(null);
    }
  };
  const disabled = saving || !online || !ready || Boolean(blocked);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      routed={routed}
      title={t('admitTitle', 'Admit to ward')}
      kicker={patientName}
      footer={
        <>
          <Button variant={canAdmitNow ? 'secondary' : 'primary'} onClick={() => save(false)} disabled={disabled} data-testid="admit-request">
            {saving ? t('saving', 'Saving…') : t('admitRequest', 'Request admission')}
          </Button>
          {canAdmitNow ? (
            <Button variant="primary" onClick={() => save(true)} disabled={disabled} data-testid="admit-now">
              {t('admitNow', 'Admit now')}
            </Button>
          ) : null}
        </>
      }
    >
      <div className={styles.t42aAdmitForm}>
        {config.error ? (
          <SectionError
            message={t('wardConfigFailed', "Admit, transfer and discharge settings didn't load. Try again.")}
            onRetry={config.retry}
            error={config.error}
          />
        ) : null}
        {wards.error ? <SectionError message={t('wardsFailed', "Wards didn't load. Try again.")} onRetry={wards.retry} error={wards.error} /> : null}
        {blocked ? <Alert level="info" role="status" title={blocked} /> : null}
        {!ready && !config.error && !wards.error ? (
          <SkeletonList rows={3} label={t('loadingWards', 'Loading wards')} />
        ) : wards.data && !blocked ? (
          wards.data.length ? (
            <fieldset style={{ border: 0, margin: 0, padding: 0 }}>
              <legend className={kitStyles.small}>{t('admitWhichWard', 'Which ward?')}</legend>
              <ChoiceList<string>
                label={t('admitWhichWard', 'Which ward?')}
                value={to}
                onChange={setTo}
                options={wards.data.map((w) => ({ key: w.uuid, label: w.name }))}
              />
              {touched && !to ? (
                <span role="alert" className={kitStyles.small}>
                  {t('wardChooseWard', 'Choose a ward.')}
                </span>
              ) : null}
            </fieldset>
          ) : (
            <Alert
              level="info"
              role="status"
              title={t('wardsEmpty', 'No wards are set up. Ask your system admin to tag the inpatient locations "Admission Location".')}
            />
          )
        ) : null}
        {!blocked && ready ? (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {canAdmitNow
              ? t('admitNote', 'Request admission: the ward admits the patient from its Requests list. Admit now: the patient is on the ward at once.')
              : t('admitNoteRequest', 'The ward sees the request and admits the patient.')}
          </p>
        ) : null}
        {!online ? <OfflineNote text={t('offlineWard', 'Offline. Connect to admit, transfer or discharge.')} /> : null}
        <SaveErrorAlert
          error={error}
          forbidden={t('noWardAccess', "You don't have access to admit, transfer or discharge. Ask your clinic admin if you need it.")}
          failed={t('wardNotSaved', 'Not saved. Try again.')}
        />
      </div>
    </Sheet>
  );
}

/** Wired sheet: loads wards + emrapi configuration only while open. */
export function AdmitSheet({
  open,
  onClose,
  patientUuid,
  patientName,
  visitUuid,
  hasVisit,
  stay,
  online,
  canAdmitNow,
  routed,
}: {
  open: boolean;
  onClose: () => void;
  patientUuid: string;
  patientName?: string;
  visitUuid?: string;
  hasVisit: boolean | undefined;
  stay: PatientStay | null | undefined;
  online: boolean;
  canAdmitNow: boolean;
  /** Opened by `?open=admit` (TASK-0051 handoff): Back drops the query instead of being taken by the sheet. */
  routed?: boolean;
}) {
  const { t } = useTranslation();
  const session = useSession();
  const revalidate = useRevalidate();
  // TASK-0052 (ADR 0014): the request and the admission each keep one uuid per ward chosen, across retries
  const admitIds = useKeyedClientUuids(patientUuid);
  const outcome = useSaveOutcomeCopy();
  const wards = useWards();
  const config = useAdtConfig(open);
  return (
    <AdmitSheetView
      open={open}
      onClose={onClose}
      patientName={patientName}
      hasVisit={hasVisit}
      stay={stay}
      wards={wards}
      config={config}
      online={online}
      canAdmitNow={canAdmitNow}
      routed={routed}
      onSave={async (ward, now) => {
        const who = { providerUuid: session?.currentProvider?.uuid };
        const refresh = () =>
          revalidate((key) => keyMentions(key, '/emrapi/inpatient/') || keyMentions(key, '/admissionLocation') || keyMentions(key, patientUuid));
        let res: 'saved' | 'already-saved';
        try {
          res = await requestAdmission({ patientUuid, visitUuid: visitUuid! }, ward.uuid, session?.sessionLocation?.uuid, config.data ?? {}, who, now, (step) =>
            admitIds.get(ward.uuid, step),
          );
          admitIds.renew(ward.uuid);
        } catch (e) {
          if (isSaveConflict(e)) {
            admitIds.renew(ward.uuid);
          }
          if (e instanceof AdmitAfterRequestFailed) {
            // the request is saved (keeps its uuid out of the way); the admission is the ward's to do now
            admitIds.renew(ward.uuid);
            await refresh();
            showToast(t('admitOnlyRequested', 'Admission requested, but not admitted yet. The ward can admit from its Requests list.'), 'warning');
            return;
          }
          throw e;
        }
        await refresh();
        if (res === 'already-saved') {
          outcome.announce(res, false, '');
          return;
        }
        showToast(
          now
            ? t('admitDoneToast', '{{name}} admitted to {{ward}}.', {
                name: patientName ?? '',
                ward: ward.name,
                interpolation: { escapeValue: false },
              })
            : t('admitRequestedToast', 'Admission to {{ward}} requested.', {
                ward: ward.name,
                interpolation: { escapeValue: false },
              }),
        );
      }}
    />
  );
}
