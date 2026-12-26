/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { formatAmount } from '../utils/amount';
import { useCallback, useMemo } from 'react';
import useSWR from 'swr';
import { useCurrentSWR } from './list-currency';
import { restBaseUrl, useConfig } from '@openmrs/esm-framework';
import type { AgenticConfig, LabSetConfig } from '../config-schema';
import { openmrsFetch } from '../utils/server-text';
import { type TrackedResult, useTrackedSWR } from './use-tracked-swr';
import { type OrderItem, mapOrder } from './chart-lists.resource';
import { PAGE_SIZE, type PagedResult, usePagedSWR } from './paging';
import { saveOnceAndRenew } from '../utils/client-uuid';
import { ownedBy, verifyEncounter } from './verify.resource';
import { withSupervisor } from './supervisor-session';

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

type Raw = Partial<
  Record<
    'drugDosingUnits' | 'drugRoutes' | 'orderFrequencies' | 'durationUnits' | 'drugDispensingUnits',
    Array<{ uuid: string; display: string }>
  >
>;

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

/**
 * TASK-0040: drop unit-duplicate concepts (config labAliases, hidden uuid -> kept uuid, from the knowledgebase lab
 * catalog) from the orderable list, so "Serum creatinine" is offered once (the kept unit). Results on hidden concepts
 * still show in Results; only ordering / search hides them.
 */
export function withoutLabAliases(tests: Array<LabTest>, aliases: Record<string, string> | undefined): Array<LabTest> {
  if (!aliases || !Object.keys(aliases).length) {
    return tests;
  }
  return tests.filter((x) => !aliases[x.uuid]);
}

/** The orderable tests minus the unit duplicates (config labAliases). */
export function useVisibleLabOrderables(setUuid: string | undefined) {
  const aliases = useConfig<AgenticConfig>()?.labAliases;
  const res = useLabOrderables(setUuid);
  const data = useMemo(() => (res.data ? withoutLabAliases(res.data, aliases) : undefined), [res.data, aliases]);
  return useMemo(() => ({ ...res, data }), [res, data]);
}

/** The orderable tests: members of one concept set (config). Filtering by the search text happens on the phone. */
export function useLabOrderables(setUuid: string | undefined) {
  return useTrackedSWR<RawSet, Array<LabTest>>(
    setUuid
      ? `${restBaseUrl}/concept/${setUuid}?v=custom:(uuid,setMembers:(uuid,display,retired,conceptClass:(display)))`
      : null,
    mapLabOrderables,
  );
}

export interface DrugItem {
  uuid: string;
  display: string;
  strength?: string;
  form?: string;
  /** BUG-0078: the dosage form's concept uuid (CIEL "Tablet" is also a dose and dispensing unit on the server). */
  formUuid?: string;
  conceptUuid?: string;
  /** TASK-0039 #1/#11: the drug's concept name = the generic name ("Amoxicillin"), when the server sends it. */
  generic?: string;
}

interface RawDrug {
  uuid: string;
  display: string;
  strength?: string | null;
  retired?: boolean;
  dosageForm?: { uuid?: string; display?: string } | null;
  concept?: { uuid?: string; display?: string } | null;
}

export const DRUG_REP = 'custom:(uuid,display,strength,retired,dosageForm:(uuid,display),concept:(uuid,display))';

export function mapDrugs(raw: { results?: Array<RawDrug> } | undefined): Array<DrugItem> {
  return (raw?.results ?? [])
    .filter((d) => !d.retired)
    .map((d) => ({
      uuid: d.uuid,
      display: d.display,
      strength: d.strength ?? undefined,
      form: d.dosageForm?.display,
      ...(d.dosageForm?.uuid ? { formUuid: d.dosageForm.uuid } : {}),
      conceptUuid: d.concept?.uuid,
      ...(d.concept?.display ? { generic: d.concept.display } : {}),
    }));
}

/** Medicines from the server's drug list (formulary). Only searched with 2+ characters. */
export function useDrugSearch(query: string) {
  const q = query.trim();
  return useTrackedSWR<{ results: Array<RawDrug> }, Array<DrugItem>>(
    q.length >= 2 ? `${restBaseUrl}/drug?q=${encodeURIComponent(q)}&limit=20&v=${DRUG_REP}` : null,
    mapDrugs,
  );
}

/**
 * BUG-0397: strength and dosage form of medicines that came without them (a renewed order, a request to cosign, an order
 * set), by uuid. Read only; a medicine that does not load is left out (then there is no dose notice for it).
 */
