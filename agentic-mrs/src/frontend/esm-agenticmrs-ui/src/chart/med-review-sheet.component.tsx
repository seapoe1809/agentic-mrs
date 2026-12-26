/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from '../components/leave-button.component';
import { NotConfirmed } from '../components/not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { useDiscardGuard } from '../components/discard-guard.component';
import { isSaveConflict } from '../utils/client-uuid';
import React, { useEffect, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { Alert } from '../components/alert.component';
import { EmptyNote, SectionError } from '../components/section.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { ChipFilter, Field, Segmented, SkeletonList } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import {
  type MedReview,
  type MedReviewItem,
  type MedReviewSource,
  type MedReviewStatus,
  type ReviewMedicine,
} from '../resources/med-review.resource';
import { formatCalendarDate } from '../utils/calendar-date';
import { httpStatus } from '../utils/errors';
import styles from './chart.scss';
import { reviewStampText } from './med-review-strip.component';

// TASK-0041 #5: "Review medicines" (medicine reconciliation at a visit). Sheet: each active medicine with its supply
// line and 3 choices (Taking · Not taking · Taking differently), outside medicines (another doctor, OTC, AYUSH; never
// an order), who told us, one Save = one POST (/agenticmrs/medreview). Taps: open 1 + 1 per medicine + Save.
// "Taking differently" records how they really take it; changing the order stays a normal order action (link).
// Read-only degrade: no review resource on the server (404) = no button and no stamp; no access (403) = stamp only.

type Choice = Exclude<MedReviewStatus, 'UNKNOWN'>;

interface OutsideRow {
  key: number;
  name: string;
  doseText: string;
  from: 'doctor' | 'otc' | 'ayush' | 'other';
  fromText: string;
  status: Choice;
}

const FROM_WORD: Record<OutsideRow['from'], string> = {
  doctor: 'Another doctor',
  otc: 'Over the counter',
  ayush: 'AYUSH',
  other: 'Other',
};

// TASK-0056 part 2: the stamp helpers and MedReviewStrip are in ./med-review-strip.component (shown in the summary's
// Medicines head at once); this sheet is loaded when Review is first tapped.

