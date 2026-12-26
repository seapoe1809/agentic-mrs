/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { useState } from 'react';
import { formatAmount } from '../utils/amount';

// TASK-0044 #7: patient copies (take-home Rx, visit / discharge summary "For you" part) in English or Hindi, normal or
// large print. Everything a patient reads is built from the order's coded fields through fixed phrase tables (no AI,
// no new clinical rule). The HINDI WORDING IS A DRAFT (DEFERRED 2026-12-15): a native speaker and a clinician must
// review it before real use; the sheet tells the clinician so (never printed). Drug names stay in Latin capitals
// (Indian Rx practice, IMC Regulations 2002 §1.5 generic names). The clinician part of every print stays in English.
// When the staff UI gets a Hindi translation, these move to translations/hi.json.

export type PatientLang = 'en' | 'hi';

export interface PatientPrintOptions {
  lang: PatientLang;
  /** Large print: 20 px body, 22 px instructions (low vision, older patients). */
  large: boolean;
}

// Remembered for this page load only (no storage: a preference, but kept off disk on a shared clinic phone).
let sessionChoice: PatientPrintOptions = { lang: 'en', large: false };

/** The sheet's Language / Large print choice, shared by every patient sheet until the page reloads. */
export function usePatientPrintOptions(): [PatientPrintOptions, (next: Partial<PatientPrintOptions>) => void] {
  const [opts, setOpts] = useState<PatientPrintOptions>(sessionChoice);
  const set = (next: Partial<PatientPrintOptions>) => {
    sessionChoice = { ...sessionChoice, ...next };
    setOpts(sessionChoice);
  };
  return [opts, set];
}

/** Tests only. */
export function resetPatientPrintOptions() {
  sessionChoice = { lang: 'en', large: false };
}

/** `<html lang>`, the font stack (Devanagari first for Hindi) and the large-print overrides for a print page. */
export function printLangAttrs(o?: Partial<PatientPrintOptions>): { lang: string; extraCss: string } {
  const lang = o?.lang === 'hi' ? 'hi' : 'en';
  const font =
    lang === 'hi'
      ? 'body{font-family:"Noto Sans Devanagari","Nirmala UI",Mangal,"Noto Sans",system-ui,sans-serif}'
      : '';
  const large = o?.large
    ? 'body{font-size:20px;line-height:1.55}h1{font-size:26px}h2{font-size:21px}.i,.y p{font-size:22px}.m,footer{font-size:17px}.p{margin:5px 0}'
    : '';
  return { lang, extraCss: font + large };
}

// ---------------- Rx instruction words ----------------

export interface RouteWords {
  verb: string;
  how: string;
}

/** Hindi for the English route phrases of `plainRoute` (keyed by the English "how"). */
const HI_ROUTE: Record<string, RouteWords> = {
  'by mouth': { verb: 'लें', how: 'मुँह से' },
  'under the tongue': { verb: 'लें', how: 'जीभ के नीचे रखकर' },
  'on the skin': { verb: 'लगाएँ', how: 'त्वचा पर' },
  'by breathing it in': { verb: 'लें', how: 'साँस से अंदर' },
  'in the nose': { verb: 'डालें', how: 'नाक में' },
  'in the eye': { verb: 'डालें', how: 'आँख में' },
  'in the ear': { verb: 'डालें', how: 'कान में' },
  'in the back passage (rectum)': { verb: 'रखें', how: 'गुदा (मलद्वार) में' },
  'in the vagina': { verb: 'रखें', how: 'योनि में' },
  'as an injection under the skin': { verb: 'लगवाएँ', how: 'त्वचा के नीचे इंजेक्शन से' },
  'as an injection into a muscle': { verb: 'लगवाएँ', how: 'मांसपेशी में इंजेक्शन से' },
  'through a drip into a vein': { verb: 'लगवाएँ', how: 'नस में ड्रिप से' },
};

/** Hindi for the English frequency phrases of `plainFrequency`. Unknown phrases are shown as stored. */
const HI_FREQ: Array<[RegExp, string | ((m: RegExpMatchArray) => string)]> = [
  [/^once a day$/, 'दिन में 1 बार'],
  [/^(\d+) times a day$/, (m) => `दिन में ${m[1]} बार`],
  [/^every (\d+) hours$/, (m) => `हर ${m[1]} घंटे में`],
  [/^at bedtime$/, 'रात को सोते समय'],
  [/^in the morning$/, 'सुबह'],
  [/^once a week$/, 'हफ़्ते में 1 बार'],
  [/^one time, right away$/, 'अभी 1 बार'],
  [/^one time$/, '1 बार'],
];

