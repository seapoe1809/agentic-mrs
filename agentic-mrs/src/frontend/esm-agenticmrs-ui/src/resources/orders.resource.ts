/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { openmrsFetch, restBaseUrl } from '@openmrs/esm-framework';
import { type TrackedResult, useTrackedSWR } from './use-tracked-swr';

// Placing and stopping orders on the phone (TASK-0020, W-21; owner go-ahead 2026-12-04). Same REST shape as the O3
// order basket: ONE POST /encounter (encounter type "Order") carrying the order(s), in the active visit, with the
// signed-in provider as orderer. Every choice comes from the server: orderable tests = members of the configured
// concept set, medicines = GET /drug, dose units / routes / frequencies / duration units = GET /orderentryconfig.
// No dose is suggested or computed here (no clinical decision rules), and nothing is posted without the clinician's
// "Sign order" / "Stop order" tap. Payloads were checked against the running server (TASK-0020 notes).

export interface CodedOption {
  uuid: string;
  display: string;
}

export interface OrderEntryConfig {
  doseUnits: Array<CodedOption>;
  routes: Array<CodedOption>;
  frequencies: Array<CodedOption>;
  durationUnits: Array<CodedOption>;
  dispensingUnits: Array<CodedOption>;
}

export interface OrdersConfig {
  careSettingUuid: string;
  encounterTypeUuid: string;
  encounterRoleUuid: string;
  labOrderablesConceptSetUuid: string;
  drugOrderTypeUuid: string;
  testOrderTypeUuid: string;
}

type Raw = Partial<Record<'drugDosingUnits' | 'drugRoutes' | 'orderFrequencies' | 'durationUnits' | 'drugDispensingUnits', Array<{ uuid: string; display: string }>>>;

const opts = (l: Raw[keyof Raw]) => (l ?? []).map((o) => ({ uuid: o.uuid, display: o.display }));

export function mapOrderEntryConfig(raw: Raw | undefined): OrderEntryConfig {
  return {
    doseUnits: opts(raw?.drugDosingUnits),
    routes: opts(raw?.drugRoutes),
    frequencies: opts(raw?.orderFrequencies),
    durationUnits: opts(raw?.durationUnits),
    dispensingUnits: opts(raw?.drugDispensingUnits),
  };
}

export function useOrderEntryConfig(enabled = true) {
  return useTrackedSWR<Raw, OrderEntryConfig>(enabled ? `${restBaseUrl}/orderentryconfig` : null, mapOrderEntryConfig);
}

export interface LabTest extends CodedOption {
  /** "LabSet" = a panel (several results). */
  panel: boolean;
}

interface RawSet {
  setMembers?: Array<{ uuid: string; display: string; retired?: boolean; conceptClass?: { display?: string } }>;
}

export function mapLabOrderables(raw: RawSet | undefined): Array<LabTest> {
  return (raw?.setMembers ?? [])
    .filter((m) => !m.retired)
    .map((m) => ({ uuid: m.uuid, display: m.display, panel: m.conceptClass?.display === 'LabSet' }))
    .sort((a, b) => a.display.localeCompare(b.display));
}

/** The orderable tests: members of one concept set (config). Filtering by the search text happens on the phone. */
export function useLabOrderables(setUuid: string | undefined) {
  return useTrackedSWR<RawSet, Array<LabTest>>(
    setUuid ? `${restBaseUrl}/concept/${setUuid}?v=custom:(uuid,setMembers:(uuid,display,retired,conceptClass:(display)))` : null,
    mapLabOrderables,
  );
}

export interface DrugItem {
  uuid: string;
  display: string;
  strength?: string;
  form?: string;
  conceptUuid?: string;
}

interface RawDrug {
  uuid: string;
  display: string;
  strength?: string | null;
  retired?: boolean;
  dosageForm?: { display?: string } | null;
  concept?: { uuid?: string } | null;
}

export const DRUG_REP = 'custom:(uuid,display,strength,retired,dosageForm:(display),concept:(uuid))';

