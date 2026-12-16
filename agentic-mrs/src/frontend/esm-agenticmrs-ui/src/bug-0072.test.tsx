/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * BUG-0072: the Latest-vitals tiles read the newest readings PER VITAL (fhir2 Observation/$lastn), so a temperature
 * from 2007 behind hundreds of newer BP / weight readings is shown (with its date and age), not left out. "Not
 * recorded" only when $lastn has nothing for that vital; when $lastn is unavailable the old 100-reading search is
 * used and a missing vital says "Not in recent readings".
 */
import React from 'react';
import { render, renderHook, screen, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { openmrsFetch } from '@openmrs/esm-framework';
import VitalsSection from './patient-summary/vitals-section.component';
import { latestVitalsSearchUrl, latestVitalsUrl, mapVitals, useLatestVitals, type VitalsSummary } from './resources/patient-summary.resource';
import { resetEarlyForTests } from './resources/early-fetch';
import { tracked } from './test-utils/fixtures';
import type { VitalsConceptConfig } from './config-schema';

const fetchMock = openmrsFetch as jest.Mock;

const VITALS: VitalsConceptConfig = {
  systolicBloodPressure: 'c-sys',
  diastolicBloodPressure: 'c-dia',
  pulse: 'c-pulse',
  temperature: 'c-temp',
  respiratoryRate: 'c-rr',
  oxygenSaturation: 'c-spo2',
  weight: 'c-wt',
  height: 'c-ht',
  bmi: 'c-bmi',
};

const obs = (id: string, code: string, value: number, at: string) => ({
  resource: {
    resourceType: 'Observation',
    id,
    code: { coding: [{ code }] },
    valueQuantity: { value, unit: 'x' },
    effectiveDateTime: at,
  },
});

/** The $lastn answer shape fhir2 4.3.0 returns (verified live): grouped by code, newest first inside each code. */
const lastnBundle = {
  resourceType: 'Bundle',
  total: 5,
  entry: [
    obs('w1', 'c-wt', 82.1, '2026-11-10T02:23:53+00:00'),
    obs('w2', 'c-wt', 81.0, '2026-10-13T02:23:53+00:00'),
    obs('t1', 'c-temp', 37.35, '2007-02-27T02:23:53+00:00'),
    obs('p1', 'c-pulse', 85, '2026-11-10T02:23:53+00:00'),
    obs('p2', 'c-pulse', 90, '2026-10-13T02:23:53+00:00'),
  ],
};

beforeEach(() => {
  fetchMock.mockReset();
  resetEarlyForTests();
});

describe('BUG-0072 query', () => {
  it('reads the newest readings per vital with $lastn, one 100-row page, no narrative', () => {
    expect(latestVitalsUrl('p1', VITALS)).toBe(
      '/ws/fhir2/R4/Observation/$lastn?patient=p1&code=c-sys,c-dia,c-pulse,c-temp,c-rr,c-spo2,c-wt,c-ht,c-bmi&max=11&_count=100&_summary=data',
    );
    // fewer vitals: up to 11 trend points each; never more codes x max than one page holds
    expect(latestVitalsUrl('p1', { pulse: 'a', temperature: 'b' } as unknown as VitalsConceptConfig)).toContain('&max=11&');
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, `c${i}`])) as unknown as VitalsConceptConfig;
    expect(latestVitalsUrl('p1', many)).toContain('&max=3&');
    expect(latestVitalsUrl('', VITALS)).toBeNull();
    expect(latestVitalsUrl('p1', {} as VitalsConceptConfig)).toBeNull();
  });

  it('maps the $lastn answer: latest per vital whatever its age, trend oldest first, lastRecorded = newest', () => {
    const concepts = { ...VITALS, pulse: 'c-pulse', temperature: 'c-temp', weight: 'c-wt' };
    const v = mapVitals(lastnBundle as never, concepts);
    expect(v.latest.temperature?.value).toBe('37.35');
    expect(v.latest.temperature?.effective).toBe('2007-02-27T02:23:53+00:00');
    expect(v.latest.weight?.value).toBe('82.1');
    expect(v.latest.pulse?.value).toBe('85');
    expect(v.history.pulse).toEqual([90, 85]);
    expect(v.lastRecorded).toBe('2026-11-10T02:23:53+00:00');
    expect(v.partial).toBeUndefined();
  });

  it('a newest-first order is enforced even if the server returns a code group oldest first', () => {
    const v = mapVitals(
      { resourceType: 'Bundle', entry: [obs('a', 'c-pulse', 60, '2025-01-01T00:00:00Z'), obs('b', 'c-pulse', 70, '2026-01-01T00:00:00Z')] } as never,
      VITALS,
    );
    expect(v.latest.pulse?.value).toBe('70');
    expect(v.history.pulse).toEqual([60, 70]);
  });
});

