/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import useSWR, { mutate as globalMutate } from 'swr';
import dayjs from 'dayjs';
import { restBaseUrl } from '@openmrs/esm-framework';
import { openmrsFetch } from '../utils/server-text';
import { httpStatus, serverMessage } from '../utils/errors';
import { type SignInReason, requestSignIn } from '../utils/reauth';
import { type SessionUserLike, userHasPrivileges } from '../assistant/privileges';
import { useTrackedSWR } from './use-tracked-swr';
import { type OrderingBlock, type OrderingPrivileges, parseOrderingBlock } from './ordering-status.resource';
import { episodesModuleUrl, versionAtLeast } from './pending-order.resource';

// TASK-0077 (ADR 0019): Credentialing. Settings › Credentialing, for staff administrators only. REST contract in
// harness/board/TASK-0077.md "## REST contract" (episodes module 1.8.0, base /agenticmrs/credentialing). The AI only
// READS a scanned document (ai-gateway /v1/credential-extract, contract credential-extract.v1); the admin edits the
// pre-filled form and presses Save; the module checks everything again (CLAUDE.md rule 3). The server sends no email:
// "Request reference" opens a mailto: link in the user's own mail app.

export const VIEW_CREDENTIALS = 'AgenticMRS: View Credentials';
export const MANAGE_CREDENTIALS = 'AgenticMRS: Manage Credentials';

/**
 * Settings › Credentialing shows only for a session that HAS the privilege (System Developer passes, as userHasAccess).
 * Unlike buttonAllowed, unknown privileges = NO: staff PII is never offered on missing data. Display only; REST is
 * the authority (403).
 */
export function canViewCredentials(user: SessionUserLike | undefined | null): boolean {
  return Boolean(user && Array.isArray(user.privileges)) && userHasPrivileges(user, [VIEW_CREDENTIALS]);
}
/** Add / edit / void / upload / request: Manage (and View). Same strict rule. */
export function canManageCredentials(user: SessionUserLike | undefined | null): boolean {
  return canViewCredentials(user) && userHasPrivileges(user, [MANAGE_CREDENTIALS]);
}

export const credBase = `${restBaseUrl}/agenticmrs/credentialing`;
const enc = encodeURIComponent;

// ---------------------------------------------------------------- types (REST contract)

export type CredStatus = 'active' | 'pending' | 'expired' | 'suspended' | 'revoked';
export type AlertLevelKey = 'expired' | '30' | '60' | '90';
export interface Ref {
  uuid: string;
  display?: string;
}
export interface CredType {
  id: string;
  label: string;
  market?: 'US' | 'IN' | 'ANY';
  numberCheck?: 'none' | 'dea' | 'npi';
  numberRequired?: boolean;
  jurisdiction?: 'required' | 'optional' | 'none';
  expires?: 'required' | 'optional' | 'none';
  schedules?: boolean;
  providerSummary?: 'licence' | 'npi' | null;
}
export interface CredConfig {
  configured: boolean;
  kbStatus?: string;
  types: Array<CredType>;
  statuses: Array<string>;
  verificationMethods: Array<{ id: string; label: string }>;
  deaSchedules: Array<string>;
  applicationKinds: Array<{ id: string; label: string }>;
  applicationStatuses: Array<string>;
  referenceStatuses: Array<string>;
  alerts?: { thresholdsDays?: Array<number>; includeExpired?: boolean };
  documents: { maxBytes: number; mimeTypes: Array<string> };
  recredentialingMonths?: number;
}
export interface Summary {
  licenseNumber?: string | null;
  licenseAuthority?: string | null;
  licenseExpiry?: string | null;
  credentialStatus?: string | null;
  npi?: string | null;
  verifiedOn?: string | null;
}
export interface ProviderRow {
  provider: { uuid: string; display: string; identifier?: string };
  status: CredStatus | null;
  nextDue: { date: string; daysLeft: number; level?: string | null; kind?: string; label?: string } | null;
  alertLevel: AlertLevelKey | null;
  counts?: { credentials?: number; applications?: number; references?: number; documents?: number };
  summary?: Summary;
  /** TASK-0085 (episodes >= 1.9.1): who may order. Absent on older servers. */
  ordering?: OrderingBlock;
}
export interface Credential {
  uuid: string;
  provider?: Ref;
  type: string;
  typeLabel?: string;
  number?: string | null;
  issuingAuthority?: string | null;
  jurisdiction?: string | null;
  issuedOn?: string | null;
  expiresOn?: string | null;
  status: CredStatus;
  effectiveStatus?: CredStatus;
  daysLeft?: number | null;
  alertLevel?: AlertLevelKey | null;
  verifiedOn?: string | null;
  verifiedBy?: Ref | null;
  verificationMethod?: string | null;
  deaSchedules?: Array<string>;
  notes?: string | null;
}
export interface Application {
  uuid: string;
  provider?: Ref;
  kind: string;
  kindLabel?: string;
  organisation?: string | null;
  submittedOn?: string | null;
  status: string;
  decisionOn?: string | null;
  nextDueOn?: string | null;
  daysLeft?: number | null;
  alertLevel?: AlertLevelKey | null;
  notes?: string | null;
}
export interface Extraction {
  engine?: string;
  model?: string;
  fields?: Record<string, unknown>;
  confidence?: Record<string, number>;
  acceptedBy?: Ref | null;
  acceptedOn?: string | null;
  /** episodes >= 1.8.2: sent fields the server did not count as kept (they don't equal the saved record) */
  notKept?: Array<string> | null;
  /** episodes >= 1.8.2: the ai-gateway's sha256 of the file it read (bound to this document), or null */
  sha256?: string | null;
}
export interface CredDocument {
  uuid: string;
  provider?: Ref;
  owner: { kind: 'credential' | 'application' | 'reference' | 'provider'; uuid: string };
  title?: string | null;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256?: string;
  extraction?: Extraction | null;
  dateCreated?: string;
}
export type RefStatus = 'not_requested' | 'requested' | 'received' | 'declined';
export interface Reference {
  uuid: string;
  provider?: Ref;
  refereeName: string;
  refereeRole?: string | null;
  refereeEmail?: string | null;
  refereePhone?: string | null;
  relationship?: string | null;
  requestedOn?: string | null;
  receivedOn?: string | null;
  status: RefStatus;
  notes?: string | null;
  documents?: Array<CredDocument>;
}
export interface ProviderDetail {
  provider: { uuid: string; display: string; identifier?: string };
  summary?: Summary;
  credentials: Array<Credential>;
  applications: Array<Application>;
  references: Array<Reference>;
  documents: Array<CredDocument>;
  /** TASK-0085 (episodes >= 1.9.1): who may order. Absent on older servers. */
  ordering?: OrderingBlock;
}
export interface AlertItem {
  kind: 'credential' | 'application';
  level: AlertLevelKey;
  daysLeft: number;
  dueOn: string;
  provider: { uuid: string; display: string };
  record: { uuid: string; type?: string; kind?: string; label: string; number?: string | null };
}
export interface AlertsReply {
  today?: string;
  thresholdsDays?: Array<number>;
  counts: { expired: number; d30: number; d60: number; d90: number; total: number };
  results: Array<AlertItem>;
}
export interface Warning {
  code: string;
  message?: string;
  field?: string;
}
export interface CheckIssue {
  code: string;
  message?: string;
  field?: string;
}

