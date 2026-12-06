/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { mapAllergies, mapConditions, mapMedications, mapVitals } from './patient-summary.resource';
import { buildCheckoutModel, pickCurrentBill, resolveService } from './checkout.resource';
import { parseBillingKeyValues } from '../utils/money';
import { testKeyValues } from '../test-utils/fixtures';
import { configSchema } from '../config-schema';

const bundle = (resources: Array<unknown>) => ({ resourceType: 'Bundle' as const, entry: resources.map((resource) => ({ resource })) });

describe('patient summary mappers', () => {
  it('keeps active allergies, severe first, with reactions', () => {
    const out = mapAllergies(
      bundle([
        { id: 'a', code: { text: 'Dust' }, reaction: [{ severity: 'mild', manifestation: [{ text: 'Sneezing' }] }] },
        { id: 'b', code: { text: 'Penicillin' }, reaction: [{ severity: 'severe', manifestation: [{ text: 'Rash' }, { text: 'Wheeze' }] }] },
        { id: 'c', code: { text: 'Old' }, clinicalStatus: { coding: [{ code: 'inactive' }] } },
      ]) as never,
    );
    expect(out.map((a) => a.allergen)).toEqual(['Penicillin', 'Dust']);
    expect(out[0].reactions).toEqual(['Rash', 'Wheeze']);
    expect(out[0].severity).toBe('severe');
  });

  it('separates "no active medicines" from "never recorded" and sorts high-alert first', () => {
    expect(mapMedications(bundle([]) as never, []).everRecorded).toBe(false);
    const out = mapMedications(
      bundle([
        { id: '1', status: 'active', medicationCodeableConcept: { text: 'Drug A', coding: [{ code: 'x' }] } },
        { id: '2', status: 'active', medicationCodeableConcept: { text: 'Drug B', coding: [{ code: 'hi' }] }, dosageInstruction: [{ doseAndRate: [{ doseQuantity: { value: 5, unit: 'mg' } }], route: { text: 'oral' }, timing: { code: { text: 'twice daily' } } }] },
        { id: '3', status: 'completed', medicationCodeableConcept: { text: 'Drug C' } },
      ]) as never,
      ['hi'],
    );
    expect(out.everRecorded).toBe(true);
    expect(out.active.map((m) => m.name)).toEqual(['Drug B', 'Drug A']);
    expect(out.active[0]).toMatchObject({ dose: '5 mg', route: 'oral', frequency: 'twice daily', highAlert: true });
  });

  it('picks the latest observation per configured vitals concept', () => {
    const concepts = configSchema.vitals._default;
    const out = mapVitals(
      bundle([
        { id: 'n', code: { coding: [{ code: concepts.pulse }] }, valueQuantity: { value: 72, unit: 'beats/min' }, effectiveDateTime: '2026-12-03T09:00:00Z' },
        { id: 'o', code: { coding: [{ code: concepts.pulse }] }, valueQuantity: { value: 99, unit: 'beats/min' }, effectiveDateTime: '2026-12-01T09:00:00Z' },
        { id: 'x', code: { coding: [{ code: 'other' }] }, valueQuantity: { value: 1 } },
      ]) as never,
      concepts,
    );
    expect(out.latest.pulse?.value).toBe('72');
    expect(out.lastRecorded).toBe('2026-12-03T09:00:00Z');
  });

  it('keeps active conditions', () => {
    const out = mapConditions(
      bundle([
        { id: '1', code: { text: 'Hypertension' }, clinicalStatus: { coding: [{ code: 'active' }] } },
        { id: '2', code: { text: 'Resolved thing' }, clinicalStatus: { coding: [{ code: 'inactive' }] } },
      ]) as never,
    );
    expect(out.active.map((c) => c.name)).toEqual(['Hypertension']);
    expect(out.everRecorded).toBe(true);
  });
});

describe('checkout model', () => {
  const setup = parseBillingKeyValues(testKeyValues)!;
  const services = [
    { uuid: 's1', name: 'Test base service', shortName: 'TST-BASE' },
    { uuid: 's2', name: 'Test modifier', shortName: 'TST-MOD' },
  ];

  it('prefers the open bill over a paid one', () => {
    const b = pickCurrentBill([
      { uuid: 'paid', status: 'PAID', dateCreated: '2026-12-03T10:00:00Z' },
      { uuid: 'open', status: 'PENDING', dateCreated: '2026-12-02T10:00:00Z' },
    ]);
    expect(b?.uuid).toBe('open');
    expect(pickCurrentBill([])).toBeNull();
  });

  it('resolves "uuid:name" billable service references', () => {
    expect(resolveService('s2:Test modifier', services)?.shortName).toBe('TST-MOD');
    expect(resolveService(undefined, services)).toBeUndefined();
  });

  it('uses price records for amounts, checks units x rate, puts modifiers after base codes', () => {
    const m = buildCheckoutModel(
      {
        uuid: 'b',
        status: 'PENDING',
        lineItems: [
          { uuid: 'l2', billableService: 's2:Test modifier', quantity: 1, price: 10 },
          { uuid: 'l1', billableService: 's1:Test base service', quantity: 1, price: 20 },
        ],
        payments: [{ uuid: 'p', amount: 5, amountTendered: 5 }],
      },
      services,
      setup,
      ['TST-MOD'],
      2,
    );
    expect(m.lines.map((l) => l.code)).toEqual(['TST-BASE', 'TST-MOD']);
    expect(m.lines.every((l) => !l.priceMismatch)).toBe(true);
    expect(m).toMatchObject({ totalUnits: 3, total: 30, paid: 5, balance: 25, fullyPaid: false });
  });

  it('flags a price record that does not match units x rate', () => {
    const m = buildCheckoutModel(
      { uuid: 'b', status: 'PENDING', lineItems: [{ uuid: 'l1', billableService: 's1:x', quantity: 1, price: 999 }] },
      services,
      setup,
      [],
      2,
    );
    expect(m.lines[0].priceMismatch).toBe(true);
  });
});
