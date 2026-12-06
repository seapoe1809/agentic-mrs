/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/** Minimal FHIR R4 shapes: only the fields these screens read. */
export interface Coding {
  system?: string;
  code?: string;
  display?: string;
}
export interface CodeableConcept {
  coding?: Array<Coding>;
  text?: string;
}
export interface Reference {
  reference?: string;
  display?: string;
}
export interface Quantity {
  value?: number;
  unit?: string;
  code?: string;
}
export interface Bundle<R> {
  resourceType: 'Bundle';
  total?: number;
  entry?: Array<{ resource: R }>;
}
export interface FhirAllergy {
  id: string;
  clinicalStatus?: CodeableConcept;
  code?: CodeableConcept;
  criticality?: 'low' | 'high' | 'unable-to-assess';
  recordedDate?: string;
  reaction?: Array<{ manifestation?: Array<CodeableConcept>; severity?: 'mild' | 'moderate' | 'severe' }>;
}
export interface FhirObservation {
  id: string;
  code?: CodeableConcept;
  valueQuantity?: Quantity;
  valueString?: string;
  valueCodeableConcept?: CodeableConcept;
  interpretation?: Array<CodeableConcept>;
  effectiveDateTime?: string;
  issued?: string;
  /** Vitals history (polish pass): pairs systolic/diastolic of one reading. */
  encounter?: Reference;
}
export interface FhirMedicationRequest {
  id: string;
  status?: string;
  medicationReference?: Reference;
  medicationCodeableConcept?: CodeableConcept;
  authoredOn?: string;
  dosageInstruction?: Array<{
    text?: string;
    route?: CodeableConcept;
    timing?: { code?: CodeableConcept };
    doseAndRate?: Array<{ doseQuantity?: Quantity }>;
  }>;
}
export interface FhirCondition {
  id: string;
  clinicalStatus?: CodeableConcept;
  code?: CodeableConcept;
  onsetDateTime?: string;
  recordedDate?: string;
}

export function entries<R>(bundle: Bundle<R> | undefined): Array<R> {
  return (bundle?.entry ?? []).map((e) => e.resource).filter(Boolean);
}

export function conceptText(cc: CodeableConcept | undefined): string {
  return cc?.text || cc?.coding?.find((c) => c.display)?.display || '';
}
