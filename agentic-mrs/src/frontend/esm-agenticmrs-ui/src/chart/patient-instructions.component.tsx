/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useMemo, useRef } from 'react';
import { formatAmount } from '../utils/amount';
import useSWR from 'swr';
import { restBaseUrl, useConfig } from '@openmrs/esm-framework';
import { useTranslation } from '../utils/i18n';
import { startOfTomorrow } from '../resources/clinical-note.resource';
import { openmrsFetch, useSession } from '../utils/server-text';
import { readAllowed } from '../shell/button-privileges';
import type { SessionUserLike } from '../assistant/privileges';
import type { AgenticConfig } from '../config-schema';
import { Alert, AlertBadge } from '../components/alert.component';
import { type BannerPatient, displayName } from '../components/patient-banner-compact.component';
import { EmptyNote, SectionError } from '../components/section.component';
import { Button, Card, kitStyles } from '../kit/primitives.component';
import { Segmented, SkeletonList, SwitchRow } from '../kit/collections.component';
import { Sheet, showToast } from '../kit/overlays.component';
import { type AllergyItem, useActiveVisit, useAllergies } from '../resources/patient-summary.resource';
import { usePatientAppointments } from '../resources/appointments.resource';
import { useTrackedSWR } from '../resources/use-tracked-swr';
import { formatAge, formatDisplayDate } from '../utils/format';
import { useAllergyStatus, type AllergyStatus } from '../resources/allergies.resource';
import {
  HI_AS_NEEDED,
  HI_GAPS,
  HI_SUMMARY,
  type PatientLang,
  type PatientPrintOptions,
  hindiCount,
  hindiDuration,
  hindiFrequency,
  hindiQuantity,
  hindiRoute,
  printLangAttrs,
  usePatientPrintOptions,
} from './patient-language';
import styles from './chart.scss';

// TASK-0038 #15 "For the patient": the active medicines as plain-language take-home instructions ("Take 2 tablets
// (650 mg) by mouth, 3 times a day, for 30 days."), built ONLY from the order's structured fields (no AI, no new
// clinical rule: the tablet count is the dose divided by the drug's own strength, shown only when it is a whole or half
// tablet; otherwise the dose is shown as ordered). Read-only: Print / save PDF (the WebView's print) and Share (the
// phone's share sheet). Nothing is written, nothing is sent to a portal. India-first: a printed Rx is what patients take
// home. Patient copy wording needs clinical sign-off (DEFERRED 2026-12-09, TASK-0038).

interface RawRxOrder {
  uuid: string;
  dateActivated?: string;
  voided?: boolean;
  action?: string;
  drug?: { display?: string; strength?: string | null; dosageForm?: { display?: string } | null } | null;
  concept?: { display?: string } | null;
  dose?: number | null;
  doseUnits?: { display?: string } | null;
  route?: { display?: string } | null;
  frequency?: { display?: string } | null;
  duration?: number | null;
  durationUnits?: { display?: string } | null;
  quantity?: number | null;
  quantityUnits?: { display?: string } | null;
  asNeeded?: boolean | null;
  asNeededCondition?: string | null;
  orderer?: { uuid?: string; display?: string } | null;
}

export interface RxLine {
  uuid: string;
  name: string;
  /** "Take 2 tablets (650 mg) by mouth, 3 times a day, for 30 days." */
  instruction: string;
  /** "30 tablets" */
  total?: string;
  /** TASK-0039 #11: the quantity is in packs (Box, Pack, Strip…): printed as written, flagged for the clinician. */
  totalInPacks?: boolean;
  /** TASK-0039 #11: generic name (the drug's concept), printed in CAPITALS per IMC Regulations 2002 §1.5. */
  generic?: string;
  started?: string;
  prescriber?: string;
  /** TASK-0041 #1: the ordering provider's uuid (groups lines per prescriber on the print). */
  prescriberUuid?: string;
}

const REP =
  'custom:(uuid,dateActivated,voided,action,drug:(display,strength,dosageForm:(display)),concept:(display),dose,doseUnits:(display),route:(display),frequency:(display),duration,durationUnits:(display),quantity,quantityUnits:(display),asNeeded,asNeededCondition,orderer:(uuid,display))';

/** Common unit names as patients read them. Unknown units: lower case, as stored. */
const UNIT_SHORT: Array<[RegExp, string]> = [
  [/^milligrams?$/i, 'mg'],
  [/^micrograms?$/i, 'mcg'],
  [/^grams?$/i, 'g'],
  [/^millilit(?:er|re)s?$/i, 'ml'],
  [/^international units?$/i, 'units'],
  [/^units?$/i, 'units'],
];

function unitShort(u?: string): string {
  if (!u) {
    return '';
  }
  const hit = UNIT_SHORT.find(([rx]) => rx.test(u.trim()));
  return hit ? hit[1] : u.trim().toLowerCase();
}

const FREQ: Array<[RegExp, string | ((m: RegExpMatchArray) => string)]> = [
  [/^(?:once daily|once a day|daily|od|qd)$/i, 'once a day'],
  [/^(?:twice daily|twice a day|bd|bid)$/i, '2 times a day'],
  [/^(?:thrice daily|three times daily|three times a day|tds|tid)$/i, '3 times a day'],
  [/^(?:four times daily|four times a day|qid|qds)$/i, '4 times a day'],
  [/^every (\d+) hours?$/i, (m) => `every ${m[1]} hours`],
  [/^(?:at bedtime|nightly|hs|once daily at bedtime)$/i, 'at bedtime'],
  [/^once daily in the morning$|^in the morning$/i, 'in the morning'],
  [/^(?:once weekly|weekly|once a week)$/i, 'once a week'],
  [/^(?:immediately|stat)$/i, 'one time, right away'],
  [/^once$/i, 'one time'],
];

export function plainFrequency(f?: string): string {
  if (!f) {
    return '';
  }
  const s = f.trim();
  for (const [rx, out] of FREQ) {
    const m = s.match(rx);
    if (m) {
      return typeof out === 'string' ? out : out(m);
    }
  }
  return s.toLowerCase();
}

const ROUTE: Array<[RegExp, { verb: string; how: string }]> = [
  [/^oral|^by mouth|^po$/i, { verb: 'Take', how: 'by mouth' }],
  [/^sublingual/i, { verb: 'Take', how: 'under the tongue' }],
  [/^topical|^cutaneous|^dermal/i, { verb: 'Use', how: 'on the skin' }],
  [/^inhal/i, { verb: 'Use', how: 'by breathing it in' }],
  [/^nasal|^intranasal/i, { verb: 'Use', how: 'in the nose' }],
  [/^ophthalmic|^eye/i, { verb: 'Use', how: 'in the eye' }],
  [/^otic|^ear/i, { verb: 'Use', how: 'in the ear' }],
  [/^rectal/i, { verb: 'Use', how: 'in the back passage (rectum)' }],
  [/^vaginal/i, { verb: 'Use', how: 'in the vagina' }],
  [/^subcutaneous/i, { verb: 'Have', how: 'as an injection under the skin' }],
  [/^intramuscular/i, { verb: 'Have', how: 'as an injection into a muscle' }],
  [/^intravenous/i, { verb: 'Have', how: 'through a drip into a vein' }],
];

