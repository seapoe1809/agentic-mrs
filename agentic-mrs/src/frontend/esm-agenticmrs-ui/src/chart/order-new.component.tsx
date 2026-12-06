/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import BottomActionBar from '../components/bottom-action-bar.component';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import { SectionError } from '../components/section.component';
import { NoActiveVisit, type VisitStartProps, unlessDeceased, useVisitStart } from '../components/visit-sheets.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { ChoiceList, Field, List, ListRow, Segmented, SkeletonList, SwitchRow } from '../kit/collections.component';
import { showToast } from '../kit/overlays.component';
import { useOnline } from '../hooks/useOnline';
import AppShell from '../shell/app-shell.component';
import type { OrderDraftWords } from '../assistant/contract';
import { useAssistantDraft } from '../assistant/use-assistant-draft';
import {
  type BasketDraft,
  type BasketItem,
  type CodedOption,
  type DrugItem,
  type LabTest,
  type OrderDraft,
  type OrderEntryConfig,
  type OrderSetItem,
  type Urgency,
  basketFromSet,
  basketLine,
  buildBasketPayload,
  matchLabTest,
  matchOption,
  newBasketId,
  signOrder,
  useDrugSearch,
  useLabOrderables,
  useLabTestsByAnyName,
  useOrderEntryConfig,
  useOrderSets,
} from '../resources/orders.resource';
import { type ActiveVisit, type AllergyItem, useActiveVisit, useAllergies } from '../resources/patient-summary.resource';
import type { TrackedResult } from '../resources/use-tracked-swr';
import { httpStatus } from '../utils/errors';
import { useRevalidatePatient } from '../resources/revalidate';
import PatientHeader from '../screens/patient-header.component';
import { useOrderBlocker } from './chart-lists.component';
import styles from './chart.scss';
import { useShowButton } from '../shell/buttons';

// New order (TASK-0020, docs/design/screens/orders-results.md "New order"): lab test or medicine -> review card ->
// "Sign order" (ONE explicit tap, ONE POST). Options come only from the server; nothing is suggested or computed.
// TASK-0030: tabs Labs / Sets / Meds / Other, an order basket (several orders reviewed and signed together: one
// confirm, one encounter), order sets (core order_set) that fill the basket, and "Other" free-text orders.

type Kind = 'lab' | 'set' | 'drug' | 'other';

