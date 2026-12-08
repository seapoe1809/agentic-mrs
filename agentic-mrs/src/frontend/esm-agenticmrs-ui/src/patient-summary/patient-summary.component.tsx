/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useLocation, useNavigate } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { usePatient, useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import { AddToQueueSheet, useAddToQueue } from '../queue/queue.component';
import { usePatientQueueEntries, useQueues } from '../resources/queue.resource';
import OfflineBanner from '../components/offline-banner.component';
import { type BannerPatient, displayIdentifier, displayName } from '../components/patient-banner-compact.component';
import { Button } from '../kit/primitives.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import {
  useActiveMedications,
  useActiveVisit,
  useAllergies,
  useConditions,
  useCriticalResults,
  useLatestVitals,
  usePatientFlags,
} from '../resources/patient-summary.resource';
import { rememberPatient } from '../resources/patients.resource';
import { httpStatus } from '../utils/errors';
import PatientHeader, { patientMeta } from '../screens/patient-header.component';
import ConditionsSection from './conditions-section.component';
import ContactSection from './contact-section.component';
import MedicationsSection from './medications-section.component';
import SafetyStrip from './safety-strip.component';
import VitalsSection from './vitals-section.component';
import { EndVisitSheet, StartVisitSheet, useVisitStart } from '../components/visit-sheets.component';
import { endVisit, useRefreshVisits } from '../resources/visit.resource';
import { showToast } from '../kit/overlays.component';
import { useRevalidatePatient } from '../resources/revalidate';
import { addConditions, useDiagnosisSearch } from '../resources/conditions.resource';
import { buildAllergyPayload, saveAllergy, useAllergenOptions, useAllergyStatus, useReactionOptions } from '../resources/allergies.resource';
import { buildImmunizationPayload, saveImmunization, useImmunizations, useVaccineOptions } from '../resources/immunizations.resource';
import { useVisitNotes } from '../resources/notes.resource';
import { discontinueOrder } from '../resources/orders.resource';
import { useOrderBlocker } from '../chart/chart-lists.component';
import AllergySheet from './allergy-sheet.component';
import DiagnosesSheet from './diagnoses-sheet.component';
import ImmunizationsSection, { ImmunizationSheet } from './immunizations-section.component';
import NotesTimelineSection from './notes-timeline-section.component';
import AttachmentsSection from './attachments-section.component';
import { useShowButton } from '../shell/buttons';
// TASK-0029: photo + identity, care plan, family, episodes of care
import { usePatientPhoto, uploadPatientPhoto } from '../resources/patient-photo.resource';
import { createPerson, setCareTeamLink, useCareTeam, useProviderSearch } from '../resources/relationships.resource';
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
import LatestLabsSection from './latest-labs-section.component';
import { useAssistantDraftEvent } from '../assistant/use-assistant-draft';

/**
 * TASK-0036 #13: the patient menu opens summary-only sections by anchor (`summary#immunizations` -> `amrs-immunizations`).
 * Sections render after their data loads, so look again for up to ~3 s.
 */
export function useScrollToSectionHash(hash: string) {
  useEffect(() => {
    const key = decodeURIComponent(hash.replace(/^#/, ''));
    if (!/^[a-z-]+$/.test(key)) {
      return;
    }
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const go = () => {
      const el = document.getElementById(`amrs-${key}`);
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'start' });
        return;
      }
      if (++tries < 30) {
        timer = setTimeout(go, 100);
      }
    };
    go();
    return () => timer && clearTimeout(timer);
  }, [hash]);
}

/**
 * Mobile patient summary (TASK-0011 screen 4, docs/design/screens/patient-summary.md). Read-only: who
 * this is, what could hurt them, what is going on now. 0 taps to see safety info, medicines and vitals.
 */
