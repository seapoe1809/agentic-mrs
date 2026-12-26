/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { RowWaitBadge } from '../components/row-wait.component';
import { useEnded } from '../resources/list-currency';
import { useNone } from '../hooks/useNone';
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from '../components/leave-button.component';
import { ClientUuidError } from '../utils/client-uuid';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { NotConfirmed } from '../components/not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { ALLERGIES_STAY, useRevalidatePatient } from '../resources/revalidate';
import { useDiscardGuard } from '../components/discard-guard.component';
import { useLookBeforeResend } from '../hooks/useClientUuid';
import React, { useEffect, useMemo, useState } from 'react';
import dayjs from 'dayjs';
import { useConfig } from '@openmrs/esm-framework';
import { useSearchParams } from 'react-router-dom';
import { useTranslation } from '../utils/i18n';
import { usePatient, useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge, type AlertLevel } from '../components/alert.component';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import { NoneText, EmptyNote, Section, SectionError, SectionSkeleton } from '../components/section.component';
import { StartVisitSheet, isDeceased, useVisitStart } from '../components/visit-sheets.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { Field, List, ListRow, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import { PlusIcon } from '../shell/icons.component';
import { useShowButton } from '../shell/buttons';
import PatientHeader from '../screens/patient-header.component';
import { useActiveVisit } from '../resources/patient-summary.resource';
import {
  type ImmunizationItem,
  type ImmunizationSchedules,
  type SeriesStatus,
  type VaccineOption,
  buildImmunizationPayload,
  findSavedImmunization,
  immunizationKey,
  cielUuid,
  seriesConceptUuids,
  deleteImmunization,
  saveImmunization,
  scheduleApplies,
  scheduleStatus,
  updateImmunization,
  useImmunizations,
  useVaccineOptions,
} from '../resources/immunizations.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { isPermissionDenied } from '../utils/errors';
import { useAssistantDraftEvent } from '../assistant/use-assistant-draft';
import { formatDisplayDate } from '../utils/format';
import styles from './chart.scss';
import { useSchedules } from './immunization-schedules';

// TASK-0039 #6 (desktop parity: Immunizations dashboard with doses per vaccine and edit). One row per vaccine series
// with doses given and the next dose (due / overdue / upcoming) from the knowledgebase schedule (India UIP by default,
// CDC as a market option; draft, clinical sign-off pending); "Give vaccines" records several in one Save (one FHIR
// Immunization POST each, in order, to the active visit, as the O3 immunizations app); a dose can be edited or removed.

const dateOnly = (iso?: string) => (iso ? formatDisplayDate(iso.slice(0, 10)) : '');
const todayIso = (now: Date = new Date()) => dayjs(now).format('YYYY-MM-DD');

// TASK-0056 part 2: in ./immunization-schedules (the summary's section needs only this hook); re-exported.
export { useSchedules } from './immunization-schedules';

export function useStatusWords() {
  const { t } = useTranslation();
  return (r: SeriesStatus): { level: AlertLevel; word: string } => {
    switch (r.status) {
      case 'overdue':
        return { level: 'warning', word: t('immOverdueSince', 'Overdue since {{date}}', { date: dateOnly(r.date) }) };
      case 'due':
        return { level: 'info', word: t('immDueNow', 'Due now') };
      case 'upcoming':
        return { level: 'neutral', word: t('immDueOn', 'Due {{date}}', { date: dateOnly(r.date) }) };
      case 'missed':
        return {
          level: 'neutral',
          word: t('immNoLongerGivenDose', '{{dose}} no longer given at this age', { dose: r.missed[r.missed.length - 1]?.label ?? '' }),
        };
      default:
        return { level: 'success', word: t('immComplete', 'Complete') };
    }
  };
}

// ---------------- give (several vaccines, one Save) ----------------

export interface GiveItem {
  key: string;
  vaccine: VaccineOption;
  /** TASK-0040: schedule rows: every concept whose doses count for the series (pentavalent and DTP for Penta/DPT). */
  counts?: Array<string>;
  doseNumber?: number;
  label: string;
  sub?: string;
  level?: AlertLevel;
  word?: string;
}

export interface GiveSheetProps {
  open: boolean;
  onClose: () => void;
  online: boolean;
  hasVisit: boolean | undefined;
  hasProvider: boolean;
  /** Due / overdue first (from the schedule), then every other vaccine on the server. */
  items: Array<GiveItem>;
  loading?: boolean;
  /** Saves each ticked vaccine; resolves with the keys that failed (kept ticked so Save retries them). */
  onSave: (picked: Array<GiveItem & { lot?: string }>, date: string) => Promise<Array<string>>;
  onStartVisit?: () => void;
  now?: Date;
  /** TASK-0040: the assistant's proposal: these rows ticked and this date (only when named); Save is the only write. */
  preset?: { keys: Array<string>; date?: string; missing?: Array<string> };
}

