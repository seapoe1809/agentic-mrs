/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useMemo } from 'react';
import { useConfig } from '@openmrs/esm-framework';
import { useSession } from '../utils/server-text';
import type { AgenticConfig } from '../config-schema';
import type { SessionUserLike } from '../assistant/privileges';

/**
 * TASK-0062: persona policies (knowledgebase/ui/<persona>.json -> make kb-sync -> config `buttons.personas[]`), resolved
 * for the signed-in user with the PERSONAS.md 2.5 merge rules:
 * - sign: the most permissive of the matched personas (direct > cosign > none);
 * - order types, note types, can-cosign-for, acknowledge scope: the union;
 * - requires supervisor: true only if no matched persona signs directly without one;
 * - visit diagnoses: offered if any matched persona offers them.
 * A user matching no persona (or no config at all) gets the permissive default, the same rule as the buttons (a user
 * matching none sees every button). A matched persona without a policy block counts as permissive (never hide on missing
 * data).
 *
 * Wired now (display only): note types and visit diagnoses in New note, sign = none hides the order entry points and
 * sign = cosign turns them into Send for cosign (BUG-0225, TASK-0070: orderEntry / COSIGN_BUILT),
 * acknowledge scope keys (TASK-0066: which /agenticmrs/orderack scopes Acknowledge order and the Tasks list use).
 * order types (TASK-0067: the New order tabs, the order entry buttons and Stop / Renew / Order again per order row).
 * Exposed only (later cycles, TASK-0061 5): can-cosign-for (the server decides who may cosign), supervisor.
 */
// SEC[P3|AUTHZ|SEC-1330]: persona policies (order sign mode, note types, visit diagnoses, cosign / supervisor / acknowledge scope) are UI-only, resolved from the cached session's role names like the button matrix (SEC-0484): hiding the Referral tab, the visit-diagnoses field or a note kind is not access control. The server must reject clinical note types and visit diagnoses from non-clinical personas (PERSONAS.md 10) and order writes from sign = none / cosign personas (PERSONAS.md 5, cycle 4) before production (owner: security/setup; roles = human approval)
export type SignMode = 'direct' | 'cosign' | 'none';
export const SIGN_RANK: Record<SignMode, number> = { none: 0, cosign: 1, direct: 2 };

/** Every persona order type / note type (kb_sync.py ORDER_TYPES / NOTE_TYPES). `all` in note_types = every type. */
export const ORDER_TYPES = ['lab', 'order_set', 'drug', 'other', 'referral', 'consult'] as const;
export const NOTE_TYPES = ['visit', 'progress', 'hand-over', 'consult', 'referral', 'discharge', 'nursing', 'pharmacy', 'admin'] as const;
/**
 * TASK-0066: the order acknowledgement scopes (kb_sync.py ACK_SCOPE_KEYS = episodes module OrderAck.SCOPES), in this
 * order everywhere (scope picker, merge). Which ones a persona uses comes from its file (`acknowledge_scope_keys`).
 */
export const ACK_SCOPE_KEYS = ['nurse', 'pharmacist', 'lab', 'clerk'] as const;
export type AckScopeKey = (typeof ACK_SCOPE_KEYS)[number];
export const isAckScopeKey = (k: unknown): k is AckScopeKey => (ACK_SCOPE_KEYS as ReadonlyArray<unknown>).includes(k);

interface RawPersona {
  id?: string;
  roles?: Array<string>;
  order_policy?: {
    sign?: string;
    order_types?: Array<string>;
    can_cosign_for?: Array<string>;
    requires_supervisor?: boolean;
  };
  note_policy?: { note_types?: Array<string>; visit_diagnoses?: boolean };
  acknowledge_scope?: Array<string>;
  acknowledge_scope_keys?: Array<string>;
  show?: Record<string, number>;
}

