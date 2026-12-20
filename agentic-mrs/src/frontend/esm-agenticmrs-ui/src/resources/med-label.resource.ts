/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import useSWR from 'swr';
import { openmrsFetch } from '../utils/server-text';
import { httpStatus } from '../utils/errors';
import { requestSignIn } from '../utils/reauth';

// TASK-0075 (contract med-label.v1, ai-gateway): "Check the label" in the dose confirm sheet. The phone sends the
// photo (raw image/jpeg, <= 1600 px, EXIF stripped, <= 1 MB) to the ai-gateway ONLY; the model READS the label and
// returns text fields plus a signed token of them. There is no match field: the episodes module compares that text with the order on save
// (deterministic, MarLabelCheck) and stores match / mismatch / unreadable / not_done. CLAUDE.md rule 3: the AI never
// decides, never records, never blocks on its own.
//   GET  {gateway}/status     features.medLabel = on AND this user may use it (else no camera step: "not_done")
//   POST {gateway}/med-label?order=<order uuid>&patient=<patient uuid>  body = the JPEG bytes, Content-Type image/jpeg
//        (multipart is refused: CSRF). The gateway signs order + patient into the token (v2, SEC-1563); the module
//        counts the check only for that order and patient (else not_done + warning LABEL_TOKEN_CONTEXT). A context
//        that is not uuid-shaped = 400 {"error": "invalid_context"}.
// SEC[P2|PHI-IN-TRANSIT|SEC-1560]: the label photo (medicine label and, when it fits, the patient's wristband: name and ID) leaves the phone for the ai-gateway over the same plain-HTTP dev origin as the assistant (SEC-0003, SEC-0130); with the dev engine claude-code it reaches a cloud model (SEC-1540, synthetic photos only). The phone keeps no copy (no preview, no storage) but the camera app may keep the original in the gallery. Needs TLS, the PHI image review (TASK-0075 security) and a "do not save to gallery" capture path (Capacitor camera) before real patients (owner: security + setup)

export const LABEL_MAX_PX = 1600;
/** The gateway's `max_bytes` (decoded image). */
export const LABEL_MAX_BYTES = 1_048_576;
/** Cloud engine timeout is 45 s at the gateway; give the reply a little longer. */
export const LABEL_TIMEOUT_MS = 50_000;

export interface LabelFields {
  drug_name?: string | null;
  generic_name?: string | null;
  /** One strength as `{value, unit}`; a combination product as the printed text ("500 mg / 125 mg"). */
  strength?: { value?: number | null; unit?: string | null } | string | null;
  form?: string | null;
  route?: string | null;
  patient_name?: string | null;
  patient_identifier?: string | null;
  expiry?: string | null;
  /** The printed expiry when the gateway could not parse it (shown, never compared or sent). */
  expiry_text?: string | null;
}

export interface MedLabelReply {
  contract?: string;
  legible: boolean;
  reason?: string | null;
  label: LabelFields | null;
  confidence?: Record<string, number> | null;
  engine?: string | null;
  provider?: string | null;
  model?: string | null;
  /** false = the dev cloud engine (synthetic labels only). */
  local?: boolean;
  latencyMs?: number;
  /** Signed extraction (base64url payload + "." + HMAC); the only thing the dose save sends. */
  token?: string | null;
}

export const medLabelBase = (baseUrl: string | undefined) => (baseUrl || '/agenticmrs-ai/v1').replace(/\/+$/, '');

/**
 * Is "Check the label" offered to this user? One GET /status per tab (SWR key of its own; the assistant reads the same
 * path for its own fields). 'checking' while asking; 'off' on any failure (an unreachable gateway = no camera step,
 * the dose is recorded with label check "not_done").
 */
