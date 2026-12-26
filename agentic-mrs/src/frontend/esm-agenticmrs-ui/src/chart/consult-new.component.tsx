/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useCallback, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { LeaveButton } from '../components/leave-button.component';
import { NotConfirmed } from '../components/not-confirmed.component';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { isNotConfirmed } from '../utils/settle';
import { useTranslation } from '../utils/i18n';
import { usePatient } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert } from '../components/alert.component';
import BottomActionBar from '../components/bottom-action-bar.component';
import { ChipChoices } from '../components/chip-pick.component';
import { SectionError } from '../components/section.component';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { ChoiceListSkeleton, Segmented, SkeletonList, TextAreaField } from '../kit/collections.component';
import { Combobox } from '../kit/combobox.component';
import { Sheet, showToast } from '../kit/overlays.component';
import AppShell from '../shell/app-shell.component';
import PatientHeader from '../screens/patient-header.component';
import { useOnline } from '../hooks/useOnline';
import { exitForm, useLeaveGuard } from '../hooks/useLeaveGuard';
import { useClientUuid } from '../hooks/useClientUuid';
import { httpStatus } from '../utils/errors';
import { isNotSaved, isSaveConflict, saveOnceAndRenew } from '../utils/client-uuid';
import { type ActiveVisit, useActiveVisit } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { keyMentions, useRevalidate } from '../resources/revalidate';
import { COSIGNER_MIN_CHARS, type Cosigner, useCosignerSearch } from '../resources/pending-order.resource';
import { useCosignerLine } from '../components/cosign.component';
import { consultUrgencyOptions, useConsultFeature } from '../components/consult.component';
import { patientConsultsPath } from '../screens/consult-lists.component';
import {
  CONTEXT_MAX,
  QUESTION_MAX,
  type ConsultServices,
  type ConsultUrgency,
  type RequestBody,
  type ServicesProbe,
  consultErrorText,
  consultantsUrl,
  fetchConsult,
  requestConsult,
} from '../resources/consult.resource';

// TASK-0072: Request a consult (/patient/:uuid/consults/new). Ask a service (chips from GET /consult/services, never
// hard-coded) or a colleague (type-ahead on GET /consult/consultants?q=, the cosigner box design), the question
// (required), the urgency (chips; labels from the served knowledgebase config `consult`), an optional context, and the
// active visit when there is one. ONE POST from the Send tap with the form's client uuid (ADR 0014): a lost reply is
// read back by uuid, never resent by itself. Spec: docs/design/screens/consults.md.

type Target = 'service' | 'colleague';

export interface ConsultRequestDraft {
  service?: string;
  consultant?: string;
  question: string;
  urgency: ConsultUrgency;
  context?: string;
  visit?: string;
}

export interface ConsultRequestViewProps {
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  path?: string;
  services: Pick<ServicesProbe, 'availability' | 'data' | 'error' | 'retry'>;
  visit: TrackedResult<ActiveVisit | null>;
  online: boolean;
  urgencyConfig?: unknown;
  /** The Send tap. Resolves with whether the first try had already landed (read back by uuid). */
  onSend: (d: ConsultRequestDraft, targetName: string) => Promise<{ already: boolean }>;
  onDone: () => void;
}

type SendError = 'refused' | 'forbidden' | 'failed' | 'unknown' | 'conflict' | null;

