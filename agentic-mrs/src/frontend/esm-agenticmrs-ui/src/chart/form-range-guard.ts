/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useEffect, useMemo, useState } from 'react';
import { restBaseUrl } from '@openmrs/esm-framework';
import { useTrackedSWR } from '../resources/use-tracked-swr';

// BUG-0016 (follow-up): check a form's number answers against the CONCEPT's absolute range before the form engine
// POSTs the encounter, and mark the field. Why here: esm-form-engine-app 13.0.1 only validates numbers against the form
// schema's own questionOptions.min/max (checked in its bundle: it never reads the concept's hiAbsolute/lowAbsolute),
// and it has no pre-save hook. So the phone reads the same schema (/o3/forms/{uuid}) and the concepts' ranges from the
// server, and stops the engine's submit (capture phase on the host, before the engine's own React handler) only when a
// number is outside the range. No range is written in our code: hiAbsolute/lowAbsolute come from the server; the
// server still refuses on its own (form-errors.ts words) if this check could not run (ranges not loaded yet).

export interface NumberQuestion {
  /** Field id = the engine's <input id>. */
  id: string;
  /** Concept reference as in the schema: a uuid or "SOURCE:CODE". */
  concept: string;
  label?: string;
}

export interface ConceptRange {
  uuid: string;
  display?: string;
  hiAbsolute?: number | null;
  lowAbsolute?: number | null;
  units?: string | null;
  mappings?: Array<{ display?: string }>;
}

export interface RangeProblem {
  id: string;
  label: string;
  value: number;
  side: 'high' | 'low';
  limit: number;
  units?: string;
}

interface RawQuestion {
  id?: string;
  label?: string;
  type?: string;
  questions?: Array<RawQuestion>;
  questionOptions?: { rendering?: string; concept?: string };
}
interface RawSchema {
  pages?: Array<{ sections?: Array<{ questions?: Array<RawQuestion> }> }>;
}

/** Number questions with a concept, from the server's form schema (obs groups walked). */
export function numberQuestions(schema: RawSchema | undefined): Array<NumberQuestion> {
  const out: Array<NumberQuestion> = [];
  const walk = (qs: Array<RawQuestion> = []) => {
    for (const q of qs) {
      if (q.questions?.length) {
        walk(q.questions);
      }
      if (q.id && q.questionOptions?.rendering === 'number' && q.questionOptions.concept) {
        out.push({ id: q.id, concept: q.questionOptions.concept, label: q.label });
      }
    }
  };
  for (const p of schema?.pages ?? []) {
    for (const s of p.sections ?? []) {
      walk(s.questions);
    }
  }
  return out;
}

const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase();

/** The concept a schema reference points to: by uuid, or by a "SOURCE:CODE" mapping. */
export function conceptFor(ref: string, concepts: Array<ConceptRange>): ConceptRange | undefined {
  const r = norm(ref);
  return concepts.find((c) => norm(c.uuid) === r) ?? concepts.find((c) => (c.mappings ?? []).some((m) => m.display && norm(m.display) === r));
}

/** Compare typed numbers with the concept ranges. Empty / non-numbers are left to the engine. */
export function rangeProblems(
  answers: Array<{ id: string; raw: string; label?: string }>,
  questions: Array<NumberQuestion>,
  concepts: Array<ConceptRange>,
): Array<RangeProblem> {
  const out: Array<RangeProblem> = [];
  for (const a of answers) {
    const q = questions.find((x) => x.id === a.id);
    const raw = a.raw.trim();
    if (!q || !raw) {
      continue;
    }
    const value = Number(raw);
    const c = conceptFor(q.concept, concepts);
    if (!c || !Number.isFinite(value)) {
      continue;
    }
    const label = a.label?.trim() || q.label || c.display || q.id;
    const units = c.units ?? undefined;
    if (typeof c.hiAbsolute === 'number' && value > c.hiAbsolute) {
      out.push({ id: a.id, label, value, side: 'high', limit: c.hiAbsolute, units });
    } else if (typeof c.lowAbsolute === 'number' && value < c.lowAbsolute) {
      out.push({ id: a.id, label, value, side: 'low', limit: c.lowAbsolute, units });
    }
  }
  return out;
}

