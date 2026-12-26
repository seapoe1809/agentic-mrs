/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useNavigate } from 'react-router-dom';
import useSWR from 'swr';
import classNames from 'classnames';
import { useConfig } from '@openmrs/esm-framework';
import { openmrsFetch, usePatient } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert } from '../components/alert.component';
import { AllergyChip } from '../components/allergy-state.component';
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
import {
  type AnsweringEngine,
  type AssistAction,
  type AssistChart,
  type AssistContext,
  type AssistSource,
  type AssistStatus,
  contextFromPath,
  groupLabDrafts,
  isWrite,
} from './contract';
import { chartAllows, lockToPatient } from './scope-lock';
import { cardClientUuid, executeAction } from './executors';
import { useAssistChart, useRecentLabs } from './chart-context';
import { isGrowthQuestion } from './chart-growth';
import { type AnswerLink, deadEndLinks, trendLink } from './local-rules';
import { isWhatChangedQuestion, type ChartChanges, useChartChanges } from './chart-changes';
import { type MedicineRow, useMedicineHistory } from '../resources/medicines-history.resource';
import { type AllergyItem, useAllergies } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { dosingLine } from '../resources/orders.resource';
import { matchMedicine } from '../chart/medicines.component';
import { formatDisplayDate, isoDatesInWords } from '../utils/format';
import styles from './assistant.scss';
import { type ButtonId, useShowButton } from '../shell/buttons';
import { type DictationState, canRecord, checkHint, insertAt, useDictation } from '../notes-ai/dictation.component';
import { ChartingClientContext } from '../notes-ai/charting-client';
import { type PersonaPolicy, orderTypeAllowed, usePersonaPolicy } from '../shell/persona-policy';

const PATIENT_SCOPED = new Set([
  'open_checkout',
  'record_vitals',
  'draft_note',
  'review_labs',
  'draft_clinical_note',
  'draft_order',
  'change_medication',
  'add_allergy',
  'start_episode',
  'end_episode',
]);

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
      fallback:
        override?.fallback !== undefined ? override.fallback : a?.fallbackToRules === false ? null : mockClient(0),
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

export function useSuggestions(context: AssistContext, chart?: AssistChart): Array<Suggestion> {
  const { t } = useTranslation();
  const p = context.patientUuid ? `/patient/${encodeURIComponent(context.patientUuid)}` : '';
  // TASK-0042 #16: on an admitted patient's chart, the two things a stay ends with come first (each opens the form)
  const inpatient = (chart ?? context.chart)?.inpatient
    ? [
        { label: t('sugDischargeSummary', 'Discharge summary'), open: `${p}/summary?open=discharge-summary` },
        { label: t('sugHandover', 'Hand-over'), open: `${p}/notes/new?kind=handover` },
      ]
    : [];
  return context.patientUuid
    ? [
        ...inpatient,
        { label: t('sugNewSinceVisit', 'New since the last visit'), open: `${p}/results?new=1` },
        { label: t('sugLatestLabs', 'Review the latest labs'), open: `${p}/results?flagged=1` },
        // TASK-0038 #2: no numbers in a chip: one tap must never draft values for this chart; it opens the form
        { label: t('sugRecordVitals', 'Record vitals'), open: `${p}/vitals` },
        { label: t('sugNote', 'Add a note…'), insert: t('sugNoteInsert', 'Add a note: ') },
        { label: t('sugBill', 'Open bill'), send: true },
      ]
    : [
        { label: t('sugOpenPatient', 'Open patient Asha Example'), send: true },
        { label: t('sugWaiting', "What's waiting?"), send: true },
        { label: t('sugTasks', 'Show my tasks'), send: true },
      ];
}

