/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useNavigate } from 'react-router-dom';
import useSWR from 'swr';
import classNames from 'classnames';
import { useConfig } from '@openmrs/esm-framework';
import { usePatient } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert } from '../components/alert.component';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { List } from '../kit/collections.component';
import { Sheet } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import { useSlowFlag } from '../hooks/useSlowFlag';
import { rememberPatient } from '../resources/patients.resource';
import PatientRow from '../screens/patient-row.component';
import { AssistantIcon, MicIcon, SendIcon } from '../shell/icons.component';
import { useShellPath } from '../shell/shell-path';
import { type ChatMessage, uiStore, useUiStore } from './assistant-store';
import { type AssistantDeps, gatewayClient, mockClient, restPatientSearch, useAssistantDepsOverride } from './client';
import { type AnsweringEngine, type AssistAction, type AssistContext, type AssistSource, type AssistStatus, contextFromPath } from './contract';
import { chartAllows, lockToPatient } from './scope-lock';
import { executeAction } from './executors';
import { useAssistChart } from './chart-context';
import styles from './assistant.scss';
import { useShowButton } from '../shell/buttons';

const PATIENT_SCOPED = new Set(['open_checkout', 'record_vitals', 'draft_note', 'review_labs', 'draft_clinical_note', 'draft_order', 'change_medication', 'add_allergy', 'start_episode', 'end_episode']);

/** Client + fallback + patient search: config defaults, overridable by the design gallery and tests. */
export function useAssistantDeps(): AssistantDeps {
  const override = useAssistantDepsOverride();
  const config = useConfig<AgenticConfig>();
  const a = config?.assistant;
  return useMemo(
    () => ({
      client:
        override?.client !== undefined
          ? override.client
          : a?.useMock
            ? mockClient()
            : gatewayClient(a?.baseUrl ?? '/agenticmrs-ai/v1', a?.timeoutMs ?? 35000),
      fallback: override?.fallback !== undefined ? override.fallback : a?.fallbackToRules === false ? null : mockClient(0),
      searchPatients: override?.searchPatients ?? restPatientSearch,
    }),
    [override, a?.useMock, a?.baseUrl, a?.timeoutMs, a?.fallbackToRules],
  );
}

export interface Suggestion {
  label: string;
  send?: boolean;
  insert?: string;
  /**
   * TASK-0036 #19: a read-only view of THIS chart, opened directly (no AI, no write). The assistant gets no chart data
   * from /v1/assist, so "what changed" is answered by the app's own filtered lists, not by a model (DEFERRED).
   */
  open?: string;
}

export function useSuggestions(context: AssistContext): Array<Suggestion> {
  const { t } = useTranslation();
  const p = context.patientUuid ? `/patient/${encodeURIComponent(context.patientUuid)}` : '';
  return context.patientUuid
    ? [
        { label: t('sugNewSinceVisit', 'New since the last visit'), open: `${p}/results?new=1` },
        { label: t('sugLatestLabs', 'Review the latest labs'), open: `${p}/results?flagged=1` },
        { label: t('sugVitals', 'Record BP 120/80, pulse 72'), send: true },
        { label: t('sugNote', 'Add a note…'), insert: t('sugNoteInsert', 'Add a note: ') },
        { label: t('sugBill', 'Open bill'), send: true },
      ]
    : [
        { label: t('sugOpenPatient', 'Open patient Asha Example'), send: true },
        { label: t('sugWaiting', "What's waiting?"), send: true },
        { label: t('sugTasks', 'Show my tasks'), send: true },
      ];
}

function SourceLine({ source, fallback, provider }: { source?: AssistSource; fallback?: boolean; provider?: AnsweringEngine }) {
  const { t } = useTranslation();
  if (source === 'llm') {
    return (
      <span className={styles.source}>
        <AssistantIcon />
        {t('aiGenerated', 'AI-generated')}
        {provider ? ` · ${provider === 'medgemma' ? 'MedGemma' : 'Claude Code'}` : ''}
      </span>
    );
  }
  return (
    <span className={styles.source}>
      {fallback
        ? t('srcPhoneRules', 'Rules on this phone')
        : source === 'off'
          ? `${t('srcOff', 'AI off')} · ${t('srcRules', 'Rules')}`
          : t('srcRules', 'Rules')}
    </span>
  );
}

