/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import type { AllergyItem } from '../resources/patient-summary.resource';

// TASK-0039 #1: drug–allergy check on the manual order form. The SAME rule as the chart assistant
// (docker/ai-gateway/app/chart_agent.py `allergy_conflict`): a drug hits an allergy when they share a word longer than
// 3 letters, or when both fall in the same drug class. Classes come only from config `allergyClasses`, which
// tools/kb-frontend-config.mjs copies from knowledgebase/clinical/allergy-cross-reactivity.json (no drug names in code).
// The check FLAGS; it never blocks and never decides (the clinician gives an override reason and signs).

export interface AllergyClass {
  name: string;
  /** Lower-case whole words: class members (drug names) and aliases (class names). */
  words: Array<string>;
}

/** Raw knowledgebase shape ({ classes: [{ name, aliases, members, active }] }) or the already-flat list -> classes. */
export function normaliseAllergyClasses(raw: unknown): Array<AllergyClass> {
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray((raw as { classes?: unknown })?.classes)
      ? (raw as { classes: Array<unknown> }).classes
      : [];
  const out: Array<AllergyClass> = [];
  for (const c of list) {
    if (!c || typeof c !== 'object') {
      continue;
    }
    const r = c as { name?: unknown; words?: unknown; members?: unknown; aliases?: unknown; active?: unknown };
    if (r.active === false || typeof r.name !== 'string') {
      continue;
    }
    const words = [r.words, r.members, r.aliases]
      .flatMap((x) => (Array.isArray(x) ? x : []))
      .filter((w): w is string => typeof w === 'string' && w.trim().length > 0)
      .map((w) => w.trim().toLowerCase());
    if (words.length) {
      out.push({ name: r.name, words: Array.from(new Set(words)) });
    }
  }
  return out;
}

/** Same tokens as the gateway's `_words`: lower-case runs of a-z, 0-9 and "+". */
export function words(s: string | undefined): Set<string> {
  return new Set((s ?? '').toLowerCase().match(/[a-z0-9+]+/g) ?? []);
}

function classesOf(text: string | undefined, classes: Array<AllergyClass>): Set<string> {
  const w = words(text);
  const joined = ` ${Array.from(w).join(' ')} `;
  const hit = new Set<string>();
  for (const c of classes) {
    // multi-word aliases ("ace inhibitor") match as a phrase; single words as whole words
    if (
      c.words.some((x) =>
        x.includes(' ') || x.includes('-') ? joined.includes(` ${Array.from(words(x)).join(' ')} `) : w.has(x),
      )
    ) {
      hit.add(c.name);
    }
  }
  return hit;
}

export interface AllergyHit {
  allergy: AllergyItem;
  /** "same" = the drug's own name is in the allergen; "class" = same drug class (class name for the alert). */
  why: 'same' | 'class';
  className?: string;
}

/**
 * Recorded allergies a drug hits (same word > 3 letters, or the same class), most severe first. `names` = every name of
 * the drug the app knows (drug display, generic concept name). Empty when nothing matches or nothing is recorded.
 */
export function allergyHits(
  names: Array<string | undefined>,
  allergies: Array<AllergyItem> | undefined,
  classes: Array<AllergyClass>,
): Array<AllergyHit> {
  const list = allergies ?? [];
  if (!list.length) {
    return [];
  }
  const text = names.filter(Boolean).join(' ');
  const dw = new Set(Array.from(words(text)).filter((w) => w.length > 3));
  const dc = classesOf(text, classes);
  if (!dw.size && !dc.size) {
    return [];
  }
  const rank = { severe: 0, moderate: 1, mild: 2, unknown: 3 } as const;
  const hits: Array<AllergyHit> = [];
  for (const a of list) {
    const aw = Array.from(words(a.allergen)).filter((w) => w.length > 3);
    if (aw.some((w) => dw.has(w))) {
      hits.push({ allergy: a, why: 'same' });
      continue;
    }
    const shared = Array.from(classesOf(a.allergen, classes)).find((c) => dc.has(c));
    if (shared) {
      hits.push({ allergy: a, why: 'class', className: shared });
    }
  }
  return hits.sort(
    (x, y) =>
      Number(y.allergy.highCriticality) - Number(x.allergy.highCriticality) ||
      rank[x.allergy.severity] - rank[y.allergy.severity],
  );
}

/**
 * Override reasons offered when signing a drug that hits an allergy. Common EHR override reasons (Epic / Cerner / NHS
 * ePMA lists; Slight et al., J Am Med Inform Assoc 2019, "reasons for overriding drug-allergy alerts"). Keys are stored
 * words, so the record reads the same in any UI language. Clinical sign-off pending (DEFERRED 2026-12-09, TASK-0039 #1).
 */
export const OVERRIDE_REASONS = [
  'tolerated-before',
  'benefit-outweighs-risk',
  'not-true-allergy',
  'will-monitor',
  'other',
] as const;
export type OverrideReason = (typeof OVERRIDE_REASONS)[number];

export const OVERRIDE_REASON_TEXT: Record<OverrideReason, string> = {
  'tolerated-before': 'Patient has taken this before without a reaction',
  'benefit-outweighs-risk': 'Benefit outweighs the risk',
  'not-true-allergy': 'Not a true allergy (intolerance or side effect)',
  'will-monitor': 'Will give with monitoring',
  other: 'Other',
};

/** The line stored with the order (commentToFulfiller, so the pharmacist reads it too). Max 255 characters. */
export function overrideNote(hits: Array<AllergyHit>, reason: OverrideReason, other?: string): string {
  const allergens = Array.from(new Set(hits.map((h) => h.allergy.allergen))).join(', ');
  const why = reason === 'other' ? (other ?? '').trim() || OVERRIDE_REASON_TEXT.other : OVERRIDE_REASON_TEXT[reason];
  return `Allergy alert overridden (${allergens}): ${why}`.slice(0, 255);
}