export function mapDrugs(raw: { results?: Array<RawDrug> } | undefined): Array<DrugItem> {
  return (raw?.results ?? [])
    .filter((d) => !d.retired)
    .map((d) => ({ uuid: d.uuid, display: d.display, strength: d.strength ?? undefined, form: d.dosageForm?.display, conceptUuid: d.concept?.uuid }));
}

/** Medicines from the server's drug list (formulary). Only searched with 2+ characters. */
export function useDrugSearch(query: string) {
  const q = query.trim();
  return useTrackedSWR<{ results: Array<RawDrug> }, Array<DrugItem>>(
    q.length >= 2 ? `${restBaseUrl}/drug?q=${encodeURIComponent(q)}&limit=20&v=${DRUG_REP}` : null,
    mapDrugs,
  );
}

// ---------------- drafts + payloads ----------------

export type Urgency = 'ROUTINE' | 'STAT';

export interface LabOrderDraft {
  kind: 'lab';
  test: CodedOption;
  urgency: Urgency;
  instructions?: string;
}

export interface DrugOrderDraft {
  kind: 'drug';
  drug: DrugItem;
  dose: number;
  doseUnits: CodedOption;
  route: CodedOption;
  frequency: CodedOption;
  duration: number;
  durationUnits: CodedOption;
  quantity: number;
  quantityUnits: CodedOption;
  asNeeded: boolean;
  instructions?: string;
}

export type OrderDraft = LabOrderDraft | DrugOrderDraft;

/** One line for the review card and the confirm sheet, e.g. "1 Tablet · Oral · Twice daily · 5 Days". */
export function orderDraftLine(d: OrderDraft): string {
  if (d.kind === 'lab') {
    return d.urgency === 'STAT' ? 'STAT' : 'Routine';
  }
  return [`${d.dose} ${d.doseUnits.display}`, d.route.display, d.frequency.display, `${d.duration} ${d.durationUnits.display}`, d.asNeeded ? 'as needed' : '']
    .filter(Boolean)
    .join(' · ');
}

export interface OrderEncounterPayload {
  patient: string;
  encounterType: string;
  visit: string;
  location?: string;
  encounterProviders: Array<{ provider: string; encounterRole: string }>;
  obs: [];
  orders: Array<Record<string, unknown>>;
}

interface Ctx {
  patientUuid: string;
  visitUuid: string;
  providerUuid: string;
  locationUuid?: string;
  cfg: OrdersConfig;
}

function encounter(ctx: Ctx, order: Record<string, unknown>): OrderEncounterPayload {
  return {
    patient: ctx.patientUuid,
    encounterType: ctx.cfg.encounterTypeUuid,
    visit: ctx.visitUuid,
    ...(ctx.locationUuid ? { location: ctx.locationUuid } : {}),
    encounterProviders: [{ provider: ctx.providerUuid, encounterRole: ctx.cfg.encounterRoleUuid }],
    obs: [],
    orders: [{ patient: ctx.patientUuid, careSetting: ctx.cfg.careSettingUuid, orderer: ctx.providerUuid, ...order }],
  };
}

/** NEW order: the exact shape verified against the server (encounter with one testorder / drugorder). */
export function buildNewOrderPayload(ctx: Ctx, d: OrderDraft): OrderEncounterPayload {
  const instructions = d.instructions?.trim() ? { instructions: d.instructions.trim() } : {};
  if (d.kind === 'lab') {
    return encounter(ctx, { action: 'NEW', type: 'testorder', concept: d.test.uuid, urgency: d.urgency, ...instructions });
  }
  return encounter(ctx, {
    action: 'NEW',
    type: 'drugorder',
    drug: d.drug.uuid,
    dosingType: 'org.openmrs.SimpleDosingInstructions',
    dose: d.dose,
    doseUnits: d.doseUnits.uuid,
    route: d.route.uuid,
    frequency: d.frequency.uuid,
    asNeeded: d.asNeeded,
    duration: d.duration,
    durationUnits: d.durationUnits.uuid,
    quantity: d.quantity,
    quantityUnits: d.quantityUnits.uuid,
    numRefills: 0,
    ...instructions,
  });
}

