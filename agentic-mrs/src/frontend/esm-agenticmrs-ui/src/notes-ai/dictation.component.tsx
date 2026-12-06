/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig } from '../config-schema';
import { Button } from '../kit/primitives.component';
import { MicIcon } from '../shell/icons.component';
import { useChartingClient } from './charting-client';
import { toWav16k } from './wav';
import styles from './notes-ai.scss';
import { useShowButton } from '../shell/buttons';

/**
 * Dictation (TASK-0023): mic -> MediaRecorder -> 16 kHz WAV -> ai-gateway /v1/transcribe -> LOCAL speech-to-text
 * (MedGemma 2 on this computer). No browser/cloud speech API. The text is inserted into the box for the clinician to
 * edit; typing always works. Audio is kept in memory only, never stored on the phone.
 */
export type DictationState = 'idle' | 'starting' | 'recording' | 'transcribing' | 'failed' | 'denied' | 'empty' | 'unsupported';

/** Whether this browser can record at all (needs a secure context: https or localhost). */
export function canRecord(): boolean {
  const nav = typeof navigator !== 'undefined' ? (navigator as Navigator & { mediaDevices?: MediaDevices }) : undefined;
  return Boolean(nav?.mediaDevices?.getUserMedia) && typeof (window as unknown as { MediaRecorder?: unknown }).MediaRecorder === 'function';
}

/** `text` inserted at the caret of a textarea value (with a space where needed). Returns the new value and caret. */
export function insertAt(value: string, text: string, start?: number | null, end?: number | null): { value: string; caret: number } {
  const s = start ?? value.length;
  const e = end ?? s;
  const before = value.slice(0, s);
  const after = value.slice(e);
  const pre = before && !/\s$/.test(before) ? ' ' : '';
  const post = after && !/^\s/.test(after) ? ' ' : '';
  const next = `${before}${pre}${text}${post}${after}`;
  return { value: next, caret: (before + pre + text).length };
}

export function useDictation(onText: (text: string) => void, maxSeconds: number) {
  const client = useChartingClient();
  const [state, setState] = useState<DictationState>(() => (canRecord() ? 'idle' : 'unsupported'));
  const [seconds, setSeconds] = useState(0);
  const rec = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const abort = useRef<AbortController | null>(null);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  const cleanup = useCallback(() => {
    if (timer.current) {
      clearInterval(timer.current);
      timer.current = null;
    }
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }, []);

  useEffect(
    () => () => {
      abort.current?.abort();
      if (rec.current && rec.current.state !== 'inactive') {
        rec.current.onstop = null;
        rec.current.stop();
      }
      cleanup();
    },
    [cleanup],
  );

  const stop = useCallback(() => {
    if (rec.current && rec.current.state !== 'inactive') {
      rec.current.stop();
    }
  }, []);

  const start = useCallback(async () => {
    if (!canRecord()) {
      setState('unsupported');
      return;
    }
    setState('starting');
    let s: MediaStream;
    try {
      s = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setState('denied');
      return;
    }
    stream.current = s;
    const chunks: Array<Blob> = [];
    const r = new MediaRecorder(s);
    rec.current = r;
    r.ondataavailable = (e) => e.data && e.data.size && chunks.push(e.data);
    r.onstop = async () => {
      cleanup();
      setState('transcribing');
      const ctl = new AbortController();
      abort.current = ctl;
      try {
        const wav = await toWav16k(new Blob(chunks, { type: r.mimeType || chunks[0]?.type || 'audio/webm' }));
        const text = await client.transcribe(wav, ctl.signal);
        if (ctl.signal.aborted) {
          return;
        }
        if (text) {
          onTextRef.current(text);
          setState('idle');
        } else {
          setState('empty');
        }
      } catch {
        if (!ctl.signal.aborted) {
          setState('failed');
        }
      }
    };
    setSeconds(0);
    r.start();
    setState('recording');
    const t0 = Date.now();
    timer.current = setInterval(() => {
      const n = Math.floor((Date.now() - t0) / 1000);
      setSeconds(n);
      if (n >= maxSeconds) {
        stop();
      }
    }, 250);
  }, [cleanup, client, maxSeconds, stop]);

  return { state, seconds, start, stop };
}

const mmss = (n: number) => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;

/** Mic button for one text box. Hidden when this browser can't record (typing still works). */
export function DictateButton({ label, onText, disabled }: { label: string; onText: (text: string) => void; disabled?: boolean }) {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const { state, seconds, start, stop } = useDictation(onText, config.notesAi?.maxDictationSeconds ?? 110);
  const show = useShowButton();
  if (state === 'unsupported' || !show('note.dictate')) {
    return null;
  }
  const status: Partial<Record<DictationState, string>> = {
    failed: t('dictationFailed', "Dictation didn't work this time. Try again, or type."),
    denied: t('dictationDenied', 'Microphone is blocked. Allow it in the browser settings, or type.'),
    empty: t('dictationEmpty', "Didn't catch any words. Try again closer to the phone."),
  };
  return (
    <span className={styles.dictate}>
      {state === 'recording' ? (
        <Button variant="danger" size="sm" onClick={stop} aria-label={t('stopDictation', 'Stop dictation ({{time}})', { time: mmss(seconds) })}>
          <span className={styles.recDot} aria-hidden="true" />
          {t('stopRec', 'Stop')} {mmss(seconds)}
        </Button>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          onClick={start}
          disabled={disabled || state === 'starting' || state === 'transcribing'}
          aria-label={t('dictateInto', 'Dictate into {{label}}', { label })}
          aria-busy={state === 'transcribing' || undefined}
        >
          <MicIcon />
          {state === 'transcribing' ? t('transcribing', 'Transcribing…') : t('dictate', 'Dictate')}
        </Button>
      )}
      <span role="status" aria-live="polite" className={styles.dictateStatus}>
        {state === 'recording' ? t('recordingHint', 'Recording. Speak, then tap Stop.') : status[state] ?? ''}
      </span>
    </span>
  );
}