function actionButtonLabel(a: AssistAction, t: (k: string, d: string) => string) {
  switch (a.tool) {
    case 'open_patient':
      return t('actOpenPatient', 'Open patient');
    case 'open_screen':
      return t('actOpen', 'Open');
    case 'show_tasks':
      return t('actShowTasks', 'Show tasks');
    case 'open_checkout':
      return t('actOpenBill', 'Open bill');
    case 'record_vitals':
      return t('actReviewVitals', 'Review vitals');
    case 'draft_note':
      return t('actReviewNote', 'Review note');
    case 'review_labs':
      return t('actReviewLabs', 'Open lab results');
    case 'draft_clinical_note':
      return t('actReviewClinicalNote', 'Review note');
    case 'draft_order':
      return t('actReviewOrder', 'Review order to sign');
    case 'send_message':
      return t('actReviewMessage', 'Review message to send');
    case 'change_medication':
      return a.args.change === 'stop' ? t('actOpenMedicines', 'Open medicines to stop') : t('actReviewOrder', 'Review order to sign');
    case 'add_allergy':
      return t('actOpenAllergies', 'Open allergies to add');
    case 'start_episode':
    case 'end_episode':
      return t('actOpenEpisode', 'Open episodes');
  }
}

/**
 * TASK-0037: the gateway's allergy alert on a drug proposal ("allergic to Penicillin") as words for a styled alert, and
 * the summary without the gateway's "ALLERGY ALERT: ... ." text prefix (the alert says it once, above the summary).
 */
export function allergyAlertParts(action: AssistAction): { drug?: string; allergen: string; summary: string } | null {
  if (!action.alert) {
    return null;
  }
  const allergen = action.alert.replace(/^allergic to\s+/i, '').trim() || action.alert;
  const prefix = `ALLERGY ALERT: ${action.alert}.`;
  const summary = action.summary.startsWith(prefix) ? action.summary.slice(prefix.length).trim() : action.summary;
  const args = action.args as { name?: unknown };
  const drug = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : undefined;
  return { drug, allergen, summary: summary || action.summary };
}

function ActionCard({
  action,
  stale,
  running,
  onRun,
}: {
  action: AssistAction;
  stale: boolean;
  running: boolean;
  onRun: () => void;
}) {
  const { t } = useTranslation();
  const review = action.confirm === 'review';
  const id = useId();
  const alert = allergyAlertParts(action);
  return (
    <div className={classNames(styles.action, { [styles.actionReview]: review, [styles.actionAlert]: alert })} role="group" aria-labelledby={id} data-tier={action.confirm}>
      <span className={styles.actionTier}>
        {review ? t('tierReview', 'Draft · you review and save') : t('tierTap', 'Runs when you tap')}
      </span>
      {alert ? (
        // safety first: above the summary, never behind a tap; role="alert" so a screen reader says it at once
        <Alert
          level="critical"
          role="alert"
          word={t('allergyAlert', 'Allergy alert')}
          className={styles.actionAlertBox}
          title={
            alert.drug
              ? t('assistAllergyAlert', '{{drug}} — patient allergic to {{allergen}}', { drug: alert.drug, allergen: alert.allergen, interpolation: { escapeValue: false } })
              : t('assistAllergyAlertNoDrug', 'Patient allergic to {{allergen}}', { allergen: alert.allergen, interpolation: { escapeValue: false } })
          }
        >
          {t('assistAllergyAlertBody', 'Check before you sign.')}
        </Alert>
      ) : null}
      <p id={id} className={styles.actionSummary}>
        {alert ? alert.summary : action.summary}
      </p>
      {stale ? (
        <p className={kitStyles.small}>{t('staleAction', 'This was for another screen or patient.')}</p>
      ) : (
        <Button variant={review ? 'primary' : 'moss'} size="sm" onClick={onRun} disabled={running}>
          {running ? t('working', 'Working…') : actionButtonLabel(action, t)}
        </Button>
      )}
    </div>
  );
}

/**
 * Where the AI runs, from GET /v1/status {mode, provider, model}. Never assumed: a cloud provider must not
 * be labelled as running in the clinic.
 */
