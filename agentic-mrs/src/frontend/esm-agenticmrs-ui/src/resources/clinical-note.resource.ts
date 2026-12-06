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
import type { ResultItem } from './chart-lists.resource';
import { type AiProvenance, type VisitNoteConfig, type VisitNotePayload, aiMarkerComment } from './notes.resource';
import type { ObservationItem, VitalsSummary } from './patient-summary.resource';

// Clinician note (TASK-0020, docs/design/screens/notes.md "Clinician note"). One Visit Note encounter, same as a free
// note: the WHOLE note is one obs of the note concept (CIEL 162169) with plain section headings, so the stock O3 notes
// widget and our list show it unchanged. Sections that have an EXISTING concept configured
// (visitNote.sectionConcepts) are also stored as their own obs. No new concepts; nothing is inferred: the Objective
// facts are copied, as shown, from the chart's latest vitals and the lab system's flags.

export type NoteSectionKey = 'subjective' | 'objective' | 'assessment' | 'reasoning' | 'plan';
export const NOTE_SECTIONS: ReadonlyArray<NoteSectionKey> = ['subjective', 'objective', 'assessment', 'reasoning', 'plan'];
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

/** One read-only line the clinician may include in Objective (default: included). */
export interface ObjectiveFact {
  id: string;
  kind: 'vitals' | 'lab';
  text: string;
  level?: FlagLevel;
}

/** Section text with the chosen facts in front of the typed Objective text. */
export function objectiveText(typed: string | undefined, facts: Array<ObjectiveFact>): string {
  return [...facts.map((f) => f.text), (typed ?? '').trim()].filter(Boolean).join('\n');
}

/** "Subjective:\n…\n\nObjective:\n…" for every section that has text. */
export function composeNoteText(note: ClinicalNote, facts: Array<ObjectiveFact> = []): string {
  const parts: Array<string> = [];
  for (const k of NOTE_SECTIONS) {
    const body = k === 'objective' ? objectiveText(note.objective, facts) : (note[k] ?? '').trim();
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
    const key = m ? (NOTE_SECTIONS.find((k) => SECTION_HEADINGS[k].toLowerCase() === m[1].toLowerCase()) ?? null) : null;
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
    { concept: cfg.noteConceptUuid, value: composeNoteText(args.note, args.facts), ...(args.ai ? { comment: aiMarkerComment(args.ai) } : {}) },
  ];
  for (const k of NOTE_SECTIONS) {
    const concept = cfg.sectionConcepts?.[k];
    const value = k === 'objective' ? objectiveText(args.note.objective, args.facts) : (args.note[k] ?? '').trim();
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
    ...(args.providerUuid ? { encounterProviders: [{ provider: args.providerUuid, encounterRole: cfg.encounterRoleUuid }] } : {}),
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
  maxLabs?: number;
}): Array<ObjectiveFact> {
  const facts: Array<ObjectiveFact> = [];
  const labels = args.unitLabels ?? {};
  const latest = args.vitals?.latest ?? {};
  const parts: Array<string> = [];
  const sys = latest.systolicBloodPressure;
  const dia = latest.diastolicBloodPressure;
  if (sys && dia) {
    parts.push(`BP ${sys.value}/${dia.value}${sys.unit ? ` ${unitOf(sys, labels)}` : ''}`);
  }
  for (const [key, label] of VITAL_ORDER) {
    const o = latest[key];
    if (o) {
      const word = args.flagWord(flagLevel(o.interpretationCode, args.criticalCodes));
      parts.push(`${label} ${formatValueUnit(o.value, unitOf(o, labels))}${word ? ` (${word})` : ''}`);
    }
  }
  if (parts.length) {
    facts.push({ id: 'vitals', kind: 'vitals', text: `Vitals (${args.when(args.vitals?.lastRecorded)}): ${parts.join(', ')}` });
  }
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
      text: `${r.name} ${formatValueUnit(r.value, r.unit)} (${args.flagWord(level)}${range}) · ${args.when(r.effective)}`,
    });
    if (facts.filter((f) => f.kind === 'lab').length >= (args.maxLabs ?? 6)) {
      break;
    }
  }
  return facts;
}