describe('BUG-0072 useLatestVitals', () => {
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>
  );

  it('uses $lastn when the server supports it (one call)', async () => {
    fetchMock.mockResolvedValue({ data: lastnBundle });
    const { result } = renderHook(() => useLatestVitals('p-ok', VITALS), { wrapper });
    await waitFor(() => expect(result.current.data?.latest.temperature?.value).toBe('37.35'));
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([latestVitalsUrl('p-ok', VITALS)]);
    expect(result.current.data?.partial).toBeUndefined();
  });

  it('falls back to the newest-100 search when $lastn fails, and marks the answer partial', async () => {
    fetchMock.mockImplementation((url: string) =>
      url.includes('$lastn')
        ? Promise.reject(new Error('Unknown operation'))
        : Promise.resolve({ data: { resourceType: 'Bundle', entry: [obs('p1', 'c-pulse', 85, '2026-11-10T02:23:53+00:00')] } }),
    );
    const { result } = renderHook(() => useLatestVitals('p-fb', VITALS), { wrapper });
    await waitFor(() => expect(result.current.data?.latest.pulse?.value).toBe('85'));
    expect(result.current.error).toBeUndefined();
    expect(result.current.data?.partial).toBe(true);
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([latestVitalsUrl('p-fb', VITALS), latestVitalsSearchUrl('p-fb', VITALS)]);
  });

  it('both reads failing is an error (the section shows its retry), never an empty "not recorded"', async () => {
    fetchMock.mockRejectedValue(new Error('down'));
    const { result } = renderHook(() => useLatestVitals('p-down', VITALS), { wrapper });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.error).toBeDefined());
    expect(result.current.data).toBeUndefined();
  });
});

describe('BUG-0072 tiles', () => {
  const NOW = new Date('2026-12-15T10:00:00Z');
  const r = (data: VitalsSummary) =>
    render(<VitalsSection result={tracked<VitalsSummary>({ data })} criticalCodes={['HH', 'LL']} staleHours={24} unitLabels={{}} now={NOW} />);

  it('an old temperature shows with its date, an "Older" badge and its age in words', () => {
    r(mapVitals(lastnBundle as never, VITALS));
    const temp = screen.getByRole('group', { name: /^Temp, 37\.35 x/ });
    expect(temp).toHaveTextContent('Older · 27 Feb 2007');
    expect(temp).toHaveTextContent('19 years ago');
    // spoken too
    expect(temp).toHaveAccessibleName('Temp, 37.35 x, Older · 27 Feb 2007, 19 years ago');
    // newer readings keep the plain date, no age
    expect(screen.getByRole('group', { name: /^HR, 85 x/ })).not.toHaveTextContent('ago');
  });

  it('an older reading inside the stale threshold shows no age line', () => {
    r(
      mapVitals(
        {
          resourceType: 'Bundle',
          entry: [obs('p1', 'c-pulse', 85, '2026-12-15T09:00:00Z'), obs('t1', 'c-temp', 37, '2026-12-15T06:00:00Z')],
        } as never,
        VITALS,
      ),
    );
    expect(screen.getByRole('group', { name: /^Temp, 37 x/ })).toHaveTextContent('Older');
    expect(screen.queryByTestId('vital-date-ago')).not.toBeInTheDocument();
  });

  it('"Not recorded" only for a core vital $lastn found nothing for', () => {
    r(mapVitals(lastnBundle as never, VITALS));
    for (const k of ['bp', 'respiratoryRate', 'oxygenSaturation']) {
      expect(screen.getByTestId(`vital-missing-${k}`)).toHaveTextContent('Not recorded');
    }
    expect(screen.getByRole('group', { name: 'SpO₂, Not recorded' })).toBeInTheDocument();
    // recorded ones are never "not recorded"; height / BMI are not vital signs, absent = no tile
    expect(screen.queryByTestId('vital-missing-temperature')).not.toBeInTheDocument();
    expect(screen.queryByTestId('vital-missing-pulse')).not.toBeInTheDocument();
    expect(screen.queryByTestId('vital-missing-height')).not.toBeInTheDocument();
  });

  it('after the 100-reading fallback a missing vital says "Not in recent readings", not "Not recorded"', () => {
    r({ ...mapVitals(lastnBundle as never, VITALS), partial: true });
    expect(screen.getByTestId('vital-missing-oxygenSaturation')).toHaveTextContent('Not in recent readings');
    expect(screen.queryByText('Not recorded')).not.toBeInTheDocument();
  });
});