function Select({
  label,
  value,
  options,
  onChange,
  error,
  disabled,
}: {
  label: string;
  value: string;
  options: Array<CodedOption>;
  onChange: (uuid: string) => void;
  error?: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className={styles.selectWrap}>
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        className={styles.select}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-err` : undefined}
        disabled={disabled}
      >
        <option value="">{t('choose', 'Choose…')}</option>
        {options.map((o) => (
          <option key={o.uuid} value={o.uuid}>
            {o.display}
          </option>
        ))}
      </select>
      {error ? (
        <span id={`${id}-err`} className={kitStyles.small} style={{ color: 'var(--danger)' }}>
          {error}
        </span>
      ) : null}
    </div>
  );
}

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

const EMPTY_FIELDS: DrugFields = { dose: '', doseUnits: '', route: '', frequency: '', duration: '', durationUnits: '', quantity: '', quantityUnits: '', asNeeded: false };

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
  visitStart?: VisitStartProps;
  /** Start on Lab test or Medicine (TASK-0022: "Add medicine" on the summary opens ?kind=drug). */
  initialKind?: 'lab' | 'drug';
  /** The ONE write: called only from the "Sign" tap on the review card, with every basket order (one encounter). */
  onSign: (orders: Array<BasketDraft>) => Promise<void>;
}

export function NewOrderView({
  patientUuid,
  patient,
  patientLoading,
  visit,
  allergies,
  online,
  providerUuid,
  orderConfig,
  labTests,
  useDrugs,
  orderSets,
  draft,
  visitStart,
  initialKind,
  onSign,
}: NewOrderViewProps) {
  const showButton = useShowButton();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const name = patient ? displayName(patient) : '';
  const listPath = `/patient/${encodeURIComponent(patientUuid)}/orders`;
  const [kind, setKind] = useState<Kind>(draft?.kind ?? initialKind ?? 'lab');
  const [query, setQuery] = useState(draft?.name ?? '');
  const [test, setTest] = useState<LabTest | null>(null);
  const [drug, setDrug] = useState<DrugItem | null>(null);
  const [urgency, setUrgency] = useState<Urgency>(draft?.urgency === 'stat' ? 'STAT' : 'ROUTINE');
  const [f, setF] = useState<DrugFields>({ ...EMPTY_FIELDS, dose: draft?.dose ? String(draft.dose) : '', duration: draft?.duration ? String(draft.duration) : '' });
  const [instructions, setInstructions] = useState('');
  const [otherText, setOtherText] = useState('');
  const [basket, setBasket] = useState<Array<BasketItem>>([]);
  /** Basket line being completed (an order-set medicine without its dose yet). */
  const [completing, setCompleting] = useState<string | null>(null);
  const [pickedSet, setPickedSet] = useState<OrderSetItem | null>(null);
  const [step, setStep] = useState<'edit' | 'review'>('edit');
  const [showErrors, setShowErrors] = useState(false);
  const [signing, setSigning] = useState(false);
  const [signError, setSignError] = useState<{ kind: 'failed' | 'forbidden' | 'refused'; detail?: string } | null>(null);
  const drugs = useDrugs(kind === 'drug' && !drug ? query : '');
  const applied = useRef({ config: false, test: false, drug: false });
  const cfg = orderConfig.data;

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
  const localTestMatches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q.length >= 2 ? (labTests.data ?? []).filter((x) => x.display.toLowerCase().includes(q)).slice(0, 30) : [];
  }, [labTests.data, query]);
  // BUG-0004: "CBC" is a CIEL short name, not the display name -> ask the server's concept search (all names).
  const byAnyName = useLabTestsByAnyName(kind === 'lab' && !test && !localTestMatches.length ? query : '', labTests.data);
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

  const testMatches = localTestMatches.length ? localTestMatches : (byAnyName.data ?? []).slice(0, 30);

  const find = (list: Array<CodedOption> | undefined, uuid: string) => list?.find((o) => o.uuid === uuid);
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
  const started = (kind === 'lab' && Boolean(test)) || (kind === 'drug' && Boolean(drug)) || (kind === 'other' && otherText.trim().length > 0);

  const order: BasketDraft | null = !valid
    ? null
    : kind === 'lab'
      ? { kind: 'lab', test: test!, urgency, instructions }
      : kind === 'other'
        ? { kind: 'other', text: otherText.trim(), urgency }
        : {
            kind: 'drug',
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
  };
  /** Current form -> basket (or replaces the order-set medicine being completed). */
  const addCurrent = (): boolean => {
    setShowErrors(true);
    if (!order) {
      return false;
    }
    setBasket((b) => (completing ? b.map((x) => (x.id === completing ? { id: x.id, fromSet: x.fromSet, draft: order } : x)) : [...b, { id: newBasketId(), draft: order }]));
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
  const complete = (item: BasketItem) => {
    resetForm();
    setStep('edit');
    setKind('drug');
    setCompleting(item.id);
    setQuery(item.incomplete?.name ?? '');
    setDrug(item.incomplete?.drug ?? null);
  };

  const sign = async () => {
    if (!ready.length || incomplete.length || reason || signing) {
      return;
    }
    setSigning(true);
    setSignError(null);
    try {
      await onSign(ready);
    } catch (e) {
      const status = httpStatus(e);
      const detail = (e as { responseBody?: { error?: { message?: string } } })?.responseBody?.error?.message;
      setSignError(status === 403 ? { kind: 'forbidden' } : status === 400 ? { kind: 'refused', detail } : { kind: 'failed' });
      setSigning(false);
    }
  };

  const allergyList = allergies.data ?? [];
  const severe = allergyList.filter((a) => a.severity === 'severe' || a.highCriticality);
  const allergyBadge = allergyList.length ? (
    <AlertBadge level={severe.length ? 'critical' : 'warning'}>
      {t('allergiesShort', 'Allergies: {{list}}', { list: (severe.length ? severe : allergyList).map((a) => a.allergen).join(', ') })}
    </AlertBadge>
  ) : null;

  const setField = (k: keyof DrugFields) => (v: string) => setF((p) => ({ ...p, [k]: v }));
  const err = (k: keyof typeof errors) => (showErrors ? errors[k] : undefined);

  const count = n + (started && !completing ? 1 : 0);
  const actionBar =
    step === 'edit' ? (
      <BottomActionBar note={reason} noteLevel={visit.data === null ? 'warning' : 'info'}>
        <Button variant="ghost" onClick={() => navigate(listPath)}>
          {t('cancel', 'Cancel')}
        </Button>
        <Button variant="primary" onClick={review}>
          {count > 1 ? t('reviewNOrders', 'Review {{count}} orders', { count }) : t('reviewOrder', 'Review order')}
        </Button>
      </BottomActionBar>
    ) : (
      <BottomActionBar note={reason ?? (incomplete.length ? t('basketIncomplete', 'Add the dose for every medicine before signing.') : undefined)} noteLevel="warning">
        <Button variant="ghost" onClick={() => setStep('edit')} disabled={signing}>
          {t('addMore', 'Add more')}
        </Button>
        {showButton('order.sign') ? (
          <Button variant="primary" onClick={sign} disabled={signing || Boolean(reason) || !ready.length || incomplete.length > 0}>
            {signing ? t('signing', 'Signing…') : ready.length > 1 ? t('signNOrders', 'Sign {{count}} orders', { count: ready.length }) : t('signOrder', 'Sign order')}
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
      <SectionError message={t('testsFailed', "The test list didn't load. Try again.")} onRetry={labTests.retry} />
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
        <Field label={t('searchTests', 'Search tests')} value={query} onChange={(e) => setQuery(e.target.value)} type="search" autoComplete="off" error={err('item')} />
        {query.trim().length >= 2 ? (
          testMatches.length ? (
            <div className={styles.results}>
              <ChoiceList<string>
                label={t('matchingTests', 'Matching tests')}
                value={undefined}
                onChange={(uuid) => setTest(testMatches.find((x) => x.uuid === uuid) ?? null)}
                options={testMatches.map((x) => ({ key: x.uuid, label: x.display, sub: x.panel ? t('panel', 'panel') : undefined }))}
              />
            </div>
          ) : (
            <>
              <p className={kitStyles.small}>{t('noTestMatch', 'No orderable test matches "{{q}}". Only tests set up for ordering are listed.', { q: query.trim() })}</p>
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
        <Button variant="ghost" size="sm" onClick={() => setDrug(null)}>
          {t('change', 'Change')}
        </Button>
      </div>
    ) : (
      <>
        <Field label={t('searchDrugs', 'Search medicines')} value={query} onChange={(e) => setQuery(e.target.value)} type="search" autoComplete="off" error={err('item')} />
        {query.trim().length < 2 ? (
          <p className={kitStyles.small}>{t('typeToSearch', 'Type at least 2 letters.')}</p>
        ) : drugs.error ? (
          <SectionError message={t('drugsFailed', "Medicines didn't load. Try again.")} onRetry={drugs.retry} />
        ) : !drugs.data ? (
          <SkeletonList rows={3} label={t('searchingDrugs', 'Searching medicines')} />
        ) : drugs.data.length ? (
          <div className={styles.results}>
            <ChoiceList<string>
              label={t('matchingDrugs', 'Matching medicines')}
              value={undefined}
              onChange={(uuid) => setDrug(drugs.data!.find((x) => x.uuid === uuid) ?? null)}
              options={drugs.data.map((x) => ({ key: x.uuid, label: x.display, sub: x.form }))}
            />
          </div>
        ) : (
          <>
            <p className={kitStyles.small}>{t('noDrugMatch', 'No medicine in the drug list matches "{{q}}".', { q: query.trim() })}</p>
            {asOther(query.trim())}
          </>
        )}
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
          hint={t('otherOrderHint', 'For anything not in the test or medicine lists, e.g. "Physiotherapy review". Sent as written.')}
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
      <SectionError message={t('orderSetsFailed', "Order sets didn't load. Try again.")} onRetry={orderSets.retry} />
    ) : !orderSets.data ? (
      <SkeletonList rows={3} label={t('loadingOrderSets', 'Loading order sets')} />
    ) : !orderSets.data.length ? (
      <p className={kitStyles.small}>{t('noOrderSets', 'No order sets are set up. Ask your system admin to add them, or order item by item.')}</p>
    ) : pickedSet ? (
      <div style={{ display: 'grid', gap: 10 }}>
        <div className={styles.picked}>
          <span>{pickedSet.name}</span>
          <Button variant="ghost" size="sm" onClick={() => setPickedSet(null)}>
            {t('change', 'Change')}
          </Button>
        </div>
        {pickedSet.description ? <p className={kitStyles.small} style={{ margin: 0 }}>{pickedSet.description}</p> : null}
        <ul className={styles.setItems} aria-label={t('setItems', 'In this set')}>
          {pickedSet.members.map((m) => (
            <li key={m.uuid}>
              <span>{m.name}</span>
              <span className={kitStyles.small}>
                {m.kind === 'lab' ? t('ordersLabs', 'Labs') : m.kind === 'drug' ? t('setMedNeedsDose', 'Meds · you add the dose') : t('otherOrders', 'Other')}
              </span>
            </li>
          ))}
        </ul>
        <Button
          variant="moss"
          block
          onClick={() => {
            setBasket((b) => [...b, ...basketFromSet(pickedSet)]);
            setPickedSet(null);
            showToast(t('setAdded', '{{count}} items added to the basket.', { count: pickedSet.members.length }));
          }}
        >
          {t('addSetToBasket', 'Add {{count}} to basket', { count: pickedSet.members.length })}
        </Button>
      </div>
    ) : (
      <div className={styles.results}>
        <ChoiceList<string>
          label={t('orderSets', 'Order sets')}
          value={undefined}
          onChange={(uuid) => setPickedSet(orderSets.data!.find((x) => x.uuid === uuid) ?? null)}
          options={orderSets.data.map((x) => ({ key: x.uuid, label: x.name, sub: t('nItems', '{{count}} items', { count: x.members.length }) }))}
        />
      </div>
    );
  }

  const configBlock =
    kind === 'drug' && drug ? (
      orderConfig.error ? (
        <SectionError message={t('orderConfigFailed', "Dose units, routes and frequencies didn't load. Try again.")} onRetry={orderConfig.retry} />
      ) : !cfg ? (
        <SkeletonList rows={3} label={t('loadingOrderOptions', 'Loading order options')} />
      ) : (
        <>
          <div className={styles.pair}>
            <Field label={t('dose', 'Dose')} inputMode="decimal" value={f.dose} onChange={(e) => setField('dose')(e.target.value)} error={err('dose')} />
            <Select label={t('doseUnit', 'Unit')} value={f.doseUnits} options={cfg.doseUnits} onChange={setField('doseUnits')} error={err('doseUnits')} />
          </div>
          <Select label={t('route', 'Route')} value={f.route} options={cfg.routes} onChange={setField('route')} error={err('route')} />
          <Select label={t('frequency', 'How often')} value={f.frequency} options={cfg.frequencies} onChange={setField('frequency')} error={err('frequency')} />
          <div className={styles.pair}>
            <Field label={t('duration', 'For')} inputMode="numeric" value={f.duration} onChange={(e) => setField('duration')(e.target.value)} error={err('duration')} />
            <Select label={t('durationUnit', 'Unit')} value={f.durationUnits} options={cfg.durationUnits} onChange={setField('durationUnits')} error={err('durationUnits')} />
          </div>
          <div className={styles.pair}>
            <Field label={t('quantity', 'Quantity to dispense')} inputMode="decimal" value={f.quantity} onChange={(e) => setField('quantity')(e.target.value)} error={err('quantity')} />
            <Select label={t('quantityUnit', 'Unit')} value={f.quantityUnits} options={cfg.dispensingUnits} onChange={setField('quantityUnits')} error={err('quantityUnits')} />
          </div>
          <SwitchRow label={t('asNeeded', 'As needed (PRN)')} checked={f.asNeeded} onChange={(v) => setF((p) => ({ ...p, asNeeded: v }))} />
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
              [t('dose', 'Dose'), `${d.dose} ${d.doseUnits.display}`],
              [t('route', 'Route'), d.route.display],
              [t('frequency', 'How often'), `${d.frequency.display}${d.asNeeded ? ` · ${t('asNeededShort', 'as needed')}` : ''}`],
              [t('duration', 'For'), `${d.duration} ${d.durationUnits.display}`],
              [t('quantity', 'Quantity to dispense'), `${d.quantity} ${d.quantityUnits.display}`],
            ];
    if (d.kind !== 'other' && d.instructions?.trim()) {
      rows.push([t('instructions', 'Instructions'), d.instructions.trim()]);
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
          const line = b.draft ? basketLine(b.draft) : { name: b.incomplete?.name ?? '', detail: t('needsDose', 'Needs dose details') };
          return (
            <ListRow
              key={b.id}
              title={line.name}
              subtitle={[line.detail, b.fromSet].filter(Boolean).join(' · ')}
              extra={
                <span className={styles.basketActions}>
                  {!b.draft ? <AlertBadge level="warning">{t('needsDose', 'Needs dose details')}</AlertBadge> : null}
                  {!b.draft ? (
                    <Button variant="moss" size="sm" onClick={() => complete(b)} aria-label={t('addDoseFor', 'Add dose for {{name}}', { name: line.name })}>
                      {t('addDose', 'Add dose')}
                    </Button>
                  ) : null}
                  <Button variant="ghost" size="sm" onClick={() => remove(b.id)} aria-label={t('removeFromBasket', 'Remove {{name}}', { name: line.name })}>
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
      title={step === 'review' ? t('reviewOrderTitle', 'Review and sign') : t('newOrder', 'New order')}
      crumb={name}
      back={{ label: t('backToOrders', 'Back to orders'), to: listPath }}
      actionBar={actionBar}
    >
      <PatientHeader patientUuid={patientUuid} patient={patient} isLoading={patientLoading} visit={visit.data}>
        {allergyBadge}
      </PatientHeader>

      {draft ? (
        <Alert level="info" role="status" title={t('orderDraftFromAssistant', 'Draft from Assistant: check every value')}>
          {t('orderDraftBody', 'Values the app could not match are left empty for you. Nothing is ordered until you tap Sign order.')}
        </Alert>
      ) : null}

      {visit.data === null ? <NoActiveVisit purpose="order" patientName={name} online={online} visitStart={visitStart} autoOpen /> : null}

      {step === 'edit' ? (
        <>
          <Card className={styles.form}>
            <Segmented<Kind>
              label={t('orderKind', 'What to order')}
              value={kind}
              onChange={(k) => {
                setKind(k);
                setShowErrors(false);
              }}
              options={[
                { key: 'lab', label: t('ordersLabs', 'Labs') },
                ...(orderSets ? [{ key: 'set' as Kind, label: t('ordersSets', 'Sets') }] : []),
                { key: 'drug', label: t('ordersMeds', 'Meds') },
                { key: 'other', label: t('otherOrders', 'Other') },
              ]}
            />
            {completing ? (
              <Alert level="info" role="status" title={t('completingDose', 'Add the dose for this medicine from the order set.')} />
            ) : null}
            {picker}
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
            {started ? (
              <Button
                variant="secondary"
                block
                onClick={() => {
                  if (addCurrent()) {
                    showToast(t('addedToBasket', 'Added to the basket.'));
                  }
                }}
              >
                {completing ? t('saveToBasket', 'Save to basket') : t('addToBasket', 'Add to basket')}
              </Button>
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
            <Alert level={severe.length ? 'critical' : 'warning'} title={t('allergiesShort', 'Allergies: {{list}}', { list: allergyList.map((a) => a.allergen).join(', ') })} />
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
                <span className={kitStyles.label}>{basket.length > 1 ? t('orderN', 'Order {{n}}', { n: i + 1 }) : t('theOrder', 'Order')}</span>
                {basket.length > 1 || !b.draft ? (
                  <span className={styles.basketActions}>
                    {!b.draft ? (
                      <Button variant="moss" size="sm" onClick={() => complete(b)}>
                        {t('addDose', 'Add dose')}
                      </Button>
                    ) : null}
                    <Button variant="ghost" size="sm" onClick={() => remove(b.id)} disabled={signing} aria-label={t('removeFromBasket', 'Remove {{name}}', { name: b.draft ? basketLine(b.draft).name : (b.incomplete?.name ?? '') })}>
                      {t('remove', 'Remove')}
                    </Button>
                  </span>
                ) : null}
              </div>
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
          {!basket.length ? <p className={kitStyles.small}>{t('basketEmpty', 'The basket is empty. Tap Add more to choose an order.')}</p> : null}
          <p className={kitStyles.small}>
            {ready.length > 1
              ? t('signHintN', 'Sign places all {{count}} orders now, together, under your name, in this visit.', { count: ready.length })
              : t('signHint', 'Sign order places it now, under your name, in this visit.')}
          </p>
          {signError ? (
            <Alert
              level="critical"
              role="alert"
              title={
                signError.kind === 'forbidden'
                  ? t('noOrderAccess', "You don't have access to place orders. Ask your clinic admin if you need it.")
                  : signError.kind === 'refused'
                    ? t('orderRefused', 'Order not signed. The server refused it: {{detail}}', { detail: signError.detail ?? t('noDetail', 'no reason given') })
                    : t('orderNotSigned', 'Order not signed. The server did not respond. Your entries are kept. Try again.')
              }
            />
          ) : null}
        </Card>
      )}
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
  const draft = useAssistantDraft('order');
  const providerUuid = session?.currentProvider?.uuid;
  const revalidate = useRevalidatePatient();
  const [params] = useSearchParams();
  const types = { testOrderTypeUuid: config.orders?.testOrderTypeUuid, drugOrderTypeUuid: config.orders?.drugOrderTypeUuid };
  return (
    <NewOrderView
      patientUuid={patientUuid}
      patient={patient as BannerPatient | undefined}
      patientLoading={isLoading}
      visit={visit}
      allergies={useAllergies(patientUuid)}
      online={online}
      providerUuid={providerUuid}
      orderConfig={useOrderEntryConfig()}
      labTests={useLabOrderables(config.orders?.labOrderablesConceptSetUuid)}
      useDrugs={useDrugSearch}
      orderSets={useOrderSets(types)}
      draft={draft && typeof draft === 'object' ? draft : undefined}
      initialKind={params.get('kind') === 'drug' ? 'drug' : undefined}
      visitStart={unlessDeceased(patient, useVisitStart(patientUuid))}
      onSign={async (orders) => {
        await signOrder(
          buildBasketPayload(
            { patientUuid, visitUuid: visit.data!.uuid, providerUuid: providerUuid!, locationUuid: session?.sessionLocation?.uuid, cfg: config.orders },
            orders,
            { otherConceptUuid: config.orders?.otherConceptUuid, otherOrderTypeUuid: config.orders?.otherOrderTypeUuid, testOrderTypeUuid: config.orders?.testOrderTypeUuid },
          ),
        );
        await revalidate(patientUuid); // BUG-0001
        showToast(orders.length > 1 ? t('ordersSignedN', '{{count}} orders signed.', { count: orders.length }) : t('orderSigned', 'Order signed.'));
        navigate(`/patient/${encodeURIComponent(patientUuid)}/orders`);
      }}
    />
  );
}