/** Minimal facts about an active order needed to stop it (read from GET /order/{uuid}?v=full at confirm time). */
export interface OrderToStop {
  uuid: string;
  type: 'drugorder' | 'testorder';
  conceptUuid: string;
  drugUuid?: string;
}

/** DISCONTINUE: previousOrder + same orderable (a drug order MUST carry its drug, or the server refuses it). */
export function buildDiscontinuePayload(ctx: Ctx, o: OrderToStop, reason?: string): OrderEncounterPayload {
  return encounter(ctx, {
    action: 'DISCONTINUE',
    type: o.type,
    previousOrder: o.uuid,
    concept: o.conceptUuid,
    ...(o.type === 'drugorder' && o.drugUuid ? { drug: o.drugUuid } : {}),
    ...(reason?.trim() ? { orderReasonNonCoded: reason.trim() } : {}),
  });
}

async function postEncounter(payload: OrderEncounterPayload, signal?: AbortSignal) {
  // BUG-0001: callers revalidate with useRevalidatePatient after this resolves (the global swr mutate missed O3's cache).
  return openmrsFetch(`${restBaseUrl}/encounter`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, signal });
}

/**
 * Signs ONE new order. Called ONLY from the review card's "Sign order" tap (CLAUDE.md rule 3); the assistant's
 * draft_order opens the form and never calls this.
 */
// SEC[P2|AUTHN|SEC-0320]: orders are signed with the session user's provider record; the phone does not re-authenticate the clinician at signing (no PIN/biometric step) — decide e-signature requirements (and DEA/state rules for the US market) before production
export function signOrder(payload: OrderEncounterPayload, signal?: AbortSignal) {
  return postEncounter(payload, signal);
}

/** Reads the order (GET) then posts ONE discontinue encounter. Called ONLY from the "Stop order" confirm tap. */
export async function discontinueOrder(ctx: Ctx, orderUuid: string, reason?: string, signal?: AbortSignal) {
  const { data } = await openmrsFetch<{ uuid: string; type?: string; concept?: { uuid?: string }; drug?: { uuid?: string } | null }>(
    `${restBaseUrl}/order/${orderUuid}?v=full`,
    { signal },
  );
  const type = data.type === 'drugorder' ? 'drugorder' : 'testorder';
  return postEncounter(buildDiscontinuePayload(ctx, { uuid: data.uuid, type, conceptUuid: data.concept?.uuid ?? '', drugUuid: data.drug?.uuid }, reason), signal);
}

// ---------------- matching words to the server's own options (assistant drafts) ----------------

/** Common words for the server's option names. Display matching only; never a dose or a clinical choice. */
const WORDS: Record<string, Array<string>> = {
  milligram: ['mg', 'milligram', 'milligrams'],
  gram: ['g', 'gm', 'gram', 'grams'],
  microgram: ['mcg', 'µg', 'microgram', 'micrograms'],
  milliliter: ['ml', 'millilitre', 'milliliter', 'milliliters', 'millilitres'],
  tablet: ['tab', 'tabs', 'tablet', 'tablets'],
  capsule: ['cap', 'caps', 'capsule', 'capsules'],
  oral: ['po', 'oral', 'by mouth', 'orally'],
  intravenous: ['iv', 'intravenous', 'intravenously'],
  intramuscular: ['im', 'intramuscular'],
  subcutaneous: ['sc', 'sq', 'subcut', 'subcutaneous'],
  'once daily': ['od', 'qd', 'once a day', 'once daily', 'daily'],
  'twice daily': ['bd', 'bid', 'twice a day', 'twice daily'],
  'thrice daily': ['tds', 'tid', 'three times a day', 'thrice daily', '3 times a day'],
  'four times daily': ['qds', 'qid', 'four times a day', 'four times daily'],
  days: ['day', 'days', 'd'],
  weeks: ['week', 'weeks', 'wk', 'wks'],
  months: ['month', 'months'],
};

/** Server option whose name matches the user's word, or undefined (then the clinician picks). */
export function matchOption(word: string | undefined, options: Array<CodedOption>): CodedOption | undefined {
  const w = (word ?? '').trim().toLowerCase();
  if (!w) {
    return undefined;
  }
  const exact = options.find((o) => o.display.toLowerCase() === w);
  if (exact) {
    return exact;
  }
  const canon = Object.entries(WORDS).find(([, alts]) => alts.includes(w))?.[0];
  return canon ? options.find((o) => o.display.toLowerCase() === canon) : undefined;
}

