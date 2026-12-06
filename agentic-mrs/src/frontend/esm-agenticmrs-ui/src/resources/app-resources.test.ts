/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import { renderHook, waitFor } from '@testing-library/react';
import { openmrsFetch, refetchCurrentUser } from '@openmrs/esm-framework';
import { buildTodayModel, mapPatientLite, mapVisits, omrsDate, subjectName, usePendingBills, useQueueEntries, useTodayVisits, useVisitHistory } from './today.resource';
import { RANGE_REP, buildVitalsPayload, checkRange, saveVitals, useVitalsRanges } from './vitals.resource';
import { BILL_REP, usePatientBill } from './checkout.resource';
import { useLoginLocations } from './session.resource';
import { endVisit, isVisitKey, startVisit, useVisitTypes } from './visit.resource';
import { clearRecentPatients, rememberPatient, searchable, usePatientSearch, useRecentPatients } from './patients.resource';
import { signIn } from './session.resource';
import dayjs from 'dayjs';
import { act } from 'react';

const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => fetchMock.mockReset());

describe('today resource', () => {
  it('maps REST visits to two-identifier rows', () => {
    const rows = mapVisits({
      results: [
        {
          uuid: 'v',
          startDatetime: '2026-12-03T08:00:00.000+0000',
          visitType: { display: 'OPD' },
          patient: {
            uuid: 'p',
            display: 'TEST-1 - Asha Example',
            person: { display: 'Asha Example', gender: 'F', age: 35 },
            identifiers: [
              { identifier: 'OLD', voided: true },
              { identifier: 'TEST-1', preferred: true },
            ],
          },
        },
      ],
    });
    expect(rows[0].patient).toEqual({ uuid: 'p', name: 'Asha Example', gender: 'F', age: 35, birthdate: undefined, identifier: 'TEST-1' });
    expect(mapPatientLite({ uuid: 'x', display: 'ID9 - Ravi Sample' }).name).toBe('Ravi Sample');
    expect(subjectName('Asha Example (OpenMRS ID: 1)')).toBe('Asha Example');
  });

  it('joins queue status (by config names) with visits; finished = closed visit', () => {
    const now = new Date('2026-12-03T10:00:00Z');
    const p = (uuid: string) => ({ uuid, name: uuid });
    const model = buildTodayModel(
      [
        { uuid: 'v1', patient: p('a'), start: '2026-12-03T08:00:00Z' },
        { uuid: 'v2', patient: p('b'), start: '2026-12-03T08:10:00Z', stop: '2026-12-03T09:00:00Z' },
        { uuid: 'v3', patient: p('c'), start: '2026-12-03T09:00:00Z' },
      ],
      [
        { uuid: 'q1', status: 'Waiting', startedAt: '2026-12-03T09:30:00Z', patient: p('a') },
        { uuid: 'q2', status: 'In Service', patient: p('d') },
      ],
      { waiting: ['waiting'], consult: ['in service'] },
      now,
    );
    expect(model.counts).toEqual({ waiting: 1, consult: 1, visit: 1, finished: 1 });
    expect(model.rows[0]).toMatchObject({ status: 'waiting', waitMinutes: 30 });
    expect(model.longestWait).toBe(30);
    expect(model.total).toBe(4);
  });

  it('useTodayVisits asks REST for visits started since local midnight', async () => {
    fetchMock.mockResolvedValue({ data: { results: [] } });
    const { result } = renderHook(() => useTodayVisits({ now: new Date('2026-12-03T15:00:00Z') }));
    await waitFor(() => expect(result.current.data).toEqual([]));
    expect(fetchMock.mock.calls[0][0]).toContain(`fromStartDate=${encodeURIComponent(omrsDate(dayjs('2026-12-03T15:00:00Z').startOf('day')))}`);
    expect(fetchMock.mock.calls[0][0]).toContain('/visit?includeInactive=true');
    expect(fetchMock.mock.calls[0][0]).not.toContain('location=');
  });

  it('W-02: every REST list asks for limit=100 + totalCount and follows links[rel=next]; W-05 location filter', async () => {
    const pageOf = (url: string) =>
      url.includes('startIndex=100')
        ? { data: { results: [{ uuid: 'second-page', startDatetime: '2026-12-03T09:00:00.000+0000' }], totalCount: 101 } }
        : { data: { results: Array.from({ length: 100 }, (_, i) => ({ uuid: `r${i}`, startDatetime: '2026-12-03T08:00:00.000+0000' })), totalCount: 101, links: [{ rel: 'next', uri: `http://h/openmrs${url}&startIndex=100` }] } };
    fetchMock.mockImplementation((url: string) => Promise.resolve(pageOf(url)));
    const visits = renderHook(() => useTodayVisits({ location: 'loc-1' })).result;
    const queue = renderHook(() => useQueueEntries({ location: 'loc-1' })).result;
    const bills = renderHook(() => usePendingBills()).result;
    await waitFor(() => expect(visits.current.data).toHaveLength(101));
    await waitFor(() => expect(queue.current.data).toHaveLength(101));
    await waitFor(() => expect(bills.current.data).toHaveLength(101));
    const firsts = fetchMock.mock.calls.map(([u]) => u as string).filter((u) => !u.includes('startIndex'));
    expect(firsts.every((u) => u.includes('limit=100') && u.includes('totalCount=true'))).toBe(true);
    expect(firsts.find((u) => u.includes('/visit?'))).toContain('&location=loc-1');
    expect(firsts.find((u) => u.includes('/queue-entry?'))).toContain('&location=loc-1');
    expect(visits.current.page).toMatchObject({ fetched: 101, total: 101, complete: true });
  });

  it('W-02: a list that hits the page cap reports capped (not complete)', async () => {
    fetchMock.mockResolvedValue({ data: { results: [{ uuid: 'a', startDatetime: '2026-12-03T08:00:00.000+0000' }], totalCount: 900, links: [{ rel: 'next', uri: '/ws/rest/v1/visit?startIndex=1' }] } });
    const { result } = renderHook(() => useTodayVisits({ maxPages: 2 }));
    await waitFor(() => expect(result.current.page).toBeDefined());
    expect(result.current.page).toMatchObject({ fetched: 2, total: 900, complete: false, capped: true });
  });

  it('useVisitHistory: one totalCount query per day, oldest first', async () => {
    fetchMock.mockImplementation((url: string) => Promise.resolve({ data: { totalCount: url.includes('2026-12-03T00') ? 4 : 1 } }));
    const { result } = renderHook(() => useVisitHistory(3, new Date('2026-12-03T15:00:00')));
    await waitFor(() => expect(result.current.data).toHaveLength(3));
    expect(result.current.data!.map((d) => d.count)).toEqual([1, 1, 4]);
    expect(fetchMock.mock.calls.every(([u]) => u.includes('totalCount=true') && u.includes('limit=1'))).toBe(true);
  });
});

