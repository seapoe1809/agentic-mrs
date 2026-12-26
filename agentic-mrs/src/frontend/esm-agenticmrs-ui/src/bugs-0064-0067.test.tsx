/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LabView, type LabViewProps } from './screens/lab.component';
import {
  type CriticalNotice,
  NOTICE_REP,
  criticalNoticesUrl,
  mapCriticalNotices,
  mapLabConcept,
  mapLabOrder,
  normaliseCriticalNotification,
  sortWorklist,
} from './resources/lab-worklist.resource';
import { showToast } from './kit/overlays.component';
import { openmrsFetch } from '@openmrs/esm-framework';
import { CONSENT_REP } from './resources/guardian.resource';
import { resetUserNameCache } from './resources/user-names.resource';
import { NoticeLines } from './screens/lab-critical-step.component';
import { ok } from './design-gallery/fixtures';
import { renderInApp } from './test-utils/render';

// BUG-0064..0067 (TASK-0046 ui-tester review): critical-result step follow-ups. Synthetic data only.
jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));
const toast = showToast as jest.Mock;
beforeEach(() => toast.mockReset());

const CFG = normaliseCriticalNotification({
  status: 'draft',
  groupConcept: 'grp',
  personConcept: 'per',
  methodConcept: 'met',
  readBackConcept: 'rb',
  noteConcept: 'nte',
  methods: [
    { id: 'telephone', uuid: 'm-tel', label: 'Telephone', verbal: true },
    { id: 'secure-message', uuid: 'm-msg', label: 'Secure message', verbal: false },
  ],
  defaultMethod: 'telephone',
  readBackExpectedForVerbal: true,
})!;

const order = (uuid: string, status: string | null, extra: Record<string, unknown> = {}) => ({
  uuid,
  orderNumber: `ORD-${uuid}`,
  dateActivated: '2026-12-10T08:00:00.000+0000',
  fulfillerStatus: status,
  urgency: 'ROUTINE',
  patient: { uuid: `pt-${uuid}`, display: `TEST-${uuid} - Asha Example` },
  concept: { uuid: 'k', display: 'Serum potassium' },
  encounter: { uuid: `enc-${uuid}` },
  orderer: { display: 'P-1 - Dr Test' },
  ...extra,
});
const potassium = mapLabConcept({
  uuid: 'k',
  display: 'Serum potassium',
  datatype: { display: 'Numeric' },
  units: 'mmol/L',
  lowNormal: 3.5,
  hiNormal: 5.1,
  lowCritical: 2.5,
  hiCritical: 6.5,
  lowAbsolute: 0,
  hiAbsolute: 15,
  allowDecimal: true,
});
const TOLD: Array<CriticalNotice> = [
  { uuid: 'a', orderUuid: '2', at: '2026-12-10T10:42:00.000+0000', person: 'Dr First Contact', methodUuid: 'm-tel', verbal: true, readBack: false },
];

function setup(over: Partial<LabViewProps> = {}, orders = [order('1', null), order('2', 'COMPLETED')]) {
  const props: LabViewProps = {
    worklist: ok(sortWorklist(orders.map(mapLabOrder))),
    days: 7,
    online: true,
    can: { start: true, decline: true, enterResults: true },
    useDefinition: () => ok(potassium),
    onStart: jest.fn(() => Promise.resolve()),
    onDecline: jest.fn(() => Promise.resolve()),
    onSaveResults: jest.fn(() => Promise.resolve()),
    onMarkDone: jest.fn(() => Promise.resolve()),
    onRecordCritical: jest.fn(() => Promise.resolve()),
    onMessage: jest.fn(),
    notification: CFG,
    useNotices: (p) => ({ data: p ? TOLD : [], isLoading: false, retry: jest.fn() }),
    now: new Date('2026-12-10T12:00:00Z'),
    ...over,
  };
  return { props, ...renderInApp(<LabView {...props} />, '/lab') };
}

async function openDone() {
  await userEvent.click(within(screen.getByRole('group', { name: 'Lab request status' })).getByRole('button', { name: /^Done/ }));
  await userEvent.click(screen.getByRole('button', { name: 'Open Serum potassium for Asha Example' }));
  return screen.getByRole('dialog', { name: 'Serum potassium' });
}

