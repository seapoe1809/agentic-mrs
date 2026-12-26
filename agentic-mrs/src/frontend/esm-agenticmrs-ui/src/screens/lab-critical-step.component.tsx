/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef, useState } from 'react';
import { type SaveSpot, useSaveSpot } from '../hooks/useSaveSpot';
import { useTranslation } from '../utils/i18n';
import { Alert, AlertBadge } from '../components/alert.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { ChoiceList, Field } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import {
  type CriticalEntry,
  type CriticalNotice,
  type CriticalNotificationConfig,
  type CriticalNotificationInput,
  type LabRequest,
  type NoticesResult,
  NOTIFY_NOTE_MAX,
  NOTIFY_PERSON_MAX,
  alreadyRecorded,
  noticesForOrder,
  notifyTime,
} from '../resources/lab-worklist.resource';
import { OfflineNote, type SaveError, SaveErrorAlert, toSaveError } from '../patient-summary/edit-common';
import { formatClinicalDateTime } from '../utils/format';
import { useUserPersonNames } from '../resources/user-names.resource';
import editStyles from '../patient-summary/summary-edit.scss';
import screenStyles from './screens.scss';

/** "Serum potassium 6.9 mmol/L, critically high" (words, not only colour). */
export function useCriticalWords() {
  const { t } = useTranslation();
  return (c: CriticalEntry) =>
    t('labCriticalLine', '{{name}} {{value}} {{units}}, {{flag}}', {
      name: c.name,
      value: c.value,
      units: c.units ?? '',
      flag: c.flag === 'critical-high' ? t('criticallyHigh', 'critically high') : t('criticallyLow', 'critically low'),
      interpolation: { escapeValue: false },
    }).replace(/\s+,/, ',');
}

/** Order and concept names can differ only in case or spacing ("Serum potassium" / "Serum Potassium "). */
export const sameName = (a: string, b: string) => a.trim().replace(/\s+/g, ' ').toLowerCase() === b.trim().replace(/\s+/g, ' ').toLowerCase();

/** A method's label in the user's language (the knowledgebase label is the default). */
export function useMethodLabel() {
  const { t } = useTranslation();
  return (m: { id?: string; label: string }) => (m.id ? t(`labNotifyMethod_${m.id}`, m.label) : m.label);
}

/** TASK-0046: one stored notification in words: "Told Dr X · 15 Dec, 10:42 · Telephone · read back" + "Recorded by …". */
export function useNoticeWords(cfg: CriticalNotificationConfig | null, now?: Date, personNames: Record<string, string> = {}) {
  const { t } = useTranslation();
  const methodLabel = useMethodLabel();
  return (n: CriticalNotice) => {
    // BUG-0065: the recorder's person name once resolved; the username meanwhile / if it can't be read
    const recorder = (n.byUserUuid && personNames[n.byUserUuid]) || n.by;
    const method = cfg?.methods.find((m) => m.uuid === n.methodUuid);
    const how = method ? methodLabel(method) : n.methodLabel;
    // read-back is said for verbal methods (and whenever it was ticked); never only a colour or an icon
    const readBack = n.readBack ? t('labReadBackYes', 'read back') : n.verbal !== false ? t('labReadBackNo', 'not read back') : '';
    const line = [
      t('labToldWho', 'Told {{who}}', { who: n.person || t('someoneWord', 'someone'), interpolation: { escapeValue: false } }),
      formatClinicalDateTime(n.at, t, now),
      how,
      readBack,
    ]
      .filter(Boolean)
      .join(' · ');
    return { line, by: recorder ? t('labRecordedBy', 'Recorded by {{who}}', { who: recorder, interpolation: { escapeValue: false } }) : undefined, note: n.note };
  };
}

