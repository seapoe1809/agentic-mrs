/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useMemo, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { Alert } from '../components/alert.component';
import { DoseCheckNotice } from '../components/dose-check.component';
import { SectionError } from '../components/section.component';
import { ChipButton, ChipChoices, ChipPick } from '../components/chip-pick.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { ChoiceList, Field, Segmented, SkeletonList, SwitchRow } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { isPermissionDenied } from '../utils/errors';
import type { TrackedResult } from '../resources/use-tracked-swr';
import type { CodedOption, DrugItem, LabTest, OrderEntryConfig, Urgency } from '../resources/orders.resource';
import { type OrderDefaults, drugPrefill, resolveOption, resolveOptions, strengthTypedAsCount } from '../resources/order-defaults';
import {
  NAME_MAX,
  type OrderTemplate,
  type SummaryWords,
  TEXT_MAX,
  type TemplateApi,
  type TemplateForm,
  type TemplateFormError,
  type TemplateKind,
  checkTemplateForm,
  cleanNumber,
  emptyTemplateForm,
  formFromTemplate,
  numberText,
  replacedReason,
  saveTemplate,
  TemplateNameInUseError,
  suggestedName,
} from '../resources/order-templates.resource';
import styles from './order-templates.scss';

type Loaded<T> = Pick<TrackedResult<T>, 'data' | 'error' | 'retry'>;

export interface TemplateFormSheetProps {
  /** Edit = a new version of this template (the old one is retired after the save). Absent = New. */
  editing?: OrderTemplate;
  /** Active templates (a name another active template has is refused, BUG-0386). */
  active: Array<OrderTemplate>;
  orderConfig: Loaded<OrderEntryConfig>;
  labTests: Loaded<Array<LabTest>>;
  useDrugs: (query: string) => Loaded<Array<DrugItem>>;
  otherConceptUuid?: string;
  orderDefaults?: OrderDefaults;
  api: TemplateApi;
  online: boolean;
  onClose: () => void;
  /** After a save (list and picks load again). */
  onSaved: () => void;
}

export function useSummaryWords(): SummaryWords {
  const { t } = useTranslation();
  return useMemo(
    () => ({
      asNeededFor: (reason: string) => t('otAsNeededFor', 'as needed for {{reason}}', { reason, interpolation: { escapeValue: false } }),
      asNeeded: t('asNeededShort', 'as needed'),
      stat: t('stat', 'STAT'),
      routine: t('routine', 'Routine'),
    }),
    [t],
  );
}

export function useKindWord() {
  const { t } = useTranslation();
  return (k: TemplateKind) =>
    k === 'drug' ? t('otKindDrug', 'Medicine') : k === 'lab' ? t('otKindLab', 'Test') : t('otKindOther', 'Other');
}

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');

/**
 * New / Edit order template (TASK-0084, docs/design/screens/order-templates.md §3). The order form's own field
 * components and the server's option lists; route and units prefilled from the product (BUG-0078 rule). Deterministic
 * checks only; Save = one POST (Edit: + one retire of the old version). Nothing here orders anything.
 */
