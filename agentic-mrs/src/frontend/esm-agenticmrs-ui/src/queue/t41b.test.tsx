/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { QueueView } from './queue.component';
import AfterVitals from './after-vitals.component';
import { queueVitalsWords } from './queue-row-facts';
import {
  type QueueBoardRow,
  foldQueueVitals,
  lastQueueKey,
  mapBoardEntry,
  readLastQueue,
  suggestPriority,
  writeLastQueue,
} from '../resources/queue.resource';
import { mapVisitChecklist } from '../resources/visit.resource';
import { EndVisitSheet } from '../components/visit-sheets.component';
import { groupByMonth, nextPastWindow } from '../chart/chart-lists.component';
import { mapPastOrders } from '../resources/orders.resource';
import { Segmented } from '../kit/collections.component';
import { ok } from '../design-gallery/fixtures';
import { fixtureQueueEntries, fixtureQueues } from '../design-gallery/wire-gallery';
import { renderInApp } from '../test-utils/render';
import { testConfig } from '../test-utils/fixtures';

// TASK-0041 Lane B: nurse loop (Call in opens the chart, hand-off after vitals, Next patient), doctor loop (remembered
// queue, Call in and open chart, Finish visit closes the queue entry), queue rows (vitals, critical words, Mine / All),
// 200 % text (Send to wraps, Call next docks), Past orders (Show older).

const fetchMock = openmrsFetch as jest.Mock;
const now = new Date('2026-12-10T10:00:00Z');
const statusNames = { waiting: ['Waiting'], consult: ['In Service'] };
const [triage, consult] = fixtureQueues;
const T = ((k: string, d: string, o?: Record<string, unknown>) =>
  d.replace(/{{(\w+)}}/g, (_, x) => String(o?.[x] ?? ''))) as unknown as Parameters<typeof queueVitalsWords>[1];

beforeEach(() => {
  fetchMock.mockReset();
  window.localStorage.clear();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u-doc', display: 'doc' }, sessionLocation: { uuid: 'loc-a', display: 'OPD' } });
  (useConfig as jest.Mock).mockReturnValue(testConfig());
});

describe('#6/#7 queue resource helpers', () => {
  it('suggestPriority keeps the priority, suggests Urgent for critical vitals, never lowers Emergency', () => {
    expect(suggestPriority(consult, 'Not Urgent')).toBe('pr-nu');
    expect(suggestPriority(consult, 'Not Urgent', ['Urgent'], true)).toBe('pr-u');
    expect(suggestPriority(consult, 'Emergency', ['Urgent'], true)).toBe('pr-e');
    expect(suggestPriority(consult, undefined)).toBe('pr-nu');
    expect(suggestPriority(undefined, 'Urgent')).toBeUndefined();
  });

  it('remembers the last queue per user on this device', () => {
    writeLastQueue('u-doc', 'q-consult');
    writeLastQueue('u-nurse', 'q-triage');
    expect(readLastQueue('u-doc')).toBe('q-consult');
    expect(readLastQueue('u-nurse')).toBe('q-triage');
    expect(readLastQueue(undefined)).toBeUndefined();
    expect(window.localStorage.getItem(lastQueueKey('u-doc'))).toBe('q-consult');
  });

  it('board rows carry the creator (who called the patient in)', () => {
    const row = mapBoardEntry({ uuid: 'e1', status: { display: 'In Service' }, auditInfo: { creator: { uuid: 'u-doc', display: 'doc' } } });
    expect(row.createdBy).toEqual({ uuid: 'u-doc', username: 'doc' });
    expect(mapBoardEntry({ uuid: 'e2' }).createdBy).toBeUndefined();
  });
});