export function ConsultRequestView({ patientUuid, patient, patientLoading, path, services, visit, online, urgencyConfig, onSend, onDone }: ConsultRequestViewProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const line = useCosignerLine();
  const ids = useId();
  const { options: urgencies, defaultUrgency } = consultUrgencyOptions(urgencyConfig);
  const list: ConsultServices | undefined = services.data;
  const hasServices = Boolean(list?.configured && list.services.length);
  const [target, setTarget] = useState<Target | null>(null);
  const mode: Target = target ?? (services.availability === 'available' && !hasServices ? 'colleague' : 'service');
  const [service, setService] = useState<string | undefined>(undefined);
  const [colleague, setColleague] = useState<Cosigner | null>(null);
  const [query, setQuery] = useState('');
  const [question, setQuestion] = useState('');
  const [urgency, setUrgency] = useState<ConsultUrgency>(defaultUrgency);
  const [context, setContext] = useState('');
  const [tried, setTried] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<SendError>(null);
  const atSpot = useSaveSpot(patientUuid);
  const [refusal, setRefusal] = useState<string | undefined>(undefined);
  const [discard, setDiscard] = useState(false);
  const inFlight = useRef(false);
  const urlOf = useCallback((q: string) => consultantsUrl(path, q), [path]);
  const search = useCosignerSearch(path, query, { enabled: mode === 'colleague' && !colleague, online, urlOf });
  const typed = Boolean(question.trim() || context.trim() || service || colleague);
  const leaveGuard = useLeaveGuard(typed && !sending, { onBack: () => setDiscard(true) });
  const listPath = patientConsultsPath(patientUuid);
  const name = patient ? displayName(patient) : '';

  const chosenService = list?.services.find((s) => s.uuid === service);
  const targetName = mode === 'service' ? chosenService?.name : colleague?.name;
  const targetMissing = mode === 'service' ? !chosenService : !colleague;
  const questionShort = question.trim().length < 3;
  const targetError = tried && targetMissing ? (mode === 'service' ? t('consultChooseService', 'Choose a service.') : t('consultChooseColleague', 'Choose a colleague.')) : undefined;
  const questionError = tried && questionShort ? t('consultQuestionNeeded', 'Write the question you want answered (at least 3 letters).') : undefined;
  const visitLine =
    visit.data === undefined
      ? undefined
      : visit.data
        ? t('consultWithVisit', 'Linked to the current visit ({{type}}).', { type: visit.data.type, interpolation: { escapeValue: false } })
        : t('consultNoVisit', 'No active visit. The consult is sent without a visit.');
  const note = !online ? t('consultOfflineSend', 'Offline. Connect to send the consult request.') : undefined;

  const send = async () => {
    setTried(true);
    setSendError(null);
    setRefusal(undefined);
    if (targetMissing || questionShort || !online || inFlight.current) {
      return;
    }
    inFlight.current = true;
    setSending(true);
    try {
      await atSpot(
        {
          what: t('consultRequestTitle', 'Request a consult'),
          patientName: name,
          form: `/patient/${encodeURIComponent(patientUuid)}/consults/new`,
          record: listPath,
          typed: [targetName, question.trim(), context.trim()].filter(Boolean).join('\n'),
          tell: (e) => (httpStatus(e) === 400 ? { detail: consultErrorText(e) } : undefined),
        },
        async (spot) => {
      const res = await onSend(
        {
          ...(mode === 'service' ? { service: chosenService!.uuid } : { consultant: colleague!.uuid }),
          question: question.trim(),
          urgency,
          ...(context.trim() ? { context: context.trim() } : {}),
          ...(visit.data?.uuid ? { visit: visit.data.uuid } : {}),
        },
        targetName ?? '',
      );
      spot.toast(
        res.already
          ? t('consultSentAlready', 'Consult request sent to {{name}}. It reached the server the first time.', { name: targetName, interpolation: { escapeValue: false } })
          : t('consultSentToast', 'Consult request sent to {{name}}.', { name: targetName, interpolation: { escapeValue: false } }),
      );
      spot.leave(onDone);
        },
      );
    } catch (e) {
      const s = httpStatus(e);
      if (s === 400) {
        setSendError('refused');
        setRefusal(consultErrorText(e));
      } else if (s === 403) {
        setSendError('forbidden');
      } else if (isSaveConflict(e)) {
        setSendError('conflict');
      } else {
        setSendError(isNotConfirmed(e) ? 'unknown' : isNotSaved(e) || s === undefined || s >= 500 ? 'failed' : 'refused');
      }
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  return (
    <AppShell
      title={t('consultRequestTitle', 'Request a consult')}
      crumb={name}
      back={{ label: t('backToConsults', 'Back to consults'), to: -1 as const, fallback: listPath, ...(typed && !sending ? { onBack: () => setDiscard(true) } : {}) }}
      actionBar={
        <BottomActionBar note={note} noteLevel="warning">
          <LeaveButton variant="ghost" saving={sending} onLeave={() => exitForm(navigate, listPath)} onClick={typed ? () => setDiscard(true) : undefined}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="primary" onClick={() => void send()} disabled={sending || !online}>
            {sending ? t('sending', 'Sending…') : t('consultSend', 'Send consult request')}
          </Button>
        </BottomActionBar>
      }
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} />

      <Segmented<Target>
        label={t('consultAsk', 'Ask')}
        value={mode}
        onChange={(k) => {
          setTarget(k);
          setTried(false);
        }}
        options={[
          { key: 'service', label: t('consultAskService', 'A service') },
          { key: 'colleague', label: t('consultAskColleague', 'A colleague') },
        ]}
      />

      {mode === 'service' ? (
        services.availability === 'checking' ? (
          <ChoiceListSkeleton rows={3} label={t('consultLoadingServices', 'Loading the services')} />
        ) : services.error && !list ? (
          <SectionError message={t('consultServicesFailed', "The services didn't load. Try again, or ask a colleague by name.")} onRetry={services.retry} error={services.error} />
        ) : hasServices ? (
          <ChipChoices<string>
            label={t('consultServiceLabel', 'Service')}
            options={list!.services.map((s) => ({ key: s.uuid, label: s.name }))}
            value={service}
            onChange={(k) => setService(k)}
            error={targetError}
          />
        ) : (
          <Alert
            level="neutral"
            role="status"
            title={t('consultNoServices', 'No consult services are set up yet.')}
            actions={
              <Button variant="secondary" size="sm" onClick={() => setTarget('colleague')}>
                {t('consultAskByName', 'Ask a colleague by name')}
              </Button>
            }
          />
        )
      ) : colleague ? (
        <div className={kitStyles.stack} style={{ gap: 6 }}>
          <span className={kitStyles.label} id={`${ids}-chosen`}>
            {t('consultColleague', 'Colleague')}
          </span>
          <div className={kitStyles.comboChosen} role="group" aria-labelledby={`${ids}-chosen`} data-testid="consultant-chosen">
            <span className={kitStyles.meta}>
              <b>{colleague.name}</b>
              <span>{line(colleague)}</span>
            </span>
            <Button
              size="sm"
              variant="secondary"
              disabled={sending}
              onClick={() => {
                setColleague(null);
                setQuery('');
              }}
              aria-label={t('consultChangeNamed', 'Change colleague, now {{name}}', { name: colleague.name, interpolation: { escapeValue: false } })}
            >
              {t('change', 'Change')}
            </Button>
          </div>
        </div>
      ) : (
        <Combobox
          label={t('consultColleague', 'Colleague')}
          placeholder={t('cosignTypeLastName', 'Type a last name')}
          hint={query.trim().length < COSIGNER_MIN_CHARS ? t('consultColleagueHint', 'Type 2 or more letters of the last name. Only people who can answer consults are listed.') : undefined}
          query={query}
          onQueryChange={setQuery}
          options={search.results.map((c) => ({ ...c, id: c.uuid, label: c.name, sub: line(c) }))}
          status={search.status}
          onSelect={(o) => {
            setColleague(search.results.find((c) => c.uuid === o.id) ?? o);
            setQuery('');
          }}
          listLabel={t('consultWhoCanAnswer', 'Who can answer consults')}
          minChars={COSIGNER_MIN_CHARS}
          loadingText={t('searching', 'Searching…')}
          emptyText={t('consultNoOne', 'No one found who can answer consults. Check the spelling, or ask a service instead.')}
          offlineText={t('consultOfflineSearch', 'Offline. Connect to find a colleague.')}
          errorText={t('cosignSearchFailed', "The search didn't work. Check your connection and try again.")}
          onRetry={search.retry}
          retryLabel={t('tryAgain', 'Try again')}
          countText={(n) => t('consultNFound', '{{count}} people found. Use the up and down arrows to choose.', { defaultValue_one: '{{count}} person found. Use the up and down arrows to choose.', count: n })}
          error={targetError}
          disabled={sending}
        />
      )}

      <TextAreaField
        label={t('consultQuestionLabel', 'Question (required)')}
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        maxLength={QUESTION_MAX}
        disabled={sending}
        error={questionError}
        hint={t('consultQuestionHint', 'What do you want answered? For example: Safe to start warfarin with her current medicines?')}
      />

      <ChipChoices<ConsultUrgency> label={t('consultUrgencyLabel', 'Urgency')} options={urgencies} value={urgency} onChange={setUrgency} />

      <TextAreaField
        label={t('consultContextLabel', 'Context (optional)')}
        value={context}
        onChange={(e) => setContext(e.target.value)}
        maxLength={CONTEXT_MAX}
        disabled={sending}
        hint={t('consultContextHint', 'Findings, results or what you have tried. The consultant also sees the chart.')}
      />

      {visitLine ? (
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {visitLine}
        </p>
      ) : null}

      {sendError === 'unknown' ? (
        <NotConfirmed safeAgain />
      ) : sendError ? (
        <Alert
          level="critical"
          role="alert"
          title={
            sendError === 'refused'
              ? refusal
                ? t('consultNotSentDetail', 'Not sent. The server said: {{detail}}', { detail: refusal, interpolation: { escapeValue: false } })
                : t('consultNotSentRefused', 'Not sent. The server refused it. Check the entries and try again.')
              : sendError === 'forbidden'
                ? t('consultNotSentForbidden', "You don't have access to request consults. Ask your clinic admin if you need it.")
                : sendError === 'conflict'
                  ? t('saveConflict', 'Not saved. The server could not confirm this save, so it was not sent again. Check the chart, then tap Save to try once more.')
                  : t('consultNotSentFailed', 'Not sent. The server did not respond. Your entries are kept. Try again: it is sent once, so it is never sent twice.')
          }
        />
      ) : null}

      <Sheet
        open={discard}
        onClose={() => {
          setDiscard(false);
          leaveGuard.stay();
        }}
        title={t('consultDiscardQ', 'Discard this consult request?')}
        footer={
          <>
            <Button
              onClick={() => {
                setDiscard(false);
                leaveGuard.stay();
              }}
            >
              {t('keepEditing', 'Keep editing')}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                setDiscard(false);
                leaveGuard.leave(() => exitForm(navigate, listPath));
              }}
            >
              {t('discard', 'Discard')}
            </Button>
          </>
        }
      >
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {t('consultDiscardNote', 'Nothing was sent.')}
        </p>
      </Sheet>
    </AppShell>
  );
}

