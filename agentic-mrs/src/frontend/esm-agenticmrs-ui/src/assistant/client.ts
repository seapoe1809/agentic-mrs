/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { createContext, useContext } from 'react';
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import { mapPatientLite, type PersonLite } from '../resources/today.resource';
import { type AssistRequest, type AssistResponse, type AssistStatus, parseAssistResponse } from './contract';
import { rulesAssist } from './local-rules';

/**
 * Typed client for ai-gateway v1 (ADR 0006) plus the on-phone mock. The gateway is same-origin under the
 * OpenMRS base and checks the OpenMRS session itself; this module adds no credentials of its own.
 */
export interface AssistantClient {
  kind: 'gateway' | 'mock';
  status(signal?: AbortSignal): Promise<AssistStatus>;
  assist(req: AssistRequest, signal?: AbortSignal): Promise<AssistResponse>;
}

function withTimeout(ms: number, outer?: AbortSignal): { signal: AbortSignal; done: () => void } {
  const ctl = new AbortController();
  const id = setTimeout(() => ctl.abort(), ms);
  const onAbort = () => ctl.abort();
  outer?.addEventListener('abort', onAbort);
  return {
    signal: ctl.signal,
    done: () => {
      clearTimeout(id);
      outer?.removeEventListener('abort', onAbort);
    },
  };
}

export function gatewayClient(baseUrl: string, timeoutMs = 35000): AssistantClient {
  const base = baseUrl.replace(/\/+$/, '');
  return {
    kind: 'gateway',
    async status(signal) {
      const t = withTimeout(Math.min(timeoutMs, 8000), signal);
      try {
        const res = await openmrsFetch<AssistStatus>(`${base}/status`, { signal: t.signal });
        const d = res.data;
        return {
          mode: String(d?.mode ?? 'unknown'),
          provider: d?.provider ?? null,
          model: d?.model ?? null,
          features: { assistant: Boolean(d?.features?.assistant) },
        };
      } finally {
        t.done();
      }
    },
    // SEC[P2|PHI-IN-TRANSIT|SEC-0130]: the typed message (may name a patient or contain clinical values) and the current patient uuid go to ai-gateway; it is same-origin over the O3 gateway, so it inherits the plain-HTTP dev setup (SEC-0003) — needs TLS and a documented data-flow review before any real PHI
    async assist(req, signal) {
      const t = withTimeout(timeoutMs, signal);
      try {
        const res = await openmrsFetch(`${base}/assist`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // TASK-0037: in a chart, the chart summary + locked (the gateway answers look-ups and locks the plan server-side)
          body: {
            message: req.message,
            context: {
              screen: req.context.screen,
              ...(req.context.patientUuid ? { patientUuid: req.context.patientUuid } : {}),
              ...(req.context.patientUuid && req.context.chart ? { chart: req.context.chart, locked: true } : {}),
            },
          },
          signal: t.signal,
        });
        return parseAssistResponse(res.data);
      } finally {
        t.done();
      }
    },
  };
}

/** Dev mock / gallery: the on-phone rules parser, answered after a short delay so "thinking" is visible. */
export function mockClient(delayMs = 350): AssistantClient {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  return {
    kind: 'mock',
    async status() {
      return { mode: 'mock', provider: null, model: null, features: { assistant: true } };
    },
    async assist(req) {
      await wait(delayMs);
      return rulesAssist(req.message, req.context);
    },
  };
}

/** Patient lookup for open_patient: the same REST search the Patients screen uses (read-only). */
export type PatientSearchFn = (query: string, signal?: AbortSignal) => Promise<Array<PersonLite>>;

export const restPatientSearch: PatientSearchFn = async (query, signal) => {
  const q = encodeURIComponent(query.trim());
  const res = await openmrsFetch<{ results: Array<Parameters<typeof mapPatientLite>[0]> }>(
    `${restBaseUrl}/patient?q=${q}&limit=10&v=custom:(uuid,display,person:(display,gender,age,birthdate),identifiers:(identifier,preferred,voided))`,
    { signal },
  );
  return (res.data?.results ?? []).map(mapPatientLite);
};

export interface AssistantDeps {
  client: AssistantClient | null;
  /** On-phone rules used when the gateway fails (config assistant.fallbackToRules). */
  fallback: AssistantClient | null;
  searchPatients: PatientSearchFn;
}

/** Lets the design gallery and tests inject a mock client and fixture search; screens use the config default. */
export const AssistantDepsContext = createContext<Partial<AssistantDeps> | null>(null);
export const useAssistantDepsOverride = () => useContext(AssistantDepsContext);
