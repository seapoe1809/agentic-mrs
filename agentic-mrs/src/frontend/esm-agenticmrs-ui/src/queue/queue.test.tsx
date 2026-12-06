/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useSession } from '@openmrs/esm-framework';
import { AddToQueueSheet, QueueView } from './queue.component';
import { addToQueue, backendOrder, buildAddToQueuePayload, endQueueEntry, isQueueKey, statusUuid, transitionQueueEntry } from '../resources/queue.resource';
import { failed, ok } from '../design-gallery/fixtures';
import { fixtureQueueEntries, fixtureQueues } from '../design-gallery/wire-gallery';
import { renderInApp } from '../test-utils/render';

const fetchMock = openmrsFetch as jest.Mock;
const now = new Date('2026-12-03T10:00:00Z');
const statusNames = { waiting: ['Waiting'], consult: ['In Service'] };
beforeEach(() => {
  fetchMock.mockReset();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
});

describe('queue resource (W-10)', () => {
  it('backend order: sortWeight (from priority, set by the queue module) then longest wait', () => {
    expect(backendOrder(fixtureQueueEntries(now).filter((e) => e.queueUuid === 'q-consult' && e.status === 'Waiting')).map((e) => e.uuid)).toEqual(['qe-2', 'qe-1', 'qe-3']);
  });

  it('status uuid by configured name; payloads match esm-service-queues-app', async () => {
    expect(statusUuid(fixtureQueues[0], ['in service'])).toBe('st-in');
    expect(statusUuid(fixtureQueues[0], ['Nope'])).toBeUndefined();
    expect(buildAddToQueuePayload({ visitUuid: 'v', patientUuid: 'p', queueUuid: 'q', statusUuid: 's', priorityUuid: 'pr', now })).toEqual({
      visit: { uuid: 'v' },
      queueEntry: { status: { uuid: 's' }, priority: { uuid: 'pr' }, queue: { uuid: 'q' }, patient: { uuid: 'p' }, startedAt: now.toISOString() },
    });
    fetchMock.mockResolvedValue({ data: {} });
    await addToQueue({ visitUuid: 'v', patientUuid: 'p', queueUuid: 'q', statusUuid: 's', priorityUuid: 'pr', now });
    expect(fetchMock.mock.calls[0][0]).toBe('/ws/rest/v1/visit-queue-entry');
    await transitionQueueEntry('e1', 'st-in', now);
    expect(fetchMock).toHaveBeenLastCalledWith('/ws/rest/v1/queue-entry/transition', expect.objectContaining({ body: { queueEntryToTransition: 'e1', newStatus: 'st-in', transitionDate: now.toISOString() } }));
    await endQueueEntry('e1', now);
    expect(fetchMock).toHaveBeenLastCalledWith('/ws/rest/v1/queue-entry/e1', expect.objectContaining({ method: 'POST', body: { endedAt: now.toISOString() } }));
    expect(isQueueKey(['amrs-paged', 'rest', 5, '/ws/rest/v1/queue-entry?isEnded=false'])).toBe(true);
  });
});

