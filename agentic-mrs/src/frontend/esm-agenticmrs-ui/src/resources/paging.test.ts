/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { renderHook, waitFor } from '@testing-library/react';
import { openmrsFetch } from '@openmrs/esm-framework';
import { fetchFhirPages, fetchRestPages, wsPath } from './paging';
import { useCriticalResultsToday } from './today.resource';
import { useActiveMedications } from './patient-summary.resource';

const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => fetchMock.mockReset());

const obs = (id: string, code?: string) => ({
  id,
  code: { text: 'Potassium' },
  valueQuantity: { value: 1, unit: 'mmol/L' },
  interpretation: code ? [{ coding: [{ code }] }] : undefined,
  subject: { reference: `Patient/p-${id}`, display: `Test Person ${id} (OpenMRS ID: X)` },
});

/** FHIR page n of a 3-page bundle with 250 results, critical only on the last page. */
function fhirPage(n: number, total = 250) {
  const next = n < 3 ? `http://other-host:8080/openmrs/ws/fhir2/R4?_getpages=abc&_getpagesoffset=${n * 100}&_count=100` : undefined;
  const size = n < 3 ? 100 : 50;
  return {
    data: {
      resourceType: 'Bundle',
      total,
      entry: Array.from({ length: size }, (_, i) => ({ resource: obs(`${n}-${i}`, n === 3 && i === 49 ? 'HH' : 'N') })),
      link: [{ relation: 'self', url: 'x' }, ...(next ? [{ relation: 'next', url: next }] : [])],
    },
  };
}

describe('paging (W-01, W-02)', () => {
  it('wsPath keeps the path from /ws/ so the app base and session cookie are used', () => {
    expect(wsPath('http://other-host:8080/openmrs/ws/fhir2/R4?_getpages=abc')).toBe('/ws/fhir2/R4?_getpages=abc');
    expect(wsPath('/ws/rest/v1/visit')).toBe('/ws/rest/v1/visit');
  });

  it('FHIR: follows link[next] to the end and reports complete', async () => {
    let n = 0;
    const { items, page } = await fetchFhirPages('/ws/fhir2/R4/Observation?x', 50, () => Promise.resolve(fhirPage(++n)));
    expect(items).toHaveLength(250);
    expect(page).toEqual({ fetched: 250, total: 250, complete: true, capped: false, pageError: undefined });
  });

  it('FHIR: stops at the cap and says so (capped, not complete)', async () => {
    let n = 0;
    const { items, page } = await fetchFhirPages('/x', 2, () => Promise.resolve(fhirPage(++n)));
    expect(items).toHaveLength(200);
    expect(page.capped).toBe(true);
    expect(page.complete).toBe(false);
  });

  it('FHIR: a later page failing keeps the rows and is reported; the first page failing throws', async () => {
    let n = 0;
    const res = await fetchFhirPages('/x', 50, () => (++n === 2 ? Promise.reject(new Error('net')) : Promise.resolve(fhirPage(n))));
    expect(res.items).toHaveLength(100);
    expect(res.page.complete).toBe(false);
    expect(res.page.pageError?.message).toBe('net');
    await expect(fetchFhirPages('/x', 50, () => Promise.reject(new Error('down')))).rejects.toThrow('down');
  });

  it('FHIR: fewer rows than Bundle.total without a next link is NOT complete', async () => {
    const { page } = await fetchFhirPages('/x', 50, () => Promise.resolve({ data: { total: 120, entry: [{ resource: obs('a') }] } }));
    expect(page.complete).toBe(false);
  });

  it('REST: follows links[rel=next]', async () => {
    const pages = [
      { results: [{ uuid: 'a' }], links: [{ rel: 'next', uri: 'http://h/openmrs/ws/rest/v1/visit?startIndex=1' }] },
      { results: [{ uuid: 'b' }], links: [{ rel: 'prev', uri: 'x' }] },
    ];
    const urls: Array<string> = [];
    const { items, page } = await fetchRestPages('/ws/rest/v1/visit?limit=1', 5, (u) => {
      urls.push(u);
      return Promise.resolve({ data: pages[urls.length - 1] });
    });
    expect(items.map((x: { uuid: string }) => x.uuid)).toEqual(['a', 'b']);
    expect(urls[1]).toBe('/ws/rest/v1/visit?startIndex=1');
    expect(page.complete).toBe(true);
  });

  it('useCriticalResultsToday reads every page before filtering: the critical result on page 3 is found', async () => {
    let n = 0;
    fetchMock.mockImplementation(() => Promise.resolve(fhirPage(++n)));
    const { result } = renderHook(() => useCriticalResultsToday(['HH', 'LL'], new Date('2026-12-03T10:00:00Z'), 50));
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0][0]).toContain('/Observation?category=laboratory&date=ge2026-11-30T10:00:00Z&_sort=-date&_count=100');
    expect(fetchMock.mock.calls[1][0]).toBe('/ws/fhir2/R4?_getpages=abc&_getpagesoffset=100&_count=100');
    expect(result.current.data).toHaveLength(1);
    expect(result.current.data?.[0]).toMatchObject({ id: '3-49', interpretationCode: 'HH', patientUuid: 'p-3-49', patientName: 'Test Person 3-49' });
    expect(result.current.page).toMatchObject({ fetched: 250, total: 250, complete: true });
  });

  it('W-07 useActiveMedications pages past 100 and keeps only active orders (no &status=active: fhir2 500)', async () => {
    const med = (id: string, status: string) => ({ id, status, medicationCodeableConcept: { text: `Drug ${id}` } });
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(
        url.includes('_getpages')
          ? { data: { total: 101, entry: [{ resource: med('late', 'active') }] } }
          : { data: { total: 101, entry: Array.from({ length: 100 }, (_, i) => ({ resource: med(`s${i}`, 'stopped') })), link: [{ relation: 'next', url: 'http://h/openmrs/ws/fhir2/R4?_getpages=m' }] } },
      ),
    );
    const { result } = renderHook(() => useActiveMedications('p', []));
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(fetchMock.mock.calls[0][0]).not.toContain('status=active');
    expect(result.current.data?.active.map((m) => m.id)).toEqual(['late']);
    expect(result.current.page).toMatchObject({ fetched: 101, complete: true });
  });
});