// ---------------------------------------------------------------- reads

const results = <T>(raw: { results?: Array<T> } | undefined): Array<T> => (Array.isArray(raw?.results) ? raw!.results! : []);

export const configUrl = `${credBase}/config`;
export const providersUrl = `${credBase}/providers`;
/** TASK-0085 (1.9.1): deactivated (retired) providers too, after the active ones. */
export const providersInactiveUrl = `${providersUrl}?includeInactive=true`;
export const providerUrl = (uuid: string) => `${credBase}/provider/${enc(uuid)}`;
export const alertsUrl = (provider?: string) => `${credBase}/alerts${provider ? `?provider=${enc(provider)}` : ''}`;
/** Auth-only file URL (session cookie; `Cache-Control: no-store` from the server). Never a public link. */
export const documentFileUrl = (uuid: string) =>
  `${window.openmrsBase ?? '/openmrs'}${credBase}/document/${enc(uuid)}/file`.replace(/\/{2,}/g, '/');

const mapConfig = (raw: Partial<CredConfig> | undefined): CredConfig => ({
  configured: raw?.configured === true,
  kbStatus: raw?.kbStatus,
  types: Array.isArray(raw?.types) ? raw!.types! : [],
  statuses: raw?.statuses ?? ['active', 'pending', 'expired', 'suspended', 'revoked'],
  verificationMethods: raw?.verificationMethods ?? [],
  deaSchedules: raw?.deaSchedules ?? ['2', '2N', '3', '3N', '4', '5'],
  applicationKinds: raw?.applicationKinds ?? [],
  applicationStatuses: raw?.applicationStatuses ?? ['draft', 'submitted', 'in_review', 'approved', 'denied', 'withdrawn'],
  referenceStatuses: raw?.referenceStatuses ?? ['not_requested', 'requested', 'received', 'declined'],
  alerts: raw?.alerts,
  documents: {
    maxBytes: raw?.documents?.maxBytes ?? DOC_MAX_BYTES,
    mimeTypes: raw?.documents?.mimeTypes?.length ? raw.documents.mimeTypes : [...DOC_MIME_TYPES],
  },
  recredentialingMonths: raw?.recredentialingMonths,
});