describe('Queue screen (W-10)', () => {
  const view = (over: Partial<React.ComponentProps<typeof QueueView>> = {}) => {
    const props = {
      queues: ok(fixtureQueues),
      entries: ok(fixtureQueueEntries(now)),
      selected: 'q-consult',
      onSelect: jest.fn(),
      statusNames,
      online: true,
      onCallIn: jest.fn(() => Promise.resolve()),
      onDone: jest.fn(() => Promise.resolve()),
      now,
      ...over,
    };
    renderInApp(<QueueView {...props} />, '/queue');
    return props;
  };

  it('one queue at a time: With staff then Waiting in backend order, priority as icon + word', () => {
    view();
    expect(screen.getByRole('button', { name: /Consultation/ })).toHaveAttribute('aria-pressed', 'true');
    const waiting = screen.getByRole('heading', { name: 'Waiting' }).closest('section')!;
    expect(within(waiting).getAllByRole('button', { name: /^Call in / }).map((b) => b.getAttribute('aria-label'))).toEqual([
      'Call in Meera Testcase',
      'Call in Asha Example',
      'Call in Jon Placeholder',
    ]);
    expect(within(waiting).getByText('Urgent')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Done with Ravi Sample' })).toBeInTheDocument();
  });

  it('row Call in / Done = one tap; "Call next" asks first and names who', async () => {
    const p = view();
    await userEvent.click(screen.getByRole('button', { name: 'Call in Asha Example' }));
    expect(p.onCallIn).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'qe-1' }), fixtureQueues[1]);
    await userEvent.click(screen.getByRole('button', { name: 'Done with Ravi Sample' }));
    expect(p.onDone).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'qe-4' }));
    await userEvent.click(screen.getByRole('button', { name: 'Call next' }));
    const dialog = screen.getByRole('dialog', { name: 'Call Meera Testcase?' });
    expect(dialog).toHaveTextContent('Urgent');
    expect(p.onCallIn).toHaveBeenCalledTimes(1);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Call in' }));
    expect(p.onCallIn).toHaveBeenLastCalledWith(expect.objectContaining({ uuid: 'qe-2' }), fixtureQueues[1]);
  });

  it('write error says what to do; 404 = queues not set up; empty queue', async () => {
    const { unmount } = renderInApp(
      <QueueView queues={ok(fixtureQueues)} entries={ok(fixtureQueueEntries(now))} selected="q-consult" onSelect={jest.fn()} statusNames={statusNames} online onCallIn={jest.fn().mockRejectedValue({ response: { status: 403 } })} onDone={jest.fn()} now={now} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Call in Asha Example' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("You don't have access to change the queue.");
    unmount();
    const r = renderInApp(<QueueView queues={failed(404)} entries={failed(404)} onSelect={jest.fn()} statusNames={statusNames} online onCallIn={jest.fn()} onDone={jest.fn()} />);
    expect(screen.getByText('Queues are not set up on this server.')).toBeInTheDocument();
    r.unmount();
    renderInApp(<QueueView queues={ok(fixtureQueues)} entries={ok([])} onSelect={jest.fn()} statusNames={statusNames} online onCallIn={jest.fn()} onDone={jest.fn()} />);
    expect(screen.getByText('Nobody is waiting in this queue.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Call next' })).not.toBeInTheDocument();
  });

  it('Add to queue: queue + priority (queue order, first = default); no visit -> visit type + "Start visit and add"', async () => {
    const onAdd = jest.fn(() => Promise.resolve());
    renderInApp(
      <AddToQueueSheet
        open
        onClose={jest.fn()}
        queues={ok(fixtureQueues)}
        hasVisit={false}
        visitTypes={ok([{ uuid: 'vt-fac', name: 'Facility Visit' }, { uuid: 'vt-opd', name: 'OPD Visit' }])}
        defaultVisitTypeUuid="vt-fac"
        locationName="OPD Block A"
        waitingNames={['Waiting']}
        online
        onAdd={onAdd}
      />,
    );
    const dialog = screen.getByRole('dialog', { name: 'Add to queue' });
    expect(within(dialog).getByRole('radio', { name: 'Triage' })).toHaveAttribute('aria-checked', 'true');
    expect(within(dialog).getByRole('radio', { name: 'Not Urgent' })).toHaveAttribute('aria-checked', 'true');
    expect(within(dialog).getByRole('radio', { name: 'Facility Visit' })).toHaveAttribute('aria-checked', 'true');
    expect(dialog).toHaveTextContent('No active visit. A visit starts now at OPD Block A');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Consultation' }));
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Urgent' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start visit and add' }));
    expect(onAdd).toHaveBeenCalledWith({ queue: fixtureQueues[1], priorityUuid: 'pr-u', statusUuid: 'st-wait', visitTypeUuid: 'vt-fac' });
  });
});
