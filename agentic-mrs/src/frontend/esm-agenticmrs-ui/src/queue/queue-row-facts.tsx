/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useEffect, useRef, useState } from 'react';
import dayjs from 'dayjs';
import type { TFunction } from 'i18next';
import { useNone } from '../hooks/useNone';
import { AlertBadge } from '../components/alert.component';
import { kitStyles } from '../kit/primitives.component';
import type { QueueVitalKey, QueueVitalsFact } from '../resources/queue.resource';

// TASK-0041 #11 / #14: what a queue row says beyond name and wait (vitals done, critical values in words, who is
// seeing the patient), and the large-text check that docks "Call next" inline instead of floating over a row.

export function vitalShort(key: QueueVitalKey, t: TFunction): string {
  switch (key) {
    case 'systolicBloodPressure':
      return t('qvSystolic', 'Systolic');
    case 'diastolicBloodPressure':
      return t('qvDiastolic', 'Diastolic');
    case 'pulse':
      return t('hr', 'HR');
    case 'temperature':
      return t('temp', 'Temp');
    case 'respiratoryRate':
      return t('rr', 'RR');
    case 'oxygenSaturation':
      return t('spo2', 'SpO₂');
  }
}

/** `say` = `useNone().say` of the screen: "no vitals" only while its lists are current. Plain words for the row and its spoken label: "Vitals 05:24 · Critical: HR 118, Temp 38.7" / "No vitals yet today". */
export function queueVitalsWords(fact: QueueVitalsFact | undefined, t: TFunction, say: (words: string) => string = (x) => x): { done?: string; critical?: string; spoken: string } {
  if (!fact) {
    const none = say(t('qvNone', 'No vitals yet today'));
    return { done: none, spoken: none };
  }
  const done = t('qvAt', 'Vitals {{time}}', { time: dayjs(fact.at).format('HH:mm') });
  const critical = fact.critical.length
    ? t('qvCritical', 'Critical: {{list}}', {
        list: fact.critical.map((c) => `${vitalShort(c.key, t)} ${c.value}`).join(', '),
        interpolation: { escapeValue: false },
      })
    : undefined;
  return { done, critical, spoken: [done, critical].filter(Boolean).join(', ') };
}

/** The second line of a queue row: vitals state, critical values as a badge (icon + word, never colour alone). */
export const queueVitalsFailedWords = (t: TFunction) => t('wardRowVitalsFailed', "Vitals didn't load");

/** BUG-0556: the read failed: said on the row, never left out in silence. */
export function QueueVitalsFailed({ t }: { t: TFunction }) {
  return (
    <span className={kitStyles.small} data-testid="queue-vitals">
      {queueVitalsFailedWords(t)}
    </span>
  );
}

export function QueueVitalsLine({ fact, t }: { fact: QueueVitalsFact | undefined; t: TFunction }) {
  const w = queueVitalsWords(fact, t, useNone().say);
  return (
    <>
      <span className={kitStyles.small} data-testid="queue-vitals">
        {w.done}
      </span>
      {w.critical ? (
        <span data-testid="queue-vitals-critical">
          <AlertBadge level="critical">{w.critical}</AlertBadge>
        </span>
      ) : null}
    </>
  );
}

/**
 * Text is at least `ratio` times the design size (OS text zoom, browser zoom of text, 200 % checks). Measured on a
 * hidden probe in the small text style against the `--fs-sm` token, re-measured when the probe changes size.
 */
export function useLargeText(ratio = 1.5): [boolean, React.ReactElement] {
  const ref = useRef<HTMLSpanElement>(null);
  const [large, setLarge] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof window === 'undefined') {
      return;
    }
    const measure = () => {
      const token = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--fs-sm')) || 13;
      const actual = parseFloat(getComputedStyle(el).fontSize) || token;
      setLarge(actual / token >= ratio);
    };
    measure();
    const RO = (window as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    const ro = RO ? new RO(measure) : undefined;
    ro?.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [ratio]);
  const probe = (
    <span
      ref={ref}
      aria-hidden="true"
      className={kitStyles.small}
      style={{ position: 'absolute', visibility: 'hidden', pointerEvents: 'none', whiteSpace: 'nowrap', left: 0, top: 0 }}
    >
      Ag
    </span>
  );
  return [large, probe];
}
