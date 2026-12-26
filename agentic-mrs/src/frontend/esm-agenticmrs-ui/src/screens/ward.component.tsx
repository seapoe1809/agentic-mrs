/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { isNotConfirmed } from '../utils/settle';
import { useNone } from '../hooks/useNone';
import { LeaveButton } from '../components/leave-button.component';
import { type Say, useSheetSave } from '../hooks/useSheetSave';
import { ClientUuidError, renewAfter } from '../utils/client-uuid';
import { useKeyedClientUuids, useSaveOutcomeCopy } from '../hooks/useClientUuid';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import dayjs from 'dayjs';
import { useConfig } from '@openmrs/esm-framework';
import { useTranslation } from '../utils/i18n';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { type MarListFeature, WardMedicines, useMarWard } from '../components/mar-lists.component';
import { dueNowCount } from '../resources/mar.resource';
import { ChipFilter, ChoiceList, List, ListRow, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import { useShowButton } from '../shell/buttons';
import { ALLERGIES_STAY, useRevalidatePatient } from '../resources/revalidate';
import { type RowWait, markRowSaved, rowKey, rowWait, useWriteClock } from '../resources/list-currency';
import { RowWaitBadge, RowWaitNotice } from '../components/row-wait.component';
import { TookTooLong } from '../utils/within';
import {
  type AdtConfig,
  type Bed,
  type Inpatient,
  type Ward,
  type WardRequest,
  BedNotFreed,
  freeBed,
  adtSupport,
  admit,
  dayOfStay,
  discharge,
  requestTransfer,
  useAdtConfig,
  useInpatients,
  useWardBeds,
  useWardRequests,
  useWards,
  wardVitalsState,
} from '../resources/ward.resource';
import { useAllergies, useConditions, useCriticalResults, useLatestVitals } from '../resources/patient-summary.resource';
import { useAllergyStatus } from '../resources/allergies.resource';
import { oneRowPerTest, useCriticalAcks } from '../resources/results.resource';
import { usePendingLabOrders } from '../resources/result-groups.resource';
import { useLatestMedReview } from '../resources/med-review.resource';
import { useLatestDischarge } from '../resources/discharge-note.resource';
import { type QueueVitalKey, QUEUE_VITAL_KEYS, useQueueVitals } from '../resources/queue.resource';
import { useCriticalWorklist } from '../resources/critical-worklist.resource';
import { queueVitalsWords } from '../queue/queue-row-facts';
import { endVisit } from '../resources/visit.resource';
import { reviewedToday } from '../chart/med-review-strip.component';
import { VisitSummarySheet } from '../chart/visit-summary.component';
import { OfflineNote, type SaveError, SaveErrorAlert, toSaveError } from '../patient-summary/edit-common';
import { isPermissionDenied } from '../utils/errors';
import { formatClinicalDateTime, formatDisplayDate } from '../utils/format';
import editStyles from '../patient-summary/summary-edit.scss';
import chartStyles from '../chart/chart.scss';

type Loaded<T> = { data?: T; error?: Error; isLoading: boolean; retry: () => void; updating?: boolean; behind?: boolean; readAt?: number };

const name = (x: { patientName: string; patientId?: string }) => [x.patientName, x.patientId].filter(Boolean).join(' · ');
const chartPath = (uuid: string, seg: string) => `/patient/${encodeURIComponent(uuid)}/${seg}`;

// ---------------- ward list ----------------

export interface WardsViewProps {
  wards: Loaded<Array<Ward>> & { bedsModule?: boolean };
  inpatients: Loaded<Array<Inpatient>>;
  requests: Loaded<Array<WardRequest>>;
  onOpen: (w: Ward) => void;
}

/** Ward / bed management (TASK-0026 P8): every ward with patients, waiting requests and beds. */
export function WardsView({ wards, inpatients, requests, onOpen }: WardsViewProps) {
  const { t } = useTranslation();
  let body: React.ReactNode;
  if (wards.error) {
    body = <SectionError blocking message={t('wardsFailed', "Wards didn't load. Try again.")} onRetry={wards.retry} error={wards.error} />;
  } else if (!wards.data) {
    body = <SkeletonList rows={4} label={t('loadingWards', 'Loading wards')} />;
  } else if (!wards.data.length) {
    body = <EmptyLine always>{t('wardsEmpty', 'No wards are set up. Ask your clinic admin to tag the inpatient locations "Admission Location".')}</EmptyLine>;
  } else {
    body = (
      <List label={t('wards', 'Wards')}>
        {wards.data.map((w) => {
          const n = inpatients.data?.filter((p) => p.wardUuid === w.uuid).length;
          const waiting = requests.data?.filter((r) => r.toUuid === w.uuid).length;
          return (
            <ListRow
              key={w.uuid}
              title={w.name}
              subtitle={
                n === undefined
                  ? undefined
                  : [
                      t('wardPatientCount', '{{count}} patients', { count: n }),
                      w.totalBeds && w.occupiedBeds !== undefined ? t('wardBedsUsed', '{{used}} of {{total}} beds used', { used: w.occupiedBeds, total: w.totalBeds }) : undefined,
                    ]
                      .filter(Boolean)
                      .join(' · ')
              }
              extra={waiting ? <AlertBadge level="info">{t('wardWaitingCount', '{{count}} waiting', { count: waiting })}</AlertBadge> : undefined}
              onClick={() => onOpen(w)}
              ariaLabel={t('openWard', 'Open {{ward}}', { ward: w.name, interpolation: { escapeValue: false } })}
            />
          );
        })}
      </List>
    );
  }
  return (
    <AppShell title={t('wards', 'Wards')} crumb={t('wardsCrumb', 'Inpatients and beds')}>
      {inpatients.error || requests.error ? (
        <SectionError
          message={t('wardCountsFailed', "Patient counts didn't load. Try again.")}
          onRetry={() => {
            inpatients.retry();
            requests.retry();
          }}
        />
      ) : null}
      {body}
      {wards.data && wards.bedsModule === false ? (
        <p className={kitStyles.small}>{t('wardNoBedModule', 'Bed management is not installed on this server, so beds are not shown.')}</p>
      ) : null}
    </AppShell>
  );
}

// ---------------- one ward ----------------

type Tab = 'patients' | 'requests' | 'beds' | 'needsVitals' | 'medicines';
type Can = { admit: boolean; transfer: boolean; discharge: boolean; finishVisit?: boolean };

/** TASK-0042 #8: what a ward row says beyond name and bed (one read per ward, no N+1). */
export interface WardRowFact {
  /** Newest vitals in the last day (ISO), undefined = none. */
  vitalsAt?: string;
  /** Critical vital values in words ("HR 132, SpO₂ 86"). */
  vitalsCritical?: string;
  /** Unacknowledged critical lab results in words ("Potassium 6.8"). */
  labCritical?: Array<string>;
  /** The vitals did not load: never read as "no vitals". */
  vitalsFailed?: boolean;
}

/** TASK-0042 #4: the ward-round facts at the top of the patient sheet (safety first). */
export interface RoundFacts {
  loading: boolean;
  allergyStatus?: 'unknown' | 'none' | 'list';
  allergies?: Array<string>;
  /** BUG-0351: the list did not load (not a role refusal), or it is empty and the status is missing or says otherwise. */
  allergiesFailed?: boolean;
  /** Unacknowledged critical lab results (words). */
  critical?: Array<string>;
  vitalsAt?: string | null;
  problems?: Array<string>;
}

/** TASK-0042 #1: what is still open before discharge. undefined = still loading / not known on this server. */
export interface DischargeChecks {
  summarySavedAt?: string | null;
  pending?: number;
  critical?: number;
  medsReviewedToday?: boolean;
}

export type RoundFactsHook = (patientUuid: string, enabled: boolean) => RoundFacts;
export type DischargeChecksHook = (p: Inpatient, enabled: boolean) => DischargeChecks;

/** Real data for the sheet's facts (the summary's own SWR keys: opening the chart afterwards costs nothing new). */
export const useRoundFacts: RoundFactsHook = (patientUuid, enabled) => {
  const config = useConfig<AgenticConfig>();
  const id = enabled ? patientUuid : '';
  const allergies = useAllergies(id);
  const status = useAllergyStatus(id);
  const conditions = useConditions(id);
  const vitals = useLatestVitals(id, config?.vitals ?? ({} as AgenticConfig['vitals']));
  const crit = useCriticalResults(id, config?.criticalInterpretationCodes ?? [], config?.criticalResultsLookbackCount ?? 50, config?.lab?.criticalWindowHours ?? 72);
  const acks = useCriticalAcks(id, config?.criticalAck?.path);
  const ackReady = Boolean(acks.data) && !acks.error;
  const rows = crit.data ? oneRowPerTest(crit.data.filter((o) => !config?.vitals?.bmi || o.conceptUuid !== config.vitals.bmi)) : undefined;
  return {
    loading: Boolean(enabled) && (allergies.isLoading || crit.isLoading),
    allergyStatus: status.data,
    allergiesFailed: allergies.error
      ? !isPermissionDenied(allergies.error)
      : Boolean(allergies.data && !allergies.data.length && (status.data ? status.data === 'list' : status.error)),
    allergies: allergies.data?.map((a) => (a.severity === 'severe' || a.highCriticality ? `${a.allergen} (severe)` : a.allergen)),
    critical: rows?.filter((r) => !(ackReady && r.obsIds.every((o) => (acks.data![o] ?? []).length > 0))).map((r) => `${r.name} ${r.value}`),
    vitalsAt: vitals.data ? (vitals.data.lastRecorded ?? null) : undefined,
    problems: conditions.data?.active.map((c) => c.name),
  };
};

export const useDischargeChecks: DischargeChecksHook = (p, enabled) => {
  const config = useConfig<AgenticConfig>();
  const facts = useRoundFacts(p.patientUuid, enabled);
  const id = enabled ? p.patientUuid : '';
  const pending = usePendingLabOrders(id, config?.orders?.testOrderTypeUuid);
  const review = useLatestMedReview(id);
  const saved = useLatestDischarge(p.patientUuid, p.visitUuid, config?.visitNote, enabled);
  return {
    summarySavedAt: saved.data === undefined ? undefined : (saved.data?.datetime ?? null),
    pending: pending.data?.length,
    critical: facts.critical?.length,
    medsReviewedToday: review.error ? undefined : review.data === undefined ? undefined : Boolean(review.data && reviewedToday(review.data)),
  };
};

const wardItem = (key: string | undefined, x: { patientUuid: string; patientName: string } | null) => (key && x ? { key, patientUuid: x.patientUuid, patientName: x.patientName } : undefined);
/** The ward that is open now, for "Open" in a message shown on another screen. */
const wardHere = () => /\/ward(\/[^/?]+)?/.exec(window.location.pathname)?.[0] ?? '/ward';

function Facts({ rows }: { rows: Array<[string, React.ReactNode | undefined]> }) {
  return (
    <dl className={kitStyles.small} style={{ display: 'grid', gap: 6, margin: 0 }}>
      {rows
        .filter(([, v]) => v)
        .map(([k, v]) => (
          <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <dt>{k}</dt>
            <dd style={{ margin: 0, color: 'var(--ink)', textAlign: 'right' }}>{v}</dd>
          </div>
        ))}
    </dl>
  );
}

function RequestSheet({ ward, item, onClose, online, canAdmit, onAdmit, wait, onRetryList }: { wait?: RowWait; onRetryList: () => void; ward?: Ward; item: WardRequest | null; onClose: () => void; online: boolean; canAdmit: boolean; onAdmit: (r: WardRequest, say?: Say) => Promise<void> }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { run, saving, error, setError } = useSheetSave(wardItem(item?.key, item), online, wardHere(), onClose);
  useEffect(() => setError(null), [item?.key, setError]);
  const r = item;
  return (
    <Sheet
      open={Boolean(r)}
      onClose={onClose}
      title={r?.type === 'TRANSFER' ? t('wardTransferRequest', 'Transfer request') : t('wardAdmissionRequest', 'Admission request')}
      kicker={r ? name(r) : undefined}
      footer={
        r && canAdmit && (!wait || saving) ? (
          <Button variant="primary" onClick={() => run(t('leftAdmit', 'Admit'), (say) => onAdmit(r, say))} disabled={saving || !online || !r.visitUuid}>
            {saving ? t('saving', 'Saving…') : t('wardAdmitTo', 'Admit to {{ward}}', { ward: ward?.name ?? '', interpolation: { escapeValue: false } })}
          </Button>
        ) : null
      }
    >
      {r ? (
        <div className={editStyles.form}>
          {wait && !saving ? <RowWaitNotice wait={wait} onRetry={onRetryList} /> : null}
          <Facts
            rows={[
              [t('wardRequestFrom', 'From'), r.fromName],
              [t('wardRequestTo', 'To'), r.toName],
              [t('wardDisposition', 'Decision'), r.disposition],
              [t('wardRequested', 'Requested'), r.requested ? formatClinicalDateTime(r.requested, t) : undefined],
              [t('wardRequestedBy', 'Requested by'), r.requestedBy],
            ]}
          />
          {!r.visitUuid ? (
            <Alert level="warning" role="status" title={t('wardNoVisit', 'This patient has no active visit, so they cannot be admitted. Start a visit first.')} />
          ) : null}
          <Button variant="ghost" onClick={() => navigate(chartPath(r.patientUuid, 'summary'))}>
            {t('wardOpenPatient', 'Open patient')}
          </Button>
          {!online ? <OfflineNote text={t('offlineWard', 'Offline. Connect to admit, transfer or discharge.')} /> : null}
          <SaveErrorAlert
            safeAgain
            error={wait === 'unsure' ? null : error}
            forbidden={t('noWardAccess', "You don't have access to admit, transfer or discharge. Ask your clinic admin if you need it.")}
            failed={t('wardNotSaved', 'Not saved. Try again.')}
          />
        </div>
      ) : null}
    </Sheet>
  );
}

/** "Vitals 06:10 · 8 h ago" (TASK-0042 #4/#8). */
function vitalsAgo(at: string | undefined | null, t: ReturnType<typeof useTranslation>['t'], now: Date | undefined, say: (words: string) => string) {
  if (!at) {
    return say(t('wardNoVitals', 'No vitals recorded'));
  }
  const h = Math.max(0, Math.floor(((now ?? new Date()).getTime() - new Date(at).getTime()) / 3_600_000));
  return t('wardVitalsAgo', 'Vitals {{time}} · {{hours}} h ago', { time: formatClinicalDateTime(at, t, now), hours: h, interpolation: { escapeValue: false } });
}

/** TASK-0042 #4: safety line, last vitals, problems: what a ward round needs before anything else. */
function RoundFactsBlock({ facts, now }: { facts: RoundFacts; now?: Date }) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  if (facts.loading && !facts.allergies && !facts.critical) {
    return <SkeletonList rows={2} label={t('wardLoadingFacts', 'Loading allergies and results')} />;
  }
  const allergyWords =
    facts.allergies && facts.allergies.length
      ? t('wardAllergies', 'Allergies: {{list}}', { list: facts.allergies.join(', '), interpolation: { escapeValue: false } })
      : facts.allergiesFailed
        ? t('wardAllergiesFailed', "Allergies couldn't be checked. Ask the patient.")
        : facts.allergies && facts.allergyStatus === 'none'
          ? t('wardNoKnownAllergies', 'No known allergies')
          : facts.allergies && facts.allergyStatus === 'unknown'
            ? t('wardAllergiesNotRecorded', 'Allergies not recorded')
            : facts.allergies
              ? t('marAllergiesLoading', 'Loading allergies…')
              : undefined;
  return (
    <div className={chartStyles.t42aRound} data-testid="ward-round-facts">
      {allergyWords ? (
        <p className={kitStyles.small} style={{ margin: 0 }}>
          <AlertBadge level={facts.allergies?.length || facts.allergiesFailed ? 'warning' : facts.allergyStatus === 'none' ? 'neutral' : 'info'}>{allergyWords}</AlertBadge>
        </p>
      ) : null}
      {facts.critical?.length ? (
        <p className={kitStyles.small} style={{ margin: 0 }}>
          <AlertBadge level="critical">
            {t('wardCriticalWords', 'Critical, not acknowledged: {{list}}', { list: facts.critical.join(', '), interpolation: { escapeValue: false } })}
          </AlertBadge>
        </p>
      ) : null}
      {facts.vitalsAt !== undefined ? <p className={kitStyles.small} style={{ margin: 0 }}>{vitalsAgo(facts.vitalsAt, t, now, none.say)}</p> : null}
      {facts.problems?.length ? (
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {t('wardProblems', 'Problems: {{list}}', { list: facts.problems.slice(0, 4).join(', ') + (facts.problems.length > 4 ? ` +${facts.problems.length - 4}` : ''), interpolation: { escapeValue: false } })}
        </p>
      ) : null}
    </div>
  );
}