/** TASK-0040: what add_immunization asks for (assistant contract). */
export interface AssistVaccineWords {
  vaccines: Array<{ name: string; concept?: string; doseNumber?: number }>;
  date?: string;
}

/**
 * TASK-0040: the assistant's vaccines matched to the Give rows: by concept uuid (dashed, or a CIEL code), else by name
 * words in the row label or vaccine name. Schedule rows come first, so "penta 3" ticks the schedule row. A dose number
 * is applied only when the assistant named one; anything not found is listed (never invented).
 */
export function matchAssistVaccines(
  items: Array<GiveItem>,
  words: AssistVaccineWords | undefined,
): { keys: Array<string>; doses: Record<string, number>; missing: Array<string> } {
  const keys: Array<string> = [];
  const doses: Record<string, number> = {};
  const missing: Array<string> = [];
  for (const v of words?.vaccines ?? []) {
    const concept = v.concept ? (/^\d+$/.test(v.concept) ? cielUuid(v.concept) : v.concept) : undefined;
    const n = v.name.trim().toLowerCase();
    const free = items.filter((i) => !keys.includes(i.key));
    const byConcept = (list: Array<GiveItem>) =>
      concept ? list.find((i) => i.vaccine.uuid === concept || Boolean(i.counts?.includes(concept))) : undefined;
    // the whole name, else its first word ("Pentavalent (DTP-HepB-Hib)" -> "pentavalent")
    const first = n.split(/[^a-z0-9]+/)[0] ?? '';
    const byName = (list: Array<GiveItem>) =>
      list.find((i) => [i.label, i.vaccine.display, i.vaccine.serverDisplay ?? ''].some((x) => x.toLowerCase().includes(n))) ??
      (first.length >= 3 ? list.find((i) => [i.label, i.vaccine.display].some((x) => x.toLowerCase().includes(first))) : undefined);
    // the child's schedule row first (it records the right product for the age, e.g. DTP after 1 year), then the rest
    const sched = free.filter((i) => i.key.startsWith('s:'));
    const rest = free.filter((i) => !i.key.startsWith('s:'));
    const hit = byConcept(sched) ?? byName(sched) ?? byConcept(rest) ?? byName(rest);
    if (!hit) {
      missing.push(v.name);
      continue;
    }
    keys.push(hit.key);
    if (v.doseNumber) {
      doses[hit.key] = v.doseNumber;
    }
  }
  return { keys, doses, missing };
}

