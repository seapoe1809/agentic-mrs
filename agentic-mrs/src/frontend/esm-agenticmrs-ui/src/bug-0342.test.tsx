/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0342: a dose list whose refresh failed says so and from when it is; it stays on screen and doses can still be
// recorded. Due screen, ward Medicines, Tasks. Synthetic data only.
import React from 'react';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { PATIENT_UUID, fakePatient, setOnline, testConfig } from './test-utils/fixtures';
import { resetMarMissingCache } from './resources/mar.resource';
import { MedicinesDue, useMarFeature } from './chart/medicines-due.component';
import { MedicinesDueSection, WardMedicines, useMarWard } from './components/mar-lists.component';

const fetchMock = openmrsFetch as jest.Mock;
const T0 = new Date('2026-12-22T10:05:00Z'); // tests run in UTC
const STALE = "Couldn't refresh. This is the last list from 10:05.";
const slot = { scheduled: '2026-12-22T10:00:00Z', windowStart: '2026-12-22T09:00:00Z', windowEnd: '2026-12-22T11:00:00Z', status: 'due_now' };
const patientDue = {
  patient: PATIENT_UUID,
  configured: true,
  warnings: [],
  counts: { overdue: 0, due_now: 1 },
  results: [{ order: 'o1', drug: { uuid: 'd1', display: 'Paracetamol 500 mg' }, dose: 1, kind: 'SCHEDULED', slots: [slot], records: [] }],
};
const ward = (results: Array<object>) => ({ location: 'loc-ward', configured: true, results });
const ROW = { patient: { uuid: 'p-a', display: 'Arun Zztest' }, counts: { overdue: 0, due_now: 1 } };

let list: () => Promise<unknown>;
const ok = (data: unknown) => () => Promise.resolve({ data });
const fail = () => Promise.reject({ response: { status: 500 } });
const pass = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms));

function Due({ online = true }: { online?: boolean }) {
  return <MedicinesDue patientUuid={PATIENT_UUID} visit={{ uuid: 'v1' } as never} feature={useMarFeature(PATIENT_UUID)} online={online} />;
}
function Ward() {
  return <WardMedicines feature={useMarWard('loc-ward')} wardName="Ward A" />;
}
function Tasks() {
  return <MedicinesDueSection feature={useMarWard('loc-ward')} locationName="Ward A" />;
}
const open = (ui: React.ReactElement) => renderInApp(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>);

beforeEach(() => {
  jest.useFakeTimers({ now: T0 });
  setOnline(true);
  resetMarMissingCache();
  fetchMock.mockReset();
  fetchMock.mockImplementation((url: string) =>
    url.includes('/agenticmrs/mar') ? list() : Promise.resolve({ data: url.includes('/Patient/') ? fakePatient : { entry: [], results: [] } }),
  );
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u1', display: 'nurse', roles: [] } });
});
afterEach(() => jest.useRealTimers());

describe('BUG-0342 a failed refresh', () => {
  it.each([
    ['Due screen', <Due key="d" />, patientDue, /Paracetamol 500 mg/],
    ['ward Medicines', <Ward key="w" />, ward([ROW]), /Arun Zztest/],
    ['Tasks', <Tasks key="t" />, ward([ROW]), /Arun Zztest/],
  ])('%s: notice with the time of the last good list, the list stays; Try again clears it', async (_n, ui, data, shown) => {
    list = ok(data);
    open(ui);
    await pass(50);
    expect(screen.getAllByText(shown).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Couldn't refresh/)).not.toBeInTheDocument();
    list = fail;
    await pass(130_000); // two failed refreshes: the time stays that of the last good list
    const notice = screen.getByText(STALE).closest('[role="status"]') as HTMLElement;
    expect(notice).toHaveTextContent('Doses may have been given or become due since then.');
    expect(screen.getAllByText(shown).length).toBeGreaterThan(0);
    list = ok(data);
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }));
    await pass(50);
    expect(screen.queryByText(/Couldn't refresh/)).not.toBeInTheDocument();
  });

  it('Due screen: a dose can still be recorded from the old list', async () => {
    list = ok(patientDue);
    open(<Due />);
    await pass(50);
    list = fail;
    await pass(61_000);
    expect(screen.getByText(STALE)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Given: Paracetamol 500 mg' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it.each([
    ['ward Medicines', <Ward key="w" />, 'No medicines due on Ward A in the next hour.'],
    ['Tasks', <Tasks key="t" />, 'No doses due now at Ward A.'],
  ])('%s: an old empty list has the notice too', async (_n, ui, empty) => {
    list = ok(ward([{ ...ROW, counts: { later: 1 } }]));
    open(ui);
    await pass(50);
    list = fail;
    await pass(61_000);
    expect(screen.getByText(STALE)).toBeInTheDocument();
    expect(screen.getByText(empty)).toBeInTheDocument();
  });

  it('a list from another day has its date', async () => {
    list = ok(ward([ROW]));
    open(<Ward />);
    await pass(50);
    list = fail;
    jest.setSystemTime(new Date('2026-12-23T07:00:00Z'));
    await pass(61_000);
    expect(screen.getByText("Couldn't refresh. This is the last list from 22 Dec 10:05.")).toBeInTheDocument();
  });

  it('offline: the Due screen keeps its one offline line; a first load that fails keeps the error', async () => {
    list = ok(patientDue);
    const cache = new Map();
    const at = (online: boolean) => <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}><Due online={online} /></SWRConfig>;
    const a = renderInApp(at(true));
    await pass(50);
    list = fail;
    await pass(61_000);
    a.unmount();
    const b = renderInApp(at(false));
    await pass(50);
    expect(screen.getByText("Offline. You can see the last list from 10:05, but you can't record doses.")).toBeInTheDocument();
    expect(screen.queryByText(/Couldn't refresh/)).not.toBeInTheDocument();
    b.unmount();
    open(<Due />);
    await pass(50);
    expect(screen.getByText("Medicines due didn't load. Try again.")).toBeInTheDocument();
    expect(screen.queryByText(/Couldn't refresh/)).not.toBeInTheDocument();
  });
});