/** Every hook takes `enabled`: a session without View Credentials sends nothing (no 403 in the console). */
export function useCredConfig(enabled = true) {
  return useTrackedSWR<Partial<CredConfig>, CredConfig>(enabled ? configUrl : null, mapConfig);
}
const mapRows = (raw: { results?: Array<ProviderRow> } | undefined): Array<ProviderRow> =>
  results(raw).map((r) => {
    const ordering = parseOrderingBlock((r as { ordering?: unknown }).ordering);
    const { ordering: _o, ...rest } = r;
    return ordering ? { ...rest, ordering } : rest;
  });
/** `includeInactive` only on a server that takes it (episodes >= 1.9.1, TASK-0085). */
export function useCredProviders(enabled = true, includeInactive = false) {
  return useTrackedSWR<{ results?: Array<ProviderRow> }, Array<ProviderRow>>(enabled ? (includeInactive ? providersInactiveUrl : providersUrl) : null, mapRows);
}
export function useCredProvider(uuid: string, enabled = true) {
  return useTrackedSWR<ProviderDetail, ProviderDetail>(enabled && uuid ? providerUrl(uuid) : null, (r) => ({
    provider: r?.provider ?? { uuid, display: '' },
    summary: r?.summary,
    credentials: r?.credentials ?? [],
    applications: r?.applications ?? [],
    references: r?.references ?? [],
    documents: r?.documents ?? [],
    ordering: parseOrderingBlock(r?.ordering),
  }));
}
export function useCredAlerts(enabled = true, provider?: string) {
  return useTrackedSWR<AlertsReply, AlertsReply>(enabled ? alertsUrl(provider) : null, (r) => ({
    today: r?.today,
    thresholdsDays: r?.thresholdsDays,
    counts: r?.counts ?? { expired: 0, d30: 0, d60: 0, d90: 0, total: 0 },
    results: sortAlerts(r?.results ?? []),
  }));
}

// ---------------------------------------------------------------- pure helpers

const LEVEL_RANK: Record<AlertLevelKey, number> = { expired: 0, '30': 1, '60': 2, '90': 3 };
/** Expired first, then ≤30, ≤60, ≤90; inside a level the soonest (most overdue) first. The server sorts too. */
export function sortAlerts(list: Array<AlertItem>): Array<AlertItem> {
  return [...list].sort(
    (a, b) => (LEVEL_RANK[a.level] ?? 9) - (LEVEL_RANK[b.level] ?? 9) || a.daysLeft - b.daysLeft || a.provider.display.localeCompare(b.provider.display),
  );
}

/** Which staff-detail section a credential type belongs to. */
export type CredGroup = 'licence' | 'dea' | 'board' | 'other';
export function credGroup(type: CredType | string | undefined): CredGroup {
  const id = typeof type === 'string' ? type : type?.id ?? '';
  const t = typeof type === 'object' ? type : undefined;
  if (id === 'dea' || id === 'state_csr' || t?.numberCheck === 'dea') {
    return 'dea';
  }
  if (id === 'board_certification') {
    return 'board';
  }
  if (t?.providerSummary === 'licence' || /licen[cs]e|registration/.test(id)) {
    return 'licence';
  }
  return 'other';
}

/** The AI's doc_type → a credential type id, only when it is unambiguous (else keep what the admin chose). */
export function typeFromDocType(docType: string | null | undefined, current: string | undefined, types: Array<CredType>): string | undefined {
  const has = (id: string) => types.some((t) => t.id === id);
  switch (docType) {
    case 'dea_registration':
      return has('dea') ? 'dea' : undefined;
    case 'board_certification':
      return has('board_certification') ? 'board_certification' : undefined;
    case 'insurance':
      return has('malpractice_insurance') ? 'malpractice_insurance' : undefined;
    case 'other':
      return has('other') ? 'other' : undefined;
    case 'licence':
      // several licence types: the AI can't tell which one; keep the admin's choice when it is a licence
      return current && credGroup(types.find((t) => t.id === current) ?? current) === 'licence' ? current : undefined;
    default:
      return undefined;
  }
}

export const DOC_MAX_BYTES = 10_485_760;
export const DOC_MIME_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const;
const MIME_BY_EXT: Record<string, string> = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' };

/** The browser's type, made standard (empty / image/jpg from some phones → from the file name). */
export function docMime(file: { name?: string; type?: string }): string {
  const ty = (file.type ?? '').toLowerCase();
  if (ty === 'image/jpg' || ty === 'image/pjpeg') {
    return 'image/jpeg';
  }
  if (ty) {
    return ty;
  }
  const ext = (file.name ?? '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
  return MIME_BY_EXT[ext] ?? '';
}

export type DocProblem = 'empty' | 'type' | 'size';
/** Client refusal before any upload (the server re-checks by magic bytes). */
export function checkDocumentFile(
  file: { name?: string; type?: string; size: number } | null | undefined,
  rules: { maxBytes: number; mimeTypes: ReadonlyArray<string> } = { maxBytes: DOC_MAX_BYTES, mimeTypes: DOC_MIME_TYPES },
): DocProblem | null {
  if (!file || file.size <= 0) {
    return 'empty';
  }
  if (!rules.mimeTypes.includes(docMime(file))) {
    return 'type';
  }
  return file.size > rules.maxBytes ? 'size' : null;
}

/**
 * RFC 6068 mailto: the address with its "@" kept, subject and body percent-encoded, line breaks as CRLF (%0D%0A).
 * Built on the phone from the server's to / subject / body (the server's template, the KB `reference_request`).
 */
export function buildMailto(to: string, subject: string, body: string): string {
  const addr = enc(to.trim()).replace(/%40/g, '@');
  const crlf = (s: string) => s.replace(/\r\n|\r|\n/g, '\r\n');
  return `mailto:${addr}?subject=${enc(crlf(subject))}&body=${enc(crlf(body))}`;
}

export const todayIso = (now: Date = new Date()) => dayjs(now).format('YYYY-MM-DD');

export const formatBytes = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);

