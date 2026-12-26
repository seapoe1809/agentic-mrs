/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { Alert, AlertBadge } from '../components/alert.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { type ConditionInput, type DiagnosisOption, searchDiagnoses } from '../resources/conditions.resource';
import { type ChartDraft, type ChartFacts, type SuggestedDiagnosis, useChartingClient } from './charting-client';
import { DictateButton, insertAt } from './dictation.component';
import styles from './notes-ai.scss';
import { useShowButton } from '../shell/buttons';

type DraftState = 'idle' | 'drafting' | 'failed' | 'off' | 'unavailable';

const ENGINE_NAMES: Record<string, string> = { medgemma: 'MedGemma', 'claude-code': 'Claude Code' };
export const engineName = (provider: string | null) => (provider ? ENGINE_NAMES[provider] ?? provider : '');

/**
 * "Draft with AI" (TASK-0023): the clinician types (or dictates) a few words; the phone adds this patient's chart facts
 * and asks ai-gateway for a draft. The draft only fills the boxes: the clinician edits, and Save note is the only write.
 */
export function DraftWithAi({
  facts,
  online,
  disabled,
  onDraft,
}: {
  facts: ChartFacts;
  online: boolean;
  disabled?: boolean;
  onDraft: (draft: ChartDraft, words: string) => void;
}) {
  const { t } = useTranslation();
  const client = useChartingClient();
  const [words, setWords] = useState('');
  const [state, setState] = useState<DraftState>('idle');
  const area = useRef<HTMLTextAreaElement>(null);
  const abort = useRef<AbortController | null>(null);
  const id = useId();
  useEffect(() => () => abort.current?.abort(), []);
  // the note is being saved: a draft that comes now would change the boxes of a note that is already sent
  useEffect(() => {
    if (disabled) {
      abort.current?.abort();
      setState((s) => (s === 'drafting' ? 'idle' : s));
    }
  }, [disabled]);
  const onDraftNow = useRef(onDraft); // the boxes as they are when the draft comes, not when it was asked for
  onDraftNow.current = onDraft;
  const show = useShowButton();

  const draft = async () => {
    if (!words.trim() || !online) {
      return;
    }
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setState('drafting');
    try {
      const d = await client.chartAssist(words.trim(), facts, ctl.signal);
      if (ctl.signal.aborted) {
        return;
      }
      if (d.source === 'llm' && d.sections) {
        setState('idle');
        onDraftNow.current(d, words.trim());
      } else {
        setState(d.source === 'off' ? 'off' : 'unavailable');
      }
    } catch {
      if (!ctl.signal.aborted) {
        setState('failed');
      }
    }
  };

  const message: Partial<Record<DraftState, string>> = {
    failed: t('aiDraftFailed', "AI draft didn't work this time. Your words are kept: try again, or write the note yourself."),
    off: t('aiDraftOff', 'AI drafting is turned off on this server. Write the note yourself.'),
    unavailable: t('aiDraftUnavailable', 'The AI engine is not available right now. Try again in a minute, or write the note yourself.'),
  };
  const known = [
    facts.conditions && t('ctxConditions', 'conditions'),
    facts.medications && t('ctxMeds', 'medicines'),
    facts.allergies && t('ctxAllergies', 'allergies'),
    facts.vitals?.length ? t('ctxVitals', 'latest vitals') : null,
    facts.labs?.length ? t('ctxLabs', 'flagged labs') : null,
    facts.lastNote && t('ctxLastNote', 'last note'),
  ].filter(Boolean);

  if (!show('note.aiDraft')) {
    return null; // persona has 'Draft with AI' = 0 (knowledgebase/ui/buttons.json)
  }
  return (
    <Card className={styles.aiCard}>
      <div className={styles.aiHead}>
        <label htmlFor={id}>{t('aiFewWords', 'A few words')}</label>
        <DictateButton label={t('aiFewWords', 'A few words')} disabled={disabled || state === 'drafting'} onText={(text) => {
          const el = area.current;
          setWords((prev) => insertAt(prev, text, el?.selectionStart, el?.selectionEnd).value);
        }} />
      </div>
      <textarea
        id={id}
        ref={area}
        className={styles.aiWords}
        rows={2}
        value={words}
        onChange={(e) => setWords(e.target.value)}
        placeholder={t('aiFewWordsPh', 'e.g. cough 3 days, worse at night, on lisinopril')}
        disabled={disabled || state === 'drafting'}
        maxLength={1500}
      />
      <p className={kitStyles.small}>
        {known.length
          ? t('aiUsesChart', 'AI drafts the note from your words and this chart: {{list}}. You check and edit everything before Save.', { list: known.join(', ') })
          : t('aiUsesWords', 'AI drafts the note from your words. You check and edit everything before Save.')}
      </p>
      <div className={styles.aiActions}>
        <Button variant="moss" onClick={draft} disabled={disabled || !online || !words.trim() || state === 'drafting'} aria-busy={state === 'drafting' || undefined}>
          {state === 'drafting' ? t('aiDrafting', 'Drafting… (about 5–10 s)') : t('aiDraftBtn', 'Draft with AI')}
        </Button>
        {state === 'drafting' ? (
          <Button variant="ghost" size="sm" onClick={() => (abort.current?.abort(), setState('idle'))}>
            {t('cancel', 'Cancel')}
          </Button>
        ) : null}
      </div>
      {!online ? <p className={kitStyles.small}>{t('aiOffline', 'Offline. Connect to draft with AI.')}</p> : null}
      {message[state] ? <Alert level={state === 'failed' ? 'warning' : 'info'} role="status" title={message[state]!} /> : null}
    </Card>
  );
}

