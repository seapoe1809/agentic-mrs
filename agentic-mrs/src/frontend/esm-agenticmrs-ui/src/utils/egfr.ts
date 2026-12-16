/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */

// TASK-0039 #16: eGFR from serum creatinine with the CKD-EPI 2021 creatinine equation (no race term).
// Inker LA et al., "New Creatinine- and Cystatin C-Based Equations to Estimate GFR without Race", N Engl J Med
// 2021;385:1737-49 (doi:10.1056/NEJMoa2102953); adopted by NKF-ASN 2021 and KDIGO 2024 CKD guideline.
//   eGFR = 142 × min(Scr/κ, 1)^α × max(Scr/κ, 1)^-1.200 × 0.9938^age × 1.012 [female]
//   κ = 0.7 (female) / 0.9 (male); α = -0.241 (female) / -0.302 (male); Scr in mg/dL; age in years (adults, ≥ 18).
// Shown as a labelled, calculated value next to the measured creatinine; never stored, never flagged by us.
// Clinical sign-off pending (DEFERRED 2026-12-09, TASK-0039 #16). Config egfr.show turns it off.

/** µmol/L per mg/dL for creatinine (molar mass 113.12 g/mol). */
export const CREATININE_UMOL_PER_MGDL = 88.42;

/** Creatinine in mg/dL from a value in its own unit; undefined for an unknown unit. */
export function creatinineMgDl(value: number, unit: string | undefined): number | undefined {
  const u = (unit ?? '').trim().toLowerCase().replace('µ', 'u').replace('μ', 'u');
  if (!Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  if (u === 'mg/dl') {
    return value;
  }
  if (u === 'umol/l' || u === 'micromol/l') {
    return value / CREATININE_UMOL_PER_MGDL;
  }
  return undefined;
}

/** Whole years between birth date and the measurement date. */
export function ageAt(birthDate: string | undefined, at: string | undefined): number | undefined {
  if (!birthDate) {
    return undefined;
  }
  const b = new Date(birthDate);
  const d = at ? new Date(at) : new Date();
  if (Number.isNaN(b.getTime()) || Number.isNaN(d.getTime())) {
    return undefined;
  }
  let age = d.getFullYear() - b.getFullYear();
  if (d.getMonth() < b.getMonth() || (d.getMonth() === b.getMonth() && d.getDate() < b.getDate())) {
    age -= 1;
  }
  return age;
}

/**
 * eGFR in mL/min/1.73 m², rounded to a whole number. Undefined when the equation does not apply: age under 18 (CKD-EPI
 * is an adult equation; children need Schwartz with height), sex not male/female, unit unknown.
 */
export function egfrCkdEpi2021(args: {
  creatinine: number;
  unit?: string;
  age?: number;
  sex?: string;
}): number | undefined {
  const scr = creatinineMgDl(args.creatinine, args.unit);
  const female = args.sex === 'female' || args.sex === 'F';
  const male = args.sex === 'male' || args.sex === 'M';
  if (scr === undefined || args.age === undefined || args.age < 18 || (!female && !male)) {
    return undefined;
  }
  const k = female ? 0.7 : 0.9;
  const a = female ? -0.241 : -0.302;
  const r = scr / k;
  const v = 142 * Math.min(r, 1) ** a * Math.max(r, 1) ** -1.2 * 0.9938 ** args.age * (female ? 1.012 : 1);
  return Math.round(v);
}

/** KDIGO 2012 GFR category (G1..G5) for a value: words only, for the label ("G3a"). */
export function kdigoStage(egfr: number): string {
  return egfr >= 90 ? 'G1' : egfr >= 60 ? 'G2' : egfr >= 45 ? 'G3a' : egfr >= 30 ? 'G3b' : egfr >= 15 ? 'G4' : 'G5';
}