/** Field a server check code belongs to (to show it under that field as well as in the list). */
export const CODE_FIELD: Record<string, string> = {
  numberRequired: 'number',
  deaFormat: 'number',
  deaCheckDigit: 'number',
  npiFormat: 'number',
  npiCheckDigit: 'number',
  deaNameInitial: 'number',
  expiryRequired: 'expiresOn',
  expiryBeforeIssue: 'expiresOn',
  expired: 'expiresOn',
  issuedInFuture: 'issuedOn',
  verifiedInFuture: 'verifiedOn',
  schedulesNotAllowed: 'deaSchedules',
  schedulesRequired: 'deaSchedules',
  unknownSchedule: 'deaSchedules',
  decisionBeforeSubmit: 'decisionOn',
  badEmail: 'refereeEmail',
  noRefereeEmail: 'refereeEmail',
  receivedBeforeRequested: 'receivedOn',
};

/** TASK-0088: the add-staff checks name their field first ("givenName is required", "phone: 3 to 30 …"). */
const STAFF_FIELDS = ['givenName', 'middleName', 'familyName', 'identifier', 'persona', 'username', 'email', 'phone', 'birthdate', 'gender', 'category', 'providerRole'];
const staffField = (message: string | undefined): string | undefined => {
  const first = (message ?? '').match(/^([A-Za-z]+)\b/)?.[1];
  return first && STAFF_FIELDS.includes(first) ? first : undefined;
};

const PREFIX = 'agenticmrs.credentialing.';
export const shortCode = (code: string | undefined) => (code ?? '').replace(PREFIX, '');

/** TASK-0088: extra parts of an Add staff member refusal (`error.duplicates`, `error.suggestion`). */
export interface StaffDuplicate {
  provider: { uuid: string; display: string; identifier?: string };
  birthdate?: string | null;
  active?: boolean;
}
export interface CredErrorDetail {
  suggestion?: string;
  duplicates?: Array<StaffDuplicate>;
}

/** A refused write, with every failed check (REST 400 globalErrors), or the reason it could not run. */
export class CredError extends Error {
  constructor(
    public kind: 'invalid' | 'forbidden' | 'notFound' | 'signIn' | 'tooLarge' | 'failed',
    public issues: Array<CheckIssue> = [],
    public status?: number,
    public detail?: CredErrorDetail,
  ) {
    super(kind);
  }
}

function toCredError(e: unknown, why: SignInReason = 'save'): CredError {
  if (e instanceof CredError) {
    return e;
  }
  const s = httpStatus(e);
  if (s === 401) {
    // BUG-0385: an upload refused with 401 is known not stored; its sheet and toast say "pick the file again"
    requestSignIn(why);
    return new CredError('signIn', why === 'upload' ? [{ code: 'uploadSignIn' }] : [], s);
  }
  if (s === 403) {
    return new CredError('forbidden', [], s);
  }
  if (s === 404) {
    return new CredError('notFound', [], s);
  }
  if (s === 413) {
    return new CredError('tooLarge', [{ code: 'fileTooLarge' }], s);
  }
  if (s === 400) {
    const body = (e as { responseBody?: { error?: { code?: string; message?: string; globalErrors?: Array<{ code?: string; message?: string }> } } })?.responseBody?.error;
    const issues: Array<CheckIssue> = (body?.globalErrors ?? []).map((g) => ({ code: shortCode(g.code), message: g.message, field: CODE_FIELD[shortCode(g.code)] ?? staffField(g.message) }));
    if (!issues.length) {
      issues.push({ code: shortCode(body?.code) || 'invalid', message: serverMessage(e) });
    }
    // TASK-0088: Add staff member refusals carry the matches / a free username next to the codes
    const raw = body as { suggestion?: unknown; duplicates?: unknown } | undefined;
    const detail: CredErrorDetail = {};
    if (typeof raw?.suggestion === 'string' && raw.suggestion) {
      detail.suggestion = raw.suggestion;
    }
    if (Array.isArray(raw?.duplicates)) {
      detail.duplicates = (raw!.duplicates as Array<StaffDuplicate>).filter((d) => d && d.provider && typeof d.provider.uuid === 'string');
    }
    return new CredError('invalid', issues, s, detail.suggestion || detail.duplicates ? detail : undefined);
  }
  return new CredError('failed', [], s);
}