export default function ConsultRequestScreen({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const navigate = useNavigate();
  const online = useOnline();
  const feature = useConsultFeature({ lists: false });
  const { patient, isLoading } = usePatient(patientUuid);
  const visit = useActiveVisit(patientUuid);
  const revalidate = useRevalidate();
  // ADR 0014: the consult's uuid is minted when the form opens and kept on every retry (renewed after a confirmed save)
  const [uuid, renew] = useClientUuid(patientUuid);
  if (!feature.canRequest) {
    const summary = `/patient/${encodeURIComponent(patientUuid)}/summary`;
    return (
      <AppShell title={t('consultRequestTitle', 'Request a consult')} back={{ label: t('backToSummary', 'Back to summary'), to: -1, fallback: summary }}>
        {feature.availability === 'checking' ? (
          <SkeletonList rows={3} label={t('consultLoadingServices', 'Loading the services')} />
        ) : (
          <Alert level="neutral" role="status" title={t('notForYourRole', 'Not available for your role.')}>
            {t('consultsNotAvailableNext', 'Consults are not set up for your account or on this server yet. Ask your clinic admin if you need them.')}
          </Alert>
        )}
      </AppShell>
    );
  }
  return (
    <ConsultRequestView
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      path={feature.path}
      services={feature.services}
      visit={visit}
      online={online}
      urgencyConfig={config?.consult}
      onSend={async (d) => {
        const body: RequestBody = { uuid, patient: patientUuid, ...d };
        const res = await saveOnceAndRenew(renew, {
          uuid,
          post: () => requestConsult(feature.path, body),
          verify: (u) => fetchConsult(feature.path, u),
          sameRecord: (r) => r?.patient?.uuid === patientUuid,
        });
        // BUG-0415: in the background; the patient's old consult list is emptied, so the list opened next loads the new one
        revalidate((key) => keyMentions(key, '/consult'), { outdated: (key) => keyMentions(key, `patient=${patientUuid}`) });
        return { already: res.outcome === 'already-saved' };
      }}
      onDone={() => exitForm(navigate, patientConsultsPath(patientUuid))}
    />
  );
}
