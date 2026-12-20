/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useSWRConfig, unstable_serialize } from 'swr';
import { useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { holdEarly } from '../resources/early-fetch';
import { stepOneFetch, stepOneReadsToStart, swrCold } from '../patient-summary/summary-load-phase';
import { preloadSummarySheet, summaryOpenOf } from '../patient-summary/summary-sheets';
import { useTranslation } from '../utils/i18n';
import { usePatient } from '../utils/server-text';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import PatientHeader from '../screens/patient-header.component';
import AppShell from './app-shell.component';
import { SummarySheetSkeleton } from '../patient-summary/summary-sheet-skeleton.component';
import { useShowButton } from './buttons';

type T = (k: string, d: string) => string;

/** The screen's own title for a route, from the words the screens already use (fallback: "Patient" / "Loading…"). */
export function routeTitle(pathname: string, t: T): string {
  const chart = pathname.match(/^\/patient\/[^/]+\/(.+?)\/?$/);
  if (chart) {
    const rest = chart[1];
    const titles: Array<[RegExp, () => string]> = [
      [/^summary$/, () => t('patientSummary', 'Patient summary')],
      [/^vitals\/history$/, () => t('vitalsHistory', 'Vitals history')],
      [/^vitals$/, () => t('recordVitals', 'Record vitals')],
      // BUG-0171: the note's own title follows the persona's note type; while it loads, the neutral name
      [/^notes\/new$/, () => t('newNote', 'New note')],
      [/^notes$/, () => t('visitNotes', 'Visit notes')],
      [/^results$/, () => t('tabResults', 'Results')],
      [/^orders\/new$/, () => t('newOrder', 'New order')],
      [/^orders$/, () => t('tabOrders', 'Orders')],
      [/^programs$/, () => t('programs', 'Programs')],
      [/^forms(\/.*)?$/, () => t('clinicalForms', 'Clinical forms')],
      [/^records$/, () => t('records', 'Records')],
      [/^visits$/, () => t('visits', 'Visits')],
      [/^immunizations$/, () => t('immunizations', 'Immunizations')],
      [/^allergies$/, () => t('allergies', 'Allergies')],
      [/^problems$/, () => t('problems', 'Problems')],
      [/^medicines$/, () => t('medicines', 'Medicines')],
      [/^appointments$/, () => t('appointments', 'Appointments')],
      [/^checkout$/, () => t('checkout', 'Checkout')],
      [/^consults\/new$/, () => t('consultRequestTitle', 'Request a consult')],
      [/^consults$/, () => t('consults', 'Consults')],
    ];
    return titles.find(([re]) => re.test(rest))?.[1]() ?? t('patient', 'Patient');
  }
  const first = pathname.split('/').filter(Boolean)[0];
  const app: Record<string, () => string> = {
    today: () => t('tabToday', 'Today'),
    patients: () => t('tabPatients', 'Patients'),
    tasks: () => t('tabTasks', 'Tasks'),
    more: () => t('tabMore', 'More'),
    queue: () => t('queue', 'Queue'),
    messages: () => t('messages', 'Messages'),
    settings: () => t('settings', 'Settings'),
    consults: () => (pathname.startsWith('/consults/mine') ? t('myConsultRequests', 'My consult requests') : t('consultsForMe', 'Consults for me')),
    consult: () => t('consultTitle', 'Consult'),
  };
  return app[first]?.() ?? t('screenLoading', 'Loading…');
}

/**
 * TASK-0049 handoff: on a cold summary open the summary's code chunk is still downloading (one full round trip on a
 * slow line) while this shell shows. Start the 8 safety reads now instead of when the summary renders: the summary's own
 * `startEarly` then finds them already sent and adopts them, and its hooks claim them, so every URL is still fetched
 * once. Sent from an effect of this parent, i.e. after the banner's Patient read (identity first), in
 * `safetyReadsToStart` order. Skipped offline and with Data Saver.
 *
 * BUG-0076: no longer skipped on "2g". Chrome reports any line with RTT >= 1400 ms (and DevTools "Slow 3G") as "2g", so
 * the old skip excluded exactly the slow line this is for. The skip was there because the chunk can take longer than
 * EARLY_TTL_MS and an expired claim means a second call. Now the reads are *held* (`holdEarly`): they don't age while
 * this shell is on screen, the summary adopts them when it renders (fresh EARLY_TTL_MS from then), and this shell's
 * unmount drops whatever was not adopted (route changed, chunk failed). The TTL itself is unchanged (SEC-1200).
 */
function useEarlySafetyReads(patientUuid: string | undefined) {
  const config = useConfig<AgenticConfig>();
  const { cache } = useSWRConfig();
  useEffect(() => {
    const nav = typeof navigator === 'undefined' ? undefined : (navigator as Navigator & { connection?: { saveData?: boolean } });
    if (!patientUuid || !config || nav?.onLine === false || nav?.connection?.saveData) {
      return;
    }
    // cold = no data and not already in flight (the banner above reads allergies for its chip: not asked twice)
    // BUG-0093: then the dock's queue read (step 1)
    // BUG-0106 remainder: on a slow HTTP/2 line the non-strip reads leave a moment after the strip's (stepOneFetch)
    const { release } = holdEarly(stepOneReadsToStart(patientUuid, config, swrCold(cache, unstable_serialize)), stepOneFetch(patientUuid, config));
    return release;
    // once per patient summary open; the config / cache objects don't change what is sent
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patientUuid]);
}

/**
 * BUG-0094: `summary?open=visit-summary` (or admit / discharge-summary): start the sheet's code now, before the safety
 * reads above are sent (this effect runs first), so on a 6-connection HTTP/1.1 line its chunks are not queued behind
 * them. Idempotent: the summary asks again on its first render and gets the same import.
 */
function useSheetPreload(enabled: boolean) {
  const { search } = useLocation();
  useEffect(() => {
    if (enabled) {
      preloadSummarySheet(summaryOpenOf(search));
    }
  }, [enabled, search]);
}

/**
 * TASK-0051: `summary?open=…` while the summary's own code downloads: the sheet's skeleton is drawn now (same frame as
 * the summary draws next, which takes it over without a second slide-in), so a cold deep link shows its sheet at
 * once instead of after the code and the active-visit read. Close drops the link (replace), as the sheet does.
 */
function LoadingSheet({ patientUuid }: { patientUuid: string }) {
  const [search, setSearch] = useSearchParams();
  const open = summaryOpenOf(`?${search.toString()}`);
  const { patient } = usePatient(patientUuid);
  const show = useShowButton();
  if (!open) {
    return null;
  }
  const close = () =>
    setSearch(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('open');
        return next;
      },
      { replace: true },
    );
  return (
    <SummarySheetSkeleton
      open={open}
      patientName={patient ? displayName(patient as BannerPatient) : ''}
      canAdmitNow={show('ward.admit')}
      onClose={close}
    />
  );
}