export function hindiFrequency(englishPlain: string): string {
  for (const [rx, out] of HI_FREQ) {
    const m = englishPlain.match(rx);
    if (m) {
      return typeof out === 'string' ? out : out(m);
    }
  }
  return englishPlain;
}

export function hindiRoute(englishHow: string, englishVerb: string): RouteWords {
  if (HI_ROUTE[englishHow]) {
    return HI_ROUTE[englishHow];
  }
  // unknown route: keep the stored words, Hindi verb
  return { verb: englishVerb === 'Take' ? 'लें' : 'इस्तेमाल करें', how: englishHow };
}

const HI_FORM: Record<string, string> = { tablet: 'गोली', capsule: 'कैप्सूल', puff: 'पफ़', drop: 'बूँद' };

/** "2 गोली", "आधी गोली", "डेढ़ गोली", "ढाई गोली", "साढ़े 3 गोली". Unknown forms keep the English word. */
export function hindiCount(n: number, formEnglish: string): string {
  const w = HI_FORM[formEnglish.toLowerCase().replace(/s$/, '')] ?? formEnglish;
  if (Number.isInteger(n)) {
    return `${n} ${w}`;
  }
  if (n === 0.5) {
    return `आधी ${w}`;
  }
  if (n === 1.5) {
    return `डेढ़ ${w}`;
  }
  if (n === 2.5) {
    return `ढाई ${w}`;
  }
  return Number.isInteger(n * 2) ? `साढ़े ${Math.floor(n)} ${w}` : `${n} ${w}`;
}

// BUG-0074 (draft, DEFERRED): the pack / dose unit of the "Total" line. [one, many]. Unknown units keep the stored word.
const HI_QTY_UNIT: Record<string, [string, string]> = {
  tablet: ['गोली', 'गोलियाँ'],
  capsule: ['कैप्सूल', 'कैप्सूल'],
  box: ['डिब्बा', 'डिब्बे'],
  pack: ['पैकेट', 'पैकेट'],
  packet: ['पैकेट', 'पैकेट'],
  strip: ['पत्ता', 'पत्ते'],
  bottle: ['बोतल', 'बोतलें'],
  tube: ['ट्यूब', 'ट्यूब'],
  sachet: ['पाउच', 'पाउच'],
  vial: ['शीशी', 'शीशियाँ'],
  ampoule: ['एम्प्यूल', 'एम्प्यूल'],
  inhaler: ['इनहेलर', 'इनहेलर'],
  puff: ['पफ़', 'पफ़'],
  drop: ['बूँद', 'बूँदें'],
  carton: ['कार्टन', 'कार्टन'],
  kit: ['किट', 'किट'],
};

/** "कुल" line: "30 गोलियाँ", "1 डिब्बा", "2 डिब्बे". Unknown units keep the stored (English) word. */
export function hindiQuantity(n: number, unitEnglish: string): string {
  const u = unitEnglish.trim().toLowerCase().replace(/\(s\)$/, '');
  const pair = HI_QTY_UNIT[u] ?? HI_QTY_UNIT[u.replace(/s$/, '')] ?? HI_QTY_UNIT[u.replace(/es$/, '')];
  const shown = formatAmount(n);
  return pair ? `${shown} ${n === 1 ? pair[0] : pair[1]}` : `${shown} ${unitEnglish.toLowerCase()}`;
}

const HI_DURATION: Record<string, string> = { day: 'दिन', week: 'हफ़्ते', month: 'महीने', year: 'साल', hour: 'घंटे' };

/** "30 दिन तक" (unit from the order; unknown units as stored). */
export function hindiDuration(n: string, unitEnglish: string): string {
  return `${n} ${HI_DURATION[unitEnglish.toLowerCase().replace(/s$/, '')] ?? unitEnglish} तक`;
}

export const HI_AS_NEEDED = 'सिर्फ़ ज़रूरत होने पर';

// ---------------- fixed sentences (patient part) ----------------