/** The stored notifications of one order, newest first; old fulfillerComment records are shown by the caller. */
export function NoticeLines({ notices, cfg, now }: { notices: Array<CriticalNotice>; cfg: CriticalNotificationConfig | null; now?: Date }) {
  const names = useUserPersonNames(notices.map((n) => n.byUserUuid));
  const words = useNoticeWords(cfg, now, names);
  return (
    <ul style={{ margin: 0, paddingLeft: 0, listStyle: 'none', display: 'grid', gap: 6 }}>
      {notices.map((n) => {
        const w = words(n);
        return (
          <li key={n.uuid}>
            <span style={{ color: 'var(--ink)' }}>{w.line}</span>
            {w.note ? <span className={kitStyles.small} style={{ display: 'block' }}>“{w.note}”</span> : null}
            {w.by ? <span className={kitStyles.small} style={{ display: 'block' }}>{w.by}</span> : null}
          </li>
        );
      })}
    </ul>
  );
}

const noNotices = (): NoticesResult => ({ data: [], isLoading: false, retry: () => undefined });

/**
 * TASK-0042 #2 / TASK-0046: a critical value was just saved at the bench. The sheet says it in words, names who ordered
 * the test, and records who the lab technician told, how, when, and whether they read the value back (CAP GEN.41320 /
 * GEN.41330; TJC NPSG.02.03.01; CLSI GP47; ISO 15189 7.4.1.3). ONE write (an obs group on the lab order, ADR 0010) on
 * "I told them". Draft rule: on a verbal method without the read-back tick the sheet asks once ("Save without
 * read-back") and never blocks. Telling is not the clinician acknowledging: the result stays on their list.
 * Closing without recording leaves the result saved (it already is) and the request done.
 * BUG-0064: `again` opens the same step from a Done request ("I told someone else", e.g. the first doctor did not answer
 * and the doctor on call was told): no values are re-shown, the earlier records are listed, and it is the same one write.
 * BUG-0067: a full sheet with a docked footer, so the record button is on screen when the sheet opens.
 */
