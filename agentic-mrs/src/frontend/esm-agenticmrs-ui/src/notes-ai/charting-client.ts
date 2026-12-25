/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { createContext, useContext } from 'react';
import { useConfig } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import { NOTE_SECTIONS, type ClinicalNote } from '../resources/clinical-note.resource';

/**
 * ai-gateway charting calls (TASK-0023, ADR 0006 amendment "Charting"): POST /v1/transcribe (WAV -> text, local
 * model only) and POST /v1/chart-assist (few words + chart facts -> DRAFT sections + suggested diagnoses).
 * Same-origin under the OpenMRS base; the gateway checks the session. Endpoints/models live only in the gateway config.
 * Nothing here writes to the chart.
 */

export interface ChartFacts {
  conditions?: Array<string>;
  medications?: Array<string>;
  allergies?: Array<string>;
  vitals?: Array<string>;
  labs?: Array<string>;
  lastNote?: string;
  patient?: { age?: number; sex?: 'male' | 'female' | 'other' | 'unknown' };
}

export interface SuggestedDiagnosis {
  name: string;
  /** Already an active condition on the chart (shown, not offered). */
  existing?: boolean;
}

export interface ChartDraft {
  source: 'llm' | 'off' | 'unavailable';
  provider: string | null;
  model: string | null;
  sections: ClinicalNote | null;
  suggestedDiagnoses: Array<SuggestedDiagnosis>;
  /** How many sentences the gateway's grounding check removed (named a medicine or value not in the chart/words). */
  dropped: number;
}

/**
 * BUG-0395 follow-up: what /v1/transcribe answers since the dedicated ASR + deterministic guard
 * (`{text, engine, check, checkReasons, refused, reason}`). `refused` = the gateway would not trust the words (it sends
 * empty text); `check` = the words are shown but must be re-read (numbers, low confidence, an unverified engine).
 */
export interface Transcript {
  text: string;
  engine: string | null;
  check: boolean;
  /** Known values: `numbers`, `low_confidence`, `unverified` (others are kept and worded generically). */
  checkReasons: Array<string>;
  refused: boolean;
  reason: string | null;
}

export interface ChartingClient {
  /** A plain string (older gateways, tests) or the full transcript body; read it with `asTranscript`. */
  transcribe(wav: Blob, signal?: AbortSignal): Promise<string | Transcript>;
  chartAssist(words: string, facts: ChartFacts, signal?: AbortSignal): Promise<ChartDraft>;
}

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

/** Validate a /v1/transcribe body. A refused transcript never carries text (whatever the body says). */
export function parseTranscript(raw: unknown): Transcript {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const refused = r.refused === true;
  const reasons = Array.isArray(r.checkReasons)
    ? r.checkReasons.filter((x): x is string => typeof x === 'string' && /^[a-z_]{1,40}$/.test(x)).slice(0, 5)
    : [];
  return {
    text: refused ? '' : str(r.text, 4000).trim(),
    engine: str(r.engine, 40) || null,
    check: !refused && (r.check === true || reasons.length > 0),
    checkReasons: refused ? [] : reasons,
    refused,
    reason: refused ? str(r.reason, 40) || null : null,
  };
}

/** A transcribe result (string from an older client, or the parsed body) as a Transcript. */
export function asTranscript(v: string | Transcript | null | undefined): Transcript {
  if (typeof v === 'string' || v == null) {
    return { text: str(v, 4000).trim(), engine: null, check: false, checkReasons: [], refused: false, reason: null };
  }
  return parseTranscript(v);
}

/** Validate a /v1/chart-assist body. */
export function parseChartDraft(raw: unknown): ChartDraft {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const source = r.source === 'llm' || r.source === 'off' ? r.source : 'unavailable';
  let sections: ClinicalNote | null = null;
  if (source === 'llm' && r.sections && typeof r.sections === 'object') {
    const s = r.sections as Record<string, unknown>;
    sections = {};
    for (const k of NOTE_SECTIONS) {
      const v = str(s[k], 2000).trim();
      if (v) {
        sections[k] = v;
      }
    }
  }
  const dx = Array.isArray(r.suggestedDiagnoses) ? r.suggestedDiagnoses : [];
  return {
    source: sections && Object.keys(sections).length ? source : source === 'llm' ? 'unavailable' : source,
    provider: str(r.provider, 40) || null,
    model: str(r.model, 80) || null,
    sections: sections && Object.keys(sections).length ? sections : null,
    suggestedDiagnoses: dx
      .map((d) => ({ name: str((d as { name?: unknown })?.name, 120).trim(), existing: (d as { existing?: unknown })?.existing === true }))
      .filter((d) => d.name)
      .slice(0, 3)
      .map((d) => (d.existing ? d : { name: d.name })),
    dropped: Array.isArray(r.dropped) ? r.dropped.length : 0,
  };
}

function withTimeout(ms: number, outer?: AbortSignal) {
  const ctl = new AbortController();
  const id = setTimeout(() => ctl.abort(), ms);
  const onAbort = () => ctl.abort();
  outer?.addEventListener('abort', onAbort);
  return { signal: ctl.signal, done: () => (clearTimeout(id), outer?.removeEventListener('abort', onAbort)) };
}

export function gatewayChartingClient(baseUrl: string, timeoutMs = 70000): ChartingClient {
  const base = baseUrl.replace(/\/+$/, '');
  return {
    // SEC[P2|PHI-IN-TRANSIT|SEC-0473]: dictation audio (PHI) goes phone -> O3 gateway -> ai-gateway over the plain-HTTP dev setup (SEC-0003); the mic also needs a secure context, so on a LAN IP over http the browser hides it — TLS required before real use
    async transcribe(wav, signal) {
      const t = withTimeout(timeoutMs, signal);
      try {
        const res = await openmrsFetch<unknown>(`${base}/transcribe`, {
          method: 'POST',
          headers: { 'Content-Type': 'audio/wav' },
          body: wav as unknown as string, // a Blob is sent as-is (openmrsFetch only stringifies plain objects)
          signal: t.signal,
        });
        return parseTranscript(res.data);
      } finally {
        t.done();
      }
    },
    // SEC[P2|PHI-IN-TRANSIT|SEC-0474]: chart facts (conditions, medicines, allergies, vitals, flagged labs, last note summary) are sent to ai-gateway for the draft; with engine claude-code they reach a cloud model (SEC-0470) — synthetic data only in dev
    async chartAssist(words, facts, signal) {
      const t = withTimeout(timeoutMs, signal);
      try {
        const res = await openmrsFetch(`${base}/chart-assist`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: { words, context: facts },
          signal: t.signal,
        });
        return parseChartDraft(res.data);
      } finally {
        t.done();
      }
    },
  };
}

/** Tests and the design gallery inject a fake client; screens use the gateway from config. */
export const ChartingClientContext = createContext<ChartingClient | null>(null);

export function useChartingClient(): ChartingClient {
  const injected = useContext(ChartingClientContext);
  const config = useConfig<AgenticConfig>();
  return injected ?? gatewayChartingClient(config.assistant?.baseUrl ?? '/agenticmrs-ai/v1');
}
