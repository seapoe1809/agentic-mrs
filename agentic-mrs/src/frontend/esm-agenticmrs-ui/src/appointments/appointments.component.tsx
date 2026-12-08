/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useState } from 'react';
import dayjs from 'dayjs';
import { useTranslation } from '../utils/i18n';
import { useNavigate } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { usePatient, useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge, type AlertLevel } from '../components/alert.component';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import { EmptyLine, SectionError } from '../components/section.component';
import { Button, Label, kitStyles } from '../kit/primitives.component';
import { ChipFilter, ChoiceList, Field, List, ListRow, Section, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import { PlusIcon } from '../shell/icons.component';
import {
  type AppointmentRow,
  type AppointmentService,
  bookAppointment,
  checkInAppointment,
  useAppointmentServices,
  usePatientAppointments,
  useRefreshAppointments,
} from '../resources/appointments.resource';
import { useActiveVisit } from '../resources/patient-summary.resource';
import { rememberPatient } from '../resources/patients.resource';
import type { PersonLite } from '../resources/today.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { httpStatus } from '../utils/errors';
import PatientHeader from '../screens/patient-header.component';
import PatientRow from '../screens/patient-row.component';
import { useShowButton } from '../shell/buttons';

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

/** Check in (status change), with a toast and a refresh. Errors are returned for the screen to show. */
export function useCheckIn() {
  const { t } = useTranslation();
  const refresh = useRefreshAppointments();
  return async (a: AppointmentRow) => {
    await checkInAppointment(a.uuid);
    await refresh();
    showToast(t('checkedInToast', '{{name}} checked in.', { name: a.patient.name }));
  };
}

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
}