function checkWord(ok: boolean | undefined, t: ReturnType<typeof useTranslation>['t']) {
  return ok === undefined ? '' : ok ? t('wardCheckDone', 'Done') : t('wardCheckOpen', 'Not yet');
}

/** TASK-0042 #1: the discharge checklist. Reminders only: it never blocks the discharge (as Finish visit). */
function DischargeChecklist({ p, checks, onSummary, onOpen }: { p: Inpatient; checks: DischargeChecks; onSummary?: () => void; onOpen: (seg: string) => void }) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const rows: Array<{ key: string; label: string; state: string; ok?: boolean; action?: React.ReactNode }> = [
    {
      key: 'summary',
      label: t('vsDischargeTitle', 'Discharge summary'),
      ok: checks.summarySavedAt === undefined || (!checks.summarySavedAt && none.unsure) ? undefined : Boolean(checks.summarySavedAt),
      state:
        checks.summarySavedAt === undefined
          ? t('wardChecking', 'Checking…')
          : checks.summarySavedAt
            ? t('wardSummarySaved', 'Saved {{when}}', { when: formatClinicalDateTime(checks.summarySavedAt, t), interpolation: { escapeValue: false } })
            : none.say(t('wardSummaryNotSaved', 'Not saved yet')),
      action: onSummary ? (
        <Button size="md" variant={checks.summarySavedAt ? 'ghost' : 'secondary'} onClick={onSummary} aria-haspopup="dialog" data-testid="discharge-summary-open">
          {checks.summarySavedAt ? t('wardSummaryOpen', 'Open') : t('wardSummaryWrite', 'Write')}
        </Button>
      ) : undefined,
    },
    {
      key: 'pending',
      label: t('wardPendingResults', 'Results still pending'),
      ok: checks.pending === undefined || (!checks.pending && none.unsure) ? undefined : checks.pending === 0,
      state: checks.pending === undefined ? '' : checks.pending ? t('wardPendingN', '{{count}} tests waiting', { defaultValue_one: '{{count}} test waiting', count: checks.pending }) : none.say(t('wardNone', 'None')),
      action: checks.pending ? (
        <Button size="md" variant="ghost" onClick={() => onOpen('results')}>
          {t('wardSeeResults', 'Results')}
        </Button>
      ) : undefined,
    },
    {
      key: 'critical',
      label: t('wardCriticalCheck', 'Critical results not acknowledged'),
      ok: checks.critical === undefined || (!checks.critical && none.unsure) ? undefined : checks.critical === 0,
      state: checks.critical === undefined ? '' : checks.critical ? t('wardCriticalN', '{{count}} critical', { count: checks.critical }) : none.say(t('wardNone', 'None')),
      action: checks.critical ? (
        <Button size="md" variant="ghost" onClick={() => onOpen('results?flagged=1')}>
          {t('wardSeeResults', 'Results')}
        </Button>
      ) : undefined,
    },
    {
      key: 'meds',
      label: t('wardMedsHome', 'Medicines at home reviewed'),
      ok: checks.medsReviewedToday,
      state: checks.medsReviewedToday === undefined ? '' : checks.medsReviewedToday ? t('wardReviewedToday', 'Reviewed today') : t('wardNotReviewedToday', 'Not reviewed today'),
      action:
        checks.medsReviewedToday === false ? (
          <Button size="md" variant="ghost" onClick={() => onOpen('medicines')}>
            {t('medicines', 'Medicines')}
          </Button>
        ) : undefined,
    },
  ];
  return (
    <section aria-label={t('wardBeforeDischarge', 'Before discharge')} className={chartStyles.t42aChecklist} data-testid="discharge-checklist">
      <h3 className={kitStyles.small} style={{ margin: 0, fontWeight: 600 }}>
        {t('wardBeforeDischarge', 'Before discharge')}
      </h3>
      <ul>
        {rows.map((r) => (
          <li key={r.key} data-testid={`discharge-check-${r.key}`}>
            <span aria-hidden="true" className={chartStyles.t42aCheckMark}>
              {r.ok === undefined ? '·' : r.ok ? '✓' : '!'}
            </span>
            <span>
              <b>{r.label}</b>
              <br />
              <span className={kitStyles.small}>{[checkWord(r.ok, t), r.state].filter(Boolean).join(' · ')}</span>
            </span>
            {r.action ?? <span />}
          </li>
        ))}
      </ul>
      <p className={kitStyles.small} style={{ margin: 0 }}>
        {t('wardChecklistNote', 'These are reminders. You can discharge {{name}} now and finish them later.', { name: p.patientName, interpolation: { escapeValue: false } })}
      </p>
    </section>
  );
}

