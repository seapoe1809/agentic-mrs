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
import { useSaveSpot } from '../hooks/useSaveSpot';
import { NotConfirmed } from '../components/not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { useLookBeforeResend } from '../hooks/useClientUuid';
import React, { useEffect, useState } from 'react';
import dayjs from 'dayjs';
import { useTranslation } from '../utils/i18n';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useCurrentSWR } from '../resources/list-currency';
import { useConfig } from '@openmrs/esm-framework';
import { usePatient, useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge, type AlertLevel } from '../components/alert.component';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { Button, Label, kitStyles } from '../kit/primitives.component';
import { ChipFilter, ChoiceList, Field, List, ListRow, Section, Segmented, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import ActionDock from '../components/action-dock.component';
import { PlusIcon } from '../shell/icons.component';
import {
  type AppointmentRow,
  type AppointmentService,
  bookAppointment,
  findBookedAppointment,
  searchAppointments,
  useAppointmentServices,
  usePatientAppointments,
  useRefreshAppointments,
} from '../resources/appointments.resource';
import { useActiveVisit } from '../resources/patient-summary.resource';
import { rememberPatient } from '../resources/patients.resource';
import { omrsDate, type PersonLite } from '../resources/today.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { httpStatus } from '../utils/errors';
import PatientHeader from '../screens/patient-header.component';
import PatientRow from '../screens/patient-row.component';
import { useShowButton } from '../shell/buttons';
import { useAssistantDraft } from '../assistant/use-assistant-draft';
import { useCheckIn } from './check-in';

// Appointments (W-09, docs/design/screens/appointments.md). Read: today's list (Patients segment, Today section)
// and one patient's upcoming list. Write: check in (one tap) and book (sheet, "Book" tap). Nothing automatic.

export function useStatusWord() {
  const { t } = useTranslation();
  return (s: string): { word: string; level?: AlertLevel } => {
    switch (s) {
      case 'Scheduled':
        return { word: t('apptBooked', 'Booked') };
      case 'CheckedIn':
        return { word: t('apptCheckedIn', 'Checked in'), level: 'success' };
      case 'Completed':
        return { word: t('apptDone', 'Done'), level: 'neutral' };
      case 'Missed':
        return { word: t('apptMissed', 'Missed'), level: 'warning' };
      case 'Cancelled':
        return { word: t('apptCancelled', 'Cancelled'), level: 'neutral' };
      case 'Requested':
        return { word: t('apptRequested', 'Requested') };
      case 'WaitList':
        return { word: t('apptWaitList', 'Wait list') };
      default:
        return { word: s };
    }
  };
}

// TASK-0056 part 2: useCheckIn is in ./check-in (Today needs it before this module loads); re-exported.
export { useCheckIn } from './check-in';

export interface AppointmentListProps {
  result: TrackedResult<Array<AppointmentRow>>;
  onOpen: (p: PersonLite) => void;
  /** Present when the user may check in from here. Only "Booked" rows on today's date get the button. */
  onCheckIn?: (a: AppointmentRow) => Promise<void>;
  /** Show the date (patient list across days) instead of the time only. */
  showDate?: boolean;
  /** One patient's own list: the service is the row title, no avatar/name repeated. */
  forPatient?: boolean;
  /** Show at most n rows (Today section). */
  limit?: number;
  online?: boolean;
  empty: React.ReactNode;
  now?: Date;
  /** BUG-0096: this appointment's "Check in" is docked in the thumb zone by the screen; the row shows no copy of it. */
  dockedUuid?: string;
}

export function AppointmentList({ result, onOpen, onCheckIn, showDate, forPatient, limit, online = true, empty, now = new Date(), dockedUuid }: AppointmentListProps) {
  const { t } = useTranslation();
  const ended = useEnded(result.readAt); // BUG-0478
  const statusWord = useStatusWord();
  const showButton = useShowButton();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<'forbidden' | 'failed' | 'unknown' | null>(null);
  if (httpStatus(result.error) === 404) {
    return <EmptyLine always>{t('appointmentsNotInstalled', 'Appointments are not set up on this server.')}</EmptyLine>;
  }
  if (httpStatus(result.error) === 403) {
    return <Alert level="warning" title={t('noAppointmentsAccess', "You don't have access to appointments. Ask your clinic admin if you need it.")} />;
  }
  if (result.error) {
    return <SectionError message={t('appointmentsFailed', "Appointments didn't load. Try again.")} onRetry={result.retry} error={result.error} />;
  }
  if (!result.data) {
    return <SkeletonList rows={3} label={t('loadingAppointments', 'Loading appointments')} />;
  }
  if (result.data.length === 0) {
    return <EmptyLine>{empty}</EmptyLine>;
  }
  const rows = limit ? result.data.slice(0, limit) : result.data;
  const checkIn = async (a: AppointmentRow) => {
    setBusy(a.uuid);
    setError(null);
    try {
      await onCheckIn!(a);
    } catch (e) {
      setError(httpStatus(e) === 403 ? 'forbidden' : isNotConfirmed(e) ? 'unknown' : 'failed');
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      {error === 'unknown' ? (
            <NotConfirmed safeAgain />
          ) : error ? (
        <Alert
          level="warning"
          role="alert"
          title={
            error === 'forbidden'
              ? t('noCheckInAccess', "You don't have access to check patients in. Ask your clinic admin if you need it.")
              : t('checkInFailed', "Check-in didn't save. Check your connection and try again.")
          }
        />
      ) : null}
      <List>
        {rows.map((a) => {
          const s = statusWord(a.status);
          const today = dayjs(a.start).isSame(now, 'day');
          const canCheckIn =
            Boolean(onCheckIn) && showButton('appointment.checkIn') && a.status === 'Scheduled' && today && a.uuid !== dockedUuid && !ended(a.uuid);
          const end = showDate && !today ? dayjs(a.start).format('D MMM HH:mm') : dayjs(a.start).format('HH:mm');
          const trailing = ended(a.uuid) ? (
            <RowWaitBadge wait="saved" />
          ) : canCheckIn ? (
            <Button
              variant="moss"
              size="sm"
              onClick={() => checkIn(a)}
              disabled={busy !== null || !online}
              aria-label={t('checkInName', 'Check in {{name}}', { name: a.patient.name })}
            >
              {busy === a.uuid ? t('checkingIn', 'Checking in…') : t('checkIn', 'Check in')}
            </Button>
          ) : undefined;
          if (forPatient) {
            return (
              <ListRow
                key={a.uuid}
                title={a.service || t('appointment', 'Appointment')}
                subtitle={[a.locationName, ...a.providers].filter(Boolean).join(' · ')}
                end={end}
                endSub={s.level ? undefined : s.word}
                extra={s.level ? <AlertBadge level={s.level}>{s.word}</AlertBadge> : undefined}
                onClick={() => onOpen(a.patient)}
                ariaLabel={[a.service, end, s.word].filter(Boolean).join(', ')}
                trailing={trailing}
              />
            );
          }
          return (
            <PatientRow
              key={a.uuid}
              patient={a.patient}
              onOpen={onOpen}
              end={end}
              endSub={s.level ? undefined : s.word}
              extra={
                <>
                  {s.level ? <AlertBadge level={s.level}>{s.word}</AlertBadge> : null}
                  {a.service ? <span className={kitStyles.small}>{a.service}</span> : null}
                </>
              }
              trailing={trailing}
            />
          );
        })}
      </List>
    </>
  );
}

// ======================= book =======================

function nextQuarter(now: Date) {
  const d = dayjs(now).second(0).millisecond(0);
  return d.add(15 - (d.minute() % 15), 'minute');
}

/** "2w" / "1m" / "3m" / "10d" -> the date that far from `now` (TASK-0039 #7 follow-up quick picks). */
export function pickDate(pick: string, now: Date): dayjs.Dayjs | undefined {
  const m = /^(\d+)\s*([dwm])$/i.exec(pick.trim());
  if (!m) {
    return undefined;
  }
  const unit = ({ d: 'day', w: 'week', m: 'month' } as const)[m[2].toLowerCase() as 'd' | 'w' | 'm'];
  return dayjs(now).add(Number(m[1]), unit);
}

const validTime = (s?: string) => (s && /^\d{1,2}:\d{2}$/.test(s) ? s.padStart(5, '0') : undefined);

/** Default time: today = the next quarter hour; any later day = the clinic's first slot (config, "09:00"). */
export function defaultBookTime(isToday: boolean, now: Date, firstSlot = '09:00'): string {
  return isToday ? nextQuarter(now).format('HH:mm') : (validTime(firstSlot) ?? '09:00');
}

/**
 * BUG-0051: the day chip for a proposed date (assistant "follow-up in 3 months" = 2027-03-10): Today / Tomorrow / the
 * matching quick pick ("3m") / Other date. "today" and "tomorrow" are accepted as words. Undefined = no usable date.
 */
export function dayKeyForDate(
  date: string | undefined,
  now: Date,
  picks: Array<string>,
): { day: DayKey; otherDate?: string } | undefined {
  const raw = date?.trim().toLowerCase();
  if (!raw) {
    return undefined;
  }
  const d = raw === 'today' ? dayjs(now) : raw === 'tomorrow' ? dayjs(now).add(1, 'day') : /^\d{4}-\d{2}-\d{2}$/.test(raw) ? dayjs(raw) : undefined;
  if (!d || !d.isValid() || d.isBefore(dayjs(now), 'day')) {
    return undefined;
  }
  if (d.isSame(dayjs(now), 'day')) {
    return { day: 'today' };
  }
  if (d.isSame(dayjs(now).add(1, 'day'), 'day')) {
    return { day: 'tomorrow' };
  }
  const pick = picks.find((p) => pickDate(p, now)?.isSame(d, 'day'));
  return pick ? { day: pick } : { day: 'other', otherDate: d.format('YYYY-MM-DD') };
}

export interface BookAppointmentSheetProps {
  open: boolean;
  onClose: () => void;
  patientName?: string;
  locationName?: string;
  services: TrackedResult<Array<AppointmentService>>;
  defaultDurationMins: number;
  online: boolean;
  onBook: (args: { serviceUuid: string; start: Date; durationMins: number; providerUuid?: string }) => Promise<void>;
  now?: Date;
  /** TASK-0039 #7: follow-up quick picks ("2w", "1m", "3m", "6m"; config appointments.followUpPicks). */
  followUpPicks?: Array<string>;
  /** TASK-0039 #7: first / last clinic slot (HH:mm). After the last slot, Today is not offered as the default. */
  firstSlotTime?: string;
  lastSlotTime?: string;
  /** TASK-0039 #7: the signed-in clinician: the default provider (changeable to "No provider"). */
  me?: { uuid: string; name?: string };
  /** BUG-0051: a proposed day (assistant draft): YYYY-MM-DD, "today" or "tomorrow". Picked, changeable; nothing is booked. */
  initialDate?: string;
  /** BUG-0051: a proposed time (HH:mm). Absent = the default time for that day. */
  initialTime?: string;
}

type DayKey = string; // 'today' | 'tomorrow' | 'other' | a follow-up pick ("3m")

/** Book an appointment (W-09): service, day, time. The sheet is the confirmation; "Book" is the only write. */
function BookAppointmentSheetBody({
  open,
  onClose,
  patientName,
  locationName,
  services,
  defaultDurationMins,
  online,
  onBook,
  now = new Date(),
  followUpPicks = ['2w', '1m', '3m', '6m'],
  firstSlotTime = '09:00',
  lastSlotTime = '17:00',
  me,
  initialDate,
  initialTime,
}: BookAppointmentSheetProps) {
  const { t } = useTranslation();
  const afterHours = nextQuarter(now).format('HH:mm') > (validTime(lastSlotTime) ?? '23:59');
  const proposed = dayKeyForDate(initialDate, now, followUpPicks);
  const initialDay: DayKey = proposed?.day ?? (afterHours ? 'tomorrow' : 'today');
  const [service, setService] = useState<string | undefined>(undefined);
  const [day, setDay] = useState<DayKey>(initialDay);
  const [otherDate, setOtherDate] = useState(proposed?.otherDate ?? '');
  const [time, setTime] = useState(validTime(initialTime) ?? defaultBookTime(initialDay === 'today', now, firstSlotTime));
  const [timeEdited, setTimeEdited] = useState(Boolean(validTime(initialTime)));
  // BUG-0051: a sheet that stays mounted (Appointments screen) takes a new proposal each time it opens with one
  useEffect(() => {
    if (!open || !initialDate) {
      return;
    }
    const p = dayKeyForDate(initialDate, now, followUpPicks);
    if (p) {
      setDay(p.day);
      setOtherDate(p.otherDate ?? '');
      setTime(validTime(initialTime) ?? defaultBookTime(p.day === 'today', now, firstSlotTime));
      setTimeEdited(Boolean(validTime(initialTime)));
    }
    // apply once per opening / new proposal
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialDate, initialTime]);
  const [provider, setProvider] = useState<'me' | 'none'>(me ? 'me' : 'none');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'forbidden' | 'failed' | 'unknown' | null>(null);
  useEffect(() => {
    if (open) {
      setError(null);
    }
  }, [open]);
  useEffect(() => {
    setProvider(me ? 'me' : 'none');
  }, [me?.uuid]);
  const list = services.data ?? [];
  const onlyService = list.length === 1 ? list[0].uuid : undefined;
  useEffect(() => {
    if (open && !service && onlyService) {
      setService(onlyService);
    }
  }, [open, service, onlyService]);

  const picks = followUpPicks.filter((p) => pickDate(p, now));
  const date =
    day === 'today'
      ? dayjs(now)
      : day === 'tomorrow'
        ? dayjs(now).add(1, 'day')
        : day === 'other'
          ? otherDate
            ? dayjs(otherDate)
            : undefined
          : pickDate(day, now);
  const chooseDay = (d: DayKey) => {
    setDay(d);
    if (!timeEdited) {
      setTime(defaultBookTime(d === 'today', now, firstSlotTime));
    }
  };
  const [hh, mm] = time.split(':').map(Number);
  const start = date && Number.isFinite(hh) && Number.isFinite(mm) ? date.hour(hh).minute(mm).second(0).millisecond(0) : undefined;
  const chosen = list.find((s) => s.uuid === service);
  const duration = chosen?.durationMins || defaultDurationMins;
  const reason = !online
    ? t('offlineBook', 'Offline. Connect to book.')
    : !locationName
      ? t('noLocationBook', 'Choose your work location on More first. Appointments are booked at your location.')
      : !service
        ? t('pickService', 'Pick a service.')
        : !start
          ? t('pickDateTime', 'Pick a date and time.')
          : start.isBefore(dayjs(now).subtract(1, 'minute'))
            ? t('timeInPast', 'That time has passed. Pick a later time.')
            : undefined;

  const book = async () => {
    if (reason || !start || !service) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onBook({ serviceUuid: service, start: start.toDate(), durationMins: duration, providerUuid: provider === 'me' ? me?.uuid : undefined });
      onClose();
    } catch (e) {
      setError(httpStatus(e) === 403 ? 'forbidden' : isNotConfirmed(e) ? 'unknown' : 'failed');
    } finally {
      setBusy(false);
    }
  };

  const pickLabel = (p: string) => {
    const m = /^(\d+)\s*([dwm])$/i.exec(p.trim())!;
    const n = Number(m[1]);
    switch (m[2].toLowerCase()) {
      case 'd':
        return n === 1 ? t('in1Day', 'In 1 day') : t('inNDays', 'In {{n}} days', { n });
      case 'w':
        return n === 1 ? t('in1Week', 'In 1 week') : t('inNWeeks', 'In {{n}} weeks', { n });
      default:
        return n === 1 ? t('in1Month', 'In 1 month') : t('inNMonths', 'In {{n}} months', { n });
    }
  };
  const meName = me?.name ? t('meNamed', 'Me ({{name}})', { name: me.name }) : t('me', 'Me');

  return (
    <Sheet
      open={open}
      onClose={onClose}
      kicker={patientName}
      title={t('bookAppointment', 'Book appointment')}
      footer={
        <>
          <LeaveButton saving={busy} onLeave={onClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="primary" onClick={book} disabled={busy || Boolean(reason)}>
            {busy ? t('booking', 'Booking…') : t('book', 'Book')}
          </Button>
        </>
      }
    >
      {error === 'unknown' ? (
            <NotConfirmed safeAgain />
          ) : error ? (
        <Alert
          level="critical"
          role="alert"
          title={
            error === 'forbidden'
              ? t('noBookAccess', "You don't have access to book appointments. Ask your clinic admin if you need it.")
              : t('bookFailed', "The appointment wasn't booked. Check your connection and try again.")
          }
        />
      ) : null}
      {services.error ? (
        <SectionError message={t('servicesFailed', "Services didn't load. Try again.")} onRetry={services.retry} error={services.error} />
      ) : !services.data ? (
        <SkeletonList rows={3} label={t('loadingServices', 'Loading services')} />
      ) : list.length === 0 ? (
        <Alert level="warning" title={t('noServices', 'No appointment services are set up. Ask your clinic admin.')} />
      ) : (
        <>
          <Label as="p">{t('service', 'Service')}</Label>
          <ChoiceList label={t('service', 'Service')} options={list.map((s) => ({ key: s.uuid, label: s.name }))} value={service} onChange={setService} />
        </>
      )}
      <Label as="p">{t('day', 'Day')}</Label>
      {/* TASK-0039 #7/#15: chips wrap (at 200 % text "Other day" ran off-screen); follow-up picks in words */}
      <ChipFilter<DayKey>
        label={t('day', 'Day')}
        value={day}
        onChange={chooseDay}
        wrap
        options={[
          ...(afterHours ? [] : [{ key: 'today', label: t('today', 'Today') }]),
          { key: 'tomorrow', label: t('tomorrow', 'Tomorrow') },
          ...picks.map((p) => ({ key: p, label: pickLabel(p) })),
          { key: 'other', label: t('pickADate', 'Pick a date') },
        ]}
      />
      {day === 'other' ? (
        <Field label={t('date', 'Date')} type="date" value={otherDate} min={dayjs(now).format('YYYY-MM-DD')} onChange={(e) => setOtherDate(e.target.value)} />
      ) : null}
      {date ? (
        <p className={kitStyles.small} data-testid="book-date-words">
          {date.format('dddd D MMMM YYYY')}
        </p>
      ) : null}
      <Field
        label={t('time', 'Time')}
        type="time"
        step={300}
        value={time}
        onChange={(e) => {
          setTime(e.target.value);
          setTimeEdited(true);
        }}
      />
      {me ? (
        <>
          <Label as="p">{t('provider', 'Provider')}</Label>
          <Segmented<'me' | 'none'>
            label={t('provider', 'Provider')}
            value={provider}
            onChange={setProvider}
            options={[
              { key: 'me', label: meName },
              { key: 'none', label: t('anyProvider', 'Any provider') },
            ]}
          />
        </>
      ) : null}
      <p className={kitStyles.small} data-testid="book-summary">
        {start
          ? t('bookSummary', '{{when}}, {{mins}} min, at {{location}}.', {
              when: start.format('ddd D MMM YYYY HH:mm'),
              mins: duration,
              location: locationName ?? '–',
            })
          : null}
      </p>
      {reason && reason !== t('pickService', 'Pick a service.') ? <Alert level="info" role="status" title={reason} /> : null}
    </Sheet>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
export const BookAppointmentSheet = perOpening(BookAppointmentSheetBody, (p) => ({ open: p.open }));

/** TASK-0039 #7: config + session wiring for the booking sheet (patient screen and the summary's Book). */
export function useBookingDefaults() {
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const providerUuid = session?.currentProvider?.uuid;
  const name = (session?.user as { person?: { display?: string } } | undefined)?.person?.display;
  return {
    followUpPicks: config.appointments?.followUpPicks,
    firstSlotTime: config.appointments?.firstSlotTime,
    lastSlotTime: config.appointments?.lastSlotTime,
    defaultDurationMins: config.appointments?.defaultDurationMins ?? 15,
    me: providerUuid ? { uuid: providerUuid, name } : undefined,
    locationUuid: session?.sessionLocation?.uuid,
    locationName: session?.sessionLocation?.display,
  };
}

/** TASK-0039 #7: the booking sheet straight from the summary (one tap, no detour through the list). Mount while open. */
export function BookAppointmentFor({
  patientUuid,
  patientName,
  onClose,
  initialDate,
  initialTime,
}: {
  patientUuid: string;
  patientName?: string;
  onClose: () => void;
  /** BUG-0051: the assistant's proposed day / time (prefilled; Book is still the only write). */
  initialDate?: string;
  initialTime?: string;
}) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const online = useOnline();
  const services = useAppointmentServices();
  const refresh = useRefreshAppointments();
  const d = useBookingDefaults();
  const bookLook = useLookBeforeResend();
  return (
    <BookAppointmentSheet
      open
      onClose={onClose}
      patientName={patientName}
      locationName={d.locationName}
      services={services}
      defaultDurationMins={d.defaultDurationMins}
      followUpPicks={d.followUpPicks}
      firstSlotTime={d.firstSlotTime}
      lastSlotTime={d.lastSlotTime}
      me={d.me}
      initialDate={initialDate}
      initialTime={initialTime}
      online={online}
      onBook={({ serviceUuid, start, durationMins, providerUuid }) =>
        atSpot({ what: t('bookAppointment', 'Book appointment'), record: `/patient/${encodeURIComponent(patientUuid)}/appointments`, typed: dayjs(start).format('ddd D MMM YYYY HH:mm') }, async (spot) => {
        // TASK-0052 (ADR 0014 rule 5): no client id on appointments: after a lost reply, look before booking again
        const args = { patientUuid, serviceUuid, start, durationMins, locationUuid: d.locationUuid!, providerUuid };
        const res = await bookLook.run({ post: () => bookAppointment(args), lookup: () => findBookedAppointment(args) }, `${serviceUuid}|${start.toISOString()}`);
        refresh();
        if (res.outcome === 'already-saved') {
          spot.toast(t('savedFirstTry', 'Saved. It reached the server the first time.'));
          return;
        }
        spot.toast(t('bookedToastWhen', 'Appointment booked for {{when}}.', { when: dayjs(start).format('ddd D MMM YYYY HH:mm') }));
      })}
    />
  );
}

// ======================= patient screen =======================

/** TASK-0039 #7: one patient's past appointments (last 2 years, newest first). Same search as the upcoming list. */
export function usePastAppointments(patientUuid: string, now: Date = new Date()): TrackedResult<Array<AppointmentRow>> {
  const fmt = omrsDate;
  const startDate = fmt(dayjs(now).subtract(2, 'year').startOf('day'));
  const endDate = fmt(dayjs(now).startOf('day'));
  const { data, error, isLoading, mutate, updating } = useCurrentSWR<Array<AppointmentRow>, Error>(
    patientUuid ? ['amrs-appointments', `past:${patientUuid}:${endDate}`] : null,
    () => searchAppointments({ patientUuid, startDate, endDate }),
    { shouldRetryOnError: false },
  );
  return {
    data: data ? [...data].filter((a) => dayjs(a.start).isBefore(dayjs(now).startOf('day'))).sort((a, b) => b.start.localeCompare(a.start)) : undefined,
    error,
    isLoading: Boolean(patientUuid) && isLoading,
    savedAt: undefined,
    retry: () => {
      mutate();
    },
    updating,
  };
}

export interface PatientAppointmentsViewProps {
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  visit?: { type: string; started?: string } | null;
  appointments: TrackedResult<Array<AppointmentRow>>;
  services: TrackedResult<Array<AppointmentService>>;
  defaultDurationMins: number;
  locationName?: string;
  online: boolean;
  onCheckIn: (a: AppointmentRow) => Promise<void>;
  onBook: (args: { serviceUuid: string; start: Date; durationMins: number; providerUuid?: string }) => Promise<void>;
  now?: Date;
  /** Design gallery only: open the booking sheet on first paint. */
  initialBooking?: boolean;
  /** TASK-0039 #7: past appointments (desktop has Upcoming / Past). Absent = no Past tab. */
  past?: TrackedResult<Array<AppointmentRow>>;
  /** TASK-0039 #7: booking defaults (quick picks, clinic first slot, me as provider). */
  booking?: Pick<BookAppointmentSheetProps, 'followUpPicks' | 'firstSlotTime' | 'lastSlotTime' | 'me' | 'initialDate' | 'initialTime'>;
}

export function PatientAppointmentsView(props: PatientAppointmentsViewProps) {
  const { patientUuid, patient, patientLoading, visit, appointments, services, defaultDurationMins, locationName, online, onCheckIn, onBook, now, initialBooking, past, booking: bookingDefaults } = props;
  const [tab, setTab] = useState<'upcoming' | 'past'>('upcoming');
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const showButton = useShowButton();
  const canBook = showButton('appointment.book');
  const [booking, setBooking] = useState(Boolean(initialBooking) && canBook);
  const navigate = useNavigate();
  const name = patient ? displayName(patient) : '';
  // BUG-0096 (docs/design/patterns/thumb-zone.md "Action dock"): the screen's step-starting actions sit in a dock above
  // the tab bar: [Book appointment] · **Check in** (today's first booked appointment), primary last. The dock waits for
  // the appointments read (skeleton row of the same height), so "Check in" never appears in place of "Book" under a
  // thumb; when the set changes later (checked in), ActionDock ignores taps for 500 ms.
  const canCheckIn = showButton('appointment.checkIn');
  const ended = useEnded(appointments.readAt); // BUG-0478
  const checkInTarget = canCheckIn
    ? appointments.data?.find((a) => !ended(a.uuid) && a.status === 'Scheduled' && dayjs(a.start).isSame(now ?? new Date(), 'day'))
    : undefined;
  const [checkingIn, setCheckingIn] = useState(false);
  const [checkInError, setCheckInError] = useState<'forbidden' | 'failed' | 'unknown' | null>(null);
  const dockCheckIn = async () => {
    if (!checkInTarget) {
      return;
    }
    setCheckingIn(true);
    setCheckInError(null);
    try {
      await onCheckIn(checkInTarget);
    } catch (e) {
      setCheckInError(httpStatus(e) === 403 ? 'forbidden' : isNotConfirmed(e) ? 'unknown' : 'failed');
    } finally {
      setCheckingIn(false);
    }
  };
  const dockLoading = appointments.data === undefined && !appointments.error && (canBook || canCheckIn);
  const dockButtons: Array<React.ReactElement> = [];
  if (canBook) {
    dockButtons.push(
      <Button key="book" variant={checkInTarget ? 'secondary' : 'primary'} onClick={() => setBooking(true)}>
        <PlusIcon />
        {t('bookAppointment', 'Book appointment')}
      </Button>,
    );
  }
  if (checkInTarget) {
    const at = dayjs(checkInTarget.start).format('HH:mm');
    dockButtons.push(
      <Button
        key="checkIn"
        variant="primary"
        onClick={dockCheckIn}
        disabled={checkingIn || !online}
        aria-label={t('checkInAt', 'Check in, {{service}} at {{time}}', { service: checkInTarget.service || t('appointment', 'Appointment'), time: at })}
        data-testid="dock-check-in"
      >
        {checkingIn ? t('checkingIn', 'Checking in…') : t('checkIn', 'Check in')}
      </Button>,
    );
  }
  const dockLabel = t('appointmentActions', 'Appointment actions');
  return (
    <AppShell
      title={t('appointments', 'Appointments')}
      crumb={name}
      back={{ label: t('backToSummary', 'Back to summary'), to: `/patient/${encodeURIComponent(patientUuid)}/summary` }}
      dock={
        dockLoading ? (
          <ActionDock label={dockLabel} loading loadingLabel={t('loadingAppointmentActions', 'Loading appointment actions…')} />
        ) : dockButtons.length ? (
          <ActionDock label={dockLabel}>{dockButtons}</ActionDock>
        ) : undefined
      }
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} visit={visit} />
      {checkInError === 'unknown' ? (
            <NotConfirmed />
          ) : checkInError ? (
        <Alert
          level="warning"
          role="alert"
          title={
            checkInError === 'forbidden'
              ? t('noCheckInAccess', "You don't have access to check patients in. Ask your clinic admin if you need it.")
              : t('checkInFailed', "Check-in didn't save. Check your connection and try again.")
          }
        />
      ) : null}
      {past ? (
        <Segmented<'upcoming' | 'past'>
          label={t('appointments', 'Appointments')}
          value={tab}
          onChange={setTab}
          options={[
            { key: 'upcoming', label: t('upcoming', 'Upcoming') },
            { key: 'past', label: t('past', 'Past') },
          ]}
        />
      ) : null}
      {tab === 'past' && past ? (
        <Section title={t('past', 'Past')} meta={past.data ? none.count(past.data.length) : undefined}>
          <AppointmentList
            result={past}
            onOpen={() => navigate(`/patient/${encodeURIComponent(patientUuid)}/summary`)}
            showDate
            forPatient
            online={online}
            now={now}
            empty={t('noPastAppointments', 'No past appointments in the last 2 years.')}
          />
        </Section>
      ) : (
        <Section title={t('upcoming', 'Upcoming')} meta={appointments.data ? none.count(appointments.data.length) : undefined}>
          <AppointmentList
            result={appointments}
            onOpen={() => navigate(`/patient/${encodeURIComponent(patientUuid)}/summary`)}
            onCheckIn={onCheckIn}
            dockedUuid={checkInTarget?.uuid}
            showDate
            forPatient
            online={online}
            now={now}
            empty={t('noUpcomingAppointments', 'No upcoming appointments. Book one below.')}
          />
        </Section>
      )}
      <BookAppointmentSheet
        open={booking}
        onClose={() => setBooking(false)}
        patientName={name}
        locationName={locationName}
        services={services}
        defaultDurationMins={defaultDurationMins}
        online={online}
        onBook={onBook}
        now={now}
        {...bookingDefaults}
      />
    </AppShell>
  );
}

export default function PatientAppointmentsScreen({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const online = useOnline();
  const { patient, isLoading } = usePatient(patientUuid);
  const visit = useActiveVisit(patientUuid);
  const appointments = usePatientAppointments(patientUuid);
  const services = useAppointmentServices();
  const refresh = useRefreshAppointments();
  const checkIn = useCheckIn();
  const past = usePastAppointments(patientUuid);
  const d = useBookingDefaults();
  const bookLook = useLookBeforeResend();
  const [params] = useSearchParams();
  // BUG-0051: an assistant booking draft that lands here (older links) still opens the sheet with its day and time
  const draft = useAssistantDraft('booking');
  return (
    <PatientAppointmentsView
      past={past}
      booking={{
        followUpPicks: d.followUpPicks,
        firstSlotTime: d.firstSlotTime,
        lastSlotTime: d.lastSlotTime,
        me: d.me,
        ...(draft?.date ? { initialDate: draft.date } : {}),
        ...(draft?.time ? { initialTime: draft.time } : {}),
      }}
      initialBooking={params.get('book') === '1' || Boolean(draft)}
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      visit={visit.data}
      appointments={appointments}
      services={services}
      defaultDurationMins={config.appointments?.defaultDurationMins ?? 15}
      locationName={session?.sessionLocation?.display}
      online={online}
      onCheckIn={checkIn}
      onBook={({ serviceUuid, start, durationMins, providerUuid }) =>
        atSpot({ what: t('bookAppointment', 'Book appointment'), record: `/patient/${encodeURIComponent(patientUuid)}/appointments`, typed: dayjs(start).format('ddd D MMM YYYY HH:mm') }, async (spot) => {
        // TASK-0052 (ADR 0014 rule 5): no client id on appointments: after a lost reply, look before booking again
        const args = { patientUuid, serviceUuid, start, durationMins, locationUuid: session!.sessionLocation!.uuid, providerUuid };
        const res = await bookLook.run({ post: () => bookAppointment(args), lookup: () => findBookedAppointment(args) }, `${serviceUuid}|${start.toISOString()}`);
        refresh();
        spot.toast(res.outcome === 'already-saved' ? t('savedFirstTry', 'Saved. It reached the server the first time.') : t('bookedToast', 'Appointment booked.'));
      })}
    />
  );
}

// ======================= Today section (front desk) =======================

/** Today's appointments on the Today screen: "n of m checked in", the next ones still to arrive, check in. */
export function TodayAppointmentsSection({ result, onCheckIn, online, now }: { result: TrackedResult<Array<AppointmentRow>>; onCheckIn?: (a: AppointmentRow) => Promise<void>; online: boolean; now?: Date }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  if (httpStatus(result.error) === 404) {
    return null; // module not installed: nothing to show on Today
  }
  const all = result.data ?? [];
  const live = all.filter((a) => a.status !== 'Cancelled');
  const checkedIn = live.filter((a) => a.status === 'CheckedIn' || a.status === 'Completed').length;
  const waitingToArrive = { ...result, data: result.data ? live.filter((a) => a.status === 'Scheduled') : undefined };
  const open = (p: PersonLite) => {
    rememberPatient(p);
    navigate(`/patient/${p.uuid}/summary`);
  };
  return (
    <Section
      title={t('appointmentsToday', 'Appointments today')}
      meta={result.data ? t('nOfMCheckedIn', '{{n}} of {{m}} checked in', { n: checkedIn, m: live.length }) : undefined}
    >
      <AppointmentList
        result={waitingToArrive}
        onOpen={open}
        onCheckIn={onCheckIn}
        limit={3}
        online={online}
        now={now}
        empty={live.length ? t('allArrived', 'Everyone booked for today has checked in.') : t('noAppointmentsToday', 'No appointments booked for today.')}
      />
      {result.data && live.length ? (
        <Button variant="ghost" onClick={() => navigate('/patients?list=appointments')}>
          {t('allAppointmentsToday', 'All appointments today ({{n}})', { n: live.length })}
        </Button>
      ) : null}
    </Section>
  );
}