/**
 * Orderable tests found by ANY concept name: CIEL short names and synonyms ("CBC", "FBC", "Hemogram" -> Complete blood
 * count). The server's concept search matches every name; the result is limited to the orderable set (BUG-0004). Used
 * when the typed or assistant-drafted word matches no display name. Empty string = no request.
 */
export function useLabTestsByAnyName(word: string, tests: Array<LabTest> | undefined): TrackedResult<Array<LabTest>> {
  const q = word.trim();
  const res = useTrackedSWR<{ results?: Array<{ uuid: string }> }, Set<string>>(
    q.length >= 2 && tests ? `${restBaseUrl}/concept?q=${encodeURIComponent(q)}&limit=50&v=custom:(uuid)` : null,
    (raw) => new Set((raw?.results ?? []).map((r) => r.uuid)),
  );
  return { ...res, data: res.data && tests ? tests.filter((t) => res.data!.has(t.uuid)) : undefined } as TrackedResult<Array<LabTest>>;
}

/** Unique match of a test name in the orderable list (exact name first, then the only one containing it). */
export function matchLabTest(name: string | undefined, tests: Array<LabTest>): LabTest | undefined {
  const n = (name ?? '').trim().toLowerCase();
  if (!n) {
    return undefined;
  }
  const exact = tests.filter((t) => t.display.toLowerCase() === n);
  if (exact.length === 1) {
    return exact[0];
  }
  const part = tests.filter((t) => t.display.toLowerCase().includes(n));
  return part.length === 1 ? part[0] : undefined;
}

// ---------------- TASK-0030: order basket, "Other" free-text orders, order sets ----------------

/** "Other" free-text order: no orderable matched, so the clinician's words are the order (instructions). */
export interface OtherOrderDraft {
  kind: 'other';
  text: string;
  urgency: Urgency;
}

export type BasketDraft = OrderDraft | OtherOrderDraft;

/** A basket line: a complete draft, or a medicine from an order set still waiting for its dose details. */
export interface BasketItem {
  id: string;
  draft?: BasketDraft;
  /** From an order set: the medicine (concept, maybe a drug) still needs dose, route, frequency... */
  incomplete?: { name: string; conceptUuid?: string; drug?: DrugItem };
  /** Which order set put it here (shown on the line). */
  fromSet?: string;
}

export interface OtherOrderConfig {
  otherConceptUuid?: string;
  otherOrderTypeUuid?: string;
  testOrderTypeUuid?: string;
}

/** The order body for one basket draft (same shapes as buildNewOrderPayload; Other = a test order on the "Other" concept). */
export function orderBody(ctx: Ctx, d: BasketDraft, other: OtherOrderConfig): Record<string, unknown> {
  if (d.kind === 'other') {
    return {
      patient: ctx.patientUuid,
      careSetting: ctx.cfg.careSettingUuid,
      orderer: ctx.providerUuid,
      action: 'NEW',
      type: 'testorder',
      concept: other.otherConceptUuid,
      orderType: other.otherOrderTypeUuid || other.testOrderTypeUuid,
      urgency: d.urgency,
      instructions: d.text.trim(),
    };
  }
  return buildNewOrderPayload(ctx, d).orders[0];
}

/** ONE encounter carrying every basket order (one Sign tap, one POST; verified live 2026-12-06). */
export function buildBasketPayload(ctx: Ctx, drafts: Array<BasketDraft>, other: OtherOrderConfig): OrderEncounterPayload {
  return { ...encounter(ctx, {}), orders: drafts.map((d) => orderBody(ctx, d, other)) };
}

/** One line for a basket row. */
export function basketLine(d: BasketDraft): { name: string; detail: string } {
  if (d.kind === 'other') {
    return { name: d.text.trim(), detail: d.urgency === 'STAT' ? 'STAT' : 'Routine' };
  }
  return { name: d.kind === 'lab' ? d.test.display : d.drug.display, detail: orderDraftLine(d) };
}

