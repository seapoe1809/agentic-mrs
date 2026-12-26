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
import { addToQueue, backendOrder, buildAddToQueuePayload, endQueueEntry, endTimeFor, isQueueKey, statusUuid, transitionQueueEntry } from '../resources/queue.resource';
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

describe('BUG-0041: Done right after Call in', () => {
  const at = new Date('2026-12-10T01:41:53.860Z');
  const refusal = { response: { status: 400 }, responseBody: { error: { message: '[Invalid Submission]', globalErrors: [{ code: 'queueEntry.endedAt.invalid', message: 'Queue entry endedAt should be after the startedAt date' }] } } };

  it('transition and end times are whole seconds (the DB rounds milliseconds up)', async () => {
    fetchMock.mockResolvedValue({ data: {} });
    await transitionQueueEntry('e1', 'st-in', at);
    expect(fetchMock.mock.calls[0][1].body.transitionDate).toBe('2026-12-10T01:41:53.000Z');
    expect(endTimeFor(at).toISOString()).toBe('2026-12-10T01:41:53.000Z');
  });

  it('end is at least 1 s after the listed start', () => {
    expect(endTimeFor(at, '2026-12-10T01:41:54.000+0000').toISOString()).toBe('2026-12-10T01:41:55.000Z');
    expect(endTimeFor(at, '2026-12-10T01:41:53.000Z').toISOString()).toBe('2026-12-10T01:41:54.000Z');
    expect(endTimeFor(at, '2026-12-10T01:30:00.000Z').toISOString()).toBe('2026-12-10T01:41:53.000Z');
    expect(endTimeFor(at, 'not a date').toISOString()).toBe('2026-12-10T01:41:53.000Z');
  });

  it('on the "endedAt before startedAt" 400 it reads the stored start and retries once', async () => {
    fetchMock
      .mockRejectedValueOnce(refusal)
      .mockResolvedValueOnce({ data: { uuid: 'e1', startedAt: '2026-12-10T01:41:55.000+0000' } })
      .mockResolvedValueOnce({ data: {} });
    await endQueueEntry('e1', at, '2026-12-10T01:41:50.000Z');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1][0]).toBe('/ws/rest/v1/queue-entry/e1?v=custom:(uuid,startedAt)');
    expect(fetchMock.mock.calls[2][1].body.endedAt).toBe('2026-12-10T01:41:56.000Z');
  });

  it('other errors are not retried', async () => {
    fetchMock.mockRejectedValueOnce({ response: { status: 500 } });
    await expect(endQueueEntry('e1', at)).rejects.toEqual({ response: { status: 500 } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a refused change says so in plain words, not "check your connection"', async () => {
    renderInApp(
      <QueueView queues={ok(fixtureQueues)} entries={ok(fixtureQueueEntries(now))} selected="q-consult" onSelect={jest.fn()} statusNames={statusNames} online onCallIn={jest.fn()} onDone={jest.fn().mockRejectedValue(refusal)} now={now} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Done with Ravi Sample' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("The queue didn't accept the change. Wait a few seconds and try again.");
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

  it('TASK-0039 #4: with-staff rows offer "Send to…" (hand-off sheet, priority kept); one tap on Send calls onSend', async () => {
    const onSend = jest.fn(() => Promise.resolve());
    view({ sendTo: { handOff: {}, onSend } });
    const staff = screen.getByRole('heading', { name: 'With staff' }).closest('section')!;
    const btn = within(staff).getAllByRole('button', { name: /^Send .* to another queue$/ })[0];
    await userEvent.click(btn);
    const sheet = screen.getByRole('dialog', { name: 'Send to another queue' });
    await userEvent.click(within(sheet).getByTestId('send-to-queue'));
    expect(onSend).toHaveBeenCalledTimes(1);
    const [entry, args] = (onSend.mock.calls[0] as unknown) as [{ queueUuid: string }, { queue: { uuid: string } }];
    expect(args.queue.uuid).not.toBe(entry.queueUuid);
  });

  it('no sendTo prop: no "Send to…" button', () => {
    view();
    expect(screen.queryByRole('button', { name: /to another queue$/ })).toBeNull();
  });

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
    expect(p.onCallIn).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'qe-1' }), fixtureQueues[1], expect.any(Function));
    await userEvent.click(screen.getByRole('button', { name: 'Done with Ravi Sample' }));
    expect(p.onDone).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'qe-4' }), expect.any(Function));
    await userEvent.click(screen.getByRole('button', { name: 'Call next' }));
    const dialog = screen.getByRole('dialog', { name: 'Call Meera Testcase?' });
    expect(dialog).toHaveTextContent('Urgent');
    expect(p.onCallIn).toHaveBeenCalledTimes(1);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Call in' }));
    expect(p.onCallIn).toHaveBeenLastCalledWith(expect.objectContaining({ uuid: 'qe-2' }), fixtureQueues[1], expect.any(Function));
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
