/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */

// TASK-0038 #12: lab units as people read them. DISPLAY ONLY: the stored unit, the value and the ranges are never
// changed, nothing is converted. "10^3/uL" -> "×10³/µL" (screen reader: "thousand per microlitre"), "uL" -> "µL",
// "umol/L" -> "µmol/L". UCUM's "10*3" is treated like "10^3". Units it does not know are shown as stored.

const SUPERSCRIPT: Record<string, string> = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '-': '⁻' };

/** "10^3" / "10*3" / "x10^3" at the start of a unit or after a space. */
const POWER = /(^|[\s(])(?:[x×*]\s*)?10\s*[\^*]\s*(-?\d{1,2})/g;
/** Micro written with a plain "u" (lab systems): uL, ul, ug, umol, uIU, um, uU. Not "U/L" (enzyme units). */
const MICRO = /(^|[^A-Za-z])u(L|l|g|mol|IU|U|m)(?![A-Za-z])/g;

/** Unit for the screen: "×10³/µL", "µmol/L"; unknown units unchanged; '' / undefined stays as is. */
export function displayUnit(unit: string | undefined): string | undefined {
  if (!unit) {
    return unit;
  }
  return unit
    .replace(POWER, (_m, pre: string, exp: string) => `${pre}×10${exp.split('').map((c) => SUPERSCRIPT[c] ?? c).join('')}`)
    .replace(MICRO, (_m, pre: string, rest: string) => `${pre}µ${rest === 'l' ? 'L' : rest}`)
    // TASK-0044 #5: "kg/m2" (BMI, body surface area) as people read it: "kg/m²"
    .replace(/(^|\/)m2(?![\d.])/g, '$1m²');
}

/** Value + space + display unit (copy guide 4.1), as formatValueUnit. */
export function formatValueDisplayUnit(value: number | string | undefined, unit?: string): string {
  if (value === undefined || value === null || value === '') {
    return '';
  }
  const u = displayUnit(unit);
  return u ? `${value} ${u}` : String(value);
}

const POWER_WORDS: Record<string, string> = { '3': 'thousand', '6': 'million', '9': 'billion', '12': 'trillion' };

/** Unit symbols in words (English, screen readers). Longest match first; anything else is read as written. */
const UNIT_WORDS: Array<[RegExp, string]> = [
  [/^mmHg$/i, 'millimetres of mercury'],
  [/^mmol$/i, 'millimoles'],
  [/^µmol$/i, 'micromoles'],
  [/^nmol$/i, 'nanomoles'],
  [/^pmol$/i, 'picomoles'],
  [/^mol$/i, 'moles'],
  [/^mEq$/i, 'milliequivalents'],
  [/^µIU$/, 'micro international units'],
  [/^mIU$/, 'milli international units'],
  [/^IU$/, 'international units'],
  [/^U$/, 'units'],
  [/^kg$/i, 'kilograms'],
  [/^mg$/i, 'milligrams'],
  [/^µg$/i, 'micrograms'],
  [/^ng$/i, 'nanograms'],
  [/^pg$/i, 'picograms'],
  [/^g$/i, 'grams'],
  [/^dL$/i, 'decilitre'],
  [/^mL$/i, 'millilitre'],
  [/^µL$/i, 'microlitre'],
  [/^fL$/i, 'femtolitres'],
  [/^L$/i, 'litre'],
  [/^mm$/i, 'millimetres'],
  [/^cm$/i, 'centimetres'],
  [/^µm$/i, 'micrometres'],
  [/^m2$|^m²$/i, 'square metre'],
  [/^%$/, 'percent'],
  [/^h$|^hr$/i, 'hour'],
  [/^min$/i, 'minute'],
  [/^s$|^sec$/i, 'second'],
];

function tokenWords(tok: string): string {
  const hit = UNIT_WORDS.find(([rx]) => rx.test(tok));
  return hit ? hit[1] : tok;
}

/** The unit in words for a screen reader: "10^3/uL" -> "thousand per microlitre"; "mmol/L" -> "millimoles per litre". */
export function spokenUnit(unit: string | undefined): string {
  const shown = displayUnit(unit);
  if (!shown) {
    return '';
  }
  let rest = shown.trim();
  const words: Array<string> = [];
  const pow = rest.match(/^×10([⁻⁰¹²³⁴⁵⁶⁷⁸⁹]+)\s*/);
  if (pow) {
    const exp = pow[1]
      .split('')
      .map((c) => Object.keys(SUPERSCRIPT).find((k) => SUPERSCRIPT[k] === c) ?? c)
      .join('');
    words.push(POWER_WORDS[exp] ?? `times ten to the ${exp}`);
    rest = rest.slice(pow[0].length);
  }
  if (rest) {
    const [num, ...den] = rest.split('/');
    if (num) {
      words.push(tokenWords(num.trim()));
    }
    for (const d of den) {
      words.push('per', tokenWords(d.trim()));
    }
  }
  return words.join(' ').replace(/\s+/g, ' ').trim();
}

/** Value + unit in words: "261 thousand per microlitre". */
export function spokenValueUnit(value: number | string | undefined, unit?: string): string {
  if (value === undefined || value === null || value === '') {
    return '';
  }
  const u = spokenUnit(unit);
  return u ? `${value} ${u}` : String(value);
}

/**
 * A unit written in brackets at the end of a concept name: "Serum creatinine (umol/L)", "Weight (kg)", "HbA1c (%)".
 * Only unit-like text (a "/" or "%", or a plain unit symbol): "ALT (SGPT)" keeps its brackets.
 */
const NAME_UNIT =
  /\s*\(\s*(?:[^()]*[/%][^()]*|kg|g|mg|µg|ug|ng|cm|mm|mmHg|m|L|mL|dL|fL|pg|IU|U|°C|bpm|years?|weeks?|days?)\s*\)\s*$/;

/**
 * BUG-0050 (TASK-0039 #12): the name a clinician reads for a lab test. The knowledgebase short name (`labDisplayNames`,
 * concept uuid -> "HbA1c") wins; otherwise the concept name without a trailing unit in brackets ("Serum creatinine
 * (umol/L)" -> "Serum creatinine"), since the unit is always shown with the value. DISPLAY ONLY.
 */
export function labShortName(
  name: string | undefined,
  conceptUuid?: string,
  labDisplayNames?: Record<string, string>,
): string {
  const short = conceptUuid ? labDisplayNames?.[conceptUuid] : undefined;
  if (short) {
    return short;
  }
  const n = (name ?? '').trim();
  const stripped = n.replace(NAME_UNIT, '').trim();
  return stripped || n;
}
