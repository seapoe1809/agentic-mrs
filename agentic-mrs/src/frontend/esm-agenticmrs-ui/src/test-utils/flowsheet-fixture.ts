/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Test-only placeholder numbers; real ones come from knowledgebase/clinical/flowsheet-fields.json.
export const TEST_FLOWSHEET = {
  status: 'draft',
  groups: [
    { id: 'vitals', label: 'Vital signs', fields: [{ id: 'pulse', type: 'vital', vitalsKey: 'pulse' }] },
    {
      id: 'glucose',
      label: 'Glucose',
      collapsed: true,
      summary: true,
      groupConcept: 'g-glu',
      fields: [
        {
          id: 'glucose',
          label: 'POC glucose',
          type: 'number',
          summary: true,
          defaultUnit: 'u1',
          unitOptions: [
            { unit: 'u1', concept: 'c-glu1', min: 10, max: 100, decimals: 0 },
            { unit: 'u2', concept: 'c-glu2', min: 1, max: 10, decimals: 1 },
          ],
        },
        {
          id: 'glucoseTiming',
          label: 'Sample',
          type: 'choice',
          concept: 'c-timing',
          options: [
            { value: 'a-fast', label: 'Fasting' },
            { value: 'a-rand', label: 'Random' },
          ],
        },
      ],
    },
    {
      id: 'io',
      label: 'Intake & output',
      collapsed: true,
      summary: true,
      balanceWindowHours: 24,
      fields: [
        {
          id: 'oralIntake',
          label: 'Oral',
          type: 'number',
          concept: 'c-oral',
          unit: 'mL',
          min: 0,
          max: 500,
          decimals: 0,
          step: 50,
          io: 'in',
        },
        {
          id: 'urineOutput',
          label: 'Urine',
          type: 'number',
          concept: 'c-urine',
          unit: 'mL',
          min: 0,
          max: 500,
          decimals: 0,
          step: 50,
          io: 'out',
        },
      ],
    },
    {
      id: 'score',
      label: 'Test score',
      collapsed: true,
      fields: [
        {
          id: 'itemA',
          label: 'Item A',
          type: 'score',
          concept: 'c-a',
          options: [
            { value: 0, label: 'none' },
            { value: 1, label: '' },
            { value: 2, label: 'lots' },
          ],
        },
        {
          id: 'itemB',
          label: 'Item B',
          type: 'score',
          concept: 'c-b',
          options: [
            { value: 0, label: '' },
            { value: 1, label: '' },
          ],
        },
        {
          id: 'aware',
          label: 'Aware',
          type: 'choice',
          concept: 'c-aware',
          options: [
            { value: 'yes', label: 'Yes' },
            { value: 'no', label: 'No' },
          ],
        },
      ],
      scores: [
        {
          id: 'testScore',
          label: 'Test total',
          items: ['itemA', 'itemB'],
          totalConcept: 'c-total',
          groupConcept: 'g-score',
          summary: true,
          bands: [
            { min: 0, max: 1, label: 'Low band', level: 'info' },
            { min: 2, max: 3, label: 'High band', level: 'critical' },
          ],
        },
      ],
    },
  ],
  presets: [{ id: 'clinic', label: 'Clinic', locations: ['loc-clinic'], groups: ['vitals', 'glucose'] }],
};
