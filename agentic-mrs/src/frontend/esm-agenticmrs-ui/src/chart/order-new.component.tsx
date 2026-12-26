/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import type { TFunction } from 'i18next';
import { useNone } from '../hooks/useNone';
import { SECOND_STEP_MS, within } from '../utils/within';
import { formatClinicalDateTime } from '../utils/format';
import { NotConfirmed } from '../components/not-confirmed.component';
import { isNotConfirmed } from '../utils/settle';
import { type SaveError, SaveErrorAlert, toSaveError } from '../patient-summary/edit-common';
import { useSaveSpot } from '../hooks/useSaveSpot';
import { useCardUuid } from '../assistant/card-uuid';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { usePatient, useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import { AllergyChip, AllergyNotice } from '../components/allergy-state.component';
import { allergiesComplete, checkAllergiesLater } from '../components/late-allergy-check.component';
import BottomActionBar from '../components/bottom-action-bar.component';
import ActionBarWithError from '../components/action-bar-error.component';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import { SectionError } from '../components/section.component';
import {
  NoActiveVisit,
  type VisitStartProps,
  unlessDeceased,
  useVisitStart,
} from '../components/visit-sheets.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { ChoiceList, Field, List, ListRow, Segmented, SkeletonList, SwitchRow, TextAreaField } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import type { OrderDraftWords } from '../assistant/contract';
import { useAssistantDraftEvent } from '../assistant/use-assistant-draft';
import {
  type BasketDraft,
  type BasketItem,
  type UnconfirmedTemplate,
  type CodedOption,
  type DrugItem,
  type LabTest,
  type OrderDraft,
  type OrderEntryConfig,
  type OrderSetItem,
  type ExistingOrder,
  type PrefillMode,
  type ReplacesOrder,
  type Urgency,
  draftFromExisting,
  dosingLine,
  formatAmount,
  prefillPath,
  useExistingOrder,
  basketFromSet,
  basketLine,
  buildBasketPayload,
  matchLabTest,
  matchOption,
  rankLabMatches,
  withLabDisplayName,
  newBasketId,
  signOrder,
  useDrugFacts,
  useDrugSearch,
  useVisibleLabOrderables,
  useLabTestsByAnyName,
  useOrderEntryConfig,
  useAllOrderSets,
  latestByConcept,
} from '../resources/orders.resource';
import { formatValueDisplayUnit } from '../utils/units';
import { ageInWords } from '../patient-summary/stale';
import {
  type ActiveVisit,
  type AllergyItem,
  useActiveVisit,
  useAllergies,
} from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { httpStatus, isSupervisorRefusal, isAlreadyActiveOrder } from '../utils/errors';
import { isSaveConflict, saveOnce, saveOnceAndRenew } from '../utils/client-uuid';
import { useClientUuid, useSaveOutcomeCopy } from '../hooks/useClientUuid';
import { ownedBy, verifyEncounter } from '../resources/verify.resource';
import { buildVisitNotePayload, saveVisitNote, withNoteUuids } from '../resources/notes.resource';
import { DecidedOtherwise, DecisionNotConfirmed, decideOnce, decisionText } from '../resources/decide-once';
import { ALLERGIES_STAY, isAllergyKey, isNotesListKey, isOrderListKey, useRevalidatePatient } from '../resources/revalidate';
import PatientHeader from '../screens/patient-header.component';
import { useOrderBlocker } from './order-blocker';
import { type OrderItem, useActiveOrders, usePatientLabResults } from '../resources/chart-lists.resource';
import { formatDisplayDate } from '../utils/format';
import {
  type AllergyClass,
  type AllergyHit,
  type OverrideReason,
  OVERRIDE_REASONS,
  allergyHits,
  normaliseAllergyClasses,
  overrideNote,
} from '../utils/allergy-match';
import styles from './chart.scss';
import {
  type ReferralLetter,
  printHtml,
  PaperGapNote,
  allergyGap,
  gapLines,
  gapOf,
  gapsOnScreen,
  referralNoteText,
  usePaperGapWords,
  referralPrintHtml,
  useRxHeader,
} from './patient-instructions.component';
import { useShowButton } from '../shell/buttons';
import { newOrderKindsFor, newOrderStartKind, orderEntry, usePersonaPolicy } from '../shell/persona-policy';
import { canDecide, isMySubmission, useCosignFeature } from '../components/cosign.component';
import { useConsultFeature } from '../components/consult.component';
import { requestConsultPath } from '../screens/consult-lists.component';
import { CosignerPicker } from '../components/cosigner-picker.component';
import { type SupervisorFeature, useSupervisorFeature } from '../components/supervisor.component';
import { SupervisorChooser, SupervisorGate, useSupervisorBlockedText } from '../components/supervisor-picker.component';
import {
  type Cosigner,
  NOTE_MAX,
  basketItemsFromPending,
  cosignPendingOrder,
  fetchPendingOrder,
  pendingBasket,
  type RawPendingOrder,
  pendingErrorText,
  refusalWords,
  submitPendingOrder,
  usePendingOrder,
  usePendingOrderWritten,
} from '../resources/pending-order.resource';
import { goUpTo } from '../hooks/useLeaveGuard';
import { exitForm, useLeaveGuard } from '../hooks/useLeaveGuard';
import { PaediatricWeightLine } from './paediatric-dose.component';
import { ChipButton, ChipChoices, ChipPick } from '../components/chip-pick.component';
import { DoseCheckNotice, type DoseFix } from '../components/dose-check.component';
import {
  type OrderingFeature,
  orderingBlockedText,
  orderingNoticeTail,
  orderingNoticeText,
  orderingOffNote,
  orderingRefusal,
  orderingRefusalText,
  useOrderingStatus,
} from '../resources/ordering-status.resource';
import {
  KB_ORDER_DEFAULTS,
  type OrderDefaults,
  type ResolvedSentence,
  doseNotice,
  drugPrefill,
  durationDays,
  quantityAfterCorrection,
  resolveOption,
  resolveOptions,
  sentencesFor,
  useFrequencyPerDay,
  workedOutQuantity,
} from '../resources/order-defaults';
import {
  type OrderTemplate,
  type TemplatePick,
  type TemplatePickKey,
  numberText,
  readTemplates,
  sameTemplateName,
  templatePicks,
  useTemplatePicks,
} from '../resources/order-templates.resource';

// New order (TASK-0020, docs/design/screens/orders-results.md "New order"): lab test or medicine -> review card ->
// "Sign order" (ONE explicit tap, ONE POST). Options come only from the server; no dose or frequency is ever suggested.
// TASK-0030: tabs Labs / Sets / Meds / Other, an order basket (several orders reviewed and signed together: one
// confirm, one encounter), order sets (core order_set) that fill the basket, and "Other" free-text orders.
// BUG-0078 (tap budget 12 for a lab + a tablet): the picked medicine fills its own dose unit, dispensing unit and route
// (drug record + knowledgebase form -> route); one-tap chips for the common choices (knowledgebase shortlists of the
// server's options) with "More" for the rest; quantity worked out from the clinician's own entries; knowledgebase order
// sentences as tap-to-fill chips (none pre-selected). The basket is one list: "Add another" (docked) or switching tab
// puts the finished order in it; Review -> Sign stays the only way to order.

// TASK-0039 #17: 'referral' = a referral letter (no referral order type in this distro yet: saved as a visit note)
type Kind = 'lab' | 'set' | 'drug' | 'other' | 'referral';

/** The unit's short name ("mg") when the old order carried it, else the server's name. */
const unitWord = (u: CodedOption & { short?: string }) => u.short ?? u.display;

interface DrugFields {
  dose: string;
  doseUnits: string;
  route: string;
  frequency: string;
  duration: string;
  durationUnits: string;
  quantity: string;
  quantityUnits: string;
  asNeeded: boolean;
  /** BUG-0354: what the order being renewed / changed says it is needed for. Copied, never typed here. */
  asNeededFor: string;
}

const EMPTY_FIELDS: DrugFields = {
  dose: '',
  doseUnits: '',
  route: '',
  frequency: '',
  duration: '',
  durationUnits: '',
  quantity: '',
  quantityUnits: '',
  asNeeded: false,
  asNeededFor: '',
};

/** TASK-0039 #1: the override choices as shown (the stored words are OVERRIDE_REASON_TEXT, utils/allergy-match.ts). */
const OVERRIDE_REASON_LABELS: Record<OverrideReason, string> = {
  'tolerated-before': 'Has taken it before without a reaction',
  'benefit-outweighs-risk': 'Benefit outweighs the risk',
  'not-true-allergy': 'Not a true allergy (intolerance or side effect)',
  'will-monitor': 'Will give with monitoring',
  other: 'Other reason',
};

/** The order text without the name in front ("Amlodipine: 5 mg, oral, daily" -> "5 mg, oral, daily"). */
const tidyLine = (detail: string, name: string) =>
  detail.replace(new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:?\\s*`, 'i'), '').trim();

/** TASK-0070: what went wrong on Send for cosign (`sending`) or on Edit and cosign (copy guide 3.1: what, then what next). */
function cosignErrorText(
  e: { kind: 'failed' | 'forbidden' | 'refused' | 'duplicate' | 'conflict' | 'unknown' | 'ordering'; detail?: string; text?: string },
  sending: boolean,
  t: (k: string, d: string, o?: Record<string, unknown>) => string,
): string {
  const detail = { detail: e.detail ?? '', interpolation: { escapeValue: false } };
  if (sending) {
    switch (e.kind) {
      case 'forbidden':
        return t('sendCosignForbidden', "You don't have access to send orders for cosign. Ask your clinic admin if you need it.");
      case 'conflict':
        return t('sendCosignConflict', 'Not sent. The server could not confirm it, so it was not sent again. Check Tasks, Sent for cosign, then tap Send to try once more.');
      case 'duplicate':
        return t('sendCosignDuplicate', 'Not sent. This medicine is already active for the patient. Edit it or remove it.');
      case 'refused':
        return e.detail
          ? t('sendCosignRefused', 'Not sent. The server said: {{detail}}', detail)
          : t('sendCosignRefusedPlain', 'Not sent. The server refused it. Check the orders and the cosigning doctor, then try again.');
      case 'unknown':
        return t('sendCosignNotConfirmed', 'Not confirmed. The server did not answer, so this may already be sent. Your entries are kept. Tap Send again: it checks first and never sends twice.');
      default:
        return t('sendCosignFailed', 'Not sent. The server did not respond. Your entries are kept. Try again: it is sent once, so it is never sent twice.');
    }
  }
  switch (e.kind) {
    case 'forbidden':
      return t('cosignForbidden', "You can't do this for this order. Only the doctor it was sent to (or a clinic admin) can cosign or return it, and only the sender can withdraw it.");
    case 'duplicate':
      return t('cosignDuplicate', 'Not cosigned. This medicine is already active for the patient. Edit it, or go back and return it.');
    case 'refused':
    case 'conflict':
      return e.detail
        ? t('cosignRefusedDetailEdit', 'Not cosigned. The server said: {{detail}}', detail)
        : t('cosignRefusedEdit', 'Not cosigned. The server refused it. Check the orders, then try again.');
    default:
      return t('cosignFailed', 'Not done. The server did not respond. Try again: a second try does not place the orders twice.');
  }
}

const pos = (s: string) => {
  const n = Number(s);
  return s.trim() !== '' && Number.isFinite(n) && n > 0 ? n : undefined;
};

export interface NewOrderViewProps {
  patientUuid: string;
  patient?: BannerPatient;
  patientLoading?: boolean;
  visit: TrackedResult<ActiveVisit | null>;
  allergies: TrackedResult<Array<AllergyItem>>;
  online: boolean;
  providerUuid?: string;
  orderConfig: TrackedResult<OrderEntryConfig>;
  labTests: TrackedResult<Array<LabTest>>;
  /** Drug search hook (GET /drug?q=). Injected so the view can be shown and tested with fixtures. */
  useDrugs: (query: string) => TrackedResult<Array<DrugItem>>;
  /** TASK-0030: order sets (core order_set). Absent = no Sets tab. */
  orderSets?: TrackedResult<Array<OrderSetItem>>;
  /** Words from the assistant (draft_order). Prefill only; the Sign order tap is still required. */
  draft?: OrderDraftWords;
  /**
   * TASK-0037: the chart assistant's renew / change dose words, with `prefill` (?renew= / ?change=). For a dose change
   * the NEW dose (and a unit / frequency the clinician said) replaces the old one in the form; Review still shows
   * Was / Now and only Sign writes.
   */
  medChange?: {
    name: string;
    change: 'renew' | 'change_dose' | 'stop';
    dose?: number;
    doseUnit?: string;
    frequency?: string;
  };
  visitStart?: VisitStartProps;
  /** Start on Lab test or Medicine (TASK-0022: "Add medicine" on the summary opens ?kind=drug); TASK-0039: or Referral. */
  initialKind?: 'lab' | 'drug' | 'referral';
  /** TASK-0039 #17: saves the referral letter (visit note) — the "Save referral" tap. Absent = no Referral tab. */
  /** `firstVersion`: a lost earlier try is what is on the server, without the later changes (BUG-0449). */
  onSaveReferral?: (text: string) => Promise<{ firstVersion?: boolean } | void>;
  /** TASK-0072: the Refer tab offers "Request a consult" (inside this clinic) when this is given. */
  onRequestConsult?: () => void;
  /**
   * The ONE write: called only from the review card's primary tap, with every basket order (one encounter). TASK-0070:
   * in `send` mode that tap is Send for cosign and `extra` carries the chosen cosigner and the note.
   */
  onSign: (orders: Array<BasketDraft>, extra?: { cosigner?: Cosigner; note?: string }) => Promise<void>;
  /**
   * TASK-0070: how the review step ends. `sign` (default) = Sign order. `send` = Send for cosign (a cosign persona: the
   * cosigner box + an optional note; nothing is ordered until a doctor cosigns). `cosign` = Edit and cosign (a doctor
   * changing a nurse's pending order; the tap cosigns it).
   */
  reviewMode?: 'sign' | 'send' | 'cosign';
  /** TASK-0070 `send`: where the cosigner box reads from (module path; the visit for its default). */
  cosignPicker?: { path?: string; visitUuid?: string };
  /** TASK-0070: basket lines to start with (Edit and cosign, Edit and resend), applied once; the screen opens on Review. */
  seedBasket?: Array<BasketItem>;
  /** TASK-0070: a line above the form saying whose order this is (and a returned order's reason). */
  seedNote?: React.ReactNode;
  /**
   * TASK-0036 #3/#7/#18: opened from an existing order (Renew / Change dose / Order again). Renew and Order again land on
   * Review with the same values in the basket; Change dose opens the form prefilled. Nothing is written before Sign.
   */
  prefill?: { mode: PrefillMode; order: TrackedResult<ExistingOrder> };
  /** TASK-0036 #11: the patient's active orders: picking the same medicine or test shows an "already active" note (never blocks). */
  activeOrders?: Array<OrderItem>;
  /** BUG-0545: how the read of the active orders stands (the referral letter lists the medicines). */
  activeOrdersRead?: { error?: unknown; updating?: boolean; retry?: () => void };
  /** Order type of drug orders (config): which active orders are medicines. */
  drugOrderTypeUuid?: string;
  /** "Other" free-text orders' concept (config): Order again of an Other order. */
  otherConceptUuid?: string;
  /** Open this screen again for an active order (the already-active note's Renew / Change dose). */
  onOpenExisting?: (mode: PrefillMode, orderUuid: string) => void;
  /** TASK-0039 #1: drug classes (knowledgebase, via config) for the allergy check; absent = same-name matching only. */
  allergyClasses?: Array<AllergyClass>;
  /** TASK-0039 #12: short lab names by concept uuid (knowledgebase), shown instead of the long concept name. */
  labDisplayNames?: Record<string, string>;
  /** TASK-0039 #8: several lab tests from one assistant card: all go in the basket, then Review (one Sign). */
  drafts?: Array<OrderDraftWords>;
  /** TASK-0042 #9: the patient's lab results ("Last: …" on order-set rows); called only while a set is open. */
  useLastResults?: () => LastResults;
  /**
   * BUG-0078: knowledgebase order defaults (form -> route, chip shortlists, order sentences). Absent = no route prefill,
   * no chips (every choice in the full picker), no sentences; the dose / dispensing unit still come from the drug record.
   */
  orderDefaults?: OrderDefaults;
  /** BUG-0078: times a day per order frequency uuid (server), for the worked-out quantity. Absent = typed by hand. */
  frequencyPerDay?: Record<string, number>;
  /**
   * TASK-0071: a mid-level's supervising doctor. While it blocks, Sign order / Cosign / Save referral are off with
   * "Choose your supervising doctor first" and a button that opens the picker over the form. Not for Send for cosign.
   */
  supervisor?: SupervisorFeature;
  /**
   * TASK-0084: the admin-built order templates of the picked medicine / test / Other (stock ordertemplates REST, fetched
   * per orderable). Absent = no template chips. Templates only prefill: never pre-selected, Review + Sign unchanged.
   */
  /** BUG-0397: strength and form of medicines that came without them (hook; none = no dose notice for those). */
  useDrugFacts?: (uuids: Array<string>) => Record<string, DrugItem>;
  useOrderTemplatePicks?: (key: TemplatePickKey | null) => TemplateRows;
  /** BUG-0527: the same list straight from the server, asked for on a tap when the list on screen may be out of date. */
  readOrderTemplates?: (key: TemplatePickKey) => Promise<Array<OrderTemplate>>;
  /**
   * TASK-0085 (episodes >= 1.9.1): the signed-in user's own ordering status (GET /ordering/status, read on open). When an
   * administrator turned ordering off, a banner says why and Sign / Send for cosign / Cosign are off; licence / DEA
   * notices are a note only. Absent / no status = as before (the server still refuses on Sign).
   */
  ordering?: OrderingFeature;
}

type TemplateRows = Pick<TrackedResult<Array<OrderTemplate>>, 'data' | 'error'> & Partial<Pick<TrackedResult<unknown>, 'savedAt' | 'updating' | 'retry'>>;
/** BUG-0541: the dose (medicine), the instructions (lab) or the words (other) of an order, to see that it was edited. */
const doseOf = (d: BasketDraft) => (d.kind === 'drug' ? `${d.dose}|${d.doseUnits.uuid}` : d.kind === 'lab' ? (d.instructions ?? '').trim() : d.text);
const NO_TEMPLATE_PICKS: TemplateRows = { data: undefined, error: undefined };
const noTemplatePicks = () => NO_TEMPLATE_PICKS;
const NO_DRUG_FACTS: Record<string, DrugItem> = {};
const noDrugFacts = () => NO_DRUG_FACTS;
type TplField = 'dose' | 'doseUnits' | 'route' | 'frequency' | 'duration' | 'quantity' | 'asNeeded' | 'instructions' | 'urgency' | 'text';

/** TASK-0042 #9: what the order-set rows need from the patient's results. */
export interface LastResults {
  data?: Array<{ conceptUuid?: string; value?: number | string; unit?: string; effective?: string }>;
  error?: Error;
  /** More results exist on the server: "no result" cannot be said. */
  hasMore?: boolean;
}

/**
 * TASK-0042 #9: order-set members as tick rows (48 px), each with when it was last done ("Last: 7.4 % · 10 Sep 2026,
 * 3 months ago"). Only what was loaded is said: no result in a complete list = "No result on file"; otherwise nothing.
 */
function SetMemberPicks({
  members,
  picked,
  onToggle,
  useLastResults,
}: {
  members: OrderSetItem['members'];
  picked: ReadonlySet<string>;
  onToggle: (uuid: string) => void;
  useLastResults?: () => LastResults;
}) {
  const { t } = useTranslation();
  const none = useNone(); // BUG-0496
  const results = (useLastResults ?? noResults)();
  const last = latestByConcept(results.data, members.filter((m) => m.kind === 'lab').map((m) => m.conceptUuid));
  const kindWord = (k: string) =>
    k === 'lab' ? t('ordersLabs', 'Labs') : k === 'drug' ? t('setMedNeedsDose', 'Meds · you add the dose') : t('otherOrders', 'Other');
  return (
    <fieldset style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
      <legend className={kitStyles.small} style={{ padding: '0 0 4px' }}>
        {t('setTickLegend', 'In this set. Untick what you do not want to order.')}
      </legend>
      {members.map((m) => {
        const r = m.kind === 'lab' ? last[m.conceptUuid] : undefined;
        const lastLine = r
          ? t('setLastDone', 'Last: {{value}} · {{date}}, {{ago}}', {
              value: formatValueDisplayUnit(r.value, r.unit),
              date: formatDisplayDate(r.effective),
              ago: ageInWords(r.effective, t),
              interpolation: { escapeValue: false },
            })
          : m.kind === 'lab' && results.data && !results.hasMore && !results.error && !none.unsure
            ? t('setNoResult', 'No result on file')
            : undefined;
        return (
          <label key={m.uuid} className={styles.t42bSetPick}>
            <input type="checkbox" checked={picked.has(m.uuid)} onChange={() => onToggle(m.uuid)} />
            <span className={styles.t42bSetPickText}>
              <span>{m.name}</span>
              <span className={kitStyles.small}>{[kindWord(m.kind), lastLine].filter(Boolean).join(' · ')}</span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

const noResults = (): LastResults => ({});

export function NewOrderView({
  patientUuid,
  patient,
  patientLoading,
  visit,
  allergies,
  online,
  providerUuid,
  orderConfig,
  labTests: rawLabTests,
  useDrugs,
  orderSets,
  draft: draftProp,
  medChange,
  visitStart,
  initialKind,
  onSign,
  prefill,
  activeOrders,
  activeOrdersRead,
  drugOrderTypeUuid,
  otherConceptUuid,
  onOpenExisting,
  allergyClasses = [],
  labDisplayNames,
  drafts: draftsProp,
  onSaveReferral: onSaveReferralProp,
  onRequestConsult,
  useLastResults,
  orderDefaults,
  frequencyPerDay,
  reviewMode = 'sign',
  cosignPicker,
  seedBasket,
  seedNote,
  supervisor,
  useOrderTemplatePicks = noTemplatePicks,
  readOrderTemplates,
  useDrugFacts = noDrugFacts,
  ordering,
}: NewOrderViewProps) {
  const showButton = useShowButton();
  const sending = reviewMode === 'send';
  const cosigning = reviewMode === 'cosign';
  // TASK-0062: Save referral has its own switch (doctor, mid-level, admin); no switch = no Refer tab, so Print goes too
  const onSaveReferral = showButton('referral.save') ? onSaveReferralProp : undefined;
  // TASK-0067: only the tabs whose order type the persona may order (order_policy.order_types; pharmacist = Medicines).
  // A ?kind= link, an assistant draft or an existing order of another type falls back to the first allowed tab.
  const policy = usePersonaPolicy();
  const orderTypesKey = policy.orderTypes.join(',');
  const kinds = useMemo(
    () => newOrderKindsFor(policy).filter((k) => (k !== 'set' || orderSets) && (k !== 'referral' || onSaveReferral)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [orderTypesKey, Boolean(orderSets), Boolean(onSaveReferral)],
  );
  const kindAllowed = (k: Kind) => kinds.includes(k);
  const draft = draftProp && kindAllowed(draftProp.kind) ? draftProp : undefined;
  const drafts = useMemo(
    () => draftsProp?.filter((d) => kinds.includes(d.kind)),
    [draftsProp, kinds],
  );
  const { t } = useTranslation();
  const navigate = useNavigate();
  // TASK-0039 #12: the knowledgebase's short names ("HbA1c") in search, basket and review; the long name as a sub-line
  const labTests = useMemo(
    () =>
      rawLabTests.data && labDisplayNames
        ? { ...rawLabTests, data: rawLabTests.data.map((x) => withLabDisplayName(x, labDisplayNames)) }
        : rawLabTests,
    [rawLabTests, labDisplayNames],
  );
  const name = patient ? displayName(patient) : '';
  const listPath = `/patient/${encodeURIComponent(patientUuid)}/orders`;
  const [kind, setKind] = useState<Kind>(() => newOrderStartKind(draft?.kind ?? initialKind, kinds));
  const [query, setQuery] = useState(draft?.name ?? '');
  const [test, setTest] = useState<LabTest | null>(null);
  const [drug, setDrug] = useState<DrugItem | null>(null);
  const [urgency, setUrgency] = useState<Urgency>(draft?.urgency === 'stat' ? 'STAT' : 'ROUTINE');
  const [f, setF] = useState<DrugFields>({
    ...EMPTY_FIELDS,
    dose: draft?.dose ? String(draft.dose) : '',
    duration: draft?.duration ? String(draft.duration) : '',
  });
  const [instructions, setInstructions] = useState('');
  const [otherText, setOtherText] = useState('');
  // TASK-0039 #17: referral letter
  const [ref, setRef] = useState<ReferralLetter>({ to: '', reason: '', urgency: 'routine', summary: '' });
  const [refState, setRefState] = useState<'edit' | 'saving' | 'saved' | 'firstSaved' | 'unknown' | 'failed'>('edit');
  const [refError, setRefError] = useState<SaveError | null>(null);
  const { header: rxHead, allergyStatus: rxStatus, retryGaps } = useRxHeader(patientUuid, patient, kind === 'referral');
  // the screen's own allergy list (already loaded and shown on this screen) is the one the letter names
  const letterHead: typeof rxHead = {
    ...rxHead,
    allergies: (allergies.data ?? []).map((a) => a.allergen),
    allergyStatus: allergies.data?.length ? 'list' : allergies.data && !allergies.updating && rxHead.allergyStatus === 'none' ? 'none' : 'unknown',
    gaps: { ...(({ allergies: _a, allergiesSome: _s, ...rest }) => rest)(rxHead.gaps ?? {}), ...allergyGap(allergies, rxStatus) },
  };
  const gapWords = usePaperGapWords();
  const [basket, setBasket] = useState<Array<BasketItem>>([]);
  /** Basket line being completed (an order-set medicine without its dose yet). */
  const [completing, setCompleting] = useState<string | null>(null);
  const [pickedSet, setPickedSet] = useState<OrderSetItem | null>(null);
  // TASK-0042 #9: ticked members of the picked set (every member ticked when a set is picked)
  const [setPicks, setSetPicks] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    setSetPicks(new Set((pickedSet?.members ?? []).map((m) => m.uuid)));
  }, [pickedSet]);
  const [step, setStep] = useState<'edit' | 'review'>('edit');
  // BUG-0416: Review and the form are two screens in one: each opens at its top (clear of the docked header), with the
  // focus on its heading. Before, Review kept the form's scroll position and opened with its first lines out of sight.
  const formHead = useRef<HTMLHeadingElement>(null);
  const reviewHead = useRef<HTMLHeadingElement>(null);
  const shownStep = useRef(step);
  const [showErrors, setShowErrors] = useState(false);
  const [signing, setSigning] = useState(false);
  const [signError, setSignError] = useState<{
    kind: 'failed' | 'forbidden' | 'refused' | 'duplicate' | 'conflict' | 'unknown' | 'ordering';
    /** The server's own words (never a raw code). */
    detail?: string;
    /** BUG-0417: the whole message, for a refusal this app knows. */
    text?: string;
  } | null>(null);
  // TASK-0070: Send for cosign
  const [cosigner, setCosigner] = useState<Cosigner | null>(null);
  const [cosignNote, setCosignNote] = useState('');
  const [cosignerMissing, setCosignerMissing] = useState(false);
  const drugs = useDrugs(kind === 'drug' && !drug ? query : '');
  const applied = useRef({ config: false, test: false, drug: false, prefill: false, medChange: false });
  const cfg = orderConfig.data;
  /** TASK-0036: the form's medicine replaces this active order (renew / change dose -> REVISE). */
  const [replaces, setReplaces] = useState<ReplacesOrder | null>(null);
  /** The existing order's own coded values, for options the server's order-entry lists may not hold any more. */
  const [extraOpts, setExtraOpts] = useState<Array<CodedOption>>([]);
  const [prefillNote, setPrefillNote] = useState<'ended' | 'incomplete' | 'notForRole' | null>(null);
  const doseRef = useRef<HTMLInputElement>(null);
  const [focusDose, setFocusDose] = useState(false);
  const qtyRef = useRef<HTMLInputElement>(null);
  const [focusQty, setFocusQty] = useState(false);
  // BUG-0078: after a tab tap / "Add another" the search box has the focus (no extra tap to reach it)
  const searchRef = useRef<HTMLInputElement>(null);
  const [focusSearch, setFocusSearch] = useState(false);
  useEffect(() => {
    if (focusDose && doseRef.current) {
      doseRef.current.focus();
      setFocusDose(false);
    }
    if (focusQty && qtyRef.current) {
      qtyRef.current.focus();
      setFocusQty(false);
    }
    if (focusSearch) {
      // set in the same render as the tab / basket change: the box is there now or not at all (a picked item)
      searchRef.current?.focus();
      setFocusSearch(false);
    }
  });
  // before the focus effect above, so a field that asks for the focus scrolls itself into view from the top
  useLayoutEffect(() => {
    if (shownStep.current !== step) {
      window.scrollTo?.(0, 0);
    }
  }, [step]);
  useEffect(() => {
    if (shownStep.current === step) {
      return;
    }
    shownStep.current = step;
    setSignError(null); // a refusal belongs to the Review it was tapped on
    // a field that has to be filled in (the dose, the quantity after a correction) keeps the focus it asked for
    if (!focusDose && !focusQty && !focusSearch) {
      (step === 'review' ? reviewHead : formHead).current?.focus({ preventScroll: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on a step change only
  }, [step]);
  /** BUG-0078: the clinician typed the quantity (or it came with an old order): it is never worked out over them. */
  const [qtyTouched, setQtyTouched] = useState(false);
  /** BUG-0078: "Other" duration: the number + unit fields instead of the duration chips. */
  const [durOther, setDurOther] = useState(false);
  /** BUG-0078: the medicine whose own values (form -> units, route) are still to be filled in, once the options load. */
  const prefillDrug = useRef<string | null>(null);
  /** BUG-0078: which fields came from the medicine (said under the form, so the clinician checks them). */
  const [fromDrug, setFromDrug] = useState<Array<'doseUnits' | 'route' | 'quantityUnits'>>([]);

  /** A draft -> the form (Change dose, or Edit from the review card). */
  const loadIntoForm = (d: BasketDraft) => {
    setShowErrors(false);
    setCompleting(null);
    setQuery('');
    if (d.kind === 'lab') {
      setKind('lab');
      setTest({ uuid: d.test.uuid, display: d.test.display, panel: false });
      setUrgency(d.urgency);
      setInstructions(d.instructions ?? '');
      setReplaces(null);
      return;
    }
    if (d.kind === 'other') {
      setKind('other');
      setOtherText(d.text);
      setUrgency(d.urgency);
      setReplaces(null);
      return;
    }
    setKind('drug');
    setDrug(d.drug);
    setExtraOpts((x) => [...x, d.doseUnits, d.route, d.frequency, d.durationUnits, d.quantityUnits]);
    setF({
      dose: String(d.dose),
      doseUnits: d.doseUnits.uuid,
      route: d.route.uuid,
      frequency: d.frequency.uuid,
      duration: String(d.duration),
      durationUnits: d.durationUnits.uuid,
      quantity: String(d.quantity),
      quantityUnits: d.quantityUnits.uuid,
      asNeeded: d.asNeeded,
      asNeededFor: d.asNeededCondition ?? '',
    });
    setQtyTouched(true);
    setInstructions(d.instructions ?? '');
    setReplaces(d.replaces ?? null);
  };

  // TASK-0036: opened from an existing order -> basket (renew / order again) or form (change dose), once
  const existing = prefill?.order.data;
  useEffect(() => {
    if (!prefill || !existing || applied.current.prefill) {
      return;
    }
    applied.current.prefill = true;
    // TASK-0067: an order of a type this persona may not order (pharmacist: a test) is not copied; the form stays empty
    const existingKind: Kind =
      existing.type === 'drugorder' ? 'drug' : otherConceptUuid && existing.conceptUuid === otherConceptUuid ? 'other' : 'lab';
    if (!kindAllowed(existingKind)) {
      setPrefillNote('notForRole');
      return;
    }
    const d = draftFromExisting(existing, prefill.mode, otherConceptUuid);
    if (prefill.mode !== 'again' && !existing.active) {
      setPrefillNote('ended');
    }
    if (!d) {
      // a value the server needs is missing on the old order: the clinician completes the form
      setPrefillNote('incomplete');
      if (existing.type === 'drugorder' && existing.drug) {
        setKind('drug');
        setDrug(existing.drug);
        const ds = existing.dosing;
        const opts = [ds?.doseUnits, ds?.route, ds?.frequency, ds?.durationUnits, ds?.quantityUnits].filter(
          Boolean,
        ) as Array<CodedOption>;
        setExtraOpts(opts.map((o) => ({ uuid: o.uuid, display: o.display })));
        setF({
          dose: ds?.dose !== undefined ? String(ds.dose) : '',
          doseUnits: ds?.doseUnits?.uuid ?? '',
          route: ds?.route?.uuid ?? '',
          frequency: ds?.frequency?.uuid ?? '',
          duration: ds?.duration !== undefined ? String(ds.duration) : '',
          durationUnits: ds?.durationUnits?.uuid ?? '',
          quantity: ds?.quantity !== undefined ? String(ds.quantity) : '',
          quantityUnits: ds?.quantityUnits?.uuid ?? '',
          asNeeded: Boolean(ds?.asNeeded),
          asNeededFor: ds?.asNeededCondition ?? '',
        });
        setQtyTouched(ds?.quantity !== undefined);
        setInstructions(ds?.instructions ?? '');
        if (prefill.mode !== 'again' && existing.active) {
          setReplaces({
            mode: prefill.mode === 'change' ? 'change' : 'renew',
            previousOrder: existing.uuid,
            was: dosingLine(ds),
            ...(existing.expires ? { ends: existing.expires } : {}),
          });
        }
      }
      return;
    }
    if (prefill.mode === 'change' && d.kind === 'drug') {
      loadIntoForm(d);
      setFocusDose(true);
      return;
    }
    setBasket([{ id: newBasketId(), draft: d }]);
    setStep('review');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill, existing, otherConceptUuid]);

  // TASK-0070: Edit and cosign / Edit and resend: the stored basket, once, straight to Review
  const seedApplied = useRef(false);
  useEffect(() => {
    if (!seedBasket || seedApplied.current) {
      return;
    }
    seedApplied.current = true;
    setBasket(seedBasket);
    setStep('review');
  }, [seedBasket]);

  // TASK-0037: "change the metformin to 1000 mg" -> the NEW dose over the old order's values, once both are there. A unit
  // or frequency the clinician said but the server's lists do not hold is left EMPTY (never the old unit: 1 g != 1 mg).
  const doseChange = prefill?.mode === 'change' && medChange?.change === 'change_dose' ? medChange : undefined;
  const [doseChangeNote, setDoseChangeNote] = useState<string | null>(null);
  useEffect(() => {
    if (!doseChange || !cfg || !applied.current.prefill || applied.current.medChange) {
      return;
    }
    applied.current.medChange = true;
    const unit = doseChange.doseUnit ? matchOption(doseChange.doseUnit, [...cfg.doseUnits, ...extraOpts]) : undefined;
    const freq = doseChange.frequency
      ? matchOption(doseChange.frequency, [...cfg.frequencies, ...extraOpts])
      : undefined;
    setF((p) => ({
      ...p,
      ...(doseChange.dose !== undefined && doseChange.dose > 0 ? { dose: String(doseChange.dose) } : {}),
      ...(doseChange.doseUnit ? { doseUnits: unit?.uuid ?? '' } : {}),
      ...(doseChange.frequency ? { frequency: freq?.uuid ?? '' } : {}),
    }));
    const said = [
      doseChange.dose !== undefined ? `${doseChange.dose}${doseChange.doseUnit ? ` ${doseChange.doseUnit}` : ''}` : '',
      doseChange.frequency ?? '',
    ]
      .filter(Boolean)
      .join(', ');
    setDoseChangeNote(said || null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, after the old order is in the form
  }, [doseChange, cfg, existing]);

  // Assistant words -> the server's own options, once each list has loaded. Unmatched words stay empty for the clinician.
  useEffect(() => {
    if (draft && cfg && !applied.current.config) {
      applied.current.config = true;
      const unit = matchOption(draft.doseUnit, cfg.doseUnits);
      setF((p) => ({
        ...p,
        doseUnits: unit?.uuid ?? '',
        route: matchOption(draft.route, cfg.routes)?.uuid ?? '',
        frequency: matchOption(draft.frequency, cfg.frequencies)?.uuid ?? '',
        durationUnits: matchOption(draft.durationUnit, cfg.durationUnits)?.uuid ?? '',
        quantityUnits: unit && cfg.dispensingUnits.some((d) => d.uuid === unit.uuid) ? unit.uuid : '',
      }));
    }
  }, [draft, cfg]);
  // TASK-0039 #12: exact and word-start matches first ("creat" -> Serum creatinine before Creatine kinase)
  const localTestMatches = useMemo(() => rankLabMatches(labTests.data ?? [], query), [labTests.data, query]);
  // BUG-0004: "CBC" is a CIEL short name, not the display name -> ask the server's concept search (all names).
  const byAnyName = useLabTestsByAnyName(
    kind === 'lab' && !test && !localTestMatches.length ? query : '',
    labTests.data,
  );
  useEffect(() => {
    if (draft?.kind === 'lab' && labTests.data && !applied.current.test) {
      const m = matchLabTest(draft.name, labTests.data);
      if (m) {
        applied.current.test = true;
        setTest(m);
      } else if (byAnyName.data || byAnyName.error || (draft.name ?? '').trim().length < 2) {
        applied.current.test = true; // settled: a unique synonym match is picked, else the clinician chooses
        if (byAnyName.data?.length === 1) {
          setTest(byAnyName.data[0]);
        }
      }
    }
  }, [draft, labTests.data, byAnyName.data, byAnyName.error]);
  useEffect(() => {
    if (draft?.kind === 'drug' && drugs.data && !applied.current.drug) {
      applied.current.drug = true;
      if (drugs.data.length === 1) {
        setDrug(drugs.data[0]);
      }
    }
  }, [draft, drugs.data]);

  // TASK-0039 #8: a grouped lab draft fills the basket with every test it can match and opens Review; a test it cannot
  // match is named, and its words go in the search box for the clinician to pick.
  const [unmatched, setUnmatched] = useState<Array<string>>([]);
  const groupApplied = useRef(false);
  useEffect(() => {
    if (!drafts?.length || groupApplied.current || !labTests.data) {
      return;
    }
    groupApplied.current = true;
    const items: Array<BasketItem> = [];
    const missing: Array<string> = [];
    for (const d of drafts) {
      const m = d.kind === 'lab' ? matchLabTest(d.name, labTests.data) : undefined;
      if (m && !items.some((x) => x.draft?.kind === 'lab' && x.draft.test.uuid === m.uuid)) {
        items.push({
          id: newBasketId(),
          draft: { kind: 'lab', test: m, urgency: d.urgency === 'stat' ? 'STAT' : 'ROUTINE', instructions: '' },
        });
      } else if (!m) {
        missing.push(d.name);
      }
    }
    setBasket(items);
    setUnmatched(missing);
    setKind('lab');
    if (missing.length) {
      setQuery(missing[0]);
    } else if (items.length) {
      setStep('review');
    }
  }, [drafts, labTests.data]);

  const testMatches = localTestMatches.length ? localTestMatches : (byAnyName.data ?? []).slice(0, 30);

  // the old order's own value first (keeps its short unit name, "mg"), then the server's lists
  const find = (list: Array<CodedOption> | undefined, uuid: string) =>
    extraOpts.find((o) => o.uuid === uuid) ?? list?.find((o) => o.uuid === uuid);
  /** The server's options + the old order's own value when the list no longer holds it (renew / change dose). */
  const withValue = (list: Array<CodedOption>, value: string) =>
    value && !list.some((o) => o.uuid === value) && extraOpts.some((o) => o.uuid === value)
      ? [...list, extraOpts.find((o) => o.uuid === value)!]
      : list;

  // BUG-0078: the picked medicine's own values, once: dose + dispensing unit = its dosage form when the server lists it
  // as a unit ("Tablet"), route = the knowledgebase's form -> route row. Only empty fields; never a dose or frequency.
  const sentences: Array<ResolvedSentence> =
    kind === 'drug' && drug && cfg && !replaces
      ? sentencesFor(drug, cfg, orderDefaults, { asNeeded: t('asNeededShort', 'as needed') })
      : [];
  useEffect(() => {
    if (!drug || !cfg || prefillDrug.current !== drug.uuid) {
      return;
    }
    prefillDrug.current = null;
    const p = drugPrefill(drug, cfg, orderDefaults);
    const filled: Array<'doseUnits' | 'route' | 'quantityUnits'> = [];
    const next = { ...f };
    for (const k of ['doseUnits', 'route', 'quantityUnits'] as const) {
      if (!f[k] && p[k]) {
        next[k] = p[k]!.uuid;
        filled.push(k);
      }
    }
    if (filled.length) {
      setF(next);
    }
    setFromDrug(filled);
    // the dose is the next thing to enter (unless a knowledgebase order sentence can fill it in one tap)
    if (!f.dose && !sentencesFor(drug, cfg, orderDefaults).length) {
      setFocusDose(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per picked medicine, when the options are there
  }, [drug, cfg]);

  const applySentence = (s: ResolvedSentence) => {
    setF((p) => ({
      ...p,
      dose: String(s.dose),
      doseUnits: s.doseUnits.uuid,
      ...(s.route ? { route: s.route.uuid } : {}),
      frequency: s.frequency.uuid,
      ...(s.duration && s.durationUnits ? { duration: String(s.duration), durationUnits: s.durationUnits.uuid } : {}),
      ...(!p.quantityUnits && cfg?.dispensingUnits.some((u) => u.uuid === s.doseUnits.uuid)
        ? { quantityUnits: s.doseUnits.uuid }
        : {}),
      asNeeded: s.asNeeded,
    }));
  };
  const sentenceOn = (s: ResolvedSentence) =>
    pos(f.dose) === s.dose &&
    f.doseUnits === s.doseUnits.uuid &&
    f.frequency === s.frequency.uuid &&
    (!s.route || f.route === s.route.uuid) &&
    (!s.duration || (pos(f.duration) === s.duration && f.durationUnits === s.durationUnits?.uuid)) &&
    f.asNeeded === s.asNeeded;

  // TASK-0084: admin-built order templates for the picked orderable, as chips BEFORE the knowledgebase sentences. Never
  // pre-selected (even with one); a tap fills the filled and the empty fields (as applySentence) and says which; every
  // field stays editable; never on Renew / Change lines. The order does not reference the template.
  const tplKey: TemplatePickKey | null =
    kind === 'drug' && drug && !replaces
      ? { drug: drug.uuid }
      : kind === 'lab' && test
        ? { concept: test.uuid, kind: 'lab' }
        : kind === 'other' && otherConceptUuid
          ? { concept: otherConceptUuid, kind: 'other' }
          : null;
  const tplRows = useOrderTemplatePicks(tplKey);
  // BUG-0527, BUG-0541: only the newest version is offered. The list can be from before an edit, however short ago it
  // loaded: every tap asks the server first, and never fills in from an old version unnoticed.
  const tplItem = tplKey ? JSON.stringify(tplKey) : '';
  const [tplRead, setTplRead] = useState<{ item: string; rows: Array<OrderTemplate>; over: number | undefined } | null>(null);
  const tplMine = tplRead?.item === tplItem && tplRead.over === tplRows.savedAt?.getTime() ? tplRead : null;
  const picks: Array<TemplatePick> = templatePicks(tplMine?.rows ?? tplRows.data, tplKey, cfg);
  const [tplCheck, setTplCheck] = useState<{ item: string; key: string; label: string; state: 'asking' | 'replaced' | 'gone' | 'changed' } | null>(null);
  const [tplApplied, setTplApplied] = useState<{ item: string; key: string; label: string; fields: Array<TplField>; snap: string; unchecked?: string; old: UnconfirmedTemplate } | null>(null);
  const tplSnap = (x: { f: DrugFields; urgency: Urgency; instructions: string; otherText: string }) =>
    kind === 'drug'
      ? JSON.stringify([x.f.dose, x.f.doseUnits, x.f.route, x.f.frequency, x.f.duration, x.f.durationUnits, x.f.asNeeded, x.f.asNeededFor])
      : kind === 'lab'
        ? JSON.stringify([x.urgency, x.instructions])
        : JSON.stringify([x.urgency, x.otherText]);
  /** BUG-0541: the order on the form came from a version nobody could confirm (kept through Add and Edit). */
  const [unconfirmed, setUnconfirmed] = useState<UnconfirmedTemplate | null>(null);
  const tplOn =
    tplApplied && picks.some((p) => p.key === tplApplied.key) && tplApplied.snap === tplSnap({ f, urgency, instructions, otherText })
      ? tplApplied.key
      : undefined;
  const applyTemplate = (p: TemplatePick, unchecked?: boolean) => {
    const fields: Array<TplField> = [];
    let nf = f;
    let nu = urgency;
    let ni = instructions;
    let no = otherText;
    if (kind === 'drug') {
      nf = { ...f };
      if (p.dose !== undefined) {
        nf.dose = numberText(p.dose);
        fields.push('dose');
      }
      if (p.doseUnits) {
        nf.doseUnits = p.doseUnits.uuid;
        fields.push('doseUnits');
      }
      if (p.route) {
        nf.route = p.route.uuid;
        fields.push('route');
      }
      if (p.frequency) {
        nf.frequency = p.frequency.uuid;
        fields.push('frequency');
      }
      if (p.duration !== undefined && p.durationUnits) {
        nf.duration = numberText(p.duration);
        nf.durationUnits = p.durationUnits.uuid;
        fields.push('duration');
      }
      if (p.quantity !== undefined && p.quantityUnits) {
        nf.quantity = numberText(p.quantity);
        nf.quantityUnits = p.quantityUnits.uuid;
        fields.push('quantity');
        setQtyTouched(true);
      } else if (!nf.quantityUnits && p.doseUnits && cfg?.dispensingUnits.some((u) => u.uuid === p.doseUnits!.uuid)) {
        nf.quantityUnits = p.doseUnits.uuid;
      }
      nf.asNeeded = Boolean(p.asNeeded);
      nf.asNeededFor = p.asNeeded ? (p.asNeededFor ?? '') : '';
      if (p.asNeeded) {
        fields.push('asNeeded');
      }
      setF(nf);
    } else {
      if (p.urgency) {
        nu = p.urgency;
        setUrgency(p.urgency);
        fields.push('urgency');
      }
      if (kind === 'other' && p.text) {
        no = p.text;
        setOtherText(p.text);
        fields.push('text');
      }
    }
    if (kind !== 'other' && p.instructions) {
      ni = p.instructions;
      setInstructions(p.instructions);
      fields.push('instructions');
    }
    setTplCheck(null);
    const dose = kind === 'drug' ? (p.dose === undefined || !p.doseUnits ? undefined : `${pos(nf.dose)}|${p.doseUnits.uuid}`) : kind === 'lab' ? ni.trim() : no.trim();
    const old = { name: p.label, made: tplMade(p), ...(dose === undefined ? {} : { dose }) };
    setUnconfirmed(unchecked ? old : null);
    setTplApplied({
      item: tplItem,
      key: p.key,
      label: p.label,
      fields,
      snap: tplSnap({ f: nf, urgency: nu, instructions: ni, otherText: no }),
      old,
      ...(unchecked ? { unchecked: tplMade(p) } : {}),
    });
  };
  function tplMade(p: TemplatePick) {
    return formatClinicalDateTime(p.made, t as unknown as TFunction) || t('otDateUnknown', 'on an unknown date');
  }
  const tplLabel = (p: TemplatePick) =>
    p.unsure === 'old'
      ? t('otPickMaybeOld', '{{name}} (may be an old version, saved {{when}})', { name: p.label, when: tplMade(p), interpolation: { escapeValue: false } })
      : p.unsure
        ? t('otPickVersion', '{{name}} (saved {{when}})', { name: p.label, when: tplMade(p), interpolation: { escapeValue: false } })
        : p.label;
  const savedNow = useRef<number | undefined>(undefined);
  savedNow.current = tplRows.savedAt?.getTime();
  /** What is on the form when the answer to a tap arrives. */
  const tplNow = useRef({ item: '', snap: '', apply: applyTemplate });
  tplNow.current = { item: tplItem, snap: tplSnap({ f, urgency, instructions, otherText }), apply: applyTemplate };
  const tapTemplate = async (p: TemplatePick) => {
    if (tplCheck?.item === tplItem && tplCheck.state === 'asking') {
      return;
    }
    if (!tplKey || !readOrderTemplates) {
      applyTemplate(p);
      return;
    }
    const start = tplNow.current;
    const said = { item: tplItem, key: p.key, label: p.label };
    setTplCheck({ ...said, state: 'asking' });
    const rows = await within(readOrderTemplates(tplKey), SECOND_STEP_MS).catch(() => undefined);
    const now = tplNow.current;
    if (now.item !== start.item) {
      setTplCheck((c) => (c?.key === p.key ? null : c));
      return; // another medicine or test was chosen meanwhile
    }
    if (rows) {
      setTplRead({ item: start.item, rows, over: savedNow.current });
    }
    const fresh = rows ? templatePicks(rows, tplKey, cfg) : undefined;
    const pick = fresh ? fresh.find((x) => x.key === p.key) : p;
    if (!pick) {
      setTplCheck({ ...said, state: fresh!.length && rows!.some((x) => x.uuid === p.key || x.replaces === p.key || sameTemplateName(x.name, p.label)) ? 'replaced' : 'gone' });
    } else if (now.snap !== start.snap) {
      setTplCheck({ ...said, state: 'changed' }); // what was typed meanwhile stays
    } else {
      now.apply(pick, !rows);
    }
  };
  const tplFieldWord = (k: TplField) =>
    ({
      dose: t('doseWord', 'dose'),
      doseUnits: t('unitWord', 'unit'),
      route: t('routeWord', 'route'),
      frequency: t('howOftenWord', 'how often'),
      duration: t('forHowLongWord', 'for how long'),
      quantity: t('quantityWord', 'quantity'),
      asNeeded: t('asNeededShort', 'as needed'),
      instructions: t('instructionsWord', 'instructions'),
      urgency: t('urgencyWord', 'urgency'),
      text: t('orderWordsWord', 'order words'),
    })[k];
  const tplSaid = tplCheck?.item === tplItem ? tplCheck : null;
  const tplFilled = tplApplied?.item === tplItem ? tplApplied : null;
  /** Filled in from a version that a later list no longer offers. */
  const tplStale = Boolean(tplFilled && (tplMine?.rows ?? tplRows.data) && !picks.some((p) => p.key === tplFilled.key));
  const templateBlock = picks.length || tplSaid || tplStale ? (
    <>
      {picks.length ? <ChipChoices<string>
        label={t('otPicksLabel', 'Templates (tap to fill in)')}
        value={tplOn}
        onChange={(k) => {
          const p = picks.find((x) => x.key === k);
          if (p) {
            void tapTemplate(p);
          }
        }}
        options={picks.map((p) => ({ key: p.key, label: tplLabel(p) }))}
      /> : null}
      {tplSaid ? (
        tplSaid.state === 'asking' ? (
          <p className={kitStyles.small} style={{ margin: 0 }} role="status">
            {t('otChecking', 'Checking for a newer version…')}
          </p>
        ) : (
          <Alert
            level="warning"
            role="status"
            title={
              tplSaid.state === 'replaced'
                ? t('otPickReplaced', 'The template "{{name}}" was changed. Nothing was filled in from the old version. Tap the new one to fill in.', { name: tplSaid.label, interpolation: { escapeValue: false } })
                : tplSaid.state === 'gone'
                  ? t('otPickGone', 'The template "{{name}}" is no longer in use. Nothing was filled in.', { name: tplSaid.label, interpolation: { escapeValue: false } })
                  : t('otPickTyped', 'Not filled in: you changed the form in the meantime. Tap the template again to use it.')
            }
          />
        )
      ) : null}
      {tplFilled?.unchecked ? (
        <Alert
          level="warning"
          role="status"
          title={t('otPickUnchecked', 'The server did not answer, so this template may be an old version (saved {{when}}). Check every field.', { when: tplFilled.unchecked, interpolation: { escapeValue: false } })}
        />
      ) : null}
      {tplFilled && tplStale ? (
        <Alert
          level="warning"
          role="status"
          title={t('otFilledOld', 'Filled in from "{{name}}", which was changed or retired since. Check every field, or tap the new version.', { name: tplFilled.label, interpolation: { escapeValue: false } })}
        />
      ) : null}
      {tplApplied && picks.some((p) => p.key === tplApplied.key) && tplApplied.fields.length ? (
        <p className={kitStyles.small} style={{ margin: 0 }} role="status">
          {t('otFilledFrom', 'Filled in from the template "{{name}}": {{list}}. Check them.', {
            name: tplApplied.label,
            list: tplApplied.fields.map(tplFieldWord).join(', '),
            interpolation: { escapeValue: false },
          })}
        </p>
      ) : null}
    </>
  ) : null;

  // BUG-0078: quantity = dose × times a day × days, worked out while the clinician has not typed one (arithmetic only)
  const perDay = frequencyPerDay?.[f.frequency];
  const durDays = durationDays(pos(f.duration) ?? 0, find(cfg?.durationUnits, f.durationUnits));
  const worked =
    kind === 'drug'
      ? workedOutQuantity({
          dose: pos(f.dose),
          doseUnits: f.doseUnits,
          quantityUnits: f.quantityUnits,
          perDay,
          duration: pos(f.duration),
          durationUnits: find(cfg?.durationUnits, f.durationUnits),
        })
      : undefined;
  useEffect(() => {
    if (qtyTouched || kind !== 'drug') {
      return;
    }
    const v = worked ? String(worked) : '';
    setF((p) => (p.quantity === v ? p : { ...p, quantity: v }));
  }, [worked, qtyTouched, kind]);
  const errors: Partial<Record<keyof DrugFields | 'item', string>> = {};
  if (kind === 'lab' && !test) {
    errors.item = t('pickTest', 'Choose a test.');
  } else if (kind === 'drug' && !drug) {
    errors.item = t('pickDrug', 'Choose a medicine.');
  } else if (kind === 'other' && otherText.trim().length < 3) {
    errors.item = t('needOtherText', 'Write what to order (at least 3 letters).');
  }
  if (kind === 'drug') {
    if (!pos(f.dose)) errors.dose = t('needDose', 'Enter the dose.');
    if (!f.doseUnits) errors.doseUnits = t('needUnit', 'Choose a unit.');
    if (!f.route) errors.route = t('needRoute', 'Choose a route.');
    if (!f.frequency) errors.frequency = t('needFrequency', 'Choose how often.');
    if (!pos(f.duration)) errors.duration = t('needDuration', 'Enter how long.');
    if (!f.durationUnits) errors.durationUnits = t('needUnit', 'Choose a unit.');
    if (!pos(f.quantity)) errors.quantity = t('needQuantity', 'Enter the quantity to dispense.');
    if (!f.quantityUnits) errors.quantityUnits = t('needUnit', 'Choose a unit.');
  }
  const valid = kind !== 'set' && Object.keys(errors).length === 0;
  /** Something is chosen or typed in the form (then Review adds it to the basket first). */
  const started =
    (kind === 'lab' && Boolean(test)) ||
    (kind === 'drug' && Boolean(drug)) ||
    (kind === 'other' && otherText.trim().length > 0);

  const order: BasketDraft | null = !valid
    ? null
    : kind === 'lab'
      ? { kind: 'lab', test: test!, urgency, instructions }
      : kind === 'other'
        ? { kind: 'other', text: otherText.trim(), urgency }
        : {
            kind: 'drug',
            ...(replaces ? { replaces } : {}),
            drug: drug!,
            dose: pos(f.dose)!,
            doseUnits: find(cfg?.doseUnits, f.doseUnits)!,
            route: find(cfg?.routes, f.route)!,
            frequency: find(cfg?.frequencies, f.frequency)!,
            duration: pos(f.duration)!,
            durationUnits: find(cfg?.durationUnits, f.durationUnits)!,
            quantity: pos(f.quantity)!,
            quantityUnits: find(cfg?.dispensingUnits, f.quantityUnits)!,
            asNeeded: f.asNeeded,
            ...(f.asNeeded && f.asNeededFor ? { asNeededCondition: f.asNeededFor } : {}),
            instructions,
          };

  const blocked = useOrderBlocker(visit.data === undefined ? undefined : (visit.data?.uuid ?? null), providerUuid);
  // TASK-0071: a mid-level signs (or cosigns) only with a supervising doctor; Send for cosign is not an encounter
  const supervisorText = useSupervisorBlockedText();
  const supervisorGated = Boolean(supervisor && !sending);
  const signingSupervisor = supervisorGated && !supervisor!.blocked ? supervisor!.supervisor : null;
  const [changeSupervisor, setChangeSupervisor] = useState(false);
  const supervisorNote = supervisorGated ? supervisorText(supervisor!) : undefined;
  // TASK-0085: an administrator turned ordering off for this user (never an expired licence: that is a note only)
  const orderingMode = sending ? 'send' : cosigning ? 'cosign' : 'sign';
  const orderingBlock = orderingBlockedText(ordering?.status, orderingMode, t);
  const orderingNotices = ordering?.status?.notices ?? [];
  // H8: ordering off comes first: connecting or starting a visit would not help
  const reason = orderingBlock
    ? orderingOffNote(t)
    : !online
    ? sending
      ? t('offlineSendCosign', 'Offline. Connect to send for cosign.')
      : cosigning
        ? t('cosignOffline', 'Offline. Connect to cosign or return.')
        : t('offlineOrder', 'Offline. Connect to sign the order.')
    : (blocked ?? supervisorNote);
  const ready = basket.filter((b) => b.draft).map((b) => b.draft!);
  const incomplete = basket.filter((b) => !b.draft);
  const n = basket.length;

  const resetForm = () => {
    setQuery('');
    setTest(null);
    setDrug(null);
    setF(EMPTY_FIELDS);
    setInstructions('');
    setOtherText('');
    setUrgency('ROUTINE');
    setShowErrors(false);
    setCompleting(null);
    setReplaces(null);
    setQtyTouched(false);
    setDurOther(false);
    setFromDrug([]);
    prefillDrug.current = null;
    setTplApplied(null);
    setUnconfirmed(null);
  };
  /** BUG-0078: a medicine picked by the clinician: its own values are filled in once the order options are there. */
  const pickDrug = (d: DrugItem | null) => {
    if (d?.uuid !== drug?.uuid) {
      setF((p) => (p.asNeededFor ? { ...p, asNeededFor: '' } : p)); // the reason belongs to the old medicine
      setUnconfirmed(null);
    }
    setDrug(d);
    prefillDrug.current = d?.uuid ?? null;
  };
  /** Current form -> basket (or replaces the order-set medicine being completed). */
  const addCurrent = (): boolean => {
    setShowErrors(true);
    if (!order) {
      return false;
    }
    // BUG-0541: also a version that a later list no longer offers
    const old: UnconfirmedTemplate | null = unconfirmed ?? (tplStale && tplApplied?.old ? tplApplied.old : null);
    const mark = old && (old.dose === undefined || old.dose === doseOf(order)) ? { unconfirmedTemplate: old } : {};
    setBasket((b) =>
      completing
        ? b.map((x) => (x.id === completing ? { id: x.id, fromSet: x.fromSet, draft: order, ...mark } : x))
        : [...b, { id: newBasketId(), draft: order, ...mark }],
    );
    resetForm();
    return true;
  };
  const review = () => {
    if (orderingBlock) {
      return; // H8: nothing in the basket could be signed or sent
    }
    if (started || !n) {
      if (!addCurrent()) {
        return;
      }
    }
    setShowErrors(false);
    setStep('review');
  };
  const remove = (id: string) => {
    setBasket((b) => b.filter((x) => x.id !== id));
    if (completing === id) {
      resetForm();
    }
  };
  /** Review card "Edit": the line goes back into the form (and out of the basket until it is added again). */
  const edit = (item: BasketItem) => {
    if (!item.draft) {
      return;
    }
    setBasket((b) => b.filter((x) => x.id !== item.id));
    loadIntoForm(item.draft);
    setTplApplied(null);
    setUnconfirmed(item.unconfirmedTemplate ?? null);
    setStep('edit');
  };

  // BUG-0397 (draft rule, not clinically approved): the dose number is the strength number while the unit is the
  // medicine's own form. A notice with one-tap corrections on the form and on the review; Review and Sign never wait for it.
  const drugFacts = useDrugFacts(
    [drug, ...basket.map((b) => (b.draft?.kind === 'drug' ? b.draft.drug : undefined))]
      .filter((d): d is DrugItem => Boolean(d) && !d!.form && !d!.formUuid)
      .map((d) => d.uuid),
  );
  const doseCheckOf = (d: DrugItem | null, dose: number | undefined, unitUuid: string) =>
    doseNotice(d && drugFacts[d.uuid] ? drugFacts[d.uuid] : d, dose, unitUuid, cfg?.doseUnits, orderDefaults);
  const fixFormDose = (fix: DoseFix) => {
    const q = pos(f.quantity);
    const next = quantityAfterCorrection(
      q,
      {
        dose: pos(f.dose),
        doseUnits: f.doseUnits,
        quantityUnits: f.quantityUnits,
        perDay,
        duration: pos(f.duration),
        durationUnits: find(cfg?.durationUnits, f.durationUnits),
      },
      { dose: fix.dose, doseUnits: fix.unit.uuid },
    );
    setF((p) => ({ ...p, dose: numberText(fix.dose), doseUnits: fix.unit.uuid, quantity: numberText(next) }));
    if (next !== q) {
      setQtyTouched(false); // the old quantity belonged to the old dose: worked out again, or left for the clinician
    }
  };
  const fixReviewDose = (item: BasketItem, fix: DoseFix) => {
    const d = item.draft;
    if (d?.kind !== 'drug') {
      return;
    }
    const quantity = quantityAfterCorrection(
      d.quantity,
      {
        dose: d.dose,
        doseUnits: d.doseUnits.uuid,
        quantityUnits: d.quantityUnits.uuid,
        perDay: frequencyPerDay?.[d.frequency.uuid],
        duration: d.duration,
        durationUnits: d.durationUnits,
      },
      { dose: fix.dose, doseUnits: fix.unit.uuid },
    );
    const next = { ...d, dose: fix.dose, doseUnits: fix.unit };
    if (quantity !== undefined) {
      setBasket((b) => b.map((x) => (x.id === item.id ? { ...x, draft: { ...next, quantity }, unconfirmedTemplate: undefined } : x)));
      return;
    }
    // the old quantity was for the old dose and cannot be worked out for this one: never kept, the clinician types it
    edit({ ...item, draft: next, unconfirmedTemplate: undefined });
    setF((p) => ({ ...p, quantity: '' }));
    setQtyTouched(false);
    setShowErrors(true);
    setFocusQty(true);
    showToast(
      t('doseCheckNeedsQuantity', 'Dose changed to {{dose}} {{unit}}. Enter the quantity to dispense.', { dose: fix.dose, unit: fix.unit.display }),
      'info',
    );
  };
  const complete = (item: BasketItem) => {
    resetForm();
    setStep('edit');
    setKind('drug');
    setCompleting(item.id);
    setQuery(item.incomplete?.name ?? '');
    pickDrug(item.incomplete?.drug ?? null);
  };
  /** BUG-0078 "Add another" (docked): the finished order goes in the basket; the search box is ready for the next. */
  const addAnother = () => {
    if (addCurrent()) {
      showToast(t('addedToBasket', 'Added to the basket.'));
      setFocusSearch(true);
    }
  };

  const sign = async () => {
    if (!ready.length || incomplete.length || reason || signing || reasonMissing) {
      return;
    }
    if (sending && !cosigner) {
      setCosignerMissing(true);
      return;
    }
    setSigning(true);
    setSignError(null);
    try {
      const lines = basket.filter((b) => b.draft).map(withOverride);
      await (sending ? onSign(lines, { cosigner: cosigner ?? undefined, note: cosignNote }) : onSign(lines));
      if (!allergiesComplete(allergies)) {
        // BUG-0445: saved without a complete allergy check: it is made when the list answers, and a match is told then
        checkAllergiesLater({
          by: me,
          step: reviewMode,
          patientUuid,
          patientName: name,
          medicines: lines.flatMap((d) =>
            d.kind === 'drug' ? [{ name: d.drug.display, names: [d.drug.display, d.drug.generic], seen: hitsOf(d.drug).map((h) => h.allergy.id) }] : [],
          ),
        });
      }
    } catch (e) {
      // TASK-0085: refused because an administrator turned ordering off (for this user, the supervising doctor or the
      // chosen cosigner): plain words for that code, and the status is read again so the banner shows
      const ordRefusal = orderingRefusal(e);
      if (ordRefusal) {
        if (ordRefusal.code === 'supervisorNotPrivileged') {
          supervisor?.retry();
        } else {
          ordering?.retry();
        }
        setSignError({ kind: 'ordering', text: orderingRefusalText(ordRefusal, orderingMode, t) });
        setSigning(false);
        return;
      }
      // BUG-0446: the reply to Edit and cosign was lost and the request was read again
      const decision = decisionText(e, 'cosign', t);
      if (decision) {
        setSignError({ kind: 'failed', text: decision });
        setSigning(false);
        return;
      }
      const status = httpStatus(e);
      // TASK-0071: refused for the supervising doctor: the server's own words (globalErrors[0].message on /encounter,
      // error.message on /cosign), and the gate is asked again (the saved doctor may no longer be eligible)
      const supervisorRefused = isSupervisorRefusal(e);
      if (supervisorRefused) {
        supervisor?.retry();
      }
      // BUG-0417: codes and technical sentences the app knows, in plain words; else the server's own words
      const known = status === 400 && !supervisorRefused ? refusalWords(e, t) : undefined;
      const notDone = sending ? t('orderNotSent', 'Not sent.') : cosigning ? t('cosignNotCosigned', 'Not cosigned.') : t('orderNotSignedShort', 'Order not signed.');
      setSignError(
        status === 403
          ? { kind: 'forbidden' }
          : isSaveConflict(e) // TASK-0052: never resent; the next Sign tap is a new save
            ? { kind: 'conflict' }
          : isAlreadyActiveOrder(e) // BUG-0355: 400 or 500; trying again cannot help
            ? { kind: 'duplicate' }
            : status === 400
              ? { kind: 'refused', detail: pendingErrorText(e), text: known ? `${notDone} ${known}` : undefined }
              : { kind: isNotConfirmed(e) ? 'unknown' : 'failed' },
      );
      setSigning(false);
    }
  };

  const allergyList = allergies.data ?? [];

  // TASK-0039 #1: drug–allergy check (same rule and list as the chart assistant). Flags, never blocks: signing a drug that
  // hits an allergy needs one explicit override reason per medicine.
  const hitsOf = (d: DrugItem | null | undefined): Array<AllergyHit> =>
    d ? allergyHits([d.display, d.generic], allergyList, allergyClasses) : [];
  const [overrides, setOverrides] = useState<Record<string, { reason?: OverrideReason; other: string }>>({});
  const hitWords = (hits: Array<AllergyHit>) => Array.from(new Set(hits.map((h) => h.allergy.allergen))).join(', ');
  const hitBadge = (hits: Array<AllergyHit>) =>
    hits.length ? (
      <AlertBadge level="critical">
        {t('allergyHitBadge', 'Allergy: {{list}}', { list: hitWords(hits), interpolation: { escapeValue: false } })}
      </AlertBadge>
    ) : undefined;
  const hitAlert = (d: DrugItem, hits: Array<AllergyHit>, children?: React.ReactNode) => (
    <Alert
      level="critical"
      word={t('allergyAlert', 'Allergy alert')}
      role="alert"
      title={t('allergyHitTitle', '{{drug}}: patient is allergic to {{allergen}}', {
        drug: d.display,
        allergen: hitWords(hits),
        interpolation: { escapeValue: false },
      })}
    >
      <ul className={styles.allergyHitList}>
        {hits.map((h) => (
          <li key={h.allergy.id}>
            <strong>{h.allergy.allergen}</strong>
            {[
              h.allergy.severity === 'severe'
                ? t('severe', 'Severe')
                : h.allergy.severity === 'moderate'
                  ? t('moderate', 'Moderate')
                  : h.allergy.severity === 'mild'
                    ? t('mild', 'Mild')
                    : '',
              h.allergy.highCriticality ? t('highRisk', 'High risk') : '',
              h.allergy.reactions.join(', '),
              h.why === 'class'
                ? t('allergySameClass', 'same drug class ({{name}})', {
                    name: h.className,
                    interpolation: { escapeValue: false },
                  })
                : t('allergySameDrug', 'same medicine'),
            ]
              .filter(Boolean)
              .map((x) => ` · ${x}`)
              .join('')}
          </li>
        ))}
      </ul>
      {children}
    </Alert>
  );
  const needsReason = (b: BasketItem) => b.draft?.kind === 'drug' && hitsOf(b.draft.drug).length > 0;
  const reasonMissing = basket.filter(needsReason).some((b) => {
    const o = overrides[b.id];
    return !o?.reason || (o.reason === 'other' && o.other.trim().length < 3);
  });
  const withOverride = (b: BasketItem): BasketDraft => {
    const d = b.draft!;
    if (d.kind !== 'drug' || !needsReason(b)) {
      return d;
    }
    const o = overrides[b.id]!;
    return { ...d, allergyOverride: overrideNote(hitsOf(d.drug), o.reason!, o.other) };
  };

  const setField = (k: keyof DrugFields) => (v: string) => setF((p) => ({ ...p, [k]: v }));
  const err = (k: keyof typeof errors) => (showErrors ? errors[k] : undefined);

  // TASK-0036 #11: same medicine (concept of the picked drug) or same test already active -> a note, never a block
  const activeOrderOf = (d: DrugItem) =>
    (activeOrders ?? []).find(
      (x) =>
        (drugOrderTypeUuid ? x.orderTypeUuid === drugOrderTypeUuid : true) &&
        Boolean(d.conceptUuid) &&
        x.conceptUuid === d.conceptUuid,
    );
  const alreadyActive: { kind: 'drug' | 'lab'; order: OrderItem } | null = (() => {
    const list = activeOrders ?? [];
    if (kind === 'drug' && drug && !replaces) {
      const o = activeOrderOf(drug);
      return o ? { kind: 'drug', order: o } : null;
    }
    if (kind === 'lab' && test) {
      const o = list.find(
        (x) => x.conceptUuid === test.uuid && (!drugOrderTypeUuid || x.orderTypeUuid !== drugOrderTypeUuid),
      );
      return o ? { kind: 'lab', order: o } : null;
    }
    return null;
  })();

  // BUG-0355: which medicine the server refused, as far as this screen can tell (it does not name it)
  const refusedDrug = (() => {
    if (signError?.kind !== 'duplicate') {
      return undefined;
    }
    const drafts = ready.filter((d): d is Extract<BasketDraft, { kind: 'drug' }> => d.kind === 'drug');
    for (const d of drafts) {
      const order = d.replaces ? undefined : activeOrderOf(d.drug);
      if (order) {
        return { name: d.drug.display, order };
      }
    }
    const twice = drafts.find((d, i) => d.drug.conceptUuid && drafts.some((x, j) => j < i && x.drug.conceptUuid === d.drug.conceptUuid));
    return twice ? { name: twice.drug.display } : undefined;
  })();

  const count = n + (started && !completing ? 1 : 0);
  const nothingYet = !n && !started; // Review looks and is off until there is something to review
  // TASK-0044 #2: an order basket, a started form or a typed referral is work; leaving (Cancel, back chevron, reload)
  // asks first. Nothing typed -> leave at once (0 extra taps).
  const refTyped = kind === 'referral' && refState !== 'saved' && refState !== 'saving' && Boolean(ref.to.trim() || ref.reason.trim() || ref.summary?.trim());
  const unsaved = !signing && (n > 0 || started || refTyped);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const me = useSession()?.user?.uuid;
  const leave = () => (unsaved ? setConfirmLeave(true) : exitForm(navigate, listPath));
  // BUG-0068: the phone's back gesture / browser Back asks too
  const leaveGuard = useLeaveGuard(unsaved, { onBack: () => setConfirmLeave(true) });
  const refErrors = { to: ref.to.trim().length < 2, reason: ref.reason.trim().length < 3 };
  const refMeds = (activeOrders ?? [])
    .filter((o) => drugOrderTypeUuid && o.orderTypeUuid === drugOrderTypeUuid)
    .map((o) => [o.name, o.detail ? tidyLine(o.detail, o.name) : ''].filter(Boolean).join(' '));
  const letter: ReferralLetter = { ...ref, medicines: refMeds, gaps: gapOf({ ...activeOrdersRead, data: activeOrders }, 'medicines', 'medicinesSome') };
  const letterSaid = gapLines(gapsOnScreen({ ...letterHead.gaps, ...letter.gaps }), { gaps: gapWords }, ['allergies', 'allergiesSome', 'diagnoses', 'medicines', 'medicinesSome']);
  const printLetter = () =>
    printHtml(
      referralPrintHtml(letterHead, letter, {
        title: t('referralTitle', 'Referral letter'),
        to: t('referralTo', 'To'),
        urgency: t('urgency', 'Urgency'),
        reason: t('referralReason', 'Reason for referral'),
        diagnoses: t('referralDiagnoses', 'Diagnoses'),
        summary: t('referralSummary', 'Clinical summary'),
        medicines: t('referralMedicines', 'Current medicines'),
        allergies: t('rxAllergies', 'Allergies'),
        noAllergies: t('rxNoKnownAllergies', 'No known allergies'),
        allergiesUnknown: t('referralAllergiesUnknown', 'Allergies: not recorded or not confirmed. Ask the patient.'),
        signature: t('rxSignature', 'Doctor’s signature and stamp'),
        regNo: t('rxRegNo', 'Reg. No.'),
        date: t('rxDate', 'Date'),
        gaps: gapWords,
      }),
    );
  const saveReferral = async () => {
    setShowErrors(true);
    if (!onSaveReferral || refErrors.to || refErrors.reason || refState === 'saving' || !visit.data || !online || supervisorNote) {
      return;
    }
    setRefState('saving');
    try {
      const res = await onSaveReferral(referralNoteText(letter, letterHead));
      setRefState(res && res.firstVersion ? 'firstSaved' : 'saved');
      setShowErrors(false);
    } catch (e) {
      setRefState(isNotConfirmed(e) ? 'unknown' : 'failed');
      setRefError(toSaveError(e));
    }
  };
  // BUG-0417: the refusal sits right above the button that was tapped (docked, always in sight)
  const signErrorText = !signError
    ? undefined
    : signError.text
      ? signError.text
      : sending || cosigning
      ? cosignErrorText(signError, sending, t)
      : signError.kind === 'forbidden'
      ? t('noOrderAccess', "You don't have access to place orders. Ask your clinic admin if you need it.")
      : signError.kind === 'conflict'
        ? t(
            'orderConflict',
            'Order not signed. The server could not confirm it, so it was not sent again. Check Orders, then tap Sign to try once more.',
          )
      : signError.kind === 'duplicate'
        ? refusedDrug?.order
          ? t('orderDuplicateNamed', 'Order not signed. {{name}} is already an active order for this patient, so it can\'t be ordered again. Renew it or change its dose instead.', { name: refusedDrug.name })
          : refusedDrug
          ? t('orderTwiceInBasket', 'Order not signed. {{name}} is in this basket more than once. Keep one and remove the other.', { name: refusedDrug.name })
          : t(
            'orderDuplicate',
            'Order not signed. The patient already has an active order for this. Renew or change the active order instead, or stop it first.',
          )
        : signError.kind === 'refused'
          ? t('orderRefused', 'Order not signed. The server refused it: {{detail}}', {
              detail: signError.detail ?? t('noDetail', 'no reason given'),
            })
          : signError.kind === 'unknown'
          ? t('orderNotConfirmed', 'Not confirmed. The server did not answer, so the order may already be signed. Your entries are kept. Tap Sign again: it checks first and never orders twice.')
          : t(
              'orderNotSigned',
              'Order not signed. The server did not respond. Your entries are kept. Try again.',
            );
  // only when nothing else in the basket would be lost by leaving for the active order
  const signErrorActions =
    !sending && !cosigning && refusedDrug?.order && onOpenExisting && n === 1 ? (
      <>
        <Button variant="moss" size="sm" onClick={() => onOpenExisting('renew', refusedDrug.order!.uuid)}>
          {t('renew', 'Renew')}
        </Button>
        <Button variant="moss" size="sm" onClick={() => onOpenExisting('change', refusedDrug.order!.uuid)}>
          {t('changeDose', 'Change dose')}
        </Button>
      </>
    ) : undefined;
  const actionBar =
    kind === 'referral' && step === 'edit' ? (
      <BottomActionBar
        note={!online ? t('offlineReferral', 'Offline. Connect to save the referral.') : undefined}
        noteLevel="warning"
      >
        {refState === 'saved' || refState === 'firstSaved' ? (
          <>
            <Button variant="ghost" onClick={() => exitForm(navigate, listPath)}>
              {t('done', 'Done')}
            </Button>
            <Button variant="primary" onClick={printLetter}>
              {t('rxPrint', 'Print or save PDF')}
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={leave}>
              {t('cancel', 'Cancel')}
            </Button>
            <Button variant="primary" onClick={saveReferral} disabled={refState === 'saving' || !visit.data || !online || Boolean(supervisorNote)}>
              {refState === 'saving' ? t('saving', 'Saving…') : t('saveReferral', 'Save referral')}
            </Button>
          </>
        )}
      </BottomActionBar>
    ) : step === 'edit' ? (
      <BottomActionBar note={reason} noteLevel={orderingBlock || visit.data === null ? 'warning' : 'info'}>
        {/* BUG-0078: with an order on the form, the docked secondary action puts it in the basket ("Add another");
            leaving stays on the back chevron (asks first). Review adds the form's order too, then shows them all. */}
        {nothingYet ? (
          <span id="review-why-off" className={kitStyles.srOnly}>
            {t('orderNothingChosen', 'Choose what to order first.')}
          </span>
        ) : null}
        {/* H8: ordering off = nothing to build: Cancel instead (it asks before anything typed is dropped) */}
        {started && !orderingBlock ? (
          <Button variant="secondary" onClick={addAnother}>
            {completing ? t('saveToBasket', 'Save to basket') : t('addAnother', 'Add another')}
          </Button>
        ) : (
          <Button variant="ghost" onClick={leave}>
            {t('cancel', 'Cancel')}
          </Button>
        )}
        <Button variant="primary" onClick={review} disabled={Boolean(orderingBlock) || nothingYet} aria-describedby={nothingYet ? 'review-why-off' : undefined}>
          {count > 1 ? t('reviewNOrders', 'Review {{count}} orders', { defaultValue_one: 'Review {{count}} order', count }) : t('reviewOrder', 'Review order')}
        </Button>
      </BottomActionBar>
    ) : (
      <ActionBarWithError
        error={signErrorText}
        errorActions={signErrorActions}
        note={
          reason ??
          (incomplete.length
            ? sending
              ? t('basketIncompleteSend', 'Add the dose for every medicine before sending.')
              : t('basketIncomplete', 'Add the dose for every medicine before signing.')
            : reasonMissing
              ? t('allergyReasonNeeded', 'Choose why you are ordering despite the allergy alert.')
              : sending && cosignerMissing && !cosigner
                ? t('cosignChooseWho', 'Choose who cosigns.')
                : undefined)
        }
        noteLevel="warning"
      >
        <Button variant="ghost" onClick={() => setStep('edit')} disabled={signing}>
          {t('addMore', 'Add more')}
        </Button>
        {showButton(sending ? 'order.submitForCosign' : cosigning ? 'order.cosign' : 'order.sign') ? (
          <Button
            variant="primary"
            onClick={sign}
            disabled={signing || Boolean(reason) || !ready.length || incomplete.length > 0 || reasonMissing}
          >
            {sending
              ? signing
                ? t('sendingCosign', 'Sending…')
                : ready.length > 1
                  ? t('sendNForCosign', 'Send {{count}} orders for cosign', { defaultValue_one: 'Send {{count}} order for cosign', count: ready.length })
                  : t('sendForCosign', 'Send for cosign')
              : cosigning
                ? signing
                  ? t('cosigning', 'Cosigning…')
                  : ready.length > 1
                    ? t('cosignNOrders', 'Cosign {{count}} orders', { defaultValue_one: 'Cosign {{count}} order', count: ready.length })
                    : t('cosignOrder', 'Cosign order')
                : signing
                  ? t('signing', 'Signing…')
                  : ready.length > 1
                    ? t('signNOrders', 'Sign {{count}} orders', { defaultValue_one: 'Sign {{count}} order', count: ready.length })
                    : t('signOrder', 'Sign order')}
          </Button>
        ) : null}
      </ActionBarWithError>
    );

  const asOther = (text: string) => (
    <Button
      variant="ghost"
      size="sm"
      onClick={() => {
        setKind('other');
        setOtherText(text);
        setShowErrors(false);
      }}
    >
      {t('orderAsOther', 'Not listed? Order as Other')}
    </Button>
  );

  let picker: React.ReactNode;
  if (kind === 'lab') {
    picker = labTests.error ? (
      <SectionError message={t('testsFailed', "The test list didn't load. Try again.")} onRetry={labTests.retry} error={labTests.error} />
    ) : !labTests.data ? (
      <SkeletonList rows={3} label={t('loadingTests', 'Loading tests')} />
    ) : test ? (
      <div className={styles.picked}>
        <span>
          {test.display}
          {test.panel ? <span className={kitStyles.small}> · {t('panel', 'panel')}</span> : null}
        </span>
        <Button variant="ghost" size="sm" onClick={() => setTest(null)}>
          {t('change', 'Change')}
        </Button>
      </div>
    ) : (
      <>
        <Field
          ref={searchRef}
          label={t('searchTests', 'Search tests')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          type="search"
          autoComplete="off"
          error={err('item')}
        />
        {query.trim().length >= 2 ? (
          testMatches.length ? (
            <div className={styles.results}>
              <ChoiceList<string>
                label={t('matchingTests', 'Matching tests')}
                value={undefined}
                onChange={(uuid) => setTest(testMatches.find((x) => x.uuid === uuid) ?? null)}
                options={testMatches.map((x) => ({
                  key: x.uuid,
                  label: x.display,
                  sub:
                    [(x as { fullName?: string }).fullName, x.panel ? t('panel', 'panel') : '']
                      .filter(Boolean)
                      .join(' · ') || undefined,
                }))}
              />
            </div>
          ) : (
            <>
              <p className={kitStyles.small}>
                {t('noTestMatch', 'No orderable test matches "{{q}}". Only tests set up for ordering are listed.', {
                  q: query.trim(),
                })}
              </p>
              {asOther(query.trim())}
            </>
          )
        ) : (
          <p className={kitStyles.small}>{t('typeToSearch', 'Type at least 2 letters.')}</p>
        )}
      </>
    );
  } else if (kind === 'drug') {
    picker = drug ? (
      <div className={styles.picked}>
        <span>
          {drug.display}
          {drug.form ? <span className={kitStyles.small}> · {drug.form}</span> : null}
        </span>
        {replaces ? null : (
          <Button variant="ghost" size="sm" onClick={() => setDrug(null)}>
            {t('change', 'Change')}
          </Button>
        )}
      </div>
    ) : (
      <>
        <Field
          ref={searchRef}
          label={t('searchDrugs', 'Search medicines')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          type="search"
          autoComplete="off"
          error={err('item')}
        />
        {query.trim().length < 2 ? (
          <p className={kitStyles.small}>{t('typeToSearch', 'Type at least 2 letters.')}</p>
        ) : drugs.error ? (
          <SectionError message={t('drugsFailed', "Medicines didn't load. Try again.")} onRetry={drugs.retry} error={drugs.error} />
        ) : !drugs.data ? (
          <SkeletonList rows={3} label={t('searchingDrugs', 'Searching medicines')} />
        ) : drugs.data.length ? (
          <div className={styles.results}>
            <ChoiceList<string>
              label={t('matchingDrugs', 'Matching medicines')}
              value={undefined}
              onChange={(uuid) => pickDrug(drugs.data!.find((x) => x.uuid === uuid) ?? null)}
              options={drugs.data.map((x) => ({
                key: x.uuid,
                label: x.display,
                sub: x.form,
                badge: hitBadge(hitsOf(x)),
              }))}
            />
          </div>
        ) : (
          <>
            <p className={kitStyles.small}>
              {t('noDrugMatch', 'No medicine in the drug list matches "{{q}}".', { q: query.trim() })}
            </p>
            {asOther(query.trim())}
          </>
        )}
      </>
    );
  } else if (kind === 'referral') {
    // BUG-0545: said before saving and before printing: the letter names what did not load
    const gapNote = letterSaid.length ? (
      <PaperGapNote
        lines={letterSaid}
        onRetry={() => {
          retryGaps();
          [allergies, activeOrdersRead].forEach((r) => (r?.error ? r.retry?.() : undefined));
        }}
      />
    ) : null;
    const form =
      refState === 'firstSaved' ? (
        <Alert level="warning" role="alert" title={t('firstVersionSaved', 'The first version was saved. Your later changes were not saved. Check it and add the changes if needed.')} />
      ) : refState === 'saved' ? (
        <Alert level="success" role="status" title={t('referralSaved', 'Referral saved in this visit’s notes.')}>
          {t('referralSavedBody', 'Print it or save it as a PDF for the patient to take.')}
        </Alert>
      ) : (
        <>
          {onRequestConsult ? (
            // TASK-0072: a colleague or service in this clinic is a consult (it has a question, an answer and a status)
            <Alert
              level="neutral"
              role="status"
              title={t('referralConsultInstead', 'Inside this clinic? Request a consult instead: the colleague or service answers in the app.')}
              actions={
                <Button variant="secondary" size="sm" onClick={onRequestConsult}>
                  {t('consultRequestAction', 'Request a consult')}
                </Button>
              }
            />
          ) : null}
          <Field
            label={t('referTo', 'Refer to')}
            value={ref.to}
            onChange={(e) => setRef((r) => ({ ...r, to: e.target.value }))}
            maxLength={120}
            autoComplete="off"
            hint={t('referralToHint', 'Specialty, doctor or hospital, e.g. "Cardiology, District Hospital".')}
            error={
              showErrors && refErrors.to ? t('referralNeedTo', 'Write who the patient is referred to.') : undefined
            }
          />
          <Field
            label={t('referralReason', 'Reason for referral')}
            value={ref.reason}
            onChange={(e) => setRef((r) => ({ ...r, reason: e.target.value }))}
            maxLength={250}
            autoComplete="off"
            error={
              showErrors && refErrors.reason
                ? t('referralNeedReason', 'Write the reason (at least 3 letters).')
                : undefined
            }
          />
          <Segmented<ReferralLetter['urgency']>
            label={t('urgency', 'Urgency')}
            value={ref.urgency}
            onChange={(u) => setRef((r) => ({ ...r, urgency: u }))}
            options={[
              { key: 'routine', label: t('routine', 'Routine') },
              { key: 'urgent', label: t('urgent', 'Urgent') },
              { key: 'emergency', label: t('emergency', 'Emergency') },
            ]}
          />
          <Field
            label={t('referralSummaryOptional', 'Clinical summary (optional)')}
            value={ref.summary ?? ''}
            onChange={(e) => setRef((r) => ({ ...r, summary: e.target.value }))}
            maxLength={1000}
            hint={t(
              'referralSummaryHint',
              'History, findings, what was done. Diagnoses, medicines and allergies are added from the chart.',
            )}
          />
          {refState === 'unknown' ? (
            <NotConfirmed safeAgain />
          ) : refState === 'failed' ? (
            <SaveErrorAlert
              error={refError}
              forbidden={t('referralForbidden', "You don't have access to save referrals. Ask your clinic admin.")}
              failed={t('referralNotSavedTry', 'Referral not saved. Your entries are kept. Try again.')}
            />
          ) : null}
        </>
      );
    picker = (
      <>
        {gapNote}
        {form}
      </>
    );
  } else if (kind === 'other') {
    picker = (
      <>
        {templateBlock}
        <Field
          label={t('otherOrderText', 'Describe the order')}
          value={otherText}
          onChange={(e) => setOtherText(e.target.value)}
          maxLength={250}
          autoComplete="off"
          hint={t(
            'otherOrderHint',
            'For anything not in the test or medicine lists, e.g. "Physiotherapy review". Sent as written.',
          )}
          error={err('item')}
        />
        <Segmented<Urgency>
          label={t('urgency', 'Urgency')}
          value={urgency}
          onChange={setUrgency}
          options={[
            { key: 'ROUTINE', label: t('routine', 'Routine') },
            { key: 'STAT', label: t('stat', 'STAT') },
          ]}
        />
      </>
    );
  } else {
    // order sets
    picker = !orderSets ? null : orderSets.error ? (
      <SectionError message={t('orderSetsFailed', "Order sets didn't load. Try again.")} onRetry={orderSets.retry} error={orderSets.error} />
    ) : !orderSets.data ? (
      <SkeletonList rows={3} label={t('loadingOrderSets', 'Loading order sets')} />
    ) : !orderSets.data.length ? (
      <p className={kitStyles.small}>
        {t('noOrderSets', 'No order sets are set up. Ask your clinic admin to add them, or order item by item.')}
      </p>
    ) : pickedSet ? (
      <div style={{ display: 'grid', gap: 10 }}>
        <div className={styles.picked}>
          <span>
            {pickedSet.name}
            {pickedSet.status === 'draft' ? (
              <>
                {' '}
                <AlertBadge level="neutral">{t('draftTag', 'Draft')}</AlertBadge>
              </>
            ) : null}
          </span>
          <Button variant="ghost" onClick={() => setPickedSet(null)}>
            {t('change', 'Change')}
          </Button>
        </div>
        {pickedSet.description ? (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {pickedSet.description}
          </p>
        ) : null}
        {/* TASK-0042 #9: each member is a tick row (all ticked, as the set's text says); "Last: …" from results */}
        <SetMemberPicks
          members={pickedSet.members}
          picked={setPicks}
          onToggle={(uuid) =>
            setSetPicks((p) => {
              const n = new Set(p);
              if (n.has(uuid)) {
                n.delete(uuid);
              } else {
                n.add(uuid);
              }
              return n;
            })
          }
          useLastResults={useLastResults}
        />
        {(pickedSet.derived ?? []).length || (pickedSet.missing ?? []).length ? (
        <ul className={styles.setItems} aria-label={t('setNotOrdered', 'Also in this set, not ordered')}>
          {(pickedSet.derived ?? []).map((d) => (
            <li key={`d:${d.label}`} className={styles.setItemInfo}>
              <span>{d.label}</span>
              <span className={kitStyles.small}>
                {d.from
                  ? t('setDerivedFrom', 'Calculated from {{name}}, no order', { name: d.from, interpolation: { escapeValue: false } })
                  : t('setDerived', 'Calculated, no order')}
              </span>
            </li>
          ))}
          {(pickedSet.missing ?? []).map((m) => (
            <li key={`m:${m}`} className={styles.setItemMissing} aria-label={t('setMissingAria', '{{name}}: not orderable here yet', { name: m, interpolation: { escapeValue: false } })}>
              <span>{m}</span>
              <span className={kitStyles.small}>{t('setMissing', 'Not orderable here yet')}</span>
            </li>
          ))}
        </ul>
        ) : null}
        {pickedSet.status === 'draft' ? (
          <p className={kitStyles.small} style={{ margin: 0 }}>
            {t('setDraftHint', 'Draft set: its content is waiting for clinical sign-off. Check each test before you sign.')}
          </p>
        ) : null}
        <Button
          variant="moss"
          block
          disabled={!setPicks.size}
          onClick={() => {
            const lines = basketFromSet(pickedSet, setPicks);
            if (!lines.length) {
              return;
            }
            setBasket((b) => [...b, ...lines]);
            setPickedSet(null);
            showToast(
              lines.length === 1
                ? t('setAddedOne', '1 item added to the basket.')
                : t('setAdded', '{{count}} items added to the basket.', { defaultValue_one: '{{count}} item added to the basket.', count: lines.length }),
            );
          }}
        >
          {setPicks.size
            ? t('addSetToBasket', 'Add {{count}} to basket', { count: setPicks.size })
            : t('setTickOne', 'Tick at least one test')}
        </Button>
      </div>
    ) : (
      <div className={styles.results}>
        <ChoiceList<string>
          label={t('orderSets', 'Order sets')}
          value={undefined}
          onChange={(uuid) => setPickedSet(orderSets.data!.find((x) => x.uuid === uuid) ?? null)}
          options={orderSets.data.map((x) => ({
            key: x.uuid,
            label: x.name,
            sub: [
              x.members.length === 1 ? t('oneItem', '1 item') : t('nItems', '{{count}} items', { defaultValue_one: '{{count}} item', count: x.members.length }),
              x.status === 'draft' ? t('draftTag', 'Draft') : '',
            ]
              .filter(Boolean)
              .join(' · '),
          }))}
        />
      </div>
    );
  }

  // BUG-0078: chips = the knowledgebase shortlist of the server's own options; "More" = the full server list
  const chips = orderDefaults?.chips;
  const common = (refs: Array<string> | undefined, list: Array<CodedOption>) => (refs ? resolveOptions(refs, list) : []);
  const durationChips = cfg
    ? (chips?.durations ?? [])
        .map((d) => ({ value: d.value, unit: resolveOption(d.unit, cfg.durationUnits) }))
        .filter((d): d is { value: number; unit: CodedOption } => Boolean(d.unit))
    : [];
  const durKey = (value: number, unit: string) => `${value}|${unit}`;
  const durOnChip = durationChips.find((d) => pos(f.duration) === d.value && f.durationUnits === d.unit.uuid);
  const showDurFields = !durationChips.length || durOther || (Boolean(f.duration || f.durationUnits) && !durOnChip);
  const fromDrugWords = fromDrug.map((k) =>
    k === 'doseUnits' ? t('doseUnitWord', 'dose unit') : k === 'route' ? t('routeWord', 'route') : t('dispensingUnitWord', 'dispensing unit'),
  );

  const configBlock =
    kind === 'drug' && drug ? (
      orderConfig.error ? (
        <SectionError
          message={t('orderConfigFailed', "Dose units, routes and frequencies didn't load. Try again.")}
          onRetry={orderConfig.retry} error={orderConfig.error}
        />
      ) : !cfg ? (
        <SkeletonList rows={3} label={t('loadingOrderOptions', 'Loading order options')} />
      ) : (
        <>
          {fromDrugWords.length ? (
            <p className={kitStyles.small} style={{ margin: 0 }} role="status">
              {t('filledFromDrug', 'Filled in from the medicine ({{form}}): {{list}}. Check them.', {
                form: drug.form ?? drug.display,
                list: fromDrugWords.join(', '),
                interpolation: { escapeValue: false },
              })}
            </p>
          ) : null}
          {templateBlock}
          {sentences.length ? (
            <ChipChoices<string>
              label={t('commonDoses', 'Common doses (tap to fill in)')}
              value={sentences.findIndex(sentenceOn) >= 0 ? String(sentences.findIndex(sentenceOn)) : undefined}
              onChange={(k) => applySentence(sentences[Number(k)])}
              options={sentences.map((x, i) => ({ key: String(i), label: x.label }))}
            />
          ) : null}
          <Field
            ref={doseRef}
            label={t('dose', 'Dose')}
            inputMode="decimal"
            value={f.dose}
            onChange={(e) => setField('dose')(e.target.value)}
            error={err('dose')}
          />
          <ChipPick
            label={t('doseUnit', 'Unit')}
            value={f.doseUnits}
            options={withValue(cfg.doseUnits, f.doseUnits)}
            common={common(chips?.doseUnits, cfg.doseUnits)}
            onChange={setField('doseUnits')}
            error={err('doseUnits')}
          />
          <DoseCheckNotice
            key={drug.uuid}
            check={doseCheckOf(drug, pos(f.dose), f.doseUnits)}
            dose={pos(f.dose)}
            unitUuid={f.doseUnits}
            hasQuantity={f.quantity.trim() !== ''}
            onFix={fixFormDose}
          />
          {/* TASK-0044 #8: children: latest weight, its age, dose per kg (arithmetic only, no limits) */}
          <PaediatricWeightLine
            patientUuid={patientUuid}
            birthDate={patient?.birthDate}
            dose={f.dose}
            doseUnit={withValue(cfg.doseUnits, f.doseUnits).find((u) => u.uuid === f.doseUnits)?.display}
          />
          <ChipPick
            label={t('route', 'Route')}
            value={f.route}
            options={withValue(cfg.routes, f.route)}
            common={common(chips?.routes, cfg.routes)}
            onChange={setField('route')}
            error={err('route')}
          />
          <ChipPick
            label={t('frequency', 'How often')}
            value={f.frequency}
            options={withValue(cfg.frequencies, f.frequency)}
            common={common(chips?.frequencies, cfg.frequencies)}
            onChange={setField('frequency')}
            error={err('frequency')}
          />
          {showDurFields ? (
            <>
              <Field
                label={t('duration', 'For')}
                inputMode="numeric"
                value={f.duration}
                onChange={(e) => setField('duration')(e.target.value)}
                error={err('duration')}
              />
              <ChipPick
                label={t('durationUnit', 'Unit')}
                value={f.durationUnits}
                options={withValue(cfg.durationUnits, f.durationUnits)}
                common={common(chips?.durationUnits, cfg.durationUnits)}
                onChange={setField('durationUnits')}
                error={err('durationUnits')}
              />
            </>
          ) : (
            <ChipChoices<string>
              label={t('durationFor', 'For how long')}
              value={durOnChip ? durKey(durOnChip.value, durOnChip.unit.uuid) : undefined}
              onChange={(k) => {
                const d = durationChips.find((x) => durKey(x.value, x.unit.uuid) === k);
                if (d) {
                  setF((p) => ({ ...p, duration: String(d.value), durationUnits: d.unit.uuid }));
                }
              }}
              options={durationChips.map((d) => ({
                key: durKey(d.value, d.unit.uuid),
                label: t('durationChip', '{{count}} {{unit}}', {
                  count: d.value,
                  unit: d.unit.display.toLowerCase(),
                  interpolation: { escapeValue: false },
                }),
              }))}
              after={<ChipButton onClick={() => setDurOther(true)}>{t('durationOther', 'Other')}</ChipButton>}
              error={err('duration') ?? err('durationUnits')}
            />
          )}
          <Field
            ref={qtyRef}
            label={t('quantity', 'Quantity to dispense')}
            inputMode="decimal"
            value={f.quantity}
            onChange={(e) => {
              setQtyTouched(true);
              setField('quantity')(e.target.value);
            }}
            error={err('quantity')}
            hint={
              !qtyTouched && worked && perDay && durDays
                ? t('qtyWorkedOut', 'Worked out: {{dose}} × {{perDay}} a day × {{days}} days. Check it.', {
                    dose: formatAmount(pos(f.dose)!),
                    perDay: formatAmount(perDay),
                    days: durDays,
                  })
                : undefined
            }
          />
          <ChipPick
            label={t('quantityUnit', 'Unit')}
            value={f.quantityUnits}
            options={withValue(cfg.dispensingUnits, f.quantityUnits)}
            common={common(chips?.dispensingUnits, cfg.dispensingUnits)}
            onChange={setField('quantityUnits')}
            error={err('quantityUnits')}
          />
          <SwitchRow
            label={t('asNeeded', 'As needed (PRN)')}
            checked={f.asNeeded}
            onChange={(v) => setF((p) => ({ ...p, asNeeded: v }))}
          />
          {f.asNeeded && f.asNeededFor ? (
            <p className={kitStyles.small}>{t('asNeededForLine', 'As needed for: {{reason}}', { reason: f.asNeededFor })}</p>
          ) : null}
        </>
      )
    ) : null;

  const rowsOf = (d: BasketDraft): Array<[string, string]> => {
    const rows: Array<[string, string]> =
      d.kind === 'lab'
        ? [
            [t('test', 'Test'), d.test.display],
            [t('urgency', 'Urgency'), d.urgency === 'STAT' ? t('stat', 'STAT') : t('routine', 'Routine')],
          ]
        : d.kind === 'other'
          ? [
              [t('otherOrder', 'Other order'), d.text],
              [t('urgency', 'Urgency'), d.urgency === 'STAT' ? t('stat', 'STAT') : t('routine', 'Routine')],
            ]
          : [
              [t('medicine', 'Medicine'), d.drug.display],
              [t('dose', 'Dose'), `${formatAmount(d.dose)} ${unitWord(d.doseUnits)}`],
              [t('route', 'Route'), d.route.display],
              [
                t('frequency', 'How often'),
                `${d.frequency.display}${d.asNeeded ? ` · ${t('asNeededShort', 'as needed')}` : ''}`,
              ],
              [t('duration', 'For'), `${d.duration} ${d.durationUnits.display}`],
              [t('quantity', 'Quantity to dispense'), `${formatAmount(d.quantity)} ${unitWord(d.quantityUnits)}`],
            ];
    if (d.kind === 'drug' && d.asNeeded && d.asNeededCondition) {
      rows.push([t('asNeededForLabel', 'As needed for'), d.asNeededCondition]);
    }
    if (d.kind !== 'other' && d.instructions?.trim()) {
      rows.push([t('instructions', 'Instructions'), d.instructions.trim()]);
    }
    if (d.kind === 'drug' && d.replaces) {
      const now = dosingLine(d, t('asNeededShort', 'as needed'));
      rows.unshift([t('replacesWas', 'Was'), d.replaces.was || '—']);
      if (d.replaces.mode === 'change') {
        rows.splice(1, 0, [t('replacesNowLabel', 'Now'), now]);
      }
    }
    return rows;
  };

  const basketList = n ? (
    <section aria-labelledby="order-basket-title" className={styles.basket}>
      <h2 id="order-basket-title" className={kitStyles.label}>
        {t('orderBasketN', 'Basket ({{count}})', { count: n })}
      </h2>
      <List label={t('orderBasket', 'Order basket')}>
        {basket.map((b) => {
          const line = b.draft
            ? basketLine(b.draft)
            : { name: b.incomplete?.name ?? '', detail: t('needsDose', 'Needs dose details') };
          return (
            <ListRow
              key={b.id}
              title={line.name}
              subtitle={[line.detail, b.fromSet].filter(Boolean).join(' · ')}
              extra={
                <span className={styles.basketActions}>
                  {!b.draft ? <AlertBadge level="warning">{t('needsDose', 'Needs dose details')}</AlertBadge> : null}
                  {b.draft?.kind === 'drug' ? hitBadge(hitsOf(b.draft.drug)) : null}
                  {!b.draft ? (
                    <Button
                      variant="moss"
                      size="sm"
                      onClick={() => complete(b)}
                      aria-label={t('addDoseFor', 'Add dose for {{name}}', { name: line.name })}
                    >
                      {t('addDose', 'Add dose')}
                    </Button>
                  ) : null}
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => remove(b.id)}
                    aria-label={t('removeFromBasket', 'Remove {{name}}', { name: line.name })}
                  >
                    {t('remove', 'Remove')}
                  </Button>
                </span>
              }
            />
          );
        })}
      </List>
    </section>
  ) : null;

  return (
    <AppShell
      title={
        step === 'review'
          ? sending
            ? t('reviewSendTitle', 'Review and send')
            : cosigning
              ? t('reviewCosignTitle', 'Review and cosign')
              : t('reviewOrderTitle', 'Review and sign')
          : replaces?.mode === 'change' && kind === 'drug'
            ? t('changeDose', 'Change dose')
            : replaces && kind === 'drug'
              ? t('renewTitle', 'Renew medicine')
              : t('newOrder', 'New order')
      }
      crumb={name}
      back={{ label: t('backToOrders', 'Back to orders'), to: -1 as const, fallback: listPath, ...(unsaved ? { onBack: leave } : {}) }}
      actionBar={actionBar}
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} visit={visit.data}>
        <AllergyChip patientUuid={patientUuid} allergies={allergies} />
      </PatientHeader>

      {orderingBlock ? (
        <Alert level="critical" role="status" word={t('orderingOff', 'Ordering off')} title={orderingBlock.title} data-testid="ordering-blocked">
          {orderingBlock.lines.map((l, i) => (
            <p key={i} style={{ margin: i ? '4px 0 0' : 0 }}>
              {l}
            </p>
          ))}
          {/* the server blocks orders only: a referral letter (visit note) and a consult still work */}
          {kinds.includes('referral') && kind !== 'referral' && step === 'edit' ? (
            <p style={{ margin: '4px 0 0' }}>{t('orderingStillRefer', 'You can still refer the patient: tap Refer.')}</p>
          ) : null}
        </Alert>
      ) : null}
      {orderingNotices.length ? (
        <Alert level="info" role="status" title={orderingNotices.map((x) => orderingNoticeText(x, t)).join(' ')} data-testid="ordering-notices">
          {orderingNoticeTail(t)}
        </Alert>
      ) : null}

      {drafts?.length ? (
        <Alert
          level="info"
          role="status"
          title={t('orderDraftFromAssistant', 'Draft from Assistant: check every value')}
        >
          {unmatched.length
            ? t(
                sending ? 'groupDraftUnmatchedSend' : 'groupDraftUnmatched',
                sending
                  ? 'Not found in the test list: {{list}}. Search for it below, or remove it. Nothing is sent until you tap Send for cosign.'
                  : 'Not found in the test list: {{list}}. Search for it below, or remove it. Nothing is ordered until you tap Sign.',
                {
                  list: unmatched.join(', '),
                  interpolation: { escapeValue: false },
                },
              )
            : sending
              ? t('groupDraftBodySend', 'All tests are in the basket. Nothing is sent until you tap Send for cosign.')
              : t('groupDraftBody', 'All tests are in the basket. Nothing is ordered until you tap Sign.')}
        </Alert>
      ) : draft ? (
        <Alert
          level="info"
          role="status"
          title={t('orderDraftFromAssistant', 'Draft from Assistant: check every value')}
        >
          {sending
            ? t('orderDraftBodySend', 'Values the app could not match are left empty for you. Nothing is sent until you tap Send for cosign.')
            : t('orderDraftBody', 'Values the app could not match are left empty for you. Nothing is ordered until you tap Sign order.')}
        </Alert>
      ) : doseChange ? (
        <Alert
          level="info"
          role="status"
          title={t('orderDraftFromAssistant', 'Draft from Assistant: check every value')}
        >
          {doseChangeNote
            ? t(
                sending ? 'doseChangeDraftBodySend' : 'doseChangeDraftBody',
                sending
                  ? 'New dose filled in from what you said: {{said}}. Check the quantity to dispense too. Nothing is sent until you tap Send for cosign.'
                  : 'New dose filled in from what you said: {{said}}. Check the quantity to dispense too. Nothing is ordered until you tap Sign order.',
                {
                  said: doseChangeNote,
                  interpolation: { escapeValue: false },
                },
              )
            : sending
              ? t('doseChangeDraftNoDoseSend', 'No new dose was heard. Enter it below. Nothing is sent until you tap Send for cosign.')
              : t('doseChangeDraftNoDose', 'No new dose was heard. Enter it below. Nothing is ordered until you tap Sign order.')}
        </Alert>
      ) : medChange && prefill ? (
        <Alert
          level="info"
          role="status"
          title={t('orderDraftFromAssistant', 'Draft from Assistant: check every value')}
        >
          {sending ? t('renewDraftBodySend', 'Nothing is sent until you tap Send for cosign.') : t('renewDraftBody', 'Nothing is ordered until you tap Sign order.')}
        </Alert>
      ) : null}

      {seedNote}

      {supervisorGated ? <SupervisorGate feature={supervisor!} online={online} /> : null}

      {visit.data === null ? (
        <NoActiveVisit purpose="order" patientName={name} online={online} visitStart={visitStart} autoOpen />
      ) : null}

      {prefill?.order.error ? (
        <SectionError
          message={t('prefillFailed', "The order didn't load. Try again, or place a new order.")}
          onRetry={prefill.order.retry} error={prefill.order.error}
        />
      ) : prefill && !prefill.order.data ? (
        <SkeletonList rows={3} label={t('loadingTheOrder', 'Loading the order')} />
      ) : null}
      {prefillNote === 'ended' ? (
        <Alert
          level="warning"
          role="status"
          title={t('prefillEnded', 'This order has already ended. Signing places a new order with the same values.')}
        />
      ) : prefillNote === 'notForRole' ? (
        <Alert
          level="warning"
          role="status"
          title={t('prefillNotForRole', 'This type of order is not available for your role. Nothing was copied.')}
        />
      ) : prefillNote === 'incomplete' ? (
        <Alert
          level="warning"
          role="status"
          title={t('prefillIncomplete', 'Some values of the old order are missing. Fill in the empty fields.')}
        />
      ) : null}

      {step === 'edit' ? (
        <>
          <h2 ref={formHead} tabIndex={-1} className={kitStyles.srOnly}>
            {t('orderFormHeading', 'Order details')}
          </h2>
          {kind !== 'referral' ? (
            <AllergyNotice patientUuid={patientUuid} allergies={allergies} before={cosigning ? 'cosign' : 'order'} onlyProblems />
          ) : null}
          <Card className={styles.form}>
            {/* TASK-0067: one allowed tab (pharmacist: Medicines) = no tab row at all */}
            {kinds.length > 1 ? (
              <Segmented<Kind>
                label={t('orderKind', 'What to order')}
                value={kind}
                onChange={(k) => {
                  // BUG-0078: moving on to another tab with a finished order on the form puts it in the basket (said in
                  // a toast and shown in the basket list); an unfinished one stays on its tab, as before.
                  if (k !== kind && started && order && !completing) {
                    const nm = basketLine(order).name;
                    if (addCurrent()) {
                      showToast(
                        t('addedNamedToBasket', '{{name}} added to the basket.', {
                          name: nm,
                          interpolation: { escapeValue: false },
                        }),
                      );
                    }
                  }
                  setKind(k);
                  setShowErrors(false);
                  if (k === 'lab' || k === 'drug') {
                    setFocusSearch(true);
                  }
                }}
                options={(
                  [
                    { key: 'lab', label: t('ordersLabs', 'Labs') },
                    { key: 'set', label: t('ordersSets', 'Sets') },
                    { key: 'drug', label: t('ordersMeds', 'Meds') },
                    { key: 'other', label: t('otherOrders', 'Other') },
                    { key: 'referral', label: t('ordersReferral', 'Refer') },
                  ] as Array<{ key: Kind; label: string }>
                ).filter((o) => kinds.includes(o.key))}
              />
            ) : null}
            {completing ? (
              <Alert
                level="info"
                role="status"
                title={t('completingDose', 'Add the dose for this medicine from the order set.')}
              />
            ) : null}
            {replaces && kind === 'drug' ? (
              <Alert
                level="info"
                role="status"
                title={
                  replaces.mode === 'change'
                    ? t('changingDoseOf', 'Changing the dose of {{name}}', {
                        name: drug?.display ?? '',
                        interpolation: { escapeValue: false },
                      })
                    : t('renewingName', 'Renewing {{name}}', {
                        name: drug?.display ?? '',
                        interpolation: { escapeValue: false },
                      })
                }
              >
                {sending
                  ? t('replacesNowSend', 'Now: {{line}}. Edit what changes. Once a doctor cosigns, the current order stops and this one starts.', {
                      line: replaces.was,
                      interpolation: { escapeValue: false },
                    })
                  : t(
                      'replacesNow',
                      'Now: {{line}}. Edit what changes. When you sign, the current order stops and this one starts.',
                      { line: replaces.was, interpolation: { escapeValue: false } },
                    )}
              </Alert>
            ) : null}
            {picker}
            {kind === 'drug' && drug && hitsOf(drug).length
              ? hitAlert(
                  drug,
                  hitsOf(drug),
                  <p className={kitStyles.small}>
                    {t(
                      'allergyHitFormBody',
                      'Check before you order. To sign it anyway, you will choose a reason on the review.',
                    )}
                  </p>,
                )
              : null}
            {replaces && kind === 'drug' ? (
              <p className={kitStyles.small} style={{ margin: 0 }}>
                {t('switchMedicineHint', 'To switch to another medicine, stop this one and order the new one.')}
              </p>
            ) : null}
            {alreadyActive ? (
              <div className={styles.activeNote} role="status">
                <AlertBadge level="warning">{t('alreadyActiveBadge', 'Already active')}</AlertBadge>
                <p className={kitStyles.small} style={{ margin: 0 }}>
                  {alreadyActive.kind === 'drug'
                    ? t(
                        'alreadyActiveDrug',
                        '{{name}} is already active (since {{date}}). Renew or change the dose instead?',
                        {
                          name: alreadyActive.order.name,
                          date: alreadyActive.order.activated ? formatDisplayDate(alreadyActive.order.activated) : '—',
                          interpolation: { escapeValue: false },
                        },
                      )
                    : t('alreadyActiveTest', '{{name}} is already ordered (since {{date}}) and waiting for a result.', {
                        name: alreadyActive.order.name,
                        date: alreadyActive.order.activated ? formatDisplayDate(alreadyActive.order.activated) : '—',
                        interpolation: { escapeValue: false },
                      })}
                </p>
                {alreadyActive.kind === 'drug' && onOpenExisting ? (
                  <span className={styles.basketActions}>
                    <Button variant="moss" size="sm" onClick={() => onOpenExisting('renew', alreadyActive.order.uuid)}>
                      {t('renew', 'Renew')}
                    </Button>
                    <Button variant="moss" size="sm" onClick={() => onOpenExisting('change', alreadyActive.order.uuid)}>
                      {t('changeDose', 'Change dose')}
                    </Button>
                  </span>
                ) : null}
              </div>
            ) : null}
            {kind === 'lab' && test ? templateBlock : null}
            {kind === 'lab' && test ? (
              <Segmented<Urgency>
                label={t('urgency', 'Urgency')}
                value={urgency}
                onChange={setUrgency}
                options={[
                  { key: 'ROUTINE', label: t('routine', 'Routine') },
                  { key: 'STAT', label: t('stat', 'STAT') },
                ]}
              />
            ) : null}
            {configBlock}
            {(kind === 'lab' && test) || (kind === 'drug' && drug) ? (
              <Field
                label={t('instructionsOptional', 'Instructions (optional)')}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                maxLength={250}
              />
            ) : null}
          </Card>
          {basketList}
        </>
      ) : (
        <Card className={styles.form} aria-labelledby="order-review-title">
          <h2 id="order-review-title" ref={reviewHead} tabIndex={-1} className={kitStyles.label}>
            {sending
              ? t('checkBeforeSending', 'Check before you send')
              : cosigning
                ? t('checkBeforeCosigning', 'Check before you cosign')
                : t('checkBeforeSigning', 'Check before you sign')}
          </h2>
          <AllergyNotice patientUuid={patientUuid} allergies={allergies} before={cosigning ? 'cosign' : 'order'} />
          <dl className={styles.review}>
            <div>
              <dt>{t('patient', 'Patient')}</dt>
              <dd>{name}</dd>
            </div>
            <div>
              <dt>{t('visit', 'Visit')}</dt>
              <dd>{visit.data?.type ?? '—'}</dd>
            </div>
            {signingSupervisor ? (
              // H16: the doctor recorded on the order is said before the tap that records them
              <div>
                <dt>{t('supervisorLabel', 'Supervising doctor')}</dt>
                <dd style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 12px' }} data-testid="review-supervisor">
                  <span>{signingSupervisor.name}</span>
                  {supervisor!.canChoose ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setChangeSupervisor(true)}
                      disabled={signing}
                      aria-label={t('supervisorChangeNamed', 'Change supervising doctor, now {{name}}', { name: signingSupervisor.name, interpolation: { escapeValue: false } })}
                    >
                      {t('change', 'Change')}
                    </Button>
                  ) : null}
                </dd>
              </div>
            ) : null}
          </dl>
          {basket.map((b, i) => (
            <div key={b.id} className={styles.reviewItem}>
              <div className={styles.reviewItemHead}>
                <span className={kitStyles.label}>
                  {basket.length > 1 ? t('orderN', 'Order {{n}}', { n: i + 1 }) : t('theOrder', 'Order')}
                </span>
                <span className={styles.basketActions}>
                  {!b.draft ? (
                    <Button variant="moss" size="sm" onClick={() => complete(b)}>
                      {t('addDose', 'Add dose')}
                    </Button>
                  ) : (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => edit(b)}
                      disabled={signing}
                      aria-label={t('editBasketItem', 'Edit {{name}}', {
                        name: basketLine(b.draft).name,
                        interpolation: { escapeValue: false },
                      })}
                    >
                      {t('edit', 'Edit')}
                    </Button>
                  )}
                  {basket.length > 1 || !b.draft ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => remove(b.id)}
                      disabled={signing}
                      aria-label={t('removeFromBasket', 'Remove {{name}}', {
                        name: b.draft ? basketLine(b.draft).name : (b.incomplete?.name ?? ''),
                      })}
                    >
                      {t('remove', 'Remove')}
                    </Button>
                  ) : null}
                </span>
              </div>
              {b.draft?.kind === 'drug' && b.draft.replaces ? (
                <Alert
                  level="info"
                  title={
                    b.draft.replaces.mode === 'change'
                      ? t('changesDoseOf', 'Changes the dose of {{name}}', {
                          name: b.draft.drug.display,
                          interpolation: { escapeValue: false },
                        })
                      : t('renewsName', 'Renews {{name}}', {
                          name: b.draft.drug.display,
                          interpolation: { escapeValue: false },
                        })
                  }
                >
                  {sending
                    ? t('replacesHintSend', 'The current order stops once a doctor cosigns this one. Until then it stays as it is.')
                    : b.draft.replaces.ends
                      ? t(
                          'replacesHintEnds',
                          'The current order (ends {{date}}) stops when you sign. This one starts now.',
                          { date: formatDisplayDate(b.draft.replaces.ends) },
                        )
                      : t('replacesHint', 'The current order stops when you sign. This one starts now.')}
                </Alert>
              ) : null}
              {b.draft && b.unconfirmedTemplate ? (
                <Alert
                  level="warning"
                  role="status"
                  data-testid="review-template"
                  title={t('otReviewUnconfirmed', 'Filled in from the template "{{name}}" (saved {{when}}). It may be an old version.', {
                    name: b.unconfirmedTemplate.name,
                    when: b.unconfirmedTemplate.made,
                    interpolation: { escapeValue: false },
                  })}
                  actions={
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={signing}
                      onClick={() => setBasket((list) => list.map((x) => (x.id === b.id ? { ...x, unconfirmedTemplate: undefined } : x)))}
                    >
                      {b.draft.kind === 'drug' ? t('otReviewDoseOk', 'The dose is right') : t('otReviewWordsOk', 'The text is right')}
                    </Button>
                  }
                >
                  {b.draft.kind === 'drug'
                    ? t('otReviewCheckDose', 'Check the dose. Tap Edit to change it.')
                    : t('otReviewCheckWords', 'Check the text. Tap Edit to change it.')}
                </Alert>
              ) : null}
              {b.draft?.kind === 'drug' && needsReason(b)
                ? hitAlert(
                    b.draft.drug,
                    hitsOf(b.draft.drug),
                    <div className={styles.allergyReason}>
                      <ChoiceList<OverrideReason>
                        label={t('allergyReasonLabel', 'Reason to order despite the allergy (required)')}
                        value={overrides[b.id]?.reason}
                        onChange={(r) =>
                          setOverrides((o) => ({ ...o, [b.id]: { other: o[b.id]?.other ?? '', reason: r } }))
                        }
                        options={OVERRIDE_REASONS.map((r) => ({
                          key: r,
                          label: t(`allergyReason_${r}`, OVERRIDE_REASON_LABELS[r]),
                        }))}
                      />
                      {overrides[b.id]?.reason === 'other' ? (
                        <Field
                          label={t('allergyReasonOther', 'Your reason')}
                          value={overrides[b.id]?.other ?? ''}
                          onChange={(e) => {
                            const v = e.target.value;
                            setOverrides((o) => ({ ...o, [b.id]: { reason: 'other', other: v } }));
                          }}
                          maxLength={180}
                        />
                      ) : null}
                      <p className={kitStyles.small}>
                        {sending
                          ? t('allergyReasonStoredSend', 'The reason goes to the cosigning doctor and is saved with the order for the pharmacist.')
                          : t('allergyReasonStored', 'The reason is saved with the order for the pharmacist.')}
                      </p>
                    </div>,
                  )
                : null}
              {b.draft?.kind === 'drug' ? (
                <DoseCheckNotice
                  check={doseCheckOf(b.draft.drug, b.draft.dose, b.draft.doseUnits.uuid)}
                  dose={b.draft.dose}
                  unitUuid={b.draft.doseUnits.uuid}
                  hasQuantity
                  disabled={signing}
                  onFix={(fix) => fixReviewDose(b, fix)}
                />
              ) : null}
              {b.draft ? (
                <dl className={styles.review}>
                  {rowsOf(b.draft).map(([k, v]) => (
                    <div key={k}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className={kitStyles.small}>
                  {b.incomplete?.name} · {t('needsDose', 'Needs dose details')}
                </p>
              )}
            </div>
          ))}
          {!basket.length ? (
            <p className={kitStyles.small}>
              {t('basketEmpty', 'The basket is empty. Tap Add more to choose an order.')}
            </p>
          ) : null}
          {sending ? (
            <div className={styles.form} style={{ padding: 0 }} data-testid="cosign-box">
              <CosignerPicker
                path={cosignPicker?.path}
                visitUuid={cosignPicker?.visitUuid ?? visit.data?.uuid}
                online={online}
                value={cosigner}
                onChange={(c) => {
                  setCosigner(c);
                  setCosignerMissing(false);
                  setSignError(null);
                }}
                error={cosignerMissing && !cosigner ? t('cosignChooseWho', 'Choose who cosigns.') : undefined}
                disabled={signing}
              />
              <TextAreaField
                label={t('cosignNoteLabel', 'Note for the cosigner (optional)')}
                value={cosignNote}
                onChange={(e) => setCosignNote(e.target.value)}
                maxLength={NOTE_MAX}
                rows={2}
                disabled={signing}
              />
            </div>
          ) : null}
          <p className={kitStyles.small}>
            {sending
              ? t('sendHint', 'Send for cosign holds these orders until the doctor cosigns. Nothing reaches the lab, the pharmacy or the order list before that.')
              : cosigning
                ? t('cosignEditHint', 'Cosign places these orders now, under your name, in the visit of the request. The sender is recorded too, and sees what you changed.')
                : ready.length > 1
                  ? t('signHintN', 'Sign places all {{count}} orders now, together, under your name, in this visit.', { defaultValue_one: 'Sign places {{count}} order now, under your name, in this visit.',
                      count: ready.length,
                    })
                  : t('signHint', 'Sign order places it now, under your name, in this visit.')}
          </p>
        </Card>
      )}
      {signingSupervisor ? (
        <Sheet open={changeSupervisor} onClose={() => setChangeSupervisor(false)} title={t('supervisorWho', 'Who is supervising you today?')}>
          <SupervisorChooser
            feature={supervisor!}
            online={online}
            context="sheet"
            onDone={() => {
              setChangeSupervisor(false);
              setSignError(null);
            }}
          />
        </Sheet>
      ) : null}
      <Sheet
        open={confirmLeave}
        onClose={() => {
          leaveGuard.stay();
          setConfirmLeave(false);
        }}
        title={t('discardOrderQ', 'Discard this order?')}
        footer={
          <>
            <Button
              onClick={() => {
                leaveGuard.stay();
                setConfirmLeave(false);
              }}
            >
              {t('keepEditing', 'Keep editing')}
            </Button>
            <Button variant="danger" onClick={() => leaveGuard.leave(() => exitForm(navigate, listPath))}>
              {t('discard', 'Discard')}
            </Button>
          </>
        }
      >
        <p className={kitStyles.small}>
          {n > 0
            ? sending || cosigning
              ? t('discardOrderBasketSend', 'Nothing is sent. The {{count}} orders in the basket are not saved.', { count: n + (started && !completing ? 1 : 0) })
              : t('discardOrderBasket', 'Nothing is signed. The {{count}} orders in the basket are not saved.', { count: n + (started && !completing ? 1 : 0) })
            : sending || cosigning
              ? t('discardOrderNoteSend', 'Nothing is sent. What you entered is not saved.')
              : t('discardOrderNote', 'Nothing is signed. What you entered is not saved.')}
        </p>
      </Sheet>
    </AppShell>
  );
}

/** BUG-0450: the refusal in plain words, for a user who has left the form (the form itself says more). */
function orderSaveWords(e: unknown, mode: 'sign' | 'send' | 'cosign' | undefined, t: ReturnType<typeof useTranslation>['t']) {
  const ord = orderingRefusal(e);
  const detail =
    decisionText(e, 'cosign', t) ??
    (ord ? orderingRefusalText(ord, mode === 'cosign' ? 'cosign' : 'sign', t) : isSupervisorRefusal(e) ? undefined : httpStatus(e) === 400 ? (refusalWords(e, t) ?? pendingErrorText(e)) : undefined);
  return { state: e instanceof DecisionNotConfirmed ? ('not-confirmed' as const) : undefined, detail };
}

export default function NewOrderScreen({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const atSpot = useSaveSpot(patientUuid); // BUG-0450
  const config = useConfig<AgenticConfig>();
  // TASK-0072: the Refer tab links to Request a consult (nothing until the consult module answers for this user)
  const consults = useConsultFeature({ lists: false });
  const session = useSession();
  const navigate = useNavigate();
  const online = useOnline();
  const { patient, isLoading } = usePatient(patientUuid);
  const visit = useActiveVisit(patientUuid);
  // TASK-0037: also picks up a draft sent while this form is already open (then the form below restarts with it)
  const ev = useAssistantDraftEvent();
  const cardUuid = useCardUuid();
  const grouped =
    ev?.draft.orders && Array.isArray(ev.draft.orders) && ev.draft.orders.length > 1 ? ev.draft.orders : undefined;
  const draft = grouped ? undefined : ev?.draft.order;
  const medChange = ev?.draft.medChange;
  const providerUuid = session?.currentProvider?.uuid;
  const revalidate = useRevalidatePatient();
  const [params] = useSearchParams();
  // TASK-0071: a mid-level's supervising doctor (nothing for anyone else, or on a server without module 1.5.0)
  const supervisor = useSupervisorFeature();
  // TASK-0085: the own ordering status (episodes >= 1.9.1; nothing asked on older servers)
  const ordering = useOrderingStatus(true);
  const types = {
    testOrderTypeUuid: config.orders?.testOrderTypeUuid,
    drugOrderTypeUuid: config.orders?.drugOrderTypeUuid,
  };
  // TASK-0036: ?renew= / ?change= / ?again= <order uuid> opens the form for an existing order
  const mode: PrefillMode | undefined = params.get('renew')
    ? 'renew'
    : params.get('change')
      ? 'change'
      : params.get('again')
        ? 'again'
        : undefined;
  const fromUuid = mode ? (params.get(mode) ?? undefined) : undefined;
  const existing = useExistingOrder(fromUuid);
  const active = useActiveOrders(patientUuid, config.orders?.careSettingUuid, config.paging?.listMaxPages);
  const allergyClasses = useMemo(() => normaliseAllergyClasses(config.allergyClasses), [config.allergyClasses]);
  const frequencyPerDay = useFrequencyPerDay();
  const formKey = `${mode ?? ''}:${fromUuid ?? ''}:${ev?.seq ?? 0}`;
  // TASK-0052: the form restarts for a different item (renew / change / new assistant draft, another patient): new uuids
  // TASK-0052: opened from an assistant card = that card's uuid for the encounter (minted when the card was shown)
  const [encounterUuid, renewUuid, uuids] = useClientUuid(`${patientUuid}|${formKey}`, cardUuid);
  // BUG-0449: the referral letter is a note of its own: its uuids stay the same on every try of this letter
  const [letterUuid, renewLetter, letterIds] = useClientUuid(`${patientUuid}|${formKey}`);
  const outcome = useSaveOutcomeCopy();
  const orderConfig = useOrderEntryConfig();
  const pendingWritten = usePendingOrderWritten();
  // the request this form just cosigned or sent again: its new status is not a problem to show while the screen leaves
  const finishedSeed = useRef<string | undefined>(undefined);
  // hooks the form needs, called before the early return below (same order on every render)
  const allergies = useAllergies(patientUuid);
  const labTests = useVisibleLabOrderables(config.orders?.labOrderablesConceptSetUuid);
  const orderSets = useAllOrderSets(types);
  const visitStart = useVisitStart(patientUuid);

  // TASK-0070: how this New order ends. A cosign persona (sign = cosign) sends it for cosign; ?cosign=<pending uuid> is
  // a doctor's Edit and cosign; ?resend=<pending uuid> is the sender's Edit and resend of a returned order.
  const policy = usePersonaPolicy();
  const cosign = useCosignFeature();
  const cosignParam = params.get('cosign') ?? undefined;
  const resendParam = params.get('resend') ?? undefined;
  const entry = orderEntry(policy);
  const reviewMode: 'sign' | 'send' | 'cosign' = cosignParam && cosign.canCosign ? 'cosign' : entry === 'cosign' ? 'send' : 'sign';
  const seedUuid = reviewMode === 'cosign' ? cosignParam : reviewMode === 'send' && resendParam && cosign.canSubmit ? resendParam : undefined;
  // a ?cosign= / ?resend= link while the server is still asked whether cosign is there: wait (never an empty Sign form)
  const linkWaits = Boolean((cosignParam && cosign.inboxAvailability === 'checking') || (resendParam && entry === 'cosign' && cosign.sentAvailability === 'checking'));
  const linkRefused = !linkWaits && Boolean((cosignParam && !cosign.canCosign) || (resendParam && !(entry === 'cosign' && cosign.canSubmit)));
  const pending = usePendingOrder(cosign.path, seedUuid);
  const seedProblem: string | undefined = (() => {
    const p = pending.data;
    if (!seedUuid || !p || finishedSeed.current === seedUuid) {
      return undefined;
    }
    if (p.patientUuid !== patientUuid) {
      return t('cosignOtherPatient', 'This request is for another patient. Open it from the list again.');
    }
    if (reviewMode === 'cosign' && !canDecide(cosign, p)) {
      return p.status === 'PENDING'
        ? t('cosignNotYours', 'This order was sent to {{name}}. Only they (or a clinic admin) can cosign or return it.', {
            name: p.cosignerName ?? t('cosignAnotherDoctor', 'another doctor'),
            interpolation: { escapeValue: false },
          })
        : t('cosignNotPendingAny', 'This request is not waiting for cosign any more. Nothing was changed.');
    }
    if (reviewMode === 'send' && (p.status !== 'RETURNED' || !isMySubmission(cosign, p))) {
      return t('cosignResendNotReturned', 'Only an order that was returned to you can be edited and sent again.');
    }
    return undefined;
  })();
  const seed = useMemo(
    () => (seedUuid && pending.data && orderConfig.data && !seedProblem ? basketItemsFromPending(pending.data, orderConfig.data, config.orders?.otherConceptUuid) : undefined),
    [seedUuid, pending.data, orderConfig.data, seedProblem, config.orders?.otherConceptUuid],
  );
  const back = { label: t('backToOrders', 'Back to orders'), to: -1 as const, fallback: `/patient/${encodeURIComponent(patientUuid)}/orders` };
  if (linkWaits || linkRefused) {
    return (
      <AppShell title={cosignParam ? t('cosignEdit', 'Edit and cosign') : t('cosignEditResend', 'Edit and resend')} back={back}>
        {linkRefused ? (
          <Alert level="neutral" role="status" title={t('notForYourRole', 'Not available for your role.')}>
            {t('cosignNotAvailableNext', 'Cosign is not set up for your account or on this server yet. Ask your clinic admin if you need it.')}
          </Alert>
        ) : (
          <SkeletonList rows={3} label={t('cosignLoadingOne', 'Loading the order')} />
        )}
      </AppShell>
    );
  }
  if (seedUuid && (!seed || seedProblem)) {
    // the request is still loading (or cannot be edited here): no empty form underneath
    return (
      <AppShell title={reviewMode === 'cosign' ? t('cosignEdit', 'Edit and cosign') : t('cosignEditResend', 'Edit and resend')} back={back}>
        {seedProblem ? (
          <Alert level="warning" role="status" title={seedProblem} />
        ) : httpStatus(pending.error) === 404 ? (
          <Alert level="neutral" role="status" title={t('cosignGone', 'This request is no longer there. It may have been withdrawn.')} />
        ) : pending.error || orderConfig.error ? (
          <SectionError
            message={t('cosignOneFailed', "This order didn't load. Try again.")}
            onRetry={() => (pending.error ? pending.retry() : orderConfig.retry())}
            error={pending.error ?? orderConfig.error}
          />
        ) : (
          <SkeletonList rows={3} label={t('cosignLoadingOne', 'Loading the order')} />
        )}
      </AppShell>
    );
  }
  const p = pending.data;
  const seedNote =
    seed && p ? (
      <Alert
        level={reviewMode === 'cosign' ? 'info' : 'warning'}
        role="status"
        title={
          reviewMode === 'cosign'
            ? t('cosignEditingFrom', "Editing {{name}}'s order request", { name: p.submitterName || t('cosignSender', 'the sender'), interpolation: { escapeValue: false } })
            : t('cosignReturnedBy', 'Returned by {{name}}', { name: p.decidedByName ?? p.cosignerName ?? '', interpolation: { escapeValue: false } })
        }
      >
        {reviewMode === 'cosign'
          ? [p.note ? t('cosignNoteQuoted', 'Their note: {{note}}', { note: p.note, interpolation: { escapeValue: false } }) : '', t('cosignEditingNext', 'Change what you need, then tap Cosign. The sender sees what you changed.')]
              .filter(Boolean)
              .join(' ')
          : [p.returnReason ? t('cosignReasonLine', 'Reason: {{reason}}', { reason: p.returnReason, interpolation: { escapeValue: false } }) : '', t('cosignResendNext', 'Change what is needed, then send it again.')]
              .filter(Boolean)
              .join(' ')}
        {seed.dropped ? (
          <p style={{ margin: '6px 0 0' }}>
            {t('cosignDropped', '{{count}} lines of the request could not be loaded here. Check against the request before you go on.', { defaultValue_one: '{{count}} line of the request could not be loaded here. Check against the request before you go on.', count: seed.dropped })}
          </p>
        ) : null}
      </Alert>
    ) : undefined;
  // Edit and cosign: the orders go into the request's own visit (the server checks it), whatever visit is open now
  const viewVisit: typeof visit =
    reviewMode === 'cosign' && p?.visitUuid
      ? { ...visit, data: { uuid: p.visitUuid, type: visit.data?.uuid === p.visitUuid ? visit.data.type : t('cosignVisitOfRequest', 'Visit of the request') } }
      : visit;
  return (
    <NewOrderView
      key={`${formKey}|${reviewMode}|${seedUuid ?? ''}`}
      reviewMode={reviewMode}
      cosignPicker={reviewMode === 'send' ? { path: cosign.path, visitUuid: visit.data?.uuid } : undefined}
      seedBasket={seed?.items}
      seedNote={seedNote}
      supervisor={supervisor}
      ordering={ordering}
      medChange={medChange && typeof medChange === 'object' && mode !== 'again' ? medChange : undefined}
      prefill={mode && fromUuid ? { mode, order: existing } : undefined}
      activeOrders={active.data}
      activeOrdersRead={active}
      drugOrderTypeUuid={config.orders?.drugOrderTypeUuid}
      otherConceptUuid={config.orders?.otherConceptUuid}
      onOpenExisting={(m, uuid) => navigate(prefillPath(patientUuid, m, uuid))}
      allergyClasses={allergyClasses}
      labDisplayNames={config.labDisplayNames}
      drafts={grouped}
      // TASK-0042 #9: same query (and SWR cache) as the summary's Latest labs; read only while a set is open
      useLastResults={() => usePatientLabResults(patientUuid, config.results?.pageSize ?? 100)}
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      visit={viewVisit}
      allergies={allergies}
      online={online}
      providerUuid={providerUuid}
      orderConfig={orderConfig}
      labTests={labTests}
      // BUG-0078: knowledgebase order defaults (bundled) + the server's times-a-day per frequency
      orderDefaults={KB_ORDER_DEFAULTS}
      frequencyPerDay={frequencyPerDay.data}
      // TASK-0084: admin-built order templates of the picked orderable (fetched per orderable, never pre-selected)
      useOrderTemplatePicks={(k) => useTemplatePicks(k, config.orders?.otherConceptUuid)}
      readOrderTemplates={(k) => readTemplates(k, config.orders?.otherConceptUuid)}
      useDrugs={useDrugSearch}
      useDrugFacts={useDrugFacts}
      orderSets={orderSets}
      draft={draft && typeof draft === 'object' ? draft : undefined}
      initialKind={params.get('kind') === 'drug' ? 'drug' : params.get('kind') === 'referral' ? 'referral' : undefined}
      onRequestConsult={consults.canRequest ? () => navigate(requestConsultPath(patientUuid)) : undefined}
      onSaveReferral={
        config.visitNote?.encounterTypeUuid
          ? (text) =>
        atSpot({ what: t('referralTitle', 'Referral letter'), form: `/patient/${encodeURIComponent(patientUuid)}/orders/new?kind=referral`, record: `/patient/${encodeURIComponent(patientUuid)}/notes`, typed: text }, async (spot) => {
              // TASK-0039 #17: no referral order type in this distro: the letter is a visit note (one POST, this tap)
              const payload = buildVisitNotePayload({
                patientUuid,
                visitUuid: visit.data!.uuid,
                text,
                cfg: config.visitNote,
                locationUuid: session?.sessionLocation?.uuid,
                providerUuid,
              });
              const edited = letterIds.editedSinceFirstTry(text);
              const res = await saveOnceAndRenew(renewLetter, {
                uuid: letterUuid,
                post: () => saveVisitNote(withNoteUuids(payload, letterUuid, letterIds.child)),
                verify: verifyEncounter,
                sameRecord: ownedBy(patientUuid),
              });
              // BUG-0415: saved: said at once; the notes lists reload in the background
              revalidate(patientUuid, { outdated: isNotesListKey, stillValid: isAllergyKey });
              if (res.outcome === 'already-saved' && (!edited || !spot.here())) {
                outcome.on(spot).announce(res.outcome, edited, '');
              }
              return { firstVersion: res.outcome === 'already-saved' && edited };
            })
          : undefined
      }
      visitStart={unlessDeceased(patient, visitStart)}
      onSign={(orders, extra) =>
        atSpot({
          item: reviewMode === 'cosign' && seedUuid ? `pending:${seedUuid}` : 'orders',
          what: reviewMode === 'cosign' ? t('leftCosign', 'Cosign') : reviewMode === 'send' ? t('leftSendCosign', 'Send for cosign') : t('leftOrder', 'Order'),
          form: reviewMode === 'cosign' && seedUuid ? `/cosign/${encodeURIComponent(seedUuid)}` : `/patient/${encodeURIComponent(patientUuid)}/orders/new`,
          record: reviewMode === 'cosign' && seedUuid ? `/cosign/${encodeURIComponent(seedUuid)}` : reviewMode === 'send' ? '/tasks' : `/patient/${encodeURIComponent(patientUuid)}/orders`,
          typed: orders.map((o) => [basketLine(o).name, basketLine(o).detail].filter(Boolean).join(': ')).join('\n'),
          tell: (e) => orderSaveWords(e, reviewMode, t),
        }, async (spot) => {
        const ctx = {
          patientUuid,
          visitUuid: viewVisit.data!.uuid,
          providerUuid: providerUuid!,
          locationUuid: (reviewMode === 'cosign' ? (p?.basket?.location as string | undefined) : undefined) ?? session?.sessionLocation?.uuid,
          cfg: config.orders,
        };
        const other = {
          otherConceptUuid: config.orders?.otherConceptUuid,
          otherOrderTypeUuid: config.orders?.otherOrderTypeUuid,
          testOrderTypeUuid: config.orders?.testOrderTypeUuid,
        };
        const ordersPath = `/patient/${encodeURIComponent(patientUuid)}/orders`;
        if (reviewMode === 'cosign' && seedUuid) {
          // TASK-0070 Edit and cosign: ONE POST /cosign with the edited basket (the server records what changed; a
          // repeat on a cosigned row returns the same orders, alreadyCosigned)
          // BUG-0446: after a lost reply the request is read again, as Sign does
          let done: Awaited<ReturnType<typeof decideOnce<Awaited<ReturnType<typeof cosignPendingOrder>>>>>;
          try {
            done = await decideOnce({
              path: cosign.path,
              uuid: seedUuid,
              from: 'PENDING',
              to: 'COSIGNED',
              post: () => cosignPendingOrder(cosign.path, seedUuid, pendingBasket(buildBasketPayload(ctx, orders, other))),
            });
            if (done.record?.decidedBy?.uuid && cosign.me.user && done.record.decidedBy.uuid !== cosign.me.user) {
              throw new DecidedOtherwise(done.record); // someone else cosigned it, without these changes
            }
          } catch (e) {
            if (e instanceof DecidedOtherwise) {
              pendingWritten({ ...e.record, uuid: seedUuid }, { patientUuid, ordersPlaced: true });
            } else if (e instanceof DecisionNotConfirmed) {
              revalidate(patientUuid, ALLERGIES_STAY);
            }
            throw e;
          }
          const res = done.response;
          finishedSeed.current = seedUuid;
          pendingWritten({ status: 'COSIGNED', ...(done.record ?? res?.pendingOrder), uuid: seedUuid }, { patientUuid, ordersPlaced: true });
          spot.toast(
            res?.alreadyCosigned
              ? t('cosignAlready', 'Already cosigned. Nothing new was placed.')
              : t('cosignDoneN', '{{count}} orders cosigned. They are active now, under your name.', {
                  defaultValue_one: '{{count}} order cosigned. It is active now, under your name.',
                  count: res?.orders?.length || orders.length,
                }),
            res?.alreadyCosigned ? 'info' : 'success',
          );
          // TASK-0085 (1.9.1): e.g. the sender can't order now; the cosign was saved: a note, not an error
          ((res as { warnings?: Array<{ message?: string }> } | undefined)?.warnings ?? []).forEach((w) => (w?.message ? spot.toast(w.message, 'warning', 8000) : undefined));
          spot.leave(() => goUpTo(navigate, cosign.inboxOn ? '/cosign' : ordersPath));
          return;
        }
        if (reviewMode === 'send') {
          // TASK-0070 Send for cosign (ADR 0014): the form's client uuid is the pending order's uuid, the same on every
          // retry; an unknown outcome is read back by that uuid before anything is sent again. Nothing is ordered here.
          const who = extra?.cosigner;
          if (!who) {
            throw new Error('No cosigner');
          }
          const basket = pendingBasket(buildBasketPayload(ctx, orders, other));
          const body = { cosigner: who.uuid, note: extra?.note?.trim() || undefined, basket };
          const edited = uuids.editedSinceFirstTry(body);
          let result: Awaited<ReturnType<typeof saveOnce>>;
          try {
            result = await saveOnce({
              uuid: encounterUuid,
              post: () =>
                submitPendingOrder(cosign.path, {
                  uuid: encounterUuid,
                  patient: patientUuid,
                  previousPendingOrder: seedUuid,
                  ...body,
                }),
              verify: (u) => fetchPendingOrder(cosign.path, u),
              sameRecord: (r) => (r as { patient?: { uuid?: string } } | undefined)?.patient?.uuid === patientUuid,
            });
          } catch (e) {
            if (isSaveConflict(e)) {
              renewUuid();
            }
            throw e;
          }
          renewUuid();
          finishedSeed.current = seedUuid;
          pendingWritten({ ...((result.response ?? result.record) as RawPendingOrder | undefined), uuid: encounterUuid }, { mine: true });
          outcome.on(spot).announce(
            result.outcome,
            edited,
            t('sentForCosign', 'Sent to {{name}} for cosign. Nothing is ordered until they cosign.', { name: who.name, interpolation: { escapeValue: false } }),
            {
              // VERIFY28: a retry that finds the first send keeps the cosign words (not the generic "Saved…")
              firstTryText: t('sentForCosignFirstTry', 'Sent to {{name}}. It reached the server the first time. Nothing is ordered until they cosign.', {
                name: who.name,
                interpolation: { escapeValue: false },
              }),
            },
          );
          spot.leave(() => exitForm(navigate, ordersPath));
          return;
        }
        // TASK-0052 (ADR 0014): the same encounter uuid and order-line uuids on every retry of this Sign. Core has no
        // duplicate guard for test orders, so these uuids are the only thing that stops a second active order.
        const edited = uuids.editedSinceFirstTry(buildBasketPayload(ctx, orders, other));
        const orderUuids = orders.map((_, i) => uuids.child(`line#${i}`));
        let result: Awaited<ReturnType<typeof saveOnce>>;
        try {
          result = await saveOnce({
            uuid: encounterUuid,
            post: () => signOrder(buildBasketPayload({ ...ctx, uuid: encounterUuid, orderUuids }, orders, other)),
            verify: verifyEncounter,
            sameRecord: ownedBy(patientUuid),
          });
        } catch (e) {
          if (isSaveConflict(e)) {
            renewUuid();
          }
          throw e;
        }
        renewUuid();
        // BUG-0001 / BUG-0415: the order is placed: say so now, reload in the background. The old order lists are emptied, so
        // the Orders list loads with the new order (or says it didn't load), never the list without it as if that were all
        revalidate(patientUuid, { outdated: isOrderListKey, stillValid: isAllergyKey });
        outcome.on(spot).announce(
          result.outcome,
          edited,
          orders.length > 1
            ? t('ordersSignedN', '{{count}} orders signed.', { defaultValue_one: '{{count}} order signed.', count: orders.length })
            : t('orderSigned', 'Order signed.'),
        );
        // BUG-0068: back to where the user came from; the form entry is not left behind for the next Back.
        // TASK-0052: after "the first version was saved" the Orders list is the saved record (same place).
        spot.leave(() => exitForm(navigate, `/patient/${encodeURIComponent(patientUuid)}/orders`));
      })}
    />
  );
}