async function call<T>(url: string, init: Parameters<typeof openmrsFetch>[1], why?: SignInReason): Promise<T> {
  try {
    const res = await openmrsFetch<T>(url, init);
    return res?.data as T;
  } catch (e) {
    throw toCredError(e, why);
  }
}
const post = <T>(url: string, body: unknown) => call<T>(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body as string });

// ---------------------------------------------------------------- writes (each from one human tap)

export type CredentialBody = Partial<Omit<Credential, 'provider' | 'typeLabel' | 'effectiveStatus' | 'daysLeft' | 'alertLevel' | 'verifiedBy'>> & { provider?: string };
export type ApplicationBody = Partial<Omit<Application, 'provider' | 'kindLabel' | 'daysLeft' | 'alertLevel'>> & { provider?: string };
export type ReferenceBody = Partial<Omit<Reference, 'provider' | 'documents'>> & { provider?: string };

/** POST /credential/check: saves nothing. */
export function checkCredential(body: CredentialBody & { holderName?: string }) {
  return post<{ errors?: Array<CheckIssue>; warnings?: Array<Warning> }>(`${credBase}/credential/check`, body).then((r) => ({
    errors: (r?.errors ?? []).map((x) => ({ ...x, code: shortCode(x.code), field: x.field ?? CODE_FIELD[shortCode(x.code)] })),
    warnings: (r?.warnings ?? []).map((x) => ({ ...x, code: shortCode(x.code), field: x.field ?? CODE_FIELD[shortCode(x.code)] })),
  }));
}
/** Create (uuid = client v4, retry-safe) or partial update of an existing record. */
export function saveCredential(body: CredentialBody, existing?: string) {
  return post<Credential & { warnings?: Array<Warning> }>(existing ? `${credBase}/credential/${enc(existing)}` : `${credBase}/credential`, body);
}
export function saveApplication(body: ApplicationBody, existing?: string) {
  return post<Application & { warnings?: Array<Warning> }>(existing ? `${credBase}/application/${enc(existing)}` : `${credBase}/application`, body);
}
export function saveReference(body: ReferenceBody, existing?: string) {
  return post<Reference & { warnings?: Array<Warning> }>(existing ? `${credBase}/reference/${enc(existing)}` : `${credBase}/reference`, body);
}
export type VoidKind = 'credential' | 'application' | 'reference' | 'document';
export function voidRecord(kind: VoidKind, uuid: string, reason: string) {
  return call<unknown>(`${credBase}/${kind}/${enc(uuid)}?reason=${enc(reason.trim())}`, { method: 'DELETE' });
}

export interface MailtoReply {
  href?: string;
  to?: string;
  subject?: string;
  body?: string;
  replyTo?: string | null;
  replyToMissing?: boolean;
}
/** GET /reference/{uuid}/mailto (Manage). Saves nothing. Returns the href the phone opens (RFC 6068, rebuilt here). */
export async function getMailto(uuid: string): Promise<MailtoReply & { href: string }> {
  const r = await call<MailtoReply>(`${credBase}/reference/${enc(uuid)}/mailto`, { method: 'GET' });
  const href = r?.to && typeof r.subject === 'string' && typeof r.body === 'string' ? buildMailto(r.to, r.subject, r.body) : r?.href ?? '';
  if (!/^mailto:/i.test(href)) {
    throw new CredError('invalid', [{ code: 'noRefereeEmail' }]);
  }
  return { ...r, href };
}
/** Only after the user said "Yes, I sent it". */
export function markRequested(uuid: string, sentOn: string = todayIso()) {
  return post<Reference>(`${credBase}/reference/${enc(uuid)}/requested`, { sentOn });
}

/** POST /document (multipart). `owner` = at most one of credential / application / reference. */
export function uploadDocument(args: { provider: string; file: Blob & { name?: string }; owner?: { kind: 'credential' | 'application' | 'reference'; uuid: string }; title?: string }) {
  const form = new FormData();
  form.append('file', args.file, args.file.name || 'document');
  form.append('provider', args.provider);
  if (args.owner) {
    form.append(args.owner.kind, args.owner.uuid);
  }
  if (args.title?.trim()) {
    form.append('title', args.title.trim());
  }
  return call<CredDocument & { warnings?: Array<Warning> }>(`${credBase}/document`, { method: 'POST', body: form as unknown as string }, 'upload');
}

/**
 * Stored ONLY from the Save tap and only when the admin kept AI suggestions (`accepted: true`, never anything else).
 * `sha256` = the ai-gateway reply's hash of the file it read (episodes 1.8.2, SEC-1784): the server refuses it when it
 * is not this document's file, and itself decides which fields were kept (`extraction.notKept` lists the others).
 */
