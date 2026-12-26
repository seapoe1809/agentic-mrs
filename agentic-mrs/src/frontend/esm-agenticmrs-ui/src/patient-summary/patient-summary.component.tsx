/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { unstable_serialize, useSWRConfig } from 'swr';
import { markRowSaved, rowKey } from '../resources/list-currency';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { useTranslation } from '../utils/i18n';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { type PatientStay, bedOfPatient, usePatientStay, useWardBeds } from '../resources/ward.resource';
import { formatClinicalDateTime, formatDisplayDate } from '../utils/format';
import { prefetchChartScreens } from '../shell/screen-loading.component';
import { lineIsMultiplexed, preferHighReads } from '../resources/early-fetch';
import { GuardianHeaderLine } from './guardian-line.component';
import chartStyles from '../chart/chart.scss';
import headerStyles from '../components/patient-banner-compact.scss';
import { useConfig } from '@openmrs/esm-framework';
import { usePatient, useSession } from '../utils/server-text';
import { personAddAllowed } from '../shell/button-privileges';
import type { SessionUserLike } from '../assistant/privileges';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import { useAddToQueue } from '../queue/add-to-queue';
import { usePatientQueueEntries, useQueues } from '../resources/queue.resource';
import OfflineBanner from '../components/offline-banner.component';
import { type BannerPatient, displayIdentifier, displayName } from '../components/patient-banner-compact.component';
import { Button } from '../kit/primitives.component';
import ActionDock from '../components/action-dock.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import {
  useActiveMedications,
  useActiveVisit,
  withoutEndedVisit,
  useAllergies,
  useConditions,
  useCriticalResults,
  useLatestVitals,
  usePatientFlags,
} from '../resources/patient-summary.resource';
import {
  BELOW_SLOTS,
  type BelowSlot,
  SummaryLoadPhaseContext,
  answered,
  deepLinkSlot,
  openNeedsVisitEarly,
  openSheetReadPrefixes,
  releaseSheetFirst,
  startStepOne,
  settled,
  swrCold,
  useAfterMs,
  useBelowStripSlots,
  useLastAnswered,
  useSummaryLoadSteps,
} from './summary-load-phase';
import { type SummaryOpen, SUMMARY_OPEN, loadAdmitSheet, loadVisitSummarySheet, preloadSummarySheet, summaryOpenOf } from './summary-sheets';
import { SummarySheetSkeleton } from './summary-sheet-skeleton.component';
import { useCloseLinkedSheet } from './close-linked-sheet';
import { flowsheetLatestUrl, normalizeFlowsheet, useFlowsheetLatest } from '../resources/flowsheet.resource';
import { useCriticalAcks } from '../resources/results.resource';
import { useFamily } from '../resources/relationships.resource';
import { isChild, normaliseGuardian } from '../resources/guardian.resource';
import summaryStyles from './patient-summary.scss';
import { rememberPatient } from '../resources/patients.resource';
import { httpStatus } from '../utils/errors';
import PatientHeader, { patientMeta } from '../screens/patient-header.component';
import ConditionsSection, { ProblemsHeaderLine } from './conditions-section.component';
import { hiddenProgramUuids, usePatientEnrolments } from '../resources/programs.resource';
import ContactSection from './contact-section.component';
import MedicationsSection from './medications-section.component';
import MedicinesDueEntry from './medicines-due-entry.component';
import SafetyStrip from './safety-strip.component';
import VitalsSection from './vitals-section.component';
import type { GrowthPatient } from '../chart/growth.component';
import { growthApplies } from '../chart/growth-lms';
import { useVisitStart } from '../components/visit-start';
import { endVisit } from '../resources/visit.resource';
import { showToast } from '../kit/overlays.component';
import { ALLERGIES_STAY, useRevalidatePatient } from '../resources/revalidate';
import { addConditions, conditionsOutcome, useDiagnosisSearch } from '../resources/conditions.resource';
import { allergyWasSaved } from '../resources/allergy-changes';
import { buildAllergyPayload, saveAllergy, useAllergenOptions, useAllergyStatus, useReactionOptions } from '../resources/allergies.resource';
import { buildImmunizationPayload, findSavedImmunization, immunizationKey, saveImmunization, useImmunizations, useVaccineOptions } from '../resources/immunizations.resource';
import { useVisitNotes } from '../resources/notes.resource';
import { useStopOrder } from '../chart/use-stop-order';
import { useOrderBlocker } from '../chart/order-blocker';
import AllergySheet from './allergy-sheet.component';
import DiagnosesSheet from './diagnoses-sheet.component';
import ImmunizationsSection, { ImmunizationSheet } from './immunizations-section.component';
import NotesTimelineSection from './notes-timeline-section.component';
import AttachmentsSection from './attachments-section.component';
import { useShowButton } from '../shell/buttons';
import { orderTypeAllowed, usePersonaPolicy } from '../shell/persona-policy';
// TASK-0029: photo + identity, care plan, family, episodes of care
import { usePatientPhoto, uploadPatientPhoto } from '../resources/patient-photo.resource';
import { createPersonOnce, setCareTeamLinkOnce, useCareTeam, useProviderSearch } from '../resources/relationships.resource';
import { renewAfter, saveOnceAndRenew } from '../utils/client-uuid';
import { useClientUuid, useLookBeforeResend, useSaveOutcomeCopy } from '../hooks/useClientUuid';
import { ownedBy, verifyAllergy, verifyObs } from '../resources/verify.resource';
import { changeEpisodeStart, endEnrollment, groupByEpisode, startEpisodeChecked, useEpisodeLinks, useEpisodes } from '../resources/episodes.resource';
import { useRecentEncounters } from '../resources/care-team.resource';
import { buildChartFacts } from '../notes-ai/chart-facts';
import { shrinkImage } from '../utils/image';
import { ContactEditSheet, usePatientContact } from './contact-section.component';
import { IdentitySheet } from './identity-sheet.component';
import CarePlanCard from './care-plan-card.component';
import { CareRoleSheet, todayIso } from './care-plan-section.component';
import FamilySection from './family-section.component';
import { EpisodeBadge, EpisodeSheet } from './episode-sheet.component';
import EpisodesSection from './episodes-section.component';
import { SummaryConsults } from '../screens/consult-lists.component';
import LatestLabsSection from './latest-labs-section.component';
import { useAssistantDraftEvent } from '../assistant/use-assistant-draft';
import {
  AddToQueueFrame,
  BookFrame,
  EndVisitFrame,
  GrowthFrame,
  LazyOpenSheet,
  LazySheet,
  SendToFrame,
  StartVisitFrame,
  addToQueuePart,
  bookPart,
  dockPartsMayStart,
  endVisitPart,
  growthPart,
  prefetchSummaryParts,
  startDockParts,
  sendToPart,
  startVisitPart,
} from './summary-parts';
import { useBillsDuringVisit } from './checkout-dock';
import { addToQueueShape } from '../queue/add-to-queue-skeleton.component';

/**
 * TASK-0036 #13: the patient menu opens summary-only sections by anchor (`summary#immunizations` -> `amrs-immunizations`).
 * Sections render after their data loads, so look again for up to ~3 s.
 *
 * TASK-0041 #15: on a cold chart the sections ABOVE the target load after it is found and push it down (the audit
 * landed on Care plan). So after the first scroll, keep the target at the top while the page settles: re-scroll
 * whenever it moved, for up to `settleMs` (default 2.5 s), and stop at once when the user touches, scrolls with the
 * wheel or presses a key (never fight the user).
 */
export function useScrollToSectionHash(hash: string, settleMs = 2500, enabled = true) {
  useEffect(() => {
    // BUG-0092: not before the content under the safety strip is in the layout (the summary holds it until it is final)
    if (!enabled) {
      return;
    }
    const key = decodeURIComponent(hash.replace(/^#/, ''));
    if (!/^[a-z-]+$/.test(key)) {
      return;
    }
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settle: ReturnType<typeof setInterval> | undefined;
    let stopped = false;
    const stop = () => {
      stopped = true;
      if (settle) {
        clearInterval(settle);
      }
    };
    const events = ['touchstart', 'wheel', 'keydown', 'mousedown'] as const;
    events.forEach((e) => window.addEventListener(e, stop, { passive: true, once: true }));
    const go = () => {
      const el = document.getElementById(`amrs-${key}`);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'start' });
        const started = Date.now();
        let lastTop = el.getBoundingClientRect().top;
        settle = setInterval(() => {
          if (stopped || Date.now() - started > settleMs || !el.isConnected) {
            stop();
            return;
          }
          const top = el.getBoundingClientRect().top;
          if (Math.abs(top - lastTop) > 4) {
            el.scrollIntoView({ block: 'start' });
            lastTop = el.getBoundingClientRect().top;
          }
        }, 120);
        return;
      }
      if (!stopped && ++tries < 30) {
        timer = setTimeout(go, 100);
      }
    };
    go();
    return () => {
      stop();
      if (timer) {
        clearTimeout(timer);
      }
      events.forEach((e) => window.removeEventListener(e, stop));
    };
  }, [hash, settleMs, enabled]);
}