export interface PersonaPolicy {
  /** Matched persona ids, config order. [] = matched none (permissive default). */
  personas: Array<string>;
  sign: SignMode;
  orderTypes: Array<string>;
  canCosignFor: Array<string>;
  requiresSupervisor: boolean;
  /** Note types this user may write ('all' expanded to every type). */
  noteTypes: Array<string>;
  visitDiagnoses: boolean;
  acknowledgeScope: Array<string>;
  /** TASK-0066: scopes this user acknowledges in (union, ACK_SCOPE_KEYS order). [] = no Acknowledge, no Tasks list. */
  acknowledgeScopeKeys: Array<AckScopeKey>;
}

export const DEFAULT_POLICY: PersonaPolicy = {
  personas: [],
  sign: 'direct',
  orderTypes: [...ORDER_TYPES],
  canCosignFor: [],
  requiresSupervisor: false,
  noteTypes: [...NOTE_TYPES],
  visitDiagnoses: true,
  acknowledgeScope: [],
  acknowledgeScopeKeys: [],
};

/** Personas whose roles the user holds (same match as the button matrix). */
export function matchPersonas<P extends { roles?: Array<string> }>(raw: unknown, roleNames: Array<string>): Array<P> {
  const cfg = (raw && typeof raw === 'object' ? raw : {}) as { personas?: Array<P> };
  return (Array.isArray(cfg.personas) ? cfg.personas : []).filter(
    (p) => p && Array.isArray(p.roles) && p.roles.some((r) => roleNames.includes(r)),
  );
}

const union = (lists: Array<Array<string>>) => Array.from(new Set(lists.flat()));
const asSign = (s: unknown): SignMode => (s === 'none' || s === 'cosign' || s === 'direct' ? s : 'direct');

/** One persona's policy; missing parts = the permissive default. */
function own(p: RawPersona): Omit<PersonaPolicy, 'personas'> {
  const op = p.order_policy ?? {};
  const np = p.note_policy ?? {};
  const nt = Array.isArray(np.note_types) ? np.note_types : [...NOTE_TYPES];
  return {
    sign: asSign(op.sign),
    orderTypes: Array.isArray(op.order_types) ? op.order_types : [...ORDER_TYPES],
    canCosignFor: Array.isArray(op.can_cosign_for) ? op.can_cosign_for : [],
    requiresSupervisor: op.requires_supervisor === true,
    noteTypes: nt.includes('all') ? [...NOTE_TYPES] : nt,
    visitDiagnoses: np.visit_diagnoses !== false,
    acknowledgeScope: Array.isArray(p.acknowledge_scope) ? p.acknowledge_scope : [],
    // unknown keys are dropped (kb-check refuses them); a missing list = no scope (never guess one). A persona whose
    // order.acknowledge switch is 0 adds no scope, even with keys kept in its file (clerk, SEC-REVIEW-2026-12-18 R1),
    // so a user with clerk + nurse roles acknowledges as a nurse only
    acknowledgeScopeKeys:
      Array.isArray(p.acknowledge_scope_keys) && p.show?.['order.acknowledge'] !== 0 ? p.acknowledge_scope_keys.filter(isAckScopeKey) : [],
  };
}

/** PERSONAS.md 2.5 merge for these role names. Pure: tests and the hook use it. */
export function resolvePersonaPolicy(raw: unknown, roleNames: Array<string>): PersonaPolicy {
  const mine = matchPersonas<RawPersona>(raw, roleNames);
  if (!mine.length) {
    return { ...DEFAULT_POLICY, orderTypes: [...DEFAULT_POLICY.orderTypes], noteTypes: [...DEFAULT_POLICY.noteTypes], acknowledgeScopeKeys: [] };
  }
  const each = mine.map(own);
  const sign = each.reduce<SignMode>((best, p) => (SIGN_RANK[p.sign] > SIGN_RANK[best] ? p.sign : best), 'none');
  return {
    personas: mine.map((p) => p.id ?? ''),
    sign,
    orderTypes: union(each.map((p) => p.orderTypes)),
    canCosignFor: union(each.map((p) => p.canCosignFor)),
    requiresSupervisor: each.some((p) => p.requiresSupervisor) && !each.some((p) => p.sign === 'direct' && !p.requiresSupervisor),
    noteTypes: union(each.map((p) => p.noteTypes)),
    visitDiagnoses: each.some((p) => p.visitDiagnoses),
    acknowledgeScope: union(each.map((p) => p.acknowledgeScope)),
    acknowledgeScopeKeys: ACK_SCOPE_KEYS.filter((k) => each.some((p) => p.acknowledgeScopeKeys.includes(k))),
  };
}