export function AppointmentList({ result, onOpen, onCheckIn, showDate, forPatient, limit, online = true, empty, now = new Date() }: AppointmentListProps) {
  const { t } = useTranslation();
  const statusWord = useStatusWord();
  const showButton = useShowButton();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<'forbidden' | 'failed' | null>(null);
  if (httpStatus(result.error) === 404) {
    return <EmptyLine>{t('appointmentsNotInstalled', 'Appointments are not set up on this server.')}</EmptyLine>;
  }
  if (httpStatus(result.error) === 403) {
    return <Alert level="warning" title={t('noAppointmentsAccess', "You don't have access to appointments. Ask your clinic admin if you need it.")} />;
  }
  if (result.error) {
    return <SectionError message={t('appointmentsFailed', "Appointments didn't load. Try again.")} onRetry={result.retry} />;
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
      setError(httpStatus(e) === 403 ? 'forbidden' : 'failed');
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      {error ? (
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
          const canCheckIn = Boolean(onCheckIn) && showButton('appointment.checkIn') && a.status === 'Scheduled' && today;
          const end = showDate && !today ? dayjs(a.start).format('D MMM HH:mm') : dayjs(a.start).format('HH:mm');
          const trailing = canCheckIn ? (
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

export interface BookAppointmentSheetProps {
  open: boolean;
  onClose: () => void;
  patientName?: string;
  locationName?: string;
  services: TrackedResult<Array<AppointmentService>>;
  defaultDurationMins: number;
  online: boolean;
  onBook: (args: { serviceUuid: string; start: Date; durationMins: number }) => Promise<void>;
  now?: Date;
}

/** Book an appointment (W-09): service, day, time. The sheet is the confirmation; "Book" is the only write. */
export function BookAppointmentSheet({ open, onClose, patientName, locationName, services, defaultDurationMins, online, onBook, now = new Date() }: BookAppointmentSheetProps) {
  const { t } = useTranslation();
  const [service, setService] = useState<string | undefined>(undefined);
  const [day, setDay] = useState<'today' | 'tomorrow' | 'other'>('today');
  const [otherDate, setOtherDate] = useState('');
  const [time, setTime] = useState(nextQuarter(now).format('HH:mm'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'forbidden' | 'failed' | null>(null);
  useEffect(() => {
    if (open) {
      setError(null);
    }
  }, [open]);
  const list = services.data ?? [];
  const onlyService = list.length === 1 ? list[0].uuid : undefined;
  useEffect(() => {
    if (open && !service && onlyService) {
      setService(onlyService);
    }
  }, [open, service, onlyService]);

  const date = day === 'today' ? dayjs(now) : day === 'tomorrow' ? dayjs(now).add(1, 'day') : otherDate ? dayjs(otherDate) : undefined;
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
      await onBook({ serviceUuid: service, start: start.toDate(), durationMins: duration });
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
      title={t('bookAppointment', 'Book appointment')}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t('cancel', 'Cancel')}
          </Button>
          <Button variant="primary" onClick={book} disabled={busy || Boolean(reason)}>
            {busy ? t('booking', 'Booking…') : t('book', 'Book')}
          </Button>
        </>
      }
    >
      {error ? (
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
        <SectionError message={t('servicesFailed', "Services didn't load. Try again.")} onRetry={services.retry} />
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
      <ChipFilter<'today' | 'tomorrow' | 'other'>
        label={t('day', 'Day')}
        value={day}
        onChange={setDay}
        options={[
          { key: 'today', label: t('today', 'Today') },
          { key: 'tomorrow', label: t('tomorrow', 'Tomorrow') },
          { key: 'other', label: t('otherDay', 'Other day') },
        ]}
      />
      {day === 'other' ? (
        <Field label={t('date', 'Date')} type="date" value={otherDate} min={dayjs(now).format('YYYY-MM-DD')} onChange={(e) => setOtherDate(e.target.value)} />
      ) : null}
      <Field label={t('time', 'Time')} type="time" step={300} value={time} onChange={(e) => setTime(e.target.value)} />
      <p className={kitStyles.small}>
        {start
          ? t('bookSummary', '{{when}}, {{mins}} min, at {{location}}.', {
              when: start.format('ddd D MMM HH:mm'),
              mins: duration,
              location: locationName ?? '–',
            })
          : null}
      </p>
      {reason && reason !== t('pickService', 'Pick a service.') ? <Alert level="info" role="status" title={reason} /> : null}
    </Sheet>
  );
}

// ======================= patient screen =======================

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
  onBook: (args: { serviceUuid: string; start: Date; durationMins: number }) => Promise<void>;
  now?: Date;
  /** Design gallery only: open the booking sheet on first paint. */
  initialBooking?: boolean;
}

export function PatientAppointmentsView(props: PatientAppointmentsViewProps) {
  const { patientUuid, patient, patientLoading, visit, appointments, services, defaultDurationMins, locationName, online, onCheckIn, onBook, now, initialBooking } = props;
  const { t } = useTranslation();
  const showButton = useShowButton();
  const canBook = showButton('appointment.book');
  const [booking, setBooking] = useState(Boolean(initialBooking) && canBook);
  const navigate = useNavigate();
  const name = patient ? displayName(patient) : '';
  return (
    <AppShell
      title={t('appointments', 'Appointments')}
      crumb={name}
      back={{ label: t('backToSummary', 'Back to summary'), to: `/patient/${encodeURIComponent(patientUuid)}/summary` }}
      fab={
        canBook ? (
          <Button variant="primary" size="lg" onClick={() => setBooking(true)}>
            <PlusIcon />
            {t('bookAppointment', 'Book appointment')}
          </Button>
        ) : undefined
      }
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} visit={visit} />
      <Section title={t('upcoming', 'Upcoming')} meta={appointments.data ? String(appointments.data.length) : undefined}>
        <AppointmentList
          result={appointments}
          onOpen={() => navigate(`/patient/${encodeURIComponent(patientUuid)}/summary`)}
          onCheckIn={onCheckIn}
          showDate
          forPatient
          online={online}
          now={now}
          empty={t('noUpcomingAppointments', 'No upcoming appointments. Book one below.')}
        />
      </Section>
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
      />
    </AppShell>
  );
}

export default function PatientAppointmentsScreen({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const online = useOnline();
  const { patient, isLoading } = usePatient(patientUuid);
  const visit = useActiveVisit(patientUuid);
  const appointments = usePatientAppointments(patientUuid);
  const services = useAppointmentServices();
  const refresh = useRefreshAppointments();
  const checkIn = useCheckIn();
  return (
    <PatientAppointmentsView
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
      onBook={async ({ serviceUuid, start, durationMins }) => {
        await bookAppointment({
          patientUuid,
          serviceUuid,
          start,
          durationMins,
          locationUuid: session!.sessionLocation!.uuid,
        });
        await refresh();
        showToast(t('bookedToast', 'Appointment booked.'));
      }}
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