export function TemplateFormSheet(props: TemplateFormSheetProps) {
  const { editing, active, orderConfig, labTests, useDrugs, otherConceptUuid, orderDefaults, api, online, onClose, onSaved } = props;
  const { t } = useTranslation();
  const words = useSummaryWords();
  const kindWord = useKindWord();
  const cfg = orderConfig.data;
  const [form, setForm] = useState<TemplateForm | null>(() => (editing ? formFromTemplate(editing, cfg) : null));
  const [nameTouched, setNameTouched] = useState(() =>
    editing ? editing.name !== suggestedName(formFromTemplate(editing, cfg), cfg, words) : false,
  );
  const [query, setQuery] = useState('');
  const [durOther, setDurOther] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<'forbidden' | 'nameInUse' | 'failed' | null>(null);
  /** Edit saved but the old version is still active: Retry the retire (idempotent). */
  const [retryRetire, setRetryRetire] = useState<{ newUuid: string } | null>(null);
  const drugs = useDrugs(form?.kind === 'drug' && !form.drug ? query : '');

  const shownName = form ? (nameTouched ? form.name : suggestedName(form, cfg, words)) : '';
  const effective: TemplateForm | null = form ? { ...form, name: shownName } : null;
  const check = effective
    ? checkTemplateForm(effective, cfg, active, { editing: editing?.uuid, otherConceptUuid })
    : { errors: {}, nameTaken: false };
  const errorText = (e: TemplateFormError | undefined): string | undefined => {
    // BUG-0386: a name in use is said as soon as it is typed (it was a live warning before)
    if (!e || (!showErrors && e !== 'nameInUse')) {
      return undefined;
    }
    const m: Record<TemplateFormError, string> = {
      productRequired: t('otErrProduct', 'Choose the medicine.'),
      testRequired: t('otErrTest', 'Choose the test.'),
      textRequired: t('otErrText', 'Type the order words.'),
      otherNotSetUp: t('otErrOtherSetup', 'Other orders are not set up on this server. Ask your system admin.'),
      doseRequired: t('otErrDose', 'Type the dose.'),
      doseInvalid: t('otErrDoseNumber', 'Type a number above 0, for example 500 or 0.5.'),
      doseUnitsRequired: t('otErrUnit', 'Choose the unit.'),
      frequencyRequired: t('otErrFrequency', 'Choose how often.'),
      prnReasonRequired: t('otErrPrn', 'Say what it is for (PRN reason).'),
      durationInvalid: t('otErrNumber', 'Type a number above 0.'),
      quantityInvalid: t('otErrQuantity', 'Type a number above 0, or leave it empty.'),
      codeUnknown: t('otErrCode', 'This choice is not on this server any more. Choose again.'),
      nameRequired: t('otErrName', 'Give the template a name.'),
      nameTooLong: t('otErrNameLong', 'Use 255 characters or fewer.'),
      nameInUse: t('otErrNameInUse', 'Another template already has this name. Choose a different name.'),
    };
    return m[e];
  };
  const err = (k: keyof TemplateForm) => errorText(check.errors[k]);

  const set = <K extends keyof TemplateForm>(k: K) => (v: TemplateForm[K]) => setForm((p) => (p ? { ...p, [k]: v } : p));

  const chooseKind = (k: TemplateKind) => {
    if (form?.kind === k) {
      return;
    }
    setForm(emptyTemplateForm(k));
    setQuery('');
    setShowErrors(false);
    setDurOther(false);
  };

  const pickDrug = (d: DrugItem | null) => {
    setForm((p) => {
      if (!p) {
        return p;
      }
      if (!d || !cfg) {
        return { ...p, drug: d };
      }
      const pre = drugPrefill(d, cfg, orderDefaults);
      return {
        ...p,
        drug: d,
        doseUnits: p.doseUnits || pre.doseUnits?.uuid || '',
        route: p.route || pre.route?.uuid || '',
        quantityUnits: p.quantityUnits || pre.quantityUnits?.uuid || '',
      };
    });
    setQuery('');
  };

  const save = async () => {
    setShowErrors(true);
    if (!effective || busy || !online || Object.keys(check.errors).length) {
      return;
    }
    setBusy(true);
    setSaveError(null);
    try {
      const r = await saveTemplate(api, { form: effective, cfg, otherConceptUuid, words }, editing);
      onSaved();
      if (!r.oldRetired) {
        setRetryRetire({ newUuid: r.uuid });
        return;
      }
      showToast(t('otSaved', 'Template saved. Clinicians see it when they order.'));
      onClose();
    } catch (e) {
      setSaveError(isPermissionDenied(e) ? 'forbidden' : e instanceof TemplateNameInUseError ? 'nameInUse' : 'failed');
    } finally {
      setBusy(false);
    }
  };

  const retry = async () => {
    if (!editing || !retryRetire || busy) {
      return;
    }
    setBusy(true);
    try {
      await api.retire(editing.uuid, replacedReason(retryRetire.newUuid));
      onSaved();
      showToast(t('otOldRetired', 'Old version retired.'));
      onClose();
    } catch {
      showToast(t('otRetireFailed', "The template wasn't retired. Check your connection and try again."), 'warning');
    } finally {
      setBusy(false);
    }
  };

  // ---------------------------------------------------------------- body
  const chips = orderDefaults?.chips;
  const common = (refs: Array<string> | undefined, list: Array<CodedOption>) => (refs ? resolveOptions(refs, list) : []);
  let body: React.ReactNode = null;
  if (form?.kind === 'drug') {
    const durationChips = cfg
      ? (chips?.durations ?? [])
          .map((d) => ({ value: d.value, unit: resolveOption(d.unit, cfg.durationUnits) }))
          .filter((d): d is { value: number; unit: CodedOption } => Boolean(d.unit))
      : [];
    const durKey = (value: number, unit: string) => `${value}|${unit}`;
    const durOnChip = durationChips.find((d) => cleanNumber(form.duration) === d.value && form.durationUnits === d.unit.uuid);
    const showDurFields = !durationChips.length || durOther || (Boolean(form.duration || form.durationUnits) && !durOnChip);
    body = (
      <>
        {form.drug ? (
          <div className={styles.picked}>
            <span>
              {form.drug.display}
              {form.drug.form ? <span className={kitStyles.small}> · {form.drug.form}</span> : null}
            </span>
            <Button variant="ghost" size="sm" onClick={() => pickDrug(null)}>
              {t('change', 'Change')}
            </Button>
          </div>
        ) : (
          <>
            <Field
              label={t('searchDrugs', 'Search medicines')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              type="search"
              autoComplete="off"
              error={err('drug')}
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
                  options={drugs.data.map((x) => ({ key: x.uuid, label: x.display, sub: x.form }))}
                />
              </div>
            ) : (
              <p className={kitStyles.small}>{t('noDrugMatch', 'No medicine in the drug list matches "{{q}}".', { q: query.trim() })}</p>
            )}
          </>
        )}
        {orderConfig.error ? (
          <SectionError
            message={t('orderConfigFailed', "Dose units, routes and frequencies didn't load. Try again.")}
            onRetry={orderConfig.retry}
            error={orderConfig.error}
          />
        ) : !cfg ? (
          <SkeletonList rows={3} label={t('loadingOrderOptions', 'Loading order options')} />
        ) : (
          <>
            <Field label={t('dose', 'Dose')} inputMode="decimal" value={form.dose} onChange={(e) => set('dose')(e.target.value)} error={err('dose')} />
            <ChipPick
              label={t('doseUnit', 'Unit')}
              value={form.doseUnits}
              options={cfg.doseUnits}
              common={common(chips?.doseUnits, cfg.doseUnits)}
              onChange={set('doseUnits')}
              error={err('doseUnits')}
            />
            {/* BUG-0397 (draft rule): "500 Tablet" of a 500 mg tablet; never blocks Save */}
            <DoseCheckNotice
              key={form.drug?.uuid}
              check={strengthTypedAsCount(form.drug, cleanNumber(form.dose), form.doseUnits, cfg.doseUnits)}
              dose={cleanNumber(form.dose)}
              unitUuid={form.doseUnits}
              hasQuantity={form.quantity.trim() !== ''}
              disabled={busy}
              onFix={(fix) => setForm((p) => (p ? { ...p, dose: numberText(fix.dose), doseUnits: fix.unit.uuid } : p))}
            />
            <ChipPick
              label={t('route', 'Route')}
              value={form.route}
              options={cfg.routes}
              common={common(chips?.routes, cfg.routes)}
              onChange={set('route')}
              error={err('route')}
            />
            <ChipPick
              label={t('frequency', 'How often')}
              value={form.frequency}
              options={cfg.frequencies}
              common={common(chips?.frequencies, cfg.frequencies)}
              onChange={set('frequency')}
              error={err('frequency')}
            />
            {showDurFields ? (
              <>
                <Field
                  label={t('otDuration', 'For how long (optional)')}
                  inputMode="decimal"
                  value={form.duration}
                  onChange={(e) => set('duration')(e.target.value)}
                  error={err('duration')}
                />
                <ChipPick
                  label={t('otDurationUnit', 'Duration unit')}
                  value={form.durationUnits}
                  options={cfg.durationUnits}
                  common={common(chips?.durationUnits, cfg.durationUnits)}
                  onChange={set('durationUnits')}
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
                    setForm((p) => (p ? { ...p, duration: String(d.value), durationUnits: d.unit.uuid } : p));
                  }
                }}
                options={durationChips.map((d) => ({
                  key: durKey(d.value, d.unit.uuid),
                  label: t('durationChip', '{{count}} {{unit}}', { count: d.value, unit: d.unit.display.toLowerCase(), interpolation: { escapeValue: false } }),
                }))}
                after={<ChipButton onClick={() => setDurOther(true)}>{t('durationOther', 'Other')}</ChipButton>}
              />
            )}
            <Field
              label={t('otQuantity', 'Quantity to dispense (optional)')}
              inputMode="decimal"
              value={form.quantity}
              onChange={(e) => set('quantity')(e.target.value)}
              error={err('quantity')}
              hint={t('otQuantityHint', 'Leave empty to work it out on each order from dose, how often and how long.')}
            />
            <ChipPick
              label={t('otDispensingUnit', 'Dispensing unit')}
              value={form.quantityUnits}
              options={cfg.dispensingUnits}
              common={common(chips?.dispensingUnits, cfg.dispensingUnits)}
              onChange={set('quantityUnits')}
              error={err('quantityUnits')}
            />
            <SwitchRow label={t('otAsNeeded', 'As needed (PRN)')} checked={form.asNeeded} onChange={set('asNeeded')} />
            {form.asNeeded ? (
              <Field
                label={t('asNeededForLabel', 'As needed for')}
                value={form.asNeededFor}
                maxLength={TEXT_MAX}
                onChange={(e) => set('asNeededFor')(e.target.value)}
                error={err('asNeededFor')}
                hint={t('otPrnHint', 'For example: pain, fever above 38.5 °C.')}
              />
            ) : null}
            <Field
              label={t('instructionsOptional', 'Instructions (optional)')}
              value={form.instructions}
              maxLength={TEXT_MAX}
              onChange={(e) => set('instructions')(e.target.value)}
            />
          </>
        )}
      </>
    );
  } else if (form?.kind === 'lab') {
    const needle = norm(query.trim());
    const matches = needle.length >= 2 ? (labTests.data ?? []).filter((x) => norm(x.display).includes(needle)).slice(0, 30) : [];
    body = (
      <>
        {form.test ? (
          <div className={styles.picked}>
            <span>{form.test.display}</span>
            <Button variant="ghost" size="sm" onClick={() => set('test')(null)}>
              {t('change', 'Change')}
            </Button>
          </div>
        ) : labTests.error ? (
          <SectionError message={t('testsFailed', "The test list didn't load. Try again.")} onRetry={labTests.retry} error={labTests.error} />
        ) : !labTests.data ? (
          <SkeletonList rows={3} label={t('loadingTests', 'Loading tests')} />
        ) : (
          <>
            <Field
              label={t('searchTests', 'Search tests')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              type="search"
              autoComplete="off"
              error={err('test')}
            />
            {needle.length < 2 ? (
              <p className={kitStyles.small}>{t('typeToSearch', 'Type at least 2 letters.')}</p>
            ) : matches.length ? (
              <div className={styles.results}>
                <ChoiceList<string>
                  label={t('matchingTests', 'Matching tests')}
                  value={undefined}
                  onChange={(uuid) => {
                    const m = matches.find((x) => x.uuid === uuid);
                    set('test')(m ? { uuid: m.uuid, display: m.display } : null);
                    setQuery('');
                  }}
                  options={matches.map((x) => ({ key: x.uuid, label: x.display }))}
                />
              </div>
            ) : (
              <p className={kitStyles.small}>{t('otNoTestMatch', 'No test in the test list matches "{{q}}".', { q: query.trim() })}</p>
            )}
          </>
        )}
        <UrgencyField value={form.urgency} onChange={set('urgency')} />
        <Field
          label={t('instructionsOptional', 'Instructions (optional)')}
          value={form.instructions}
          maxLength={TEXT_MAX}
          onChange={(e) => set('instructions')(e.target.value)}
        />
      </>
    );
  } else if (form?.kind === 'other') {
    body = (
      <>
        {!otherConceptUuid ? (
          <Alert level="warning" role="status" title={t('otErrOtherSetup', 'Other orders are not set up on this server. Ask your system admin.')} />
        ) : null}
        <Field
          label={t('otOrderWords', 'Order words')}
          value={form.text}
          maxLength={TEXT_MAX}
          autoComplete="off"
          onChange={(e) => set('text')(e.target.value)}
          error={err('text')}
          hint={t('otOrderWordsHint', 'Sent as written, for example "Physiotherapy review".')}
        />
        <UrgencyField value={form.urgency} onChange={set('urgency')} />
      </>
    );
  }

  return (
    <Sheet
      open
      onClose={onClose}
      kicker={editing ? kindWord(editing.kind) : undefined}
      title={editing ? t('otEditTitle', 'Edit template') : t('otNewTitle', 'New template')}
      ready={Boolean(cfg) || Boolean(orderConfig.error)}
      footer={
        retryRetire ? (
          <Button block onClick={onClose} disabled={busy}>
            {t('close', 'Close')}
          </Button>
        ) : (
          <>
            <Button onClick={onClose} disabled={busy}>
              {t('cancel', 'Cancel')}
            </Button>
            <Button variant="primary" onClick={save} disabled={busy || !form || !online}>
              {busy ? t('saving', 'Saving…') : t('otSave', 'Save template')}
            </Button>
          </>
        )
      }
    >
      <div className={styles.form}>
        {retryRetire ? (
          <Alert
            level="warning"
            role="alert"
            title={t('otOldStillActive', 'The new version is saved, but the old one is still active. Clinicians see both until it is retired.')}
            actions={
              <Button variant="secondary" size="sm" onClick={retry} disabled={busy}>
                {t('retry', 'Retry')}
              </Button>
            }
          />
        ) : null}
        {!editing ? (
          <ChipChoices<TemplateKind>
            label={t('otWhatFor', 'What is it for?')}
            value={form?.kind}
            onChange={chooseKind}
            options={[
              { key: 'drug', label: t('otKindDrug', 'Medicine') },
              { key: 'lab', label: t('otKindLab', 'Test') },
              { key: 'other', label: t('otKindOther', 'Other') },
            ]}
          />
        ) : null}
        {!form ? (
          <p className={kitStyles.small}>
            {t('otIntro', 'A template fills in the order form in one tap. The clinician still checks every field, reviews and signs.')}
          </p>
        ) : null}
        {body}
        {form ? (
          <Field
            label={t('otName', 'Template name')}
            value={shownName}
            maxLength={NAME_MAX}
            onChange={(e) => {
              setNameTouched(true);
              set('name')(e.target.value);
            }}
            error={err('name')}
            hint={nameTouched ? undefined : t('otNameHint', 'Filled in from the content. Clinicians see this on the chip.')}
          />
        ) : null}
        {showErrors && Object.keys(check.errors).length ? (
          <p className={kitStyles.small} role="status">
            {t('otFixFields', 'Check the fields marked above.')}
          </p>
        ) : null}
        {saveError ? (
          <Alert
            level="critical"
            role="alert"
            title={
              saveError === 'forbidden'
                ? t('otForbidden', 'Only a system administrator can manage order templates.')
                : saveError === 'nameInUse'
                  ? t('otErrNameInUse', 'Another template already has this name. Choose a different name.')
                  : t('otSaveFailed', "The template wasn't saved. Check your connection and try again.")
            }
          />
        ) : null}
        {!online ? <Alert level="info" role="status" title={t('otOffline', 'Offline. Connect to add or change templates.')} /> : null}
      </div>
    </Sheet>
  );
}

function UrgencyField({ value, onChange }: { value: Urgency; onChange: (u: Urgency) => void }) {
  const { t } = useTranslation();
  return (
    <Segmented<Urgency>
      label={t('urgency', 'Urgency')}
      value={value}
      onChange={onChange}
      options={[
        { key: 'ROUTINE', label: t('routine', 'Routine') },
        { key: 'STAT', label: t('stat', 'STAT') },
      ]}
    />
  );
}