export function saveExtraction(
  docUuid: string,
  x: { engine?: string | null; model?: string | null; sha256?: string | null; fields: Record<string, unknown>; confidence?: Record<string, number> },
) {
  return post<CredDocument>(`${credBase}/document/${enc(docUuid)}/extraction`, {
    accepted: true,
    engine: x.engine ?? undefined,
    model: x.model ?? undefined,
    ...(x.sha256 ? { sha256: x.sha256 } : {}),
    fields: x.fields,
    ...(x.confidence ? { confidence: x.confidence } : {}),
  });
}

// ---------------------------------------------------------------- ordering (TASK-0085, episodes 1.9.1)

const orderingReply = (r: unknown): OrderingBlock => {
  const b = parseOrderingBlock(r);
  if (!b) {
    throw new CredError('failed');
  }
  return b;
};
/**
 * Mark credentialed / not credentialed for ordering (View + Manage Credentials). ONE POST from the Confirm tap; the
 * same value again is a no-op on the server (no history row), so a double tap is safe.
 */
export function setOrderingPrivileges(uuid: string, privileges: OrderingPrivileges, reason: string) {
  return post<unknown>(`${credBase}/provider/${enc(uuid)}/ordering`, { privileges, reason: reason.trim() }).then(orderingReply);
}
/** Deactivate = core provider retire with the reason (the server runs it with the proxy privilege, SEC-1775 pattern). */
export function deactivateProvider(uuid: string, reason: string) {
  return post<unknown>(`${credBase}/provider/${enc(uuid)}/deactivate`, { reason: reason.trim() }).then(orderingReply);
}
export function reactivateProvider(uuid: string, reason: string) {
  return post<unknown>(`${credBase}/provider/${enc(uuid)}/reactivate`, { reason: reason.trim() }).then(orderingReply);
}

// ---------------------------------------------------------------- add staff member (TASK-0088, episodes 1.9.3)

/** Settings › Credentialing › Add staff member needs this module version (POST /provider, /staff-personas). */
export const ADD_STAFF_MIN_VERSION = '1.9.3';

/** Does the server take Add staff member (episodes >= 1.9.3, started)? Same module read as the ordering check. */
export function useAddStaffSupport(enabled: boolean): 'off' | 'checking' | 'available' | 'missing' | 'unknown' {
  const res = useTrackedSWR<{ version?: string | null; started?: boolean | null }, { ok: boolean }>(enabled ? episodesModuleUrl() : null, (raw) => ({
    ok: raw?.started !== false && versionAtLeast(raw?.version ?? undefined, ADD_STAFF_MIN_VERSION),
  }));
  if (!enabled) {
    return 'off';
  }
  if (res.data) {
    return res.data.ok ? 'available' : 'missing';
  }
  if (res.error) {
    const st = httpStatus(res.error);
    return st === 404 || st === 403 ? 'missing' : 'unknown';
  }
  return 'checking';
}

/** One login role the new staff member may get (fixed server allow-list; never an admin role). Chip label = category. */
export interface StaffPersona {
  key: string;
  role: Ref;
  category: string;
}
export const staffPersonasUrl = `${credBase}/staff-personas`;
export function useStaffPersonas(enabled = true) {
  return useTrackedSWR<{ results?: Array<StaffPersona> }, Array<StaffPersona>>(enabled ? staffPersonasUrl : null, (r) =>
    results(r).filter((p) => p && typeof p.key === 'string' && typeof p.category === 'string'),
  );
}

export const usernameSuggestionUrl = (givenName: string, familyName: string) =>
  `${credBase}/provider/username-suggestion?givenName=${enc(givenName.trim())}&familyName=${enc(familyName.trim())}`;
/** A free username for these names, or null (no answer: the server picks one on Save anyway). Saves nothing. */
export async function suggestUsername(givenName: string, familyName: string): Promise<string | null> {
  try {
    const r = await openmrsFetch<{ username?: unknown }>(usernameSuggestionUrl(givenName, familyName));
    return typeof r?.data?.username === 'string' && r.data.username ? r.data.username : null;
  } catch {
    return null;
  }
}

export interface AddStaffBody {
  /** client uuid (ADR 0014): the same uuid again returns the stored staff member, nothing written */
  uuid?: string;
  givenName: string;
  middleName?: string;
  familyName: string;
  gender?: 'M' | 'F' | 'O' | 'U';
  birthdate?: string;
  identifier: string;
  persona: string;
  category?: string;
  providerRole?: string;
  username?: string;
  email?: string;
  phone?: string;
  confirmDuplicate?: boolean;
}
export interface AddStaffReply {
  provider: { uuid: string; display: string; identifier?: string };
  person?: { uuid: string; gender?: string | null; birthdate?: string | null };
  account: {
    uuid: string;
    username: string;
    persona?: string;
    role?: Ref;
    /** Shown ONCE on screen; never stored, cached or logged by the phone. null on a replay. */
    temporaryPassword: string | null;
    forcePasswordChange?: boolean;
  };
  ordering: OrderingBlock;
  created: boolean;
  warnings: Array<Warning>;
}
/**
 * POST /provider: person + provider (ordering not credentialed) + login, in one server transaction. ONE POST from the
 * Save tap. The reply holds the temporary password: it goes to the caller's state only (no SWR key, no storage).
 */