/**
 * The button ids that start or sign an order. With sign = none they are hidden even where the persona's `show` has 1
 * (the catalogue's renew / change dose / order again / review follow order.new or medicine.add, so they go too).
 */
export const ORDER_ENTRY_IDS: ReadonlyArray<string> = ['order.new', 'order.sign', 'order.stop', 'medicine.add', 'medicine.stop', 'referral.save'];

/**
 * BUG-0225 / TASK-0070 (cycle 4): the cosign flow is built (pending orders a doctor cosigns, episodes module 1.4.0). A
 * persona whose merged sign mode is `cosign` (nurse) gets order entry again, and every entry point ends in "Send for
 * cosign" instead of "Sign order" (New order review step, the assistant order cards). Before cycle 4 this flag was off
 * and such a persona got no order entry at all (a dead end at "Review and sign" with no Sign button). A user who also
 * matches a direct-signing persona keeps direct signing (the merge takes the most permissive mode), so a doctor + nurse
 * login still signs. The cosign entry points also need the `order.submitForCosign` switch, its privilege
 * ("AgenticMRS: Submit Orders For Cosign") and the module answering (shell/buttons.ts useShowButton), so on a server
 * without module 1.4.0 or roles v8 nothing changes on the phone.
 */
// SEC[P4|AUTHZ|SEC-1420]: hiding direct order writes (Sign, Stop, Save referral) for sign = cosign personas and routing their orders to Send for cosign is display only. Server-side cosign is live (episodes 1.4.1 + roles v8, 2026-12-19): the nurse holds no Add Orders and the cosign rules are enforced on the server (SEC-REVIEW-2026-12-19b). Re-rated P3 -> P4 by security: what remains is keeping Add Orders off cosign roles, which gen_v4.py V8_RULES checks and the roles-verify gate (SEC-1271) must enforce in gates-prod (owner: setup)
export const COSIGN_BUILT = true;

/** How this policy may place orders on the phone: sign them, send them for cosign (cycle 4), or not at all. */
export type OrderEntry = 'sign' | 'cosign' | 'none';
export function orderEntry(policy: Pick<PersonaPolicy, 'sign'>, cosignBuilt: boolean = COSIGN_BUILT): OrderEntry {
  if (policy.sign === 'direct') {
    return 'sign';
  }
  return policy.sign === 'cosign' && cosignBuilt ? 'cosign' : 'none';
}

/**
 * TASK-0070: the order entry points that open New order. For a cosign persona their privilege is the submit privilege
 * (the nurse holds no Add Orders; New order ends in Send for cosign), not the order-save privileges (shell/buttons.ts).
 */
export const COSIGN_ENTRY_IDS: ReadonlyArray<string> = ['order.new', 'medicine.add'];
/**
 * TASK-0070: buttons that write orders (or the referral letter) directly. A cosign persona never sees them, whatever its
 * `show` says (PERSONAS.md §5). TASK-0079: its way to stop an order is Request stop (COSIGN_ONLY_IDS).
 */
export const DIRECT_ORDER_WRITE_IDS: ReadonlyArray<string> = ['order.sign', 'order.stop', 'medicine.stop', 'referral.save'];
/**
 * TASK-0079: buttons only a cosign persona gets (Request stop: a pending order with a DISCONTINUE line). A direct signer
 * (doctor, mid-level, pharmacist, admin, or a login matching a direct-signing persona too) stops directly, so nobody
 * sees both Stop and Request stop.
 */
export const COSIGN_ONLY_IDS: ReadonlyArray<string> = ['order.requestStop'];