function PatientSheet({
  ward,
  item,
  bed,
  otherWards,
  onClose,
  online,
  can,
  onTransfer,
  onDischarge,
  onDischarged,
  roundFacts,
  dischargeChecks,
  now,
  wait,
  onRetryList,
}: {
  /** BUG-0447: this patient's last move is saved and the list is still the old one: no Transfer or Discharge. */
  wait?: RowWait;
  onRetryList: () => void;
  ward?: Ward;
  item: Inpatient | null;
  bed?: Bed;
  otherWards: Array<Ward>;
  onClose: () => void;
  online: boolean;
  can: Can;
  onTransfer: (p: Inpatient, to: Ward, say?: Say) => Promise<void>;
  /** Resolves to 'bed-not-freed' when the discharge is saved but the bed is (or may be) still marked taken. */
  onDischarge: (p: Inpatient, bed?: Bed, say?: Say) => Promise<void | 'bed-not-freed'>;
  /** `bedLeft`: the bed is, or may be, still marked taken. */
  onDischarged: (p: Inpatient, bed: Bed | undefined, bedLeft: boolean) => void;
  roundFacts: RoundFactsHook;
  dischargeChecks: DischargeChecksHook;
  now?: Date;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [mode, setMode] = useState<'view' | 'transfer' | 'discharge'>('view');
  const [to, setTo] = useState<string | undefined>(undefined);
  const [touched, setTouched] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const { run, saving, error, setError } = useSheetSave(wardItem(item?.patientUuid, item), online, wardHere(), onClose);
  useEffect(() => {
    setMode('view');
    setTo(undefined);
    setTouched(false);
    setError(null);
    // BUG-0101: the discharge summary belongs to this opening of the sheet; reopening never brings it back by itself
    setSummaryOpen(false);
  }, [item?.patientUuid, setError]);
  const itemNow = useRef(item);
  itemNow.current = item;
  useEffect(() => () => void (itemNow.current = null), []);
  const p = item;
  const facts = roundFacts(p?.patientUuid ?? '', Boolean(p));
  const checks = dischargeChecks(p ?? ({ patientUuid: '', patientName: '' } as Inpatient), Boolean(p) && mode === 'discharge');
  const requestWord = (r?: Inpatient['request']) =>
    !r
      ? undefined
      : r.type === 'TRANSFER'
        ? t('wardTransferTo', 'Transfer to {{ward}} requested', { ward: r.to ?? '', interpolation: { escapeValue: false } })
        : r.type === 'DISCHARGE'
          ? t('wardDischargeRequested', 'Discharge requested')
          : r.type;
  const go = (seg: string) => p && navigate(chartPath(p.patientUuid, seg));
  const today = now ?? new Date();

  let footer: React.ReactNode = null;
  if (wait && !saving) {
    footer = null;
  } else if (p && mode === 'transfer') {
    footer = (
      <>
        <LeaveButton saving={saving} onLeave={onClose} onClick={() => setMode('view')}>
          {t('back', 'Back')}
        </LeaveButton>
        <Button
          variant="primary"
          disabled={saving || !online}
          onClick={() => {
            setTouched(true);
            const w = otherWards.find((x) => x.uuid === to);
            if (w) {
              run(t('wardTransfer', 'Transfer'), (say) => onTransfer(p, w, say), { record: `/ward/${encodeURIComponent(w.uuid)}?tab=requests` }); // BUG-0480/0534: "Open" shows the place the patient is in now: the requests of the other ward
            }
          }}
        >
          {saving ? t('saving', 'Saving…') : t('wardRequestTransfer', 'Request transfer')}
        </Button>
      </>
    );
  } else if (p && mode === 'discharge') {
    footer = (
      <>
        <LeaveButton saving={saving} onLeave={onClose} onClick={() => setMode('view')}>
          {t('back', 'Back')}
        </LeaveButton>
        <Button
          variant="danger"
          onClick={() =>
            run(t('leftDischarge', 'Discharge'), async (say) => {
              // BUG-0448: the next step says "Bed X is free" only when the server freed it
              const bedLeft = await onDischarge(p, bed, say);
              // BUG-0450: the next step opens only when this patient's sheet is still the open one
              const open = itemNow.current?.patientUuid === p.patientUuid;
              if (open) {
                onDischarged(p, bed, Boolean(bedLeft));
              } else if (bedLeft) {
                throw new BedLeft(); // told at the top of every screen until it is closed
              }
            }, {
              record: `/patient/${encodeURIComponent(p.patientUuid)}/summary`,
              tell: (e) =>
                e instanceof BedLeft
                  ? { state: 'partly', detail: t('wardBedLeftDetail', 'Discharged. Bed {{bed}} may still be marked taken. Check it in Bed management.', { bed: bed?.number ?? '', interpolation: { escapeValue: false } }) }
                  : undefined,
            })
          }
          disabled={saving || !online}
        >
          {saving ? t('saving', 'Saving…') : t('wardDischargeConfirm', 'Confirm discharge')}
        </Button>
      </>
    );
  } else if (p && (can.transfer || can.discharge)) {
    footer = (
      <>
        {can.transfer ? (
          <Button onClick={() => setMode('transfer')} disabled={!online || p.request?.type === 'TRANSFER'}>
            {t('wardTransfer', 'Transfer')}
          </Button>
        ) : null}
        {can.discharge ? (
          <Button variant="primary" onClick={() => setMode('discharge')} disabled={!online}>
            {t('wardDischarge', 'Discharge')}
          </Button>
        ) : null}
      </>
    );
  }

  const day = p ? dayOfStay(p.admitted ?? p.since, today) : undefined;
  return (
    <Sheet open={Boolean(p)} onClose={onClose} title={p?.patientName ?? ''} kicker={p?.patientId} footer={footer}>
      {p ? (
        <div className={editStyles.form}>
          {wait && !saving ? <RowWaitNotice wait={wait} onRetry={onRetryList} /> : null}
          {mode !== 'transfer' ? <RoundFactsBlock facts={facts} now={now} /> : null}
          <Facts
            rows={[
              [t('wardWard', 'Ward'), p.wardName],
              [t('wardBed', 'Bed'), bed?.number],
              [t('wardOnWardSince', 'On this ward since'), p.since ? formatClinicalDateTime(p.since, t, now) : undefined],
              [t('wardAdmitted', 'Admitted'), p.admitted && p.admitted !== p.since ? formatClinicalDateTime(p.admitted, t, now) : undefined],
              [t('wardDayOfStay', 'Day of stay'), day ? t('wardDayN', 'Day {{day}}', { day }) : undefined],
              [t('wardOpenRequest', 'Open request'), requestWord(p.request)],
            ]}
          />
          {mode === 'view' ? (
            // TASK-0042 #4: the ward-round actions, 48 px each, one tap to the form (Transfer / Discharge stay in the footer)
            <div className={chartStyles.t42aActions} role="group" aria-label={t('wardRoundActions', 'Ward round')}>
              <Button onClick={() => go('vitals')}>{t('wardActVitals', 'Vitals')}</Button>
              <Button onClick={() => go('notes/new')}>{t('wardActNote', 'Note')}</Button>
              <Button onClick={() => go('notes/new?kind=handover')}>{t('wardActHandover', 'Hand-over')}</Button>
              <Button onClick={() => go('summary')}>{t('wardActChart', 'Open chart')}</Button>
            </div>
          ) : null}
          {mode === 'transfer' ? (
            <fieldset className={editStyles.group}>
              <legend>{t('wardTransferWhere', 'Transfer to which ward?')}</legend>
              {otherWards.length ? (
                <ChoiceList<string> label={t('wardTransferWhere', 'Transfer to which ward?')} value={to} onChange={setTo} options={otherWards.map((w) => ({ key: w.uuid, label: w.name }))} />
              ) : (
                <Alert level="info" role="status" title={t('wardNoOtherWards', 'There is no other ward to transfer to.')} />
              )}
              {touched && !to ? <span className={editStyles.error}>{t('wardChooseWard', 'Choose a ward.')}</span> : null}
              <p className={kitStyles.small} style={{ margin: 0 }}>
                {t('wardTransferNote', 'The receiving ward sees the request and admits the patient. Until then the patient stays here.')}
              </p>
            </fieldset>
          ) : null}
          {mode === 'discharge' ? (
            <>
              <DischargeChecklist p={p} checks={checks} onSummary={p.visitUuid ? () => setSummaryOpen(true) : undefined} onOpen={go} />
              <Alert level="warning" role="status" title={t('wardDischargeAsk', 'Discharge {{name}} from {{ward}}?', { name: p.patientName, ward: ward?.name ?? '', interpolation: { escapeValue: false } })}>
                {bed
                  ? t('wardDischargeBedFreed', 'Bed {{bed}} is freed. You can finish the visit on the next step.', { bed: bed.number, interpolation: { escapeValue: false } })
                  : t('wardDischargeNext', 'You can finish the visit on the next step.')}
              </Alert>
            </>
          ) : null}
          {!online ? <OfflineNote text={t('offlineWard', 'Offline. Connect to admit, transfer or discharge.')} /> : null}
          <SaveErrorAlert
            safeAgain
            error={wait === 'unsure' ? null : error}
            forbidden={t('noWardAccess', "You don't have access to admit, transfer or discharge. Ask your clinic admin if you need it.")}
            failed={t('wardNotSaved', 'Not saved. Try again.')}
          />
          {p.visitUuid ? (
            <VisitSummarySheet
              open={summaryOpen}
              onClose={() => setSummaryOpen(false)}
              patientUuid={p.patientUuid}
              visitUuid={p.visitUuid}
              discharge={{ admitted: formatDisplayDate(p.admitted ?? p.since), discharged: formatDisplayDate(today.toISOString()) }}
            />
          ) : null}
        </div>
      ) : null}
    </Sheet>
  );
}

/** Discharged after the user left the sheet, and the bed is (or may be) still marked taken. */
class BedLeft extends Error {}

/**
 * TASK-0042 #1: after "Confirm discharge" the clinician is not left at "the visit stays open": the next steps are right
 * here (Discharge summary, Finish visit = the same call as the chart's Finish visit). Nothing is written without a tap.
 */
function DischargedSheet({
  item,
  ward,
  bed,
  bedLeft,
  onFreeBed,
  onClose,
  online,
  canFinish,
  onFinishVisit,
  now,
}: {
  item: Inpatient | null;
  ward?: Ward;
  bed?: Bed;
  /** The discharge is saved; the bed is, or may be, still marked taken. */
  bedLeft: boolean;
  onFreeBed?: (p: Inpatient, bed: Bed, say?: Say) => Promise<void>;
  onClose: () => void;
  online: boolean;
  canFinish: boolean;
  onFinishVisit: (p: Inpatient, say?: Say) => Promise<void>;
  now?: Date;
}) {
  const { t } = useTranslation();
  const [finished, setFinished] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const { run, saving, error, setError } = useSheetSave(wardItem(item?.patientUuid, item), online, wardHere(), () => setFinished(true));
  const [freed, setFreed] = useState(false);
  const bedSave = useSheetSave(wardItem(item?.patientUuid, item), online, wardHere(), () => setFreed(true));
  const setBedError = bedSave.setError;
  const taken = bedLeft && !freed;
  useEffect(() => {
    setFreed(false);
    setBedError(null);
    setFinished(false);
    setError(null);
    setSummaryOpen(false);
  }, [item?.patientUuid, setError, setBedError]);
  const p = item;
  const today = now ?? new Date();
  return (
    <Sheet
      open={Boolean(p)}
      onClose={onClose}
      title={p ? t('wardDischargedTitle', '{{name}} discharged', { name: p.patientName, interpolation: { escapeValue: false } }) : ''}
      kicker={p?.patientId}
      footer={
        p ? (
          <>
            <Button onClick={onClose}>{t('close', 'Close')}</Button>
            {canFinish && p.visitUuid && !finished ? (
              <Button variant="primary" onClick={() => run(t('finishVisit', 'Finish visit'), (say) => onFinishVisit(p, say))} disabled={saving || !online} data-testid="discharged-finish-visit">
                {saving ? t('saving', 'Saving…') : t('finishVisit', 'Finish visit')}
              </Button>
            ) : null}
          </>
        ) : null
      }
    >
      {p ? (
        <div className={editStyles.form}>
          <Alert
            level="success"
            role="status"
            title={
              bed && !taken
                ? t('wardDischargedBed', 'Discharged from {{ward}}. Bed {{bed}} is free.', { ward: ward?.name ?? '', bed: bed.number, interpolation: { escapeValue: false } })
                : t('wardDischargedFrom', 'Discharged from {{ward}}.', { ward: ward?.name ?? '', interpolation: { escapeValue: false } })
            }
          >
            {finished
              ? t('wardVisitFinished', 'The visit is finished.')
              : p.visitUuid
                ? t('wardVisitStillOpen', 'The visit is still open. Finish it when the patient leaves.')
                : null}
          </Alert>
          {taken && bed ? (
            <Alert
              level="warning"
              role="status"
              title={t('wardBedStillTaken', 'Bed {{bed}} may still be marked taken.', { bed: bed.number, interpolation: { escapeValue: false } })}
              actions={
                onFreeBed && bed.id !== undefined ? (
                  <Button variant="moss" onClick={() => bedSave.run(t('wardFreeBed', 'Free bed {{bed}}', { bed: bed.number, interpolation: { escapeValue: false } }), (say) => onFreeBed(p, bed, say))} disabled={bedSave.saving || !online}>
                    {bedSave.saving ? t('saving', 'Saving…') : t('wardFreeBed', 'Free bed {{bed}}', { bed: bed.number, interpolation: { escapeValue: false } })}
                  </Button>
                ) : undefined
              }
            />
          ) : null}
          <SaveErrorAlert
            safeAgain error={bedSave.error} forbidden={t('noBedAccess', "You don't have access to free beds. Ask your clinic admin.")} failed={t('wardBedNotFreedYet', 'The bed was not freed. Try again.')} />
          {p.visitUuid ? (
            <Button variant="secondary" onClick={() => setSummaryOpen(true)} aria-haspopup="dialog" data-testid="discharged-summary">
              {t('vsDischargeTitle', 'Discharge summary')}
            </Button>
          ) : null}
          {!online ? <OfflineNote text={t('offlineWard', 'Offline. Connect to admit, transfer or discharge.')} /> : null}
          <SaveErrorAlert
            safeAgain error={error} forbidden={t('noVisitEndAccess', "You don't have access to finish visits.")} failed={t('wardVisitNotFinished', 'The visit was not finished. Try again.')} />
          {p.visitUuid ? (
            <VisitSummarySheet
              open={summaryOpen}
              onClose={() => setSummaryOpen(false)}
              patientUuid={p.patientUuid}
              visitUuid={p.visitUuid}
              discharge={{ admitted: formatDisplayDate(p.admitted ?? p.since), discharged: formatDisplayDate(today.toISOString()) }}
            />
          ) : null}
        </div>
      ) : null}
    </Sheet>
  );
}

/** Row second line words (TASK-0042 #8): vitals state + critical values in words. */
export function wardRowWords(fact: WardRowFact | undefined, dueHours: number, t: ReturnType<typeof useTranslation>['t'], now = new Date(), say: (words: string) => string = (x) => x) {
  const v = wardVitalsState(fact?.vitalsAt, dueHours, now);
  const vitals =
    fact?.vitalsFailed
      ? t('wardRowVitalsFailed', "Vitals didn't load")
      : v.state === 'none'
      ? say(t('wardRowNoVitals', 'No vitals since yesterday'))
      : v.state === 'due'
        ? t('wardRowVitalsDue', 'Vitals due · last {{hours}} h ago', { hours: v.hours })
        : t('wardRowVitalsAt', 'Vitals {{time}} · {{hours}} h ago', { time: dayjs(fact!.vitalsAt).format('HH:mm'), hours: v.hours });
  const critical = [fact?.vitalsCritical, ...(fact?.labCritical ?? [])].filter(Boolean).join(', ');
  return { vitals, needsVitals: !fact?.vitalsFailed && v.state !== 'ok', critical: critical ? t('wardRowCritical', 'Critical: {{list}}', { list: critical, interpolation: { escapeValue: false } }) : undefined };
}

export interface WardViewProps {
  ward?: Ward;
  wards: Loaded<Array<Ward>>;
  inpatients: Loaded<Array<Inpatient>>;
  requests: Loaded<Array<WardRequest>>;
  beds: Loaded<Array<Bed>>;
  showBeds: boolean;
  config: Loaded<AdtConfig>;
  online: boolean;
  can: Can;
  onAdmit: (r: WardRequest, say?: Say) => Promise<void>;
  onTransfer: (p: Inpatient, to: Ward, say?: Say) => Promise<void>;
  /** Resolves to 'bed-not-freed' when the discharge is saved but the bed is (or may be) still marked taken. */
  onDischarge: (p: Inpatient, bed?: Bed, say?: Say) => Promise<void | 'bed-not-freed'>;
  /** Frees the bed when the discharge was saved and its second step was not. */
  onFreeBed?: (p: Inpatient, bed: Bed, say?: Say) => Promise<void>;
  /** TASK-0042 #1: Finish visit from the discharged step (same call as the chart's Finish visit). */
  onFinishVisit?: (p: Inpatient, say?: Say) => Promise<void>;
  /** TASK-0042 #8: per patient uuid; absent = not loaded (rows as before). */
  rowFacts?: Record<string, WardRowFact>;
  vitalsDueHours?: number;
  /** Patient whose sheet opens on arrival (chart header "Inpatient" line, TASK-0042 #3). */
  openPatientUuid?: string;
  /** BUG-0534: `?tab=requests` opens the requests (the "Open" of a transfer that was left). */
  openTab?: 'requests';
  roundFacts?: RoundFactsHook;
  dischargeChecks?: DischargeChecksHook;
  now?: Date;
  /** TASK-0074: the Medicines chip (patients with doses due; a row opens the chart's Medicines › Due). Absent / off = no chip. */
  medicines?: MarListFeature;
}

/** One ward: patients (with bed and open requests), admission/transfer requests waiting here, beds. */
export function WardView({
  ward,
  wards,
  inpatients,
  requests,
  beds,
  showBeds,
  config,
  online,
  can,
  onAdmit,
  onTransfer,
  onDischarge,
  onFreeBed,
  onFinishVisit,
  rowFacts,
  vitalsDueHours = 8,
  openTab,
  openPatientUuid,
  roundFacts = useRoundFacts,
  dischargeChecks = useDischargeChecks,
  now,
  medicines,
}: WardViewProps) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const [tab, setTab] = useState<Tab>(openTab ?? 'patients');
  const [openPatient, setOpenPatient] = useState<string | null>(openPatientUuid ?? null);
  const [openRequest, setOpenRequest] = useState<string | null>(null);
  const [discharged, setDischarged] = useState<{ p: Inpatient; bed?: Bed; bedLeft: boolean } | null>(null);
  const support = adtSupport(config.data);
  // BUG-0060: a ward with beds whose bed list hasn't loaded can't tell which bed to free, so discharge waits for it
  // (otherwise the patient would stay in the bed in Bed management). The beds notice below says why + Try again.
  const bedsMissing = showBeds && !beds.data;
  const allowed: Can = {
    admit: can.admit && support.admit,
    transfer: can.transfer && support.transfer,
    discharge: can.discharge && support.discharge && !bedsMissing,
  };
  const here = (inpatients.data ?? []).filter((p) => p.wardUuid === ward?.uuid);
  const waiting = (requests.data ?? []).filter((r) => r.toUuid === ward?.uuid);
  useWriteClock();
  const waitOf = (patientUuid: string, list: { readAt?: number }) => rowWait(rowKey.inpatient(patientUuid), list.readAt);
  const waitBadge = (patientUuid: string, list: { readAt?: number; behind?: boolean }) => {
    const w = list.behind === false ? undefined : waitOf(patientUuid, list);
    return w ? <RowWaitBadge wait={w} /> : null;
  };
  const bedOf = (patientUuid: string) => (beds.data ?? []).find((b) => b.patients.some((x) => x.uuid === patientUuid));
  const patient = here.find((p) => p.patientUuid === openPatient) ?? null;
  const request = waiting.find((r) => r.key === openRequest) ?? null;
  const words = (p: Inpatient) => (rowFacts ? wardRowWords(rowFacts[p.patientUuid], vitalsDueHours, t, now, none.say) : undefined);
  const needsVitals = rowFacts ? here.filter((p) => words(p)?.needsVitals) : [];
  // BUG-0555: vitals that did not load say nothing about who needs them: no badge, no number
  const vitalsUnknown = here.some((p) => rowFacts?.[p.patientUuid]?.vitalsFailed);

  let body: React.ReactNode;
  const failed = tab === 'patients' || tab === 'needsVitals' ? inpatients : tab === 'requests' ? requests : beds;
  if (tab === 'medicines' && medicines?.on) {
    body = <WardMedicines feature={medicines} wardName={ward?.name ?? ''} />;
  } else if (!ward && wards.data) {
    body = <EmptyLine always>{t('wardNotFound', 'This ward was not found. Go back to Wards and choose another.')}</EmptyLine>;
  } else if (wards.error || (failed.error && !(failed.data && failed.updating))) {
    // BUG-0447: after a save the rows stay, marked, also when their reload fails (the notice above has Try again)
    body = <SectionError blocking message={t('wardFailed', "The ward didn't load. Try again.")} onRetry={wards.error ? wards.retry : failed.retry} />;
  } else if (!ward || !failed.data) {
    body = <SkeletonList rows={4} label={t('loadingWard', 'Loading ward')} />;
  } else if (tab === 'patients' || tab === 'needsVitals') {
    const list = tab === 'needsVitals' ? needsVitals : here;
    body = list.length ? (
      <List label={t('wardPatients', 'Patients')}>
        {list.map((p) => {
          const bed = bedOf(p.patientUuid);
          const w = words(p);
          return (
            <ListRow
              key={p.patientUuid}
              title={p.patientName}
              subtitle={[p.patientId, bed ? t('wardBedN', 'Bed {{bed}}', { bed: bed.number, interpolation: { escapeValue: false } }) : undefined].filter(Boolean).join(' · ')}
              end={p.since ? formatClinicalDateTime(p.since, t, now) : undefined}
              extra={
                p.request || w || waitOf(p.patientUuid, inpatients) ? (
                  <>
                    {waitBadge(p.patientUuid, inpatients)}
                    {w ? (
                      <span className={kitStyles.small} data-testid="ward-row-vitals">
                        {w.vitals}
                      </span>
                    ) : null}
                    {w?.needsVitals ? <AlertBadge level="warning">{t('wardBadgeNeedsVitals', 'Needs vitals')}</AlertBadge> : null}
                    {w?.critical ? <AlertBadge level="critical">{w.critical}</AlertBadge> : null}
                    {p.request ? (
                      <AlertBadge level="info">{p.request.type === 'TRANSFER' ? t('wardBadgeTransfer', 'Transfer requested') : t('wardBadgeDischarge', 'Discharge requested')}</AlertBadge>
                    ) : null}
                  </>
                ) : undefined
              }
              onClick={() => setOpenPatient(p.patientUuid)}
              ariaLabel={
                w
                  ? t('openInpatientFacts', 'Open {{patient}}. {{facts}}', {
                      patient: p.patientName,
                      facts: [w.vitals, w.critical].filter(Boolean).join('. '),
                      interpolation: { escapeValue: false },
                    })
                  : t('openInpatient', 'Open {{patient}}', { patient: p.patientName, interpolation: { escapeValue: false } })
              }
            />
          );
        })}
      </List>
    ) : (
      <EmptyLine>{tab === 'needsVitals' && vitalsUnknown ? t('wardVitalsUnknown', "Vitals didn't load, so it is not known who needs them.") : tab === 'needsVitals' ? t('wardAllVitalsDone', 'Every patient on this ward has recent vitals.') : t('wardNoPatients', 'No patients on this ward.')}</EmptyLine>
    );
  } else if (tab === 'requests') {
    body = waiting.length ? (
      <List label={t('wardRequests', 'Requests')}>
        {waiting.map((r) => (
          <ListRow
            key={r.key}
            title={r.patientName}
            subtitle={[r.patientId, r.type === 'TRANSFER' ? t('wardFromWard', 'Transfer from {{ward}}', { ward: r.fromName ?? '', interpolation: { escapeValue: false } }) : t('wardAdmit', 'Admission')]
              .filter(Boolean)
              .join(' · ')}
            end={r.requested ? formatClinicalDateTime(r.requested, t, now) : undefined}
            extra={waitBadge(r.patientUuid, requests) ?? undefined}
            onClick={() => setOpenRequest(r.key)}
            ariaLabel={t('openWardRequest', 'Open request for {{patient}}', { patient: r.patientName, interpolation: { escapeValue: false } })}
          />
        ))}
      </List>
    ) : (
      <EmptyLine>{t('wardNoRequests', 'No admission or transfer requests for this ward.')}</EmptyLine>
    );
  } else {
    body = (beds.data ?? []).length ? (
      <List label={t('wardBeds', 'Beds')}>
        {(beds.data ?? []).map((b) => (
          <ListRow
            key={b.uuid}
            title={t('wardBedN', 'Bed {{bed}}', { bed: b.number, interpolation: { escapeValue: false } })}
            subtitle={b.patients.length ? b.patients.map((x) => x.name).join(', ') : t('wardBedFree', 'Free')}
          />
        ))}
      </List>
    ) : (
      <EmptyLine always>{t('wardNoBeds', 'No beds are set up for this ward. Patients are admitted to the ward without a bed.')}</EmptyLine>
    );
  }

  const tabs: Array<{ key: Tab; label: string; count?: number }> = [
    { key: 'patients', label: t('wardPatients', 'Patients'), count: inpatients.data ? none.count(here.length) : undefined },
    ...(medicines?.on
      ? [{ key: 'medicines' as const, label: t('wardMedicines', 'Medicines'), count: medicines.list.data ? medicines.list.data.results.reduce((n, r) => n + dueNowCount(r.counts), 0) : undefined }]
      : []),
    ...(rowFacts ? [{ key: 'needsVitals' as const, label: t('wardNeedsVitals', 'Needs vitals'), count: vitalsUnknown ? undefined : none.count(needsVitals.length) }] : []),
    { key: 'requests', label: t('wardRequests', 'Requests'), count: requests.data ? none.count(waiting.length) : undefined },
    ...(showBeds ? [{ key: 'beds' as const, label: t('wardBeds', 'Beds'), count: beds.data?.length }] : []),
  ];

  return (
    <AppShell title={ward?.name ?? t('ward', 'Ward')} crumb={t('wards', 'Wards')} back={{ label: t('wards', 'Wards'), to: -1, fallback: '/ward' }}>
      <ChipFilter<Tab> label={t('wardView', 'Ward view')} value={tab} onChange={setTab} options={tabs} />
      {showBeds && beds.error && tab !== 'beds' ? (
        <SectionError message={t('wardBedsFailed', "Beds didn't load, so bed numbers are not shown and discharge waits. Try again.")} onRetry={beds.retry} error={beds.error} />
      ) : null}
      {config.error ? <SectionError message={t('wardConfigFailed', "Admit, transfer and discharge settings didn't load. Try again.")} onRetry={config.retry} error={config.error} /> : null}
      {body}
      <PatientSheet
        ward={ward}
        item={patient}
        bed={patient ? bedOf(patient.patientUuid) : undefined}
        otherWards={(wards.data ?? []).filter((w) => w.uuid !== ward?.uuid)}
        onClose={() => setOpenPatient(null)}
        online={online}
        can={allowed}
        onTransfer={onTransfer}
        onDischarge={onDischarge}
        onDischarged={(p, bed, bedLeft) => setDischarged({ p, bed, bedLeft })}
        roundFacts={roundFacts}
        dischargeChecks={dischargeChecks}
        now={now}
        wait={patient ? waitOf(patient.patientUuid, inpatients) : undefined}
        onRetryList={inpatients.retry}
      />
      <DischargedSheet
        item={discharged?.p ?? null}
        ward={ward}
        bed={discharged?.bed}
        bedLeft={Boolean(discharged?.bedLeft)}
        onFreeBed={onFreeBed}
        onClose={() => setDischarged(null)}
        online={online}
        canFinish={Boolean(can.finishVisit && onFinishVisit)}
        onFinishVisit={onFinishVisit ?? (() => Promise.resolve())}
        now={now}
      />
      <RequestSheet ward={ward} item={request} onClose={() => setOpenRequest(null)} online={online} canAdmit={allowed.admit} onAdmit={onAdmit} wait={request ? waitOf(request.patientUuid, requests) : undefined} onRetryList={requests.retry} />
    </AppShell>
  );
}