export default function PatientSummary({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const show = useShowButton();
  const online = useOnline();
  const navigate = useNavigate();
  const location = useLocation();
  useScrollToSectionHash(location.hash);
  const { patient, isLoading: patientLoading, error: patientError } = usePatient(patientUuid);

  // Safety first: these three are independent requests so nothing slower can hide them.
  const allergies = useAllergies(patientUuid);
  const criticalResults = useCriticalResults(
    patientUuid,
    config.criticalInterpretationCodes,
    config.criticalResultsLookbackCount,
    config.lab?.criticalWindowHours ?? 72,
  );
  const flags = usePatientFlags(patientUuid);
  const meds = useActiveMedications(patientUuid, config.highAlertMedicationConceptUuids, config.paging?.listMaxPages);
  const vitals = useLatestVitals(patientUuid, config.vitals);
  const conditions = useConditions(patientUuid);
  const visit = useActiveVisit(patientUuid);
  const visitStart = useVisitStart(patientUuid);
  const refreshVisits = useRefreshVisits();
  const [starting, setStarting] = useState(false);
  const [ending, setEnding] = useState(false);
  const [queueing, setQueueing] = useState(false);
  const session = useSession();
  const queueEntries = usePatientQueueEntries(patientUuid);
  const queues = useQueues(session?.sessionLocation?.uuid);
  const addPatientToQueue = useAddToQueue(patientUuid, visit.data?.uuid);

  // TASK-0022: summary editing. Option lists load only while their sheet is open; every write is one Save tap,
  // followed by a provider-bound revalidation (BUG-0001) so the summary shows the change at once.
  const editing = config.summaryEditing;
  const [addingAllergy, setAddingAllergy] = useState(false);
  const [addingImmunization, setAddingImmunization] = useState(false);
  const [addingDiagnoses, setAddingDiagnoses] = useState(false);
  const allergyStatus = useAllergyStatus(patientUuid);
  const allergenOptions = useAllergenOptions(editing, addingAllergy);
  const reactionOptions = useReactionOptions(editing, addingAllergy);
  const immunizations = useImmunizations(patientUuid);
  const vaccineOptions = useVaccineOptions(editing?.vaccinesConceptReference, addingImmunization);
  const notes = useVisitNotes(patientUuid, config.visitNote);
  const revalidate = useRevalidatePatient();
  const providerUuid = session?.currentProvider?.uuid;
  const orderBlocked = useOrderBlocker(visit.data === undefined ? undefined : (visit.data?.uuid ?? null), providerUuid);
  const useSearchDiagnoses = (q: string) => useDiagnosisSearch(q, editing?.diagnosisConceptClassUuid);

  // TASK-0029: avatar -> photo + identity; care team (PCP, proxy, specialists); episodes of care.
  const pc = config.patientChart;
  const photo = usePatientPhoto(patientUuid, pc?.photoConceptUuid);
  const { contact, onSave: saveContactDetails } = usePatientContact(patientUuid);
  const careTeam = useCareTeam(patientUuid, { pcp: pc?.pcpRelationshipTypeUuid, proxy: pc?.proxyRelationshipTypeUuid, specialist: pc?.specialistRelationshipTypeUuid });
  const episodes = useEpisodes(patientUuid, pc ?? {});
  const episodeLinks = useEpisodeLinks(patientUuid, pc ?? {});
  const encounters = useRecentEncounters(patientUuid, pc?.cliniciansSeenEncounters ?? 50);
  const [identityOpen, setIdentityOpen] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const [pcpOpen, setPcpOpen] = useState(false);
  const [episodeOpen, setEpisodeOpen] = useState(false);
  const openEpisodes = (episodes.data ?? []).filter((e) => e.open);
  const openEpisode = openEpisodes[0];
  const pcp = { ...careTeam, data: careTeam.data === undefined ? undefined : careTeam.data.pcp ? { name: careTeam.data.pcp.person.name } : null };

  // TASK-0037: the chart assistant's review step for this screen (start / end visit, add to queue, start / end episode)
  // opens the matching sheet once the facts it depends on have loaded. The sheet's own confirm tap is the only write;
  // when the step cannot apply (already in a visit, no open episode, no access) an inline note says why.
  const assistantEv = useAssistantDraftEvent();
  const handledDraft = useRef(0);
  const [episodePreset, setEpisodePreset] = useState<{ action: 'start' | 'end'; name?: string } | undefined>();
  const [assistNote, setAssistNote] = useState<string | null>(null);
  useEffect(() => {
    if (!assistantEv || handledDraft.current === assistantEv.seq) {
      return;
    }
    const { sheet, episode } = assistantEv.draft;
    const b = patient as BannerPatient | undefined;
    if (!sheet && !episode) {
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
        setQueueing(true);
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

  return (
    <AppShell
      // TASK-0036 #1: the bar says where you are; the name is in full in the card right below (no duplicate)
      title={t('patientSummary', 'Patient summary')}
      back={back}
      offlineBanner={<OfflineBanner savedAt={oldestSaved} />}
    >
      <PatientHeader
        patientUuid={patientUuid}
        patient={banner}
        isLoading={patientLoading}
        visit={visit.data}
        photoSrc={photo.data?.src}
        onAvatar={() => setIdentityOpen(true)}
        visitAction={
          <>
            {show('queue.add') && queueEntries.data && queueEntries.data.length === 0 && visit.data !== undefined && !deceased ? (
              <Button variant="moss" size="sm" onClick={() => setQueueing(true)}>
                {t('addToQueue', 'Add to queue')}
              </Button>
            ) : null}
            {visit.data ? (
              show('visit.end') ? (
              <Button variant="ghost" size="sm" onClick={() => setEnding(true)}>
                {t('endVisit', 'End visit')}
              </Button>
              ) : null
            ) : visit.data === null && !deceased && show('visit.start') ? (
              <Button variant="moss" size="sm" onClick={() => setStarting(true)}>
                {t('startVisit', 'Start visit')}
              </Button>
            ) : null}
            {/* TASK-0036 #12: Start / Manage episode moved to the "Episodes of care" section; the header keeps the badge */}
          </>
        }
      >
        {/* BUG-0017: one badge per open episode, so a second open one (made elsewhere) is never hidden */}
        {openEpisodes.map((e) => (
          <EpisodeBadge key={e.uuid} episode={e} />
        ))}
        {(queueEntries.data ?? []).map((q) => (
          <AlertBadge key={q.uuid} level="neutral">
            {t('inQueueBadge', '{{status}} · {{queue}}', { status: q.status, queue: q.queue ?? '' })}
          </AlertBadge>
        ))}
      </PatientHeader>
      {assistNote ? <Alert level="info" role="status" title={assistNote} onDismiss={() => setAssistNote(null)} /> : null}
      <AddToQueueSheet
        open={queueing}
        onClose={() => setQueueing(false)}
        patientName={name}
        queues={queues}
        hasVisit={Boolean(visit.data)}
        visitTypes={visitStart.visitTypes}
        defaultVisitTypeUuid={visitStart.defaultVisitTypeUuid}
        defaultQueueUuid={config.queue?.defaultQueueUuid || undefined}
        locationName={visitStart.locationName}
        waitingNames={config.queueStatus.waiting}
        online={online}
        onAdd={addPatientToQueue}
      />
      <StartVisitSheet
        open={starting}
        onClose={() => setStarting(false)}
        patientName={name}
        online={online}
        locationName={visitStart.locationName}
        visitTypes={visitStart.visitTypes}
        defaultVisitTypeUuid={visitStart.defaultVisitTypeUuid}
        onStart={visitStart.onStart}
      />
      <EndVisitSheet
        open={ending}
        onClose={() => setEnding(false)}
        visit={visit.data}
        patientName={name}
        online={online}
        onEnd={async () => {
          await endVisit(visit.data!.uuid);
          await refreshVisits(patientUuid);
          showToast(t('visitEndedToast', 'Visit ended.'));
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
        onAddAllergy={deceased || !show('allergy.add') ? undefined : () => setAddingAllergy(true)}
      />
      <MedicationsSection
        result={meds}
        patientUuid={patientUuid}
        chartBasePath={chart}
        savedAtStamp={offlineStamp}
        onStop={
          deceased || !show('medicine.stop')
            ? undefined
            : async (m, reason) => {
                await discontinueOrder(
                  { patientUuid, visitUuid: visit.data!.uuid, providerUuid: providerUuid!, locationUuid: session?.sessionLocation?.uuid, cfg: config.orders },
                  m.id, // FHIR MedicationRequest id = the drug order uuid
                  reason,
                );
                await revalidate(patientUuid);
                showToast(t('medicineStopped', 'Medicine stopped.'));
              }
        }
        stopBlocked={!online ? t('offlineStop', 'Offline. Connect to stop an order.') : orderBlocked}
        onAdd={deceased || !show('medicine.add') ? undefined : () => navigate(`/patient/${encodeURIComponent(patientUuid)}/orders/new?kind=drug`)}
      />
      <VitalsSection
        result={vitals}
        criticalCodes={config.criticalInterpretationCodes}
        staleHours={config.staleVitalsHours}
        unitLabels={config.unitLabels ?? {}}
        onRecord={deceased || !show('vitals.record') ? undefined : goVitals}
        savedAtStamp={offlineStamp}
        onOpenHistory={(key) => navigate(`/patient/${patientUuid}/vitals/history${key ? `?vital=${key}` : ''}`)}
      />
      {/* TASK-0036 #4: labs at 0 taps (same request as the safety strip's critical results) */}
      <LatestLabsSection
        patientUuid={patientUuid}
        criticalCodes={config.criticalInterpretationCodes}
        lookback={config.criticalResultsLookbackCount}
        savedAtStamp={offlineStamp}
        onAll={() => navigate(`/patient/${encodeURIComponent(patientUuid)}/results`)}
        onOrderLab={deceased || !show('order.new') ? undefined : () => navigate(`/patient/${encodeURIComponent(patientUuid)}/orders/new`)}
      />
      <ConditionsSection
        result={conditions}
        patientUuid={patientUuid}
        chartBasePath={chart}
        savedAtStamp={offlineStamp}
        onAdd={deceased || !show('diagnosis.add') ? undefined : () => setAddingDiagnoses(true)}
      />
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
      <CarePlanCard patientUuid={patientUuid} online={online} deceased={deceased} aiFacts={aiFacts} careTeam={pc?.pcpRelationshipTypeUuid ? careTeam : undefined} split />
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
        allergens={allergenOptions}
        reactions={reactionOptions}
        onSave={async (d) => {
          await saveAllergy(patientUuid, buildAllergyPayload(d, editing));
          await revalidate(patientUuid);
          showToast(t('allergySaved', 'Allergy saved.'));
        }}
      />
      <ImmunizationSheet
        open={addingImmunization}
        onClose={() => setAddingImmunization(false)}
        online={online}
        hasVisit={visit.data === undefined ? undefined : Boolean(visit.data)}
        vaccines={vaccineOptions}
        history={immunizations.data ?? []}
        onSave={async (d) => {
          await saveImmunization(
            buildImmunizationPayload({ patientUuid, visitUuid: visit.data!.uuid, locationUuid: session?.sessionLocation?.uuid, providerUuid, draft: d }),
          );
          await revalidate(patientUuid);
          showToast(t('immunizationSaved', 'Immunization saved.'));
        }}
      />
      <DiagnosesSheet
        open={addingDiagnoses}
        onClose={() => setAddingDiagnoses(false)}
        online={online}
        existingNames={(conditions.data?.active ?? []).map((c) => c.name)}
        useSearch={useSearchDiagnoses}
        onSave={async (items) => {
          const res = await addConditions(patientUuid, items, { recorderProviderUuid: providerUuid });
          if (res.saved.length) {
            await revalidate(patientUuid);
            showToast(
              res.saved.length === 1 ? t('diagnosisSaved', 'Diagnosis saved.') : t('diagnosesSaved', '{{count}} diagnoses saved.', { count: res.saved.length }),
            );
          }
          return res;
        }}
      />
      <AttachmentsSection patientUuid={patientUuid} visitUuid={visit.data?.uuid} online={online} deceased={deceased} savedAtStamp={offlineStamp} />
      <FamilySection patientUuid={patientUuid} patientName={name} online={online} />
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
        onSavePhoto={async (file) => {
          const small = await shrinkImage(file, pc?.photoMaxPx ?? 1024);
          if (small.size > Math.round((pc?.photoMaxMb ?? 5) * 1048576)) {
            throw new Error('photo-too-big');
          }
          await uploadPatientPhoto({ patientUuid, conceptUuid: pc!.photoConceptUuid, file: small });
          await revalidate(patientUuid);
          showToast(t('photoSaved', 'Photo saved.'));
        }}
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
          onCreatePerson={(input) => createPerson(input, config.patientDetails?.phoneAttributeTypeUuid)}
          onSave={async (p) => {
            await setCareTeamLink({ patientUuid, personUuid: p.personUuid, typeUuid: pc!.pcpRelationshipTypeUuid, replace: careTeam.data?.pcp?.uuid, startDate: todayIso() });
            await revalidate(patientUuid);
            showToast(t('careTeamSaved', 'Saved.'));
          }}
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
          episodes={episodes}
          groups={episodes.data && encounters.data ? groupByEpisode(encounters.data, episodes.data, episodeLinks.data ?? []) : undefined}
          online={online}
          canStart={!deceased && show('episode.start')}
          canEnd={show('episode.end')}
          onStart={async ({ date, title, replacing }) => {
            // BUG-0017: re-read the open episodes right before the write; refuse (nothing written) if they changed
            try {
              await startEpisodeChecked({ patientUuid, cfg: pc, date, title, replacing, locationUuid: session?.sessionLocation?.uuid });
            } catch (e) {
              await revalidate(patientUuid);
              throw e;
            }
            await revalidate(patientUuid);
            showToast(t('episodeStarted', 'Episode of care started.'));
          }}
          onChangeStart={async (e, date) => {
            await changeEpisodeStart(e.uuid, date);
            await revalidate(patientUuid);
            showToast(t('episodeDateSaved', 'Start date saved.'));
          }}
          onEnd={async (e, date) => {
            await endEnrollment(e.uuid, date);
            await revalidate(patientUuid);
          }}
        />
      ) : null}
    </AppShell>
  );
}