/**
 * TASK-0067: order type filtering (`order_policy.order_types`, merged as the union). The first persona that uses it is
 * the pharmacist (owner 2026-12-19: medication orders only, `['drug']`). Every other persona file lists all types, and a
 * user matching no persona gets all of them (DEFAULT_POLICY), so doctor, mid-level and admin see what they saw before.
 *
 * New order tab -> the persona order type it needs. `consult` has no tab (cycle 5 consults).
 */
export type NewOrderKind = 'lab' | 'set' | 'drug' | 'other' | 'referral';
export const NEW_ORDER_KIND_TYPE: Record<NewOrderKind, (typeof ORDER_TYPES)[number]> = {
  lab: 'lab',
  set: 'order_set',
  drug: 'drug',
  other: 'other',
  referral: 'referral',
};
/** Tab order on the phone (New order). */
export const NEW_ORDER_KINDS: ReadonlyArray<NewOrderKind> = ['lab', 'set', 'drug', 'other', 'referral'];

/** May this policy place an order of this persona order type? */
export function orderTypeAllowed(policy: Pick<PersonaPolicy, 'orderTypes'>, type: string): boolean {
  return policy.orderTypes.includes(type);
}

/** The New order tabs this policy allows, phone order (before the screen drops tabs it cannot offer, e.g. no Sets). */
export function newOrderKindsFor(policy: Pick<PersonaPolicy, 'orderTypes'>): Array<NewOrderKind> {
  return NEW_ORDER_KINDS.filter((k) => orderTypeAllowed(policy, NEW_ORDER_KIND_TYPE[k]));
}

/**
 * The tab New order opens on: the wanted one (a `?kind=` link, an assistant draft, an existing order) if it is allowed,
 * else the first allowed tab (pharmacist: Medicines). `available` = the tabs the screen offers now.
 */
export function newOrderStartKind(want: NewOrderKind | undefined, available: ReadonlyArray<NewOrderKind>): NewOrderKind {
  if (want && available.includes(want)) {
    return want;
  }
  return available.includes('lab') ? 'lab' : (available[0] ?? 'lab');
}

/**
 * Orders list groups (resources/chart-lists.resource.ts OrderKind: labs / meds / other) -> persona order type. Stop,
 * Renew, Change dose and Order again on a row are offered only when the type is allowed (pharmacist: drug orders only).
 */
const LIST_KIND_TYPE: Record<'labs' | 'meds' | 'other', string> = { labs: 'lab', meds: 'drug', other: 'other' };
export function orderListKindAllowed(policy: Pick<PersonaPolicy, 'orderTypes'>, kind: 'labs' | 'meds' | 'other'): boolean {
  return orderTypeAllowed(policy, LIST_KIND_TYPE[kind]);
}

/**
 * The order type an order entry button needs: medicines need `drug`, Save referral needs `referral`; New order, Sign
 * order and Stop order need any type with a New order tab (the screen then shows only the allowed tabs and rows).
 */
const BUTTON_ORDER_TYPES: Record<string, ReadonlyArray<string>> = {
  'medicine.add': ['drug'],
  'medicine.stop': ['drug'],
  'referral.save': ['referral'],
  // TASK-0073: Mark done is for test and other orders (never drug orders), so a drug-only persona never sees it
  'order.complete': ['lab', 'other'],
  'order.new': NEW_ORDER_KINDS.map((k) => NEW_ORDER_KIND_TYPE[k]),
  'order.sign': NEW_ORDER_KINDS.map((k) => NEW_ORDER_KIND_TYPE[k]),
  'order.stop': NEW_ORDER_KINDS.map((k) => NEW_ORDER_KIND_TYPE[k]),
  'order.requestStop': NEW_ORDER_KINDS.map((k) => NEW_ORDER_KIND_TYPE[k]),
};