export function onLabel(status: AssistStatus | undefined, t: (k: string, d: string, o?: Record<string, unknown>) => string): string {
  const provider = (status?.provider ?? '').toLowerCase();
  const model = (status?.model ?? '').toLowerCase();
  if (provider === 'local') {
    return t('stOnLocal', 'AI on · runs in the clinic');
  }
  if (provider === 'cloud' || model.includes('claude') || status?.mode === 'cloud') {
    return model.includes('claude') ? t('stOnClaude', 'AI on · Claude (cloud) · dev only') : t('stOnCloud', 'AI on · cloud');
  }
  return t('stOnUnknown', 'AI on');
}

function statusInfo(status: AssistStatus | undefined, error: unknown, kind: 'gateway' | 'mock' | undefined) {
  if (kind === 'mock') {
    return 'mock' as const;
  }
  if (error) {
    return 'unreachable' as const;
  }
  if (!status) {
    return 'loading' as const;
  }
  return status.mode === 'off' || !status.features.assistant ? ('off' as const) : ('on' as const);
}

/**
 * The assistant ("bot", ADR 0006): a full-height chat sheet opened from either bottom bar or the menu.
 * The AI proposes actions; this sheet shows them as cards. Tap-tier cards navigate or search; review-tier
 * cards open a prefilled form that a human checks and saves. Nothing here writes to the chart.
 */
