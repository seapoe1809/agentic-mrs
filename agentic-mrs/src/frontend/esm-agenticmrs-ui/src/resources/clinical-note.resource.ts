/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import type { FlagLevel } from '../components/clinical-value.component';
import { flagLevel } from '../components/clinical-value.component';
import type { VitalsConceptConfig } from '../config-schema';
import { formatValueUnit } from '../utils/format';
import { formatValueDisplayUnit, labShortName } from '../utils/units';
import type { ResultItem } from './chart-lists.resource';
import { type AiProvenance, type VisitNoteConfig, type VisitNotePayload, aiMarkerComment } from './notes.resource';
import type { ObservationItem, VitalsSummary } from './patient-summary.resource';

// Clinician note (TASK-0020, docs/design/screens/notes.md "Clinician note"). One Visit Note encounter, same as a free
// note: the WHOLE note is one obs of the note concept (CIEL 162169) with plain section headings, so the stock O3 notes
// widget and our list show it unchanged. Sections that have an EXISTING concept configured
// (visitNote.sectionConcepts) are also stored as their own obs. No new concepts; nothing is inferred: the Objective
// facts are copied, as shown, from the chart's latest vitals and the lab system's flags.

export type NoteSectionKey = 'subjective' | 'objective' | 'assessment' | 'reasoning' | 'plan';
export const NOTE_SECTIONS: ReadonlyArray<NoteSectionKey> = [
  'subjective',
  'objective',
  'assessment',
  'reasoning',
  'plan',
];
export type ClinicalNote = Partial<Record<NoteSectionKey, string>>;

/** Headings written into the record (the record's language, not the UI's: the full chart shows the same text). */
export const SECTION_HEADINGS: Record<NoteSectionKey, string> = {
  subjective: 'Subjective',
  objective: 'Objective',
  assessment: 'Assessment',
  reasoning: 'Clinical reasoning',
  plan: 'Plan',
};

export interface ClinicalNoteConfig extends VisitNoteConfig {
  sectionConcepts?: Partial<Record<NoteSectionKey, string>>;
}

/** One read-only line the clinician may include in Objective (default: included; old facts start left out). */
export interface ObjectiveFact {
  id: string;
  kind: 'vitals' | 'lab' | 'visit';
  text: string;
  /** TASK-0039 #9: where the line goes (default Objective). "This visit" orders, dose changes and follow-up go to Plan. */
  section?: 'plan';
  level?: FlagLevel;
  /** TASK-0038 #1: when it was measured (ISO). */
  at?: string;
  /** TASK-0038 #1: older than the window (vitals: staleVitalsHours; labs: the "New" window): starts unticked, marked Old. */
  old?: boolean;
}