function plainRoute(r?: string): { verb: string; how: string } {
  if (!r) {
    return { verb: 'Take', how: '' };
  }
  const hit = ROUTE.find(([rx]) => rx.test(r.trim()));
  return hit ? hit[1] : { verb: 'Use', how: `(${r.trim().toLowerCase()})` };
}

const plural = (n: number, word: string) => (n === 1 ? word : /(?:s|x|ch|sh)$/i.test(word) ? `${word}es` : `${word}s`);
/** BUG-0407: exactly as ordered (0.125 mg must never read 0.13 mg). */
const num = (n: number) => formatAmount(n);

/** Whole or half tablets/capsules from dose ÷ the drug's strength (same unit only), else undefined. */
function formCount(dose: number, doseUnit: string, strength?: string | null, form?: string): { n: number; word: string } | undefined {
  const f = form?.trim().toLowerCase();
  if (!strength || !f || !/^(?:tablet|capsule)s?$/.test(f)) {
    return undefined;
  }
  const m = strength.trim().match(/^(\d+(?:\.\d+)?)\s*([a-zµ]+)\b/i);
  if (!m || unitShort(m[2]) !== doseUnit) {
    return undefined;
  }
  const n = dose / Number(m[1]);
  const word = f.replace(/s$/, '');
  return n > 0 && n <= 10 && Number.isInteger(n * 2) && !(n === 10 && !Number.isInteger(n)) ? { n, word } : undefined;
}

function englishCount(n: number, word: string): string {
  if (Number.isInteger(n)) {
    return `${n} ${plural(n, word)}`;
  }
  return n === 0.5 ? `half a ${word}` : `${Math.floor(n)} and a half ${plural(2, word)}`;
}

/**
 * One order -> the patient line. Every word comes from the order's coded fields; missing parts are left out.
 * TASK-0044 #7: `lang` 'hi' builds the same parts in Hindi (draft phrase tables, patient-language.ts); words the tables
 * don't know (an unusual route or frequency) are shown as stored.
 */
export function plainInstruction(o: RawRxOrder, lang: PatientLang = 'en'): string {
  const { verb, how } = plainRoute(o.route?.display);
  const doseUnit = unitShort(o.doseUnits?.display);
  let amount = '';
  let amountHi = '';
  if (typeof o.dose === 'number' && o.dose > 0) {
    const asFormUnit = /^(?:tablet|capsule|puff|drop)s?$/i.test(o.doseUnits?.display ?? '');
    const formWord = (o.doseUnits?.display ?? '').toLowerCase().replace(/s$/, '');
    const tablets = asFormUnit ? undefined : formCount(o.dose, doseUnit, o.drug?.strength, o.drug?.dosageForm?.display);
    const raw = `${num(o.dose)}${doseUnit ? ` ${doseUnit}` : ''}`;
    if (asFormUnit) {
      amount = `${num(o.dose)} ${plural(o.dose, formWord)}`;
      amountHi = hindiCount(o.dose, formWord);
    } else if (tablets) {
      amount = `${englishCount(tablets.n, tablets.word)} (${num(o.dose)} ${doseUnit})`;
      amountHi = `${hindiCount(tablets.n, tablets.word)} (${num(o.dose)} ${doseUnit})`;
    } else {
      amount = raw;
      amountHi = raw;
    }
  }
  const freq = plainFrequency(o.frequency?.display);
  const hasDur = typeof o.duration === 'number' && o.duration > 0 && Boolean(o.durationUnits?.display);
  const durUnit = (o.durationUnits?.display ?? '').toLowerCase().replace(/s$/, '');
  if (lang === 'hi') {
    const r = hindiRoute(how, verb);
    const needed = o.asNeeded ? (o.asNeededCondition?.trim() ? `${HI_AS_NEEDED} (${o.asNeededCondition.trim()})` : HI_AS_NEEDED) : '';
    const head = [amountHi, r.how, r.verb].filter(Boolean).join(' ');
    const parts = [head, freq ? hindiFrequency(freq) : '', hasDur ? hindiDuration(num(o.duration!), durUnit) : '', needed];
    return `${parts.filter(Boolean).join(', ')}।`;
  }
  const dur = hasDur ? `for ${num(o.duration!)} ${plural(o.duration!, durUnit)}` : '';
  const needed = o.asNeeded
    ? o.asNeededCondition
      ? `only when needed for ${o.asNeededCondition.trim()}`
      : 'only when needed'
    : '';
  const head = [verb, amount, how].filter(Boolean).join(' ');
  return `${[head, freq, dur, needed].filter(Boolean).join(', ')}.`;
}

export function toRxLines(rows: Array<RawRxOrder> | undefined, lang: PatientLang = 'en'): Array<RxLine> {
  return (rows ?? [])
    .filter((o) => !o.voided && o.action !== 'DISCONTINUE')
    .sort((a, b) => (b.dateActivated ?? '').localeCompare(a.dateActivated ?? ''))
    .map((o) => {
      const q =
        typeof o.quantity === 'number' && o.quantity > 0 && o.quantityUnits?.display
          ? lang === 'hi'
            ? hindiQuantity(o.quantity, o.quantityUnits.display) // BUG-0074: "कुल: 30 गोलियाँ", not "30 tablets"
            : `${num(o.quantity)} ${plural(o.quantity, o.quantityUnits.display.toLowerCase().replace(/s$/, ''))}`
          : undefined;
      return {
        uuid: o.uuid,
        name: o.drug?.display || o.concept?.display || '',
        ...(o.concept?.display ? { generic: o.concept.display } : {}),
        instruction: plainInstruction(o, lang),
        ...(q ? { total: q } : {}),
        ...(q && /^(?:box|pack|packet|strip|bottle|carton|kit)/i.test(o.quantityUnits?.display ?? '')
          ? { totalInPacks: true }
          : {}),
        ...(o.dateActivated ? { started: o.dateActivated } : {}),
        ...(o.orderer?.display ? { prescriber: o.orderer.display.replace(/^.*?\s-\s/, '') } : {}),
        ...(o.orderer?.uuid ? { prescriberUuid: o.orderer.uuid } : {}),
      };
    });
}

/** Active drug orders with the drug's strength and form (for the tablet count). */
export function useRxLines(patientUuid: string, enabled: boolean, lang: PatientLang = 'en') {
  const config = useConfig<AgenticConfig>();
  const cs = config?.orders?.careSettingUuid;
  const type = config?.orders?.drugOrderTypeUuid;
  return useTrackedSWR<{ results?: Array<RawRxOrder> }, Array<RxLine>>(
    enabled && patientUuid && cs
      ? `${restBaseUrl}/order?patient=${patientUuid}&careSetting=${cs}&status=ACTIVE${type ? `&orderType=${type}` : ''}&limit=100&v=${REP}`
      : null,
    (raw) => toRxLines(raw?.results, lang),
  );
}

export const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

/**
 * BUG-0545: a paper says plainly which part did not load (or is older than a save); it never leaves it out in silence.
 * `…Some`: there is a list, but it may not be all. English defaults: safety text, also when a caller passes no words.
 */