export default function AssistantSheet() {
  const { t } = useTranslation();
  const showButton = useShowButton();
  const { assistantOpen, messages, draftInput } = useUiStore();
  const deps = useAssistantDeps();
  const navigate = useNavigate();
  const { pathname, patientName: nameOverride } = useShellPath();
  const context = useMemo(() => contextFromPath(pathname), [pathname]);
  const online = useOnline();
  const { patient } = usePatient(context.patientUuid ?? '');
  const patientName = nameOverride ?? (context.patientUuid && patient ? displayName(patient as BannerPatient) : '');
  // TASK-0037: the open chart's summary goes with each message (look-ups, medicine binding, allergy alerts, lock)
  const chart = useAssistChart(assistantOpen && context.patientUuid ? context.patientUuid : '', {
    name: patientName || undefined,
    birthDate: (patient as { birthDate?: string } | undefined)?.birthDate,
    gender: (patient as { gender?: string } | undefined)?.gender,
  });
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState<string | null>(null);
  const [lastFailed, setLastFailed] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const suggestions = useSuggestions(context);
  const slow = useSlowFlag(busy, 5000);
  const voiceId = useId();

  const status = useSWR(assistantOpen && deps.client ? ['agenticmrs:assistant-status', deps.client.kind] : null, () => deps.client!.status(), {
    shouldRetryOnError: false,
    revalidateOnFocus: false,
  });
  const state = statusInfo(status.data, status.error, deps.client?.kind);

  useEffect(() => {
    if (assistantOpen) {
      setInput((v) => draftInput || v);
      if (draftInput) {
        window.setTimeout(() => inputRef.current?.focus(), 60);
      }
    }
  }, [assistantOpen, draftInput]);

  useEffect(() => {
    const el = body.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, busy, assistantOpen]);

  // TASK-0028: in a chart the assistant acts on this patient only (scope-lock.ts); say so when steps were left out.
  const chartOnlyText = () =>
    t('assistChartOnly', 'In this chart I only work on {{name}}. To ask about another patient or a list, leave the chart first.', {
      name: patientName || t('thisPatientLower', 'this patient'),
      interpolation: { escapeValue: false },
    });
  const chartOnlyNotice = (refused: number) => {
    if (refused > 0) {
      uiStore.addMessage({ role: 'app', level: 'info', text: chartOnlyText() });
    }
  };

  const ask = async (raw: string) => {
    const message = raw.trim();
    if (!message || busy || !online) {
      return;
    }
    uiStore.addMessage({ role: 'user', text: message, patientUuid: context.patientUuid });
    setInput('');
    setBusy(true);
    try {
      if (!deps.client) {
        throw new Error('no client');
      }
      const { res, refused } = lockToPatient(await deps.client.assist({ message, context: chart ? { ...context, chart } : context }), context.patientUuid);
      setLastFailed(false);
      uiStore.addMessage({ role: 'assistant', text: res.reply, source: res.source, provider: res.provider, actions: res.actions, patientUuid: context.patientUuid });
      chartOnlyNotice(refused);
    } catch {
      setLastFailed(true);
      if (deps.fallback) {
        const { res, refused } = lockToPatient(await deps.fallback.assist({ message, context }), context.patientUuid);
        uiStore.addMessage({ role: 'assistant', text: res.reply, source: res.source, actions: res.actions, patientUuid: context.patientUuid, fallback: true });
        chartOnlyNotice(refused);
      } else {
        uiStore.addMessage({
          role: 'app',
          level: 'warning',
          text: t('assistNoAnswer', "The assistant didn't answer. Try again, or use the menu and buttons."),
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const run = async (m: ChatMessage, a: AssistAction, key: string) => {
    if (context.patientUuid && !chartAllows(a, context.patientUuid)) {
      uiStore.addMessage({ role: 'app', level: 'info', text: chartOnlyText() });
      return;
    }
    setRunning(key);
    try {
      const res = await executeAction(a, {
        navigate: (to, opts) => navigate(to, opts),
        searchPatients: deps.searchPatients,
        context,
        t: (k, d, o) => t(k, d, o) as string,
      });
      if (res.kind === 'navigated') {
        uiStore.closeAssistant();
      } else if (res.kind === 'pick') {
        uiStore.addMessage({ role: 'app', text: t('assistPick', 'Several patients match "{{query}}". Pick one:', { query: res.query }), picks: res });
      } else {
        uiStore.addMessage({ role: 'app', text: res.text, level: res.level });
      }
    } catch {
      uiStore.addMessage({ role: 'app', level: 'warning', text: t('assistSearchFailed', "That didn't work. Check your connection and try again.") });
    } finally {
      setRunning(null);
    }
  };

  const contextLabel = patientName || (context.patientUuid ? t('patient', 'Patient') : t(`screen_${context.screen}`, context.screen.charAt(0).toUpperCase() + context.screen.slice(1)));

  let banner: React.ReactNode = null;
  if (!online) {
    banner = <Alert level="info" role="status" title={t('assistOffline', 'Offline. The assistant needs a connection. Other screens still work.')} />;
  } else if (state === 'off') {
    banner = (
      <Alert level="neutral" title={t('assistOff', 'AI is off.')}>
        {t('assistOffBody', 'Simple commands still work (rules). An admin can turn AI on in the ai-gateway settings.')}
      </Alert>
    );
  } else if (state === 'unreachable' || lastFailed) {
    banner = (
      <Alert level="warning" role="alert" title={t('assistUnreachable', "The assistant service isn't answering.")}>
        {deps.fallback
          ? t('assistUnreachableRules', 'Simple commands still work on this phone (rules). For anything else, use the menu.')
          : t('assistUnreachableNoRules', 'Use the menu and buttons for now.')}
      </Alert>
    );
  }

  const canType = online && Boolean(deps.client || deps.fallback);

  return (
    <Sheet
      open={assistantOpen}
      onClose={() => uiStore.closeAssistant()}
      full
      bodyRef={body}
      kicker={contextLabel}
      lead={
        <span className={styles.orbSmall} aria-hidden="true">
          <AssistantIcon />
        </span>
      }
      title={t('assistant', 'Assistant')}
      footer={
        <form
          className={styles.composer}
          onSubmit={(e) => {
            e.preventDefault();
            ask(input);
          }}
        >
          <div className={classNames(kitStyles.chipScroller, styles.chips)} role="group" aria-label={t('suggestions', 'Suggestions')}>
            {suggestions.map((s) => (
              <button
                key={s.label}
                type="button"
                className={kitStyles.chip}
                disabled={s.open ? false : !canType || busy}
                onClick={() => {
                  if (s.open) {
                    // read only: the chart's own list, same patient (chart scope); nothing is asked or written
                    uiStore.closeAssistant();
                    navigate(s.open);
                  } else if (s.insert) {
                    setInput(s.insert);
                    inputRef.current?.focus();
                  } else {
                    ask(s.label);
                  }
                }}
              >
                {s.label}
              </button>
            ))}
          </div>
          <div className={styles.inputRow}>
            {showButton('assistant.voice') ? (
              <Button variant="glass" iconOnly disabled aria-label={t('voice', 'Voice input')} aria-describedby={voiceId}>
                <MicIcon />
              </Button>
            ) : null}
            <label className={kitStyles.srOnly} htmlFor="amrs-assistant-input">
              {t('askAssistant', 'Ask the assistant')}
            </label>
            <textarea
              id="amrs-assistant-input"
              ref={inputRef}
              className={styles.input}
              rows={1}
              value={input}
              placeholder={t('askPh', 'Type what you need')}
              enterKeyHint="send"
              autoComplete="off"
              maxLength={2000}
              disabled={!canType}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  ask(input);
                }
              }}
            />
            <Button type="submit" variant="primary" iconOnly disabled={!canType || busy || !input.trim()} aria-label={t('send', 'Send')}>
              <SendIcon />
            </Button>
          </div>
          <p id={voiceId} className={styles.voiceNote}>
            {t('voiceSoon', 'Voice coming soon.')} {t('assistFootnote', 'The assistant suggests; you confirm. It never saves to the chart.')}
          </p>
        </form>
      }
    >
      <p className={styles.status} data-state={state}>
        <span className={styles.statusDot} aria-hidden="true" />
        {state === 'mock'
          ? t('stMock', 'Demo mode: rules on this phone')
          : state === 'on'
            ? onLabel(status.data, t)
            : state === 'off'
              ? t('stOff', 'AI off · rules only')
              : state === 'unreachable'
                ? t('stUnreachable', 'Not connected')
                : t('stChecking', 'Checking…')}
      </p>
      {context.patientUuid ? (
        <p className={styles.scope} data-testid="assistant-scope">
          {t('assistScopeChart', 'Only for {{name}} while this chart is open.', {
            name: patientName || t('thisPatientLower', 'this patient'),
            interpolation: { escapeValue: false },
          })}
        </p>
      ) : null}
      {banner}
      {messages.length === 0 ? (
        <div className={styles.intro}>
          <p className={kitStyles.title}>{t('assistIntroTitle', 'What do you need?')}</p>
          <p className={kitStyles.small}>
            {context.patientUuid
              ? t('assistIntroPatient', 'Say what you measured or want to note for this patient. I fill in a draft; you check it and tap Save.')
              : t('assistIntroApp', 'Ask me to open a patient, show what is waiting, or open your tasks.')}
          </p>
        </div>
      ) : null}
      <div className={styles.log} role="log" aria-live="polite" aria-label={t('conversation', 'Conversation')}>
        {messages.map((m) => (
          <div key={m.id} className={classNames(styles.msg, styles[`msg_${m.role}`])}>
            {m.role === 'app' && m.level ? (
              <Alert level={m.level} title={m.text} />
            ) : (
              <div className={styles.bubble}>{m.text}</div>
            )}
            {m.role === 'assistant' ? <SourceLine source={m.source} fallback={m.fallback} provider={m.provider} /> : null}
            {m.actions?.map((a, i) => {
              const key = `${m.id}-${i}`;
              const stale = PATIENT_SCOPED.has(a.tool) && m.patientUuid !== context.patientUuid;
              return <ActionCard key={key} action={a} stale={stale} running={running === key} onRun={() => run(m, a, key)} />;
            })}
            {m.picks ? (
              <List label={t('matchingPatients', 'Matching patients')} className={styles.picks}>
                {m.picks.patients.map((p) => (
                  <PatientRow
                    key={p.uuid}
                    patient={p}
                    onOpen={(x) => {
                      rememberPatient(x);
                      uiStore.closeAssistant();
                      navigate(`/patient/${encodeURIComponent(x.uuid)}/summary`);
                    }}
                  />
                ))}
              </List>
            ) : null}
          </div>
        ))}
        {busy ? (
          <div className={classNames(styles.msg, styles.msg_assistant)} role="status" aria-label={t('thinking', 'Thinking…')}>
            <div className={classNames(styles.bubble, styles.thinking)} aria-hidden="true">
              <i />
              <i />
              <i />
            </div>
            {slow ? <span className={styles.source}>{t('stillThinking', 'Still working… this can take up to 30 seconds.')}</span> : null}
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}
