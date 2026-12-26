/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from '../utils/i18n';
import { useLocation } from 'react-router-dom';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { Button, kitStyles } from '../kit/primitives.component';
import { MicIcon } from '../shell/icons.component';
import { asTranscript, type Transcript, useChartingClient } from './charting-client';
import { toWav16k } from './wav';
import styles from './notes-ai.scss';
import { useShowButton } from '../shell/buttons';

/**
 * Dictation (TASK-0023): mic -> MediaRecorder -> 16 kHz WAV -> ai-gateway /v1/transcribe -> LOCAL speech-to-text
 * (a dedicated local recogniser on this computer since BUG-0395). No browser/cloud speech API. The text is inserted into the box for the clinician to
 * edit; typing always works. Audio is kept in memory only, never stored on the phone (H13: after a failure too, until it is sent again, discarded or the screen goes).
 * BUG-0395 follow-up: a transcript the gateway refused puts nothing in the box ('refused'); one it flagged (`check`) is
 * inserted with a "check numbers and drug names" hint (`checkReasons`). Nothing is ever sent or saved by itself.
 */
export type DictationState =
  | 'idle'
  | 'starting'
  | 'recording'
  | 'transcribing'
  | 'failed'
  | 'denied'
  | 'empty'
  | 'refused'
  | 'unsupported';

type TFn = (key: string, fallback: string, opts?: Record<string, unknown>) => string;

/**
 * The hint shown after a flagged transcript (`check: true`) is put in the box. `action` = what the user taps next
 * ("Send" in the assistant, "save" in a note). Reasons from the gateway guard: numbers, low_confidence, unverified.
 */
export function checkHint(t: TFn, reasons: Array<string>, action: 'send' | 'save'): string {
  const unclear = reasons.includes('low_confidence');
  if (reasons.includes('unverified')) {
    return action === 'send'
      ? t('voiceCheckUnverified', 'Speech-to-text could not be checked. Read every word, number and drug name, then tap Send.')
      : t('dictationCheckUnverified', 'Speech-to-text could not be checked. Read every word, number and drug name before you save.');
  }
  if (unclear) {
    return action === 'send'
      ? t('voiceCheckUnclear', 'Some words were unclear. Check numbers and drug names, then tap Send.')
      : t('dictationCheckUnclear', 'Some words were unclear. Check numbers and drug names before you save.');
  }
  return action === 'send'
    ? t('voiceCheckNumbers', 'Check numbers and drug names, then tap Send.')
    : t('dictationCheckNumbers', 'Check numbers and drug names before you save.');
}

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

export interface DictationOptions {
  /**
   * H13: when speech-to-text could not be reached or failed, keep the recording in memory (never stored) so `retry` can
   * send it again. Dropped on success, on any answer (also "not clear enough" and "no words"), on `discard`, on a new
   * recording, when `scope` changes and when the screen goes.
   */
  keepFailed?: boolean;
  /** Who and where: when it changes (another person signs in, another patient's note) nothing of the last one stays. */
  scope?: string;
}

export function useDictation(onText: (text: string, transcript: Transcript) => void, maxSeconds: number, { keepFailed = false, scope = '' }: DictationOptions = {}) {
  const client = useChartingClient();
  const [state, setState] = useState<DictationState>(() => (canRecord() ? 'idle' : 'unsupported'));
  /** Reasons to re-read the last inserted words (null = not flagged, or nothing inserted yet). */
  const [checkReasons, setCheckReasons] = useState<Array<string> | null>(null);
  const [seconds, setSeconds] = useState(0);
  /** The last recording ended by itself at the limit. */
  const [limitReached, setLimitReached] = useState(false);
  const [canRetry, setCanRetry] = useState(false);
  const rec = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const abort = useRef<AbortController | null>(null);
  // SEC[P3|PHI-AT-REST|SEC-1900]: after a failed transcription the recording (voice, PHI) stays in the JS heap until it is sent, discarded or the screen goes; never written to storage, but there is no time limit on it
  const kept = useRef<Blob | null>(null);
  /** One number per recording / scope: a microphone answer that comes after a change is dropped. */
  const run = useRef(0);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  const keep = useCallback((wav: Blob | null) => {
    kept.current = wav;
    setCanRetry(Boolean(wav));
  }, []);

  const cleanup = useCallback(() => {
    if (timer.current) {
      clearInterval(timer.current);
      timer.current = null;
    }
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }, []);

  /** Stops everything and forgets the recording, without sending it. */
  const drop = useCallback(() => {
    run.current += 1;
    abort.current?.abort();
    kept.current = null;
    if (rec.current && rec.current.state !== 'inactive') {
      rec.current.onstop = null;
      rec.current.stop();
    }
    rec.current = null;
    cleanup();
  }, [cleanup]);

  useEffect(() => drop, [drop]);

  const discard = useCallback(() => {
    drop();
    setCanRetry(false);
    setLimitReached(false);
    setCheckReasons(null);
    setState(canRecord() ? 'idle' : 'unsupported');
  }, [drop]);

  const lastScope = useRef(scope);
  useEffect(() => {
    if (lastScope.current !== scope) {
      lastScope.current = scope;
      discard();
    }
  }, [scope, discard]);

  const stop = useCallback(() => {
    if (rec.current && rec.current.state !== 'inactive') {
      rec.current.stop();
    }
  }, []);

  const send = useCallback(
    async (wav: Blob) => {
      const ctl = new AbortController();
      abort.current = ctl;
      setState('transcribing');
      try {
        const result = asTranscript(await client.transcribe(wav, ctl.signal));
        if (ctl.signal.aborted) {
          return;
        }
        keep(null); // answered: the recording is not needed any more
        if (result.refused) {
          // BUG-0395: the gateway did not trust the words; never put any of them in the box
          setState('refused');
        } else if (result.text) {
          // SEC[P3|AI-OUTPUT|SEC-1897]: a transcript flagged check (numbers, low confidence, unverified engine) is still put in the box with only a hint; nothing forces a re-read or an edit before Send / Save note, and the flag is not kept with the saved note (provenance, SEC-0132)
          onTextRef.current(result.text, result);
          setCheckReasons(result.check ? result.checkReasons : null);
          setState('idle');
        } else {
          setState('empty');
        }
      } catch {
        if (!ctl.signal.aborted) {
          keep(keepFailed ? wav : null);
          setState('failed');
        }
      }
    },
    [client, keep, keepFailed],
  );

  /** Sends the kept recording again (nothing is recorded anew). */
  const retry = useCallback(() => {
    const wav = kept.current;
    if (wav) {
      kept.current = null; // a second tap has nothing to send; put back when it fails again
      setCanRetry(false);
      void send(wav);
    }
  }, [send]);

  const start = useCallback(async () => {
    if (!canRecord()) {
      setState('unsupported');
      return;
    }
    const mine = ++run.current;
    keep(null);
    setLimitReached(false);
    setState('starting');
    setCheckReasons(null);
    let s: MediaStream;
    try {
      s = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      if (run.current === mine) {
        setState('denied');
      }
      return;
    }
    if (run.current !== mine) {
      s.getTracks().forEach((t) => t.stop()); // left the screen while the phone asked for the microphone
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
      let wav: Blob;
      try {
        wav = await toWav16k(new Blob(chunks, { type: r.mimeType || chunks[0]?.type || 'audio/webm' }));
      } catch {
        if (run.current === mine) {
          setState('failed'); // the phone could not read its own recording: sending it again would not help
        }
        return;
      }
      if (run.current === mine) {
        await send(wav);
      }
    };
    setSeconds(0);
    r.start();
    setState('recording');
    const t0 = Date.now();
    timer.current = setInterval(() => {
      const n = Math.floor((Date.now() - t0) / 1000);
      setSeconds(Math.min(n, maxSeconds));
      if (n >= maxSeconds) {
        setLimitReached(true);
        stop();
      }
    }, 250);
  }, [cleanup, keep, maxSeconds, send, stop]);

  return { state, seconds, start, stop, checkReasons, limitReached, canRetry, retry, discard };
}