// TASK-0042 #7 / #16: sheets opened by `summary?open=…` (patient menu "Admit to ward…", assistant targets, chips).
// Lazy, so the summary chunk does not grow; each sheet's own tap is the only write. BUG-0094: the chunk is started at
// route parse (summary-sheets.ts), before the summary's reads; these use the same import promise.
// BUG-0094: `onShown` runs after the sheet (and its own reads) have mounted; the summary's later reads wait for it.
type Shown = { onShown: () => void };
const AdmitSheet = lazy(() =>
  loadAdmitSheet().then((m) => ({
    default: ({ onShown, ...props }: React.ComponentProps<typeof m.AdmitSheet> & Shown) => (
      <>
        <m.AdmitSheet {...props} />
        <SheetMounted onMounted={onShown} />
      </>
    ),
  })),
);
const VisitSummarySheet = lazy(() =>
  loadVisitSummarySheet().then((m) => ({
    default: ({ onShown, ...props }: React.ComponentProps<typeof m.VisitSummarySheet> & Shown) => (
      <>
        <m.VisitSummarySheet {...props} />
        <SheetMounted onMounted={onShown} />
      </>
    ),
  })),
);
export { type SummaryOpen, SUMMARY_OPEN };
/**
 * BUG-0091: the dock waits for its facts at most this long, then shows the buttons whose facts are known. BUG-0093:
 * counted from when the last of the dock's reads STARTED (not from mount), and longer than the sections' hold
 * (HOLD_BELOW_MAX_MS): the dock has its own skeleton and nothing moves while it waits, so only a read that really hangs
 * reaches it. On slow 3G every dock read (step 1) normally answers in ~2-4 s.
 */
export const DOCK_MAX_MS = 10000;

/** BUG-0094: rendered right after an ?open= sheet: its effect runs once the sheet (and its own reads) have mounted. */
function SheetMounted({ onMounted }: { onMounted: () => void }) {
  useEffect(() => {
    onMounted();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per mount
  }, []);
  return null;
}

/**
 * TASK-0042 #15: true once the element is within about one screen of the viewport (or at once when `force`, when the
 * browser has no IntersectionObserver, or when printing). Used to hold below-the-fold reads until they are needed.
 */
export function useNearViewport(force: boolean, margin = '100% 0px'): [(el: HTMLElement | null) => void, boolean] {
  const [near, setNear] = useState(force);
  const [el, setEl] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (force) {
      setNear(true);
    }
  }, [force]);
  useEffect(() => {
    if (near) {
      return;
    }
    const IO = typeof window !== 'undefined' ? (window as { IntersectionObserver?: typeof IntersectionObserver }).IntersectionObserver : undefined;
    if (!IO) {
      setNear(true);
      return;
    }
    const onPrint = () => setNear(true);
    window.addEventListener('beforeprint', onPrint);
    let io: IntersectionObserver | undefined;
    if (el) {
      io = new IO((entries) => entries.some((e) => e.isIntersecting) && setNear(true), { rootMargin: margin });
      io.observe(el);
    }
    return () => {
      window.removeEventListener('beforeprint', onPrint);
      io?.disconnect();
    };
  }, [el, near, margin]);
  return [useCallback((x: HTMLElement | null) => setEl(x), []), near];
}