export const PAPER_GAPS = {
  allergies: 'Allergies did not load. Tell the doctor or pharmacist about any allergy.',
  allergiesSome: 'There may be more allergies: the list did not load completely.',
  diagnoses: 'The diagnoses did not load, so they are not on this paper.',
  nextVisit: 'The next visit did not load. Ask us for the date.',
  regNo: 'did not load',
  medicines: 'Medicines did not load. Do not use this paper as the medicine list.',
  medicinesSome: 'Some medicines may be missing or changed. Do not use this paper as the medicine list.',
  howToTake: 'How to take the medicines did not load. Ask the doctor or pharmacist before you go.',
  course: 'The saved course in hospital did not load.',
  record: 'The newest entries of this visit did not load. Something may be missing on this paper.',
};
export type PaperGap = keyof typeof PAPER_GAPS;
/** `loading` = the answer is still to come: said on the paper, not on the screen (it would only flash there). */
export type PaperGaps = Partial<Record<PaperGap, 'failed' | 'loading'>>;
type PaperRead = { data?: unknown; error?: unknown; updating?: boolean; isLoading?: boolean };

/** Which gap this read leaves: nothing of it (`gone`), or a part of it (`some`); {} = loaded and current. */
export function gapOf(r: PaperRead, gone: PaperGap, some: PaperGap = gone): PaperGaps {
  if (r.data === undefined) {
    return { [gone]: r.error ? 'failed' : 'loading' };
  }
  return r.error || r.updating ? { [some]: r.error ? 'failed' : 'loading' } : {};
}
/** The preview on the phone: what is still loading is not said yet. */
export const gapsOnScreen = (g: PaperGaps | undefined): PaperGaps => Object.fromEntries(Object.entries(g ?? {}).filter(([, v]) => v === 'failed'));
type GapWords = { gaps?: Record<PaperGap, string> };
export const gapText = (w: GapWords, k: PaperGap) => w.gaps?.[k] ?? PAPER_GAPS[k];
/** The sentences for these parts of the paper that did not load. */
export const gapLines = (g: PaperGaps | undefined, w: GapWords, keys: Array<PaperGap>) => keys.filter((k) => g?.[k]).map((k) => gapText(w, k));

/** The registration number of a prescriber did not load: said on the phone too, so that Try again can be tapped. */
export const regNoGapLine = (list: Array<RxPrescriber> | undefined, w: GapWords & { regNo?: string }): Array<string> =>
  list?.some((p) => p.notLoaded) ? [`${w.regNo ?? 'Reg. No.'}: ${gapText(w, 'regNo')}`] : [];

export function usePaperGapWords(): Record<PaperGap, string> {
  const { t } = useTranslation();
  return {
    allergies: t('gapAllergies', PAPER_GAPS.allergies),
    allergiesSome: t('gapAllergiesSome', PAPER_GAPS.allergiesSome),
    diagnoses: t('gapDiagnoses', PAPER_GAPS.diagnoses),
    nextVisit: t('gapNextVisit', PAPER_GAPS.nextVisit),
    regNo: t('gapRegNo', PAPER_GAPS.regNo),
    medicines: t('gapMedicines', PAPER_GAPS.medicines),
    medicinesSome: t('gapMedicinesSome', PAPER_GAPS.medicinesSome),
    howToTake: t('gapHowToTake', PAPER_GAPS.howToTake),
    course: t('gapCourse', PAPER_GAPS.course),
    record: t('gapRecord', PAPER_GAPS.record),
  };
}

export interface RxHeader {
  /** BUG-0545: parts of the paper that did not load. */
  gaps?: PaperGaps;
  clinic?: string;
  patientName: string;
  patientId?: string;
  ageSex?: string;
  date: string;
  allergies: Array<string>;
  allergiesUnknown?: boolean;
  /**
   * TASK-0044 #4: the recorded allergy status. 'none' = "No known allergies" was recorded; 'unknown' / absent = nobody
   * has asked (printed as "not checked yet", never as "no allergies").
   */
  allergyStatus?: AllergyStatus;
  /**
   * TASK-0039 #11: the signed-in clinician (the referral letter's author; the Rx uses `prescribers` = the orderers): name, qualification, registration
   * number and council, from the provider record (knowledgebase credentialed-staff attributes). Indian prescription
   * essentials: IMC (Professional Conduct, Etiquette and Ethics) Regulations 2002 §1.4.2 (registration number on
   * prescriptions) and §1.5 (generic names), NMC Registered Medical Practitioner (Professional Conduct) Regulations 2023,
   * Drugs and Cosmetics Rules 1945 r.65 (prescription: prescriber, patient, date, signature).
   */
  prescriber?: RxPrescriber;
  /**
   * TASK-0041 #1: the prescription is headed by the clinician(s) who ORDERED the medicines (the order's orderer), never
   * by whoever prints it (IMC Regulations 2002 §1.4.2; Drugs and Cosmetics Rules 1945 r.65: the prescriber signs). One
   * orderer → one header block; several → one block (with its own lines and signature line) per prescriber. When set,
   * it replaces `prescriber` on the Rx print and share text (the referral letter keeps `prescriber` = the referrer).
   */
  prescribers?: Array<RxPrescriber>;
  /** TASK-0041 #1: the signed-in user when they are not the (only) prescriber: small footer "Printed by …, date". */
  printedBy?: { name: string; date: string };
  /** "For: Essential hypertension, Type 2 diabetes" (this visit's diagnoses). */
  diagnoses?: Array<string>;
  /** Next booked appointment (display date). */
  nextVisit?: string;
}

export interface RxPrescriber {
  /** Provider uuid (the order's orderer), when known. */
  uuid?: string;
  name?: string;
  qualification?: string;
  registration?: string;
  authority?: string;
  /** BUG-0545: the provider record did not load, so nobody knows whether there is a registration number. */
  notLoaded?: boolean;
}

/**
 * TASK-0041 #1: the prescriber blocks for the print: one per distinct orderer (in the order lines appear), filled from
 * the provider records when loaded, else the orderer's name as written on the order. Lines without an orderer fall back
 * to `fallback` (the signed-in clinician, as before) only when NO line has an orderer.
 */
export function rxPrescribers(
  lines: Array<Pick<RxLine, 'prescriber' | 'prescriberUuid'>>,
  records: Record<string, RxPrescriber | undefined> | undefined,
  fallback?: RxPrescriber,
): Array<RxPrescriber> {
  const out: Array<RxPrescriber> = [];
  const seen = new Set<string>();
  for (const l of lines) {
    const key = l.prescriberUuid || (l.prescriber ? `name:${l.prescriber}` : '');
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    const rec = l.prescriberUuid ? records?.[l.prescriberUuid] : undefined;
    out.push({ ...(l.prescriberUuid ? { uuid: l.prescriberUuid } : {}), ...rec, name: rec?.name || l.prescriber, ...(records && l.prescriberUuid && !rec ? { notLoaded: true } : {}) });
  }
  return out.length ? out : fallback?.name ? [fallback] : [];
}

/** Which prescriber block a line belongs to (index into `rxPrescribers(...)`). */
function blockOf(l: Pick<RxLine, 'prescriber' | 'prescriberUuid'>, blocks: Array<RxPrescriber>): number {
  const i = blocks.findIndex((b) => (l.prescriberUuid ? b.uuid === l.prescriberUuid : b.name === l.prescriber));
  return i < 0 ? 0 : i;
}

