/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useEnded } from '../resources/list-currency';
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from '../components/leave-button.component';
import { useSummaryLoadPhase } from './summary-load-phase';
import { MedReviewStrip } from '../chart/med-review-strip.component';
import React, { useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { ConfigurableLink, navigate, useConfig } from '@openmrs/esm-framework';
import { OverflowMenuVertical } from '@carbon/react/icons';
import type { AgenticConfig } from '../config-schema';
import { useMedicineHistory } from '../resources/medicines-history.resource';
import { dosingLine } from '../resources/orders.resource';
import { useShowButton } from '../shell/buttons';
import { Alert, AlertBadge } from '../components/alert.component';
import { Button } from '../kit/primitives.component';
import { EmptyNote, Section, SectionError, SectionNoAccess, SectionSkeleton } from '../components/section.component';
import { isPermissionDenied } from '../utils/errors';
import { breakAtSlash, Field, List, ListRow } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import { kitStyles } from '../kit/primitives.component';
import type { MedicationItem, MedicationSummary } from '../resources/patient-summary.resource';
import { type SaveError, SaveErrorAlert, toSaveError } from './edit-common';
import editStyles from './summary-edit.scss';
import type { PagedResult } from '../resources/paging';
import { phonePatientPath } from '../utils/paths';
import { type OrderAckFeature, OrderAckLines, useOrderAckFeature } from '../components/order-ack.component';
import { type RequestStopFeature, useRequestStopFeature } from '../chart/use-stop-order';
import { RequestStopSheet } from '../chart/request-stop-sheet.component';
import { useActiveVisit } from '../resources/patient-summary.resource';
import { useOnline } from '../hooks/useOnline';
import styles from './summary-sections.scss';

const SHOWN = 3;

interface Props {
  result: PagedResult<MedicationSummary>;
  patientUuid: string;
  chartBasePath: string;
  savedAtStamp?: Date;
  /**
   * Medicines review (TASK-0022): stop one medicine (the confirm sheet's "Stop medicine" tap; reuses the order
   * discontinue flow). Absent = no Stop buttons.
   */
  onStop?: (m: MedicationItem, reason: string) => Promise<void>;
  /** Why stopping is not possible right now (offline, no visit, no provider record); shown in the sheet. */
  stopBlocked?: string;
  /** "Add medicine": opens the drug order form (Sign order). Absent = no button. */
  onAdd?: () => void;
}

interface ViewProps extends Props {
  /** TASK-0080b: read-only "Acknowledged by …" lines (useOrderAckFeature({ read })). Absent = none. */
  ack?: OrderAckFeature;
  /** TASK-0079b: the nurse's Request stop (useRequestStopFeature). Ignored when `onStop` is there (never both). */
  requestStop?: RequestStopFeature;
  online?: boolean;
}

/** What the Request stop sheet needs about one medicine (chart Medicines rows, Summary rows). */
export interface MedicineToStop {
  uuid: string;
  name: string;
  line?: string;
}

/**
 * TASK-0079b: Request stop for medicine lists (Summary, chart Medicines), on the chart Orders contract: the same
 * RequestStopSheet and the same feature object (switch + COSIGN_ONLY_IDS + Send for cosign + episodes >= 1.9.0, from
 * useRequestStopFeature; one shared pending-orders read). A stop already asked for (server list, or sent from here) =
 * the quiet "Stop requested · waiting for …" line and no second request. Medicines are drug orders (orderTypeUuid = the
 * configured drug order type), so the stop line is a drugorder DISCONTINUE.
 */
export function useMedicineStopRequest(feature: RequestStopFeature | undefined, online: boolean) {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const drugType = config?.orders?.drugOrderTypeUuid;
  const [asking, setAsking] = useState<MedicineToStop | null>(null);
  const [requested, setRequested] = useState<Record<string, string | undefined>>({});
  const askedFor = (uuid: string): { cosignerName?: string } | undefined =>
    feature ? (feature.pending[uuid] ?? (uuid in requested ? { cosignerName: requested[uuid] } : undefined)) : undefined;
  const text = (s: { cosignerName?: string }) =>
    s.cosignerName
      ? t('stopRequestedWaitingFor', 'Stop requested · waiting for {{name}}', { name: s.cosignerName, interpolation: { escapeValue: false } })
      : t('stopRequestedWaiting', 'Stop requested · waiting for cosign');
  const lineFor = (uuid: string) => {
    const s = askedFor(uuid);
    return s ? (
      <span className={kitStyles.small} style={{ display: 'block', overflowWrap: 'anywhere' }} data-testid="stop-requested">
        {text(s)}
      </span>
    ) : null;
  };
  const sheet = feature ? (
    <RequestStopSheet
      open={Boolean(asking)}
      item={asking?.uuid}
      title={asking?.name}
      line={asking?.line}
      online={online}
      blocked={feature.blocked}
      path={feature.path}
      visitUuid={feature.visitUuid}
      onClose={() => setAsking(null)}
      onStale={feature.onStale}
      onSend={async (reason, cosigner) => {
        const m = asking;
        if (!m) {
          return;
        }
        await feature.onSend({ uuid: m.uuid, name: m.name, type: 'Drug Order', orderTypeUuid: drugType }, reason, cosigner);
        setRequested((r) => ({ ...r, [m.uuid]: cosigner.name }));
      }}
    />
  ) : null;
  /** Request stop may be offered on this (active, not stopped here) row. */
  const canAsk = (uuid: string) => Boolean(feature) && !askedFor(uuid);
  return { on: Boolean(feature), askedFor, text, lineFor, canAsk, ask: setAsking, sheet };
}

/** What the Stop confirm shows: the name and the dosing (a ready `line`, or dose · route · frequency). */
export interface StoppableMedicine {
  name: string;
  dose?: string;
  route?: string;
  frequency?: string;
  line?: string;
}

/**
 * Stop-one-medicine confirm sheet (Summary and Medicines). Nothing is written until "Stop medicine".
 * TASK-0037: `fromAssistant` = opened by the chart assistant ("stop the metformin"): says so, still one human tap.
 */
function StopMedicineSheetBody<T extends StoppableMedicine>({
  med,
  onClose,
  onStop,
  blocked,
  fromAssistant,
}: {
  med: T | null;
  onClose: () => void;
  onStop: (m: T, reason: string) => Promise<void>;
  blocked?: string;
  fromAssistant?: boolean;
}) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);
  const close = () => {
    setReason('');
    setError(null);
    onClose();
  };
  const confirm = async () => {
    if (!med || busy || blocked) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onStop(med, reason);
      setReason('');
      onClose();
    } catch (e) {
      setError(toSaveError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={Boolean(med)}
      onClose={close}
      title={t('stopMedicineQ', 'Stop this medicine?')}
      footer={
        <>
          <LeaveButton saving={busy} onLeave={close}>
            {t('keepMedicine', 'Keep medicine')}
          </LeaveButton>
          <Button variant="danger" onClick={confirm} disabled={busy || Boolean(blocked)}>
            {busy ? t('stopping', 'Stopping…') : t('stopMedicine', 'Stop medicine')}
          </Button>
        </>
      }
    >
      {med ? (
        <div className={editStyles.form}>
          {fromAssistant ? (
            <Alert level="info" role="status" title={t('stopDraftFromAssistant', 'Draft from Assistant: check this is the right medicine')}>
              {t('stopDraftBody', 'Nothing is stopped until you tap Stop medicine.')}
            </Alert>
          ) : null}
          <p>
            <b>{breakAtSlash(med.name)}</b>
            {med.line || [med.dose, med.route, med.frequency].filter(Boolean).length ? (
              <span className={kitStyles.small}> · {med.line || [med.dose, med.route, med.frequency].filter(Boolean).join(' · ')}</span>
            ) : null}
          </p>
          <Field label={t('stopReason', 'Reason (optional)')} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} disabled={busy} />
          <p className={kitStyles.small}>{t('stopOrderHint', 'The order ends now, under your name. It stays in the record as stopped.')}</p>
          {blocked ? <Alert level="warning" role="status" title={blocked} /> : null}
          <SaveErrorAlert
            safeAgain
            error={error}
            forbidden={t('noStopAccess', "You don't have access to stop orders. Ask your clinic admin if you need it.")}
            failed={t('medicineNotStopped', 'Medicine not stopped. Try again.')}
          />
        </div>
      ) : null}
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const StopMedicineSheet = perOpening(StopMedicineSheetBody, (p) => ({ open: Boolean(p.med), item: (p.med as { id?: string } | null)?.id })) as unknown as typeof StopMedicineSheetBody;

/**
 * TASK-0036 follow-up (acceptance #1): one medicine's actions in a bottom sheet (thumb zone), opened from the row's
 * one "⋮" button, so a row stays two lines. Renew = 2 taps (⋮, Renew), then Sign on the order form.
 * TASK-0038 #8: shared with Orders and Medicines (same sheet everywhere); there Renew sits on the row, so the sheet holds
 * Change dose and Stop (pass no onRenew).
 */
export function MedicineActionsSheet<T extends { name: string; highAlert?: boolean }>({
  med,
  line,
  onClose,
  onRenew,
  onChange,
  onStop,
  onRequestStop,
}: {
  med: T | null;
  line?: string;
  onClose: () => void;
  onRenew?: (m: T) => void;
  onChange?: (m: T) => void;
  onStop?: (m: T) => void;
  /** TASK-0079b: the nurse's Request stop (never with onStop). */
  onRequestStop?: (m: T) => void;
}) {
  const { t } = useTranslation();
  const name = med?.name ?? '';
  const named = { name, interpolation: { escapeValue: false } };
  return (
    <Sheet open={Boolean(med)} onClose={onClose} kicker={t('activeMedicine', 'Active medicine')} title={name}>
      {med ? (
        <div className={styles.medActions}>
          {line || med.highAlert ? (
            <p className={kitStyles.small}>
              {med.highAlert ? <AlertBadge level="critical">{t('highAlert', 'High-alert')}</AlertBadge> : null} {line}
            </p>
          ) : null}
          {onRenew ? (
            <Button variant="primary" block onClick={() => onRenew(med)} aria-label={t('renewNamed', 'Renew {{name}}', named)}>
              {t('renew', 'Renew')}
            </Button>
          ) : null}
          {onChange ? (
            <Button block onClick={() => onChange(med)} aria-label={t('changeDoseNamed', 'Change dose of {{name}}', named)}>
              {t('changeDose', 'Change dose')}
            </Button>
          ) : null}
          {onStop ? (
            <Button variant="ghost" block onClick={() => onStop(med)} aria-label={t('stopMedicineNamed', 'Stop {{name}}', named)}>
              {t('stop', 'Stop')}
            </Button>
          ) : null}
          {onRequestStop && !onStop ? (
            <Button variant="ghost" block onClick={() => onRequestStop(med)} aria-haspopup="dialog" aria-label={t('requestStopNamed', 'Request stop for {{name}}', named)}>
              {t('requestStop', 'Request stop')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </Sheet>
  );
}

/**
 * The Summary's Active medicines with the chart features read here (the summary screen passes only its own props):
 * TASK-0080b ack lines from step 2 (`secondary`) on, TASK-0079b Request stop for a cosign persona (the visit is read
 * only then; same SWR key as the summary's own visit read).
 */
export default function MedicationsSection(props: Props) {
  const secondary = useSummaryLoadPhase().secondary;
  const show = useShowButton();
  const ack = useOrderAckFeature({ read: secondary });
  const asking = !props.onStop && show('order.requestStop');
  const visit = useActiveVisit(asking ? props.patientUuid : '');
  const requestStop = useRequestStopFeature(asking ? props.patientUuid : '', visit.data === undefined ? undefined : (visit.data?.uuid ?? null));
  const online = useOnline();
  return <MedicationsSectionView {...props} ack={secondary && ack.read ? ack : undefined} requestStop={asking ? requestStop : undefined} online={online} />;
}

/** Active medicines: high-alert first, first 3 shown as dense rows, then "View all N medicines". */
export function MedicationsSectionView({ result, patientUuid, chartBasePath, savedAtStamp, onStop, stopBlocked, onAdd, ack, requestStop, online = true }: ViewProps) {
  const { t } = useTranslation();
  // TASK-0079b: never next to a direct Stop (COSIGN_ONLY_IDS already hides it from a direct signer)
  const ask = useMedicineStopRequest(onStop ? undefined : requestStop, online);
  const [stopping, setStopping] = useState<MedicationItem | null>(null);
  const [acting, setActing] = useState<MedicationItem | null>(null);
  // Stopped here: shown as "Stopped" without a Stop button until the list reloads (no second discontinue, BUG-0001).
  const [stoppedIds, setStoppedIds] = useState<Array<string>>([]);
  const ended = useEnded(result.readAt); // BUG-0478
  const [expanded, setExpanded] = useState(false);
  const review = Boolean(onStop || onAdd);
  // TASK-0036 #3/#7/#10: Renew / Change dose open the order form prefilled (nothing written until Sign); the row shows
  // the order's own dosing ("650 mg · oral · thrice daily") from the medicine history (same request as Orders/Medicines).
  const config = useConfig<AgenticConfig>();
  // framework navigate (as the "View all" ConfigurableLink): the section is also rendered outside a router (gallery, tests)
  const open = (mode: 'renew' | 'change', id: string) => navigate({ to: phonePatientPath(patientUuid, `orders/new?${mode}=${encodeURIComponent(id)}`) });
  const show = useShowButton();
  const canChange = review && show('order.new');
  // TASK-0049: the dosing lines are step 2 on the summary (after allergies / meds / vitals); until then rows show the FHIR dose
  const history = useMedicineHistory(
    useSummaryLoadPhase().secondary ? patientUuid : '',
    config.orders?.careSettingUuid ?? '',
    config.orders?.drugOrderTypeUuid ?? '',
    config.paging?.listMaxPages,
  );
  const asNeeded = t('asNeededShort', 'as needed');
  const lineOf = (m: MedicationItem) => {
    const h = history.data?.find((x) => x.uuid === m.id);
    return h?.dosing && h.dosing.dose !== undefined ? dosingLine(h.dosing, asNeeded) : [m.dose?.replace(/(\d)\.0(?!\d)/g, '$1'), m.route, m.frequency].filter(Boolean).join(' · ') || m.instructions;
  };
  // TASK-0036 #9: the section's one action sits in the head (as Problems, Vitals, Episodes)
  const add = onAdd ? (
    <Button variant="secondary" size="sm" onClick={onAdd} aria-label={t('addMedicine', 'Add medicine')}>
      {t('add', 'Add')}
    </Button>
  ) : undefined;
  const { data, error, isLoading, retry, page } = result;
  const partial = Boolean(page && !page.complete);
  const partialAlert = partial ? (
    <Alert
      level="warning"
      role="status"
      title={t('medicinesPartial', 'Not all medicine orders loaded ({{n}} read).', { n: page?.fetched ?? 0 })}
      actions={
        <Button variant="moss" onClick={retry}>
          {t('tryAgain', 'Try again')}
        </Button>
      }
    >
      {t('medicinesPartialBody', 'An active medicine may be missing here. Check the full medicines list.')}
    </Alert>
  ) : null;
  const title = t('activeMedicines', 'Active medicines');
  let content: React.ReactNode;
  let bare = false;
  if (error && isPermissionDenied(error)) {
    content = <SectionNoAccess />; // TASK-0057: refused for this role, not a load error
  } else if (error) {
    content = <SectionError message={t('medicinesFailed', "Medicines didn't load. Try again.")} onRetry={retry} />;
  } else if (isLoading || !data) {
    content = <SectionSkeleton label={t('loadingMedicines', 'Loading medicines')} />;
  } else if (data.active.length === 0 && partial) {
    content = partialAlert;
  } else if (data.active.length === 0) {
    content = <EmptyNote>{data.everRecorded ? t('noActiveMedicines', 'No active medicines.') : t('medicinesNotRecorded', 'Medicines not recorded.')}</EmptyNote>;
  } else {
    bare = true;
    content = (
      <>
        {partialAlert}
        <List>
          {data.active.slice(0, expanded ? undefined : SHOWN).map((m) => {
            const stopped = stoppedIds.includes(m.id) || Boolean(ended(m.id));
            const askable = !stopped && ask.canAsk(m.id);
            const asked = stopped ? null : ask.lineFor(m.id);
            // TASK-0080b: read-only "Acknowledged by …" under the dosing line (renders nothing when none)
            const lines = ack ? <OrderAckLines feature={ack} orderUuid={m.id} /> : null;
            return (
              <ListRow
                key={m.id}
                title={m.name}
                subtitle={
                  lines || asked ? (
                    <>
                      {lineOf(m)}
                      {lines}
                      {asked}
                    </>
                  ) : (
                    lineOf(m)
                  )
                }
                end={
                  (canChange || onStop || askable) && !stopped ? (
                    <Button
                      variant="ghost"
                      iconOnly
                      onClick={() => setActing(m)}
                      aria-haspopup="dialog"
                      aria-label={t('medicineActionsNamed', 'Actions for {{name}}', { name: m.name, interpolation: { escapeValue: false } })}
                    >
                      <OverflowMenuVertical size={20} aria-hidden="true" />
                    </Button>
                  ) : undefined
                }
                extra={
                  m.highAlert || stopped ? (
                    <>
                      {m.highAlert ? <AlertBadge level="critical">{t('highAlert', 'High-alert')}</AlertBadge> : null}
                      {stopped ? <AlertBadge level="neutral">{t('orderStoppedWord', 'Stopped')}</AlertBadge> : null}
                    </>
                  ) : undefined
                }
              />
            );
          })}
        </List>
        {review && data.active.length > SHOWN ? (
          <div className={editStyles.actions}>
            <Button variant="ghost" size="sm" onClick={() => setExpanded((x) => !x)} aria-expanded={expanded}>
              {expanded ? t('showFewerMedicines', 'Show fewer') : t('showAllMedicines', 'Show all {{count}} medicines', { defaultValue_one: 'Show {{count}} medicine', count: data.active.length })}
            </Button>
          </div>
        ) : null}
        {!review && data.active.length > SHOWN ? (
          <ConfigurableLink className={styles.link} to={phonePatientPath(patientUuid, 'medicines')}>
            {t('viewAllMedicines', 'View all {{count}} medicines', { count: data.active.length })}
          </ConfigurableLink>
        ) : null}
      </>
    );
  }
  return (
    <Section
      id="amrs-meds"
      title={title}
      count={data?.active.length || undefined}
      savedAtStamp={savedAtStamp}
      bare={bare}
      action={
        review ? (
          <>
            {/* TASK-0041 #5 / BUG-0057: review stamp + Review in the head row (self-contained; nothing when the server has no review API) */}
            <MedReviewStrip variant="head" patientUuid={patientUuid} onChangeDose={canChange ? (id) => open('change', id) : undefined} />
            {add}
          </>
        ) : (
          add
        )
      }
    >
      {content}
      {canChange || onStop || ask.on ? (
        <MedicineActionsSheet
          med={acting}
          line={acting ? lineOf(acting) : undefined}
          onClose={() => setActing(null)}
          onRenew={canChange ? (m) => open('renew', m.id) : undefined}
          onChange={canChange ? (m) => open('change', m.id) : undefined}
          onStop={
            onStop
              ? (m) => {
                  setActing(null);
                  setStopping(m);
                }
              : undefined
          }
          onRequestStop={
            acting && ask.canAsk(acting.id)
              ? (m) => {
                  setActing(null);
                  ask.ask({ uuid: m.id, name: m.name, line: lineOf(m) });
                }
              : undefined
          }
        />
      ) : null}
      {ask.sheet}
      {onStop ? (
        <StopMedicineSheet
          med={stopping}
          onClose={() => setStopping(null)}
          blocked={stopBlocked}
          onStop={async (m, reason) => {
            await onStop(m, reason);
            setStoppedIds((ids) => [...ids, m.id]);
          }}
        />
      ) : null}
    </Section>
  );
}