function SourceLine({
  source,
  fallback,
  provider,
}: {
  source?: AssistSource;
  fallback?: boolean;
  provider?: AnsweringEngine;
}) {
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

function actionButtonLabel(a: AssistAction, t: (k: string, d: string, o?: Record<string, unknown>) => string, sendForCosign = false) {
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
      // TASK-0039 #8: a grouped card opens one basket with every test
      // TASK-0070: a cosign persona's order cards end in Send for cosign, never Sign
      if (sendForCosign) {
        return a.args.more?.length
          ? t('actReviewNOrdersCosign', 'Review {{count}} orders to send for cosign', { count: a.args.more.length + 1 })
          : t('actReviewOrderCosign', 'Review order to send for cosign');
      }
      return a.args.more?.length
        ? t('actReviewNOrders', 'Review {{count}} orders to sign', { count: a.args.more.length + 1 })
        : t('actReviewOrder', 'Review order to sign');
    case 'send_message':
      return t('actReviewMessage', 'Review message to send');
    case 'change_medication':
      return a.args.change === 'stop'
        ? t('actOpenMedicines', 'Open medicines to stop')
        : sendForCosign
          ? t('actReviewOrderCosign', 'Review order to send for cosign')
          : t('actReviewOrder', 'Review order to sign');
    case 'add_allergy':
      return t('actOpenAllergies', 'Open allergies to add');
    case 'start_episode':
    case 'end_episode':
      return t('actOpenEpisode', 'Open episodes');
    // BUG-0036 handoff: every tool names the screen its button opens (no blank button)
    case 'add_to_queue':
      return t('actOpenAddToQueue', 'Open Add to queue');
    case 'start_visit':
      return t('actOpenStartVisit', 'Open Start visit');
    case 'end_visit':
      return t('actOpenEndVisit', 'Open End visit');
    case 'check_in_appointment':
      return t('actOpenAppointments', 'Open appointments');
    case 'book_appointment':
      return t('actOpenBooking', 'Open Book appointment');
    case 'queue_transition':
      return a.args.action === 'send' ? t('actOpenSendTo', 'Open Send to…') : t('actOpenQueue', 'Open the queue');
    case 'add_immunization':
      return t('actOpenGiveVaccines', 'Open Give vaccines');
    case 'search_by_phone':
      return t('actFindPatient', 'Find patient');
    default:
      return t('actOpen', 'Open');
  }
}

/**
 * TASK-0038 #7: what a medicine proposal will order, before the tap: the drug order's own words, or the active order's
 * dosing (the readable-row formatter) for renew / change dose / stop. Words only; nothing is computed or converted.
 */
export function proposalDetail(
  action: AssistAction,
  meds: Array<MedicineRow> | undefined,
  asNeeded = 'as needed',
): { line?: string; next?: string } {
  if (action.tool === 'draft_order') {
    const o = action.args;
    if (o.kind === 'lab') {
      return o.urgency === 'stat' ? { line: 'STAT' } : {};
    }
    const line = [
      o.dose !== undefined ? `${o.dose}${o.doseUnit ? ` ${o.doseUnit}` : ''}` : '',
      o.route,
      o.frequency,
      o.duration !== undefined ? `${o.duration} ${o.durationUnit ?? ''}`.trim() : '',
    ]
      .filter(Boolean)
      .join(' · ');
    return line ? { line } : {};
  }
  if (action.tool === 'change_medication') {
    const a = action.args;
    const hit = meds ? matchMedicine(meds, { name: a.name, orderUuid: a.orderUuid }) : [];
    const m = hit.length === 1 ? hit[0] : undefined;
    const line = m ? (m.dosing && m.dosing.dose !== undefined ? dosingLine(m.dosing, asNeeded) : m.detail) : undefined;
    const next =
      a.change === 'change_dose'
        ? [a.dose !== undefined ? `${a.dose}${a.doseUnit ? ` ${a.doseUnit}` : ''}` : '', a.frequency]
            .filter(Boolean)
            .join(' · ') || undefined
        : undefined;
    return { ...(line ? { line } : {}), ...(next ? { next } : {}) };
  }
  return {};
}

