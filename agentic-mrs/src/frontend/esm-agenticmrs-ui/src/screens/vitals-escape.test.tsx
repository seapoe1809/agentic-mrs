/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0008 regression with REAL i18next escaping (the O3 shell's default escapeValue: true), not the test mock.
import React from 'react';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18next from 'i18next';
import { useSession } from '@openmrs/esm-framework';
import { VitalsView } from './vitals.component';
import { normalizeFlowsheet } from '../resources/flowsheet.resource';
import { TEST_FLOWSHEET } from '../test-utils/flowsheet-fixture';
import { ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';
import type { VitalsConceptConfig } from '../config-schema';

const i18n = i18next.createInstance();
void i18n.init({ lng: 'en', resources: { en: { translation: {} } }, initImmediate: false });
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback: string, opts?: Record<string, unknown>) =>
      i18n.t(key, { defaultValue: fallback, ...(opts ?? {}) }),
  }),
}));

const slashUnits = {
  ...TEST_FLOWSHEET,
  groups: TEST_FLOWSHEET.groups.map((g) =>
    g.id !== 'glucose'
      ? g
      : {
          ...g,
          collapsed: false,
          fields: g.fields.map((f) =>
            f.id === 'glucose'
              ? {
                  ...f,
                  unitOptions: f.unitOptions!.map((o) => ({ ...o, unit: o.unit === 'u1' ? 'mg/dL' : 'mmol/L' })),
                  defaultUnit: 'mg/dL',
                }
              : f,
          ),
        },
  ),
};

beforeEach(() => (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } }));

it('units with "/" (mmol/L, /min) and allergen names with "/" are shown as typed, never as &#x2F;', async () => {
  // control: the default really escapes
  expect(i18n.t('x', { defaultValue: '{{u}}', u: 'mmol/L' })).toBe('mmol&#x2F;L');
  renderInApp(
    <VitalsView
      patientUuid="p1"
      patient={{ name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14', identifier: [{ value: 'TEST-000123' }] }}
      visit={ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-03T08:00:00Z' })}
      allergies={ok([
        {
          id: 'a',
          allergen: 'Trimethoprim/sulfamethoxazole',
          reactions: [],
          severity: 'severe',
          highCriticality: true,
        },
      ])}
      latest={ok({ latest: {}, history: {} })}
      ranges={ok({ 'c-rr': { concept: 'c-rr', units: 'breaths/min', lowAbsolute: 0, hiAbsolute: 50 } })}
      concepts={{ respiratoryRate: 'c-rr', pulse: 'c-pulse' } as VitalsConceptConfig}
      unitLabels={{ 'breaths/min': '/min' }}
      chartBasePath=""
      online
      onSave={jest.fn()}
      flowsheet={normalizeFlowsheet({
        ...slashUnits,
        groups: [
          {
            id: 'vitals',
            label: 'Vital signs',
            fields: [{ id: 'respiratoryRate', type: 'vital', vitalsKey: 'respiratoryRate' }],
          },
          ...slashUnits.groups.slice(1),
        ],
      })}
    />,
    '/patient/p1/vitals',
  );
  expect(screen.getByText(/Allergies: Trimethoprim\/sulfamethoxazole/)).toBeInTheDocument();
  await userEvent.click(screen.getByRole('radio', { name: 'mmol/L' }));
  await userEvent.type(screen.getByLabelText('POC glucose, mmol/L'), '60');
  expect(screen.getByText("60 mmol/L can't be right. Enter a value from 1 to 10 mmol/L.")).toBeInTheDocument();
  await userEvent.type(screen.getByLabelText('Respiratory rate, /min'), '99');
  expect(screen.getByText("99 /min can't be right. Check the reading and enter it again.")).toBeInTheDocument();
  expect(document.body.innerHTML).not.toMatch(/&amp;#x2F;|&#x2F;/);
});