// SEC[P2|SECRETS|SEC-1861]: the reply body carries the new login's temporary password in clear (server sends no-store); the phone keeps it only in the open sheet's React state and drops it on close, but a JS heap snapshot, a browser extension or a proxy log could still see it. Decide a one-time-link / print-out handover before production (owner: security + humanizer)
export async function addStaff(body: AddStaffBody): Promise<AddStaffReply> {
  const r = await post<Partial<AddStaffReply>>(`${credBase}/provider`, body);
  const ordering = parseOrderingBlock(r?.ordering) ?? { canOrder: false, state: 'not_credentialed', privileges: 'not_credentialed' };
  if (!r?.provider?.uuid || !r.account?.username) {
    throw new CredError('failed');
  }
  return {
    provider: r.provider,
    person: r.person,
    account: { ...r.account, temporaryPassword: typeof r.account.temporaryPassword === 'string' && r.account.temporaryPassword ? r.account.temporaryPassword : null },
    ordering,
    created: r.created !== false,
    warnings: (r.warnings ?? []).map((w) => ({ ...w, code: shortCode(w.code) })),
  };
}

// ---------------------------------------------------------------- history (episodes 1.8.2, SEC-1780)

/** `provider` = the ordering / deactivate / reactivate changes of a staff member (TASK-0085, 1.9.1). */
export type HistoryKind = 'credential' | 'application' | 'reference' | 'document' | 'provider';
export type HistoryAction = 'create' | 'update' | 'void' | 'requested' | 'received' | 'extraction' | 'expiry' | 'ordering' | 'deactivate' | 'reactivate';
export interface HistoryRow {
  uuid: string;
  action: HistoryAction | string;
  field?: string | null;
  oldValue?: string | null;
  newValue?: string | null;
  changedBy?: Ref | null;
  changedAt?: string | null;
}
export const historyUrl = (kind: HistoryKind, uuid: string) => `${credBase}/${kind}/${enc(uuid)}/history`;
/** Append-only change list of one record (View Credentials). The server sends oldest first; shown newest first. */
export function useCredHistory(kind: HistoryKind, uuid: string | undefined, enabled = true) {
  return useTrackedSWR<{ results?: Array<HistoryRow> }, Array<HistoryRow>>(enabled && uuid ? historyUrl(kind, uuid) : null, (r) =>
    (Array.isArray(r?.results) ? r!.results! : []).slice().reverse(),
  );
}

// SEC[P2|PHI-AT-REST|SEC-1610]: "Download" saves a copy of the staff document (licence / DEA certificate / reference letter: staff PII) into the phone's Downloads folder, outside the app's control: no wipe on sign-out, no device encryption check, other apps may read it. In-app copies are bounded (images only, as a data: URL in the open sheet's state, dropped when the sheet closes and by the sign-out page load; the credentialing SWR cache is dropped on sign-out; the server sends Cache-Control: no-store). Decide view-only vs download, and a managed-device policy, before real staff data (owner: security + humanizer)
/** View an image document: the bytes through the auth-only endpoint (shown with `imagePreviewUrl`). */
export async function fetchDocumentBlob(uuid: string, signal?: AbortSignal): Promise<Blob> {
  const res = await fetch(documentFileUrl(uuid), { credentials: 'same-origin', cache: 'no-store', ...(signal ? { signal } : {}) });
  if (!res.ok) {
    throw toCredError({ response: { status: res.status } }, 'session'); // BUG-0385: a read, not a save
  }
  return res.blob();
}

/** The image types the phone previews (the module stores only these and PDF). */
export const PREVIEW_IMAGE_TYPES = ['image/jpeg', 'image/png'] as const;

/**
 * BUG-0381: the gateway's CSP allows `img-src 'self' data:` (no `blob:`), so a blob: URL never shows. The picture is
 * shown from a `data:` URL instead, typed by the document's stored type (JPEG / PNG only; anything else is refused,
 * so no SVG or HTML can come through). The string lives only in the open sheet's state (SEC-1610).
 */
export function imagePreviewUrl(blob: Blob, mimeType: string): Promise<string> {
  if (!(PREVIEW_IMAGE_TYPES as ReadonlyArray<string>).includes(mimeType)) {
    return Promise.reject(new Error('not a previewable image'));
  }
  const typed = blob.type === mimeType ? blob : new Blob([blob], { type: mimeType });
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => (typeof r.result === 'string' && r.result.startsWith(`data:${mimeType};base64,`) ? resolve(r.result) : reject(new Error('unreadable')));
    r.onerror = () => reject(new Error('unreadable'));
    r.readAsDataURL(typed);
  });
}