/** Everything a printed Indian prescription needs that is missing (for the clinician's hint; empty = complete). */
export function rxMissing(h: RxHeader): Array<'qualification' | 'registration'> {
  if (h.prescriber?.notLoaded) {
    return []; // BUG-0545: not loaded is not "not set"
  }
  return [
    !h.prescriber?.qualification ? ('qualification' as const) : null,
    !h.prescriber?.registration ? ('registration' as const) : null,
  ].filter(Boolean) as Array<'qualification' | 'registration'>;
}

/** Self-contained printable page (A5/A4, black on white, large text). Every value is HTML-escaped. */
export type RxWords = Record<
  'title' | 'allergies' | 'noAllergies' | 'total' | 'prescriber' | 'keep' | 'signature',
  string
> &
  Partial<Record<'regNo' | 'diagnosis' | 'nextVisit' | 'date' | 'printedBy' | 'allergiesUnknown', string>> &
  GapWords;

/** English default when the caller passes no "not checked" words (safety text: never fall back to "no allergies"). */
export const ALLERGIES_UNKNOWN_EN = 'Allergies: not checked yet. Tell the doctor or pharmacist about any allergy.';

/**
 * TASK-0044 #4: the allergy line on every patient print / share text. The list; else "No known allergies" only when that
 * was recorded (status 'none'); else "not checked yet" (unknown, or the status didn't load).
 */
export function allergyLine(
  h: Pick<RxHeader, 'allergies' | 'allergyStatus' | 'gaps'>,
  w: { allergies: string; noAllergies: string; allergiesUnknown?: string } & GapWords,
): string {
  if (h.allergies.length) {
    return [`${w.allergies}: ${h.allergies.join(', ')}`, ...gapLines(h.gaps, w, ['allergiesSome'])].join('. ');
  }
  if (h.gaps?.allergies) {
    return gapText(w, 'allergies');
  }
  return h.allergyStatus === 'none' ? w.noAllergies : (w.allergiesUnknown ?? ALLERGIES_UNKNOWN_EN);
}

/** "AMOXICILLIN" (generic, capitals) and the product as dispensed when it says more ("Amoxicillin 500 mg capsule"). */
export function rxNameParts(l: Pick<RxLine, 'name' | 'generic'>): { generic: string; product?: string } {
  const generic = (l.generic || l.name).toUpperCase();
  return l.generic && l.name && l.name.toUpperCase() !== generic ? { generic, product: l.name } : { generic };
}

export function rxPrintHtml(h: RxHeader, lines: Array<RxLine>, words: RxWords, opts?: Partial<PatientPrintOptions>): string {
  const la = printLangAttrs(opts);
  const blocks = h.prescribers?.length ? h.prescribers : h.prescriber?.name ? [h.prescriber] : [];
  const several = blocks.length > 1;
  const line = (l: RxLine, i: number) => {
    const nm = rxNameParts(l);
    return `<li><p class="n">${i + 1}. ${esc(nm.generic)}${nm.product ? ` <span class="pr">(${esc(nm.product)})</span>` : ''}</p><p class="i">${esc(l.instruction)}</p>${l.total ? `<p class="m">${esc(words.total)}: ${esc(l.total)}</p>` : ''}${l.prescriber && !h.prescribers?.length && l.prescriber !== h.prescriber?.name ? `<p class="m">${esc(words.prescriber)}: ${esc(l.prescriber)}</p>` : ''}</li>`;
  };
  const docBlock = (pr: RxPrescriber | undefined) =>
    pr?.name
      ? `<p class="d"><b>${esc(pr.name)}</b>${pr.qualification ? `, ${esc(pr.qualification)}` : ''}</p>${pr.registration || pr.notLoaded ? `<p class="m">${esc(words.regNo ?? 'Reg. No.')}: ${esc(pr.registration ?? gapText(words, 'regNo'))}${pr.authority ? ` (${esc(pr.authority)})` : ''}</p>` : ''}`
      : '';
  const sign = (pr: RxPrescriber | undefined) =>
    `<p class="s">${esc(words.signature)}${pr?.name ? `<br>${esc(pr.name)}` : ''}</p>`;
  // One prescriber: header block + one list + one signature. Several: one section per prescriber (block, own lines
  // numbered from 1, own signature line), so every medicine sits under the clinician who ordered it.
  const body = several
    ? blocks
        .map((pr, bi) => {
          const mine = lines.filter((l) => blockOf(l, blocks) === bi);
          return mine.length
            ? `<section class="b">${docBlock(pr)}<ol>${mine.map(line).join('')}</ol>${sign(pr)}</section>`
            : '';
        })
        .join('')
    : `<ol>${lines.map(line).join('')}</ol>`;
  const gap = (keys: Array<PaperGap>) => gapLines(h.gaps, words, keys).map((l) => `<p class="p"><b>${esc(l)}</b></p>`).join('');
  const printed = h.printedBy?.name
    ? `<p class="m">${esc(words.printedBy ?? 'Printed by')} ${esc(h.printedBy.name)}, ${esc(h.printedBy.date)}</p>`
    : '';
  return `<!doctype html><html lang="${la.lang}"><head><meta charset="utf-8"><title>${esc(words.title)} - ${esc(h.patientName)}</title><style>
@page{size:A5;margin:12mm}body{font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",sans-serif;color:#000;background:#fff;margin:0}
h1{font-size:20px;margin:0 0 2px}header{border-bottom:2px solid #000;padding-bottom:8px;margin-bottom:10px}.d{margin:2px 0}.pr{font-weight:400}
.c{font-weight:700;font-size:16px}.p{margin:2px 0}.a{border:2px solid #000;padding:6px 8px;margin:8px 0;font-weight:700}
ol{list-style:none;padding:0;margin:0}li{border-bottom:1px solid #999;padding:8px 0;break-inside:avoid}.b{margin:12px 0;break-inside:avoid-page}
.n{font-weight:700;margin:0}.i{font-size:17px;margin:4px 0}.m{margin:0;font-size:13px}footer{margin-top:16px;font-size:13px}
.s{margin-top:28px;border-top:1px solid #000;width:60%;padding-top:4px}${la.extraCss}
</style></head><body><header>${h.clinic ? `<p class="c">${esc(h.clinic)}</p>` : ''}${several ? '' : docBlock(blocks[0])}<h1>${esc(words.title)}</h1>
<p class="p"><b>${esc(h.patientName)}</b>${h.patientId ? ` · ${esc(h.patientId)}` : ''}${h.ageSex ? ` · ${esc(h.ageSex)}` : ''}</p><p class="p">${words.date ? `${esc(words.date)}: ` : ''}${esc(h.date)}</p>${h.diagnoses?.length ? `<p class="p">${esc(words.diagnosis ?? 'For')}: ${esc(h.diagnoses.join(', '))}</p>` : ''}${gap(['diagnoses'])}</header>
<p class="a">${esc(allergyLine(h, words))}</p>
${gap(['medicinesSome'])}${body}${h.nextVisit ? `<p class="p"><b>${esc(words.nextVisit ?? 'Next visit')}: ${esc(h.nextVisit)}</b></p>` : ''}${gap(['nextVisit'])}${several ? '' : sign(blocks[0])}<footer>${esc(words.keep)}${printed}</footer></body></html>`;
}

