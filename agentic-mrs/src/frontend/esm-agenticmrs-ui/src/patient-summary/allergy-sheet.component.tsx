/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { perOpening } from '../hooks/per-opening';
import { LeaveButton } from '../components/leave-button.component';
import { useDiscardGuard } from '../components/discard-guard.component';
import { useTranslation } from '../utils/i18n';
import { Alert } from '../components/alert.component';
import { SectionError } from '../components/section.component';
import { Button, kitStyles } from '../kit/primitives.component';
import { ChoiceList, Field, Segmented, SkeletonList } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import type { AllergyItem } from '../resources/patient-summary.resource';
import {
  type AllergenOption,
  type AllergenType,
  type AllergyDraft,
  type AllergySeverity,
  type ReactionOption,
  allergyDraftErrors,
  allergyDraftUnchanged,
} from '../resources/allergies.resource';
import { OfflineNote, type SaveError, SaveErrorAlert, toSaveError } from './edit-common';
import styles from './summary-edit.scss';

// Add allergy (TASK-0022, W-15): allergen (search the configured sets, or free text), reactions, severity, comment.
// Exactly one POST, from Save. Entries are kept on any error.

export interface AllergySheetProps {
  open: boolean;
  onClose: () => void;
  online: boolean;
  /** Recorded allergies (duplicate check: the server refuses the same allergen twice). */
  existing: Array<AllergyItem>;
  allergens: { data?: Array<AllergenOption>; error?: Error; isLoading: boolean; retry: () => void };
  reactions: { data?: Array<ReactionOption>; error?: Error; isLoading: boolean; retry: () => void };
  /** The ONE write. */
  onSave: (draft: AllergyDraft) => Promise<void>;
  /** Edit mode (TASK-0026 P5): the recorded allergy as a draft; `existing` must then leave it out. */
  initial?: AllergyDraft;
  /**
   * TASK-0037: the chart assistant's words ("allergic to penicillin, rash, severe"). Add mode only. The sheet opens
   * with them filled in, matched to the server's own allergen and reaction lists; it never saves by itself.
   */
  prefill?: AllergyPrefill;
  /**
   * BUG-0120 (as BUG-0104): the record uuid this sheet's Save sends (TASK-0052). An allergy on the server with this uuid
   * is this sheet's own earlier try whose reply was lost (e.g. the sign-in ended mid-save), not a duplicate: the
   * "already recorded" check leaves it out, so Save stays enabled and the next tap finds it ("reached the server").
   */
  pendingUuid?: string;
}

export interface AllergyPrefill {
  allergen: string;
  reaction?: string;
  severity?: string;
  /** TASK-0038 #17: the assistant draft's category (gateway handoff); read only, optional. */
  category?: string;
}

/** TASK-0038 #17: a draft's category word -> allergen type; anything else -> none (the clinician chooses). */
export function categoryFromWord(word: string | undefined): AllergenType | undefined {
  const w = (word ?? '').trim().toLowerCase();
  if (['drug', 'medicine', 'medication', 'medicines', 'drugs'].includes(w)) {
    return 'DRUG';
  }
  if (w === 'food') {
    return 'FOOD';
  }
  if (['environment', 'environmental'].includes(w)) {
    return 'ENVIRONMENT';
  }
  return w === 'other' ? 'OTHER' : undefined;
}

const CATEGORIES: ReadonlyArray<AllergenType> = ['DRUG', 'FOOD', 'ENVIRONMENT', 'OTHER'];

const EMPTY: AllergyDraft = { reactions: [] };
const SEVERITIES: Array<AllergySeverity> = ['mild', 'moderate', 'severe'];
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The coded allergen with exactly this name (any case), else none: then the words go in the search box to choose. */
export function matchAllergen(word: string, options: Array<AllergenOption>): AllergenOption | undefined {
  return word.trim() ? options.find((o) => same(o.display, word)) : undefined;
}