const mmss = (n: number) => `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;

/** Mic button for one text box. Hidden when this browser can't record (typing still works). */
export function DictateButton({ label, onText, disabled }: { label: string; onText: (text: string) => void; disabled?: boolean }) {
  const { t } = useTranslation();
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const { pathname } = useLocation();
  const maxSeconds = config.notesAi?.maxDictationSeconds ?? 110;
  // H13: one recording belongs to one user on one screen (the path names the patient)
  const scope = `${session?.authenticated === false ? '' : (session?.user?.uuid ?? '')}|${pathname}`;
  const { state, seconds, start, stop, checkReasons, limitReached, canRetry, retry, discard } = useDictation(onText, maxSeconds, { keepFailed: true, scope });
  const show = useShowButton();
  if (state === 'unsupported' || !show('note.dictate')) {
    return null;
  }
  const max = mmss(maxSeconds);
  const status: Partial<Record<DictationState, string>> = {
    // said at once: the clinician may still be speaking
    transcribing: limitReached ? t('dictationLimitNow', 'Stopped at {{max}}. Turning speech into text…', { max }) : '',
    failed: canRetry
      ? t('dictationFailedKept', "Dictation didn't work this time. Your recording is kept while this screen is open. Try again, or type.")
      : t('dictationFailed', "Dictation didn't work this time. Try again, or type."),
    denied: t('dictationDenied', 'Microphone is blocked. Allow it in the browser settings, or type.'),
    empty: t('dictationEmpty', "Didn't catch any words. Try again closer to the phone."),
    refused: t('dictationRefused', "The words weren't clear enough to use. Nothing was added. Try again, or type."),
  };
  const idleLine =
    state === 'idle'
      ? [limitReached ? t('dictationLimit', 'Stopped at {{max}}. Tap Dictate to go on.', { max }) : '', checkReasons ? checkHint(t as TFn, checkReasons, 'save') : '']
          .filter(Boolean)
          .join(' ')
      : '';
  return (
    <span className={styles.dictate}>
      {state === 'recording' ? (
        <Button variant="danger" size="sm" onClick={stop} aria-label={t('stopDictation', 'Stop dictation ({{time}})', { time: mmss(seconds) })}>
          <span className={styles.recDot} aria-hidden="true" />
          {t('stopRec', 'Stop')}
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
        {state === 'recording' ? (
          <>
            {/* the running time is for the eyes; a screen reader hears the limit once, not every second */}
            <span aria-hidden="true">{t('recordingOf', 'Recording {{time}} of {{max}}. Speak, then tap Stop.', { time: mmss(seconds), max })}</span>
            <span className={kitStyles.srOnly}>{t('recordingLimitSpoken', 'Recording. Speak, then tap Stop. It stops by itself at {{max}}.', { max })}</span>
          </>
        ) : (
          status[state] ?? idleLine
        )}
      </span>
      {state === 'failed' && canRetry ? (
        <span className={styles.dictateKept}>
          <Button size="sm" variant="secondary" onClick={retry} disabled={disabled} aria-label={t('dictationRetryNamed', 'Try again: send the recording for {{label}} again', { label })}>
            {t('tryAgain', 'Try again')}
          </Button>
          <Button size="sm" variant="ghost" onClick={discard} aria-label={t('dictationDiscardNamed', 'Discard the recording for {{label}}', { label })}>
            {t('discard', 'Discard')}
          </Button>
        </span>
      ) : null}
    </span>
  );
}