/** Banner over a draft: who wrote it, what was left out, what to do. */
export function AiDraftNotice({ draft, edited }: { draft: ChartDraft; edited: boolean }) {
  const { t } = useTranslation();
  return (
    <Alert
      level="info"
      role="status"
      title={t('aiDraftTitle', 'AI draft ({{engine}}): check every line before saving', { engine: engineName(draft.provider) || t('ai', 'AI') })}
    >
      {edited ? t('aiDraftEditedBody', 'You have edited the draft. Nothing is saved until you tap Save note.') : t('aiDraftBody', 'Boxes you had already typed in were kept. Nothing is saved until you tap Save note.')}
      {draft.dropped ? ` ${t('aiDropped', '{{count}} sentences were left out because they named a medicine or value that is not in the chart or your words.', { defaultValue_one: '{{count}} sentence was left out because it named a medicine or value that is not in the chart or your words.', count: draft.dropped })}` : ''}
    </Alert>
  );
}

// ======================= suggested diagnoses =======================

export interface DiagnosisPick {
  suggestion: string;
  /** Coded concept found by the server's concept search, else saved as free text. */
  concept?: DiagnosisOption;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Best concept for a suggested name: same name first, else the search's first hit, else none (free text). */
export function bestConcept(name: string, options: Array<DiagnosisOption>): DiagnosisOption | undefined {
  return options.find((o) => norm(o.display) === norm(name)) ?? options[0];
}

export function toConditionInputs(picks: Array<DiagnosisPick>): Array<ConditionInput> {
  return picks.map((p) => (p.concept ? { concept: p.concept, status: 'active' as const } : { freeText: p.suggestion, status: 'active' as const }));
}

/**
 * Suggested diagnoses as chips (TASK-0023). Each is matched to a diagnosis concept through the REST concept search
 * (read only). Nothing is ticked by default; ticked ones are recorded as conditions only when the note is saved.
 */
export function DiagnosisChips({
  suggestions,
  picked,
  onChange,
  disabled,
}: {
  suggestions: Array<SuggestedDiagnosis>;
  picked: Array<DiagnosisPick>;
  onChange: (next: Array<DiagnosisPick>) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [matches, setMatches] = useState<Record<string, DiagnosisOption | null | undefined>>({});
  const key = suggestions.map((s) => s.name).join('|');
  useEffect(() => {
    const ctl = new AbortController();
    setMatches({});
    suggestions
      .filter((s) => !s.existing)
      .forEach((s) =>
        searchDiagnoses(s.name, { limit: 10, signal: ctl.signal })
          .then((opts) => !ctl.signal.aborted && setMatches((m) => ({ ...m, [s.name]: bestConcept(s.name, opts) ?? null })))
          .catch(() => !ctl.signal.aborted && setMatches((m) => ({ ...m, [s.name]: null }))),
      );
    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!suggestions.length) {
    return null;
  }
  const isOn = (name: string) => picked.some((p) => p.suggestion === name);
  const toggle = (name: string) => {
    if (isOn(name)) {
      onChange(picked.filter((p) => p.suggestion !== name));
    } else {
      const m = matches[name];
      onChange([...picked, { suggestion: name, ...(m ? { concept: m } : {}) }]);
    }
  };
  return (
    <Card className={styles.dxCard}>
      <fieldset className={styles.dxList}>
        <legend className={styles.dxLegend}>
          {t('aiDiagnoses', 'Suggested diagnoses')} <AlertBadge level="info">{t('aiDraftBadge', 'AI draft')}</AlertBadge>
        </legend>
        <p className={kitStyles.small}>{t('aiDiagnosesHint', 'Tick the ones that apply. They are added to the problem list when you save the note.')}</p>
        {suggestions.map((s) => {
          const m = matches[s.name];
          const sub = s.existing
            ? t('dxExisting', 'Already on the problem list')
            : m === undefined
              ? t('dxMatching', 'Finding the matching diagnosis…')
              : m
                ? t('dxCoded', 'Saved as: {{name}}', { name: m.display })
                : t('dxFreeText', 'No matching diagnosis concept: saved as free text');
          return (
            <label key={s.name} className={`${styles.dxChip} ${isOn(s.name) ? styles.dxOn : ''}`}>
              <input
                type="checkbox"
                checked={isOn(s.name)}
                onChange={() => toggle(s.name)}
                disabled={disabled || s.existing || m === undefined}
              />
              <span>
                <b>{s.name}</b>
                <span className={kitStyles.small}> · {sub}</span>
              </span>
            </label>
          );
        })}
      </fieldset>
    </Card>
  );
}