function MedReviewSheetBody({
  open,
  onClose,
  patientName,
  medicines,
  latest,
  online,
  onSave,
  onChangeDose,
  now = new Date(),
}: {
  open: boolean;
  onClose: () => void;
  patientName?: string;
  medicines: { data?: Array<ReviewMedicine>; error?: unknown; retry: () => void };
  latest?: MedReview | null;
  online: boolean;
  onSave: (items: Array<MedReviewItem>, source: MedReviewSource, note: string) => Promise<void>;
  /** "Change dose…" under Taking differently (opens the order form prefilled; nothing written until Sign). */
  onChangeDose?: (orderUuid: string) => void;
  now?: Date;
}) {
  const { t } = useTranslation();
  const [choice, setChoice] = useState<Record<string, Choice | undefined>>({});
  const [how, setHow] = useState<Record<string, string>>({});
  const [outside, setOutside] = useState<Array<OutsideRow>>([]);
  const [source, setSource] = useState<MedReviewSource>('PATIENT');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<'failed' | 'unknown' | 'forbidden' | 'conflict' | null>(null);
  const [nextKey, setNextKey] = useState(1);
  useEffect(() => {
    if (!open) {
      return;
    }
    setChoice({});
    setHow({});
    setNote('');
    setError(null);
    setSource('PATIENT');
    // outside medicines from the last review come back to be confirmed (they are not orders, nobody else keeps them)
    setOutside(
      (latest?.items ?? [])
        .filter((i) => i.outside)
        .map((i, k) => ({
          key: 1000 + k,
          name: i.name,
          doseText: i.doseText ?? '',
          from: (Object.keys(FROM_WORD) as Array<OutsideRow['from']>).find((f) => FROM_WORD[f] === i.prescriber) ?? (i.prescriber ? 'other' : 'doctor'),
          fromText: i.prescriber && !Object.values(FROM_WORD).includes(i.prescriber) ? i.prescriber : '',
          status: (i.status === 'UNKNOWN' ? 'TAKING' : i.status) as Choice,
        })),
    );
  }, [open, latest]);
  const meds = medicines.data ?? [];
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const unmarked = meds.filter((m) => !choice[m.orderUuid]).length;
  const badOutside = outside.some((o) => !o.name.trim());
  const choiceLabel: Record<Choice, string> = {
    TAKING: t('medTaking', 'Taking'),
    NOT_TAKING: t('medNotTaking', 'Not taking'),
    TAKING_DIFFERENTLY: t('medTakingDifferently', 'Taking differently'),
  };
  const fromLabel: Record<OutsideRow['from'], string> = {
    doctor: t('outsideFromDoctor', 'Another doctor'),
    otc: t('outsideFromOtc', 'Over the counter'),
    ayush: t('outsideFromAyush', 'AYUSH'),
    other: t('outsideFromOther', 'Other'),
  };
  const save = async () => {
    if (saving || !online || badOutside) {
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const items: Array<MedReviewItem> = [
        ...meds.map((m) => ({
          orderUuid: m.orderUuid,
          name: m.name,
          status: (choice[m.orderUuid] ?? 'UNKNOWN') as MedReviewStatus,
          outside: false,
          ...(choice[m.orderUuid] === 'TAKING_DIFFERENTLY' && how[m.orderUuid]?.trim() ? { doseText: how[m.orderUuid] } : {}),
        })),
        ...outside.map((o) => ({
          name: o.name,
          status: o.status as MedReviewStatus,
          outside: true,
          ...(o.doseText.trim() ? { doseText: o.doseText } : {}),
          prescriber: o.from === 'other' && o.fromText.trim() ? o.fromText.trim() : FROM_WORD[o.from],
        })),
      ];
      await onSave(items, source, note);
      onClose();
    } catch (e) {
      setError(httpStatus(e) === 403 ? 'forbidden' : isSaveConflict(e) ? 'conflict' : isNotConfirmed(e) ? 'unknown' : 'failed');
    } finally {
      setSaving(false);
    }
  };
  const patchOutside = (key: number, p: Partial<OutsideRow>) => setOutside((rows) => rows.map((r) => (r.key === key ? { ...r, ...p } : r)));
  // TASK-0051 handoff: answers marked or text typed ask before X / Back / Cancel throws them away
  const guard = useDiscardGuard(
    open && !saving && (Object.values(choice).some(Boolean) || Object.values(how).some((v) => v.trim()) || Boolean(note.trim()) || outside.some((o) => o.key < 1000)),
    onClose,
  );
  return (
    <>
    <Sheet
      open={open}
      onClose={guard.requestClose}
      full
      kicker={patientName}
      title={t('reviewMedicines', 'Review medicines')}
      footer={
        <>
          <LeaveButton saving={saving} onLeave={guard.requestClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="primary" onClick={save} disabled={saving || !online || !medicines.data || badOutside}>
            {saving ? t('saving', 'Saving…') : t('saveReview', 'Save review')}
          </Button>
        </>
      }
    >
      <div className={styles.t41aReview} data-testid="med-review-sheet">
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {t('medReviewIntro', 'Ask about each medicine. Nothing changes in the orders: to change or stop one, use its order.')}
        </p>
        {latest ? <p className={kitStyles.small} style={{ margin: 0 }}>{reviewStampText(latest, t, now)}</p> : null}
        <Segmented<MedReviewSource>
          label={t('medReviewSource', 'Who told you')}
          value={source}
          onChange={setSource}
          options={[
            { key: 'PATIENT', label: t('sourcePatient', 'Patient') },
            { key: 'CARER', label: t('sourceCarer', 'Carer') },
            { key: 'PHARMACY_RECORD', label: t('sourcePharmacy', 'Pharmacy') },
          ]}
        />
        {medicines.error ? (
          <SectionError message={t('medicinesFailed', "Medicines didn't load. Try again.")} onRetry={medicines.retry} error={medicines.error} />
        ) : !medicines.data ? (
          <SkeletonList rows={2} label={t('loadingMedicines', 'Loading medicines')} />
        ) : !meds.length ? (
          <EmptyNote>{t('medReviewNoActive', 'No active medicines ordered here. Add outside medicines below, or save "no medicines".')}</EmptyNote>
        ) : (
          meds.map((m) => {
            const c = choice[m.orderUuid];
            const ran = m.supply && m.supply.runsOut < today;
            return (
              <Card key={m.orderUuid} className={styles.t41aReviewCard} aria-label={m.name}>
                <p className={styles.t41aReviewName}>{m.name}</p>
                {m.line ? <p className={kitStyles.small} style={{ margin: 0 }}>{m.line}</p> : null}
                {m.supply ? (
                  <p className={kitStyles.small} style={{ margin: 0 }} data-testid="med-supply">
                    {ran
                      ? t('supplyRanOut', '{{qty}} from {{from}} · would have run out about {{date}}', {
                          qty: m.quantity ?? '',
                          from: formatCalendarDate(m.supply.from),
                          date: formatCalendarDate(m.supply.runsOut),
                          interpolation: { escapeValue: false },
                        })
                      : t('supplyLasts', '{{qty}} from {{from}} · lasts until about {{date}}', {
                          qty: m.quantity ?? '',
                          from: formatCalendarDate(m.supply.from),
                          date: formatCalendarDate(m.supply.runsOut),
                          interpolation: { escapeValue: false },
                        })}
                    {ran ? <strong> · {t('supplyAsk', 'ask if they have more')}</strong> : null}
                  </p>
                ) : null}
                <ChipFilter<Choice>
                  wrap
                  label={t('medReviewChoiceFor', 'Is the patient taking {{name}}?', { name: m.name, interpolation: { escapeValue: false } })}
                  value={(c ?? '') as Choice}
                  onChange={(k) => setChoice((x) => ({ ...x, [m.orderUuid]: k }))}
                  options={(['TAKING', 'NOT_TAKING', 'TAKING_DIFFERENTLY'] as Array<Choice>).map((k) => ({ key: k, label: choiceLabel[k] }))}
                />
                {c === 'TAKING_DIFFERENTLY' ? (
                  <>
                    <Field
                      label={t('medHowTaken', 'How they take it')}
                      value={how[m.orderUuid] ?? ''}
                      maxLength={255}
                      placeholder={t('medHowTakenPh', 'e.g. once a day, not twice')}
                      onChange={(e) => setHow((x) => ({ ...x, [m.orderUuid]: e.target.value }))}
                      disabled={saving}
                    />
                    {onChangeDose ? (
                      <Button size="sm" onClick={() => onChangeDose(m.orderUuid)}>
                        {t('changeDoseDots', 'Change dose…')}
                      </Button>
                    ) : null}
                  </>
                ) : null}
              </Card>
            );
          })
        )}
        <h3 className={styles.t41aReviewHead}>{t('outsideMedicines', 'Medicines from elsewhere')}</h3>
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {t('outsideIntro', 'From another doctor, a shop or AYUSH. Recorded with the review only: not an order, never sent to the pharmacy.')}
        </p>
        {outside.map((o) => (
          <Card key={o.key} className={styles.t41aReviewCard}>
            <Field
              label={t('outsideName', 'Medicine name')}
              value={o.name}
              maxLength={255}
              onChange={(e) => patchOutside(o.key, { name: e.target.value })}
              error={!o.name.trim() ? t('outsideNameNeeded', 'Enter the name, or remove this one.') : undefined}
              disabled={saving}
            />
            <Field
              label={t('outsideDose', 'How they take it (optional)')}
              value={o.doseText}
              maxLength={255}
              placeholder={t('outsideDosePh', 'e.g. 1 tablet at night')}
              onChange={(e) => patchOutside(o.key, { doseText: e.target.value })}
              disabled={saving}
            />
            <ChipFilter<OutsideRow['from']>
              wrap
              label={t('outsideFrom', 'From')}
              value={o.from}
              onChange={(k) => patchOutside(o.key, { from: k })}
              options={(Object.keys(FROM_WORD) as Array<OutsideRow['from']>).map((k) => ({ key: k, label: fromLabel[k] }))}
            />
            {o.from === 'other' ? (
              <Field label={t('outsideFromText', 'From whom')} value={o.fromText} maxLength={255} onChange={(e) => patchOutside(o.key, { fromText: e.target.value })} disabled={saving} />
            ) : null}
            <Segmented<Choice>
              label={t('outsideStatus', 'Taking it now?')}
              value={o.status}
              onChange={(k) => patchOutside(o.key, { status: k })}
              options={[
                { key: 'TAKING', label: choiceLabel.TAKING },
                { key: 'NOT_TAKING', label: choiceLabel.NOT_TAKING },
              ]}
            />
            <Button variant="ghost" size="sm" onClick={() => setOutside((rows) => rows.filter((r) => r.key !== o.key))} disabled={saving}>
              {t('remove', 'Remove')}
            </Button>
          </Card>
        ))}
        <Button
          onClick={() => {
            setOutside((rows) => [...rows, { key: nextKey, name: '', doseText: '', from: 'doctor', fromText: '', status: 'TAKING' }]);
            setNextKey((k) => k + 1);
          }}
          disabled={saving}
        >
          {t('addOutsideMedicine', 'Add outside medicine')}
        </Button>
        <Field label={t('medReviewNote', 'Note (optional)')} value={note} maxLength={1024} onChange={(e) => setNote(e.target.value)} disabled={saving} />
        {unmarked && medicines.data ? (
          <p className={kitStyles.small} style={{ margin: 0 }} role="status">
            {t('medReviewUnmarked', '{{count}} not marked: saved as "not asked".', { count: unmarked })}
          </p>
        ) : null}
        {!online ? <p className={kitStyles.small}>{t('medReviewOffline', 'Offline. Connect to save the review.')}</p> : null}
        {error === 'unknown' ? (
          <NotConfirmed safeAgain />
        ) : error === 'forbidden' ? (
          <Alert level="critical" role="alert" title={t('medReviewForbidden', "You don't have access to record a medicine review. Ask your clinic admin.")} />
        ) : error === 'conflict' ? (
          <Alert
            level="critical"
            role="alert"
            title={t('saveConflict', 'Not saved. The server could not confirm this save, so it was not sent again. Check the chart, then tap Save to try once more.')}
          />
        ) : error ? (
          <Alert level="critical" role="alert" title={t('medReviewFailed', 'Not saved. Your answers are kept. Try again.')} />
        ) : null}
      </div>
    </Sheet>
    {guard.prompt}
    </>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const MedReviewSheet = perOpening(MedReviewSheetBody, (p) => ({ open: p.open }));