// SEC[P2|AUTHZ|SEC-1430]: the pharmacist's drug-only ordering (order_policy.order_types ['drug'], TASK-0067) is display only: the phone hides the Labs / Sets / Other / Refer tabs and Stop / Renew / Order again on non-drug rows, but Add Orders is not scoped by order type on the server, so a pharmacist login can POST a test or other order over REST (refs SEC-1330, SEC-1420). Before production add a server-side order-type check for pharmacist roles (module OrderService save handler / AOP, or a drug-only order endpoint) (owner: setup/schema; roles = human approval)
export function policyAllowsButton(policy: PersonaPolicy, id: string): boolean {
  const entry = orderEntry(policy);
  if (entry === 'none' && ORDER_ENTRY_IDS.includes(id)) {
    return false;
  }
  if (entry === 'cosign' && DIRECT_ORDER_WRITE_IDS.includes(id)) {
    return false;
  }
  if (entry !== 'cosign' && COSIGN_ONLY_IDS.includes(id)) {
    return false;
  }
  const types = BUTTON_ORDER_TYPES[id];
  return !types || types.some((ty) => orderTypeAllowed(policy, ty));
}

/** New note kinds on the phone and the persona note types that allow each (TASK-0062). */
export type NoteKind = 'clinician' | 'free' | 'handover';
const KIND_TYPES: Record<NoteKind, ReadonlyArray<string>> = {
  // the structured (SOAP) clinician note
  clinician: ['visit', 'progress', 'consult', 'referral', 'discharge'],
  // the quick (free-text) note: any note type, e.g. nursing, pharmacy or admin
  free: NOTE_TYPES,
  handover: ['hand-over'],
};

/** Kinds this policy offers, phone order. Never empty: with no note type at all the quick note stays (server decides). */
export function noteKindsFor(policy: PersonaPolicy): Array<NoteKind> {
  const kinds = (['clinician', 'free', 'handover'] as const).filter((k) => KIND_TYPES[k].some((t) => policy.noteTypes.includes(t)));
  return kinds.length ? kinds : ['free'];
}

/**
 * BUG-0171: what each offered note kind is called for this persona (title, tab, placeholder, save hint). The kinds and
 * what they save (the Visit Note / hand-over encounter types) stay as they are; only the framing follows the persona's
 * note types. 'visit' = the generic clinical framing (doctor, mid-level, admin, no persona): "Clinician note" /
 * "Visit note" with the SOAP prompt, as before.
 * - structured (SOAP) kind: visit, else the first of progress / consult / discharge / referral the persona writes
 *   (nurse = progress note, pharmacist = consult note; SOAP is the usual layout for both);
 * - quick (free-text) kind: visit, else the first of nursing / pharmacy / admin (nurse = nursing note, narrative / DAR;
 *   pharmacist = pharmacy note; clerk = admin note, non-clinical). Owner review: DEFERRED.md 2026-12-18c.
 */
export type StructuredNoteType = 'visit' | 'progress' | 'consult' | 'discharge' | 'referral';
export type QuickNoteType = 'visit' | 'nursing' | 'pharmacy' | 'admin';
export interface NoteFraming {
  structured: StructuredNoteType;
  quick: QuickNoteType;
}
const STRUCTURED_ORDER: ReadonlyArray<StructuredNoteType> = ['progress', 'consult', 'discharge', 'referral'];
const QUICK_ORDER: ReadonlyArray<QuickNoteType> = ['nursing', 'pharmacy', 'admin'];

export function noteFraming(policy: PersonaPolicy): NoteFraming {
  const has = (t: string) => policy.noteTypes.includes(t);
  if (has('visit')) {
    return { structured: 'visit', quick: 'visit' };
  }
  return {
    structured: STRUCTURED_ORDER.find(has) ?? 'visit',
    quick: QUICK_ORDER.find(has) ?? 'visit',
  };
}

export function rolesOf(user: SessionUserLike | undefined): Array<string> {
  return (user?.roles ?? []).map((r) => r.display ?? r.name ?? '');
}

/** usePersonaPolicy(): the merged persona policy of the signed-in user (config `buttons.personas`). */
export function usePersonaPolicy(): PersonaPolicy {
  const config = useConfig<AgenticConfig>();
  const session = useSession();
  const user = session?.user as SessionUserLike | undefined;
  const raw = config?.buttons;
  return useMemo(() => resolvePersonaPolicy(raw, rolesOf(user)), [raw, user]);
}