async function saveValue(value: string) {
  await userEvent.click(screen.getAllByRole('button', { name: 'Open Serum potassium for Asha Example' })[0]);
  await userEvent.click(within(screen.getByRole('dialog', { name: 'Serum potassium' })).getByRole('button', { name: 'Enter results' }));
  const sheet = screen.getByRole('dialog', { name: 'Results: Serum potassium' });
  await act(() => new Promise((r) => setTimeout(r, 60)));
  await userEvent.type(within(sheet).getByLabelText('Serum potassium'), value);
  await userEvent.click(within(sheet).getByRole('button', { name: 'Save results' }));
}

describe('BUG-0064: record another person told, from the Done request', () => {
  it('Done sheet with a stored record: "I told someone else" opens the step (earlier record listed, name empty); one write', async () => {
    const { props } = setup();
    const req = await openDone();
    await userEvent.click(within(req).getByRole('button', { name: 'I told someone else' }));
    expect(screen.queryByRole('dialog', { name: 'Serum potassium' })).not.toBeInTheDocument();
    const step = screen.getByRole('dialog', { name: 'Critical result' });
    expect(within(step).getByText('Record each person you told about this critical result.')).toBeInTheDocument();
    expect(within(step).queryByText(/Results are saved/)).not.toBeInTheDocument();
    expect(within(step).getByText('Already recorded:')).toBeInTheDocument();
    expect(within(step).getByText(/^Told Dr First Contact · /)).toBeInTheDocument();
    const who = within(step).getByLabelText('Who you told');
    expect(who).toHaveValue('');
    expect(within(step).getByText('Ordered by Dr Test.')).toBeInTheDocument();
    await userEvent.type(who, 'Dr On Call');
    await userEvent.click(within(step).getByRole('checkbox', { name: 'They read the value back to me' }));
    await userEvent.click(within(step).getByRole('button', { name: 'I told someone else' }));
    expect(props.onRecordCritical).toHaveBeenCalledTimes(1);
    expect((props.onRecordCritical as jest.Mock).mock.calls[0]).toEqual([
      expect.objectContaining({ uuid: '2' }),
      expect.objectContaining({ person: 'Dr On Call', methodUuid: 'm-tel', readBack: true }),
      expect.any(Function),
    ]);
    expect(screen.queryByRole('dialog', { name: 'Critical result' })).not.toBeInTheDocument();
  });

  it('an old note (fulfillerComment) also offers it; a done request with no critical record does not', async () => {
    const legacy = order('2', 'COMPLETED', { fulfillerComment: 'Critical value told to Dr Test at 10:42 by Lab Person. Read back: yes.' });
    const { unmount } = setup({ useNotices: () => ({ data: [], isLoading: false, retry: jest.fn() }) }, [order('1', null), legacy]);
    expect(within(await openDone()).getByRole('button', { name: 'I told someone else' })).toBeInTheDocument();
    unmount();
    setup({ useNotices: () => ({ data: [], isLoading: false, retry: jest.fn() }) });
    expect(within(await openDone()).queryByRole('button', { name: 'I told someone else' })).not.toBeInTheDocument();
  });

  it('hidden without the record action, without config, or without the enter-results button', async () => {
    const a = setup({ onRecordCritical: undefined });
    expect(within(await openDone()).queryByRole('button', { name: 'I told someone else' })).not.toBeInTheDocument();
    a.unmount();
    const b = setup({ notification: null });
    expect(within(await openDone()).queryByRole('button', { name: 'I told someone else' })).not.toBeInTheDocument();
    b.unmount();
    setup({ can: { start: true, decline: true, enterResults: false } });
    expect(within(await openDone()).queryByRole('button', { name: 'I told someone else' })).not.toBeInTheDocument();
  });
});

describe('BUG-0067: the record button is docked (full sheet)', () => {
  it('the step is a full sheet: body is its own scroll region, Message + I told them sit in the dock outside it', async () => {
    setup({ useNotices: () => ({ data: [], isLoading: false, retry: jest.fn() }) });
    await saveValue('6.9');
    const step = await screen.findByRole('dialog', { name: 'Critical result' });
    const body = within(step).getByRole('region', { name: 'Critical result' });
    expect(body).toHaveAttribute('tabindex', '0');
    const told = within(step).getByRole('button', { name: 'I told them' });
    const message = within(step).getByRole('button', { name: 'Message' });
    expect(body).not.toContainElement(told);
    expect(body).not.toContainElement(message);
    expect(body).toContainElement(within(step).getByLabelText('Who you told'));
  });
});

