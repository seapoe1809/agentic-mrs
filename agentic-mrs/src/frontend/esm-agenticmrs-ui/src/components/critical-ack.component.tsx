/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from './leave-button.component';
import { NotConfirmed } from './not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { useMarkNotCurrent } from '../resources/list-currency';
import { keyMentions } from '../resources/revalidate';
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { Alert } from './alert.component';
import { flagLevel, useFlagWord } from './clinical-value.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { ChoiceList, Field } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import {
  type AckAction,
  ACK_ACTIONS,
  acknowledgeCritical,
  undoAcknowledgements,
} from '../resources/results.resource';
import { formatClinicalDateTime } from '../utils/format';
import { formatValueDisplayUnit } from '../utils/units';

// TASK-0039 #5 / TASK-0040: the one Acknowledge sheet, used by the summary's safety fold and by Results' Critical group
// (Today → Tasks → patient → Results → Acknowledge). One human tap saves one acknowledgement per critical obs of the test;
// the server stores who and when. A wrong tap is undone from the toast (BUG-0048).

/** What the sheet acknowledges: one test, its newest critical value, and every critical obs of it to acknowledge. */
export interface AckTarget {
  id: string;
  name: string;
  value: string;
  unit?: string;
  interpretationCode?: string;
  effective?: string;
  obsIds: Array<string>;
}

export function useAckWord() {
  const { t } = useTranslation();
  return (a: AckAction) =>
    a === 'ACTION_TAKEN'
      ? t('ackActionTaken', 'Action taken')
      : a === 'PATIENT_INFORMED'
        ? t('ackPatientInformed', 'Patient informed')
        : a === 'NO_ACTION_NEEDED'
          ? t('ackNoActionNeeded', 'No action needed')
          : t('ackReviewed', 'Reviewed');
}

export interface AcknowledgeSheetProps {
  target: AckTarget | null;
  onClose: () => void;
  criticalCodes: Array<string>;
  /** config criticalAck.path */
  ackPath?: string;
  /** Reload the acknowledgements after a save or an undo. */
  onChanged?: () => void;
  /** Where the result goes once acknowledged (sheet hint). */
  where?: 'fold' | 'results';
  /** Test seams (default: POST / DELETE on the module). Returns the created ack uuids (Undo); void = no Undo. */
  onAcknowledge?: (target: AckTarget, action: AckAction, note: string) => Promise<Array<string> | void>;
  onUndoAcknowledge?: (ackUuids: Array<string>) => Promise<void>;
}

function AcknowledgeSheetBody({
  target,
  onClose,
  criticalCodes,
  ackPath,
  onChanged,
  where = 'fold',
  onAcknowledge,
  onUndoAcknowledge,
}: AcknowledgeSheetProps) {
  const { t } = useTranslation();
  const flagWord = useFlagWord();
  const ackWord = useAckWord();
  const [action, setAction] = useState<AckAction>('REVIEWED');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<false | 'unknown' | 'failed'>(false);
  const atSpot = useSaveSpot();
  const now = useRef(target);
  now.current = target;
  useEffect(() => {
    if (target) {
      setAction('REVIEWED');
      setNote('');
      setFailed(false);
    }
  }, [target]);
  // BUG-0445: marked first, so the caller's reload is asked after the write; without an answer the list says it is old
  const markOld = useMarkNotCurrent();
  const changed = () => {
    markOld((key) => keyMentions(key, '/criticalresult'));
    onChanged?.();
  };
  const confirm = async () => {
    if (!target || busy) {
      return;
    }
    setBusy(true);
    setFailed(false);
    try {
      await atSpot({ item: `ack:${target.obsIds.join()}`, what: t('ackLeft', 'Acknowledge critical result: {{name}}', { name: target.name, interpolation: { escapeValue: false } }), typed: note }, async (spot) => {
      const created = onAcknowledge
        ? await onAcknowledge(target, action, note)
        : await acknowledgeCritical(ackPath, target.obsIds, action, note);
      changed();
      const testName = target.name;
      // BUG-0048: a wrong tap is undone from the toast for a few seconds (server: void, acknowledger only)
      const undo = async () => {
        try {
          await (onUndoAcknowledge ?? ((ids: Array<string>) => undoAcknowledgements(ackPath, ids)))(created || []);
          changed();
          showToast(
            t('ackUndone', 'Acknowledgement undone. {{name}} is back in the critical results.', {
              name: testName,
              interpolation: { escapeValue: false },
            }),
            'info',
          );
        } catch (e) {
          changed();
          showToast(
            isNotConfirmed(e) ? t('undoNotConfirmed', 'Undo not confirmed. The server did not answer. Check the list, then try again.') : t('ackUndoFailed', "Couldn't undo, so the acknowledgement is still saved. Check the connection. Only the person who acknowledged it can undo it."),
            'warning',
            6000,
          );
        }
      };
      spot.toast(
        t('ackSaved', 'Acknowledged. Saved with your name and the time.'),
        'success',
        undefined,
        created && created.length
          ? {
              label: t('undo', 'Undo'),
              ariaLabel: t('undoAck', 'Undo acknowledgement of {{name}}', { name: testName, interpolation: { escapeValue: false } }),
              onAction: () => void undo(),
            }
          : undefined,
      );
      spot.leave(onClose);
      }, () => now.current === target);
    } catch (e) {
      if (now.current === target) {
        setFailed(isNotConfirmed(e) ? 'unknown' : 'failed'); // the server keeps one per result and user: a retry is safe
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={Boolean(target)}
      onClose={onClose}
      kicker={t('criticalResults', 'Critical results')}
      title={t('acknowledgeQ', 'Acknowledge this critical result?')}
      footer={
        <>
          <LeaveButton saving={busy} onLeave={onClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="primary" onClick={confirm} disabled={busy}>
            {busy ? t('saving', 'Saving…') : t('acknowledge', 'Acknowledge')}
          </Button>
        </>
      }
    >
      {target ? (
        <div style={{ display: 'grid', gap: 12 }}>
          <p style={{ margin: 0 }}>
            <strong>{target.name}</strong> {formatValueDisplayUnit(target.value, target.unit)} ·{' '}
            {flagWord(flagLevel(target.interpretationCode, criticalCodes))} · {formatClinicalDateTime(target.effective, t)}
            {target.obsIds.length > 1 ? (
              <span className={kitStyles.small}>
                {' '}
                · {t('ackAllOfTest', 'all {{count}} critical values of this test', { count: target.obsIds.length })}
              </span>
            ) : null}
          </p>
          <ChoiceList<AckAction>
            label={t('ackWhat', 'What was done')}
            value={action}
            onChange={setAction}
            options={ACK_ACTIONS.map((a) => ({ key: a, label: ackWord(a) }))}
          />
          <Field
            label={t('ackNote', 'Note (optional)')}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
            hint={t('ackNoteHint', 'For example: repeat ordered, potassium binder given, called the patient.')}
          />
          <p className={kitStyles.small}>
            {where === 'results'
              ? t('ackHintResults', 'Saved with your name and the time. The result stays here and leaves the safety alerts and the Today count.')
              : t('ackHint', 'Saved with your name and the time. The result leaves the safety alerts; it stays in Results.')}
          </p>
          {failed === 'unknown' ? <NotConfirmed safeAgain /> : failed ? (
            <Alert level="critical" role="alert" title={t('ackFailed', "Not acknowledged. The server didn't take it. Try again.")} />
          ) : null}
        </div>
      ) : null}
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const AcknowledgeSheet = perOpening(AcknowledgeSheetBody, (p) => ({ open: Boolean(p.target), item: p.target?.obsIds.join() }));
