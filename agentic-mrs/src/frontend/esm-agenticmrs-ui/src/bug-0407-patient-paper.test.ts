/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { plainInstruction } from './chart/patient-instructions.component';
import { hindiQuantity } from './chart/patient-language';
import { mapVisitSummary } from './chart/visit-summary.component';
import { mapReviewMedicines } from './resources/med-review.resource';

// BUG-0407: the paper a patient takes home and the medicine review show the dose exactly as ordered.
const order = (dose: number) => ({
  uuid: 'o1',
  action: 'NEW',
  drug: { display: 'Digoxin' },
  dose,
  doseUnits: { display: 'Milligram' },
  route: { display: 'Oral' },
  frequency: { display: 'Once daily' },
});

describe('BUG-0407: small doses are never rounded', () => {
  it.each([
    [0.125, '0.125 mg'],
    [0.0625, '0.0625 mg'],
    [0.004, '0.004 mg'],
    [2.5, '2.5 mg'],
    [500, '500 mg'],
  ])('%s', (dose, shown) => {
    const o = order(dose) as never;
    expect(plainInstruction(o)).toContain(shown);
    expect(plainInstruction(o, 'hi')).toContain(shown);
    expect(mapReviewMedicines({ results: [o] })[0].line).toMatch(new RegExp(`^${shown.replace('.', '\\.')}`));
  });

  it('float noise is still cleaned, and Hindi quantities are exact', () => {
    expect(plainInstruction(order(0.1 + 0.2) as never)).toContain('0.3 mg');
    expect(hindiQuantity(0.125, 'Kit')).toContain('0.125 ');
  });

  it('a small result is not printed as 0', () => {
    const raw = {
      uuid: 'v1',
      startDatetime: '2026-12-24T08:00:00.000+0000',
      encounters: [
        {
          uuid: 'e1',
          encounterDatetime: '2026-12-24T09:00:00.000+0000',
          encounterType: { uuid: 'lab', display: 'Lab Results' },
          obs: [{ uuid: 'ob1', concept: { uuid: 'c1', display: 'Troponin I', units: 'ng/mL' }, value: 0.004, obsDatetime: '2026-12-24T09:00:00.000+0000' }],
        },
      ],
    };
    expect(mapVisitSummary(raw as never, {} as never).results).toEqual([expect.objectContaining({ value: '0.004' })]);
  });
});