// ---------------- routes ----------------

export function WardsScreen() {
  const navigate = useNavigate();
  const wards = useWards();
  const inpatients = useInpatients();
  const requests = useWardRequests();
  return <WardsView wards={wards} inpatients={inpatients} requests={requests} onOpen={(w) => navigate(`/ward/${encodeURIComponent(w.uuid)}`)} />;
}

/** TASK-0042 #8: one vitals search for the ward (fhir2 patient=a,b,c, since yesterday 00:00) + the critical worklist. */
function useWardRowFacts(patientUuids: Array<string>): Record<string, WardRowFact> | undefined {
  const config = useConfig<AgenticConfig>();
  const { t } = useTranslation();
  const concepts = useMemo(() => {
    const v = (config?.vitals ?? {}) as Partial<Record<QueueVitalKey, string>>;
    return Object.fromEntries(QUEUE_VITAL_KEYS.filter((k) => v[k]).map((k) => [k, v[k]])) as Partial<Record<QueueVitalKey, string>>;
  }, [config?.vitals]);
  const yesterday = useMemo(() => new Date(Date.now() - 86_400_000), []);
  const vitals = useQueueVitals(patientUuids, concepts, config?.criticalInterpretationCodes ?? [], yesterday);
  const crit = useCriticalWorklist({});
  return useMemo(() => {
    if (!patientUuids.length || (!vitals.data && !vitals.error)) {
      return undefined;
    }
    const out: Record<string, WardRowFact> = {};
    for (const u of patientUuids) {
      const f = vitals.data?.[u];
      const w = f ? queueVitalsWords(f, t) : undefined;
      const labs = (crit.data ?? []).filter((r) => r.patientUuid === u).map((r) => `${r.name} ${r.value}`);
      out[u] = {
        ...(f ? { vitalsAt: f.at } : vitals.data ? {} : { vitalsFailed: true }),
        ...(f?.critical.length ? { vitalsCritical: w?.critical?.replace(/^[^:]*:\s*/, '') } : {}),
        ...(labs.length ? { labCritical: labs } : {}),
      };
    }
    return out;
  }, [patientUuids, vitals.data, vitals.error, crit.data, t]);
}