export function useDrugFacts(uuids: Array<string>): Record<string, DrugItem> {
  const ids = Array.from(new Set(uuids)).sort();
  const { data } = useSWR<Array<DrugItem>, Error>(
    ids.length ? ['amrs-drug-facts', ...ids] : null,
    async () => {
      const rows = await Promise.all(
        ids.map((id) =>
          openmrsFetch<RawDrug>(`${restBaseUrl}/drug/${encodeURIComponent(id)}?v=${DRUG_REP}`).then(
            (r) => r?.data,
            () => undefined,
          ),
        ),
      );
      return mapDrugs({ results: rows.filter((d): d is RawDrug => Boolean(d?.uuid)).map((d) => ({ ...d, retired: false })) });
    },
    { shouldRetryOnError: false, revalidateOnFocus: false },
  );
  return Object.fromEntries((data ?? []).map((d) => [d.uuid, d]));
}

// ---------------- drafts + payloads ----------------

export type Urgency = 'ROUTINE' | 'STAT';

export interface LabOrderDraft {
  kind: 'lab';
  test: CodedOption;
  urgency: Urgency;
  instructions?: string;
}

/**
 * TASK-0036 #3/#7: the draft replaces an ACTIVE order. Sent as action REVISE with `previousOrder` (the server stops the
 * old order the moment the new one starts: one encounter, one confirm, no gap and no duplicate). "renew" = same values,
 * "change" = the clinician edited them. Checked live 2026-12-07: action RENEW leaves the old order active too (two active
 * orders of one drug), so Renew of an active medicine also uses REVISE (DEFERRED 2026-12-07, TASK-0036 Lane B).
 */
export interface ReplacesOrder {
  mode: 'renew' | 'change';
  previousOrder: string;
  /** The old order's line ("650 mg · oral · thrice daily · 30 days") for the review card. */
  was: string;
  /** Planned end of the old order (ISO), if any. */
  ends?: string;
}

export interface DrugOrderDraft {
  kind: 'drug';
  replaces?: ReplacesOrder;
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
  /** BUG-0354: what it is needed for, carried over from the order being renewed / changed (never typed on the phone). */
  asNeededCondition?: string;
  instructions?: string;
  /**
   * TASK-0039 #1: the clinician's reason for signing despite an allergy alert ("Allergy alert overridden (Penicillins):
   * …"). Sent as commentToFulfiller so the pharmacist sees it with the order.
   */
  allergyOverride?: string;
}

export type OrderDraft = LabOrderDraft | DrugOrderDraft;

