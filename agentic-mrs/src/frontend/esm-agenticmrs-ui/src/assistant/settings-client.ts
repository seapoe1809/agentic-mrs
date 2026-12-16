/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { openmrsFetch } from '../utils/server-text';

/**
 * Typed client for ai-gateway GET/PUT /v1/settings (TASK-0019, ADR 0006 "Engine switch"): which engine answers the
 * assistant. The gateway checks the OpenMRS session (GET: any user; PUT: System Developer only) and owns every
 * endpoint and model name; the phone only sends an engine id.
 */
export type EngineId = 'medgemma' | 'claude-code' | 'auto';
export const ENGINE_IDS: ReadonlyArray<EngineId> = ['medgemma', 'claude-code', 'auto'];
export type EngineStatus = 'ready' | 'model_missing' | 'unreachable' | 'not_installed' | 'disabled' | 'unknown';
const STATUSES: ReadonlyArray<EngineStatus> = ['ready', 'model_missing', 'unreachable', 'not_installed', 'disabled'];

export interface EngineHealth {
  id: Exclude<EngineId, 'auto'>;
  model: string | null;
  local: boolean;
  devOnly: boolean;
  status: EngineStatus;
  latencyMs?: number;
  /** Outcome of the last real assistant call through this engine (since the gateway started). */
  lastCall?: { ok: boolean; reason?: string; latencyMs?: number; at?: string };
}

export interface EngineSettings {
  engine: EngineId;
  default: EngineId;
  saved: boolean;
  updatedAt: string | null;
  canEdit: boolean;
  assistantEnabled: boolean;
  mode: string;
  /** Engines tried in order for the current choice, then the rules parser: e.g. ['claude-code', 'medgemma', 'rules']. */
  order: Array<string>;
  available: Partial<Record<EngineId, boolean>>;
  engines: Array<EngineHealth>;
}

const engineId = (v: unknown): EngineId | undefined => ENGINE_IDS.find((e) => e === v);
const short = (v: unknown, max = 80): string | null => (typeof v === 'string' && v.length <= max ? v : null);
const ms = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined;

/** Validate a /v1/settings body. Throws when it is not the contract. */
export function parseEngineSettings(raw: unknown): EngineSettings {
  if (!raw || typeof raw !== 'object') {
    throw new Error('settings: not an object');
  }
  const r = raw as Record<string, unknown>;
  const engine = engineId(r.engine);
  if (!engine) {
    throw new Error('settings: unknown engine');
  }
  const available: Partial<Record<EngineId, boolean>> = {};
  for (const c of Array.isArray(r.choices) ? r.choices : []) {
    const id = engineId((c as { id?: unknown })?.id);
    if (id) {
      available[id] = (c as { available?: unknown }).available === true;
    }
  }
  const engines: Array<EngineHealth> = [];
  for (const e of Array.isArray(r.engines) ? r.engines : []) {
    const x = (e ?? {}) as Record<string, unknown>;
    const id = engineId(x.id);
    if (!id || id === 'auto' || engines.some((y) => y.id === id)) {
      continue;
    }
    const last = x.lastCall && typeof x.lastCall === 'object' ? (x.lastCall as Record<string, unknown>) : null;
    engines.push({
      id,
      model: short(x.model),
      local: x.local === true,
      devOnly: x.devOnly === true,
      status: STATUSES.find((s) => s === x.status) ?? 'unknown',
      ...(ms(x.latencyMs) !== undefined ? { latencyMs: ms(x.latencyMs) } : {}),
      ...(last
        ? {
            lastCall: {
              ok: last.ok === true,
              reason: short(last.reason, 30) ?? undefined,
              latencyMs: ms(last.latencyMs),
              at: short(last.at, 40) ?? undefined,
            },
          }
        : {}),
    });
  }
  return {
    engine,
    default: engineId(r.default) ?? 'auto',
    saved: r.saved === true,
    updatedAt: short(r.updatedAt, 40),
    canEdit: r.canEdit === true,
    assistantEnabled: r.assistantEnabled !== false,
    mode: short(r.mode, 20) ?? 'unknown',
    order: (Array.isArray(r.order) ? r.order : []).filter((o): o is string => typeof o === 'string' && o.length <= 20),
    available,
    engines,
  };
}

export interface EngineSettingsClient {
  get(refresh?: boolean, signal?: AbortSignal): Promise<EngineSettings>;
  set(engine: EngineId, signal?: AbortSignal): Promise<EngineSettings>;
}

/** Error with the gateway's HTTP status (403 = not allowed, 409 = engine not available here). */
export class SettingsError extends Error {
  constructor(public status: number) {
    super(`settings: ${status}`);
  }
}

const statusOf = (e: unknown): number => {
  const s = (e as { response?: { status?: unknown } })?.response?.status;
  return typeof s === 'number' ? s : 0;
};

export function engineSettingsClient(baseUrl: string): EngineSettingsClient {
  const base = baseUrl.replace(/\/+$/, '');
  return {
    async get(refresh, signal) {
      try {
        const res = await openmrsFetch(`${base}/settings${refresh ? '?refresh=1' : ''}`, { signal });
        return parseEngineSettings(res.data);
      } catch (e) {
        throw e instanceof SettingsError ? e : new SettingsError(statusOf(e));
      }
    },
    // SEC[P2|AUTHZ|SEC-0241]: the radio group is read-only unless the gateway says canEdit; the gateway enforces it again (SEC-0240) — UI gating is convenience, not a control
    async set(engine, signal) {
      try {
        const res = await openmrsFetch(`${base}/settings`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: { engine },
          signal,
        });
        return parseEngineSettings(res.data);
      } catch (e) {
        throw new SettingsError(statusOf(e));
      }
    },
  };
}

/** Dev mock / design gallery: an in-memory gateway with both engines reachable. */
export function mockEngineSettingsClient(initial: Partial<EngineSettings> = {}): EngineSettingsClient {
  let state: EngineSettings = {
    engine: 'auto',
    default: 'auto',
    saved: false,
    updatedAt: null,
    canEdit: true,
    assistantEnabled: true,
    mode: 'cloud',
    order: ['claude-code', 'medgemma', 'rules'],
    available: { medgemma: true, 'claude-code': true, auto: true },
    engines: [
      { id: 'medgemma', model: 'medgemma2:latest', local: true, devOnly: false, status: 'ready', latencyMs: 4 },
      { id: 'claude-code', model: 'claude-code', local: false, devOnly: true, status: 'ready', latencyMs: 12 },
    ],
    ...initial,
  };
  const orderFor = (e: EngineId) => (e === 'medgemma' ? ['medgemma', 'rules'] : ['claude-code', 'medgemma', 'rules']);
  return {
    async get() {
      return state;
    },
    async set(engine) {
      if (!state.canEdit) {
        throw new SettingsError(403);
      }
      state = { ...state, engine, saved: true, order: orderFor(engine) };
      return state;
    },
  };
}