/** Sign-out (and tests): drop the cached credentialing replies (staff PII) from memory. */
export function forgetCredentialingData(): void {
  void globalMutate((key) => typeof key === 'string' && key.includes(credBase), undefined, { revalidate: false });
}

// ---------------------------------------------------------------- AI extraction (ai-gateway only)

export const gatewayBase = (baseUrl: string | undefined) => (baseUrl || '/agenticmrs-ai/v1').replace(/\/+$/, '');
export const EXTRACT_TIMEOUT_MS = 90_000;
/** Below this the field is highlighted "Not sure — check it carefully". */
export const LOW_CONFIDENCE = 0.7;

export interface ExtractFields {
  doc_type?: string | null;
  number?: string | null;
  holder_name?: string | null;
  issuing_authority?: string | null;
  jurisdiction?: string | null;
  issued_on?: string | null;
  expires_on?: string | null;
  dea_schedules?: Array<string> | null;
  referee_name?: string | null;
  referee_org?: string | null;
}
export interface ExtractReply {
  readable: boolean;
  reason?: string | null;
  fields: ExtractFields;
  confidence: Record<string, number>;
  printed?: { issued_on?: string | null; expires_on?: string | null };
  checks?: { dea_number?: unknown; dates_order?: string | null };
  engine?: string | null;
  model?: string | null;
  local?: boolean | null;
  /** sha256 of the bytes the gateway read; sent back with the extraction so the server can bind it (SEC-1784) */
  sha256?: string | null;
}
export type ExtractOutcome = { kind: 'read'; reply: ExtractReply } | { kind: 'unavailable'; why: 'off' | 'forbidden' | 'tooLarge' | 'badFile' | 'noAnswer' | 'signIn' };

/** Is "Scan document" reading offered (GET {gateway}/status features.credentialExtract)? Any failure = off. */
export function useCredentialExtractFeature(baseUrl: string | undefined, enabled: boolean): 'checking' | 'on' | 'off' {
  const base = gatewayBase(baseUrl);
  const { data, error } = useSWR<boolean, unknown>(
    enabled ? ['credextract-status', base] : null,
    () => openmrsFetch<{ features?: { credentialExtract?: unknown } }>(`${base}/status`).then((r) => r?.data?.features?.credentialExtract === true),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
  if (!enabled || error) {
    return 'off';
  }
  return data === undefined ? 'checking' : data ? 'on' : 'off';
}

/** ONE POST of the raw file (Content-Type = its type; multipart is refused by the gateway: CSRF). Never retried by itself. */
export async function extractCredential(baseUrl: string | undefined, file: Blob, mime: string, outer?: AbortSignal): Promise<ExtractOutcome> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), EXTRACT_TIMEOUT_MS);
  const onAbort = () => ctl.abort();
  outer?.addEventListener('abort', onAbort);
  try {
    const res = await openmrsFetch<Partial<ExtractReply>>(`${gatewayBase(baseUrl)}/credential-extract`, {
      method: 'POST',
      headers: { 'Content-Type': mime },
      body: file as unknown as string,
      signal: ctl.signal,
    });
    const r = res?.data ?? {};
    return {
      kind: 'read',
      reply: {
        readable: r.readable === true,
        reason: r.reason ?? null,
        fields: r.readable === true && r.fields && typeof r.fields === 'object' ? r.fields : {},
        confidence: r.confidence && typeof r.confidence === 'object' ? r.confidence : {},
        printed: r.printed,
        checks: r.checks,
        engine: r.engine ?? null,
        model: r.model ?? null,
        local: r.local ?? null,
        sha256: typeof r.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(r.sha256) ? r.sha256.toLowerCase() : null,
      },
    };
  } catch (e) {
    const s = httpStatus(e);
    if (s === 401) {
      // BUG-0385: nothing was being saved and the picked file stays attached: the plain "sign-in ended" sheet
      requestSignIn('session');
      return { kind: 'unavailable', why: 'signIn' };
    }
    return { kind: 'unavailable', why: s === 403 ? 'forbidden' : s === 503 ? 'off' : s === 413 ? 'tooLarge' : s === 400 || s === 415 ? 'badFile' : 'noAnswer' };
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', onAbort);
  }
}

/** The AI fields that map onto the credential form (dates ISO after the gateway's parse). */
export const EXTRACT_FORM_FIELDS = {
  number: 'number',
  issuing_authority: 'issuingAuthority',
  jurisdiction: 'jurisdiction',
  issued_on: 'issuedOn',
  expires_on: 'expiresOn',
  dea_schedules: 'deaSchedules',
} as const;
/** The extraction record's field names (REST contract) for each form field. */
export const FORM_TO_EXTRACTION: Record<string, string> = {
  type: 'type',
  number: 'number',
  issuingAuthority: 'issuingAuthority',
  jurisdiction: 'jurisdiction',
  issuedOn: 'issuedOn',
  expiresOn: 'expiresOn',
  deaSchedules: 'deaSchedules',
};