/** One line for the review card and the confirm sheet, e.g. "1 Tablet · Oral · Twice daily · 5 Days". */
export function orderDraftLine(d: OrderDraft): string {
  if (d.kind === 'lab') {
    return d.urgency === 'STAT' ? 'STAT' : 'Routine';
  }
  return [
    `${d.dose} ${d.doseUnits.display}`,
    d.route.display,
    d.frequency.display,
    `${d.duration} ${d.durationUnits.display}`,
    d.asNeeded ? 'as needed' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

export interface OrderEncounterPayload {
  /** TASK-0052: client uuid (ADR 0014). */
  uuid?: string;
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
  /**
   * TASK-0052 (ADR 0014): client uuids, minted when the form opens and kept across retries: the encounter, and one per
   * order line in basket order. Core has no duplicate guard for test orders, so only these protect a retry.
   */
  uuid?: string;
  orderUuids?: Array<string>;
}

const orderUuid = (ctx: Ctx, i: number) => (ctx.orderUuids?.[i] ? { uuid: ctx.orderUuids[i] } : {});

function encounter(ctx: Ctx, order: Record<string, unknown>): OrderEncounterPayload {
  return {
    ...(ctx.uuid ? { uuid: ctx.uuid } : {}),
    patient: ctx.patientUuid,
    encounterType: ctx.cfg.encounterTypeUuid,
    visit: ctx.visitUuid,
    ...(ctx.locationUuid ? { location: ctx.locationUuid } : {}),
    encounterProviders: [{ provider: ctx.providerUuid, encounterRole: ctx.cfg.encounterRoleUuid }],
    obs: [],
    orders: [{ ...orderUuid(ctx, 0), patient: ctx.patientUuid, careSetting: ctx.cfg.careSettingUuid, orderer: ctx.providerUuid, ...order }],
  };
}

/** NEW order: the exact shape verified against the server (encounter with one testorder / drugorder). */
export function buildNewOrderPayload(ctx: Ctx, d: OrderDraft): OrderEncounterPayload {
  const instructions = d.instructions?.trim() ? { instructions: d.instructions.trim() } : {};
  if (d.kind === 'lab') {
    return encounter(ctx, {
      action: 'NEW',
      type: 'testorder',
      concept: d.test.uuid,
      urgency: d.urgency,
      ...instructions,
    });
  }
  return encounter(ctx, {
    ...(d.replaces ? { action: 'REVISE', previousOrder: d.replaces.previousOrder } : { action: 'NEW' }),
    type: 'drugorder',
    drug: d.drug.uuid,
    dosingType: 'org.openmrs.SimpleDosingInstructions',
    dose: d.dose,
    doseUnits: d.doseUnits.uuid,
    route: d.route.uuid,
    frequency: d.frequency.uuid,
    asNeeded: d.asNeeded,
    ...(d.asNeeded && d.asNeededCondition ? { asNeededCondition: d.asNeededCondition } : {}),
    duration: d.duration,
    durationUnits: d.durationUnits.uuid,
    quantity: d.quantity,
    quantityUnits: d.quantityUnits.uuid,
    numRefills: 0,
    ...instructions,
    ...(d.allergyOverride ? { commentToFulfiller: d.allergyOverride.slice(0, 255) } : {}),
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
  // TASK-0071 (ADR 0016): a mid-level's order encounter also names the supervising doctor (unchanged for everyone else)
  return openmrsFetch(`${restBaseUrl}/encounter`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: withSupervisor(payload),
    signal,
  });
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
  const { data } = await openmrsFetch<{
    uuid: string;
    type?: string;
    concept?: { uuid?: string };
    drug?: { uuid?: string } | null;
  }>(`${restBaseUrl}/order/${orderUuid}?v=full`, { signal });
  const type = data.type === 'drugorder' ? 'drugorder' : 'testorder';
  return postEncounter(
    buildDiscontinuePayload(
      ctx,
      { uuid: data.uuid, type, conceptUuid: data.concept?.uuid ?? '', drugUuid: data.drug?.uuid },
      reason,
    ),
    signal,
  );
}

/**
 * TASK-0052 (ADR 0014): "Stop order" with client uuids (the discontinue encounter and its DISCONTINUE order), the same
 * on every retry of this stop. A lost reply is read back by the encounter uuid: found for this patient = stopped.
 * Never resends by itself. `renew` runs after a confirmed stop or a conflict.
 */
export async function discontinueOrderOnce(
  ctx: Omit<Ctx, 'uuid' | 'orderUuids'>,
  orderUuid: string,
  reason: string | undefined,
  ids: { encounterUuid: string; orderUuid: string; renew: () => void },
  signal?: AbortSignal,
) {
  return saveOnceAndRenew(ids.renew, {
    uuid: ids.encounterUuid,
    post: () => discontinueOrder({ ...ctx, uuid: ids.encounterUuid, orderUuids: [ids.orderUuid] }, orderUuid, reason, signal),
    verify: verifyEncounter,
    sameRecord: ownedBy(ctx.patientUuid),
    signal,
  });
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
  return { ...res, data: res.data && tests ? tests.filter((t) => res.data!.has(t.uuid)) : undefined } as TrackedResult<
    Array<LabTest>
  >;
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
  /** BUG-0541: filled in from a template version nobody could confirm; gone once the dose is edited or confirmed. Never sent. */
  unconfirmedTemplate?: UnconfirmedTemplate;
}
/** `dose` = what was filled in (`undefined`: the template has no dose, so an edit cannot settle it). */
export interface UnconfirmedTemplate {
  name: string;
  made: string;
  dose?: string;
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
export function buildBasketPayload(
  ctx: Ctx,
  drafts: Array<BasketDraft>,
  other: OtherOrderConfig,
): OrderEncounterPayload {
  return { ...encounter(ctx, {}), orders: drafts.map((d, i) => ({ ...orderUuid(ctx, i), ...orderBody({ ...ctx, orderUuids: undefined }, d, other) })) };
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
  /** TASK-0040: knowledgebase lab sets carry their sign-off status ("draft" shows a Draft tag). */
  status?: string;
  /** TASK-0040: calculated from a member, not ordered (e.g. eGFR from serum creatinine). */
  derived?: Array<{ label: string; from?: string }>;
  /** TASK-0040: part of the set clinically but not orderable on this server (shown greyed, never invented). */
  missing?: Array<string>;
}

/** TASK-0040: knowledgebase lab sets (config labSets) as order sets: every test a lab member, labels as names. */
export function labSetsToOrderSets(sets: Array<LabSetConfig> | undefined): Array<OrderSetItem> {
  return (sets ?? [])
    .filter((x) => x && x.uuid && x.name && Array.isArray(x.tests) && x.tests.length)
    .map((x) => ({
      uuid: x.uuid,
      name: x.name,
      ...(x.status ? { status: x.status } : {}),
      members: x.tests.map((m) => ({ uuid: `${x.uuid}:${m.uuid}`, kind: 'lab' as const, conceptUuid: m.uuid, name: m.label })),
      derived: (x.derived ?? []).map((d) => ({
        label: d.label,
        from: x.tests.find((m) => m.uuid === d.fromUuid)?.label,
      })),
      missing: (x.missing ?? []).map((m) => m.label).filter(Boolean),
    }));
}

/**
 * TASK-0040: a server order set member on a unit-duplicate concept is ordered on the kept concept (config labAliases),
 * once; names from the knowledgebase short names when known.
 */
export function aliasSetMembers(
  sets: Array<OrderSetItem>,
  aliases: Record<string, string> | undefined,
  names?: Record<string, string>,
): Array<OrderSetItem> {
  if (!aliases || !Object.keys(aliases).length) {
    return sets;
  }
  return sets.map((x) => {
    const seen = new Set<string>();
    const members: Array<OrderSetMember> = [];
    for (const m of x.members) {
      const kept = m.kind === 'lab' ? aliases[m.conceptUuid] : undefined;
      const conceptUuid = kept ?? m.conceptUuid;
      const key = `${m.kind}:${conceptUuid}`;
      if (m.kind === 'lab' && seen.has(key)) {
        continue;
      }
      seen.add(key);
      members.push(kept ? { ...m, conceptUuid, name: names?.[kept] ?? m.name.replace(/\s*\([^)]*\)\s*$/, '') } : m);
    }
    return { ...x, members };
  });
}

/** Server order sets + knowledgebase lab sets, unit duplicates folded, sorted by name. */
export function useAllOrderSets(types: { testOrderTypeUuid?: string; drugOrderTypeUuid?: string }) {
  const config = useConfig<AgenticConfig>();
  const res = useOrderSets(types);
  const aliases = config?.labAliases;
  const names = config?.labDisplayNames;
  const catalog = config?.labSets;
  const data = useMemo(() => {
    if (!res.data) {
      return undefined;
    }
    const kb = labSetsToOrderSets(catalog);
    const server = aliasSetMembers(res.data, aliases, names).filter((x) => !kb.some((k) => k.uuid === x.uuid));
    return [...server, ...kb].sort((a, b) => a.name.localeCompare(b.name));
  }, [res.data, aliases, names, catalog]);
  return useMemo(() => ({ ...res, data }), [res, data]);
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
          kind: (m.orderType?.uuid === types.drugOrderTypeUuid
            ? 'drug'
            : m.orderType?.uuid === types.testOrderTypeUuid
              ? 'lab'
              : 'other') as OrderSetMemberKind,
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

/** TASK-0042 #9: the newest result per concept from a list already loaded (newest first or not), for "Last: …". */
export function latestByConcept<R extends { conceptUuid?: string; effective?: string }>(
  results: Array<R> | undefined,
  conceptUuids: Array<string>,
): Record<string, R> {
  const want = new Set(conceptUuids);
  const out: Record<string, R> = {};
  for (const r of results ?? []) {
    const c = r.conceptUuid;
    if (c && want.has(c) && (!out[c] || (r.effective ?? '') > (out[c].effective ?? ''))) {
      out[c] = r;
    }
  }
  return out;
}

/**
 * Order set -> basket lines. Lab members become routine lab drafts; other members become "Other" drafts with the
 * concept's name; medicines stay incomplete until the clinician enters the dose (nothing is suggested or computed).
 */
export function basketFromSet(set: OrderSetItem, picked?: ReadonlySet<string>): Array<BasketItem> {
  // TASK-0042 #9: only the members the clinician left ticked (absent = all, as before)
  return set.members.filter((m) => !picked || picked.has(m.uuid)).map((m) => {
    if (m.kind === 'lab') {
      return {
        id: nextId(),
        fromSet: set.name,
        draft: { kind: 'lab', test: { uuid: m.conceptUuid, display: m.name }, urgency: 'ROUTINE' },
      };
    }
    if (m.kind === 'drug') {
      return {
        id: nextId(),
        fromSet: set.name,
        incomplete: {
          name: m.name,
          conceptUuid: m.conceptUuid,
          ...(m.drugUuid ? { drug: { uuid: m.drugUuid, display: m.name } } : {}),
        },
      };
    }
    // neither lab nor medicine: an "Other" order named after the member (no general order type in this distro)
    return { id: nextId(), fromSet: set.name, draft: { kind: 'other', text: m.name, urgency: 'ROUTINE' } };
  });
}

export function newBasketId() {
  return nextId();
}

// ---------------- TASK-0036 (Lane B): renew, change dose, order again, readable rows, past orders ----------------

interface RawName {
  name?: string;
  conceptNameType?: string | null;
  locale?: string;
  voided?: boolean;
}

interface RawCoded {
  uuid?: string;
  display?: string;
  names?: Array<RawName>;
}

/** A drug order's own dosing, read from the server (never computed). */
export interface DrugDosing {
  dose?: number;
  doseUnits?: CodedOption & { short?: string };
  route?: CodedOption;
  frequency?: CodedOption;
  duration?: number;
  durationUnits?: CodedOption;
  quantity?: number;
  quantityUnits?: CodedOption & { short?: string };
  asNeeded?: boolean;
  /** What an as-needed order is for ("pain"), as written on the order. */
  asNeededCondition?: string;
  /** Instructions written on the order (order instructions, else the dosing instructions text). */
  instructions?: string;
}

/** The concept's English short name ("mg" for Milligram), else undefined. */
export function shortName(c: RawCoded | null | undefined, locale = 'en'): string | undefined {
  return (
    (c?.names ?? [])
      .find((n) => !n.voided && n.conceptNameType === 'SHORT' && (n.locale ?? '').startsWith(locale))
      ?.name?.trim() || undefined
  );
}

const coded = (c: RawCoded | null | undefined): CodedOption | undefined =>
  c?.uuid ? { uuid: c.uuid, display: c.display ?? '' } : undefined;
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

export interface RawDosing {
  dose?: number | null;
  doseUnits?: RawCoded | null;
  route?: RawCoded | null;
  frequency?: RawCoded | null;
  duration?: number | null;
  durationUnits?: RawCoded | null;
  quantity?: number | null;
  quantityUnits?: RawCoded | null;
  asNeeded?: boolean | null;
  asNeededCondition?: string | null;
  instructions?: string | null;
  dosingInstructions?: string | null;
}

export function mapDosing(o: RawDosing): DrugDosing {
  const du = coded(o.doseUnits);
  const qu = coded(o.quantityUnits);
  const instructions = (o.instructions ?? '').trim() || (o.dosingInstructions ?? '').trim() || undefined;
  return {
    ...(num(o.dose) !== undefined ? { dose: num(o.dose) } : {}),
    ...(du ? { doseUnits: { ...du, ...(shortName(o.doseUnits) ? { short: shortName(o.doseUnits) } : {}) } } : {}),
    ...(coded(o.route) ? { route: coded(o.route) } : {}),
    ...(coded(o.frequency) ? { frequency: coded(o.frequency) } : {}),
    ...(num(o.duration) !== undefined ? { duration: num(o.duration) } : {}),
    ...(coded(o.durationUnits) ? { durationUnits: coded(o.durationUnits) } : {}),
    ...(num(o.quantity) !== undefined ? { quantity: num(o.quantity) } : {}),
    ...(qu
      ? { quantityUnits: { ...qu, ...(shortName(o.quantityUnits) ? { short: shortName(o.quantityUnits) } : {}) } }
      : {}),
    asNeeded: Boolean(o.asNeeded),
    ...(o.asNeeded && o.asNeededCondition?.trim() ? { asNeededCondition: o.asNeededCondition.trim() } : {}),
    ...(instructions ? { instructions } : {}),
  };
}

export { formatAmount };

/** "Oral" -> "oral"; an abbreviation keeps its capitals ("IV", "IM", "PRN", "IU": BUG-0407). */
const lowerFirst = (s: string | undefined) => (s ? s.replace(/^\p{Lu}(?=\p{Ll})/u, (c) => c.toLowerCase()) : '');

/** "Days" with 1 -> "1 day"; with 30 -> "30 days". English unit words only; other words stay as the server says them. */
function amountWithUnit(n: number | undefined, unit: string | undefined): string {
  const a = formatAmount(n);
  if (!a) {
    return '';
  }
  const u = lowerFirst(unit);
  return `${a}${u ? ` ${n === 1 && /^[a-z]+s$/.test(u) ? u.slice(0, -1) : u}` : ''}`;
}

/**
 * One readable dosing line (TASK-0036 #10): "650 mg · oral · thrice daily · 30 days · as needed". Unit = the concept's
 * short name when it has one; every word is the server's own; nothing is converted or computed.
 */
export function dosingLine(d: DrugDosing | undefined, asNeededWord = 'as needed'): string {
  if (!d) {
    return '';
  }
  const dose = formatAmount(d.dose);
  return [
    dose ? `${dose}${d.doseUnits ? ` ${d.doseUnits.short ?? d.doseUnits.display}` : ''}` : '',
    lowerFirst(d.route?.display),
    lowerFirst(d.frequency?.display),
    amountWithUnit(d.duration, d.durationUnits?.display),
    d.asNeeded ? asNeededWord : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * Fallback when only the server's order text is known: "650.0 Milligram Oral Thrice daily 30 Days" ->
 * "650 Milligram Oral Thrice daily 30 Days" (drops the trailing ".0" only; the words stay the server's).
 */
export function tidyOrderText(text: string | undefined): string | undefined {
  return text ? text.replace(/(\d)\.0(?!\d)/g, '$1') : text;
}

/** An existing order, read in full to renew, change or order again (GET /order/{uuid}?v=full). */
export interface ExistingOrder {
  uuid: string;
  type: 'drugorder' | 'testorder';
  conceptUuid: string;
  conceptName: string;
  drug?: DrugItem;
  dosing?: DrugDosing;
  urgency?: string;
  instructions?: string;
  activated?: string;
  stopped?: string;
  expires?: string;
  /** Not stopped and not past its end date (now). */
  active: boolean;
}

interface RawFullOrder extends RawDosing {
  uuid: string;
  type?: string;
  concept?: { uuid?: string; display?: string } | null;
  drug?: { uuid?: string; display?: string; strength?: string | null; concept?: { uuid?: string } | null } | null;
  urgency?: string;
  dateActivated?: string | null;
  dateStopped?: string | null;
  autoExpireDate?: string | null;
  voided?: boolean;
}

export function mapExistingOrder(o: RawFullOrder, now = new Date()): ExistingOrder {
  const expired = Boolean(o.autoExpireDate && new Date(o.autoExpireDate).getTime() <= now.getTime());
  const type = o.type === 'drugorder' ? 'drugorder' : 'testorder';
  return {
    uuid: o.uuid,
    type,
    conceptUuid: o.concept?.uuid ?? '',
    conceptName: o.concept?.display ?? '',
    ...(type === 'drugorder' && o.drug?.uuid
      ? {
          drug: {
            uuid: o.drug.uuid,
            display: o.drug.display ?? o.concept?.display ?? '',
            strength: o.drug.strength ?? undefined,
            conceptUuid: o.concept?.uuid,
          },
        }
      : {}),
    ...(type === 'drugorder' ? { dosing: mapDosing(o) } : {}),
    urgency: o.urgency,
    ...((o.instructions ?? '').trim() ? { instructions: (o.instructions ?? '').trim() } : {}),
    activated: o.dateActivated ?? undefined,
    stopped: o.dateStopped ?? undefined,
    expires: o.autoExpireDate ?? undefined,
    active: !o.voided && !o.dateStopped && !expired,
  };
}

/** Read one order for prefill (only while the New order screen was opened from Renew / Change dose / Order again). */
export function useExistingOrder(orderUuid: string | undefined): TrackedResult<ExistingOrder> {
  const url = orderUuid ? `${restBaseUrl}/order/${orderUuid}?v=full` : null;
  const { data, error, isLoading, mutate, updating } = useCurrentSWR<{ data: RawFullOrder }, Error>(
    url ? ['amrs-existing-order', url] : null,
    () => fetchExistingOrder(url!),
    {
      shouldRetryOnError: false,
      revalidateOnFocus: false,
    },
  );
  const retry = useCallback(() => {
    mutate();
  }, [mutate]);
  return {
    data: data ? mapExistingOrder(data.data) : undefined,
    error,
    isLoading: Boolean(url) && isLoading,
    retry,
    updating,
  } as TrackedResult<ExistingOrder>;
}

/** Unit names with their types (v=full gives display only): "mg" for the readable line; the as-needed reason. Drug orders only. */
export const UNIT_NAMES_REP =
  'custom:(doseUnits:(uuid,display,names:(name,conceptNameType,locale,voided)),quantityUnits:(uuid,display,names:(name,conceptNameType,locale,voided)),asNeededCondition)';

/** GET the order in full; for a drug order also its unit names (a second GET; a drug-only rep fails on test orders). */
export async function fetchExistingOrder(url: string): Promise<{ data: RawFullOrder }> {
  const { data } = await openmrsFetch<RawFullOrder>(url);
  if (data?.type !== 'drugorder') {
    return { data };
  }
  try {
    const units = await openmrsFetch<Pick<RawFullOrder, 'doseUnits' | 'quantityUnits' | 'asNeededCondition'>>(
      url.replace(/\?v=full$/, `?v=${UNIT_NAMES_REP}`),
    );
    return {
      data: {
        ...data,
        ...(units.data?.doseUnits ? { doseUnits: units.data.doseUnits } : {}),
        ...(units.data?.quantityUnits ? { quantityUnits: units.data.quantityUnits } : {}),
        ...(units.data?.asNeededCondition ? { asNeededCondition: units.data.asNeededCondition } : {}),
      },
    };
  } catch (e) {
    // BUG-0354: never copy an as-needed order without knowing its reason; the screen offers Try again
    if (data.asNeeded && data.asNeededCondition === undefined) {
      throw e;
    }
    return { data }; // the long unit name is fine
  }
}

/** How the New order screen was opened from an existing order. */
export type PrefillMode = 'renew' | 'change' | 'again';

/**
 * Existing order -> basket draft. renew/change of an ACTIVE drug order -> REVISE (replaces it); anything else ("Order
 * again", or the order ended in the meantime) -> a NEW order with the same values. Returns undefined when a value the
 * server needs is missing (then the clinician fills the form). `otherConceptUuid`: free-text "Other" orders.
 */
export function draftFromExisting(
  o: ExistingOrder,
  mode: PrefillMode,
  otherConceptUuid?: string,
): BasketDraft | undefined {
  if (o.type === 'testorder') {
    if (otherConceptUuid && o.conceptUuid === otherConceptUuid) {
      return o.instructions
        ? { kind: 'other', text: o.instructions, urgency: o.urgency === 'STAT' ? 'STAT' : 'ROUTINE' }
        : undefined;
    }
    return o.conceptUuid
      ? {
          kind: 'lab',
          test: { uuid: o.conceptUuid, display: o.conceptName },
          urgency: o.urgency === 'STAT' ? 'STAT' : 'ROUTINE',
          ...(o.instructions ? { instructions: o.instructions } : {}),
        }
      : undefined;
  }
  const d = o.dosing;
  if (
    !o.drug ||
    !d ||
    d.dose === undefined ||
    !d.doseUnits ||
    !d.route ||
    !d.frequency ||
    d.duration === undefined ||
    !d.durationUnits ||
    d.quantity === undefined ||
    !d.quantityUnits
  ) {
    return undefined;
  }
  // keep the short unit name ("mg") for the readable line; only the uuid is sent
  const plain = <C extends CodedOption>(c: C): C => ({ ...c });
  return {
    kind: 'drug',
    ...(mode !== 'again' && o.active
      ? {
          replaces: {
            mode: mode === 'change' ? 'change' : 'renew',
            previousOrder: o.uuid,
            was: dosingLine(d),
            ...(o.expires ? { ends: o.expires } : {}),
          },
        }
      : {}),
    drug: o.drug,
    dose: d.dose,
    doseUnits: plain(d.doseUnits),
    route: plain(d.route),
    frequency: plain(d.frequency),
    duration: d.duration,
    durationUnits: plain(d.durationUnits),
    quantity: d.quantity,
    quantityUnits: plain(d.quantityUnits),
    asNeeded: Boolean(d.asNeeded),
    ...(d.asNeeded && d.asNeededCondition ? { asNeededCondition: d.asNeededCondition } : {}),
    ...(d.instructions ? { instructions: d.instructions } : {}),
  };
}

/** Where the New order screen opens for an existing order: `?renew=` / `?change=` / `?again=` + the order uuid. */
export function prefillPath(patientUuid: string, mode: PrefillMode, orderUuid: string): string {
  return `/patient/${encodeURIComponent(patientUuid)}/orders/new?${mode}=${encodeURIComponent(orderUuid)}`;
}

/** Drug-order rep with dosing (only valid with an orderType=<drug order> filter: test orders have no dose fields). */
export const DRUG_ORDER_REP =
  'custom:(uuid,orderNumber,display,dateActivated,autoExpireDate,dateStopped,urgency,action,fulfillerStatus,instructions,orderType:(uuid,display),concept:(uuid,display),orderer:(display),encounter:(uuid),previousOrder:(uuid),drug:(uuid,display),dose,doseUnits:(uuid,display,names:(name,conceptNameType,locale,voided)),route:(uuid,display),frequency:(uuid,display),duration,durationUnits:(uuid,display),quantity,quantityUnits:(uuid,display,names:(name,conceptNameType,locale,voided)),asNeeded,dosingInstructions)';

/** Every-type rep for the Past orders list: ORDER_REP fields + previousOrder (to tell "replaced" from "stopped"). */
export const PAST_ORDER_REP =
  'custom:(uuid,orderNumber,display,dateActivated,autoExpireDate,dateStopped,urgency,action,fulfillerStatus,instructions,voided,orderType:(uuid,display),concept:(uuid,display),orderer:(display),encounter:(uuid),previousOrder:(uuid))';

/** Ended (stopped or expired) within `days` before now, newest end first; DISCONTINUE records and voided rows dropped. */
export function pastWithin<
  T extends { action?: string; voided?: boolean; dateStopped?: string | null; autoExpireDate?: string | null },
>(rows: Array<T>, days: number, now = new Date()): Array<T & { ended: string }> {
  const t = now.getTime();
  const from = t - days * 86_400_000;
  return rows
    .filter((o) => !o.voided && o.action !== 'DISCONTINUE')
    .map((o) => {
      const exp = o.autoExpireDate && new Date(o.autoExpireDate).getTime() <= t ? o.autoExpireDate : undefined;
      return { ...o, ended: (o.dateStopped ?? exp ?? '') as string };
    })
    .filter((o) => o.ended && new Date(o.ended).getTime() >= from)
    .sort((a, b) => b.ended.localeCompare(a.ended));
}

/** A past order (Orders "Past" segment, TASK-0036 #18). */
export interface PastOrderItem extends OrderItem {
  /** When it ended (stop date, or the planned end date once passed). */
  ended: string;
  /** Stopped by the clinician (else it ran to its end date). */
  stopped: boolean;
  /** Replaced by a later order (changed dose / renewed). */
  replaced: boolean;
}

type RawPast = Parameters<typeof mapOrder>[0] & { voided?: boolean; previousOrder?: { uuid?: string } | null };

export function mapPastOrders(rows: Array<RawPast>, days: number, now = new Date()): Array<PastOrderItem> {
  const replacedIds = new Set(
    rows
      .filter((o) => !o.voided && o.previousOrder?.uuid && o.action !== 'DISCONTINUE')
      .map((o) => o.previousOrder!.uuid!),
  );
  return pastWithin(rows, days, now).map((o) => ({
    ...mapOrder(o),
    ended: o.ended,
    stopped: Boolean(o.dateStopped),
    replaced: replacedIds.has(o.uuid),
  }));
}

/**
 * Orders that ended in the last `days` days, every type, one care setting (same query shape as the O3 orders app's
 * "status=any"). Loaded only while the Past segment is open (enabled).
 */
export function usePastOrders(
  patientUuid: string,
  careSettingUuid: string | undefined,
  days = 30,
  enabled = true,
  maxPages = 5,
): PagedResult<Array<PastOrderItem>> {
  return usePagedSWR<RawPast, Array<PastOrderItem>>(
    enabled && patientUuid && careSettingUuid
      ? `${restBaseUrl}/order?patient=${patientUuid}&careSetting=${careSettingUuid}&status=any&limit=${PAGE_SIZE}&totalCount=true&v=${PAST_ORDER_REP}`
      : null,
    'rest',
    maxPages,
    (rows) => mapPastOrders(rows, days),
  );
}

// ---------------- TASK-0039 #12: lab search ranking + knowledgebase display names ----------------

/** The test with the knowledgebase short name as `display` and the server's name kept in `fullName`. */
export function withLabDisplayName<T extends { uuid: string; display: string }>(
  x: T,
  names: Record<string, string> | undefined,
): T & { fullName?: string } {
  const short = names?.[x.uuid];
  if (!short) {
    return x;
  }
  // `common`: the knowledgebase lists it (the clinic's own lab list): ranked first among equal matches
  return short.toLowerCase() !== x.display.toLowerCase()
    ? { ...x, display: short, fullName: x.display, common: true }
    : { ...x, common: true };
}

/**
 * Tests whose short or full name contains the words, best first: exact name, then a name that STARTS with the words,
 * then a word in the name that starts with them ("creat" -> "Serum creatinine" before "Creatine kinase"? both start a
 * word: then shorter names first), then anything containing them. Display ranking only.
 */
export function rankLabMatches<T extends { display: string; fullName?: string; common?: boolean }>(
  tests: Array<T>,
  query: string,
  max = 30,
): Array<T> {
  const q = query.trim().toLowerCase();
  if (q.length < 2) {
    return [];
  }
  const score = (name: string): number => {
    const n = name.toLowerCase();
    if (n === q) {
      return 0;
    }
    if (n.startsWith(q)) {
      return 1;
    }
    if (new RegExp(`(^|[^a-z0-9])${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(n)) {
      return 2;
    }
    return n.includes(q) ? 3 : 9;
  };
  // exact name; then any word starting with the words (the knowledgebase's common tests first); then the rest
  const tier = (sc: number) => (sc === 0 ? 0 : sc < 3 ? 1 : 2);
  return tests
    .map((x) => ({ x, s: Math.min(score(x.display), x.fullName ? score(x.fullName) + 0.5 : 9) }))
    .filter((r) => r.s < 9)
    .sort(
      (a, b) =>
        tier(a.s) - tier(b.s) ||
        Number(Boolean(b.x.common)) - Number(Boolean(a.x.common)) ||
        a.s - b.s ||
        a.x.display.length - b.x.display.length ||
        a.x.display.localeCompare(b.x.display),
    )
    .slice(0, max)
    .map((r) => r.x);
}