/** Plain text for the phone's share sheet (WhatsApp / SMS): same lines as the print. */
export function rxShareText(
  h: RxHeader,
  lines: Array<RxLine>,
  words: { title: string; allergies: string; noAllergies: string; allergiesUnknown?: string; total: string; nextVisit?: string; regNo?: string } & GapWords,
): string {
  return [
    `${words.title} - ${h.patientName}${h.clinic ? ` (${h.clinic})` : ''}`,
    h.date,
    allergyLine(h, words),
    ...gapLines(h.gaps, words, ['medicinesSome']),
    '',
    ...lines.map((l, i) => {
      const nm = rxNameParts(l);
      return `${i + 1}. ${nm.generic}${nm.product ? ` (${nm.product})` : ''}\n${l.instruction}${l.total ? `\n${words.total}: ${l.total}` : ''}`;
    }),
    ...(h.nextVisit ? ['', `${words.nextVisit ?? 'Next visit'}: ${h.nextVisit}`] : []),
    ...gapLines(h.gaps, words, ['nextVisit']),
    ...(() => {
      const blocks = h.prescribers?.length ? h.prescribers : h.prescriber?.name ? [h.prescriber] : [];
      return blocks.length
        ? [
            '',
            ...blocks.map((pr) =>
              [pr.name, pr.qualification, pr.registration || pr.notLoaded ? `${words.regNo ?? 'Reg. No.'} ${pr.registration ?? gapText(words, 'regNo')}` : ''].filter(Boolean).join(', '),
            ),
          ]
        : [];
    })(),
  ].join('\n');
}

/** Print through a hidden frame (the browser / WebView offers "Save as PDF"). Returns the frame (tests read it). */
// SEC[P3|INPUT|SEC-1183]: the print frame is a same-origin srcdoc iframe with no sandbox and no CSP in the printed document; prescription, visit summary and discharge summary (incl. the free-text "Course in hospital" and server free text) rely on esc() alone, so one missed escape = script with the user's session. Add sandbox (no allow-scripts) + a meta CSP before production
export function printHtml(html: string): HTMLIFrameElement {
  document.getElementById('amrs-rx-print')?.remove();
  const frame = document.createElement('iframe');
  frame.id = 'amrs-rx-print';
  frame.title = 'Prescription for printing';
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  frame.srcdoc = html;
  frame.onload = () => {
    try {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    } catch {
      // printing not available (some WebViews): the frame stays for the share fallback
    }
  };
  document.body.appendChild(frame);
  return frame;
}

interface RawProvider {
  person?: { display?: string } | null;
  attributes?: Array<{ attributeType?: { uuid?: string } | null; value?: unknown; voided?: boolean }>;
}

/** TASK-0039 #11: name, qualification(s), registration number and council from the provider record. */
export function mapPrescriber(
  raw: RawProvider | undefined,
  cfg: AgenticConfig['prescription'] | undefined,
): RxHeader['prescriber'] {
  const vals = (type: string | undefined) =>
    type
      ? (raw?.attributes ?? [])
          .filter(
            (a) =>
              !a.voided &&
              a.attributeType?.uuid === type &&
              a.value !== null &&
              a.value !== undefined &&
              String(a.value).trim(),
          )
          .map((a) => String(a.value).trim())
      : [];
  return {
    name: raw?.person?.display,
    ...(vals(cfg?.qualificationAttributeTypeUuid).length
      ? { qualification: vals(cfg?.qualificationAttributeTypeUuid).join(', ') }
      : {}),
    ...(vals(cfg?.registrationAttributeTypeUuid)[0]
      ? { registration: vals(cfg?.registrationAttributeTypeUuid)[0] }
      : {}),
    ...(vals(cfg?.registrationAuthorityAttributeTypeUuid)[0]
      ? { authority: vals(cfg?.registrationAuthorityAttributeTypeUuid)[0] }
      : {}),
  };
}

const PROVIDER_REP = 'custom:(person:(display),attributes:(attributeType:(uuid),value,voided))';

/**
 * TASK-0041 #1: provider records of the orderers (name, qualification, reg. no.), one GET each, read-only. A record
 * that fails to load leaves that prescriber as the orderer's name from the order (never the signed-in user).
 */
export function useOrdererRecords(uuids: Array<string>, enabled: boolean) {
  const config = useConfig<AgenticConfig>();
  const key = enabled && uuids.length ? ['amrs-rx-orderers', ...[...uuids].sort()] : null;
  const { data, isLoading, mutate } = useSWR<Record<string, RxPrescriber | undefined>>(
    key,
    async (k: Array<string>) => {
      const ids = k.slice(1);
      const got = await Promise.all(
        ids.map((id) =>
          openmrsFetch<RawProvider>(`${restBaseUrl}/provider/${id}?v=${PROVIDER_REP}`)
            .then((r) => mapPrescriber(r.data, config?.prescription))
            .catch(() => undefined),
        ),
      );
      return Object.fromEntries(ids.map((id, i) => [id, got[i]]));
    },
    { shouldRetryOnError: false },
  );
  return { data, isLoading: Boolean(key) && isLoading, retry: () => void mutate() };
}

function usePrescriber(providerUuid: string | undefined, enabled: boolean) {
  const config = useConfig<AgenticConfig>();
  return useTrackedSWR<RawProvider, RxHeader['prescriber']>(
    enabled && providerUuid
      ? `${restBaseUrl}/provider/${providerUuid}?v=${PROVIDER_REP}`
      : null,
    (raw) => mapPrescriber(raw, config?.prescription),
  );
}

/** This visit's diagnoses (encounter diagnoses, primary first), as written. */
export function mapVisitDiagnoses(
  raw: { encounters?: Array<{ diagnoses?: Array<{ display?: string; voided?: boolean; rank?: number }> }> } | undefined,
): Array<string> {
  const all = (raw?.encounters ?? []).flatMap((e) => e.diagnoses ?? []).filter((d) => !d.voided && d.display);
  return Array.from(new Set(all.sort((a, b) => (a.rank ?? 9) - (b.rank ?? 9)).map((d) => d.display!)));
}

function useVisitDiagnoses(visitUuid: string | undefined) {
  return useTrackedSWR<Parameters<typeof mapVisitDiagnoses>[0], Array<string>>(
    visitUuid ? `${restBaseUrl}/visit/${visitUuid}?v=custom:(uuid,encounters:(diagnoses:(display,voided,rank)))` : null,
    mapVisitDiagnoses,
  );
}

/** An empty list is known only together with its status ("none known" or "never asked"). */
export const allergyGap = (list: PaperRead & { data?: Array<unknown> }, status: PaperRead): PaperGaps =>
  list.data?.length ? gapOf(list, 'allergies', 'allergiesSome') : { ...gapOf(status, 'allergies'), ...gapOf(list, 'allergies') };

function allergyWords(list: Array<AllergyItem> | undefined): Array<string> {
  return (list ?? []).map((a) => a.allergen);
}

/**
 * TASK-0039 #11/#17: the printed header shared by the take-home prescription and the referral letter: clinic, the
 * signed-in prescriber (name, qualification, registration from the provider record), patient (name, ID, age, sex), date,
 * allergies, this visit's diagnoses and the next booked visit. Read-only GETs, only while `open`.
 */