/** "Inpatient · Ward 1 · Bed W1-01 · day 4 (since 7 Dec)" (TASK-0042 #3). */
export function stayLineText(stay: PatientStay, bed: string | undefined, t: ReturnType<typeof useTranslation>['t']): string {
  return [
    stay.wardName,
    bed ? t('wardBedN', 'Bed {{bed}}', { bed, interpolation: { escapeValue: false } }) : undefined,
    stay.day
      ? t('stayDaySince', 'day {{day}} (since {{date}})', { day: stay.day, date: formatDisplayDate(stay.admitted ?? stay.since).replace(/\s\d{4}$/, ''), interpolation: { escapeValue: false } })
      : undefined,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** TASK-0042 #3: the header says the patient is admitted (same 48 px key/value line as Problems); tap = the ward sheet. */
export function InpatientHeaderLine({ stay, bed, onOpen }: { stay: PatientStay; bed?: string; onOpen: () => void }) {
  const { t } = useTranslation();
  const text = stayLineText(stay, bed, t);
  const req =
    stay.request?.type === 'TRANSFER'
      ? t('wardTransferTo', 'Transfer to {{ward}} requested', { ward: stay.request.to ?? '', interpolation: { escapeValue: false } })
      : stay.request?.type === 'DISCHARGE'
        ? t('wardDischargeRequested', 'Discharge requested')
        : undefined;
  return (
    <div className={chartStyles.t41aHeadLines} data-testid="header-inpatient">
      <button
        type="button"
        className={chartStyles.t41aHeadLine}
        onClick={onOpen}
        aria-label={t('headerInpatientAria', 'Inpatient: {{stay}}{{req}}. Open the ward.', { stay: text, req: req ? `. ${req}` : '', interpolation: { escapeValue: false } })}
      >
        <span className={chartStyles.t41aHeadKey}>{t('headerInpatient', 'Inpatient')}</span>
        <span className={chartStyles.t41aHeadVal}>
          {text}
          {req ? (
            <span className={chartStyles.t42aStayBadges}>
              <AlertBadge level="info">{req}</AlertBadge>
            </span>
          ) : null}
        </span>
        <span aria-hidden="true" className={chartStyles.t41aHeadChevron}>
          ›
        </span>
      </button>
    </div>
  );
}

/** BUG-0087 / BUG-0092: one part of what is under the safety strip (see useBelowStripSlots). */
function SlotBox({ slot, shown, note, children }: { slot: BelowSlot; shown: boolean; note?: string; children: React.ReactNode }) {
  return (
    <>
      {note ? (
        <p className={summaryStyles.heldNote} role="status" data-testid="summary-below-loading">
          {note}
        </p>
      ) : null}
      <div className={shown ? summaryStyles.below : summaryStyles.belowHeld} data-testid={`summary-slot-${slot}`} data-held={shown ? undefined : 'true'}>
        {children}
      </div>
    </>
  );
}

/**
 * Mobile patient summary (TASK-0011 screen 4, docs/design/screens/patient-summary.md). Read-only: who
 * this is, what could hurt them, what is going on now. 0 taps to see safety info, medicines and vitals.
 */
export default function PatientSummary({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const config = useConfig<AgenticConfig>();
  const show = useShowButton();
  const policy = usePersonaPolicy();
  const billsDuringVisit = useBillsDuringVisit(); // BUG-0095
  const online = useOnline();
  const navigate = useNavigate();
  const location = useLocation();
  // TASK-0041 #9/#15: Records has its own screen now; old `summary#records` links (bookmarks, assistant) land there
  useEffect(() => {
    if (location.hash === '#records') {
      navigate(`/patient/${encodeURIComponent(patientUuid)}/records`, { replace: true });
    }
  }, [location.hash, navigate, patientUuid]);
  // BUG-0090: every read the dock or the strip depends on keeps its last data for this patient while SWR has none for
  // a moment (useLastAnswered), so a revalidation never takes the dock back to its skeleton or the sections back to
  // their placeholders.
  const patientRead = usePatient(patientUuid);
  const patientKept = useLastAnswered({ data: patientRead.patient, error: patientRead.error, isLoading: patientRead.isLoading }, patientUuid);
  const patient = patientKept.data;
  const patientLoading = Boolean(patientKept.isLoading) && !patient;
  const patientError = patientRead.error;

  // TASK-0049: send the safety reads before any child section's read (React runs child effects first, and a phone keeps
  // only 6 requests in flight per host). Only for reads not in the SWR cache yet; the hooks below claim these responses,
  // so the number of calls is unchanged.
  const { cache: swrCache } = useSWRConfig();
  const flowsheetConfig = useMemo(() => normalizeFlowsheet(config?.flowsheet), [config?.flowsheet]);
  const earlyFor = useRef<string | null>(null);
  // BUG-0094: a sheet asked for by ?open= gets its code first (idempotent: the loading shell may have started it), so
  // its chunks are not queued behind the summary's reads
  const openAtParse = summaryOpenOf(location.search);
  preloadSummarySheet(openAtParse);
  if (online && patientUuid && earlyFor.current !== patientUuid) {
    earlyFor.current = patientUuid;
    // BUG-0093: the 8 safety reads, then the dock's queue read (step 1). BUG-0105: the Patient read first; BUG-0106:
    // the critical-result acks with them, and the deferred reads wait for the strip's reads (summary-load-phase.ts)
    // BUG-0140: the flowsheet tiles' read too (the vitals card waits for it)
    // BUG-0160: a visit / discharge summary link gets the active visit right after the strip's reads
    startStepOne(patientUuid, config, swrCold(swrCache, unstable_serialize), [flowsheetLatestUrl(patientUuid, flowsheetConfig)], {
      visitEarly: openNeedsVisitEarly(openAtParse),
    });
  }

  // Safety first: these three are independent requests so nothing slower can hide them.
  const allergies = useLastAnswered(useAllergies(patientUuid), patientUuid);
  const criticalResults = useLastAnswered(
    useCriticalResults(
      patientUuid,
      config.criticalInterpretationCodes,
      config.criticalResultsLookbackCount,
      config.lab?.criticalWindowHours ?? 72,
    ),
    patientUuid,
  );
  const flags = useLastAnswered(usePatientFlags(patientUuid), patientUuid);
  const meds = useLastAnswered(useActiveMedications(patientUuid, config.highAlertMedicationConceptUuids, config.paging?.listMaxPages), patientUuid);
  const vitals = useLastAnswered(useLatestVitals(patientUuid, config.vitals), patientUuid);
  const conditions = useLastAnswered(useConditions(patientUuid), patientUuid);
  const allergyStatus = useLastAnswered(useAllergyStatus(patientUuid), patientUuid);
  const visitRead = useActiveVisit(patientUuid);
  const visit = withoutEndedVisit(patientUuid, useLastAnswered(visitRead, patientUuid), visitRead.readAt); // BUG-0478
  // the strip's acknowledgements, read here (same SWR key as the strip's own read) so the page knows when the strip is final
  const acks = useCriticalAcks(patientUuid, config?.criticalAck?.path);
  // BUG-0090: the patient the dock row has answered for (latched; see dockReady)
  const dockReadyFor = useRef<string | null>(null);
  // TASK-0049: step 2 (rest of the first screen) once these have answered; step 3 (below the fold) just after
  // BUG-0094: while an ?open= sheet is loading, steps 2 and 3 wait (their reads would queue ahead of the sheet's code and
  // its own reads); once the sheet is on screen everything loads at once. A sheet that never comes (chunk hangs, no
  // active visit) holds them at most SECONDARY_AFTER_MS, as a hung safety read does.
  const [sheetMountedFor, setSheetMountedFor] = useState<string | null>(null);
  const sheetKey = `${patientUuid}|${openAtParse ?? ''}`;
  // TASK-0051 part 2: a visit / discharge summary whose active-visit read failed is not pending either (its sheet says
  // so, with Try again), so the rest of the page does not wait for it
  const sheetPending = Boolean(openAtParse) && sheetMountedFor !== sheetKey && visit.data !== null && !(visit.error && openAtParse !== 'admit');
  const stepOneAnswered = !patientLoading && [allergies, allergyStatus, criticalResults, flags, meds, vitals, conditions, visit].every(answered);
  // BUG-0142: a #section link loads everything at once only after step 1 has answered (as a normal open does), so on
  // HTTP/1.1 the 2nd wave of safety reads (vitals, problems, visit, queue) is not queued behind steps 2-3 and the chunks
  const loadPhase = useSummaryLoadSteps(
    patientUuid,
    !sheetPending && stepOneAnswered,
    (Boolean(location.hash && location.hash !== '#') && stepOneAnswered) || (/[?&]open=/.test(location.search) && !sheetPending),
  );
  const secondaryUuid = loadPhase.secondary ? patientUuid : '';
  const laterUuid = loadPhase.later ? patientUuid : '';
  // TASK-0044 #1: fetch the other chart screens' code in idle time while online (once per page load). TASK-0049: after
  // the summary's own reads have started, so the code download does not queue ahead of them on a slow line.
  // TASK-0056 part 2 (BUG-0091/0093 dock timing): the dock's sheets (then booking, medicine review) in idle time once
  // step 3 has started, so a tap on the dock opens the real sheet at once; before that a tap shows its frame at once
  // BUG-0141: the chart screens' code (TASK-0044 #1, ~20 chunks) only after the dock's sheets, so on HTTP/1.1 an early
  // dock tap's chunk is not queued behind them
  // BUG-0190: the step-3 prefetch and the dock code wait for dockPartsMayStart (below, once every step-1 read is known)
  // TASK-0041 #10: enrolled programs on the header line (internal episode / care-plan programs left out)
  const enrolments = usePatientEnrolments(patientUuid);
  const hiddenPrograms = hiddenProgramUuids(config);
  const headerPrograms = (enrolments.data ?? [])
    .filter((e) => !e.completed && !hiddenPrograms.includes(e.programUuid))
    .map((e) => ({ name: e.program, enrolled: e.enrolled }));
  const visitStart = useVisitStart(patientUuid);
  const [starting, setStarting] = useState(false);
  const [ending, setEnding] = useState(false);
  const [queueing, setQueueing] = useState(false);
  const [sendingOn, setSendingOn] = useState(false);
  const [queueAssist, setQueueAssist] = useState<{ queue?: string; priority?: 'normal' | 'urgent' | 'emergency' } | undefined>();
  const [sendAssist, setSendAssist] = useState<{ queue?: string; priority?: 'normal' | 'urgent' | 'emergency' } | undefined>();
  const session = useSession();
  // BUG-0160: once the active visit is known, the reads a visit / discharge summary link's sheet sends at mount go high
  // (in render: the sheet mounts in this commit and sends them from its effects)
  if (openNeedsVisitEarly(openAtParse) && visit.data?.uuid) {
    preferHighReads(patientUuid, openSheetReadPrefixes(visit.data.uuid, session?.currentProvider?.uuid));
  }
  // BUG-0093: step 1 (the dock's "Send to…" / "Add to queue" depend on it), started early with the safety reads
  const queueEntries = useLastAnswered(usePatientQueueEntries(patientUuid), patientUuid);
  const queues = useQueues(session?.sessionLocation?.uuid);
  const addPatientToQueue = useAddToQueue(patientUuid, visit.data?.uuid);

  // TASK-0022: summary editing. Option lists load only while their sheet is open; every write is one Save tap,
  // followed by a provider-bound revalidation (BUG-0001) so the summary shows the change at once.
  const editing = config.summaryEditing;
  const [addingAllergy, setAddingAllergy] = useState(false);
  const [addingImmunization, setAddingImmunization] = useState(false);
  const [addingDiagnoses, setAddingDiagnoses] = useState(false);
  const allergenOptions = useAllergenOptions(editing, addingAllergy);
  const reactionOptions = useReactionOptions(editing, addingAllergy);
  const immunizations = useImmunizations(laterUuid);
  const vaccineOptions = useVaccineOptions(editing?.vaccinesConceptReference, addingImmunization);
  const notes = useVisitNotes(laterUuid, config.visitNote);
  const revalidate = useRevalidatePatient();
  const providerUuid = session?.currentProvider?.uuid;
  const orderBlocked = useOrderBlocker(visit.data === undefined ? undefined : (visit.data?.uuid ?? null), providerUuid);
  const useSearchDiagnoses = (q: string) => useDiagnosisSearch(q, editing?.diagnosisConceptClassUuid);
  // TASK-0052 (ADR 0014): client uuids for the summary's own creates, minted when the summary opens, the same on every
  // retry of that save, new after a confirmed save (Add problem rows carry their own, see DiagnosesSheet)
  const [allergyUuid, renewAllergy, allergyIds] = useClientUuid(patientUuid);
  const [episodeUuid, renewEpisode] = useClientUuid(patientUuid);
  const [photoUuid, renewPhoto, photoIds] = useClientUuid(patientUuid);
  const stopOrder = useStopOrder(patientUuid, visit.data?.uuid);
  const immunizationLook = useLookBeforeResend();
  const outcome = useSaveOutcomeCopy();

  // TASK-0029: avatar -> photo + identity; care team (PCP, proxy, specialists); episodes of care.
  const pc = config.patientChart;
  const photo = usePatientPhoto(secondaryUuid, pc?.photoConceptUuid);
  const { contact, onSave: saveContactDetails } = usePatientContact(patientUuid, loadPhase.later);
  const careTeam = useCareTeam(patientUuid, { pcp: pc?.pcpRelationshipTypeUuid, proxy: pc?.proxyRelationshipTypeUuid, specialist: pc?.specialistRelationshipTypeUuid });
  const episodes = useEpisodes(patientUuid, pc ?? {});
  const episodeLinks = useEpisodeLinks(laterUuid, pc ?? {});
  // TASK-0042 #15: the last-50-encounters read (episode groups, care team) and the care plan's active orders wait until
  // that part of the page is within about one screen (at once for #episodes / #careteam / #careplan links and print)
  const [laterRef, near] = useNearViewport(/^#(episodes|careteam|careplan)$/.test(location.hash));
  const encounters = useRecentEncounters(near ? laterUuid : '', pc?.cliniciansSeenEncounters ?? 50);
  // TASK-0042 #3: is the patient admitted (ward, bed, day of stay)? #7/#16: sheets opened by ?open=
  const stay = usePatientStay(secondaryUuid);
  const stayBeds = useWardBeds(stay.data?.wardUuid, Boolean(stay.data?.wardUuid));
  const stayBed = stay.data ? bedOfPatient(stayBeds.data, patientUuid)?.number : undefined;
  const [search] = useSearchParams();
  const openParam = search.get('open') as SummaryOpen | null;
  const openSheet = openParam && SUMMARY_OPEN.includes(openParam) ? openParam : null;
  // TASK-0051: one step back when the sheet sits on the plain summary, else drop `?open` in place (close-linked-sheet.ts)
  const closeSheet = useCloseLinkedSheet();
  // TASK-0051 part 2: Try again on a failed active-visit read shows the loading sheet until it answers again
  const [visitRetrying, setVisitRetrying] = useState(false);
  useEffect(() => setVisitRetrying(false), [visit.error, visit.data]);
  const [identityOpen, setIdentityOpen] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const [pcpOpen, setPcpOpen] = useState(false);
  const [episodeOpen, setEpisodeOpen] = useState(false);
  const openEpisodes = (episodes.data ?? []).filter((e) => e.open);
  const openEpisode = openEpisodes[0];
  // BUG-0087 / BUG-0092 (layout shift): what is under the safety strip appears slot by slot, top to bottom, each one
  // once the strip and its own first-screen reads are final (see useBelowStripSlots); a deep link shows all of them at
  // once and only then scrolls to its target. Same SWR keys as the sections' own reads (no extra requests): a child's
  // guardian line (GuardianHeaderLine), the flowsheet tiles in the vitals card (FlowsheetTiles).
  const childFamily = useFamily(isChild((patient as BannerPatient | undefined)?.birthDate, normaliseGuardian(config.guardian).childUnderYears) ? patientUuid : '');
  const flowsheet = useFlowsheetLatest(patientUuid, flowsheetConfig);
  const deepLink = Boolean(location.hash && location.hash !== '#') || /[?&]open=/.test(location.search);
  const stripDecided =
    !patientLoading &&
    [allergies, criticalResults].every(answered) &&
    // the status only decides how an empty allergy list reads (same rule as the strip's own placeholder)
    (answered(allergyStatus) || (allergies.data?.length ?? 0) > 0) &&
    ((criticalResults.data?.length ?? 0) === 0 || settled(acks));
  const slotReady: Record<BelowSlot, boolean> = {
    meds: stripDecided && answered(meds),
    vitals: answered(vitals) && settled(flowsheet),
    lists: answered(conditions) && answered(criticalResults),
    rest:
      loadPhase.secondary &&
      answered(visit) &&
      [enrolments, episodes, childFamily, queueEntries].every(settled) &&
      (stay.data !== undefined || Boolean(stay.error)),
  };
  // BUG-0142: a #section link holds the slots down to its own (not all of them), then the rest show in order below it.
  // BUG-0160 (2026-12-18d): an ?open= sheet covers the page: the slots show in order as on a normal open (nothing to
  // scroll to), and while the sheet is open the cap does not show a slot whose reads are still out (it changed height
  // under the sheet when they answered: CLS 0.15-0.17)
  const hashLink = Boolean(location.hash && location.hash !== '#');
  const deepTarget: BelowSlot = deepLinkSlot(location.hash);
  const slotsShown = useBelowStripSlots(patientUuid, slotReady, hashLink ? deepTarget : false, Boolean(openSheet));
  const slotShown = (slot: BelowSlot) => BELOW_SLOTS.indexOf(slot) < slotsShown;
  const allShown = slotsShown === BELOW_SLOTS.length;
  // BUG-0092: scroll to a #section only once everything above it is in the layout (no scroll before the release)
  useScrollToSectionHash(location.hash, undefined, slotShown(deepTarget));
  // round 3: flags are not waited for. When a slot showed while they were still loading, their reserved row stays (as
  // "No patient flags" when there are none), so the sections under the strip do not move up when they answer.
  const flagsRowKept = useRef<string | null>(null);
  // BUG-0124: a deep link keeps it too (its held note sat under the row and moved up 50 px when the flags answered)
  if ((slotsShown > 0 || deepLink) && !answered(flags) && flagsRowKept.current !== patientUuid) {
    flagsRowKept.current = patientUuid;
  }
  // BUG-0091: the dock's fallback: after it, the buttons whose facts are known. BUG-0093: counted from when the last of
  // the dock's reads started (all in step 1, so normally the first render), not a fixed time from mount.
  const dockReadsStarted = Boolean(patientUuid);
  const dockTimedOut = useAfterMs(dockReadsStarted ? `dock|${patientUuid}` : '', DOCK_MAX_MS) && dockReadsStarted;
  // BUG-0141 / BUG-0190 (2026-12-18d): the dock's sheet code (High) before step 3 (dockPartsMayStart): on HTTP/1.x once
  // the strip's reads have answered and every step-1 read still out has a connection, on HTTP/2 once step 1 has
  // answered, after an ?open= sheet. Once per patient. The step-3 idle prefetch (dock sheets, then the chart screens'
  // code) waits for the same moment, so it never asks for the dock code earlier either.
  const openLink = /[?&]open=/.test(location.search);
  const dockCodeLate = useAfterMs(patientUuid ? `dock-code|${patientUuid}` : '', DOCK_MAX_MS);
  const stripAnswered =
    !patientLoading && [allergies, allergyStatus, criticalResults, meds].every(answered) && settled(acks);
  const stepOneInFlight =
    (patientLoading ? 1 : 0) +
    [allergies, allergyStatus, criticalResults, meds, flags, vitals, conditions, visit].filter((r) => !answered(r)).length +
    [acks, queueEntries, flowsheet].filter((r) => !settled(r)).length;
  const dockMayFor = useRef<string | null>(null);
  const dockMayNow = dockPartsMayStart({
    multiplexed: lineIsMultiplexed(),
    stepOneAnswered,
    stripAnswered,
    stepOneInFlight,
    openLink,
    sheetPending,
    // a hung read: from step 2 on (an ?open= link: DOCK_MAX_MS after mount, its step 2 starts with the sheet)
    fallback: openLink ? dockCodeLate : loadPhase.secondary,
  });
  // latched per patient (a revalidation that briefly un-answers a read never cancels a started prefetch)
  if (dockMayNow && patientUuid) {
    dockMayFor.current = patientUuid;
  }
  const dockMayStart = dockMayFor.current === patientUuid && Boolean(patientUuid);
  const dockCodeFor = useRef<string | null>(null);
  useEffect(() => {
    if (!online || !patientUuid || dockCodeFor.current === patientUuid) {
      return;
    }
    if (dockMayStart && startDockParts()) {
      dockCodeFor.current = patientUuid;
    }
  }, [online, patientUuid, dockMayStart]);
  const prefetchNow = loadPhase.later && dockMayStart;
  useEffect(
    () => (prefetchNow ? prefetchSummaryParts(online ? () => void prefetchChartScreens() : undefined) : undefined),
    [online, prefetchNow],
  );
  // BUG-0160 (2026-12-18d): what step 1 held for an ?open= visit / discharge summary (HTTP/1.x) goes out once the sheet
  // has sent its own reads, or will not come (no active visit, the visit read failed); and when the summary goes
  useEffect(() => {
    if (!sheetPending) {
      releaseSheetFirst(patientUuid);
    }
  }, [sheetPending, patientUuid]);
  useEffect(() => () => releaseSheetFirst(patientUuid), [patientUuid]);
  const pcp = { ...careTeam, data: careTeam.data === undefined ? undefined : careTeam.data.pcp ? { name: careTeam.data.pcp.person.name } : null };

  // TASK-0037: the chart assistant's review step for this screen (start / end visit, add to queue, start / end episode)
  // opens the matching sheet once the facts it depends on have loaded. The sheet's own confirm tap is the only write;
  // when the step cannot apply (already in a visit, no open episode, no access) an inline note says why.
  const assistantEv = useAssistantDraftEvent();
  const handledDraft = useRef(0);
  const [episodePreset, setEpisodePreset] = useState<{ action: 'start' | 'end'; name?: string } | undefined>();
  const [assistNote, setAssistNote] = useState<string | null>(null);
  const [assistBooking, setAssistBooking] = useState<{ date?: string; time?: string } | null>(null);
  useEffect(() => {
    if (!assistantEv || handledDraft.current === assistantEv.seq) {
      return;
    }
    const { sheet, episode, booking, sendTo, queueAdd } = assistantEv.draft;
    const b = patient as BannerPatient | undefined;
    if (!sheet && !episode && !booking && !sendTo) {
      handledDraft.current = assistantEv.seq;
      return;
    }
    if (!b) {
      return; // wait for the patient (deceased check)
    }
    const dead = Boolean(b.deceasedBoolean || b.deceasedDateTime);
    const done = (note?: string) => {
      handledDraft.current = assistantEv.seq;
      setAssistNote(note ?? null);
    };
    if (sheet === 'startVisit' || sheet === 'endVisit') {
      if (visit.data === undefined && !visit.error) {
        return;
      }
      if (sheet === 'startVisit') {
        if (visit.data) {
          done(t('assistVisitAlready', 'This patient already has an active visit. Nothing was started.'));
        } else if (dead || !show('visit.start')) {
          done(t('assistNoVisitStart', "You can't start a visit for this patient here."));
        } else {
          done();
          setStarting(true);
        }
      } else if (!visit.data) {
        done(t('assistNoVisitToEnd', 'This patient has no active visit to end.'));
      } else if (!show('visit.end')) {
        done(t('assistNoVisitEnd', "You can't end visits here."));
      } else {
        done();
        setEnding(true);
      }
      return;
    }
    if (sendTo) {
      // TASK-0040: the assistant's hand-off opens Send to… prefilled; its Send tap is the only write
      if (queueEntries.data === undefined && !queueEntries.error) {
        return;
      }
      if (!queueEntries.data?.length) {
        done(t('assistNotQueued', 'This patient is not in a queue, so there is nothing to send on. Use Add to queue.'));
      } else if (dead || !show('queue.callIn')) {
        done(t('assistNoSendTo', "You can't move this patient to another queue here."));
      } else {
        done();
        setSendAssist(sendTo);
        setSendingOn(true);
      }
      return;
    }
    if (sheet === 'addToQueue') {
      if ((queueEntries.data === undefined && !queueEntries.error) || (visit.data === undefined && !visit.error)) {
        return;
      }
      if (queueEntries.data?.length) {
        done(t('assistAlreadyQueued', 'This patient is already in a queue. Nothing was added.'));
      } else if (dead || !show('queue.add')) {
        done(t('assistNoQueueAdd', "You can't add this patient to a queue here."));
      } else {
        done();
        setQueueAssist(queueAdd);
        setQueueing(true);
      }
      return;
    }
    if (booking) {
      // BUG-0051: "Book a follow-up in 3 months" opens the summary's booking sheet with the proposed day picked
      if (dead || !show('appointment.book')) {
        done(t('assistNoBooking', "You can't book appointments for this patient here."));
      } else {
        done();
        setAssistBooking(booking);
      }
      return;
    }
    if (episode) {
      if (!pc?.episodeProgramUuid) {
        done(t('assistNoEpisodes', 'Episodes of care are not set up on this system.'));
        return;
      }
      if (episodes.data === undefined && !episodes.error) {
        return;
      }
      const hasOpen = (episodes.data ?? []).some((e) => e.open);
      if (episode.action === 'end' && !hasOpen) {
        done(t('assistNoOpenEpisode', 'This patient has no open episode of care to end.'));
      } else if (episode.action === 'end' ? !show('episode.end') : dead || !show('episode.start')) {
        done(t('assistNoEpisodeAccess', "You can't change episodes of care here."));
      } else {
        done();
        setEpisodePreset({ action: episode.action, ...(episode.name ? { name: episode.name } : {}) });
        setEpisodeOpen(true);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per assistant draft, when its facts have loaded
  }, [assistantEv?.seq, patient, visit.data, visit.error, queueEntries.data, queueEntries.error, episodes.data, episodes.error, pc?.episodeProgramUuid]);
  const searchProviders = (q: string) => useProviderSearch(q);
  // TASK-0042 #16: a visit / discharge summary asked for without an active visit: say why at the top, open nothing
  useEffect(() => {
    if (openSheet && openSheet !== 'admit' && visit.data === null) {
      setAssistNote(t('assistNoVisitSummary', 'This patient has no active visit, so there is no visit summary to open. Past visits are under Visits.'));
      closeSheet();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per ?open= value
  }, [openSheet, visit.data]);

  const banner = patient as BannerPatient | undefined;
  const name = banner ? displayName(banner) : '';
  useEffect(() => {
    if (banner && name) {
      const id = banner.identifier?.find((i) => i.use === 'official') ?? banner.identifier?.[0];
      rememberPatient({
        uuid: patientUuid,
        name,
        gender: banner.gender ? banner.gender.charAt(0).toUpperCase() : undefined,
        birthdate: banner.birthDate,
        identifier: displayIdentifier(id),
      });
    }
  }, [banner, name, patientUuid]);

  const chart = config.chartBasePath;
  const aiFacts = buildChartFacts({
    conditions: conditions.data,
    medications: meds.data,
    allergies: allergies.data,
    notes: notes.data,
    birthDate: banner?.birthDate,
    gender: banner?.gender,
  });
  const savedTimes = [allergies, criticalResults, meds, vitals, conditions].map((r) => r.savedAt).filter(Boolean) as Array<Date>;
  const oldestSaved = savedTimes.length ? new Date(Math.min(...savedTimes.map((d) => d.getTime()))) : undefined;
  const offlineStamp = online ? undefined : oldestSaved;
  const back = { label: t('back', 'Back'), to: -1 as const, fallback: '/patients' };

  if (patientError && !patient) {
    const status = httpStatus(patientError);
    const message =
      status === 403
        ? t('noChartAccess', "You don't have access to this patient's chart. Ask your clinic admin if you need it.")
        : !online
          ? t('notSavedOffline', "This patient isn't saved on this phone. Connect to open the chart.")
          : t('patientFailed', "Patient details didn't load. Check your connection and try again.");
    return (
      <AppShell title={t('patient', 'Patient')} back={back}>
        <Alert
          level={status === 403 ? 'warning' : !online ? 'info' : 'warning'}
          role="alert"
          title={message}
          actions={
            <Button variant="moss" onClick={() => navigate('/patients')}>
              {t('findAnotherPatient', 'Find another patient')}
            </Button>
          }
        />
      </AppShell>
    );
  }

  const deceased = Boolean(banner?.deceasedBoolean || banner?.deceasedDateTime);
  const newPatient =
    allergies.data?.length === 0 &&
    meds.data?.everRecorded === false &&
    conditions.data?.everRecorded === false &&
    vitals.data !== undefined &&
    Object.keys(vitals.data.latest).length === 0;

  // Bottom bar = the patient bar (Summary · Vitals · Results · Assistant · Orders · Notes, AppShell), TASK-0013/0022.
  const goVitals = () => navigate(`/patient/${patientUuid}/vitals`);

  // BUG-0079 (docs/design/patterns/thumb-zone.md): the actions that start a visit step sit in a dock above the patient
  // bar (thumb zone), not in the header. Primary last (right). The safety strip keeps its own "Record" up top: the
  // status stays visible with 0 taps, the dock repeats the action where the thumb is.
  const allergiesNotRecorded =
    allergies.data?.length === 0 && allergyStatus.data !== undefined && allergyStatus.data !== 'none';
  // `drop`: when more than 3 apply, the highest number goes first (each is also reachable elsewhere)
  const dockItems: Array<{ key: string; label: string; onClick: () => void; drop: number; testId?: string }> = [];
  if (!deceased && allergiesNotRecorded && show('allergy.add')) {
    dockItems.push({ key: 'allergy', label: t('recordAllergies', 'Record allergies'), onClick: () => setAddingAllergy(true), drop: 2, testId: 'dock-record-allergy' });
  }
  if (visit.data && show('visit.end')) {
    // TASK-0041 #7: "Finish visit" (the sheet is the Finish visit checklist)
    dockItems.push({ key: 'finish', label: t('finishVisit', 'Finish visit'), onClick: () => setEnding(true), drop: 1 });
  }
  // BUG-0091: only when the history reads have answered (whether there is anything to bill is unknown until then)
  const historyKnown = [meds, conditions, vitals].every(answered);
  if (visit.data === null && !deceased && historyKnown && !newPatient && show('checkout.takePayment')) {
    // J5.1: summary -> checkout is 1 tap (the menu keeps "Bill and checkout"); a patient with no history has no bill
    dockItems.push({ key: 'checkout', label: t('checkout', 'Checkout'), onClick: () => navigate(`/patient/${patientUuid}/checkout`), drop: 3 });
  }
  if (!deceased && show('queue.callIn') && queueEntries.data?.length) {
    // TASK-0039 #4: in a queue -> hand off to the next queue (priority kept), 2 taps
    dockItems.push({ key: 'send', label: t('sendTo', 'Send to…'), onClick: () => setSendingOn(true), drop: 0, testId: 'chart-send-to' });
  } else if (!deceased && show('queue.add') && queueEntries.data?.length === 0 && visit.data !== undefined) {
    dockItems.push({ key: 'queue', label: t('addToQueue', 'Add to queue'), onClick: () => setQueueing(true), drop: 0 });
  }
  if (visit.data === null && !deceased && show('visit.start')) {
    dockItems.push({ key: 'start', label: t('startVisit', 'Start visit'), onClick: () => setStarting(true), drop: 0 });
  }
  if (visit.data && !deceased && billsDuringVisit && show('checkout.takePayment')) {
    // BUG-0095: a billing role (config billing.dockCheckoutRoles) takes the fee during the visit: Checkout is its primary
    dockItems.push({ key: 'checkout', label: t('checkout', 'Checkout'), onClick: () => navigate(`/patient/${patientUuid}/checkout`), drop: -1, testId: 'dock-checkout' });
  }
  while (dockItems.length > 3) {
    const worst = dockItems.reduce((a, b) => (b.drop > a.drop ? b : a));
    dockItems.splice(dockItems.indexOf(worst), 1);
  }
  // BUG-0087: the dock waits for every fact its buttons depend on (patient: deceased; visit; queue entries; allergies and
  // their status; history for Checkout), with a skeleton row meanwhile, so the primary never changes label in place.
  const queueMatters = show('queue.callIn') || show('queue.add');
  const checkoutMatters = show('checkout.takePayment');
  const dockMayShow =
    !deceased && (['allergy.add', 'visit.end', 'visit.start', 'checkout.takePayment', 'queue.callIn', 'queue.add'] as const).some((b) => show(b));
  const dockReadyNow =
    !patientLoading &&
    [allergies, allergyStatus, visit].every(answered) &&
    (!queueMatters || answered(queueEntries)) &&
    (!checkoutMatters || visit.data !== null || [meds, conditions, vitals].every(answered));
  // BUG-0091: a read that hangs must not leave the dock a skeleton for ever. After DOCK_MAX_MS it shows the buttons
  // computed from what has answered. Each button above needs its own facts to be known (Finish visit / Start visit: the
  // visit read; Send to / Add to queue: the queue entries; Record allergies: allergies and their status; Checkout: the
  // visit and the history), so a fact still unknown leaves its button out; none at all while the patient (deceased?) is
  // unknown. A button that comes later changes the action set, which re-arms the dock's 500 ms tap guard.
  const dockFallback = dockTimedOut && Boolean(patient);
  // BUG-0090: once the row has answered for this patient it never goes back to the skeleton (a later change of the
  // action set only re-arms the dock's tap guard)
  if (dockReadyNow || dockFallback) {
    dockReadyFor.current = patientUuid;
  }
  const dockReady = dockReadyNow || dockFallback || dockReadyFor.current === patientUuid;
  const dockActions = dockItems.map((a, i) => (
    <Button
      key={a.key}
      variant={i === dockItems.length - 1 ? 'primary' : 'secondary'}
      onClick={a.onClick}
      data-testid={a.testId}
    >
      {a.label}
    </Button>
  ));

  return (
    <SummaryLoadPhaseContext.Provider value={loadPhase}>
    <AppShell
      // TASK-0036 #1: the bar says where you are; the name is in full in the card right below (no duplicate)
      title={t('patientSummary', 'Patient summary')}
      back={back}
      offlineBanner={<OfflineBanner savedAt={oldestSaved} />}
      dock={
        !dockReady && dockMayShow && !dockTimedOut ? (
          <ActionDock label={t('visitActions', 'Visit actions')} loading loadingLabel={t('loadingVisitActions', 'Loading visit actions…')} />
        ) : dockReady && dockActions.length ? (
          <ActionDock label={t('visitActions', 'Visit actions')}>{dockActions}</ActionDock>
        ) : undefined
      }
    >
      {/* BUG-0087: the identity card holds only what the patient read gives (name, sex · age · DOB · ID, deceased), so its
          height is final at first paint and the safety strip under it never moves. The lines that arrive later (visit,
          queue, episodes, inpatient stay, problems, guardian) are in the card under the safety strip. */}
      <PatientHeader
        patientUuid={patientUuid}
        patient={banner}
        isLoading={patientLoading}
        photoSrc={photo.data?.src}
        onAvatar={() => setIdentityOpen(true)}
      />
      {assistNote ? <Alert level="info" role="status" title={assistNote} onDismiss={() => setAssistNote(null)} /> : null}
      {sendingOn && queueEntries.data?.[0] ? (
        <LazyOpenSheet
          part={sendToPart}
          frame={(failed) => (
            <SendToFrame
              patientName={name || queueEntries.data![0].patient.name}
              onClose={() => {
                setSendingOn(false);
                setSendAssist(undefined);
              }}
              failed={failed}
            />
          )}
          props={{
          entry: { ...queueEntries.data[0], patient: { ...queueEntries.data[0].patient, name: name || queueEntries.data[0].patient.name } },
          onClose: () => {
            setSendingOn(false);
            setSendAssist(undefined);
          },
          assist: sendAssist,
          suggestUrgent: Object.values(vitals.data?.latest ?? {}).some(
            (o) =>
              o?.interpretationCode &&
              config.criticalInterpretationCodes.includes(o.interpretationCode) &&
              Boolean(visit.data?.started) &&
              Date.parse(o.effective ?? '') >= Date.parse(visit.data!.started!.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')),
          ),
          }}
        />
      ) : null}
      {/* TASK-0056 part 2: the dock's sheets load on first use (prefetched after step 3); a frame meanwhile */}
      <LazySheet
        part={addToQueuePart}
        frame={(failed) => (
          <AddToQueueFrame
            patientName={name}
            hasVisit={Boolean(visit.data)}
            shape={addToQueueShape(queues.data, visitStart.visitTypes.data?.length, config.queue?.defaultQueueUuid || undefined)}
            locationName={visitStart.locationName}
            onClose={() => {
              setQueueing(false);
              setQueueAssist(undefined);
            }}
            failed={failed}
          />
        )}
        props={{
          open: queueing,
          onClose: () => {
            setQueueing(false);
            setQueueAssist(undefined);
          },
          assist: queueAssist,
          patientName: name,
          queues,
          hasVisit: Boolean(visit.data),
          visitTypes: visitStart.visitTypes,
          defaultVisitTypeUuid: visitStart.defaultVisitTypeUuid,
          defaultQueueUuid: config.queue?.defaultQueueUuid || undefined,
          locationName: visitStart.locationName,
          waitingNames: config.queueStatus.waiting,
          online,
          onAdd: addPatientToQueue,
        }}
      />
      <LazySheet
        part={startVisitPart}
        frame={(failed) => <StartVisitFrame patientName={name} onClose={() => setStarting(false)} failed={failed} />}
        props={{
          open: starting,
          onClose: () => setStarting(false),
          patientName: name,
          online,
          locationName: visitStart.locationName,
          visitTypes: visitStart.visitTypes,
          defaultVisitTypeUuid: visitStart.defaultVisitTypeUuid,
          onStart: visitStart.onStart,
        }}
      />
      <LazySheet
        part={endVisitPart}
        frame={(failed) => <EndVisitFrame patientName={name} onClose={() => setEnding(false)} failed={failed} />}
        props={{
          open: ending,
          onClose: () => setEnding(false),
          visit: visit.data,
          patientName: name,
          online,
          onEnd: () =>
        atSpot({ what: t('leftEndVisit', 'End visit'), record: `/patient/${encodeURIComponent(patientUuid)}/visits` }, async (spot) => {
            const ending = visit.data!.uuid;
            await endVisit(ending);
            markRowSaved(rowKey.visit(ending));
            revalidate(patientUuid, ALLERGIES_STAY);
            spot.toast(t('visitEndedToast', 'Visit ended.'));
          }),
        }}
      />
      <SafetyStrip
        patientUuid={patientUuid}
        chartBasePath={chart}
        criticalCodes={config.criticalInterpretationCodes}
        allergies={allergies}
        criticalResults={criticalResults}
        criticalWindowHours={config.lab?.criticalWindowHours ?? 72}
        flags={flags}
        offlineSince={offlineStamp}
        newPatient={newPatient}
        allergyStatus={allergyStatus.data}
        allergyStatusLoading={allergyStatus.isLoading}
        allergyStatusFailed={Boolean(allergyStatus.error)}
        onRetryAllergyStatus={allergyStatus.retry}
        onAddAllergy={deceased || !show('allergy.add') ? undefined : () => setAddingAllergy(true)}
        acks={acks}
        keepFlagsRow={flagsRowKept.current === patientUuid}
      />
      {/* BUG-0087 / BUG-0092: everything under the strip, in slots shown top to bottom (useBelowStripSlots). A held slot
          is out of the layout (display: none, still mounted so its reads run); a shown one is display: contents (no box
          of its own, the screen's grid gap applies to each section as before). The first held slot has a one-line note
          of its own (a new element each time, so it appears rather than moves). Sheets in here are portals. */}
      <div className={summaryStyles.below} data-testid="summary-below" data-held={allShown ? undefined : 'true'} data-slots={slotsShown}>
      <SlotBox slot="meds" shown={slotShown('meds')} note={slotsShown === 0 ? t('loadingSummaryRest', 'Loading medicines, vitals and problems…') : undefined}>
      {/* BUG-0340: Medicines › Due in one tap, for dose recorders only */}
      {deceased ? null : <MedicinesDueEntry patientUuid={patientUuid} />}
      <MedicationsSection
        result={meds}
        patientUuid={patientUuid}
        chartBasePath={chart}
        savedAtStamp={offlineStamp}
        onStop={
          deceased || !show('medicine.stop')
            ? undefined
            : async (m, reason) => {
                // BUG-0260: the one stop flow (chart/use-stop-order.ts); FHIR MedicationRequest id = the drug order uuid
                await stopOrder(m.id, reason, t('medicineStopped', 'Medicine stopped.'));
              }
        }
        stopBlocked={!online ? t('offlineStop', 'Offline. Connect to stop an order.') : orderBlocked}
        onAdd={deceased || !show('medicine.add') ? undefined : () => navigate(`/patient/${encodeURIComponent(patientUuid)}/orders/new?kind=drug`)}
      />
      </SlotBox>
      <SlotBox slot="vitals" shown={slotShown('vitals')} note={slotsShown === 1 ? t('loadingSummaryVitals', 'Loading vitals and problems…') : undefined}>
      <VitalsSection
        // BUG-0050 #4: the patient (birth date) is needed for the adult BMI category on the tile
        patientUuid={patientUuid}
        result={vitals}
        criticalCodes={config.criticalInterpretationCodes}
        staleHours={config.staleVitalsHours}
        unitLabels={config.unitLabels ?? {}}
        onRecord={deceased || !show('vitals.record') ? undefined : goVitals}
        savedAtStamp={offlineStamp}
        onOpenHistory={(key) => navigate(`/patient/${patientUuid}/vitals/history${key ? `?vital=${key}` : ''}`)}
      />
      </SlotBox>
      <SlotBox slot="lists" shown={slotShown('lists')} note={slotsShown === 2 ? t('loadingSummaryLists', 'Loading results and problems…') : undefined}>
      {/* TASK-0038 #5: WHO centiles for children (nothing rendered for adults; tables from the knowledgebase) */}
      {/* TASK-0056 part 2: below the meds and vitals (never above the fold); code fetched for children only, from step 2 */}
      {growthApplies(patient as GrowthPatient | undefined) ? (
        loadPhase.secondary ? (
          <growthPart.Part
            props={{
              patientUuid,
              patient: patient as GrowthPatient | undefined,
              latest: vitals.data ? { weight: vitals.data.latest.weight, height: vitals.data.latest.height, bmi: vitals.data.latest.bmi } : undefined,
              unitLabels: config.unitLabels ?? {},
              onOpenChart: () => navigate(`/patient/${encodeURIComponent(patientUuid)}/vitals/history#amrs-growth`),
            }}
            loading={<GrowthFrame onOpenChart={() => navigate(`/patient/${encodeURIComponent(patientUuid)}/vitals/history#amrs-growth`)} />}
            failed={(retry) => <GrowthFrame onOpenChart={() => navigate(`/patient/${encodeURIComponent(patientUuid)}/vitals/history#amrs-growth`)} onRetry={retry} />}
          />
        ) : (
          <GrowthFrame onOpenChart={() => navigate(`/patient/${encodeURIComponent(patientUuid)}/vitals/history#amrs-growth`)} />
        )
      ) : null}
      {/* TASK-0036 #4: labs at 0 taps (same request as the safety strip's critical results) */}
      <LatestLabsSection
        patientUuid={patientUuid}
        criticalCodes={config.criticalInterpretationCodes}
        lookback={config.criticalResultsLookbackCount}
        savedAtStamp={offlineStamp}
        onAll={() => navigate(`/patient/${encodeURIComponent(patientUuid)}/results`)}
        // TASK-0067: "Order a test" only for a persona that may order tests (not the pharmacist)
        onOrderLab={deceased || !show('order.new') || !orderTypeAllowed(policy, 'lab') ? undefined : () => navigate(`/patient/${encodeURIComponent(patientUuid)}/orders/new`)}
      />
      <ConditionsSection
        result={conditions}
        patientUuid={patientUuid}
        chartBasePath={chart}
        savedAtStamp={offlineStamp}
        onAdd={deceased || !show('diagnosis.add') ? undefined : () => setAddingDiagnoses(true)}
      />
      </SlotBox>
      <SlotBox slot="rest" shown={slotShown('rest')} note={slotsShown === 3 ? t('loadingSummaryMore', 'Loading visit details and the rest of the summary…') : undefined}>
      {/* BUG-0087: visit, queue, episodes, stay, problems and guardian lines. Round 3: after the first sections (medicines,
          vitals, labs, problems), so a line that arrives late pushes only what is below it. Empty = not shown (CSS :empty). */}
      <div className={headerStyles.contextCard} data-testid="summary-context">
        {visit.data || openEpisodes.length || queueEntries.data?.length ? (
          <div className={headerStyles.contextBadges}>
            {visit.data ? (
              <AlertBadge level="info">
                {t('visitStarted', '{{type}} · started {{when}}', { type: visit.data.type, when: formatClinicalDateTime(visit.data.started, t) })}
              </AlertBadge>
            ) : null}
            {/* BUG-0017: one badge per open episode, so a second open one (made elsewhere) is never hidden */}
            {openEpisodes.map((e) => (
              <EpisodeBadge key={e.uuid} episode={e} />
            ))}
            {(queueEntries.data ?? []).map((q) => (
              <AlertBadge key={q.uuid} level="neutral">
                {t('inQueueBadge', '{{status}} · {{queue}}', { status: q.status, queue: q.queue ?? '' })}
              </AlertBadge>
            ))}
          </div>
        ) : null}
        {stay.data ? (
          <InpatientHeaderLine
            stay={stay.data}
            bed={stayBed}
            onOpen={() => navigate(`/ward/${encodeURIComponent(stay.data!.wardUuid ?? '')}?patient=${encodeURIComponent(patientUuid)}`)}
          />
        ) : null}
        {/* TASK-0041 #4: the problem list first (and programs, #10); tap = Problems / Programs */}
        {conditions.data?.active.length || headerPrograms.length ? (
          <ProblemsHeaderLine
            conditions={conditions.data}
            programs={headerPrograms}
            onOpenProblems={() => navigate(`/patient/${encodeURIComponent(patientUuid)}/problems`)}
            onOpenPrograms={() => navigate(`/patient/${encodeURIComponent(patientUuid)}/programs`)}
          />
        ) : null}
        {/* TASK-0044 #9: a child's parent / guardian at the top (under 18 y only) */}
        <GuardianHeaderLine
          patientUuid={patientUuid}
          birthDate={banner?.birthDate}
          onOpenPerson={(uuid) => navigate(`/patient/${encodeURIComponent(uuid)}/summary`)}
          onLink={() => navigate({ hash: 'family' })}
        />
      </div>
      {/* TASK-0042 #15: below-the-fold reads start when this marker is within about one screen */}
      <div ref={laterRef} aria-hidden="true" data-testid="summary-later-marker" />
      {pc?.episodeProgramUuid ? (
        // TASK-0036 #12: open episodes first, past ones collapsed; tap = that episode's notes
        <EpisodesSection
          episodes={episodes}
          groups={episodes.data && encounters.data ? groupByEpisode(encounters.data, episodes.data, episodeLinks.data ?? []) : undefined}
          onOpen={(e) => navigate(`/patient/${encodeURIComponent(patientUuid)}/notes?episode=${encodeURIComponent(e.uuid)}`)}
          onStart={
            !deceased && show('episode.start')
              ? () => {
                  setEpisodePreset(undefined);
                  setEpisodeOpen(true);
                }
              : undefined
          }
          onManage={() => {
            setEpisodePreset(undefined);
            setEpisodeOpen(true);
          }}
        />
      ) : null}
      <CarePlanCard patientUuid={patientUuid} online={online} deceased={deceased} aiFacts={aiFacts} careTeam={pc?.pcpRelationshipTypeUuid ? careTeam : undefined} split near={near && loadPhase.later} />
      {/* TASK-0072: this patient's consults (below the fold; nothing at all until the consult module answers) */}
      {near && loadPhase.later ? <SummaryConsults patientUuid={patientUuid} deceased={deceased} /> : null}
      {openSheet ? (
        // TASK-0051: while the sheet's code (fallback) or the active visit (below) is on the way, a sheet-shaped
        // skeleton in the same place and size, busy + "Loading visit summary"; the real sheet replaces it in place
        <Suspense fallback={<SummarySheetSkeleton open={openSheet} patientName={name} canAdmitNow={show('ward.admit')} onClose={closeSheet} />}>
          {openSheet === 'admit' ? (
            <AdmitSheet
              onShown={() => setSheetMountedFor(sheetKey)}
              routed
              open
              onClose={closeSheet}
              patientUuid={patientUuid}
              patientName={name}
              visitUuid={visit.data?.uuid}
              hasVisit={visit.data === undefined ? undefined : Boolean(visit.data)}
              stay={stay.data}
              online={online}
              canAdmitNow={show('ward.admit')}
            />
          ) : visit.data ? (
            <VisitSummarySheet
              onShown={() => setSheetMountedFor(sheetKey)}
              open
              routed
              onClose={closeSheet}
              patientUuid={patientUuid}
              patient={banner}
              visitUuid={visit.data.uuid}
              discharge={
                openSheet === 'discharge-summary'
                  ? { admitted: formatDisplayDate(stay.data?.admitted ?? stay.data?.since ?? visit.data.started), discharged: formatDisplayDate(new Date().toISOString()) }
                  : undefined
              }
            />
          ) : visit.data === undefined && (!visit.error || visitRetrying) ? (
            <SummarySheetSkeleton open={openSheet} patientName={name} onClose={closeSheet} />
          ) : visit.data === undefined && visit.error ? (
            // TASK-0051 part 2: the active visit did not load: say so in the same frame, with Try again
            <SummarySheetSkeleton
              open={openSheet}
              patientName={name}
              onClose={closeSheet}
              onRetry={() => {
                setVisitRetrying(true);
                visit.retry?.();
              }}
            />
          ) : null}
        </Suspense>
      ) : null}
      <ImmunizationsSection
        result={immunizations}
        patientUuid={patientUuid}
        chartBasePath={chart}
        savedAtStamp={offlineStamp}
        onAdd={deceased || !show('immunization.add') ? undefined : () => setAddingImmunization(true)}
      />
      <NotesTimelineSection
        result={notes}
        shown={editing?.notesShown ?? 5}
        savedAtStamp={offlineStamp}
        onAll={() => navigate(`/patient/${encodeURIComponent(patientUuid)}/notes`)}
        onWrite={deceased || !show('note.write') ? undefined : () => navigate(`/patient/${encodeURIComponent(patientUuid)}/notes/new`)}
      />
      <AllergySheet
        open={addingAllergy}
        onClose={() => setAddingAllergy(false)}
        online={online}
        existing={allergies.data ?? []}
        pendingUuid={allergyUuid}
        allergens={allergenOptions}
        reactions={reactionOptions}
        onSave={(d) =>
        atSpot({ what: t('leftAllergy', 'Allergy'), record: `/patient/${encodeURIComponent(patientUuid)}/allergies`, typed: [d.allergen?.display ?? d.freeText, ...d.reactions.map((x) => x.display), d.otherReaction, d.severity, d.comment].filter(Boolean).join(', ') }, async (spot) => {
          const edited = allergyIds.editedSinceFirstTry(buildAllergyPayload(d, editing));
          const res = await saveOnceAndRenew(renewAllergy, {
            uuid: allergyUuid,
            post: () => saveAllergy(patientUuid, buildAllergyPayload(d, editing, allergyUuid)),
            verify: verifyAllergy(patientUuid),
            sameRecord: ownedBy(patientUuid),
          });
          if (res.outcome === 'already-saved') {
            allergyWasSaved(patientUuid, allergyUuid, edited ? undefined : d); // BUG-0445: known at once; after an edit only "still loading"
          }
          revalidate(patientUuid);
          // the allergy strip shows the saved record (after "the first version was saved": what is on the server)
          outcome.on(spot).announce(res.outcome, edited, t('allergySaved', 'Allergy saved.'));
        })}
      />
      {assistBooking ? (
        <LazyOpenSheet
          part={bookPart}
          frame={(failed) => <BookFrame patientName={name} onClose={() => setAssistBooking(null)} failed={failed} />}
          props={{
            patientUuid,
            patientName: name,
            initialDate: assistBooking.date,
            initialTime: assistBooking.time,
            onClose: () => setAssistBooking(null),
          }}
        />
      ) : null}
      <ImmunizationSheet
        open={addingImmunization}
        onClose={() => setAddingImmunization(false)}
        online={online}
        hasVisit={visit.data === undefined ? undefined : Boolean(visit.data)}
        hasProvider={Boolean(providerUuid)}
        vaccines={vaccineOptions}
        history={immunizations.data ?? []}
        onSave={(d) =>
        atSpot({ what: t('leftImmunization', 'Immunization'), record: `/patient/${encodeURIComponent(patientUuid)}/immunizations` }, async (spot) => {
          // TASK-0052: FHIR Immunization cannot take a client id: after a lost reply, look before resending
          const body = buildImmunizationPayload({ patientUuid, visitUuid: visit.data!.uuid, locationUuid: session?.sessionLocation?.uuid, providerUuid, draft: d });
          const res = await immunizationLook.run({ post: () => saveImmunization(body), lookup: (since) => findSavedImmunization(body, since) }, immunizationKey(body));
          revalidate(patientUuid, ALLERGIES_STAY);
          outcome.on(spot).announce(res.outcome, false, t('immunizationSaved', 'Immunization saved.'));
        })}
      />
      <DiagnosesSheet
        open={addingDiagnoses}
        onClose={() => setAddingDiagnoses(false)}
        online={online}
        existingNames={(conditions.data?.active ?? []).map((c) => c.name)}
        useSearch={useSearchDiagnoses}
        onSave={(items) =>
        atSpot({ what: t('leftDiagnoses', 'Diagnoses'), record: `/patient/${encodeURIComponent(patientUuid)}/problems`, typed: items.map((x) => x.concept?.display ?? x.freeText ?? '').join('\n') }, async (spot) => {
          const res = await addConditions(patientUuid, items, { recorderProviderUuid: providerUuid });
          if (res.saved.length) {
            revalidate(patientUuid, ALLERGIES_STAY);
            // S4 copy (VERIFY14): a retry whose first try had reached the server says so (copy guide §3.1)
            outcome.on(spot).announce(
              conditionsOutcome(res),
              false,
              res.saved.length === 1 ? t('diagnosisSaved', 'Diagnosis saved.') : t('diagnosesSaved', '{{count}} diagnoses saved.', { defaultValue_one: '{{count}} diagnosis saved.', count: res.saved.length }),
            );
          }
          if (!spot.here() && res.failed.length) {
            throw res.failed[0].error; // BUG-0450: the list that would name them is gone
          }
          return res;
        })}
      />
      <AttachmentsSection patientUuid={patientUuid} visitUuid={visit.data?.uuid} online={online} deceased={deceased} savedAtStamp={offlineStamp} />
      <FamilySection patientUuid={patientUuid} patientName={name} online={online} birthDate={banner?.birthDate} />
      <ContactSection patientUuid={patientUuid} online={online} deceased={deceased} savedAtStamp={offlineStamp} />
      {/* TASK-0029: no desktop link here; the only way to the desktop is the top-right menu "Full system". */}
      <IdentitySheet
        open={identityOpen}
        onClose={() => setIdentityOpen(false)}
        patientUuid={patientUuid}
        name={name}
        meta={banner ? patientMeta(banner, t) : ''}
        photo={photo}
        contact={contact}
        pcp={pc?.pcpRelationshipTypeUuid ? pcp : undefined}
        online={online}
        rules={{ maxBytes: Math.round((pc?.photoMaxMb ?? 5) * 1048576), mimeTypes: ['image/jpeg', 'image/png'] }}
        canPhoto={!deceased && show('patient.photo')}
        canEditName={show('patient.edit')}
        canEditContact={!deceased && show('contact.edit')}
        canEditPcp={!deceased && show('pcp.edit')}
        onSavePhoto={(file) =>
        atSpot({ what: t('leftPhoto', 'Photo'), record: `/patient/${encodeURIComponent(patientUuid)}/summary` }, async (spot) => {
          const small = await shrinkImage(file, pc?.photoMaxPx ?? 1024);
          if (small.size > Math.round((pc?.photoMaxMb ?? 5) * 1048576)) {
            throw new Error('photo-too-big');
          }
          const edited = photoIds.editedSinceFirstTry({ size: small.size, type: small.type, name: (file as { name?: string }).name });
          const res = await saveOnceAndRenew(renewPhoto, {
            uuid: photoUuid,
            post: () => uploadPatientPhoto({ patientUuid, conceptUuid: pc!.photoConceptUuid, file: small, uuid: photoUuid }),
            verify: verifyObs,
            sameRecord: ownedBy(patientUuid),
          });
          revalidate(patientUuid, ALLERGIES_STAY);
          outcome.on(spot).announce(res.outcome, edited, t('photoSaved', 'Photo saved.'));
        })}
        onEditName={() => navigate(`/patient/${encodeURIComponent(patientUuid)}/edit`)}
        onEditContact={() => {
          setIdentityOpen(false);
          setContactOpen(true);
        }}
        onEditPcp={() => {
          setIdentityOpen(false);
          setPcpOpen(true);
        }}
      />
      <ContactEditSheet open={contactOpen} onClose={() => setContactOpen(false)} contact={contact.data} online={online} onSave={saveContactDetails} />
      {pcpOpen ? (
        <CareRoleSheet
          open={pcpOpen}
          onClose={() => setPcpOpen(false)}
          role="pcp"
          current={careTeam.data?.pcp?.person.name}
          online={online}
          useSearch={searchProviders}
          // BUG-0223: "Add an outside doctor" only for a session that may create a person (Add People)
          onCreatePerson={personAddAllowed(session?.user as SessionUserLike | undefined) ? (input, uuid) => createPersonOnce(input, config.patientDetails?.phoneAttributeTypeUuid, uuid) : undefined}
          onSave={(p, uuid) =>
        atSpot({ what: t('leftCareTeam', 'Care team'), record: `/patient/${encodeURIComponent(patientUuid)}/summary`, typed: p.name }, async (spot) => {
            const res = await setCareTeamLinkOnce({ patientUuid, personUuid: p.personUuid, typeUuid: pc!.pcpRelationshipTypeUuid, replace: careTeam.data?.pcp?.uuid, startDate: todayIso(), uuid });
            revalidate(patientUuid, ALLERGIES_STAY);
            outcome.on(spot).announce(res.outcome, false, t('careTeamSaved', 'Saved.'));
          })}
        />
      ) : null}
      {pc?.episodeProgramUuid ? (
        <EpisodeSheet
          open={episodeOpen}
          onClose={() => {
            setEpisodeOpen(false);
            setEpisodePreset(undefined);
          }}
          preset={episodePreset}
          pendingUuid={episodeUuid}
          episodes={episodes}
          groups={episodes.data && encounters.data ? groupByEpisode(encounters.data, episodes.data, episodeLinks.data ?? []) : undefined}
          online={online}
          canStart={!deceased && show('episode.start')}
          canEnd={show('episode.end')}
          onStart={({ date, title, replacing }) =>
        atSpot({ what: t('leftEpisodeStart', 'Start episode of care'), record: `/patient/${encodeURIComponent(patientUuid)}/summary`, typed: title }, async (spot) => {
            // BUG-0017: re-read the open episodes right before the write; refuse (nothing written) if they changed
            // TASK-0052: the episode's client uuid; a retry after a lost reply finds it (open, ours) instead of refusing
            let res: { outcome: 'saved' | 'already-saved' };
            try {
              res = await renewAfter(renewEpisode, startEpisodeChecked({ patientUuid, cfg: pc, date, title, replacing, locationUuid: session?.sessionLocation?.uuid, uuid: episodeUuid }));
            } catch (e) {
              revalidate(patientUuid, ALLERGIES_STAY);
              throw e;
            }
            revalidate(patientUuid, ALLERGIES_STAY);
            outcome.on(spot).announce(res.outcome, false, t('episodeStarted', 'Episode of care started.'));
          })}
          onChangeStart={(e, date) =>
        atSpot({ what: t('leftEpisodeDate', 'Episode start date'), record: `/patient/${encodeURIComponent(patientUuid)}/summary` }, async (spot) => {
            await changeEpisodeStart(e.uuid, date);
            revalidate(patientUuid, ALLERGIES_STAY);
            spot.toast(t('episodeDateSaved', 'Start date saved.'));
          })}
          onEnd={(e, date) =>
        atSpot({ what: t('leftEpisodeEnd', 'End episode of care'), record: `/patient/${encodeURIComponent(patientUuid)}/summary` }, async (spot) => {
            await endEnrollment(e.uuid, date);
            revalidate(patientUuid, ALLERGIES_STAY);
          })}
        />
      ) : null}
      </SlotBox>
      </div>
    </AppShell>
    </SummaryLoadPhaseContext.Provider>
  );
}