describe('vitals resource', () => {
  const r = { concept: 'c', lowAbsolute: 0, lowCritical: 5, lowNormal: 10, hiNormal: 20, hiCritical: 30, hiAbsolute: 50, allowDecimal: true };
  it('checkRange mirrors O3 vitals boundaries, from backend ranges only', () => {
    expect(checkRange(15, r)).toBe('normal');
    expect(checkRange(21, r)).toBe('high');
    expect(checkRange(9, r)).toBe('low');
    expect(checkRange(30, r)).toBe('critical-high');
    expect(checkRange(5, r)).toBe('critical-low');
    expect(checkRange(51, r)).toBe('above-absolute');
    expect(checkRange(-1, r)).toBe('below-absolute');
    expect(checkRange(15.5, { ...r, allowDecimal: false })).toBe('not-whole');
    expect(checkRange(15, undefined)).toBe('unknown');
    expect(checkRange(99, { concept: 'c', hiNormal: null })).toBe('normal'); // missing limits never invent one
  });

  it('builds the O3 esm-patient-vitals-app encounter payload in the active visit', () => {
    const payload = buildVitalsPayload({
      patientUuid: 'p',
      encounterTypeUuid: 'et',
      locationUuid: 'loc',
      visitUuid: 'v',
      values: { pulse: 80, temperature: 37.2 },
      concepts: { pulse: 'c-pulse', temperature: 'c-temp' } as never,
    });
    expect(payload).toEqual({
      patient: 'p',
      encounterType: 'et',
      location: 'loc',
      visit: 'v',
      obs: [
        { concept: 'c-pulse', value: 80 },
        { concept: 'c-temp', value: 37.2 },
      ],
    });
  });

  it('saveVitals POSTs one encounter', async () => {
    fetchMock.mockResolvedValue({ data: { uuid: 'e' } });
    await saveVitals({ patient: 'p', encounterType: 'et', visit: 'v', obs: [{ concept: 'c', value: 1 }] });
    expect(fetchMock).toHaveBeenCalledWith('/ws/rest/v1/encounter', expect.objectContaining({ method: 'POST', body: expect.objectContaining({ visit: 'v' }) }));
  });

  it('useVitalsRanges: patient-specific concept reference ranges keyed by concept', async () => {
    fetchMock.mockResolvedValue({ data: { results: [{ concept: 'c1', hiNormal: 1 }] } });
    const { result } = renderHook(() => useVitalsRanges('p', ['c1', 'c2']));
    await waitFor(() => expect(result.current.data).toEqual({ c1: { concept: 'c1', hiNormal: 1 } }));
    expect(fetchMock.mock.calls[0][0]).toBe(`/ws/rest/v1/conceptreferencerange?patient=p&concept=c1,c2&v=${RANGE_REP}`);
    expect(RANGE_REP).not.toContain('full');
  });
});