const CONCEPT_REP = 'custom:(uuid,display,hiAbsolute,lowAbsolute,units,mappings:(display))';

/** The form's number questions and their concepts' ranges (two GETs, only while a form is open). */
export function useFormNumberRanges(formUuid: string, enabled: boolean) {
  const schema = useTrackedSWR<RawSchema, Array<NumberQuestion>>(enabled && formUuid ? `${restBaseUrl}/o3/forms/${encodeURIComponent(formUuid)}` : null, numberQuestions);
  const refs = useMemo(() => [...new Set((schema.data ?? []).map((q) => q.concept))].sort(), [schema.data]);
  const concepts = useTrackedSWR<{ results?: Array<ConceptRange> }, Array<ConceptRange>>(
    enabled && refs.length ? `${restBaseUrl}/concept?references=${refs.map(encodeURIComponent).join(',')}&v=${CONCEPT_REP}` : null,
    (raw) => raw?.results ?? [],
  );
  return { questions: schema.data, concepts: concepts.data };
}

const cssId = (id: string) => (typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id.replace(/([^\w-])/g, '\\$1'));

/**
 * Stop the engine's submit while a number is outside its concept's range; mark those inputs (aria-invalid +
 * aria-describedby -> our message) and focus the first. Attributes only: the engine's DOM tree is not changed.
 * The marks clear as soon as the field is edited.
 */
export function useFormRangeGuard(host: HTMLElement | null, questions: Array<NumberQuestion> | undefined, concepts: Array<ConceptRange> | undefined, messageId: string) {
  const [problems, setProblems] = useState<Array<RangeProblem>>([]);
  useEffect(() => {
    if (!host || !questions?.length || !concepts?.length) {
      return undefined;
    }
    const inputOf = (id: string) => host.querySelector<HTMLInputElement>(`input#${cssId(id)}`);
    const labelOf = (input: HTMLInputElement) => host.querySelector(`label[for="${cssId(input.id)}"]`)?.textContent ?? undefined;
    const unmark = (input: HTMLInputElement) => {
      if (input.getAttribute('data-amrs-range') === 'invalid') {
        input.removeAttribute('data-amrs-range');
        input.setAttribute('aria-invalid', 'false');
        input.removeAttribute('aria-describedby');
      }
    };
    const onSubmit = (e: Event) => {
      const answers = questions
        .map((q) => inputOf(q.id))
        .filter((i): i is HTMLInputElement => Boolean(i))
        .map((i) => ({ id: i.id, raw: i.value, label: labelOf(i) }));
      const found = rangeProblems(answers, questions, concepts);
      setProblems(found);
      if (!found.length) {
        return; // let the engine save
      }
      e.preventDefault();
      e.stopPropagation(); // capture phase on an ancestor: the engine's handler never runs, nothing is POSTed
      found.forEach((p, i) => {
        const input = inputOf(p.id);
        if (input) {
          input.setAttribute('data-amrs-range', 'invalid');
          input.setAttribute('aria-invalid', 'true');
          input.setAttribute('aria-describedby', messageId);
          if (i === 0) {
            input.focus();
          }
        }
      });
    };
    const onInput = (e: Event) => {
      const input = e.target as HTMLInputElement;
      if (input?.getAttribute?.('data-amrs-range') === 'invalid') {
        unmark(input);
        setProblems((xs) => xs.filter((p) => p.id !== input.id));
      }
    };
    host.addEventListener('submit', onSubmit, true);
    host.addEventListener('input', onInput, true);
    return () => {
      host.removeEventListener('submit', onSubmit, true);
      host.removeEventListener('input', onInput, true);
    };
  }, [host, questions, concepts, messageId]);
  return problems;
}