export function LabCriticalStep({
  request,
  criticals,
  online,
  onClose,
  onRecord,
  onMessage,
  notification,
  useNotices = noNotices,
  now,
  again = false,
}: {
  request: LabRequest | null;
  criticals: Array<CriticalEntry>;
  online: boolean;
  onClose: () => void;
  onRecord: (r: LabRequest, input: CriticalNotificationInput, say?: SaveSpot['toast']) => Promise<void>;
  /** Absent = no Message button (e.g. messages off). */
  onMessage?: (r: LabRequest) => void;
  /** Served config `criticalNotification`; null = not set up (nothing can be recorded, the sheet says so). */
  notification: CriticalNotificationConfig | null;
  /** This patient's stored notifications (to show "already recorded" and to stop a second record on a retry). */
  useNotices?: (patientUuid: string | undefined) => NoticesResult;
  now?: () => Date;
  /** BUG-0064: opened from a Done request to record one more person told (no critical values passed in). */
  again?: boolean;
}) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(undefined); // BUG-0450
  const shown = useRef<string | undefined>(undefined);
  shown.current = request?.uuid;
  const words = useCriticalWords();
  const methodLabel = useMethodLabel();
  const cfg = notification;
  const defaultMethod = () => (cfg?.methods.find((m) => m.id === cfg.defaultMethod) ?? cfg?.methods[0])?.uuid;
  const [who, setWho] = useState('');
  const [method, setMethod] = useState<string | undefined>(defaultMethod);
  const [readBack, setReadBack] = useState(false);
  const [note, setNote] = useState('');
  const [touched, setTouched] = useState(false);
  const [askReadBack, setAskReadBack] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);
  // the time told is the first "I told them" tap; a retry keeps it, so a record that did save is found, not repeated
  const firstTap = useRef<Date | null>(null);
  const open = Boolean(request) && (criticals.length > 0 || again);
  const notices = useNotices(open ? request?.patientUuid : undefined);
  const recorded = noticesForOrder(notices.data, request?.uuid);

  useEffect(() => {
    // a second record is someone else: start empty so the first person is not recorded twice by mistake
    setWho(again ? '' : (request?.orderer ?? ''));
    setMethod(defaultMethod());
    setReadBack(false);
    setNote('');
    setTouched(false);
    setAskReadBack(false);
    setError(null);
    firstTap.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  // a failed save whose record did reach the server (the reply was lost): once the re-read shows it, close as saved
  const savedAfterAll = Boolean(error && request && firstTap.current && alreadyRecorded(notices.data, request.uuid, firstTap.current));
  useEffect(() => {
    if (savedAfterAll) {
      // BUG-0131: the retry's re-read found the first record (copy guide §3.1)
      showToast(t('savedFirstTry', 'Saved. It reached the server the first time.'));
      onClose();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedAfterAll]);

  const chosen = cfg?.methods.find((m) => m.uuid === method);
  const verbal = Boolean(chosen?.verbal);
  const orderer = request?.orderer || t('theOrderingClinician', 'the ordering clinician');

  const record = async () => {
    setTouched(true);
    if (!request || !cfg || !chosen || saving || !online || !who.trim()) {
      return;
    }
    // draft rule (knowledgebase readBackExpectedForVerbal): ask once, never block
    if (verbal && cfg.readBackExpectedForVerbal && !readBack && !askReadBack) {
      setAskReadBack(true);
      return;
    }
    const at = firstTap.current ?? notifyTime((now ?? (() => new Date()))());
    firstTap.current = at;
    if (error && alreadyRecorded(notices.data, request.uuid, at)) {
      return; // the last try did save (the reply was lost): no second record; the effect above closes the sheet
    }
    setSaving(true);
    setError(null);
    try {
      await atSpot(
        { item: `told:${request.uuid}`, what: t('leftCriticalTold', 'Critical value told'), patientUuid: request.patientUuid, patientName: request.patientName, record: '/lab', typed: [who.trim(), note.trim()].filter(Boolean).join('\n') },
        async (spot) => {
      await onRecord(request, { person: who.trim(), methodUuid: chosen.uuid, readBack: verbal && readBack, note: note.trim() || undefined, at }, spot.toast);
      spot.leave(onClose);
        },
        () => shown.current === request.uuid,
      );
    } catch (e) {
      if (shown.current !== request.uuid) {
        return;
      }
      setError(toSaveError(e));
      notices.retry(); // a retry first checks whether this one was stored after all
    } finally {
      setSaving(false);
    }
  };

  const withoutReadBack = askReadBack && verbal && !readBack;
  const messageButton =
    onMessage && request ? (
      <Button onClick={() => onMessage(request)} disabled={saving} block>
        {t('labCriticalMessage', 'Message')}
      </Button>
    ) : null;
  const recordButton = cfg ? (
    <Button variant="primary" onClick={record} disabled={saving || !online} block>
      {saving
        ? t('saving', 'Saving…')
        : withoutReadBack
          ? t('labSaveWithoutReadBack', 'Save without read-back')
          : recorded.length || again
            ? t('labCriticalToldAgain', 'I told someone else')
            : t('labCriticalTold', 'I told them')}
    </Button>
  ) : null;

  return (
    <Sheet
      open={open}
      onClose={onClose}
      full
      title={t('labCriticalTitle', 'Critical result')}
      kicker={request ? [request.patientName, request.patientId].filter(Boolean).join(' · ') : undefined}
      footer={
        messageButton && recordButton ? (
          <div className={kitStyles.grid2}>
            {messageButton}
            {recordButton}
          </div>
        ) : (
          (recordButton ?? messageButton)
        )
      }
    >
      {request ? (
        <div className={editStyles.form}>
          <Alert
            level="critical"
            role="alert"
            word={t('alertCritical', 'Critical')}
            // a panel names itself above its members; a single test is already named in its line
            title={criticals.length && criticals.every((c) => sameName(c.name, request.test)) ? undefined : request.test}
          >
            {criticals.length ? (
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {criticals.map((c) => (
                  <li key={c.uuid}>{words(c)}</li>
                ))}
              </ul>
            ) : (
              t('labCriticalAgainLead', 'Record each person you told about this critical result.')
            )}
          </Alert>
          {again ? null : (
            <p style={{ margin: 0 }}>
              {t('labCriticalTellNow', 'Results are saved. Tell {{who}} now, by phone or in person, and ask them to read the value back.', {
                who: orderer,
                interpolation: { escapeValue: false },
              })}
            </p>
          )}
          {recorded.length ? (
            <div role="status">
              <p className={kitStyles.small} style={{ margin: '0 0 4px' }}>
                {t('labAlreadyRecorded', 'Already recorded:')}
              </p>
              <NoticeLines notices={recorded} cfg={cfg} />
            </div>
          ) : null}
          {!cfg ? (
            <Alert level="warning" role="status" title={t('labNotifyNotSetUp', "Recording who you told isn't set up on this system.")}>
              {t('labNotifyNotSetUpNext', 'Tell them now anyway. Ask your system administrator to set up "critical result notification".')}
            </Alert>
          ) : (
            <>
              <Field
                label={t('labCriticalWhoTold', 'Who you told')}
                autoComplete="off"
                maxLength={NOTIFY_PERSON_MAX}
                value={who}
                onChange={(e) => setWho(e.target.value)}
                hint={
                  again
                    ? t('labCriticalWhoHintAgain', 'Ordered by {{who}}.', { who: orderer, interpolation: { escapeValue: false } })
                    : t('labCriticalWhoHint', 'Ordered by {{who}}. Change it if you told someone else on the team.', {
                        who: orderer,
                        interpolation: { escapeValue: false },
                      })
                }
                error={touched && !who.trim() ? t('labCriticalWhoNeeded', 'Enter the name of the person you told.') : undefined}
                disabled={saving}
              />
              <fieldset className={editStyles.group} disabled={saving}>
                <legend>{t('labCriticalHow', 'How you told them')}</legend>
                <ChoiceList<string>
                  label={t('labCriticalHow', 'How you told them')}
                  value={method}
                  onChange={(k) => {
                    setMethod(k);
                    setAskReadBack(false);
                  }}
                  options={cfg.methods.map((m) => ({ key: m.uuid, label: methodLabel(m) }))}
                />
              </fieldset>
              {verbal ? (
                <label className={screenStyles.factRow}>
                  <input
                    type="checkbox"
                    checked={readBack}
                    onChange={() => {
                      setReadBack((v) => !v);
                      setAskReadBack(false);
                    }}
                    disabled={saving}
                  />
                  <span>{t('labCriticalReadBack', 'They read the value back to me')}</span>
                </label>
              ) : null}
              {withoutReadBack ? (
                <Alert level="warning" role="alert" title={t('labReadBackMissing', 'They have not read the value back.')}>
                  {t('labReadBackMissingNext', 'Ask them to read it back, then tick the box. If they can’t, you can still save. The record will say “not read back”.')}
                </Alert>
              ) : null}
              <Field
                label={t('labCriticalNote', 'Note (optional)')}
                autoComplete="off"
                maxLength={NOTIFY_NOTE_MAX}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                hint={t('labCriticalNoteHint', 'For example: no answer at first, told the doctor on call.')}
                disabled={saving}
              />
              <p className={kitStyles.small} style={{ margin: 0 }}>
                {t('labCriticalRecordNote', "Saved in the patient's record with the time and your name.")}
              </p>
              {cfg.status === 'draft' ? (
                <p className={kitStyles.small} style={{ margin: 0, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <AlertBadge level="neutral">{t('draftTag', 'Draft')}</AlertBadge>
                  <span>{t('labNotifyDraft', 'The read-back check is waiting for lab director sign-off.')}</span>
                </p>
              ) : null}
            </>
          )}
          {!online ? <OfflineNote text={t('offlineLab', 'Offline. Connect to update lab requests.')} /> : null}
          <SaveErrorAlert
            safeAgain
            // BUG-0131: once the re-read shows the first record, no "Not saved" line (it flipped to "told someone else")
            error={savedAfterAll ? null : error}
            forbidden={t('noLabAccess', "You don't have access to update lab requests. Ask your clinic admin if you need it.")}
            failed={
              recorded.length || again
                ? t('labCriticalAgainNotSaved', 'Not saved. Tap I told someone else again.')
                : t('labCriticalNotSaved', 'Not saved. The result is saved; tap I told them again.')
            }
          />
        </div>
      ) : null}
    </Sheet>
  );
}