describe('patients resource', () => {
  it('searches only from 3 letters or 2 characters with a digit', () => {
    expect(searchable('as')).toBe(false);
    expect(searchable('ash')).toBe(true);
    expect(searchable('1a')).toBe(true);
  });

  it('usePatientSearch skips short queries and maps results', async () => {
    fetchMock.mockResolvedValue({ data: { results: [{ uuid: 'p', person: { display: 'Asha Example' }, identifiers: [{ identifier: 'TEST-1' }] }] } });
    const { result, rerender } = renderHook(({ q }) => usePatientSearch(q), { initialProps: { q: 'as' } });
    expect(fetchMock).not.toHaveBeenCalled();
    rerender({ q: 'asha' });
    await waitFor(() => expect(result.current.data?.[0].identifier).toBe('TEST-1'));
    expect(fetchMock.mock.calls[0][0]).toContain('/patient?q=asha&limit=50');
  });

  it('recent patients: in memory, newest first, max 5, cleared on sign-out', () => {
    const { result } = renderHook(() => useRecentPatients());
    act(() => {
      for (let i = 0; i < 7; i++) {
        rememberPatient({ uuid: `p${i}`, name: `P${i}` });
      }
      rememberPatient({ uuid: 'p3', name: 'P3' });
    });
    expect(result.current.map((p) => p.uuid)).toEqual(['p3', 'p6', 'p5', 'p4', 'p2']);
    act(() => clearRecentPatients());
    expect(result.current).toEqual([]);
  });
});

describe('session resource', () => {
  it('signIn maps the framework session result', async () => {
    (refetchCurrentUser as jest.Mock).mockResolvedValueOnce({ session: { authenticated: true } });
    expect(await signIn('u', 'p')).toBe('ok');
    expect(refetchCurrentUser).toHaveBeenCalledWith('u', 'p');
    (refetchCurrentUser as jest.Mock).mockResolvedValueOnce({ session: { authenticated: false } });
    expect(await signIn('u', 'bad')).toBe('wrong-credentials');
    (refetchCurrentUser as jest.Mock).mockRejectedValueOnce(new Error('network'));
    expect(await signIn('u', 'p')).toBe('unreachable');
  });
});

describe('W-04 minimum-necessary representations', () => {
  it('patient bill: custom rep (no cashier, cash point, payment attributes), limit + paging', async () => {
    fetchMock.mockResolvedValue({ data: { results: [{ uuid: 'b', status: 'PENDING', lineItems: [], payments: [] }] } });
    const { result } = renderHook(() => usePatientBill('p'));
    await waitFor(() => expect(result.current.data?.uuid).toBe('b'));
    const url = fetchMock.mock.calls[0][0] as string;
    expect(url).toBe(`/ws/rest/v1/billing/bill?patientUuid=p&limit=100&v=${BILL_REP}`);
    expect(BILL_REP).not.toMatch(/cashier|cashPoint|attributes|full|paymentStatus/);
  });

  it('login locations: _elements=id,name with explicit _summary=false, paged', async () => {
    fetchMock.mockResolvedValue({ data: { total: 2, entry: [{ resource: { id: 'b', name: 'Ward B' } }, { resource: { id: 'a', name: 'OPD A' } }] } });
    const { result } = renderHook(() => useLoginLocations());
    await waitFor(() => expect(result.current.data).toHaveLength(2));
    expect(result.current.data?.[0]).toEqual({ uuid: 'a', name: 'OPD A' });
    const url = fetchMock.mock.calls[0][0] as string;
    expect(url).toContain('_elements=id,name');
    expect(url).toContain('_summary=false'); // openmrsFetch would add _summary=data, which fhir2 rejects with _elements
  });
});

describe('W-08 visit start / end', () => {
  it('startVisit POSTs patient, visit type, session location, start time; endVisit sets stopDatetime', async () => {
    fetchMock.mockResolvedValue({ data: { uuid: 'new-visit' } });
    const now = new Date('2026-12-03T10:00:00Z');
    expect(await startVisit({ patientUuid: 'p', visitTypeUuid: 'vt', locationUuid: 'loc', now })).toEqual({ uuid: 'new-visit' });
    expect(fetchMock).toHaveBeenCalledWith(
      '/ws/rest/v1/visit',
      expect.objectContaining({ method: 'POST', body: { patient: 'p', visitType: 'vt', location: 'loc', startDatetime: omrsDate(dayjs(now)) } }),
    );
    await endVisit('v1', now);
    expect(fetchMock).toHaveBeenLastCalledWith('/ws/rest/v1/visit/v1', expect.objectContaining({ method: 'POST', body: { stopDatetime: omrsDate(dayjs(now)) } }));
  });

  it('isVisitKey matches string and paged keys (refresh after a visit write)', () => {
    expect(isVisitKey('/ws/rest/v1/visit?patient=p&includeInactive=false')).toBe(true);
    expect(isVisitKey(['amrs-paged', 'rest', 5, '/ws/rest/v1/visit?includeInactive=true'])).toBe(true);
    expect(isVisitKey('amrs-visit-history:7:2026-12-03:all')).toBe(true);
    expect(isVisitKey('/ws/fhir2/R4/AllergyIntolerance?patient=p')).toBe(false);
  });

  it('visit types: retired ones are hidden', async () => {
    fetchMock.mockResolvedValue({ data: { results: [{ uuid: 'a', display: 'Facility Visit' }, { uuid: 'b', display: 'Old', retired: true }] } });
    const { result } = renderHook(() => useVisitTypes());
    await waitFor(() => expect(result.current.data).toEqual([{ uuid: 'a', name: 'Facility Visit' }]));
  });
});