export function useRxHeader(patientUuid: string, patient: BannerPatient | undefined, open: boolean) {
  const { t } = useTranslation();
  const session = useSession();
  const allergies = useAllergies(open ? patientUuid : '');
  const allergyStatus = useAllergyStatus(open ? patientUuid : '');
  const prescriber = usePrescriber(session?.currentProvider?.uuid, open);
  const visit = useActiveVisit(open ? patientUuid : '');
  const diagnoses = useVisitDiagnoses(open ? visit.data?.uuid : undefined);
  const appts = usePatientAppointments(open ? patientUuid : '');
  const next = (appts.data ?? [])
    .filter((a) => new Date(a.start).getTime() >= startOfTomorrow() && !/cancel/i.test(a.status))
    .sort((a, b) => a.start.localeCompare(b.start))[0];
  const p = patient as (BannerPatient & { birthDate?: string; gender?: string }) | undefined;
  const id = p?.identifier?.find((i) => i.use === 'official') ?? p?.identifier?.[0];
  const sex = p?.gender ? ({ male: t('sexMaleShort', 'M'), female: t('sexFemaleShort', 'F') }[p.gender] ?? '') : '';
  const header: RxHeader = {
    clinic: session?.sessionLocation?.display,
    patientName: patient ? displayName(patient) : '',
    patientId: id?.value,
    ageSex: [p?.birthDate ? formatAge(p.birthDate) : '', sex].filter(Boolean).join(' '),
    date: formatDisplayDate(new Date().toISOString()),
    allergies: allergyWords(allergies.data),
    // TASK-0044 #4: 'none' only when "No known allergies" was recorded AND the list loaded empty
    allergyStatus: allergies.data && !allergies.updating && allergyStatus.data === 'none' ? 'none' : allergies.data?.length ? 'list' : 'unknown',
    ...(prescriber.data
      ? { prescriber: prescriber.data }
      : session?.user?.person?.display
        ? { prescriber: { name: session.user.person.display, ...(session.currentProvider?.uuid ? { notLoaded: true } : {}) } }
        : {}),
    ...(diagnoses.data?.length ? { diagnoses: diagnoses.data } : {}),
    ...(next ? { nextVisit: formatDisplayDate(next.start) } : {}),
    gaps: {
      ...allergyGap(allergies, allergyStatus),
      // no active visit = no diagnoses of this visit; the visit itself not loaded = nobody knows
      ...(visit.data === null ? {} : gapOf(visit.data ? diagnoses : visit, 'diagnoses')),
      ...gapOf(appts, 'nextVisit'),
    },
  };
  const retryGaps = () => [allergies, allergyStatus, visit, diagnoses, appts, prescriber].forEach((r) => (r.error ? r.retry() : undefined));
  return { header, allergies, allergyStatus, prescriber, retryGaps };
}

// ---------------- TASK-0039 #17: referral letter ----------------

export interface ReferralLetter {
  to: string;
  reason: string;
  urgency: 'routine' | 'urgent' | 'emergency';
  summary?: string;
  medicines?: Array<string>;
  /** BUG-0545: `medicines` did not load, or not all of it. */
  gaps?: PaperGaps;
}

const URGENCY_WORD: Record<ReferralLetter['urgency'], string> = {
  routine: 'Routine',
  urgent: 'Urgent',
  emergency: 'Emergency',
};

/** The letter as stored (visit note text): plain lines, the record's language. */
export function referralNoteText(r: ReferralLetter, h: Pick<RxHeader, 'diagnoses' | 'allergies' | 'allergyStatus' | 'gaps'>): string {
  const gap = { ...h.gaps, ...r.gaps };
  return [
    'Referral letter',
    `To: ${r.to.trim()}`,
    `Urgency: ${URGENCY_WORD[r.urgency]}`,
    `Reason for referral: ${r.reason.trim()}`,
    h.diagnoses?.length ? `Diagnoses: ${h.diagnoses.join(', ')}` : '',
    ...gapLines(gap, {}, ['diagnoses']),
    r.summary?.trim() ? `Clinical summary: ${r.summary.trim()}` : '',
    r.medicines?.length ? `Current medicines: ${r.medicines.join('; ')}` : '',
    ...gapLines(gap, {}, ['medicines', 'medicinesSome']),
    // BUG-0351: "no known allergies" only when that was recorded; else (nobody asked, or not loaded) say it is open
    `Allergies: ${h.allergies.length ? h.allergies.join(', ') : h.allergyStatus === 'none' ? 'no known allergies' : 'not recorded or not confirmed. Ask the patient.'}`,
    ...gapLines(gap, {}, ['allergiesSome']),
  ]
    .filter(Boolean)
    .join('\n');
}

/** Printable referral letter (same frame and header as the prescription). Every value is HTML-escaped. */
export function referralPrintHtml(
  h: RxHeader,
  r: ReferralLetter,
  words: Record<
    | 'title'
    | 'to'
    | 'urgency'
    | 'reason'
    | 'diagnoses'
    | 'summary'
    | 'medicines'
    | 'allergies'
    | 'noAllergies'
    | 'allergiesUnknown'
    | 'signature'
    | 'regNo'
    | 'date',
    string
  > &
    GapWords,
): string {
  const pr = h.prescriber;
  const gap = (keys: Array<PaperGap>) => gapLines({ ...h.gaps, ...r.gaps }, words, keys).map((l) => `<p class="p"><b>${esc(l)}</b></p>`).join('');
  const row = (k: string, v?: string) => (v ? `<p class="p"><b>${esc(k)}:</b> ${esc(v)}</p>` : '');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(words.title)} - ${esc(h.patientName)}</title><style>