export function WardScreen() {
  const { t } = useTranslation();
  const { wardUuid } = useParams();
  const [params] = useSearchParams();
  const session = useSession();
  const online = useOnline();
  const show = useShowButton();
  const revalidate = useRevalidatePatient();
  const config0 = useConfig<AgenticConfig>();
  const wards = useWards();
  const ward = wards.data?.find((w) => w.uuid === wardUuid);
  const inpatients = useInpatients();
  const config = useAdtConfig();
  const requests = useWardRequests(config.data?.encounterRole);
  const beds = useWardBeds(wardUuid, wards.bedsModule);
  const hereUuids = useMemo(
    () => (inpatients.data ?? []).filter((p) => p.wardUuid === wardUuid).map((p) => p.patientUuid).sort(),
    [inpatients.data, wardUuid],
  );
  const rowFacts = useWardRowFacts(hereUuids);
  const medicines = useMarWard(wardUuid);
  const who = { providerUuid: session?.currentProvider?.uuid };
  // TASK-0052 (ADR 0014): one encounter uuid per ADT tap target (request, patient + ward), the same on every retry
  const adtIds = useKeyedClientUuids(wardUuid);
  const outcome = useSaveOutcomeCopy();
  // BUG-0415: the result is said at once (`say`) and nothing waits. BUG-0447: the patient's rows are locked until a ward
  // list asked for after the save has answered, so nobody is admitted, moved or discharged twice from an old row
  const refresh = (patientUuid: string, msg: string | 'first-try', toast: Say = showToast, level?: 'warning') => {
    markRowSaved(rowKey.inpatient(patientUuid));
    if (msg === 'first-try') {
      outcome.on({ toast }).announce('already-saved', false, '');
    } else {
      toast(msg, level);
    }
    revalidate(patientUuid, ALLERGIES_STAY);
  };
  /** Each move has its own client uuid and is read back after a lost reply. Still unknown = the row waits for the list. */
  const unsure = (patientUuid: string, e: unknown): never => {
    if (e instanceof ClientUuidError && (e.unchecked || e.kind === 'conflict')) {
      markRowSaved(rowKey.inpatient(patientUuid), 'unsure');
      revalidate(patientUuid, ALLERGIES_STAY);
    }
    throw e;
  };
  const c = config.data ?? {};
  return (
    <WardView
      ward={ward}
      wards={wards}
      inpatients={inpatients}
      requests={requests}
      beds={beds}
      showBeds={wards.bedsModule && Boolean(ward?.totalBeds)}
      config={config}
      online={online}
      can={{ admit: show('ward.admit'), transfer: show('ward.transfer'), discharge: show('ward.discharge'), finishVisit: show('visit.end') }}
      rowFacts={rowFacts}
      medicines={medicines}
      vitalsDueHours={config0?.ward?.vitalsDueHours ?? 8}
      key={`${wardUuid}:${params.toString()}`}
      openPatientUuid={params.get('patient') ?? undefined}
      openTab={params.get('tab') === 'requests' ? 'requests' : undefined}
      onAdmit={async (r, say) => {
        const key = `admit:${r.patientUuid}`;
        const res = await renewAfter(() => adtIds.renew(key), admit(r, wardUuid!, c, who, (step) => adtIds.get(key, step))).catch((e) => unsure(r.patientUuid, e));
        if (res === 'already-saved') {
          refresh(r.patientUuid, 'first-try', say);
          return;
        }
        refresh(r.patientUuid, t('wardAdmittedToast', '{{name}} admitted to {{ward}}.', { name: r.patientName, ward: ward?.name ?? '', interpolation: { escapeValue: false } }), say);
      }}
      onTransfer={async (p, to, say) => {
        const key = `transfer:${p.patientUuid}|${to.uuid}`;
        const res = await renewAfter(() => adtIds.renew(key), requestTransfer(p, wardUuid!, to.uuid, c, who, (step) => adtIds.get(key, step))).catch((e) => unsure(p.patientUuid, e));
        if (res === 'already-saved') {
          refresh(p.patientUuid, 'first-try', say);
          return;
        }
        refresh(p.patientUuid, t('wardTransferToast', 'Transfer to {{ward}} requested.', { ward: to.name, interpolation: { escapeValue: false } }), say);
      }}
      onDischarge={async (p, bed, say) => {
        const key = `discharge:${p.patientUuid}`;
        let res: Awaited<ReturnType<typeof discharge>>;
        try {
          res = await renewAfter(() => adtIds.renew(key), discharge(p, wardUuid!, c, who, bed?.id, (step) => adtIds.get(key, step)));
        } catch (e) {
          if (e instanceof BedNotFreed) {
            adtIds.renew(key); // the discharge is saved; only the bed is left
            refresh(
              p.patientUuid,
              isNotConfirmed(e.cause)
                ? t('wardBedNotConfirmed', 'Discharged. The bed did not answer in time and may still be marked taken: check it in Bed management.')
                : t('wardBedNotFreed', 'Discharged. The bed is still marked taken: free it in Bed management.'),
              say,
              'warning',
            );
            return 'bed-not-freed';
          }
          return unsure(p.patientUuid, e);
        }
        if (res === 'already-saved') {
          // BUG-0131: a retry that found the first discharge says so (copy guide §3.1), as Admit and Transfer
          refresh(p.patientUuid, 'first-try', say);
          return;
        }
        refresh(p.patientUuid, t('wardDischargedToast', '{{name}} discharged.', { name: p.patientName, interpolation: { escapeValue: false } }), say);
      }}
      onFreeBed={async (p, bed, say = showToast) => {
        await freeBed(bed.id!, p.patientUuid, wardUuid!);
        beds.retry();
        say(t('wardBedFreed', 'Bed {{bed}} is free.', { bed: bed.number, interpolation: { escapeValue: false } }));
      }}
      onFinishVisit={async (p, say = showToast) => {
        await endVisit(p.visitUuid!);
        markRowSaved(rowKey.visit(p.visitUuid!));
        revalidate(p.patientUuid, ALLERGIES_STAY);
        say(t('visitEndedToast', 'Visit ended.'));
      }}
    />
  );
}