function ChartBanner({ patientUuid }: { patientUuid: string }) {
  const { patient, isLoading } = usePatient(patientUuid);
  return <PatientHeader patientUuid={patientUuid} patient={patient as BannerPatient | undefined} isLoading={isLoading} variant="compact" />;
}

/**
 * BUG-0069: the loading skeleton and the "This screen isn't on this phone yet" message show inside the app shell (app
 * bar with the screen's title and back, the patient banner on chart screens, the tab bar), so the user keeps their
 * place and their way around while a screen's code loads or can't load. The patient comes from the same cache the
 * chart already filled (no new request shape).
 */
export function ScreenFallbackShell({ children, earlyReads = true }: { children: React.ReactNode; earlyReads?: boolean }) {
  const { pathname } = useLocation();
  if (/^\/login\/?$/.test(pathname)) {
    // signed out: no app bar or tab bar to offer
    return <>{children}</>;
  }
  return (
    <FallbackShell pathname={pathname} earlyReads={earlyReads}>
      {children}
    </FallbackShell>
  );
}

/** `earlyReads`: the loading shell (Suspense fallback) starts the summary's safety reads; the error frame does not. */
function FallbackShell({ pathname, children, earlyReads }: { pathname: string; children: React.ReactNode; earlyReads: boolean }) {
  const { t } = useTranslation();
  const m = pathname.match(/^\/patient\/([^/]+)\//);
  const patientUuid = m ? decodeURIComponent(m[1]) : undefined;
  const onSummary = /^\/patient\/[^/]+\/summary\/?$/.test(pathname);
  useSheetPreload(onSummary && earlyReads);
  useEarlySafetyReads(onSummary && earlyReads ? patientUuid : undefined);
  const back = patientUuid
    ? {
        label: onSummary ? t('back', 'Back') : t('backToSummary', 'Back to summary'),
        to: -1 as const,
        fallback: onSummary ? '/patients' : `/patient/${encodeURIComponent(patientUuid)}/summary`,
      }
    : undefined;
  return (
    <AppShell title={routeTitle(pathname, t)} back={back}>
      {patientUuid ? <ChartBanner patientUuid={patientUuid} /> : null}
      {children}
      {onSummary && earlyReads && patientUuid ? <LoadingSheet patientUuid={patientUuid} /> : null}
    </AppShell>
  );
}