export function useMedLabelFeature(baseUrl: string | undefined, enabled: boolean): 'checking' | 'on' | 'off' {
  const base = medLabelBase(baseUrl);
  const { data, error } = useSWR<boolean, unknown>(enabled ? ['medlabel-status', base] : null, () =>
    openmrsFetch<{ features?: { medLabel?: unknown } }>(`${base}/status`).then((r) => r?.data?.features?.medLabel === true),
  { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  if (!enabled || error) {
    return 'off';
  }
  return data === undefined ? 'checking' : data ? 'on' : 'off';
}

/** The dose a label photo is taken for (TASK-0075 "Token bound to order + patient"). One photo = one dose. */
export interface LabelContext {
  /** The dose's drug order uuid. */
  order: string;
  /** The patient uuid. */
  patient: string;
}

/** The gateway's uuid shape for the context (anything else = 400 invalid_context; checked here first, never sent). */
const UUID_LIKE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
export const labelContextValid = (ctx: LabelContext | undefined | null): ctx is LabelContext =>
  Boolean(ctx && UUID_LIKE.test(ctx.order ?? '') && UUID_LIKE.test(ctx.patient ?? ''));

/** POST URL with the dose context as query parameters (URL-encoded). */
export const medLabelUrl = (baseUrl: string | undefined, ctx: LabelContext) =>
  `${medLabelBase(baseUrl)}/med-label?order=${encodeURIComponent(ctx.order)}&patient=${encodeURIComponent(ctx.patient)}`;

/** Is a token taken for `bound` still the token of the dose in `now` (same order AND same patient)? */
export const sameLabelContext = (bound: LabelContext | undefined | null, now: LabelContext | undefined | null) =>
  Boolean(bound && now && bound.order === now.order && bound.patient === now.patient);

export type ReadLabelOutcome =
  | { kind: 'read'; reply: MedLabelReply }
  /**
   * The check cannot run now (feature off, no privilege, gateway down, timeout): "Check the label yourself".
   * `invalidContext`: the gateway refused the dose context (400 invalid_context): "Couldn't check the label. Try again."
   */
  | { kind: 'unavailable'; why: 'off' | 'forbidden' | 'tooLarge' | 'invalidImage' | 'invalidContext' | 'noAnswer' | 'signIn' };

const gatewayError = (e: unknown): string | undefined => {
  const body = (e as { responseBody?: unknown } | undefined)?.responseBody;
  const err = body && typeof body === 'object' ? (body as { error?: unknown }).error : undefined;
  return typeof err === 'string' ? err : undefined;
};

function mapReply(raw: unknown): MedLabelReply {
  const r = (raw ?? {}) as Partial<MedLabelReply>;
  const legible = r.legible === true && Boolean(r.label);
  return {
    contract: r.contract,
    legible,
    reason: r.reason ?? null,
    label: legible ? (r.label as LabelFields) : null,
    confidence: r.confidence && typeof r.confidence === 'object' ? r.confidence : null,
    engine: typeof r.engine === 'string' ? r.engine : null,
    provider: typeof r.provider === 'string' ? r.provider : null,
    model: typeof r.model === 'string' ? r.model : null,
    local: r.local !== false,
    latencyMs: typeof r.latencyMs === 'number' ? r.latencyMs : undefined,
    token: typeof r.token === 'string' && r.token ? r.token : null,
  };
}

/**
 * POST the prepared photo once, for one dose (`ctx`). Never retried by itself (a retake is a new user tap). A context
 * that is not uuid-shaped is not sent (same answer as the gateway's 400 invalid_context).
 */
export async function readLabel(baseUrl: string | undefined, photo: Blob, ctx: LabelContext, outer?: AbortSignal): Promise<ReadLabelOutcome> {
  if (!labelContextValid(ctx)) {
    return { kind: 'unavailable', why: 'invalidContext' };
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), LABEL_TIMEOUT_MS);
  const onAbort = () => ctl.abort();
  outer?.addEventListener('abort', onAbort);
  try {
    const res = await openmrsFetch(medLabelUrl(baseUrl, ctx), {
      method: 'POST',
      headers: { 'Content-Type': 'image/jpeg' },
      // raw bytes (the contract's preferred body); openmrsFetch passes a Blob through untouched
      body: photo as unknown as string,
      signal: ctl.signal,
    });
    return { kind: 'read', reply: mapReply(res?.data) };
  } catch (e) {
    const s = httpStatus(e);
    if (s === 401) {
      requestSignIn();
      return { kind: 'unavailable', why: 'signIn' };
    }
    if (s === 400 && gatewayError(e) === 'invalid_context') {
      return { kind: 'unavailable', why: 'invalidContext' };
    }
    return {
      kind: 'unavailable',
      why: s === 403 ? 'forbidden' : s === 503 ? 'off' : s === 413 ? 'tooLarge' : s === 400 || s === 415 ? 'invalidImage' : 'noAnswer',
    };
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', onAbort);
  }
}

/** The signed extraction token is valid for 5 minutes at the module (SEC-REVIEW-2026-12-20b); retake after that. */
export const LABEL_TOKEN_TTL_MS = 5 * 60_000;
/** Ask for a retake a little before the server's limit (the save itself takes a moment). */
export const LABEL_TOKEN_MARGIN_MS = 20_000;

/**
 * obs 118 value (TASK-0075 "Signed extraction token", module 1.7.1): ONLY `{"token": "<token>"}`. The module verifies
 * the gateway's HMAC, the user, the age (5 min) and a one-use nonce, and takes the label fields, engine and model from
 * the verified payload alone; the loose fields shown on the phone are never sent (nor `expiry_text`). No token = nothing
 * sent (the module stores "not_done"). One photo = one dose: the caller drops the token when the sheet closes, and
 * when the sheet's order or patient differs from the context the token was taken for (`sameLabelContext`).
 */
export function labelCheckJson(reply: MedLabelReply): string | undefined {
  const tok = typeof reply.token === 'string' ? reply.token.trim() : '';
  return tok ? JSON.stringify({ token: tok }) : undefined;
}

/** Is a token read at `readAt` still usable for a save now? */
export const labelTokenFresh = (readAt: number, now = Date.now()) => now - readAt < LABEL_TOKEN_TTL_MS - LABEL_TOKEN_MARGIN_MS;

/**
 * The label strength for display: printed text as-is ("500 mg / 125 mg", combination products), an object as
 * "value unit" ("500 mg"); '' only when there is neither a value nor a unit (the row is then hidden).
 */
export function strengthText(s: LabelFields['strength']): string {
  if (typeof s === 'string') {
    return s.replace(/\s+/g, ' ').trim();
  }
  if (!s || typeof s !== 'object') {
    return '';
  }
  const { value, unit } = s as { value?: unknown; unit?: unknown };
  const v =
    typeof value === 'number' && Number.isFinite(value)
      ? String(Number.isInteger(value) ? value : Math.round(value * 1000) / 1000)
      : typeof value === 'string'
        ? value.trim()
        : '';
  const u = typeof unit === 'string' ? unit.trim() : '';
  return [v, u].filter(Boolean).join(' ');
}