describe('#11 queue row vitals', () => {
  const obs = (p: string, code: string, value: number, at: string, interp?: string) => ({
    id: `${p}-${code}-${at}`,
    subject: { reference: `Patient/${p}` },
    code: { coding: [{ code }] },
    valueQuantity: { value },
    effectiveDateTime: at,
    interpretation: interp ? [{ coding: [{ code: interp }] }] : undefined,
  });
  const keys = { c5087: 'pulse', c5088: 'temperature', c5085: 'systolicBloodPressure' } as const;

  it('newest reading per patient; critical = newest value of each vital with a critical code', () => {
    const facts = foldQueueVitals(
      [
        obs('p1', 'c5087', 118, '2026-12-10T05:24:30Z', 'HH'),
        obs('p1', 'c5088', 38.7, '2026-12-10T05:24:30Z', 'HH'),
        obs('p1', 'c5085', 168, '2026-12-10T05:24:30Z', 'H'),
        obs('p1', 'c5087', 70, '2026-12-10T03:00:00Z', 'N'),
        obs('p2', 'c5087', 30, '2026-12-10T02:00:00Z', 'LL'),
        obs('p2', 'c5087', 80, '2026-12-10T04:00:00Z', 'N'),
      ],
      keys,
      ['HH', 'LL', 'AA'],
    );
    expect(facts.p1).toEqual({ at: '2026-12-10T05:24:30Z', critical: [{ key: 'pulse', value: 118 }, { key: 'temperature', value: 38.7 }] });
    expect(facts.p2.critical).toEqual([]); // an older critical pulse is not today's state
    expect(queueVitalsWords(facts.p1, T).critical).toBe('Critical: HR 118, Temp 38.7');
    expect(queueVitalsWords(undefined, T).spoken).toBe('No vitals yet today');
  });

  const view = (over: Partial<React.ComponentProps<typeof QueueView>> = {}) => {
    const onCallIn = jest.fn(() => Promise.resolve());
    renderInApp(
      <Routes>
        <Route
          path="/queue"
          element={
            <QueueView
              queues={ok(fixtureQueues)}
              entries={ok(fixtureQueueEntries(now))}
              selected="q-consult"
              onSelect={jest.fn()}
              statusNames={statusNames}
              online
              onCallIn={onCallIn}
              onDone={jest.fn()}
              now={now}
              {...over}
            />
          }
        />
        <Route path="/patient/:uuid/summary" element={<p>chart</p>} />
      </Routes>,
      '/queue',
    );
    return { onCallIn };
  };

  it('rows say vitals time and critical values in words (badge with icon + word), and read them aloud', () => {
    view({ vitals: { 'fx-0003': { at: '2026-12-10T09:31:00Z', critical: [{ key: 'pulse', value: 118 }] } } });
    const row = screen.getByRole('button', { name: /^Meera Testcase/ });
    expect(row.getAttribute('aria-label')).toMatch(/Critical: HR 118/);
    expect(screen.getAllByTestId('queue-vitals-critical')[0]).toHaveTextContent('Critical: HR 118');
    expect(screen.getAllByText('No vitals yet today').length).toBeGreaterThan(0);
  });

  it('Mine / All: Mine shows only the patients this user called in', async () => {
    const entries = fixtureQueueEntries(now).map((e) => (e.uuid === 'qe-4' ? ({ ...e, createdBy: { uuid: 'u-other' } } as QueueBoardRow) : e));
    entries.push({ ...entries[3], uuid: 'qe-9', patient: { uuid: 'fx-0007', name: 'Priya Mockley' }, createdBy: { uuid: 'u-doc' } } as QueueBoardRow);
    view({ entries: ok(entries), me: 'u-doc', staffNames: { 'u-other': 'Test Doctor-Two' } });
    const staff = () => screen.getByRole('heading', { name: /^With (staff|you)$/ }).closest('section')!;
    expect(within(staff()).getByText('With Test Doctor-Two')).toBeInTheDocument();
    expect(within(staff()).getByText('With you')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Mine' }));
    expect(within(staff()).queryByText('Ravi Sample')).toBeNull();
    expect(within(staff()).getByText('Priya Mockley')).toBeInTheDocument();
  });

  it('#6: Call in opens the chart (config default); Call next confirm says "Call in and open chart"', async () => {
    const { onCallIn } = view({ openChartOnCallIn: true });
    await userEvent.click(screen.getByRole('button', { name: 'Call in Asha Example' }));
    expect(onCallIn).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('location')).toHaveTextContent('/patient/fx-0001/summary');
  });

  it('#7: Call next -> confirm "Call in and open chart" = 2 taps to the chart', async () => {
    const { onCallIn } = view({ openChartOnCallIn: true });
    await userEvent.click(screen.getByRole('button', { name: 'Call next' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Call in and open chart' }));
    expect(onCallIn).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('location')).toHaveTextContent('/patient/fx-0003/summary');
  });

  it('openChartOnCallIn false: Call in stays on the queue', async () => {
    view({ openChartOnCallIn: false });
    await userEvent.click(screen.getByRole('button', { name: 'Call in Asha Example' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/queue');
  });

  it('#6 "Next patient": the next waiting row\'s Call in gets focus', () => {
    view({ focusNext: true });
    expect(document.activeElement).toHaveAccessibleName('Call in Meera Testcase');
  });
});

describe('#6 after vitals: one-tap hand-off and Next patient', () => {
  const entry = { ...fixtureQueueEntries(now)[4], uuid: 'qe-5', patient: { uuid: 'fx-0005', name: 'Lena Fixture' } };
  const queuesRest = { results: fixtureQueues.map((q) => ({ uuid: q.uuid, display: q.name, allowedStatuses: q.statuses.map((s) => ({ uuid: s.uuid, display: s.name })), allowedPriorities: q.priorities.map((p) => ({ uuid: p.uuid, display: p.name })) })) };
  const restEntry = { uuid: 'qe-5', status: { uuid: 'st-in', display: 'In Service' }, priority: { display: 'Not Urgent' }, queue: { uuid: 'q-triage', display: 'Triage' }, patient: { uuid: 'fx-0005', display: 'Lena Fixture' } };

  beforeEach(() => {
    (useConfig as jest.Mock).mockReturnValue({ ...testConfig(), queue: { defaultQueueUuid: '', handOff: { 'q-triage': 'q-consult' }, urgentPriorityNames: ['Urgent'] } });
    fetchMock.mockImplementation((url: string, o?: { method?: string }) => {
      if (o?.method === 'POST') {
        return Promise.resolve({ data: { uuid: 'qe-new' } });
      }
      if (url.includes('/queue-entry?')) {
        return Promise.resolve({ data: { results: [restEntry] } });
      }
      if (url.includes('/queue?')) {
        return Promise.resolve({ data: queuesRest });
      }
      return Promise.resolve({ data: { results: [] } });
    });
  });

  it('critical values: "Send to Consultation" sends as Urgent in one tap (one transition)', async () => {
    renderInApp(
      <AfterVitals patientUuid="fx-0005" entry={{ ...entry, queueUuid: 'q-triage', queue: 'Triage', status: 'In Service' }} critical={[{ key: 'pulse', label: 'Pulse', value: '138 bpm', word: 'Critical high' }]} savedAt={now} />,
    );
    expect(screen.getByTestId('after-vitals-critical')).toHaveTextContent('Critical: Pulse 138 bpm');
    const send = await screen.findByRole('button', { name: 'Send to Consultation' });
    await waitFor(() => expect(send).toBeEnabled());
    expect(screen.getByTestId('after-vitals-plan')).toHaveTextContent('as Urgent');
    await userEvent.click(send);
    const writes = fetchMock.mock.calls.filter(([, o]) => o?.method === 'POST');
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe('/ws/rest/v1/queue-entry/transition');
    expect(writes[0][1].body).toMatchObject({ queueEntryToTransition: 'qe-5', newQueue: 'q-consult', newStatus: 'st-wait', newPriority: 'pr-u' });
  });

  it('no write before the tap; Next patient goes to the queue', async () => {
    renderInApp(<AfterVitals patientUuid="fx-0005" entry={{ ...entry, queueUuid: 'q-triage', queue: 'Triage' }} critical={[]} savedAt={now} />, '/patient/fx-0005/vitals');
    await screen.findByRole('button', { name: 'Send to Consultation' });
    expect(fetchMock.mock.calls.some(([, o]) => o?.method === 'POST')).toBe(false);
    await userEvent.click(screen.getByTestId('next-patient'));
    expect(screen.getByTestId('location')).toHaveTextContent('/queue');
  });
});

describe('#7 Finish visit', () => {
  it('checklist counts notes, diagnoses and prescriptions of this visit (voided and DISCONTINUE ignored)', () => {
    expect(
      mapVisitChecklist(
        {
          encounters: [
            { encounterType: { uuid: 'note' }, diagnoses: [{}, { voided: true }], orders: [] },
            { encounterType: { uuid: 'order' }, orders: [{ orderType: { uuid: 'drug' } }, { orderType: { uuid: 'drug' }, action: 'DISCONTINUE' }, { orderType: { uuid: 'lab' } }] },
            { voided: true, encounterType: { uuid: 'note' } },
          ],
        },
        ['note'],
        'drug',
      ),
    ).toEqual({ notes: 1, diagnoses: 1, prescriptions: 1 });
  });

  it('shows the checklist (never blocks), one confirm ends the visit then the queue entry', async () => {
    fetchMock.mockImplementation((url: string, o?: { method?: string }) => {
      if (o?.method === 'POST') {
        return Promise.resolve({ data: {} });
      }
      if (url.includes('/visit/v1?')) {
        return Promise.resolve({ data: { encounters: [{ encounterType: { uuid: testConfig().visitNote.encounterTypeUuid }, diagnoses: [], orders: [] }] } });
      }
      if (url.includes('/queue-entry?')) {
        return Promise.resolve({ data: { results: [{ uuid: 'qe-1', startedAt: '2026-12-10T09:00:00Z', visit: { uuid: 'v1' }, status: { display: 'In Service' } }] } });
      }
      return Promise.resolve({ data: [] });
    });
    const onEnd = jest.fn(() => Promise.resolve());
    renderInApp(
      <Routes>
        <Route
          path="/patient/:patientUuid/summary"
          element={<EndVisitSheet open onClose={jest.fn()} visit={{ uuid: 'v1', type: 'OPD', started: '2026-12-10T09:00:00Z' } as never} patientName="Asha Example" online onEnd={onEnd} />}
        />
      </Routes>,
      '/patient/fx-0001/summary',
    );
    const sheet = screen.getByRole('dialog', { name: 'Finish visit' });
    await waitFor(() => expect(within(sheet).getByTestId('finish-note')).toHaveTextContent('Saved'));
    expect(within(sheet).getByTestId('finish-diagnoses')).toHaveTextContent('Not yet');
    expect(within(sheet).getByRole('button', { name: 'Add in note: Diagnoses' })).toBeInTheDocument();
    expect(within(sheet).getByTestId('finish-skip')).toBeInTheDocument();
    // reads only (the appointments search is a POST read) until the Finish tap
    expect(fetchMock.mock.calls.some(([u, o]) => o?.method === 'POST' && !String(u).includes('/appointments/search'))).toBe(false);
    await userEvent.click(within(sheet).getByTestId('finish-visit'));
    expect(onEnd).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/ws/rest/v1/queue-entry/qe-1', expect.objectContaining({ method: 'POST', body: { endedAt: expect.any(String) } })));
  });

  it('visit end refused: the queue is not touched', async () => {
    fetchMock.mockResolvedValue({ data: { results: [] } });
    renderInApp(
      <Routes>
        <Route path="/patient/:patientUuid/summary" element={<EndVisitSheet open onClose={jest.fn()} visit={{ uuid: 'v1', type: 'OPD' } as never} online onEnd={() => Promise.reject({ response: { status: 403 } })} />} />
      </Routes>,
      '/patient/fx-0001/summary',
    );
    await userEvent.click(screen.getByTestId('finish-visit'));
    expect(await screen.findByRole('alert')).toHaveTextContent("You don't have access to end visits.");
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/queue-entry'))).toBe(false);
  });
});

describe('#12 Past orders: Show older', () => {
  it('windows step 30 -> 90 -> 365 -> all; months newest first', () => {
    expect([30, 90, 365, Infinity].map(nextPastWindow)).toEqual([90, 365, Infinity, undefined]);
    const raw = [
        { uuid: 'a', dateStopped: '2026-11-20T10:00:00Z', concept: { display: 'A' } },
        { uuid: 'b', dateStopped: '2025-01-05T10:00:00Z', concept: { display: 'B' } },
        { uuid: 'c', dateStopped: '2026-11-02T10:00:00Z', concept: { display: 'C' } },
    ] as never;
    const rows = mapPastOrders(raw, Infinity, now);
    expect(rows.map((r) => r.uuid)).toEqual(['a', 'c', 'b']);
    expect(mapPastOrders(raw, 30, now).map((r) => r.uuid)).toEqual(['a']); // 2 Nov is 38 days back
    expect(groupByMonth(rows, (o) => o.ended).map(([m, l]) => [m, l.length])).toEqual([['2026-11', 2], ['2025-01', 1]]);
  });
});

describe('#14 200 % text', () => {
  it('Segmented wrap: options can flow onto more lines', () => {
    renderInApp(<Segmented label="Priority" value="a" onChange={jest.fn()} options={[{ key: 'a', label: 'Not Urgent' }, { key: 'b', label: 'Emergency' }]} wrap />);
    expect(screen.getByRole('radiogroup', { name: 'Priority' }).className).toMatch(/segWrap/);
  });
});
