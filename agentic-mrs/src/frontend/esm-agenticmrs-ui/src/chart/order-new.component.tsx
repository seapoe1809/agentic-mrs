/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useCardUuid } from '../assistant/card-uuid';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { usePatient, useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import BottomActionBar from '../components/bottom-action-bar.component';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import { SectionError } from '../components/section.component';
import {
  NoActiveVisit,
  type VisitStartProps,
  unlessDeceased,
  useVisitStart,
} from '../components/visit-sheets.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { ChoiceList, Field, List, ListRow, Segmented, SkeletonList, SwitchRow } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import type { OrderDraftWords } from '../assistant/contract';
import { useAssistantDraftEvent } from '../assistant/use-assistant-draft';
import {
  type BasketDraft,
  type BasketItem,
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
import { httpStatus } from '../utils/errors';
import { isSaveConflict, saveOnce } from '../utils/client-uuid';
import { useClientUuid, useSaveOutcomeCopy } from '../hooks/useClientUuid';
import { ownedBy, verifyEncounter } from '../resources/verify.resource';
import { buildVisitNotePayload, saveVisitNote } from '../resources/notes.resource';
import { useRevalidatePatient } from '../resources/revalidate';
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
  referralNoteText,
  referralPrintHtml,
  useRxHeader,
} from './patient-instructions.component';
import { useShowButton } from '../shell/buttons';
import { exitForm, useLeaveGuard } from '../hooks/useLeaveGuard';
import { PaediatricWeightLine } from './paediatric-dose.component';
import { ChipButton, ChipChoices, ChipPick } from '../components/chip-pick.component';
import {
  KB_ORDER_DEFAULTS,
  type OrderDefaults,
  type ResolvedSentence,
  drugPrefill,
  durationDays,
  resolveOption,
  resolveOptions,
  sentencesFor,
  useFrequencyPerDay,
  workedOutQuantity,
} from '../resources/order-defaults';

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
  onSaveReferral?: (text: string) => Promise<void>;
  /** The ONE write: called only from the "Sign" tap on the review card, with every basket order (one encounter). */
  onSign: (orders: Array<BasketDraft>) => Promise<void>;
  /**
   * TASK-0036 #3/#7/#18: opened from an existing order (Renew / Change dose / Order again). Renew and Order again land on
   * Review with the same values in the basket; Change dose opens the form prefilled. Nothing is written before Sign.
   */
  prefill?: { mode: PrefillMode; order: TrackedResult<ExistingOrder> };
  /** TASK-0036 #11: the patient's active orders: picking the same medicine or test shows an "already active" note (never blocks). */
  activeOrders?: Array<OrderItem>;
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
}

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
          : m.kind === 'lab' && results.data && !results.hasMore && !results.error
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
  draft,
  medChange,
  visitStart,
  initialKind,
  onSign,
  prefill,
  activeOrders,
  drugOrderTypeUuid,
  otherConceptUuid,
  onOpenExisting,
  allergyClasses = [],
  labDisplayNames,
  drafts,
  onSaveReferral: onSaveReferralProp,
  useLastResults,
  orderDefaults,
  frequencyPerDay,
}: NewOrderViewProps) {
  const showButton = useShowButton();
  // TASK-0062: Save referral has its own switch (doctor, mid-level, admin); no switch = no Refer tab, so Print goes too
  const onSaveReferral = showButton('referral.save') ? onSaveReferralProp : undefined;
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
  const [kind, setKind] = useState<Kind>(draft?.kind ?? (initialKind === 'referral' && !onSaveReferral ? undefined : initialKind) ?? 'lab');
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
  const [refState, setRefState] = useState<'edit' | 'saving' | 'saved' | 'failed'>('edit');
  const { header: rxHead } = useRxHeader(patientUuid, patient, kind === 'referral');
  // the screen's own allergy list (already loaded and shown on this screen) is the one the letter names
  const letterHead = { ...rxHead, allergies: (allergies.data ?? []).map((a) => a.allergen) };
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
  const [showErrors, setShowErrors] = useState(false);
  const [signing, setSigning] = useState(false);
  const [signError, setSignError] = useState<{
    kind: 'failed' | 'forbidden' | 'refused' | 'duplicate' | 'conflict';
    detail?: string;
  } | null>(null);
  const drugs = useDrugs(kind === 'drug' && !drug ? query : '');
  const applied = useRef({ config: false, test: false, drug: false, prefill: false, medChange: false });
  const cfg = orderConfig.data;
  /** TASK-0036: the form's medicine replaces this active order (renew / change dose -> REVISE). */
  const [replaces, setReplaces] = useState<ReplacesOrder | null>(null);
  /** The existing order's own coded values, for options the server's order-entry lists may not hold any more. */
  const [extraOpts, setExtraOpts] = useState<Array<CodedOption>>([]);
  const [prefillNote, setPrefillNote] = useState<'ended' | 'incomplete' | null>(null);
  const doseRef = useRef<HTMLInputElement>(null);
  const [focusDose, setFocusDose] = useState(false);
  // BUG-0078: after a tab tap / "Add another" the search box has the focus (no extra tap to reach it)
  const searchRef = useRef<HTMLInputElement>(null);
  const [focusSearch, setFocusSearch] = useState(false);
  useEffect(() => {
    if (focusDose && doseRef.current) {
      doseRef.current.focus();
      setFocusDose(false);
    }
    if (focusSearch) {
      // set in the same render as the tab / basket change: the box is there now or not at all (a picked item)
      searchRef.current?.focus();
      setFocusSearch(false);
    }
  });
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
            instructions,
          };

  const blocked = useOrderBlocker(visit.data === undefined ? undefined : (visit.data?.uuid ?? null), providerUuid);
  const reason = !online ? t('offlineOrder', 'Offline. Connect to sign the order.') : blocked;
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
  };
  /** BUG-0078: a medicine picked by the clinician: its own values are filled in once the order options are there. */
  const pickDrug = (d: DrugItem | null) => {
    setDrug(d);
    prefillDrug.current = d?.uuid ?? null;
  };
  /** Current form -> basket (or replaces the order-set medicine being completed). */
  const addCurrent = (): boolean => {
    setShowErrors(true);
    if (!order) {
      return false;
    }
    setBasket((b) =>
      completing
        ? b.map((x) => (x.id === completing ? { id: x.id, fromSet: x.fromSet, draft: order } : x))
        : [...b, { id: newBasketId(), draft: order }],
    );
    resetForm();
    return true;
  };
  const review = () => {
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
    setStep('edit');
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
    setSigning(true);
    setSignError(null);
    try {
      await onSign(basket.filter((b) => b.draft).map(withOverride));
    } catch (e) {
      const status = httpStatus(e);
      const detail = (e as { responseBody?: { error?: { message?: string } } })?.responseBody?.error?.message;
      setSignError(
        status === 403
          ? { kind: 'forbidden' }
          : isSaveConflict(e) // TASK-0052: never resent; the next Sign tap is a new save
            ? { kind: 'conflict' }
          : status === 400 && /cannot\.have\.more\.than\.one/i.test(detail ?? '')
            ? { kind: 'duplicate' }
            : status === 400
              ? { kind: 'refused', detail }
              : { kind: 'failed' },
      );
      setSigning(false);
    }
  };

  const allergyList = allergies.data ?? [];
  const severe = allergyList.filter((a) => a.severity === 'severe' || a.highCriticality);
  const allergyBadge = allergyList.length ? (
    <AlertBadge level={severe.length ? 'critical' : 'warning'}>
      {t('allergiesShort', 'Allergies: {{list}}', {
        list: (severe.length ? severe : allergyList).map((a) => a.allergen).join(', '),
      })}
    </AlertBadge>
  ) : null;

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
  const alreadyActive: { kind: 'drug' | 'lab'; order: OrderItem } | null = (() => {
    const list = activeOrders ?? [];
    if (kind === 'drug' && drug && !replaces) {
      const o = list.find(
        (x) =>
          (drugOrderTypeUuid ? x.orderTypeUuid === drugOrderTypeUuid : true) &&
          Boolean(drug.conceptUuid) &&
          x.conceptUuid === drug.conceptUuid,
      );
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

  const count = n + (started && !completing ? 1 : 0);
  // TASK-0044 #2: an order basket, a started form or a typed referral is work; leaving (Cancel, back chevron, reload)
  // asks first. Nothing typed -> leave at once (0 extra taps).
  const refTyped = kind === 'referral' && refState !== 'saved' && Boolean(ref.to.trim() || ref.reason.trim() || ref.summary?.trim());
  const unsaved = !signing && (n > 0 || started || refTyped);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const leave = () => (unsaved ? setConfirmLeave(true) : exitForm(navigate, listPath));
  // BUG-0068: the phone's back gesture / browser Back asks too
  const leaveGuard = useLeaveGuard(unsaved, { onBack: () => setConfirmLeave(true) });
  const refErrors = { to: ref.to.trim().length < 2, reason: ref.reason.trim().length < 3 };
  const refMeds = (activeOrders ?? [])
    .filter((o) => drugOrderTypeUuid && o.orderTypeUuid === drugOrderTypeUuid)
    .map((o) => [o.name, o.detail ? tidyLine(o.detail, o.name) : ''].filter(Boolean).join(' '));
  const letter: ReferralLetter = { ...ref, medicines: refMeds };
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
        noAllergies: t('rxNoAllergies', 'No allergies recorded'),
        signature: t('rxSignature', 'Doctor’s signature and stamp'),
        regNo: t('rxRegNo', 'Reg. No.'),
        date: t('rxDate', 'Date'),
      }),
    );
  const saveReferral = async () => {
    setShowErrors(true);
    if (!onSaveReferral || refErrors.to || refErrors.reason || refState === 'saving' || !visit.data || !online) {
      return;
    }
    setRefState('saving');
    try {
      await onSaveReferral(referralNoteText(letter, letterHead));
      setRefState('saved');
      setShowErrors(false);
    } catch {
      setRefState('failed');
    }
  };
  const actionBar =
    kind === 'referral' && step === 'edit' ? (
      <BottomActionBar
        note={!online ? t('offlineReferral', 'Offline. Connect to save the referral.') : undefined}
        noteLevel="warning"
      >
        {refState === 'saved' ? (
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
            <Button variant="primary" onClick={saveReferral} disabled={refState === 'saving' || !visit.data || !online}>
              {refState === 'saving' ? t('saving', 'Saving…') : t('saveReferral', 'Save referral')}
            </Button>
          </>
        )}
      </BottomActionBar>
    ) : step === 'edit' ? (
      <BottomActionBar note={reason} noteLevel={visit.data === null ? 'warning' : 'info'}>
        {/* BUG-0078: with an order on the form, the docked secondary action puts it in the basket ("Add another");
            leaving stays on the back chevron (asks first). Review adds the form's order too, then shows them all. */}
        {started ? (
          <Button variant="secondary" onClick={addAnother}>
            {completing ? t('saveToBasket', 'Save to basket') : t('addAnother', 'Add another')}
          </Button>
        ) : (
          <Button variant="ghost" onClick={leave}>
            {t('cancel', 'Cancel')}
          </Button>
        )}
        <Button variant="primary" onClick={review}>
          {count > 1 ? t('reviewNOrders', 'Review {{count}} orders', { defaultValue_one: 'Review {{count}} order', count }) : t('reviewOrder', 'Review order')}
        </Button>
      </BottomActionBar>
    ) : (
      <BottomActionBar
        note={
          reason ??
          (incomplete.length
            ? t('basketIncomplete', 'Add the dose for every medicine before signing.')
            : reasonMissing
              ? t('allergyReasonNeeded', 'Choose why you are ordering despite the allergy alert.')
              : undefined)
        }
        noteLevel="warning"
      >
        <Button variant="ghost" onClick={() => setStep('edit')} disabled={signing}>
          {t('addMore', 'Add more')}
        </Button>
        {showButton('order.sign') ? (
          <Button
            variant="primary"
            onClick={sign}
            disabled={signing || Boolean(reason) || !ready.length || incomplete.length > 0 || reasonMissing}
          >
            {signing
              ? t('signing', 'Signing…')
              : ready.length > 1
                ? t('signNOrders', 'Sign {{count}} orders', { defaultValue_one: 'Sign {{count}} order', count: ready.length })
                : t('signOrder', 'Sign order')}
          </Button>
        ) : null}
      </BottomActionBar>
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
    picker =
      refState === 'saved' ? (
        <Alert level="success" role="status" title={t('referralSaved', 'Referral saved in this visit’s notes.')}>
          {t('referralSavedBody', 'Print it or save it as a PDF for the patient to take.')}
        </Alert>
      ) : (
        <>
          <Field
            label={t('referralTo', 'Refer to')}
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
          {refState === 'failed' ? (
            <Alert
              level="critical"
              role="alert"
              title={t(
                'referralNotSaved',
                "Referral not saved. The server didn't respond. Your entries are kept. Try again.",
              )}
            />
          ) : null}
        </>
      );
  } else if (kind === 'other') {
    picker = (
      <>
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
        {t('noOrderSets', 'No order sets are set up. Ask your system admin to add them, or order item by item.')}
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
          ? t('reviewOrderTitle', 'Review and sign')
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
        {allergyBadge}
      </PatientHeader>

      {drafts?.length ? (
        <Alert
          level="info"
          role="status"
          title={t('orderDraftFromAssistant', 'Draft from Assistant: check every value')}
        >
          {unmatched.length
            ? t(
                'groupDraftUnmatched',
                'Not found in the test list: {{list}}. Search for it below, or remove it. Nothing is ordered until you tap Sign.',
                {
                  list: unmatched.join(', '),
                  interpolation: { escapeValue: false },
                },
              )
            : t('groupDraftBody', 'All tests are in the basket. Nothing is ordered until you tap Sign.')}
        </Alert>
      ) : draft ? (
        <Alert
          level="info"
          role="status"
          title={t('orderDraftFromAssistant', 'Draft from Assistant: check every value')}
        >
          {t(
            'orderDraftBody',
            'Values the app could not match are left empty for you. Nothing is ordered until you tap Sign order.',
          )}
        </Alert>
      ) : doseChange ? (
        <Alert
          level="info"
          role="status"
          title={t('orderDraftFromAssistant', 'Draft from Assistant: check every value')}
        >
          {doseChangeNote
            ? t(
                'doseChangeDraftBody',
                'New dose filled in from what you said: {{said}}. Check the quantity to dispense too. Nothing is ordered until you tap Sign order.',
                {
                  said: doseChangeNote,
                  interpolation: { escapeValue: false },
                },
              )
            : t(
                'doseChangeDraftNoDose',
                'No new dose was heard. Enter it below. Nothing is ordered until you tap Sign order.',
              )}
        </Alert>
      ) : medChange && prefill ? (
        <Alert
          level="info"
          role="status"
          title={t('orderDraftFromAssistant', 'Draft from Assistant: check every value')}
        >
          {t('renewDraftBody', 'Nothing is ordered until you tap Sign order.')}
        </Alert>
      ) : null}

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
      ) : prefillNote === 'incomplete' ? (
        <Alert
          level="warning"
          role="status"
          title={t('prefillIncomplete', 'Some values of the old order are missing. Fill in the empty fields.')}
        />
      ) : null}

      {step === 'edit' ? (
        <>
          <Card className={styles.form}>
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
              options={[
                { key: 'lab', label: t('ordersLabs', 'Labs') },
                ...(orderSets ? [{ key: 'set' as Kind, label: t('ordersSets', 'Sets') }] : []),
                { key: 'drug', label: t('ordersMeds', 'Meds') },
                { key: 'other', label: t('otherOrders', 'Other') },
                ...(onSaveReferral ? [{ key: 'referral' as Kind, label: t('ordersReferral', 'Refer') }] : []),
              ]}
            />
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
                {t(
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
          <h2 id="order-review-title" className={kitStyles.label}>
            {t('checkBeforeSigning', 'Check before you sign')}
          </h2>
          {allergyList.length ? (
            <Alert
              level={severe.length ? 'critical' : 'warning'}
              title={t('allergiesShort', 'Allergies: {{list}}', {
                list: allergyList.map((a) => a.allergen).join(', '),
              })}
            />
          ) : null}
          <dl className={styles.review}>
            <dt>{t('patient', 'Patient')}</dt>
            <dd>{name}</dd>
            <dt>{t('visit', 'Visit')}</dt>
            <dd>{visit.data?.type ?? '—'}</dd>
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
                  {b.draft.replaces.ends
                    ? t(
                        'replacesHintEnds',
                        'The current order (ends {{date}}) stops when you sign. This one starts now.',
                        { date: formatDisplayDate(b.draft.replaces.ends) },
                      )
                    : t('replacesHint', 'The current order stops when you sign. This one starts now.')}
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
                        {t('allergyReasonStored', 'The reason is saved with the order for the pharmacist.')}
                      </p>
                    </div>,
                  )
                : null}
              {b.draft ? (
                <dl className={styles.review}>
                  {rowsOf(b.draft).map(([k, v]) => (
                    <React.Fragment key={k}>
                      <dt>{k}</dt>
                      <dd>{v}</dd>
                    </React.Fragment>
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
          <p className={kitStyles.small}>
            {ready.length > 1
              ? t('signHintN', 'Sign places all {{count}} orders now, together, under your name, in this visit.', { defaultValue_one: 'Sign places {{count}} order now, under your name, in this visit.',
                  count: ready.length,
                })
              : t('signHint', 'Sign order places it now, under your name, in this visit.')}
          </p>
          {signError ? (
            <Alert
              level="critical"
              role="alert"
              title={
                signError.kind === 'forbidden'
                  ? t('noOrderAccess', "You don't have access to place orders. Ask your clinic admin if you need it.")
                  : signError.kind === 'conflict'
                    ? t(
                        'orderConflict',
                        'Order not signed. The server could not confirm it, so it was not sent again. Check Orders, then tap Sign to try once more.',
                      )
                  : signError.kind === 'duplicate'
                    ? t(
                        'orderDuplicate',
                        'Order not signed. The patient already has an active order for this. Renew or change the active order instead, or stop it first.',
                      )
                    : signError.kind === 'refused'
                      ? t('orderRefused', 'Order not signed. The server refused it: {{detail}}', {
                          detail: signError.detail ?? t('noDetail', 'no reason given'),
                        })
                      : t(
                          'orderNotSigned',
                          'Order not signed. The server did not respond. Your entries are kept. Try again.',
                        )
              }
            />
          ) : null}
        </Card>
      )}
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
            ? t('discardOrderBasket', 'Nothing is signed. The {{count}} orders in the basket are not saved.', { count: n + (started && !completing ? 1 : 0) })
            : t('discardOrderNote', 'Nothing is signed. What you entered is not saved.')}
        </p>
      </Sheet>
    </AppShell>
  );
}

export default function NewOrderScreen({ patientUuid }: { patientUuid: string }) {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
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
  const outcome = useSaveOutcomeCopy();
  return (
    <NewOrderView
      key={formKey}
      medChange={medChange && typeof medChange === 'object' && mode !== 'again' ? medChange : undefined}
      prefill={mode && fromUuid ? { mode, order: existing } : undefined}
      activeOrders={active.data}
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
      visit={visit}
      allergies={useAllergies(patientUuid)}
      online={online}
      providerUuid={providerUuid}
      orderConfig={useOrderEntryConfig()}
      labTests={useVisibleLabOrderables(config.orders?.labOrderablesConceptSetUuid)}
      // BUG-0078: knowledgebase order defaults (bundled) + the server's times-a-day per frequency
      orderDefaults={KB_ORDER_DEFAULTS}
      frequencyPerDay={frequencyPerDay.data}
      useDrugs={useDrugSearch}
      orderSets={useAllOrderSets(types)}
      draft={draft && typeof draft === 'object' ? draft : undefined}
      initialKind={params.get('kind') === 'drug' ? 'drug' : params.get('kind') === 'referral' ? 'referral' : undefined}
      onSaveReferral={
        config.visitNote?.encounterTypeUuid
          ? async (text) => {
              // TASK-0039 #17: no referral order type in this distro: the letter is a visit note (one POST, this tap)
              await saveVisitNote(
                buildVisitNotePayload({
                  patientUuid,
                  visitUuid: visit.data!.uuid,
                  text,
                  cfg: config.visitNote,
                  locationUuid: session?.sessionLocation?.uuid,
                  providerUuid,
                }),
              );
              await revalidate(patientUuid);
            }
          : undefined
      }
      visitStart={unlessDeceased(patient, useVisitStart(patientUuid))}
      onSign={async (orders) => {
        const ctx = {
          patientUuid,
          visitUuid: visit.data!.uuid,
          providerUuid: providerUuid!,
          locationUuid: session?.sessionLocation?.uuid,
          cfg: config.orders,
        };
        const other = {
          otherConceptUuid: config.orders?.otherConceptUuid,
          otherOrderTypeUuid: config.orders?.otherOrderTypeUuid,
          testOrderTypeUuid: config.orders?.testOrderTypeUuid,
        };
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
        await revalidate(patientUuid); // BUG-0001
        outcome.announce(
          result.outcome,
          edited,
          orders.length > 1
            ? t('ordersSignedN', '{{count}} orders signed.', { defaultValue_one: '{{count}} order signed.', count: orders.length })
            : t('orderSigned', 'Order signed.'),
        );
        // BUG-0068: back to where the user came from; the form entry is not left behind for the next Back.
        // TASK-0052: after "the first version was saved" the Orders list is the saved record (same place).
        exitForm(navigate, `/patient/${encodeURIComponent(patientUuid)}/orders`);
      }}
    />
  );
}