/** TASK-0038 #1: the date written into a saved note always carries the year ("13 Jan 2026 04:40"), never "Today". */
export function recordDateTime(iso: string | undefined): string {
  if (!iso) {
    return '';
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return '';
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Section text with the chosen facts in front of the typed Objective text. */
export function objectiveText(typed: string | undefined, facts: Array<ObjectiveFact>): string {
  return [...facts.filter((f) => f.section !== 'plan').map((f) => f.text), (typed ?? '').trim()]
    .filter(Boolean)
    .join('\n');
}

/** TASK-0039 #9: Plan text with the ticked "This visit" lines in front of the typed Plan. */
export function planText(typed: string | undefined, facts: Array<ObjectiveFact>): string {
  return [...facts.filter((f) => f.section === 'plan').map((f) => f.text), (typed ?? '').trim()]
    .filter(Boolean)
    .join('\n');
}

/** Section body as saved: Objective and Plan carry their ticked facts. */
function sectionBody(k: NoteSectionKey, note: ClinicalNote, facts: Array<ObjectiveFact>): string {
  return k === 'objective'
    ? objectiveText(note.objective, facts)
    : k === 'plan'
      ? planText(note.plan, facts)
      : (note[k] ?? '').trim();
}

/** "Subjective:\n…\n\nObjective:\n…" for every section that has text. */
export function composeNoteText(note: ClinicalNote, facts: Array<ObjectiveFact> = []): string {
  const parts: Array<string> = [];
  for (const k of NOTE_SECTIONS) {
    const body = sectionBody(k, note, facts);
    if (body) {
      parts.push(`${SECTION_HEADINGS[k]}:\n${body}`);
    }
  }
  return parts.join('\n\n');
}

export function hasNoteContent(note: ClinicalNote, facts: Array<ObjectiveFact> = []): boolean {
  return Boolean(composeNoteText(note, facts));
}

const HEADING_RE = new RegExp(`^(${Object.values(SECTION_HEADINGS).join('|')}):\\s*$`, 'i');

/** Split stored note text back into sections. `structured` = at least two known headings at line starts. */
export function parseNoteText(text: string): { structured: boolean; sections: ClinicalNote } {
  const sections: ClinicalNote = {};
  let current: NoteSectionKey | null = null;
  let found = 0;
  const buf: Array<string> = [];
  const flush = () => {
    if (current) {
      sections[current] = buf.join('\n').trim();
    }
    buf.length = 0;
  };
  for (const line of text.split('\n')) {
    const m = line.match(HEADING_RE);
    const key = m
      ? (NOTE_SECTIONS.find((k) => SECTION_HEADINGS[k].toLowerCase() === m[1].toLowerCase()) ?? null)
      : null;
    if (key) {
      flush();
      current = key;
      found += 1;
    } else {
      buf.push(line);
    }
  }
  flush();
  return { structured: found >= 2, sections: found >= 2 ? sections : {} };
}

/** List preview: the assessment (what the clinician concluded) first, else the start of the text. */
export function notePreview(text: string, max = 160): { structured: boolean; preview: string } {
  const p = parseNoteText(text);
  const key = p.structured ? (['assessment', 'plan', 'subjective'] as const).find((k) => p.sections[k]) : undefined;
  const raw = key ? `${SECTION_HEADINGS[key]}: ${p.sections[key]}` : text;
  const flat = raw.replace(/\s+/g, ' ').trim();
  return { structured: p.structured, preview: flat.length > max ? `${flat.slice(0, max - 1)}…` : flat };
}

/** Same POST /encounter as a free note, with the full text plus one obs per configured section concept. */
export function buildClinicalNotePayload(args: {
  patientUuid: string;
  visitUuid: string;
  note: ClinicalNote;
  facts: Array<ObjectiveFact>;
  cfg: ClinicalNoteConfig;
  locationUuid?: string;
  providerUuid?: string;
  /** TASK-0027 item 8: from an AI draft -> the full-note obs carries the AIAST marker. */
  ai?: AiProvenance;
}): VisitNotePayload {
  const { cfg } = args;
  const obs: VisitNotePayload['obs'] = [
    {
      concept: cfg.noteConceptUuid,
      value: composeNoteText(args.note, args.facts),
      ...(args.ai ? { comment: aiMarkerComment(args.ai) } : {}),
    },
  ];
  for (const k of NOTE_SECTIONS) {
    const concept = cfg.sectionConcepts?.[k];
    const value = sectionBody(k, args.note, args.facts);
    if (concept && value) {
      obs.push({ concept, value });
    }
  }
  return {
    patient: args.patientUuid,
    encounterType: cfg.encounterTypeUuid,
    visit: args.visitUuid,
    ...(args.locationUuid ? { location: args.locationUuid } : {}),
    ...(cfg.formUuid ? { form: cfg.formUuid } : {}),
    ...(args.providerUuid
      ? { encounterProviders: [{ provider: args.providerUuid, encounterRole: cfg.encounterRoleUuid }] }
      : {}),
    obs,
  };
}

// ---------------- objective facts (read-only copies) ----------------

const VITAL_ORDER: Array<[keyof VitalsConceptConfig, string]> = [
  ['pulse', 'Pulse'],
  ['temperature', 'Temp'],
  ['respiratoryRate', 'RR'],
  ['oxygenSaturation', 'SpO2'],
  ['weight', 'Weight'],
  ['height', 'Height'],
  ['bmi', 'BMI'],
];

const ABNORMAL: ReadonlyArray<FlagLevel> = ['critical-high', 'critical-low', 'critical', 'high', 'low', 'abnormal'];

function unitOf(o: ObservationItem | undefined, unitLabels: Record<string, string>) {
  return o?.unit ? (unitLabels[o.unit] ?? o.unit) : undefined;
}

/**
 * Facts for the Objective section: one "Vitals (time): …" line and one line per test whose LATEST result the lab
 * system flagged (newest first, max `maxLabs`). Values, units, flags and ranges are copied from the server.
 */
export function buildObjectiveFacts(args: {
  vitals?: VitalsSummary;
  labs?: Array<ResultItem>;
  criticalCodes: Array<string>;
  flagWord: (level: FlagLevel) => string;
  when: (iso: string | undefined) => string;
  unitLabels?: Record<string, string>;
  /** BUG-0050: knowledgebase short lab names (concept uuid -> "HbA1c"). */
  labNames?: Record<string, string>;
  maxLabs?: number;
  /** TASK-0038 #1: vitals taken before this (ISO) are old; labs before `labsOldBefore` are old. Absent = none old. */
  vitalsOldBefore?: string;
  labsOldBefore?: string;
}): Array<ObjectiveFact> {
  const before = (iso: string | undefined, limit: string | undefined) =>
    Boolean(iso && limit) && new Date(iso!).getTime() < new Date(limit!).getTime();
  const facts: Array<ObjectiveFact> = [];
  const labels = args.unitLabels ?? {};
  const latest = args.vitals?.latest ?? {};
  // TASK-0039 #2: the latest value of each vital can come from different days. One line per measurement time, each with
  // its own date and Old mark, so a BP from 26 Oct is never written under 7 Dec.
  const groups = new Map<string, Array<string>>();
  const add = (at: string | undefined, part: string) => {
    const key = at ? at.slice(0, 16) : '';
    groups.set(key, [...(groups.get(key) ?? []), part]);
  };
  const sys = latest.systolicBloodPressure;
  const dia = latest.diastolicBloodPressure;
  if (sys && dia) {
    add(sys.effective ?? dia.effective, `BP ${sys.value}/${dia.value}${sys.unit ? ` ${unitOf(sys, labels)}` : ''}`);
  }
  for (const [key, label] of VITAL_ORDER) {
    const o = latest[key];
    if (o) {
      // TASK-0039 #14: BMI carries its category on the vitals form, never a "Critical" flag word
      const word = key === 'bmi' ? '' : args.flagWord(flagLevel(o.interpretationCode, args.criticalCodes));
      add(o.effective, `${label} ${formatValueUnit(o.value, unitOf(o, labels))}${word ? ` (${word})` : ''}`);
    }
  }
  const keys = Array.from(groups.keys()).sort().reverse();
  keys.forEach((k, i) => {
    // one time only (or values without their own time): the card's "last recorded" time, as before
    const at =
      keys.length === 1
        ? (args.vitals?.lastRecorded ?? (k || undefined))
        : k
          ? (Object.values(latest).find((o) => o?.effective?.slice(0, 16) === k)?.effective ?? k)
          : args.vitals?.lastRecorded;
    facts.push({
      id: i === 0 ? 'vitals' : `vitals-${i}`,
      kind: 'vitals',
      at,
      old: before(at, args.vitalsOldBefore),
      text: `Vitals (${args.when(at)}): ${groups.get(k)!.join(', ')}`,
    });
  });
  const seen = new Set<string>();
  for (const r of args.labs ?? []) {
    const key = r.conceptUuid ?? r.name;
    if (seen.has(key)) {
      continue; // only the latest result of each test counts
    }
    seen.add(key);
    const level = flagLevel(r.interpretationCode, args.criticalCodes);
    if (!ABNORMAL.includes(level)) {
      continue;
    }
    const range = r.range ? `, normal ${r.range}` : '';
    facts.push({
      id: `lab-${r.id}`,
      kind: 'lab',
      level,
      at: r.effective,
      old: before(r.effective, args.labsOldBefore),
      // BUG-0050: short name + display unit (µmol/L) as everywhere else in the chart
      text: `${labShortName(r.name, r.conceptUuid, args.labNames)} ${formatValueDisplayUnit(r.value, r.unit)} (${args.flagWord(level)}${range}) · ${args.when(r.effective)}`,
    });
    if (facts.filter((f) => f.kind === 'lab').length >= (args.maxLabs ?? 6)) {
      break;
    }
  }
  return facts;
}

// ---------------- TASK-0039 #9: "This visit" (what was done since the visit started) ----------------

export interface VisitOrderFact {
  uuid: string;
  name: string;
  /** "Lab" / "Medicine" / "Other" grouping. */
  kind: 'lab' | 'drug' | 'other' | 'referral';
  activated?: string;
  /** Medicine dosing line now ("20 mg · oral · once daily"). */
  line?: string;
  /** Dose change: the replaced order's line ("40 mg · oral · once daily"). */
  was?: string;
}

/**
 * Plan lines for the orders placed and changed in this visit and the next booked appointment: "Lasix: 40 mg once daily
 * → 20 mg once daily", "Ordered: HbA1c, Serum creatinine", "Follow-up: 10 Mar 2027, Outpatient Department". Copied from
 * the chart as shown; nothing is inferred. Ticked by default (they were done in this visit).
 */
export function buildVisitFacts(args: {
  visitStart?: string;
  orders: Array<VisitOrderFact>;
  followUp?: { start: string; service?: string };
  when: (iso: string | undefined) => string;
}): Array<ObjectiveFact> {
  if (!args.visitStart) {
    return [];
  }
  const since = new Date(args.visitStart).getTime();
  const inVisit = args.orders.filter((o) => o.activated && new Date(o.activated).getTime() >= since);
  const facts: Array<ObjectiveFact> = [];
  for (const o of inVisit.filter((x) => x.kind === 'drug')) {
    facts.push({
      id: `visit-med-${o.uuid}`,
      kind: 'visit',
      section: 'plan',
      at: o.activated,
      text: o.was ? `${o.name}: ${o.was} → ${o.line ?? ''}`.trim() : `Started: ${o.name}${o.line ? ` ${o.line}` : ''}`,
    });
  }
  const tests = inVisit.filter((x) => x.kind === 'lab' || x.kind === 'other').map((x) => x.name);
  if (tests.length) {
    facts.push({
      id: 'visit-tests',
      kind: 'visit',
      section: 'plan',
      text: `Ordered: ${Array.from(new Set(tests)).join(', ')}`,
    });
  }
  for (const o of inVisit.filter((x) => x.kind === 'referral')) {
    facts.push({
      id: `visit-ref-${o.uuid}`,
      kind: 'visit',
      section: 'plan',
      at: o.activated,
      text: `Referred: ${o.name}`,
    });
  }
  if (args.followUp && new Date(args.followUp.start).getTime() >= startOfTomorrow()) {
    facts.push({
      id: 'visit-followup',
      kind: 'visit',
      section: 'plan',
      at: args.followUp.start,
      text: `Follow-up: ${args.when(args.followUp.start)}${args.followUp.service ? `, ${args.followUp.service}` : ''}`,
    });
  }
  return facts;
}

/** TASK-0039 #9/#11: "next visit" / "follow-up" = a booking from tomorrow on (today's own appointment is this visit). */
export function startOfTomorrow(now: Date = new Date()): number {
  const d = new Date(now);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
}

// ---------------- TASK-0041 #16: hand-over note (SBAR) ----------------
// WHO Patient Safety Solution 3 ("communication during patient hand-overs"), SBAR (Situation, Background, Assessment,
// Recommendation; IHI / NHS Improvement tool). TASK-0042 #11: saved under the "Hand-over (SBAR)" encounter type
// (TASK-0043 Initializer; config handover.encounterTypeUuid; empty = a visit note, as before) with the text in the
// visit-note text concept. The first line stays "Hand-over (SBAR)" so old notes (visit-note type) and new ones read the
// same everywhere (template wording needs clinical sign-off; DEFERRED 2026-12-10). Ticked chart facts go under
// Assessment (vitals, results) and Recommendation (this visit's pending orders), as in the clinician note.

export type SbarKey = 'situation' | 'background' | 'assessment' | 'recommendation';
export const SBAR_KEYS: ReadonlyArray<SbarKey> = ['situation', 'background', 'assessment', 'recommendation'];
export const SBAR_HEADINGS: Record<SbarKey, string> = {
  situation: 'Situation',
  background: 'Background',
  assessment: 'Assessment',
  recommendation: 'Recommendation',
};
export const SBAR_TITLE = 'Hand-over (SBAR)';
export type SbarNote = Partial<Record<SbarKey, string>>;

/** Something the clinician wrote (facts alone are not a hand-over). */
export function sbarHasContent(s: SbarNote): boolean {
  return SBAR_KEYS.some((k) => (s[k] ?? '').trim());
}

/** The stored text: title line, then each heading with its text; facts as "- " lines under their heading. */
export function sbarNoteText(s: SbarNote, facts: Array<Pick<ObjectiveFact, 'text' | 'section'>> = []): string {
  const factLines = (sec?: 'plan') => facts.filter((f) => (sec ? f.section === 'plan' : f.section !== 'plan')).map((f) => `- ${f.text}`);
  const parts: Array<string> = [SBAR_TITLE];
  for (const k of SBAR_KEYS) {
    const body = (s[k] ?? '').trim();
    const extra = k === 'assessment' ? factLines() : k === 'recommendation' ? factLines('plan') : [];
    if (body || extra.length) {
      parts.push(`${SBAR_HEADINGS[k]}:${body ? ` ${body}` : ''}`, ...extra);
    }
  }
  return parts.join('\n');
}

/** A stored hand-over note back into its sections (for the notes list / preview), or null when it is not one. */
export function parseSbarText(text: string): SbarNote | null {
  const lines = text.split('\n');
  if (lines[0]?.trim() !== SBAR_TITLE) {
    return null;
  }
  const out: SbarNote = {};
  let cur: SbarKey | null = null;
  for (const line of lines.slice(1)) {
    const hit = SBAR_KEYS.find((k) => line.startsWith(`${SBAR_HEADINGS[k]}:`));
    if (hit) {
      cur = hit;
      out[hit] = line.slice(SBAR_HEADINGS[hit].length + 1).trim();
    } else if (cur) {
      out[cur] = [out[cur], line].filter(Boolean).join('\n');
    }
  }
  return out;
}