export type OrderSetMemberKind = 'lab' | 'drug' | 'other';

export interface OrderSetMember {
  uuid: string;
  kind: OrderSetMemberKind;
  conceptUuid: string;
  name: string;
  /** Parsed orderTemplate (JSON) when it names a drug; never a computed dose. */
  drugUuid?: string;
}

export interface OrderSetItem {
  uuid: string;
  name: string;
  description?: string;
  members: Array<OrderSetMember>;
}

interface RawOrderSet {
  uuid: string;
  display?: string;
  name?: string;
  description?: string | null;
  retired?: boolean;
  orderSetMembers?: Array<{
    uuid: string;
    retired?: boolean;
    orderTemplate?: string | null;
    orderType?: { uuid?: string } | null;
    concept?: { uuid?: string; display?: string } | null;
  }>;
}

export const ORDER_SET_REP =
  'custom:(uuid,display,name,description,retired,orderSetMembers:(uuid,retired,orderTemplate,orderType:(uuid),concept:(uuid,display)))';

function templateDrug(t: string | null | undefined): string | undefined {
  if (!t) {
    return undefined;
  }
  try {
    const j = JSON.parse(t) as { drug?: string | { uuid?: string } };
    return typeof j.drug === 'string' ? j.drug : j.drug?.uuid;
  } catch {
    return undefined;
  }
}

/** Order sets (core order_set) with their members; kind by order type (config), never by name. */
export function mapOrderSets(
  raw: { results?: Array<RawOrderSet> } | undefined,
  types: { testOrderTypeUuid?: string; drugOrderTypeUuid?: string },
): Array<OrderSetItem> {
  return (raw?.results ?? [])
    .filter((s) => !s.retired)
    .map((s) => ({
      uuid: s.uuid,
      name: s.name ?? s.display ?? '',
      description: s.description ?? undefined,
      members: (s.orderSetMembers ?? [])
        .filter((m) => !m.retired && m.concept?.uuid)
        .map((m) => ({
          uuid: m.uuid,
          kind: (m.orderType?.uuid === types.drugOrderTypeUuid ? 'drug' : m.orderType?.uuid === types.testOrderTypeUuid ? 'lab' : 'other') as OrderSetMemberKind,
          conceptUuid: m.concept!.uuid!,
          name: m.concept!.display ?? '',
          drugUuid: templateDrug(m.orderTemplate),
        })),
    }))
    .filter((s) => s.members.length)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function useOrderSets(types: { testOrderTypeUuid?: string; drugOrderTypeUuid?: string }, enabled = true) {
  return useTrackedSWR<{ results?: Array<RawOrderSet> }, Array<OrderSetItem>>(
    enabled ? `${restBaseUrl}/orderset?v=${ORDER_SET_REP}&limit=100` : null,
    (raw) => mapOrderSets(raw, types),
  );
}

let seq = 0;
const nextId = () => `b${Date.now().toString(36)}${(seq++).toString(36)}`;

/**
 * Order set -> basket lines. Lab members become routine lab drafts; other members become "Other" drafts with the
 * concept's name; medicines stay incomplete until the clinician enters the dose (nothing is suggested or computed).
 */
export function basketFromSet(set: OrderSetItem): Array<BasketItem> {
  return set.members.map((m) => {
    if (m.kind === 'lab') {
      return { id: nextId(), fromSet: set.name, draft: { kind: 'lab', test: { uuid: m.conceptUuid, display: m.name }, urgency: 'ROUTINE' } };
    }
    if (m.kind === 'drug') {
      return { id: nextId(), fromSet: set.name, incomplete: { name: m.name, conceptUuid: m.conceptUuid, ...(m.drugUuid ? { drug: { uuid: m.drugUuid, display: m.name } } : {}) } };
    }
    // neither lab nor medicine: an "Other" order named after the member (no general order type in this distro)
    return { id: nextId(), fromSet: set.name, draft: { kind: 'other', text: m.name, urgency: 'ROUTINE' } };
  });
}

export function newBasketId() {
  return nextId();
}