/** Tier words (TASK-0038 #7): nothing on a card runs by itself; write cards open a screen whose own button saves. */
function tierLabel(action: AssistAction, t: (k: string, d: string) => string) {
  if (action.confirm === 'auto') {
    return t('tierOpens', 'Opens when you tap');
  }
  return action.confirm === 'review'
    ? t('tierDraftReview', 'Draft · opens for review')
    : t('tierOpensReview', 'Opens for review');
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

/** TASK-0070: the New order this card opens can end: Sign order, or Send for cosign (cosign persona). */
const finishes = (show: (id: ButtonId) => boolean) => show('order.sign') || show('order.submitForCosign');
/** TASK-0070: this user's order cards end in Send for cosign (no Sign order, Send for cosign available). */
export const cardsSendForCosign = (show: (id: ButtonId) => boolean) => !show('order.sign') && show('order.submitForCosign');

/**
 * BUG-0225: the persona switch a write card's screen needs (the same switches as the buttons it stands for; catalogue
 * assistant.draftOrder / assistant.changeMedication). A card whose switch is off for this user (persona `show`, the
 * privilege map, or the persona order policy: sign = none; sign = cosign ends in Send for cosign, TASK-0070) keeps its words but gets
 * "Not available for your role." instead of a button that would open a dead end. Other cards: no switch here (the
 * screen they open checks its own buttons).
 */
export function cardAllowed(
  action: AssistAction,
  show: (id: ButtonId) => boolean,
  policy?: Pick<PersonaPolicy, 'orderTypes'>,
): boolean {
  if (action.tool === 'draft_order') {
    // TASK-0067: a test draft needs the 'lab' order type too (the pharmacist orders medicines only); no policy = any type
    const typeOk = action.args.kind === 'drug' || !policy || orderTypeAllowed(policy, 'lab');
    return typeOk && show(action.args.kind === 'drug' ? 'medicine.add' : 'order.new') && finishes(show);
  }
  if (action.tool === 'change_medication') {
    return action.args.change === 'stop' ? show('medicine.stop') : show('order.new') && finishes(show);
  }
  return true;
}

function ActionCard({
  action,
  stale,
  running,
  onRun,
  meds,
  allergies,
  notForRole = false,
  sendForCosign = false,
}: {
  action: AssistAction;
  stale: boolean;
  running: boolean;
  onRun: () => void;
  /** BUG-0225: this user may not do what the card opens (cardAllowed): no button, one plain line. */
  notForRole?: boolean;
  /** TASK-0070: order cards say "send for cosign" (a cosign persona). */
  sendForCosign?: boolean;
  /** TASK-0038 #7: the chart's drug orders (dosing for renew / change dose / stop). */
  meds?: Array<MedicineRow>;
  /** TASK-0038 #7, TASK-0089 H1 / H5: the open chart's allergies in any state (the shared chip on medicine proposals). */
  allergies?: { patientUuid: string; list: TrackedResult<Array<AllergyItem>> };
}) {
  const { t } = useTranslation();
  const review = action.confirm === 'review';
  // TASK-0052: a write card gets its record uuid when it is shown; the tap only opens the prefilled form with it
  if (isWrite(action.tool)) {
    cardClientUuid(action);
  }
  const id = useId();
  const detailId = useId();
  const alert = allergyAlertParts(action);
  const detail = proposalDetail(action, meds, t('asNeededShort', 'as needed'));
  const medicine =
    (action.tool === 'draft_order' && action.args.kind === 'drug') ||
    (action.tool === 'change_medication' && action.args.change !== 'stop');
  // a card for another patient or screen (`stale`) never shows this chart's allergies
  const allergyChip = medicine && !alert && !stale ? allergies : undefined;
  return (
    <div
      className={classNames(styles.action, { [styles.actionReview]: review, [styles.actionAlert]: alert })}
      role="group"
      aria-labelledby={id}
      aria-describedby={detail.line || detail.next ? detailId : undefined}
      data-tier={action.confirm}
    >
      <span className={styles.actionTier}>{tierLabel(action, t)}</span>
      {alert ? (
        // safety first: above the summary, never behind a tap; role="alert" so a screen reader says it at once
        <Alert
          level="critical"
          role="alert"
          word={t('allergyAlert', 'Allergy alert')}
          className={styles.actionAlertBox}
          title={
            alert.drug
              ? t('assistAllergyAlert', '{{drug}} — patient allergic to {{allergen}}', {
                  drug: alert.drug,
                  allergen: alert.allergen,
                  interpolation: { escapeValue: false },
                })
              : t('assistAllergyAlertNoDrug', 'Patient allergic to {{allergen}}', {
                  allergen: alert.allergen,
                  interpolation: { escapeValue: false },
                })
          }
        >
          {t('assistAllergyAlertBody', 'Check before you sign.')}
        </Alert>
      ) : null}
      <p id={id} className={styles.actionSummary}>
        {isoDatesInWords(alert ? alert.summary : action.summary)}
      </p>
      {detail.line || detail.next ? (
        <p id={detailId} className={styles.actionDetail} data-testid="assistant-action-detail">
          {detail.line && detail.next ? `${t('nowShort', 'Now')}: ${detail.line}` : detail.line}
          {detail.next ? (
            <>
              {detail.line ? <br /> : null}
              {`${t('newShort', 'New')}: ${detail.next}`}
            </>
          ) : null}
        </p>
      ) : null}
      {allergyChip ? (
        <span>
          {/* never cut: the sheet covers the patient header, so the full list is not in sight */}
          <AllergyChip patientUuid={allergyChip.patientUuid} allergies={allergyChip.list} full />
        </span>
      ) : null}
      {stale ? (
        <p className={kitStyles.small}>{t('staleAction', 'This was for another screen or patient.')}</p>
      ) : notForRole ? (
        <p className={kitStyles.small} data-testid="assistant-action-not-for-role">
          {t('notForYourRole', 'Not available for your role.')}
        </p>
      ) : (
        <Button variant={review ? 'primary' : 'moss'} size="sm" onClick={onRun} disabled={running}>
          {running ? t('working', 'Working…') : actionButtonLabel(action, t, sendForCosign)}
        </Button>
      )}
    </div>
  );
}

/**
 * Where the AI runs, from GET /v1/status {mode, provider, model}. Never assumed: a cloud provider must not
 * be labelled as running in the clinic.
 */
export function onLabel(
  status: AssistStatus | undefined,
  t: (k: string, d: string, o?: Record<string, unknown>) => string,
): string {
  const provider = (status?.provider ?? '').toLowerCase();
  const model = (status?.model ?? '').toLowerCase();
  if (provider === 'local') {
    return t('stOnLocal', 'AI on · runs in the clinic');
  }
  if (provider === 'cloud' || model.includes('claude') || status?.mode === 'cloud') {
    return model.includes('claude')
      ? t('stOnClaude', 'AI on · Claude (cloud) · dev only')
      : t('stOnCloud', 'AI on · cloud');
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

type TFn = (k: string, d: string, o?: Record<string, unknown>) => string;

/**
 * TASK-0038 #6: the on-phone answer to "what changed since the last visit?": counts from the chart's lists with links
 * to them, display dates. A list that did not load is named, never guessed.
 */
export function changesAnswer(c: ChartChanges | undefined, patientUuid: string, t: TFn): Omit<ChatMessage, 'id'> {
  const p = `/patient/${encodeURIComponent(patientUuid)}`;
  if (!c) {
    return {
      role: 'app',
      text: t('changesLoading', 'Still reading the chart. Ask again in a moment, or open Results.'),
      patientUuid,
      links: [{ label: t('openResultsNew', 'New results'), to: `${p}/results?new=1` }],
    };
  }
  const head = c.byVisit
    ? t('changesSinceVisit', 'Since the last visit ({{date}}):', { date: formatDisplayDate(c.since) })
    : t('changesLast24h', 'No earlier visit. In the last 24 hours:');
  const parts: Array<string> = [];
  const missing: Array<string> = [];
  if (c.results) {
    const n = c.results.more ? `${c.results.count}+` : String(c.results.count);
    parts.push(
      c.results.count === 1
        ? t('changesOneResult', '1 new result ({{flagged}} flagged)', { flagged: c.results.flagged })
        : t('changesResults', '{{n}} new results ({{flagged}} flagged)', { n, flagged: c.results.flagged }),
    );
  } else {
    missing.push(t('changesResultsWord', 'results'));
  }
  if (c.notes) {
    parts.push(
      c.notes.count === 1
        ? t('changesOneNote', '1 note')
        : t('changesNotes', '{{count}} notes', { defaultValue_one: '{{count}} note', count: c.notes.count }),
    );
  } else {
    missing.push(t('changesNotesWord', 'notes'));
  }
  if (c.orders) {
    parts.push(
      c.orders.count === 1
        ? t('changesOneOrder', '1 order')
        : t('changesOrders', '{{count}} orders', { defaultValue_one: '{{count}} order', count: c.orders.count }),
    );
  } else {
    missing.push(t('changesOrdersWord', 'orders'));
  }
  const text = [
    `${head} ${parts.join(', ')}.`,
    missing.length
      ? t('changesMissing', 'Not loaded: {{list}}. Open the list to check.', { list: missing.join(', ') })
      : '',
  ]
    .filter(Boolean)
    .join(' ');
  return {
    role: 'app',
    text,
    patientUuid,
    links: [
      { label: t('openResultsNew', 'New results'), to: `${p}/results?new=1` },
      { label: t('openNotes', 'Notes'), to: `${p}/notes` },
      { label: t('openOrders', 'Orders'), to: `${p}/orders` },
    ],
  };
}

/**
 * The assistant ("bot", ADR 0006): a full-height chat sheet opened from either bottom bar or the menu.
 * The AI proposes actions; this sheet shows them as cards. Read cards navigate or search; write cards (one_tap and
 * review) open a prefilled form or sheet that a human checks and saves with its own button. Nothing here writes to the
 * chart, and dismissing a card (closing the sheet) writes nothing.
 */
const voiceStatusId = 'amrs-assistant-voice-status';

/** TASK-0081: recording limit, `assistant.maxVoiceSeconds` (default 30 s; keep below the gateway's transcribe max). */
export function voiceMaxSeconds(config: AgenticConfig | undefined): number {
  const n = Number((config?.assistant as { maxVoiceSeconds?: unknown } | undefined)?.maxVoiceSeconds);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 30;
}

const mmss = (n: number) => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;

/**
 * TASK-0081: the composer's mic. One button: tap = record (timer, aria-pressed), tap again = stop and transcribe via
 * ai-gateway /v1/transcribe (useDictation, the same path as note.dictate). The words go into the box at the caret;
 * nothing is sent: the user checks them and taps Send, and the same patient lock applies as for typed text.
 * Its status line is reported to the sheet (onStatus), which shows it under the input row (role=status).
 */
function AssistantVoice({
  onText,
  disabled,
  maxSeconds,
  statusId,
  onStatus,
}: {
  onText: (text: string) => void;
  disabled: boolean;
  maxSeconds: number;
  statusId: string;
  onStatus: (line: string) => void;
}) {
  const { t } = useTranslation();
  const [inserted, setInserted] = useState(false);
  const handle = useCallback(
    (text: string) => {
      setInserted(true);
      onText(text);
    },
    [onText],
  );
  const { state, seconds, start, stop, checkReasons } = useDictation(handle, maxSeconds);
  const recording = state === 'recording';
  const working = state === 'starting' || state === 'transcribing';
  const messages: Partial<Record<DictationState, string>> = {
    starting: t('voiceStarting', 'Starting the microphone…'),
    recording: t('voiceRecording', 'Recording {{time}} of {{max}}. Speak, then tap Stop.', {
      time: mmss(seconds),
      max: mmss(maxSeconds),
    }),
    transcribing: t('voiceTranscribing', 'Turning speech into text…'),
    denied: t('dictationDenied', 'Microphone is blocked. Allow it in the browser settings, or type.'),
    empty: t('dictationEmpty', "Didn't catch any words. Try again closer to the phone."),
    // BUG-0395: the gateway refused the words (it could not trust them): nothing goes in the box
    refused: t('voiceRefused', "The words weren't clear enough to use. Nothing was added. Tap the mic to try again, or type."),
    failed: t('voiceFailed', "Voice didn't work this time. Tap the mic to try again, or type."),
  };
  const line =
    messages[state] ??
    (state === 'idle' && inserted
      ? checkReasons
        ? checkHint(t as Parameters<typeof checkHint>[0], checkReasons, 'send')
        : t('voiceCheck', 'Check the words, then tap Send.')
      : '');
  // the status line sits under the input row (full width), so the row keeps its three controls
  useEffect(() => onStatus(line), [line, onStatus]);
  useEffect(() => () => onStatus(''), [onStatus]);
  return (
    <Button
      variant={recording ? 'danger' : 'glass'}
      iconOnly
      type="button"
      disabled={disabled || working}
      aria-pressed={recording}
      aria-busy={state === 'transcribing' || undefined}
      aria-describedby={statusId}
      aria-label={
        recording
          ? t('voiceStop', 'Stop recording ({{time}})', { time: mmss(seconds) })
          : t('voiceStart', 'Speak instead of typing')
      }
      className={recording ? styles.micRecording : undefined}
      onClick={() => {
        if (recording) {
          stop();
        } else {
          setInserted(false);
          start();
        }
      }}
    >
      {recording ? <span className={styles.recStop} aria-hidden="true" /> : <MicIcon />}
    </Button>
  );
}

export default function AssistantSheet() {
  const { t } = useTranslation();
  const showButton = useShowButton();
  const personaPolicy = usePersonaPolicy();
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
  // TASK-0038 #6/#7: chart lists for the on-phone "what changed" answer and the proposal card's dosing line
  const inChart = Boolean(assistantOpen && context.patientUuid);
  const changes = useChartChanges(context.patientUuid ?? '', inChart);
  const config = useConfig<AgenticConfig>();
  const medHistory = useMedicineHistory(
    inChart ? (context.patientUuid ?? '') : '',
    config?.orders?.careSettingUuid ?? '',
    config?.orders?.drugOrderTypeUuid ?? '',
    config?.paging?.listMaxPages,
  );
  // the same request as the chart summary above (one SWR key), with its loading / failed state
  const allergies = useAllergies(inChart ? (context.patientUuid ?? '') : '');
  // TASK-0039 #13: the chart's tests (same request as the chart summary) for the "Show trend" chip
  const recentLabs = useRecentLabs(inChart ? (context.patientUuid ?? '') : '');
  const trendTests = useMemo(() => {
    const seen = new Map<string, { conceptUuid?: string; name: string; short?: string }>();
    for (const o of recentLabs.data ?? []) {
      if (o.conceptUuid && !seen.has(o.conceptUuid)) {
        seen.set(o.conceptUuid, {
          conceptUuid: o.conceptUuid,
          name: o.name,
          short: config?.labDisplayNames?.[o.conceptUuid],
        });
      }
    }
    return Array.from(seen.values());
  }, [recentLabs.data, config?.labDisplayNames]);
  const linkOf = (l: AnswerLink) => ({
    label: t(l.key, l.label, { ...(l.opts ?? {}), interpolation: { escapeValue: false } }),
    to: l.to,
  });
  /** TASK-0039 #8/#13: chips after an answer: the screen for a dead end, the trend for a named test. */
  const answerLinks = (message: string, actions: Array<AssistAction>) => {
    const out: Array<AnswerLink> = [];
    const trend = trendLink(message, context.patientUuid, trendTests);
    if (trend) {
      out.push(trend);
    }
    if (!actions.length) {
      // TASK-0062: no "Write referral" chip for a persona without Save referral (it would open New order without Refer)
      out.push(...deadEndLinks(message, context.patientUuid).filter((l) => l.key !== 'linkWriteReferral' || showButton('referral.save')));
    }
    return out.length ? { links: out.map(linkOf) } : {};
  };
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState<string | null>(null);
  const [lastFailed, setLastFailed] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const suggestions = useSuggestions(context, chart);
  const slow = useSlowFlag(busy, 5000);
  // TASK-0081: voice fills the box; it never sends. Shown when the gateway has transcribe on and this browser can record.
  const voiceBase = (config?.assistant?.baseUrl || '/agenticmrs-ai/v1').replace(/\/+$/, '');
  const injectedCharting = useContext(ChartingClientContext);
  const voiceWanted = assistantOpen && showButton('assistant.voice') && canRecord();
  const transcribeFlag = useSWR(
    voiceWanted && deps.client?.kind === 'gateway' ? ['agenticmrs:assistant-transcribe', voiceBase] : null,
    () =>
      openmrsFetch<{ features?: { transcribe?: unknown } }>(`${voiceBase}/status`).then(
        (r) => r?.data?.features?.transcribe === true,
      ),
    { shouldRetryOnError: false, revalidateOnFocus: false },
  );
  // the dev mock has no gateway status: voice only with an injected charting client (tests, design gallery)
  const voiceOn = voiceWanted && (deps.client?.kind === 'mock' ? Boolean(injectedCharting) : transcribeFlag.data === true);
  // closing the sheet unmounts the voice control; a route change or the app going to the background remounts it.
  // Either way the recorder is stopped, the mic released and any transcription in flight dropped (nothing inserted).
  const [voiceEpoch, setVoiceEpoch] = useState(0);
  const [voiceLine, setVoiceLine] = useState('');
  useEffect(() => {
    if (!voiceOn) {
      return undefined;
    }
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        setVoiceEpoch((n) => n + 1);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [voiceOn]);
  const insertVoice = useCallback((text: string) => {
    const el = inputRef.current;
    setInput((v) => {
      const at = insertAt(v, text, el?.selectionStart, el?.selectionEnd);
      window.setTimeout(() => {
        el?.focus();
        el?.setSelectionRange(at.caret, at.caret);
      }, 0);
      return at.value.slice(0, 2000);
    });
  }, []);

  const status = useSWR(
    assistantOpen && deps.client ? ['agenticmrs:assistant-status', deps.client.kind] : null,
    () => deps.client!.status(),
    {
      shouldRetryOnError: false,
      revalidateOnFocus: false,
    },
  );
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
    t(
      'assistChartOnly',
      'In this chart I only work on {{name}}. To ask about another patient or a list, leave the chart first.',
      {
        name: patientName || t('thisPatientLower', 'this patient'),
        interpolation: { escapeValue: false },
      },
    );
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
    // TASK-0038 #6: answered from this chart's own lists on the phone (no AI call, nothing written)
    if (context.patientUuid && isWhatChangedQuestion(message)) {
      uiStore.addMessage(changesAnswer(changes, context.patientUuid, t));
      return;
    }
    // TASK-0039 #13: a child's growth, answered from the WHO centiles the chart shows (no AI call, nothing written)
    const growthRows = (chart?.vitals ?? []).filter((v) => /-for-age$/.test(v.name));
    if (context.patientUuid && growthRows.length && isGrowthQuestion(message)) {
      const flagged = growthRows.filter((v) => /below|above/.test(v.value));
      uiStore.addMessage({
        role: 'app',
        patientUuid: context.patientUuid,
        text: [
          flagged.length
            ? t('growthAnswerFlagged', 'Outside the WHO cut-offs: {{list}}.', {
                list: flagged.map((v) => `${v.name} (${v.value})`).join('; '),
                interpolation: { escapeValue: false },
              })
            : t('growthAnswerOk', 'All growth measures are inside the WHO cut-offs.'),
          t('growthAnswerAll', 'Latest: {{list}}.', {
            list: growthRows
              .map((v) => `${v.name} ${v.value}${v.date ? ` (${formatDisplayDate(v.date)})` : ''}`)
              .join('; '),
            interpolation: { escapeValue: false },
          }),
        ].join(' '),
        links: [
          {
            label: t('linkGrowth', 'Growth'),
            to: `/patient/${encodeURIComponent(context.patientUuid)}/vitals/history`,
          },
        ],
      });
      return;
    }
    setBusy(true);
    try {
      if (!deps.client) {
        throw new Error('no client');
      }
      const { res, refused } = lockToPatient(
        await deps.client.assist({ message, context: chart ? { ...context, chart } : context }),
        context.patientUuid,
      );
      setLastFailed(false);
      const actions = groupLabDrafts(res.actions);
      uiStore.addMessage({
        role: 'assistant',
        text: res.reply,
        source: res.source,
        provider: res.provider,
        actions,
        patientUuid: context.patientUuid,
        ...answerLinks(message, actions),
      });
      chartOnlyNotice(refused);
    } catch {
      setLastFailed(true);
      if (deps.fallback) {
        const { res, refused } = lockToPatient(await deps.fallback.assist({ message, context }), context.patientUuid);
        const actions = groupLabDrafts(res.actions);
        uiStore.addMessage({
          role: 'assistant',
          text: res.reply,
          source: res.source,
          actions,
          patientUuid: context.patientUuid,
          fallback: true,
          ...answerLinks(message, actions),
        });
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
        uiStore.addMessage({
          role: 'app',
          text: t('assistPick', 'Several patients match "{{query}}". Pick one:', { query: res.query }),
          picks: res,
        });
      } else {
        uiStore.addMessage({ role: 'app', text: res.text, level: res.level });
      }
    } catch {
      uiStore.addMessage({
        role: 'app',
        level: 'warning',
        text: t('assistSearchFailed', "That didn't work. Check your connection and try again."),
      });
    } finally {
      setRunning(null);
    }
  };

  const contextLabel =
    patientName ||
    (context.patientUuid
      ? t('patient', 'Patient')
      : t(`screen_${context.screen}`, context.screen.charAt(0).toUpperCase() + context.screen.slice(1)));

  let banner: React.ReactNode = null;
  if (!online) {
    banner = (
      <Alert
        level="info"
        role="status"
        title={t('assistOffline', 'Offline. The assistant needs a connection. Other screens still work.')}
      />
    );
  } else if (state === 'off') {
    banner = (
      <Alert level="neutral" title={t('assistOff', 'AI is off.')}>
        {t('assistOffBody', 'Simple commands still work (rules). A system administrator can turn AI on in the ai-gateway settings.')}
      </Alert>
    );
  } else if (state === 'unreachable' || lastFailed) {
    banner = (
      <Alert level="warning" role="alert" title={t('assistUnreachable', "The assistant service isn't answering.")}>
        {deps.fallback
          ? t(
              'assistUnreachableRules',
              'Simple commands still work on this phone (rules). For anything else, use the menu.',
            )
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
          <div
            className={classNames(kitStyles.chipScroller, styles.chips)}
            role="group"
            aria-label={t('suggestions', 'Suggestions')}
          >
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
            {voiceOn ? (
              <AssistantVoice
                key={`${pathname}#${voiceEpoch}`}
                onText={insertVoice}
                disabled={!canType}
                maxSeconds={voiceMaxSeconds(config)}
                statusId={voiceStatusId}
                onStatus={setVoiceLine}
              />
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
            <Button
              type="submit"
              variant="primary"
              iconOnly
              disabled={!canType || busy || !input.trim()}
              aria-label={t('send', 'Send')}
            >
              <SendIcon />
            </Button>
          </div>
          {voiceOn ? (
            <p id={voiceStatusId} role="status" aria-live="polite" className={styles.voiceStatus}>
              {voiceLine}
            </p>
          ) : null}
          <p className={styles.voiceNote}>
            {t('assistFootnote', 'The assistant suggests; you confirm. It never saves to the chart.')}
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
              ? t(
                  'assistIntroPatient',
                  'Say what you measured or want to note for this patient. I fill in a draft; you check it and tap Save.',
                )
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
            {m.links?.length ? (
              <div className={styles.links} role="group" aria-label={t('openFromAnswer', 'Open')}>
                {m.links.map((l) => (
                  <Button
                    key={l.to}
                    variant="moss"
                    size="sm"
                    disabled={m.patientUuid !== context.patientUuid}
                    onClick={() => {
                      uiStore.closeAssistant();
                      navigate(l.to);
                    }}
                  >
                    {l.label}
                  </Button>
                ))}
              </div>
            ) : null}
            {m.role === 'assistant' ? (
              <SourceLine source={m.source} fallback={m.fallback} provider={m.provider} />
            ) : null}
            {m.actions?.map((a, i) => {
              const key = `${m.id}-${i}`;
              const stale = PATIENT_SCOPED.has(a.tool) && m.patientUuid !== context.patientUuid;
              return (
                <ActionCard
                  key={key}
                  action={a}
                  stale={stale}
                  running={running === key}
                  onRun={() => run(m, a, key)}
                  meds={medHistory.data}
                  allergies={inChart ? { patientUuid: context.patientUuid!, list: allergies } : undefined}
                  notForRole={!cardAllowed(a, showButton, personaPolicy)}
                  sendForCosign={cardsSendForCosign(showButton)}
                />
              );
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
          <div
            className={classNames(styles.msg, styles.msg_assistant)}
            role="status"
            aria-label={t('thinking', 'Thinking…')}
          >
            <div className={classNames(styles.bubble, styles.thinking)} aria-hidden="true">
              <i />
              <i />
              <i />
            </div>
            {slow ? (
              <span className={styles.source}>
                {t('stillThinking', 'Still working… this can take up to 30 seconds.')}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}
