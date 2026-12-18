/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { openmrsFetch, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { ManageQueuesView } from './queue/manage-queues.component';
import { ManageQueuesLink } from './queue/manage-queues-link.component';
import { BUTTON_IDS } from './shell/buttons';
import { BUTTON_PRIVILEGES, buttonAllowed } from './shell/button-privileges';
import { queuesUrl } from './resources/queue.resource';
import {
  type AdminQueue,
  RETIRE_REASON,
  adminQueuesUrl,
  buildQueueBody,
  createQueue,
  fetchQueueServices,
  isQueuesKey,
  mapAdminQueues,
  retireQueue,
  sameNameQueue,
  serviceSettingUrl,
  updateQueue,
} from './resources/queue-admin.resource';

const fetchMock = openmrsFetch as jest.Mock;
const sessionMock = useSession as jest.Mock;

const OPD = { uuid: 'loc-opd', display: 'Outpatient Clinic' };
const WARD = { uuid: 'loc-ward', name: 'Ward 4' };
const TRIAGE = { uuid: 'svc-triage', name: 'Triage' };
const CONSULT = { uuid: 'svc-consult', name: 'Clinical Consult' };
const queues: Array<AdminQueue> = [
  { uuid: 'q-ward', name: 'Ward round', locationUuid: 'loc-ward', locationName: 'Ward 4', serviceUuid: 'svc-consult', serviceName: 'Clinical Consult' },
  { uuid: 'q-tri', name: 'Outpatient Triage', locationUuid: 'loc-opd', locationName: 'Outpatient Clinic', serviceUuid: 'svc-triage', serviceName: 'Triage', description: 'Front door' },
];
const loaded = <T,>(data: T) => ({ data, error: undefined, retry: jest.fn() });
const transport = () => Object.assign(new Error('Failed to fetch'), {});
const notFound = { response: { status: 404 } };
const ADMIN = { authenticated: true, user: { uuid: 'u-admin', display: 'admin', roles: [{ display: 'System Developer' }], privileges: [] }, sessionLocation: OPD };

beforeEach(() => {
  fetchMock.mockReset();
  sessionMock.mockReturnValue(ADMIN);
});

function renderView(props: Partial<React.ComponentProps<typeof ManageQueuesView>> = {}) {
  return renderInApp(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <ManageQueuesView
        queues={loaded(queues)}
        services={loaded([CONSULT, TRIAGE])}
        locations={loaded([{ uuid: 'loc-opd', name: 'Outpatient Clinic' }, WARD])}
        sessionLocation={OPD}
        online
        can={{ create: true, edit: true, retire: true }}
        {...props}
      />
    </SWRConfig>,
    '/queue/manage',
  );
}

describe('TASK-0059 queue admin resource (bodies checked live 2026-12-18)', () => {
  it('create body carries the client uuid, service and location uuids; update clears an emptied description', () => {
    const d = { name: '  Eye clinic ', description: ' ', serviceUuid: 'svc', locationUuid: 'loc' };
    expect(buildQueueBody(d, { uuid: 'u1' })).toEqual({ uuid: 'u1', name: 'Eye clinic', service: 'svc', location: 'loc' });
    expect(buildQueueBody(d)).toEqual({ name: 'Eye clinic', description: '', service: 'svc', location: 'loc' });
    expect(buildQueueBody({ ...d, description: 'Walk-ins' }, { uuid: 'u1' })).toMatchObject({ description: 'Walk-ins' });
  });

  it('POST /queue, POST /queue/{uuid}, DELETE /queue/{uuid}?reason=', async () => {
    fetchMock.mockResolvedValue({ data: {} });
    const d = { name: 'Eye clinic', serviceUuid: 'svc', locationUuid: 'loc' };
    await createQueue(d, 'u1');
    expect(fetchMock.mock.calls[0][0]).toMatch(/^\/ws\/rest\/v1\/queue\?v=custom:/);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST', body: { uuid: 'u1', name: 'Eye clinic', service: 'svc', location: 'loc' } });
    await updateQueue('u1', { ...d, name: 'Eye OPD' });
    expect(fetchMock.mock.calls[1][0]).toMatch(/^\/ws\/rest\/v1\/queue\/u1\?v=/);
    expect(fetchMock.mock.calls[1][1].body).toMatchObject({ name: 'Eye OPD' });
    expect(await retireQueue('u1')).toBe('retired');
    expect(fetchMock.mock.calls[2]).toEqual([`/ws/rest/v1/queue/u1?reason=${encodeURIComponent(RETIRE_REASON)}`, { method: 'DELETE' }]);
  });

  it('retire after a lost reply: 404 on the retry or the read-back = retired; still readable = not retired (error kept)', async () => {
    fetchMock.mockRejectedValueOnce(notFound);
    expect(await retireQueue('u1')).toBe('already');
    fetchMock.mockReset();
    fetchMock.mockRejectedValueOnce(transport()).mockRejectedValueOnce(notFound);
    expect(await retireQueue('u1')).toBe('retired');
    expect(fetchMock.mock.calls[1][0]).toMatch(/^\/ws\/rest\/v1\/queue\/u1\?v=/);
    fetchMock.mockReset();
    const lost = transport();
    fetchMock.mockRejectedValueOnce(lost).mockResolvedValueOnce({ data: { uuid: 'u1' } });
    await expect(retireQueue('u1')).rejects.toBe(lost);
    fetchMock.mockReset();
    fetchMock.mockRejectedValueOnce({ response: { status: 403 } });
    await expect(retireQueue('u1')).rejects.toEqual({ response: { status: 403 } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('services = members of the set named by queue.serviceConceptSetName (uuid or name); none set = []', async () => {
    const set = { uuid: 'set', display: 'Service', setMembers: [{ uuid: 'b', display: 'Triage' }, { uuid: 'a', display: 'Clinical Consult' }, { uuid: 'x', display: 'Old', retired: true }] };
    const gp = (value: string | null) => ({ data: { results: [{ property: 'queue.serviceConceptSetNameX', value: 'nope' }, { property: 'queue.serviceConceptSetName', value }] } });
    fetchMock.mockResolvedValueOnce(gp('a8f3f64a-11d5-4a09-b0fb-c8118fa349f3')).mockResolvedValueOnce({ data: set });
    expect(await fetchQueueServices()).toEqual([{ uuid: 'a', name: 'Clinical Consult' }, { uuid: 'b', name: 'Triage' }]);
    expect(fetchMock.mock.calls[0][0]).toBe(serviceSettingUrl);
    expect(fetchMock.mock.calls[1][0]).toMatch(/^\/ws\/rest\/v1\/concept\/a8f3f64a-11d5-4a09-b0fb-c8118fa349f3\?v=custom:\(uuid,display,setMembers/);
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(gp('Service')).mockResolvedValueOnce({ data: { results: [{ display: 'Service type', setMembers: [] }, set] } });
    expect((await fetchQueueServices()).map((s) => s.name)).toEqual(['Clinical Consult', 'Triage']);
    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(gp(null));
    expect(await fetchQueueServices()).toEqual([]);
  });

  it('a create/edit/retire refreshes every queue LIST (board chips, Add to queue, Send to), not queue entries', () => {
    expect(isQueuesKey(queuesUrl('loc-opd'))).toBe(true);
    expect(isQueuesKey(queuesUrl())).toBe(true);
    expect(isQueuesKey(adminQueuesUrl)).toBe(true);
    expect(isQueuesKey('/ws/rest/v1/queue-entry?isEnded=false')).toBe(false);
    expect(isQueuesKey(['amrs-queue-services'])).toBe(false);
  });

  it('retired queues are not listed; same name at the same location (case, spaces) is caught, other location is fine', () => {
    expect(mapAdminQueues({ results: [{ uuid: 'r', name: 'Gone', retired: true }, { uuid: 'k', display: 'Kept' }] }).map((q) => q.name)).toEqual(['Kept']);
    expect(sameNameQueue(queues, ' outpatient   TRIAGE ', 'loc-opd')?.uuid).toBe('q-tri');
    expect(sameNameQueue(queues, 'Outpatient Triage', 'loc-ward')).toBeUndefined();
    expect(sameNameQueue(queues, 'Outpatient Triage', 'loc-opd', 'q-tri')).toBeUndefined();
  });
});

describe('TASK-0059 buttons: queue.create / queue.edit / queue.retire need Manage Queues', () => {
  it('are button ids, mapped to Manage Queues, hidden for a session without it', () => {
    for (const id of ['queue.create', 'queue.edit', 'queue.retire'] as const) {
      expect(BUTTON_IDS).toContain(id);
      expect(BUTTON_PRIVILEGES[id]).toEqual([['Manage Queues']]);
      expect(buttonAllowed({ privileges: [{ display: 'Manage Queue Entries' }], roles: [{ display: 'Organizational: Nurse' }] } as never, id)).toBe(false);
      expect(buttonAllowed({ privileges: [{ display: 'Manage Queues' }], roles: [{ display: 'Organizational: Nurse' }] } as never, id)).toBe(true);
    }
  });

  it('the Queue screen link shows for an admin and not for a nurse without Manage Queues', () => {
    const { unmount } = renderInApp(<ManageQueuesLink />, '/queue');
    expect(screen.getByRole('button', { name: 'Manage queues' })).toBeInTheDocument();
    unmount();
    sessionMock.mockReturnValue({ ...ADMIN, user: { ...ADMIN.user, roles: [{ display: 'Organizational: Nurse' }], privileges: [{ display: 'Manage Queue Entries' }] } });
    renderInApp(<ManageQueuesLink />, '/queue');
    expect(screen.queryByRole('button', { name: 'Manage queues' })).not.toBeInTheDocument();
  });

  it('the link opens /queue/manage', async () => {
    renderInApp(<ManageQueuesLink />, '/queue');
    await userEvent.click(screen.getByRole('button', { name: 'Manage queues' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/queue/manage');
  });
});

describe('TASK-0059 Manage queues screen', () => {
  it('lists queues by location (this location first) with service and description', () => {
    renderView();
    const sections = screen.getAllByRole('list');
    expect(within(sections[0]).getByText('Outpatient Triage')).toBeInTheDocument();
    expect(within(sections[0]).getByText('Triage · Front door')).toBeInTheDocument();
    expect(within(sections[1]).getByText('Ward round')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit Outpatient Triage' })).toBeInTheDocument();
  });

  it('empty: says why and offers the next action; no access: says who to ask and shows nothing to tap', () => {
    const { unmount } = renderView({ queues: loaded([]) });
    expect(screen.getByText('No queues yet. Add one so staff can line patients up, for example Triage.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add the first queue' })).toBeInTheDocument();
    unmount();
    renderView({ can: { create: false, edit: false, retire: false } });
    expect(screen.getByText("You don't have access to manage queues. Ask your system admin.")).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Edit|Add queue/ })).not.toBeInTheDocument();
  });

  it('load error: Try again; offline: Add queue disabled and says so', async () => {
    const retry = jest.fn();
    const { unmount } = renderView({ queues: { data: undefined, error: new Error('x'), retry } });
    await userEvent.click(screen.getByRole('button', { name: /Try again/ }));
    expect(retry).toHaveBeenCalled();
    unmount();
    renderView({ online: false });
    expect(screen.getByText('Offline. Connect to add or change queues.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add queue' })).toBeDisabled();
  });

  it('add: name + service + this location (preset) = one POST with a client uuid; a same-name queue here blocks Save', async () => {
    fetchMock.mockImplementation((url: string, init?: { method?: string; body?: unknown }) =>
      Promise.resolve({ data: init?.method === 'POST' ? { uuid: (init.body as { uuid: string }).uuid } : { results: [] } }),
    );
    renderView();
    await userEvent.click(screen.getByRole('button', { name: 'Add queue' }));
    const sheet = await screen.findByRole('dialog', { name: 'Add queue' });
    const save = within(sheet).getByRole('button', { name: 'Add queue' });
    expect(save).toBeDisabled();
    await userEvent.type(within(sheet).getByLabelText('Name'), 'outpatient triage');
    await userEvent.click(within(sheet).getByRole('radio', { name: 'Triage' }));
    expect(within(sheet).getByText('There is already a queue called "Outpatient Triage" here. Use another name.')).toBeInTheDocument();
    expect(save).toBeDisabled();
    await userEvent.clear(within(sheet).getByLabelText('Name'));
    await userEvent.type(within(sheet).getByLabelText('Name'), 'Eye clinic');
    expect(save).toBeEnabled();
    await userEvent.click(save);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add queue' })).not.toBeInTheDocument());
    const posts = fetchMock.mock.calls.filter(([, i]) => i?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(posts[0][1].body).toEqual({ uuid: expect.stringMatching(/^[0-9a-f-]{36}$/), name: 'Eye clinic', service: 'svc-triage', location: 'loc-opd' });
  });

  it('add after a lost reply: Try again sends the SAME uuid; the read-back finding it = saved, no second POST', async () => {
    let posts = 0;
    fetchMock.mockImplementation((url: string, init?: { method?: string }) => {
      if (init?.method === 'POST') {
        posts++;
        return Promise.reject(transport());
      }
      if (/\/queue\/[0-9a-f-]{36}\?/.test(url)) {
        return posts === 1 ? Promise.reject(notFound) : Promise.resolve({ data: { uuid: url.split('/queue/')[1].split('?')[0] } });
      }
      return Promise.resolve({ data: { results: [] } });
    });
    renderView();
    await userEvent.click(screen.getByRole('button', { name: 'Add queue' }));
    const sheet = await screen.findByRole('dialog', { name: 'Add queue' });
    await userEvent.type(within(sheet).getByLabelText('Name'), 'Eye clinic');
    await userEvent.click(within(sheet).getByRole('radio', { name: 'Clinical Consult' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Add queue' }));
    expect(await within(sheet).findByText("The queue wasn't saved. Check your connection and try again.")).toBeInTheDocument();
    const first = fetchMock.mock.calls.find(([, i]) => i?.method === 'POST')![1].body.uuid;
    await userEvent.click(within(sheet).getByRole('button', { name: 'Add queue' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add queue' })).not.toBeInTheDocument());
    const sent = fetchMock.mock.calls.filter(([, i]) => i?.method === 'POST').map(([, i]) => i.body.uuid);
    expect(sent).toEqual([first, first]);
  });

  it('edit: rename = POST /queue/{uuid}; Save waits for a change', async () => {
    fetchMock.mockResolvedValue({ data: { results: [] } });
    renderView();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Outpatient Triage' }));
    const sheet = await screen.findByRole('dialog', { name: 'Edit queue' });
    const save = within(sheet).getByRole('button', { name: 'Save changes' });
    expect(save).toBeDisabled();
    expect(within(sheet).getByRole('radio', { name: 'Triage' })).toHaveAttribute('aria-checked', 'true');
    await userEvent.clear(within(sheet).getByLabelText('Name'));
    await userEvent.type(within(sheet).getByLabelText('Name'), 'OPD Triage');
    await userEvent.click(save);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit queue' })).not.toBeInTheDocument());
    const post = fetchMock.mock.calls.find(([, i]) => i?.method === 'POST')!;
    expect(post[0]).toMatch(/^\/ws\/rest\/v1\/queue\/q-tri\?v=/);
    expect(post[1].body).toEqual({ name: 'OPD Triage', description: 'Front door', service: 'svc-triage', location: 'loc-opd' });
  });

  it('retire: confirm step; blocked while patients are still in the queue', async () => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve({ data: url.includes('/queue-entry?queue=q-tri') ? { results: [{}], totalCount: 2 } : { results: [] } }),
    );
    renderView();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Outpatient Triage' }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Edit queue' })).getByRole('button', { name: 'Retire queue…' }));
    const confirm = await screen.findByRole('dialog', { name: 'Retire Outpatient Triage?' });
    expect(await within(confirm).findByText('2 patients are still in this queue. Send them on or mark them done first.')).toBeInTheDocument();
    expect(within(confirm).getByRole('button', { name: 'Retire queue' })).toBeDisabled();
    expect(fetchMock.mock.calls.some(([, i]) => i?.method === 'DELETE')).toBe(false);
  });

  it('retire: an empty queue is retired by one DELETE after the confirm tap', async () => {
    fetchMock.mockImplementation((url: string, init?: { method?: string }) =>
      Promise.resolve({ data: init?.method === 'DELETE' ? {} : url.includes('/queue-entry?queue=q-ward') ? { results: [], totalCount: 0 } : { results: [] } }),
    );
    renderView();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Ward round' }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Edit queue' })).getByRole('button', { name: 'Retire queue…' }));
    const confirm = await screen.findByRole('dialog', { name: 'Retire Ward round?' });
    const retire = within(confirm).getByRole('button', { name: 'Retire queue' });
    await waitFor(() => expect(retire).toBeEnabled());
    await userEvent.click(retire);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Retire Ward round?' })).not.toBeInTheDocument());
    const deletes = fetchMock.mock.calls.filter(([, i]) => i?.method === 'DELETE');
    expect(deletes.map(([u]) => u)).toEqual([`/ws/rest/v1/queue/q-ward?reason=${encodeURIComponent(RETIRE_REASON)}`]);
  });
});