describe('BUG-0066: no toast over the critical step', () => {
  it('a critical value opens the step without a toast; a normal value still says "Results saved."', async () => {
    const { unmount } = setup();
    await saveValue('6.9');
    await screen.findByRole('dialog', { name: 'Critical result' });
    expect(toast).not.toHaveBeenCalled();
    unmount();
    setup();
    await saveValue('4.2');
    expect(toast).toHaveBeenCalledWith('Results saved.');
  });

  it('without a record action (no step) the critical toast still names who to tell', async () => {
    setup({ onRecordCritical: undefined });
    await saveValue('6.9');
    expect(toast).toHaveBeenCalledWith('Results saved. Critical value: tell Dr Test now.');
  });
});

describe('BUG-0065: "Recorded by" is the person name', () => {
  // the REAL server shape (live REST probe 2026-12-16): auditInfo.creator is a reduced user ref, person is never expanded
  const obs = (creator: Record<string, unknown>) => ({
    results: [{ uuid: 'g', obsDatetime: '2026-12-15T10:42:00.000+0000', order: { uuid: '1' }, auditInfo: { creator }, groupMembers: [] }],
  });
  const LABTECH = { uuid: 'u-labtech', display: 'persona-labtech', person: null };
  it('the read asks for the creator uuid (the name comes from the user resource)', () => {
    expect(NOTICE_REP).toContain('auditInfo:(creator:(uuid,display),dateCreated)');
    expect(criticalNoticesUrl('pt-1', CFG)).toContain('creator:(uuid,display)');
    expect(CONSENT_REP).toContain('auditInfo:(creator:(uuid,display),dateCreated)');
  });
  it('maps the username as the fallback and keeps the creator uuid', () => {
    expect(mapCriticalNotices(obs(LABTECH), CFG)[0]).toMatchObject({ by: 'persona-labtech', byUserUuid: 'u-labtech' });
    expect(mapCriticalNotices(obs({ uuid: 'u-admin', display: 'admin', person: null }), CFG)[0].by).toBe('admin');
    expect(mapCriticalNotices(obs({}), CFG)[0].by).toBeUndefined();
  });
  it('NoticeLines: "Recorded by Test Labtech Persona" from GET /user/<uuid>, one call per distinct user', async () => {
    resetUserNameCache();
    const fetchMock = openmrsFetch as jest.Mock;
    fetchMock.mockReset();
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve({ data: url.includes('/user/u-labtech') ? { uuid: 'u-labtech', person: { display: 'Test Labtech Persona' } } : { uuid: 'u-admin', person: null } }),
    );
    const two = mapCriticalNotices(
      {
        results: [
          ...obs(LABTECH).results,
          { ...obs(LABTECH).results[0], uuid: 'g2', obsDatetime: '2026-12-15T09:00:00.000+0000' },
          { ...obs({ uuid: 'u-admin', display: 'admin', person: null }).results[0], uuid: 'g3', obsDatetime: '2026-12-15T08:00:00.000+0000' },
        ],
      },
      CFG,
    );
    renderInApp(<NoticeLines notices={two} cfg={CFG} />);
    expect(await screen.findAllByText('Recorded by Test Labtech Persona')).toHaveLength(2);
    // no person on the user: the username stays
    expect(screen.getByText('Recorded by admin')).toBeInTheDocument();
    const userCalls = fetchMock.mock.calls.map((c) => c[0] as string).filter((u) => u.includes('/user/'));
    expect(userCalls).toHaveLength(2);
    expect(userCalls.find((u) => u.includes('u-labtech'))).toContain('v=custom:(uuid,person:(display))');
  });
  it('a failed user read keeps the username (e.g. no privilege to view users)', async () => {
    resetUserNameCache();
    const fetchMock = openmrsFetch as jest.Mock;
    fetchMock.mockReset();
    fetchMock.mockRejectedValue(new Error('403'));
    renderInApp(<NoticeLines notices={mapCriticalNotices(obs(LABTECH), CFG)} cfg={CFG} />);
    expect(await screen.findByText('Recorded by persona-labtech')).toBeInTheDocument();
  });
});
