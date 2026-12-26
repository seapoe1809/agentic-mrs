/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { paediatricDoseInfo } from './paediatric-dose.component';

// BUG-0408: the dose per kg never reads 0 for a dose above 0. Display only.

const now = new Date('2026-12-25T10:00:00Z');
const perKg = (dose: number, kg: number, doseUnit = 'Milligram') =>
  paediatricDoseInfo({ birthDate: '2022-01-10', weight: { kg, at: '2026-12-25T08:00:00Z' }, dose, doseUnit, now }).perKg;

describe('BUG-0408: dose per kg', () => {
  it.each([
    [0.0625, 14, 'Milligram', '0.0045 mg/kg'],
    [0.0625, 14, 'mcg', '0.0045 mcg/kg'],
    [1, 14, 'Microgram', '0.071 mcg/kg'],
    [0.5, 14, 'Gram', '0.036 g/kg'],
    [0.001, 60, 'g', '0.000017 g/kg'], // String() would write 1.7e-5
    [0.0000001, 50, 'mg', '0.000000002 mg/kg'],
    [0.999, 10, 'mg', '0.1 mg/kg'], // rounds up to 0.10
  ])('%s / %s kg (%s) reads %s', (dose, kg, unit, text) => {
    expect(perKg(dose, kg, unit)).toBe(text);
  });

  it.each([
    [480, 32, '15 mg/kg'],
    [120, 9.1, '13.2 mg/kg'],
    [62.5, 14, '4.46 mg/kg'],
    [2, 14, '0.14 mg/kg'],
    [1.4, 14, '0.1 mg/kg'],
  ])('unchanged where two figures were already there: %s mg / %s kg reads %s', (dose, kg, text) => {
    expect(perKg(dose, kg)).toBe(text);
  });

  it('no dose above 0 ever reads 0 or uses an exponent', () => {
    for (let dose = 1e-9; dose < 1e6; dose *= 3.7) {
      const shown = perKg(dose, 14)!.replace(' mg/kg', '');
      expect(shown).toMatch(/^\d+(\.\d+)?$/);
      expect(Number(shown)).toBeGreaterThan(0);
    }
  });

  it('no figure for no dose, a dose of 0 or less, or one that is not a number', () => {
    for (const dose of [0, -1, NaN, Infinity]) {
      expect(perKg(dose, 14)).toBeUndefined();
    }
    expect(paediatricDoseInfo({ birthDate: '2022-01-10', weight: { kg: 14, at: '2026-12-25T08:00:00Z' }, doseUnit: 'mg', now }).perKg).toBeUndefined();
  });
});