function GiveVaccinesSheetBody({ open, onClose, online, hasVisit, hasProvider, items, loading, onSave, onStartVisit, now = new Date(), preset }: GiveSheetProps) {
  const { t } = useTranslation();
  const today = todayIso(now);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [lots, setLots] = useState<Record<string, string>>({});
  const [date, setDate] = useState(today);
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<Array<string>>([]);
  const [forbidden, setForbidden] = useState(false);
  useEffect(() => {
    if (open) {
      setPicked(Object.fromEntries((preset?.keys ?? []).map((k) => [k, true])));
      setLots({});
      setDate(preset?.date && preset.date <= todayIso(now) ? preset.date : todayIso(now));
      setQuery('');
      setFailed([]);
      setForbidden(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const chosen = items.filter((i) => picked[i.key]);
  const q = query.trim().toLowerCase();
  const shown = items.filter((i) => !q || i.label.toLowerCase().includes(q) || i.vaccine.display.toLowerCase().includes(q) || picked[i.key]);
  const future = date > today;
  const blocked = !online || hasVisit === false || !hasProvider;
  const save = async () => {
    if (!chosen.length || blocked || future || !date) {
      return;
    }
    setSaving(true);
    setFailed([]);
    setForbidden(false);
    try {
      const bad = await onSave(
        chosen.map((c) => ({ ...c, lot: lots[c.key] })),
        date,
      );
      if (bad.length) {
        setFailed(bad);
        setPicked(Object.fromEntries(bad.map((k) => [k, true])));
      } else {
        onClose();
      }
    } catch (e) {
      setForbidden(isPermissionDenied(e));
      setFailed(chosen.map((c) => c.key));
    } finally {
      setSaving(false);
    }
  };
  const due = shown.filter((i) => i.level === 'warning' || i.level === 'info');
  const rest = shown.filter((i) => !(i.level === 'warning' || i.level === 'info'));
  const row = (i: GiveItem) => {
    const on = Boolean(picked[i.key]);
    return (
      <li key={i.key} className={styles.immPickItem}>
        <button
          type="button"
          role="checkbox"
          aria-checked={on}
          className={styles.immPick}
          onClick={() => setPicked((x) => ({ ...x, [i.key]: !on }))}
          disabled={saving}
        >
          <span className={styles.immBox} aria-hidden="true">
            {on ? '✓' : ''}
          </span>
          <span className={styles.immPickText}>
            <span>{i.label}</span>
            {i.sub ? <small>{i.sub}</small> : null}
            {i.word ? <AlertBadge level={i.level ?? 'neutral'}>{i.word}</AlertBadge> : null}
          </span>
        </button>
        {on ? (
          <Field
            label={t('lotFor', 'Lot number for {{name}} (optional)', { name: i.label })}
            hideLabel
            placeholder={t('lotOptional', 'Lot number (optional)')}
            autoComplete="off"
            maxLength={255}
            value={lots[i.key] ?? ''}
            onChange={(e) => setLots((x) => ({ ...x, [i.key]: e.target.value }))}
            disabled={saving}
          />
        ) : null}
      </li>
    );
  };
  // TASK-0051 handoff: a typed lot number or a vaccine ticked by hand asks before X / Back / Cancel throws it away
  const presetKeys = new Set(preset?.keys ?? []);
  const guard = useDiscardGuard(
    open && !saving && (Object.values(lots).some((v) => v.trim()) || chosen.some((i) => !presetKeys.has(i.key))),
    onClose,
  );
  return (
    <>
    <Sheet
      open={open}
      onClose={guard.requestClose}
      title={t('giveVaccines', 'Give vaccines')}
      full
      footer={
        <>
          <LeaveButton saving={saving} onLeave={guard.requestClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="primary" onClick={save} disabled={saving || blocked || !chosen.length || future} data-testid="give-save">
            {saving
              ? t('saving', 'Saving…')
              : hasVisit === false
                ? t('startVisitFirst', 'Start a visit first')
                : chosen.length === 1
                ? t('saveOneVaccine', 'Save 1 vaccine')
                : t('saveNVaccines', 'Save {{n}} vaccines', { n: chosen.length })}
          </Button>
        </>
      }
    >
      <div className={styles.immForm}>
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {t('giveVaccinesLead', 'Tick every vaccine given. One Save records them all in this visit.')}
        </p>
        {preset ? (
          <p className={kitStyles.small} style={{ margin: 0 }} data-testid="give-assist">
            {t('giveFromAssistant', 'Ticked by the assistant. Check each vaccine, dose and date, then tap Save.')}
          </p>
        ) : null}
        {preset?.missing?.length ? (
          <Alert
            level="warning"
            role="status"
            title={t('giveAssistMissing', 'Not found in the vaccine list: {{names}}. Tick it yourself if it was given.', {
              names: preset.missing.join(', '),
              interpolation: { escapeValue: false },
            })}
          />
        ) : null}
        {hasVisit === false ? (
          <Alert
            level="warning"
            role="status"
            title={t('noActiveVisit', 'No active visit')}
            actions={
              onStartVisit ? (
                <Button variant="moss" onClick={onStartVisit}>
                  {t('startVisit', 'Start visit')}
                </Button>
              ) : undefined
            }
          >
            {t('immunizationNeedsVisitPhone', 'Vaccines are saved to the current visit. Start a visit, then save.')}
          </Alert>
        ) : null}
        {!hasProvider ? (
          <Alert level="warning" role="status" title={t('immNeedsProvider', 'Your account is not linked to a provider, so vaccines cannot be saved. Ask your clinic admin.')} />
        ) : null}
        {failed.length ? (
          <Alert
            level="critical"
            role="alert"
            word={t('alertNotSaved', 'Not saved')}
            title={
              forbidden
                ? t('noImmunizationAccess', "You don't have access to record immunizations. Ask your clinic admin if you need it.")
                : t('immSomeFailed', '{{n}} not saved: {{list}}. They are still ticked. Try again.', {
                    n: failed.length,
                    list: items.filter((i) => failed.includes(i.key)).map((i) => i.label).join(', '),
                  })
            }
          />
        ) : null}
        <Field
          label={t('dateGiven', 'Date given')}
          type="date"
          max={today}
          value={date}
          onChange={(e) => setDate(e.target.value)}
          error={future ? t('dateNotFuture', 'The date cannot be in the future.') : !date ? t('dateRequired', 'Enter the date.') : undefined}
          disabled={saving}
        />
        {items.length > 8 ? (
          <Field
            label={t('filterVaccines', 'Filter vaccines')}
            hideLabel
            placeholder={t('filterVaccines', 'Filter vaccines')}
            type="search"
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        ) : null}
        {loading ? <SkeletonList rows={4} label={t('loadingVaccines', 'Loading vaccines')} /> : null}
        {due.length ? (
          <fieldset className={styles.immGroup}>
            <legend>{t('immDueGroup', 'Due now')}</legend>
            <ul className={styles.immPickList}>{due.map(row)}</ul>
          </fieldset>
        ) : null}
        {rest.length ? (
          <fieldset className={styles.immGroup}>
            <legend>{due.length ? t('immOtherVaccines', 'Other vaccines') : t('vaccines', 'Vaccines')}</legend>
            <ul className={styles.immPickList}>{rest.map(row)}</ul>
          </fieldset>
        ) : null}
        {!loading && !items.length ? <Alert level="warning" title={t('noVaccinesConfigured', 'No vaccines are set up on the server. Ask your clinic admin.')} /> : null}
      </div>
    </Sheet>
    {guard.prompt}
    </>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const GiveVaccinesSheet = perOpening(GiveVaccinesSheetBody, (p) => ({ open: p.open }));

// ---------------- edit / remove one dose ----------------

function EditDoseSheetBody({
  dose,
  onClose,
  online,
  onSave,
  onDelete,
  canDelete,
  now = new Date(),
}: {
  dose: ImmunizationItem | null;
  onClose: () => void;
  online: boolean;
  onSave: (id: string, change: { date: string; doseNumber?: number; lot: string }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  canDelete: boolean;
  now?: Date;
}) {
  const { t } = useTranslation();
  const today = todayIso(now);
  const [date, setDate] = useState('');
  const [doseNo, setDoseNo] = useState('');
  const [lot, setLot] = useState('');
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'forbidden' | 'failed' | 'unknown' | null>(null);
  useEffect(() => {
    if (dose) {
      setDate((dose.date ?? '').slice(0, 10));
      setDoseNo(dose.dose ? String(dose.dose) : '');
      setLot(dose.lot ?? '');
      setConfirmRemove(false);
      setError(null);
    }
  }, [dose]);
  const n = doseNo.trim() ? Number(doseNo) : undefined;
  const badDose = n !== undefined && (!Number.isInteger(n) || n < 1 || n > 20);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onClose();
    } catch (e) {
      setError(isPermissionDenied(e) ? 'forbidden' : isNotConfirmed(e) ? 'unknown' : 'failed');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={Boolean(dose)}
      onClose={onClose}
      kicker={dose?.vaccine}
      title={confirmRemove ? t('removeDoseQ', 'Remove this dose?') : t('editDose', 'Edit dose')}
      footer={
        confirmRemove ? (
          <>
            <LeaveButton saving={busy} onLeave={onClose} onClick={() => setConfirmRemove(false)}>
              {t('keep', 'Keep')}
            </LeaveButton>
            <Button variant="danger" onClick={() => run(() => onDelete(dose!.id))} disabled={busy || !online} data-testid="remove-dose">
              {busy ? t('removing', 'Removing…') : t('removeDose', 'Remove dose')}
            </Button>
          </>
        ) : (
          <>
            <LeaveButton saving={busy} onLeave={onClose}>
              {t('cancel', 'Cancel')}
            </LeaveButton>
            <Button
              variant="primary"
              onClick={() => run(() => onSave(dose!.id, { date, doseNumber: n, lot }))}
              disabled={busy || !online || !date || date > today || badDose}
            >
              {busy ? t('saving', 'Saving…') : t('save', 'Save')}
            </Button>
          </>
        )
      }
    >
      <div className={styles.immForm}>
        {error === 'unknown' ? (
            <NotConfirmed />
          ) : error ? (
          <Alert
            level="critical"
            role="alert"
            word={t('alertNotSaved', 'Not saved')}
            title={
              error === 'forbidden'
                ? t('noImmunizationAccess', "You don't have access to record immunizations. Ask your clinic admin if you need it.")
                : t('doseChangeFailed', "The change wasn't saved. Check your connection and try again.")
            }
          />
        ) : null}
        {confirmRemove ? (
          <p className={kitStyles.small}>
            {t('removeDoseBody', 'Use this only for a dose recorded in error. {{vaccine}}, {{date}} will no longer count. The server keeps an audit record.', {
              vaccine: dose?.vaccine ?? '',
              date: dateOnly(dose?.date),
            })}
          </p>
        ) : (
          <>
            <Field
              label={t('dateGiven', 'Date given')}
              type="date"
              max={today}
              value={date}
              onChange={(e) => setDate(e.target.value)}
              error={date > today ? t('dateNotFuture', 'The date cannot be in the future.') : undefined}
              disabled={busy}
            />
            <Field
              label={t('doseNumber', 'Dose number')}
              inputMode="numeric"
              value={doseNo}
              onChange={(e) => setDoseNo(e.target.value.replace(/[^\d]/g, ''))}
              error={badDose ? t('doseNumberInvalid', 'Use a whole number from 1 to 20.') : undefined}
              disabled={busy}
            />
            <Field label={t('lotNumber', 'Lot number (optional)')} autoComplete="off" maxLength={255} value={lot} onChange={(e) => setLot(e.target.value)} disabled={busy} />
            {canDelete ? (
              <Button variant="ghost" onClick={() => setConfirmRemove(true)} disabled={busy}>
                {t('removeDoseEllipsis', 'Remove dose…')}
              </Button>
            ) : null}
          </>
        )}
      </div>
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const EditDoseSheet = perOpening(EditDoseSheetBody, (p) => ({ open: Boolean(p.dose), item: p.dose?.id }));

// ---------------- screen ----------------

export interface ImmunizationsViewProps {
  patientUuid: string;
  patient?: BannerPatient & { birthDate?: string };
  patientLoading?: boolean;
  history: TrackedResult<Array<ImmunizationItem>>;
  vaccines: TrackedResult<Array<VaccineOption>>;
  schedules: { data?: ImmunizationSchedules; error?: unknown };
  scheduleId?: string;
  hasVisit: boolean | undefined;
  hasProvider: boolean;
  online: boolean;
  canGive: boolean;
  canEdit: boolean;
  onGive: (picked: Array<GiveItem & { lot?: string }>, date: string) => Promise<Array<string>>;
  onEdit: (id: string, change: { date: string; doseNumber?: number; lot: string }) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onStartVisit?: () => void;
  initialGive?: boolean;
  now?: Date;
  /** TASK-0040: the assistant's add_immunization words; `seq` changes for each new proposal. */
  assist?: { words: AssistVaccineWords; seq: number };
}

export function ImmunizationsView(p: ImmunizationsViewProps) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const now = p.now ?? new Date();
  const words = useStatusWords();
  const [giving, setGiving] = useState(Boolean(p.initialGive) && p.canGive);
  const [editing, setEditing] = useState<ImmunizationItem | null>(null);
  const history = p.history.data ?? [];
  const birth = p.patient?.birthDate;
  const applies = scheduleApplies(p.schedules.data, birth, now);
  const ended = useEnded(p.history.readAt); // BUG-0478
  const vaccineUuids = useMemo(() => (p.vaccines.data ? new Set(p.vaccines.data.map((v) => v.uuid)) : undefined), [p.vaccines.data]);
  const sched = applies && p.schedules.data && p.history.data ? scheduleStatus(p.schedules.data, p.scheduleId, birth, history, now, vaccineUuids) : undefined;
  const overdue = sched?.rows.filter((r) => r.status === 'overdue').length ?? 0;
  const dueNow = sched?.rows.filter((r) => r.status === 'due').length ?? 0;

  // the Give list: next doses due / overdue / upcoming (recordable) first, then every other vaccine on the server
  const giveItems: Array<GiveItem> = useMemo(() => {
    const opts = p.vaccines.data ?? [];
    const byUuid = new Map(opts.map((v) => [v.uuid, v]));
    const out: Array<GiveItem> = [];
    const used = new Set<string>();
    for (const r of sched?.rows ?? []) {
      const v = r.recordUuid ? byUuid.get(r.recordUuid) : undefined;
      if (!v || !r.next) {
        continue;
      }
      const w = words(r);
      const n = r.nextDoseNumber ?? r.next.dose;
      out.push({
        key: `s:${r.series.id}`,
        vaccine: v,
        counts: seriesConceptUuids(r.series),
        doseNumber: n,
        // catch-up: earlier doses were missed, so this is the child's dose n given late (not the schedule's slot label)
        label: r.late ? r.series.label : r.next.label,
        sub: r.late
          ? t('immRecordsAsLate', '{{vaccine}} · dose {{n}}, late. Missed: {{missed}}', {
              vaccine: v.display,
              n,
              missed: r.missed.map((m) => m.label).join(', '),
              interpolation: { escapeValue: false },
            })
          : t('immRecordsAs', '{{vaccine}} · dose {{n}}', { vaccine: v.display, n }),
        level: w.level,
        word: w.word,
      });
      used.add(v.uuid);
    }
    for (const v of opts) {
      // TASK-0040: hidden answers (None, Other, Vitamin A, misleading names) only appear as schedule rows
      if (used.has(v.uuid) || v.hidden) {
        continue;
      }
      const n = history.filter((h) => h.vaccineUuid === v.uuid).length + 1;
      out.push({ key: `v:${v.uuid}`, vaccine: v, doseNumber: n, label: v.display, sub: t('doseN', 'Dose {{n}}', { n }) });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.vaccines.data, sched, history]);

  // TASK-0040: the assistant's vaccines ticked, its dose numbers on those rows only; the sheet opens once rows exist
  const assistPick = useMemo(() => (p.assist ? matchAssistVaccines(giveItems, p.assist.words) : undefined), [p.assist, giveItems]);
  const sheetItems = useMemo(
    () =>
      assistPick && Object.keys(assistPick.doses).length
        ? giveItems.map((i) =>
            assistPick.doses[i.key]
              ? { ...i, doseNumber: assistPick.doses[i.key], sub: t('immRecordsAs', '{{vaccine}} · dose {{n}}', { vaccine: i.vaccine.display, n: assistPick.doses[i.key] }) }
              : i,
          )
        : giveItems,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [assistPick, giveItems],
  );
  const openedFor = React.useRef(0);
  const itemsReady = Boolean(p.vaccines.data && (!applies || sched));
  useEffect(() => {
    if (p.assist && p.canGive && itemsReady && openedFor.current !== p.assist.seq) {
      openedFor.current = p.assist.seq;
      setGiving(false);
      setTimeout(() => setGiving(true), 0); // re-open so the sheet takes the new ticks
    }
  }, [p.assist, p.canGive, itemsReady]);

  let scheduleBlock: React.ReactNode = null;
  if (applies) {
    if (p.schedules.error) {
      scheduleBlock = <SectionError message={t('scheduleFailed', "The vaccine schedule didn't load. Try again.")} onRetry={() => window.location.reload()} />;
    } else if (!sched) {
      scheduleBlock = <SectionSkeleton lines={3} label={t('loadingSchedule', 'Loading the vaccine schedule')} />;
    } else {
      scheduleBlock = (
        <>
          <p className={styles.immSummary} data-testid="imm-summary">
            {overdue ? <AlertBadge level="warning">{t('nOverdue', '{{n}} overdue', { n: overdue })}</AlertBadge> : null}
            {dueNow ? <AlertBadge level="info">{t('nDueNow', '{{n}} due now', { n: dueNow })}</AlertBadge> : null}
            {!overdue && !dueNow ? <AlertBadge level="success"><NoneText>{t('immNothingDue', 'Nothing due today')}</NoneText></AlertBadge> : null}
          </p>
          <List>
            {sched.rows.map((r) => {
              const w = words(r);
              const last = r.given[r.given.length - 1];
              return (
                <ListRow
                  key={r.series.id}
                  title={r.series.label}
                  subtitle={[
                    t('immGivenOf', '{{given}} of {{total}} given', { given: Math.min(r.given.length, r.series.doses.length), total: r.series.doses.length }),
                    last ? t('immLast', 'last {{date}}', { date: dateOnly(last.date) }) : '',
                    r.next && r.status !== 'complete'
                      ? r.late
                        ? t('immNextLate', 'next: dose {{n}}, late ({{missed}} missed)', {
                            n: r.nextDoseNumber ?? r.next.dose,
                            missed: r.missed.map((m) => m.label).join(', '),
                            interpolation: { escapeValue: false },
                          })
                        : t('immNext', 'next {{dose}}', { dose: r.next.label })
                      : '',
                    !r.recordUuid ? t('immNotOnServer', 'not set up on this server') : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  extra={<AlertBadge level={w.level}>{w.word}</AlertBadge>}
                />
              );
            })}
          </List>
          <p className={kitStyles.small} data-testid="imm-source">
            {t('immScheduleSource', 'Schedule: {{label}}. Draft, not yet signed off by a clinician. Check before giving.', { label: sched.label })}
          </p>
        </>
      );
    }
  }

  // recorded doses grouped by vaccine (desktop: one dashboard row per vaccine with its dose sequence)
  const groups = useMemo(() => {
    const m = new Map<string, Array<ImmunizationItem>>();
    for (const h of [...history].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''))) {
      m.set(h.vaccine, [...(m.get(h.vaccine) ?? []), h]);
    }
    return [...m.entries()];
  }, [history]);

  let historyBlock: React.ReactNode;
  if (p.history.error) {
    historyBlock = <SectionError message={t('immunizationsFailed', "Immunizations didn't load. Try again.")} onRetry={p.history.retry} error={p.history.error} />;
  } else if (!p.history.data) {
    historyBlock = <SectionSkeleton lines={3} label={t('loadingImmunizations', 'Loading immunizations')} />;
  } else if (!history.length) {
    historyBlock = (
      <EmptyNote>
        {p.canGive ? t('noImmunizationsGive', 'No immunizations recorded. Tap Give vaccines to record today’s.') : t('noImmunizations', 'No immunizations recorded.')}
      </EmptyNote>
    );
  } else {
    historyBlock = groups.map(([vaccine, doses]) => (
      <div key={vaccine} className={styles.immVaccine}>
        <h3 className={styles.immVaccineName}>
          {vaccine} <span className={styles.immCount}>{t('nDoses', '· {{n}} recorded', { n: doses.length })}</span>
        </h3>
        <List>
          {doses.map((d) => (
            <ListRow
              key={d.id}
              title={d.dose ? t('doseN', 'Dose {{n}}', { n: d.dose }) : t('doseUnnumbered', 'Dose')}
              subtitle={[dateOnly(d.date), d.lot ? t('lotN', 'Lot {{lot}}', { lot: d.lot }) : ''].filter(Boolean).join(' · ')}
              onClick={p.canEdit && !ended(d.id) ? () => setEditing(d) : undefined}
              ariaLabel={p.canEdit ? t('editDoseOf', 'Edit {{vaccine}} dose of {{date}}', { vaccine, date: dateOnly(d.date) }) : undefined}
              end={p.canEdit && !ended(d.id) ? t('edit', 'Edit') : undefined}
              extra={ended(d.id) ? <RowWaitBadge wait="saved" /> : undefined}
            />
          ))}
        </List>
      </div>
    ));
  }

  return (
    <AppShell
      title={t('immunizations', 'Immunizations')}
      back={{ label: t('backToSummary', 'Back to summary'), to: `/patient/${encodeURIComponent(p.patientUuid)}/summary` }}
      fab={
        p.canGive ? (
          <Button variant="primary" size="lg" onClick={() => setGiving(true)} data-testid="give-vaccines">
            <PlusIcon />
            {t('giveVaccines', 'Give vaccines')}
          </Button>
        ) : undefined
      }
    >
      <PatientHeader patientUuid={p.patientUuid} patient={p.patient} isLoading={p.patientLoading} />
      {applies ? (
        <Section id="amrs-imm-schedule" title={t('immSchedule', 'Schedule')} bare>
          {scheduleBlock}
        </Section>
      ) : null}
      <Section id="amrs-imm-recorded" title={t('immRecorded', 'Recorded')} count={p.history.data ? none.count(history.length) : undefined} bare={Boolean(history.length)}>
        {historyBlock}
      </Section>
      {p.canGive ? (
        <GiveVaccinesSheet
          open={giving}
          onClose={() => setGiving(false)}
          online={p.online}
          hasVisit={p.hasVisit}
          hasProvider={p.hasProvider}
          items={sheetItems}
          loading={!p.vaccines.data && !p.vaccines.error}
          onSave={p.onGive}
          onStartVisit={p.onStartVisit}
          now={now}
          preset={
            assistPick && p.assist
              ? { keys: assistPick.keys, missing: assistPick.missing, ...(p.assist.words.date ? { date: p.assist.words.date } : {}) }
              : undefined
          }
        />
      ) : null}
      <EditDoseSheet dose={editing} onClose={() => setEditing(null)} online={p.online} onSave={p.onEdit} onDelete={p.onDelete} canDelete={p.canEdit} now={now} />
    </AppShell>
  );
}

export default function ImmunizationsScreen({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const online = useOnline();
  const show = useShowButton();
  const { patient, isLoading } = usePatient(patientUuid);
  const visit = useActiveVisit(patientUuid);
  const history = useImmunizations(patientUuid);
  const revalidate = useRevalidatePatient();
  const vaccines = useVaccineOptions(config.summaryEditing?.vaccinesConceptReference || 'CIEL:984', true);
  const schedules = useSchedules(true);
  const visitStart = useVisitStart(patientUuid);
  const [starting, setStarting] = useState(false);
  const [params] = useSearchParams();
  const assistEv = useAssistantDraftEvent();
  const providerUuid = session?.currentProvider?.uuid;
  const look = useLookBeforeResend(); // TASK-0052: per dose (vaccine + day)
  const deceased = isDeceased(patient);
  const name = patient ? displayName(patient as BannerPatient) : '';
  return (
    <>
      <ImmunizationsView
        patientUuid={patientUuid}
        patient={patient as (BannerPatient & { birthDate?: string }) | undefined}
        patientLoading={isLoading}
        history={history}
        vaccines={vaccines}
        schedules={schedules}
        scheduleId={config.immunizations?.schedule}
        hasVisit={visit.data === undefined ? undefined : Boolean(visit.data)}
        hasProvider={Boolean(providerUuid)}
        online={online}
        canGive={!deceased && show('immunization.add')}
        canEdit={!deceased && show('immunization.add')}
        initialGive={params.get('give') === '1'}
        assist={assistEv?.draft.immunization ? { words: assistEv.draft.immunization, seq: assistEv.seq } : undefined}
        onStartVisit={show('visit.start') ? () => setStarting(true) : undefined}
        onGive={(picked, date) =>
        atSpot({ what: t('leftVaccines', 'Vaccines'), record: `/patient/${encodeURIComponent(patientUuid)}/immunizations`, typed: picked.map((x) => x.vaccine.display).join('\n') }, async (spot) => {
          // one at a time: the first POST creates the visit's Immunizations encounter, the rest reuse it
          const failed: Array<string> = [];
          let forbidden: unknown;
          let notSaved: unknown = new ClientUuidError('not-saved');
          let firstTry = 0;
          for (const item of picked) {
            try {
              const body = buildImmunizationPayload({
                patientUuid,
                visitUuid: visit.data!.uuid,
                locationUuid: session?.sessionLocation?.uuid,
                providerUuid,
                draft: { vaccine: item.vaccine, date, doseNumber: item.doseNumber, lot: item.lot },
              });
              // TASK-0052: FHIR Immunization cannot take a client id: after a lost reply, look before resending this dose
              const res = await look.run({ post: () => saveImmunization(body), lookup: (since) => findSavedImmunization(body, since) }, immunizationKey(body));
              if (res.outcome === 'already-saved') {
                firstTry += 1;
              }
            } catch (e) {
              failed.push(item.key);
              notSaved = isNotConfirmed(notSaved) ? notSaved : e;
              if (isPermissionDenied(e)) {
                forbidden = e;
              }
            }
          }
          revalidate(patientUuid, ALLERGIES_STAY);
          if (forbidden && failed.length === picked.length) {
            throw forbidden;
          }
          const saved = picked.length - failed.length;
          if (saved && firstTry === saved) {
            spot.toast(t('savedFirstTry', 'Saved. It reached the server the first time.'));
          } else if (saved) {
            spot.toast(saved === 1 ? t('oneVaccineSaved', '1 vaccine saved.') : t('nVaccinesSaved', '{{n}} vaccines saved.', { n: saved }));
          }
          if (!spot.here() && failed.length) {
            // BUG-0450: the sheet that would name them is gone: a lost reply is not a refusal
            throw notSaved;
          }
          return failed;
        })}
        onEdit={(id, change) =>
        atSpot({ item: `dose:${id}`, what: t('leftDoseEdit', 'Vaccine dose change'), record: `/patient/${encodeURIComponent(patientUuid)}/immunizations` }, async (spot) => {
          await updateImmunization(id, change);
          revalidate(patientUuid, ALLERGIES_STAY);
          spot.toast(t('doseUpdated', 'Dose updated.'));
        })}
        onDelete={(id) =>
        atSpot({ item: `dose:${id}`, what: t('leftDoseDelete', 'Remove vaccine dose'), record: `/patient/${encodeURIComponent(patientUuid)}/immunizations` }, async (spot) => {
          await deleteImmunization(id);
          revalidate(patientUuid, ALLERGIES_STAY);
          spot.toast(t('doseRemoved', 'Dose removed.'));
        })}
      />
      <StartVisitSheet
        open={starting}
        onClose={() => setStarting(false)}
        purpose="general"
        patientName={name}
        online={online}
        locationName={visitStart.locationName}
        visitTypes={visitStart.visitTypes}
        defaultVisitTypeUuid={visitStart.defaultVisitTypeUuid}
        onStart={visitStart.onStart}
      />
    </>
  );
}