/** Draft Hindi for the patient part of the visit / discharge summary and the Rx page (keys = the English words' keys). */
/** BUG-0545: parts of a paper that did not load (draft wording, like the rest of this file). */
export const HI_GAPS: Record<string, string> = {
  allergies: 'एलर्जी की जानकारी लोड नहीं हुई। किसी भी एलर्जी के बारे में डॉक्टर या फार्मासिस्ट को बताएँ।',
  allergiesSome: 'और भी एलर्जी हो सकती हैं: सूची पूरी लोड नहीं हुई',
  diagnoses: 'बीमारी की जानकारी लोड नहीं हुई, इसलिए इस कागज़ पर नहीं है।',
  nextVisit: 'अगली विज़िट की तारीख लोड नहीं हुई। तारीख हमसे पूछें।',
  regNo: 'लोड नहीं हुआ',
  medicines: 'दवाइयाँ लोड नहीं हुईं। इस कागज़ को दवाइयों की सूची न मानें।',
  medicinesSome: 'कुछ दवाइयाँ छूटी या बदली हो सकती हैं। इस कागज़ को दवाइयों की सूची न मानें।',
  howToTake: 'दवाइयाँ कैसे लेनी हैं, यह लोड नहीं हुआ। जाने से पहले डॉक्टर या फार्मासिस्ट से पूछें।',
  course: 'अस्पताल में इलाज का सहेजा हुआ ब्योरा लोड नहीं हुआ।',
  record: 'इस विज़िट की सबसे नई जानकारी लोड नहीं हुई। इस कागज़ पर कुछ छूटा हो सकता है।',
};

export const HI_SUMMARY: Record<string, string> = {
  title: 'विज़िट का सारांश',
  dischargeTitle: 'छुट्टी का सारांश (डिस्चार्ज समरी)',
  forYou: 'आपके लिए',
  cameOn: 'आप {{date}} को {{clinic}} आए थे।',
  cameOnChild: 'आपका बच्चा {{date}} को {{clinic}} आया था।',
  admitted: 'आप {{from}} से {{to}} तक हमारे यहाँ भर्ती थे।',
  admittedChild: 'आपका बच्चा {{from}} से {{to}} तक हमारे यहाँ भर्ती था।',
  found: 'हमने यह पाया: {{list}}।',
  newMeds: 'नई दवाइयाँ: {{list}}।',
  changedMeds: 'इन दवाइयों में बदलाव किया: {{list}}। इन्हें नए तरीके से लें।',
  stoppedMeds: 'ये दवाइयाँ बंद करें: {{list}}।',
  tests: 'हमने ये जाँचें लिखीं: {{list}}।',
  yourResults: 'जाँच के नतीजे जो जानना ज़रूरी है: {{list}}।',
  comeBack: '{{date}} को फिर आएँ।',
  comeSooner: 'तबीयत ज़्यादा खराब लगे तो पहले ही आ जाएँ। यह कागज़ और अपनी दवाइयाँ साथ लाएँ।',
  comeSoonerChild: 'बच्चे की तबीयत ज़्यादा खराब लगे तो पहले ही आ जाएँ। यह कागज़ और बच्चे की दवाइयाँ साथ लाएँ।',
  homeMedsPatient: 'घर पर लेने वाली दवाइयाँ: {{list}}।',
  homeMedsHead: 'घर पर लेने वाली दवाइयाँ:',
  allergies: 'एलर्जी',
  noKnownAllergies: 'कोई ज्ञात एलर्जी नहीं',
  allergiesUnknown: 'एलर्जी: अभी पूछी नहीं गई। किसी भी एलर्जी के बारे में डॉक्टर या फार्मासिस्ट को बताएँ।',
  normal: 'सामान्य',
  high: 'ज़्यादा',
  low: 'कम',
  'critical-high': 'बहुत ज़्यादा, तुरंत ध्यान दें',
  'critical-low': 'बहुत कम, तुरंत ध्यान दें',
  abnormal: 'सामान्य नहीं',
  // Rx page
  rxTitle: 'आपकी दवाइयाँ',
  rxTotal: 'कुल',
  rxKeep: 'यह कागज़ संभालकर रखें। अगली बार इसे और अपनी दवाइयाँ साथ लाएँ। कुछ समझ न आए तो हमसे पूछें।',
  rxSignature: 'डॉक्टर के हस्ताक्षर और मुहर',
  rxNextVisit: 'अगली विज़िट',
  rxDate: 'तारीख',
  rxFor: 'किसके लिए',
  rxPrescriber: 'दवा लिखने वाले',
  rxPrintedBy: 'प्रिंट किया',
  rxRegNo: 'रजि. नं.',
};