@page{size:A4;margin:16mm}body{font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",sans-serif;color:#000;background:#fff;margin:0}
h1{font-size:20px;margin:10px 0 6px}header{border-bottom:2px solid #000;padding-bottom:8px;margin-bottom:10px}.c{font-weight:700;font-size:16px;margin:0}
.p{margin:4px 0}.a{border:2px solid #000;padding:6px 8px;margin:10px 0;font-weight:700}.s{margin-top:36px;border-top:1px solid #000;width:60%;padding-top:4px}
</style></head><body><header>${h.clinic ? `<p class="c">${esc(h.clinic)}</p>` : ''}${pr?.name ? `<p class="p"><b>${esc(pr.name)}</b>${pr.qualification ? `, ${esc(pr.qualification)}` : ''}</p>` : ''}${pr?.registration || pr?.notLoaded ? `<p class="p">${esc(words.regNo)}: ${esc(pr.registration ?? gapText(words, 'regNo'))}${pr.authority ? ` (${esc(pr.authority)})` : ''}</p>` : ''}<p class="p">${esc(words.date)}: ${esc(h.date)}</p></header>
<h1>${esc(words.title)}</h1>${row(words.to, r.to.trim())}${row(words.urgency, URGENCY_WORD[r.urgency])}
<p class="p"><b>${esc(h.patientName)}</b>${h.patientId ? ` · ${esc(h.patientId)}` : ''}${h.ageSex ? ` · ${esc(h.ageSex)}` : ''}</p>
${row(words.reason, r.reason.trim())}${row(words.diagnoses, h.diagnoses?.join(', '))}${gap(['diagnoses'])}${row(words.summary, r.summary?.trim())}${row(words.medicines, r.medicines?.join('; '))}${gap(['medicines', 'medicinesSome'])}
<p class="a">${esc(allergyLine(h, words))}</p>
<p class="s">${esc(words.signature)}${pr?.name ? `<br>${esc(pr.name)}` : ''}</p></body></html>`;
}

/**
 * "For the patient" sheet (full height): plain instructions per active medicine, allergies on top, Print / save PDF and
 * Share in the thumb zone. Read-only (two GETs: active drug orders, allergies).
 */
export function PatientInstructionsSheet({
  open,
  onClose,
  patientUuid,
  patient,
}: {
  open: boolean;
  onClose: () => void;
  patientUuid: string;
  patient?: BannerPatient;
}) {
  const { t } = useTranslation();
  const session = useSession();
  // TASK-0044 #7: language + large print for the patient copy (this page load only)
  const [popts, setPopts] = usePatientPrintOptions();
  const lines = useRxLines(patientUuid, open, popts.lang);
  const { header: baseHeader, allergies, prescriber, retryGaps } = useRxHeader(patientUuid, patient, open);
  const gapWords = usePaperGapWords();
  const frame = useRef<HTMLIFrameElement | null>(null);
  // TASK-0041 #1: the orderers head the prescription; the signed-in user (if not one of them) is only "Printed by".
  const ordererUuids = useMemo(
    () => Array.from(new Set((lines.data ?? []).map((l) => l.prescriberUuid).filter(Boolean) as Array<string>)),
    [lines.data],
  );
  const records = useOrdererRecords(ordererUuids, open);
  const prescribers = rxPrescribers(lines.data ?? [], records.data, prescriber.data ?? baseHeader.prescriber);
  const myUuid = session?.currentProvider?.uuid;
  const me = session?.user?.person?.display;
  const iAmOnlyPrescriber = prescribers.length === 1 && Boolean(myUuid) && prescribers[0].uuid === myUuid;
  const header: RxHeader = {
    ...baseHeader,
    prescribers,
    gaps: { ...baseHeader.gaps, ...(lines.data ? gapOf(lines, 'medicinesSome') : {}) },
    ...(me && !iAmOnlyPrescriber ? { printedBy: { name: me, date: baseHeader.date } } : {}),
  };
  // The missing-qualification hint only makes sense for the prescriber(s) once their records are in.
  const missing =
    records.data || (!ordererUuids.length && prescriber.data)
      ? prescribers.flatMap((pr) => rxMissing({ ...header, prescriber: pr }))
      : [];
  const missingIsMine = iAmOnlyPrescriber || !ordererUuids.length;
  const english = {
    title: t('rxTitle', 'Your medicines'),
    allergies: t('rxAllergies', 'Allergies'),
    // TASK-0044 #4: "No known allergies" only when recorded; otherwise "not checked yet" (allergyLine)
    noAllergies: t('rxNoKnownAllergies', 'No known allergies'),
    allergiesUnknown: t('rxAllergiesNotChecked', ALLERGIES_UNKNOWN_EN),
    total: t('rxTotal', 'Total'),
    prescriber: t('rxPrescriber', 'Prescribed by'),
    keep: t(
      'rxKeep',
      'Keep this paper. Bring it and your medicines to your next visit. Ask us if anything is not clear.',
    ),
    signature: t('rxSignature', 'Doctor’s signature and stamp'),
    regNo: t('rxRegNo', 'Reg. No.'),
    diagnosis: t('rxFor', 'For'),
    nextVisit: t('rxNextVisit', 'Next visit'),
    date: t('rxDate', 'Date'),
    printedBy: t('rxPrintedBy', 'Printed by'),
    gaps: gapWords,
  };
  const words = popts.lang === 'hi' ? rxWordsHindi(english) : english;
  // BUG-0071 (WCAG 3.1.2): the patient's words carry their language, so TalkBack / VoiceOver read Hindi with a Hindi voice
  const lang = popts.lang;
  const ready = Boolean(lines.data?.length) && !records.isLoading;
  const said = gapLines(gapsOnScreen(header.gaps), words, ['allergies', 'allergiesSome', 'diagnoses', 'medicinesSome', 'nextVisit']).concat(regNoGapLine(prescribers, words));
  const print = () => {
    frame.current = printHtml(rxPrintHtml(header, lines.data ?? [], words, popts));
  };
  // SEC[P2|PHI-IN-TRANSIT|SEC-0960]: "Share" hands the patient's name, allergies and medicines to the phone's share sheet (WhatsApp, SMS, email…), chosen by the user; no audit entry is written and the receiving app is outside our control. Needs the PHI-sharing policy (consent, audit of "shared Rx") before real PHI
  const share = async () => {
    const text = rxShareText(header, lines.data ?? [], words);
    const nav = navigator as Navigator & { share?: (d: { title?: string; text?: string }) => Promise<void> };
    try {
      if (typeof nav.share === 'function') {
        await nav.share({ title: words.title, text });
        return;
      }
      await navigator.clipboard.writeText(text);
      showToast(t('rxCopied', 'Copied. Paste it into a message to the patient.'));
    } catch (e) {
      if ((e as { name?: string })?.name !== 'AbortError') {
        showToast(t('rxShareFailed', "Couldn't share. Use Print or save PDF instead."), 'warning');
      }
    }
  };
  return (
    <Sheet
      open={open}
      onClose={onClose}
      full
      kicker={header.patientName}
      title={t('forThePatient', 'For the patient')}
      footer={
        <>
          <Button onClick={share} disabled={!ready}>
            {t('rxShare', 'Share')}
          </Button>
          <Button variant="primary" onClick={print} disabled={!ready}>
            {t('rxPrint', 'Print or save PDF')}
          </Button>
        </>
      }
    >
      <div className={styles.rx} data-testid="patient-instructions">
        <p className={kitStyles.small}>
          {t('rxIntro', 'Plain words for the patient, from the orders as signed. Read it out, then print or share it.')}
        </p>
        <PatientPrintControls value={popts} onChange={setPopts} />
        {prescribers.map((pr) => (
          <Card className={styles.rxCard} data-testid="rx-prescriber" key={pr.uuid ?? pr.name}>
            <p className={kitStyles.small} lang={lang}>
              {words.prescriber}
            </p>
            <p className={styles.rxName}>
              {pr.name}
              {pr.qualification ? `, ${pr.qualification}` : ''}
            </p>
            {pr.registration ? (
              <p className={kitStyles.small} lang={lang}>
                {words.regNo}: {pr.registration}
                {pr.authority ? ` (${pr.authority})` : ''}
              </p>
            ) : null}
            {prescribers.length > 1 ? (
              <p className={kitStyles.small}>
                {(lines.data ?? [])
                  .filter((l) => blockOf(l, prescribers) === prescribers.indexOf(pr))
                  .map((l) => rxNameParts(l).generic)
                  .join(', ')}
              </p>
            ) : null}
          </Card>
        ))}
        {header.diagnoses?.length || header.nextVisit ? (
          <Card className={styles.rxCard}>
            {header.diagnoses?.length ? (
              <p className={kitStyles.small} lang={lang}>
                {words.diagnosis}: {header.diagnoses.join(', ')}
              </p>
            ) : null}
            {header.nextVisit ? (
              <p className={kitStyles.small} lang={lang}>
                {words.nextVisit}: {header.nextVisit}
              </p>
            ) : null}
          </Card>
        ) : null}
        {header.printedBy ? (
          <p className={kitStyles.small} data-testid="rx-printed-by" lang={lang}>
            {words.printedBy} {header.printedBy.name}, {header.printedBy.date}
          </p>
        ) : null}
        {missing.length ? (
          <Alert
            level="info"
            role="status"
            title={
              !missingIsMine
                ? missing.includes('registration')
                  ? t(
                      'rxRegMissingOther',
                      "The prescriber's registration number is not set, so it is not printed. Ask your clinic admin to add it to their provider record.",
                    )
                  : t(
                      'rxQualMissingOther',
                      "The prescriber's qualification is not set, so it is not printed. Ask your clinic admin to add it to their provider record.",
                    )
                : missing.includes('registration')
                  ? t(
                      'rxRegMissing',
                      'Your registration number is not set, so it is not printed. Ask your clinic admin to add it to your provider record.',
                    )
                  : t(
                      'rxQualMissing',
                      'Your qualification is not set, so it is not printed. Ask your clinic admin to add it to your provider record.',
                    )
            }
          />
        ) : null}
        {ready && said.length ? <PaperGapNote lines={said} lang={lang} onRetry={() => (retryGaps(), lines.error ? lines.retry() : undefined, prescribers.some((x) => x.notLoaded) ? records.retry() : undefined)} /> : null}
        {allergies.data?.length ? (
          <Alert level="warning" title={<span lang={lang}>{allergyLine(header, words)}</span>} />
        ) : allergies.data && !header.gaps?.allergies ? (
          <p className={kitStyles.small} data-testid="rx-allergy-line" lang={lang}>
            {allergyLine(header, words)}
          </p>
        ) : null}
        {lines.error ? (
          <SectionError message={t('rxFailed', "Medicines didn't load. Try again.")} onRetry={lines.retry} error={lines.error} />
        ) : !lines.data ? (
          <SkeletonList rows={2} label={t('loadingMedicines', 'Loading medicines')} />
        ) : !lines.data.length ? (
          <EmptyNote>{t('rxNone', 'No active medicines to give the patient.')}</EmptyNote>
        ) : (
          <ol className={styles.rxList} aria-label={words.title}>
            {lines.data.map((l) => (
              <li key={l.uuid}>
                <Card className={styles.rxCard}>
                  <p className={styles.rxName}>
                    {rxNameParts(l).generic}
                    {rxNameParts(l).product ? (
                      <span className={kitStyles.small}> ({rxNameParts(l).product})</span>
                    ) : null}
                  </p>
                  <p className={styles.rxInstruction} lang={lang}>
                    {l.instruction}
                  </p>
                  {l.total ? (
                    <p className={kitStyles.small}>
                      <span lang={lang}>
                        {words.total}: {l.total}
                      </span>
                      {l.totalInPacks ? (
                        <>
                          {' '}
                          <AlertBadge level="warning">{t('rxCheckPacks', 'Check: quantity is in packs')}</AlertBadge>
                        </>
                      ) : null}
                    </p>
                  ) : null}
                  {l.started && l.started.slice(0, 10) === new Date().toISOString().slice(0, 10) ? (
                    <AlertBadge level="info">{t('rxNewToday', 'New today')}</AlertBadge>
                  ) : null}
                </Card>
              </li>
            ))}
          </ol>
        )}
      </div>
    </Sheet>
  );
}

/** BUG-0545: on the phone, before printing: what the paper will say did not load. */
export function PaperGapNote({ lines, lang, onRetry }: { lines: Array<string>; lang?: PatientLang; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <Alert
      level="warning"
      role="status"
      data-testid="paper-gaps"
      title={t('paperGapsTitle', 'Not everything loaded. The paper will say so:')}
      actions={
        <Button variant="secondary" size="sm" onClick={onRetry}>
          {t('tryAgain', 'Try again')}
        </Button>
      }
    >
      {lines.map((l) => (
        <p key={l} lang={lang} style={{ margin: 0 }}>
          {l}
        </p>
      ))}
    </Alert>
  );
}

/** TASK-0044 #7: the Hindi words of the Rx page (draft, patient-language.ts); English words fill anything missing. */
export function rxWordsHindi<W extends RxWords>(en: W): W {
  return {
    ...en,
    title: HI_SUMMARY.rxTitle,
    allergies: HI_SUMMARY.allergies,
    noAllergies: HI_SUMMARY.noKnownAllergies,
    allergiesUnknown: HI_SUMMARY.allergiesUnknown,
    total: HI_SUMMARY.rxTotal,
    prescriber: HI_SUMMARY.rxPrescriber,
    keep: HI_SUMMARY.rxKeep,
    signature: HI_SUMMARY.rxSignature,
    regNo: HI_SUMMARY.rxRegNo,
    diagnosis: HI_SUMMARY.rxFor,
    nextVisit: HI_SUMMARY.rxNextVisit,
    date: HI_SUMMARY.rxDate,
    printedBy: HI_SUMMARY.rxPrintedBy,
    gaps: { ...en.gaps, ...HI_GAPS } as Record<PaperGap, string>,
  };
}

/**
 * TASK-0044 #7: Language (English / हिन्दी) and Large print for a patient copy. 48 px controls. Hindi shows a
 * clinician-only reminder that the wording is a draft (never printed).
 */
export function PatientPrintControls({ value, onChange }: { value: PatientPrintOptions; onChange: (next: Partial<PatientPrintOptions>) => void }) {
  const { t } = useTranslation();
  return (
    <div style={{ display: 'grid', gap: 8 }} data-testid="patient-print-controls">
      <Segmented<PatientLang>
        label={t('patientCopyLanguage', 'Language of the patient copy')}
        value={value.lang}
        onChange={(lang) => onChange({ lang })}
        options={[
          { key: 'en', label: 'English' },
          // BUG-0074: each language named in its own language and marked with it (WCAG 3.1.2, H58)
          { key: 'hi', label: 'हिन्दी', lang: 'hi' },
        ]}
      />
      <SwitchRow label={t('largePrint', 'Large print')} checked={value.large} onChange={(large) => onChange({ large })} />
      {value.lang === 'hi' ? (
        <p className={kitStyles.small} role="note">
          {t('hindiDraftNote', 'Hindi wording is a draft. Read it before you hand it over.')}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Entry button (Orders, Medicines): opens the sheet. BUG-0226: not shown to a session that may not read the patient's
 * orders (shell/button-privileges.ts READ_PRIVILEGES instructions.open: Get Orders + Get Care Settings; the front desk on
 * purpose, orchestrator 2026-12-19), so it is hidden by its own read rule, not by a load failure.
 */
export function ForThePatientButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  const session = useSession();
  if (!readAllowed(session?.user as SessionUserLike | undefined, 'instructions.open')) {
    return null;
  }
  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={onClick}
      aria-haspopup="dialog"
      aria-label={t('forThePatientAria', 'For the patient: plain instructions to print or share')}
    >
      {t('forThePatient', 'For the patient')}
    </Button>
  );
}
