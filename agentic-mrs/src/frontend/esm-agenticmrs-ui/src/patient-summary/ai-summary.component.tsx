/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { Button, kitStyles } from '../kit/primitives.component';
import { Skeleton } from '../kit/collections.component';
import { type ChartDraft, type ChartFacts, useChartingClient } from '../notes-ai/charting-client';
import styles from './patient-chart.scss';

// AI 4-line patient summary in the care plan card (TASK-0029). Goes through ai-gateway only, with the same
// /v1/chart-assist call and grounding check as "Draft with AI" (ADR 0006): the gateway drops any sentence naming a
// medicine or number that is not in the chart facts. DISPLAY ONLY: nothing here writes to the chart, the text is never
// copied into a note or saved, and it is labelled "AI summary · check before use". Asked for with one tap (not on open),
// so no chart facts leave the phone unless a clinician asks.

export const AI_SUMMARY_WORDS =
  'Summarise this patient for a clinician handover in four short lines: main problems, current medicines and allergies, recent results, and what is planned next.';

const firstSentences = (s: string, max = 160) => {
  const text = s.replace(/\s+/g, ' ').trim();
  if (text.length <= max) {
    return text;
  }
  const cut = text.slice(0, max);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '));
  return end > 40 ? cut.slice(0, end + 1) : `${cut.replace(/\s+\S*$/, '')}…`;
};

/** Up to 4 lines from the draft sections: history, findings, impression, plan (empty sections skipped). */
export function summaryLines(d: ChartDraft): Array<string> {
  const s = d.sections ?? {};
  return [s.subjective, s.objective, s.assessment, s.plan, s.reasoning]
    .filter((x): x is string => Boolean(x && x.trim()))
    .map((x) => firstSentences(x))
    .slice(0, 4);
}

// in-memory only, per patient, for this page load (never stored on the phone)
const cache = new Map<string, { lines: Array<string>; engine?: string; at: Date }>();
export const clearAiSummaryCache = () => cache.clear();

// SEC[P2|AI-OUTPUT|SEC-0734]: the AI summary is display only and grounded by the gateway, but a clinician may still act on a wrong line; no audit row of what was shown to whom, no feedback/report button, no eval set for summaries (harness/evals/chart-assist covers note drafts only) — add audit + summary evals before production
// SEC[P2|PHI-IN-TRANSIT|SEC-0735]: tapping "Summarise" sends chart facts (conditions, medicines, allergies, last note) to ai-gateway; with engine claude-code they reach a cloud model (SEC-0470/0474) — synthetic data only in dev
export function AiSummary({ patientUuid, facts, online }: { patientUuid: string; facts: ChartFacts; online: boolean }) {
  const { t } = useTranslation();
  const client = useChartingClient();
  const [state, setState] = useState<'idle' | 'loading' | 'failed' | 'off' | 'unavailable'>('idle');
  const [result, setResult] = useState(cache.get(patientUuid));
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => setResult(cache.get(patientUuid)), [patientUuid]);

  const run = async () => {
    if (!online) {
      return;
    }
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setState('loading');
    try {
      const d = await client.chartAssist(AI_SUMMARY_WORDS, facts, ctl.signal);
      if (ctl.signal.aborted) {
        return;
      }
      const lines = d.source === 'llm' ? summaryLines(d) : [];
      if (lines.length) {
        const r = { lines, engine: [d.provider, d.model].filter(Boolean).join('/') || undefined, at: new Date() };
        cache.set(patientUuid, r);
        setResult(r);
        setState('idle');
      } else {
        setState(d.source === 'off' ? 'off' : 'unavailable');
      }
    } catch {
      if (!ctl.signal.aborted) {
        setState('failed');
      }
    }
  };

  const message = {
    failed: t('aiSummaryFailed', "The AI summary didn't work this time. Try again, or read the chart below."),
    off: t('aiSummaryOff', 'AI is turned off on this server.'),
    unavailable: t('aiSummaryUnavailable', 'The AI engine is not available right now. Try again in a minute.'),
  } as const;

  return (
    <div className={styles.aiBox} aria-live="polite">
      <p className={styles.aiLabel} style={{ margin: 0 }}>
        {t('aiSummaryLabel', 'AI summary · check before use')}
      </p>
      {state === 'loading' ? (
        <div role="status" aria-label={t('aiSummarising', 'Summarising')} style={{ display: 'grid', gap: 6 }}>
          <Skeleton height={12} />
          <Skeleton height={12} width="90%" />
          <Skeleton height={12} width="80%" />
          <Skeleton height={12} width="70%" />
        </div>
      ) : result ? (
        <ol className={styles.aiLines} aria-label={t('aiSummaryLabel', 'AI summary · check before use')}>
          {result.lines.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ol>
      ) : (
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {t('aiSummaryHint', 'Four lines from the chart: problems, medicines and allergies, results, plan. Not saved anywhere.')}
        </p>
      )}
      {state !== 'idle' && state !== 'loading' ? (
        <p className={kitStyles.small} role="alert" style={{ margin: 0 }}>
          {message[state]}
        </p>
      ) : null}
      {result && state !== 'loading' ? (
        <p className={kitStyles.small} style={{ margin: 0 }}>
          {t('aiSummaryFrom', 'From {{engine}} · not saved to the chart.', { engine: result.engine ?? t('aiAssistant', 'AI assistant') })}
        </p>
      ) : null}
      <div>
        <Button size="sm" variant={result ? 'ghost' : 'moss'} onClick={run} disabled={!online || state === 'loading'}>
          {result ? t('aiSummaryAgain', 'Summarise again') : t('aiSummarise', 'Summarise with AI')}
        </Button>
        {!online ? <span className={kitStyles.small}> {t('aiSummaryOffline', 'Offline. Connect to summarise.')}</span> : null}
      </div>
    </div>
  );
}
