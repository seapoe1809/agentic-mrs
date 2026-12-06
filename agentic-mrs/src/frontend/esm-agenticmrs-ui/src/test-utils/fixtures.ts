/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// Fictitious, obviously fake data only (copy guide 8). No real PHI.
import { getDefaultsFromConfigSchema } from '@openmrs/esm-framework';
import { configSchema, type AgenticConfig } from '../config-schema';
import type { TrackedResult } from '../resources/use-tracked-swr';

export const PATIENT_UUID = '00000000-0000-4000-8000-000000000123';

export const fakePatient = {
  resourceType: 'Patient',
  id: PATIENT_UUID,
  name: [{ given: ['Asha'], family: 'Example', use: 'official' }],
  gender: 'female',
  birthDate: '1991-02-14',
  identifier: [{ value: 'TEST-000123', use: 'official', type: { text: 'OpenMRS ID' } }],
};

/** Test-only billing key-values; shape mirrors the generated jsonkeyvalues, values are arbitrary. */
export const testKeyValues: Record<string, string> = {
  'agenticmrs.billing.currency': 'USD',
  'agenticmrs.billing.currencySymbol': '$',
  'agenticmrs.billing.unitRate': '10',
  'agenticmrs.billing.ratesEffectiveFrom': '2026-12-01',
  'agenticmrs.billing.units.TST-BASE': '2',
  'agenticmrs.billing.units.TST-MOD': '1',
};

export function testConfig(overrides: Partial<AgenticConfig> = {}): AgenticConfig {
  const defaults = getDefaultsFromConfigSchema(configSchema) as AgenticConfig;
  return {
    ...defaults,
    ...overrides,
    billing: { ...defaults.billing, numberLocale: 'en-US', ...(overrides.billing ?? {}) },
  };
}

export function tracked<T>(partial: Partial<TrackedResult<T>> = {}): TrackedResult<T> {
  return { data: undefined, error: undefined, isLoading: false, savedAt: undefined, retry: jest.fn(), ...partial };
}

export function setOnline(value: boolean) {
  jest.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(value);
}