/** A coded reaction with this name -> that chip; anything else -> "Other reaction" text, as said. */
export function matchReaction(word: string | undefined, options: Array<ReactionOption>): { reactions: Array<ReactionOption>; otherReaction?: string } {
  const w = (word ?? '').trim();
  if (!w) {
    return { reactions: [] };
  }
  const hit = options.find((o) => same(o.display, w));
  return hit ? { reactions: [hit] } : { reactions: [], otherReaction: w };
}

export function useAllergenTypeWord() {
  const { t } = useTranslation();
  return (k: AllergenType) =>
    ({ DRUG: t('allergenDrug', 'Medicine'), FOOD: t('allergenFood', 'Food'), ENVIRONMENT: t('allergenEnvironment', 'Environment'), OTHER: t('allergenOther', 'Other') })[k];
}

function AllergySheetBody({ open, onClose, online, existing, allergens, reactions, onSave, initial, prefill: prefillProp, pendingUuid }: AllergySheetProps) {
  const { t } = useTranslation();
  const typeWord = useAllergenTypeWord();
  const [d, setD] = useState<AllergyDraft>(EMPTY);
  const [query, setQuery] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<SaveError | null>(null);

  const prefill = initial ? undefined : prefillProp;
  const applied = useRef({ allergen: false, reaction: false });
  useEffect(() => {
    if (open) {
      const sev = SEVERITIES.find((x) => x === prefill?.severity?.trim().toLowerCase());
      setD(initial ?? (prefill ? { reactions: [], ...(sev ? { severity: sev } : {}) } : EMPTY));
      setQuery(prefill?.allergen.trim() ?? '');
      setShowErrors(false);
      setError(null);
      applied.current = { allergen: !prefill, reaction: !prefill };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only when the sheet opens
  }, [open]);
  // TASK-0037: the assistant's words -> the server's own options, once each list is there (unmatched: left to choose)
  useEffect(() => {
    if (open && prefill && !applied.current.allergen && (allergens.data || allergens.error)) {
      applied.current.allergen = true;
      const hit = matchAllergen(prefill.allergen, allergens.data ?? []);
      const word = prefill.allergen.trim();
      if (hit) {
        setD((p) => ({ ...p, allergen: hit }));
      } else if (allergens.data && prefill.category && word && !allergens.data.some((a) => a.display.toLowerCase().includes(word.toLowerCase()))) {
        // TASK-0038 #17: no coded allergen comes close and the draft says which kind: open as written with that category
        // (one tap less; "Change" undoes it). Any near coded match stays a choice, coded is preferred.
        setD((p) => ({ ...p, freeText: word, freeTextType: categoryFromWord(prefill.category) }));
      }
    }
    if (open && prefill && !applied.current.reaction && (reactions.data || reactions.error)) {
      applied.current.reaction = true;
      const r = matchReaction(prefill.reaction, reactions.data ?? []);
      setD((p) => ({ ...p, reactions: r.reactions, ...(r.otherReaction ? { otherReaction: r.otherReaction } : {}) }));
    }
  }, [open, prefill, allergens.data, allergens.error, reactions.data, reactions.error]);

  const q = query.trim().toLowerCase();
  const matches = useMemo(() => (q.length >= 2 ? (allergens.data ?? []).filter((a) => a.display.toLowerCase().includes(q)).slice(0, 30) : []), [q, allergens.data]);
  const chosenName = d.allergen?.display ?? d.freeText?.trim() ?? '';
  const duplicate = chosenName
    ? existing.find((a) => a.allergen.trim().toLowerCase() === chosenName.toLowerCase() && !(pendingUuid && a.id === pendingUuid))
    : undefined;
  // TASK-0038 #17: free text has no category until the clinician (or the draft) gives one: it drives drug-allergy checks
  const categoryMissing = Boolean(d.freeText?.trim()) && !d.freeTextType;
  const errors = allergyDraftErrors(d);
  const invalid = Object.keys(errors).length > 0 || categoryMissing;

  const save = async () => {
    if (saving || !online || duplicate) {
      return;
    }
    if (invalid) {
      setShowErrors(true);
      return;
    }
    // BUG-0013: an edit with nothing changed writes nothing (same rule as edit patient, P2b).
    if (initial && allergyDraftUnchanged(d, initial)) {
      onClose();
      showToast(t('noChanges', 'No changes to save.'), 'neutral');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(d);
      onClose();
    } catch (e) {
      setError(toSaveError(e));
    } finally {
      setSaving(false);
    }
  };

  const toggleReaction = (r: ReactionOption) =>
    setD((p) => ({ ...p, reactions: p.reactions.some((x) => x.uuid === r.uuid) ? p.reactions.filter((x) => x.uuid !== r.uuid) : [...p.reactions, r] }));

  let allergenBlock: React.ReactNode;
  if (d.allergen || d.freeText) {
    allergenBlock = (
      <>
        <div className={styles.picked}>
          <span>
            {chosenName}
            <span className={kitStyles.small}> · {d.allergen ? typeWord(d.allergen.type) : t('freeTextNotCoded', 'free text, not coded')}</span>
          </span>
          <Button variant="ghost" size="sm" onClick={() => setD((p) => ({ ...p, allergen: undefined, freeText: undefined, freeTextType: undefined }))} disabled={saving}>
            {t('change', 'Change')}
          </Button>
        </div>
        <div className={styles.chipWrap} role="radiogroup" aria-label={t('allergenCategory', 'Category')} data-testid="allergen-category">
          {CATEGORIES.map((k) => {
            const on = (d.allergen ? d.allergen.type : d.freeTextType) === k;
            return (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={on}
                className={kitStyles.chip}
                disabled={saving}
                onClick={() => setD((p) => (p.allergen ? { ...p, allergen: { ...p.allergen, type: k } } : { ...p, freeTextType: k }))}
              >
                {on ? <span aria-hidden="true">✓</span> : null}
                {typeWord(k)}
              </button>
            );
          })}
        </div>
        {showErrors && categoryMissing ? <span className={styles.error}>{t('pickCategory', 'Choose a category.')}</span> : null}
        {duplicate ? <Alert level="warning" role="status" title={t('allergyDuplicate', '{{name}} is already recorded for this patient.', { name: duplicate.allergen })} /> : null}
      </>
    );
  } else if (allergens.error) {
    allergenBlock = <SectionError message={t('allergensFailed', "The allergen list didn't load. Try again.")} onRetry={allergens.retry} error={allergens.error} />;
  } else if (!allergens.data) {
    allergenBlock = <SkeletonList rows={3} label={t('loadingAllergens', 'Loading allergens')} />;
  } else {
    allergenBlock = (
      <>
        <Field
          label={t('searchAllergens', 'Search allergens')}
          type="search"
          autoComplete="off"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          error={showErrors && errors.allergen ? t('pickAllergen', 'Choose an allergen, or use what you typed.') : undefined}
          disabled={saving}
        />
        {q.length < 2 ? (
          <p className={kitStyles.small}>{t('typeToSearch', 'Type at least 2 letters.')}</p>
        ) : (
          <>
            {matches.length ? (
              <div className={styles.results}>
                <ChoiceList<string>
                  label={t('matchingAllergens', 'Matching allergens')}
                  value={undefined}
                  onChange={(uuid) => setD((p) => ({ ...p, allergen: matches.find((m) => m.uuid === uuid) }))}
                  options={matches.map((m) => ({ key: m.uuid, label: m.display, sub: typeWord(m.type) }))}
                />
              </div>
            ) : (
              <p className={kitStyles.small}>{t('noAllergenMatch', 'No coded allergen matches "{{q}}".', { q: query.trim() })}</p>
            )}
            <Button variant="secondary" size="sm" onClick={() => setD((p) => ({ ...p, freeText: query.trim(), freeTextType: categoryFromWord(prefill?.category) }))}>
              {t('useAsFreeText', 'Use "{{q}}" as written', { q: query.trim() })}
            </Button>
          </>
        )}
      </>
    );
  }

  const severityLabel = (s: AllergySeverity) => ({ mild: t('mild', 'Mild'), moderate: t('moderate', 'Moderate'), severe: t('severe', 'Severe') })[s];
  // TASK-0051 handoff: X / Back / Cancel with an allergen, reaction, severity or comment entered asks first (an edit:
  // only when something changed)
  const entered = initial
    ? !allergyDraftUnchanged(d, initial)
    : Boolean(d.allergen || d.freeText?.trim() || d.reactions.length || d.otherReaction?.trim() || d.severity || d.comment?.trim() || query.trim());
  const guard = useDiscardGuard(open && !saving && entered, onClose);

  return (
    <>
    <Sheet
      open={open}
      onClose={guard.requestClose}
      title={initial ? t('editAllergy', 'Edit allergy') : t('addAllergy', 'Add allergy')}
      // BUG-0079: full sheet with a docked footer (as BUG-0067): Save is on screen, in the thumb zone, when it opens
      full
      footer={
        <div className={kitStyles.grid2}>
          <LeaveButton saving={saving} onLeave={guard.requestClose}>
            {t('cancel', 'Cancel')}
          </LeaveButton>
          <Button variant="primary" onClick={save} disabled={saving || !online || Boolean(duplicate)}>
            {saving ? t('saving', 'Saving…') : t('save', 'Save')}
          </Button>
        </div>
      }
    >
      <div className={styles.form}>
        {prefill ? (
          <Alert level="info" role="status" title={t('draftFromAssistant', 'Draft from Assistant: review before saving')}>
            {t('allergyDraftBody', 'Words the app could not match are left for you to choose. Nothing is saved until you tap Save.')}
          </Alert>
        ) : null}
        <fieldset className={styles.group}>
          <legend>{t('allergen', 'Allergen')}</legend>
          {allergenBlock}
        </fieldset>

        <fieldset className={styles.group}>
          <legend>
            {t('reactions', 'Reactions')} <span className={styles.required}>{t('optional', '(optional)')}</span>
          </legend>
          {reactions.error ? (
            <SectionError message={t('reactionsFailed', "The reaction list didn't load. Try again.")} onRetry={reactions.retry} error={reactions.error} />
          ) : !reactions.data ? (
            <SkeletonList rows={2} label={t('loadingReactions', 'Loading reactions')} />
          ) : (
            <div className={styles.chipWrap}>
              {reactions.data.map((r) => (
                <button key={r.uuid} type="button" className={kitStyles.chip} aria-pressed={d.reactions.some((x) => x.uuid === r.uuid)} onClick={() => toggleReaction(r)} disabled={saving}>
                  {r.display}
                </button>
              ))}
            </div>
          )}
          <Field label={t('otherReaction', 'Other reaction')} autoComplete="off" maxLength={255} value={d.otherReaction ?? ''} onChange={(e) => setD((p) => ({ ...p, otherReaction: e.target.value }))} disabled={saving} />
        </fieldset>

        <fieldset className={styles.group}>
          <legend>{t('severity', 'Severity')}</legend>
          <Segmented<AllergySeverity>
            label={t('severity', 'Severity')}
            value={d.severity ?? ('' as AllergySeverity)}
            onChange={(s) => setD((p) => ({ ...p, severity: s }))}
            options={(['mild', 'moderate', 'severe'] as const).map((s) => ({ key: s, label: severityLabel(s) }))}
          />
          {showErrors && errors.severity ? <span className={styles.error}>{t('pickSeverity', 'Choose how severe it is.')}</span> : null}
        </fieldset>

        <Field label={t('allergyComment', 'Comment (optional)')} autoComplete="off" maxLength={1024} value={d.comment ?? ''} onChange={(e) => setD((p) => ({ ...p, comment: e.target.value }))} disabled={saving} />

        {!online ? <OfflineNote text={t('offlineAllergy', 'Offline. Connect to save the allergy.')} /> : null}
        <SaveErrorAlert
          error={error}
          forbidden={t('noAllergyAccess', "You don't have access to record allergies. Ask your clinic admin if you need it.")}
          failed={t('allergyNotSaved', 'Allergy not saved. Your entries are kept. Try again.')}
        />
      </div>
    </Sheet>
    {guard.prompt}
    </>
  );
}

/** BUG-0475: every opening is its own sheet, so a late answer never reaches the next one. */
const AllergySheet = perOpening(AllergySheetBody, (p) => ({ open: p.open }));
export default AllergySheet;
