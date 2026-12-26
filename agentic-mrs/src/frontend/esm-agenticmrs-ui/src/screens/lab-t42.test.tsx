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
import { LabView, type LabViewProps } from './lab.component';
import { sameName } from './lab-critical-step.component';
import { criticalEntries, mapLabConcept, mapLabOrder, normaliseCriticalNotification, sortWorklist } from '../resources/lab-worklist.resource';
import { ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';

// TASK-0042 Lane B #2 (critical value at the bench) and #6 (Enter results from To do). Synthetic data only.
const NOW = new Date('2026-12-10T12:00:00Z');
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
const rows = sortWorklist(
  [order('1', null), order('2', 'COMPLETED', { fulfillerComment: 'Critical value told to Dr Test at 10:42 by Lab Person. Read back: yes.' })].map(mapLabOrder),
);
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

// TASK-0046: the served config shape (synthetic uuids)
const NOTIFY = normaliseCriticalNotification({
  status: 'draft',
  groupConcept: 'grp',
  personConcept: 'per',
  methodConcept: 'met',
  readBackConcept: 'rb',
  noteConcept: 'nte',
  methods: [
    { id: 'telephone', uuid: 'm-tel', label: 'Telephone', verbal: true },
    { id: 'in-person', uuid: 'm-face', label: 'In person', verbal: true },
    { id: 'secure-message', uuid: 'm-msg', label: 'Secure message', verbal: false },
    { id: 'other', uuid: 'm-oth', label: 'Other', verbal: false },
  ],
  defaultMethod: 'telephone',
  readBackExpectedForVerbal: true,
});

function setup(over: Partial<LabViewProps> = {}) {
  const props: LabViewProps = {
    worklist: ok(rows),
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
    notification: NOTIFY,
    now: NOW,
    ...over,
  };
  return { props, ...renderInApp(<LabView {...props} />, '/lab') };
}

async function enterFromTodo(value: string) {
  await userEvent.click(screen.getByRole('button', { name: 'Open Serum potassium for Asha Example' }));
  const req = screen.getByRole('dialog', { name: 'Serum potassium' });
  await userEvent.click(within(req).getByRole('button', { name: 'Enter results' }));
  const sheet = screen.getByRole('dialog', { name: 'Results: Serum potassium' });
  await act(() => new Promise((r) => setTimeout(r, 60))); // sheet open-focus timer
  await userEvent.type(within(sheet).getByLabelText('Serum potassium'), value);
  await userEvent.click(within(sheet).getByRole('button', { name: 'Save results' }));
}

describe('TASK-0042 #6: results straight from To do', () => {
  it('To do sheet: Enter results (primary) next to Start test; Decline in the body; 3 taps to Save', async () => {
    const { props } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Open Serum potassium for Asha Example' }));
    const req = screen.getByRole('dialog', { name: 'Serum potassium' });
    expect(within(req).getByRole('button', { name: 'Start test' })).toBeInTheDocument();
    expect(within(req).getByRole('button', { name: 'Enter results' })).toBeInTheDocument();
    expect(within(req).getByRole('button', { name: 'Decline' })).toBeInTheDocument();
    await userEvent.click(within(req).getByRole('button', { name: 'Enter results' }));
    expect(props.onStart).not.toHaveBeenCalled(); // no separate Start write
    const sheet = screen.getByRole('dialog', { name: 'Results: Serum potassium' });
    await act(() => new Promise((r) => setTimeout(r, 60)));
    await userEvent.type(within(sheet).getByLabelText('Serum potassium'), '4.2');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Save results' }));
    expect(props.onSaveResults).toHaveBeenCalledWith(expect.objectContaining({ uuid: '1', status: 'todo' }), potassium, { k: '4.2' });
    // normal value: no critical step
    expect(screen.queryByRole('dialog', { name: 'Critical result' })).not.toBeInTheDocument();
  });

  it('without the enter-results button the To do footer is Start test only (primary)', async () => {
    setup({ can: { start: true, decline: true, enterResults: false } });
    await userEvent.click(screen.getByRole('button', { name: 'Open Serum potassium for Asha Example' }));
    expect(screen.queryByRole('button', { name: 'Enter results' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start test' })).toBeInTheDocument();
  });

  it('lab-only mode hides Open patient', async () => {
    setup({ canOpenPatient: false });
    await userEvent.click(screen.getByRole('button', { name: 'Open Serum potassium for Asha Example' }));
    expect(screen.queryByRole('button', { name: 'Open patient' })).not.toBeInTheDocument();
  });
});

describe('TASK-0042 #13: worklist search, older requests, sex and age', () => {
  const many = sortWorklist(
    Array.from({ length: 12 }, (_, i) =>
      order(`m${i}`, null, {
        patient: { uuid: `pt-m${i}`, display: `TEST-M${i} - Person ${String.fromCharCode(65 + i)}`, person: { gender: i % 2 ? 'M' : 'F', age: 30 + i } },
      }),
    ).map(mapLabOrder),
  );

  it('rows say "Name · ID · F 30"; no search box for a short list', () => {
    setup({ worklist: ok(sortWorklist([order('1', null, { patient: { uuid: 'pt-1', display: 'TEST-1 - Asha Example', person: { gender: 'F', age: 58 } } })].map(mapLabOrder))) });
    expect(screen.getByText('Asha Example · TEST-1 · F 58')).toBeInTheDocument();
    expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
  });

  it('more than 10 rows: search by name, ID or order number; counts follow; no match says so with Clear', async () => {
    setup({ worklist: ok(many) });
    const box = screen.getByRole('searchbox', { name: 'Search lab requests' });
    await userEvent.type(box, 'person c');
    expect(within(screen.getByRole('list', { name: 'To do' })).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('Person C · TEST-M2 · F 32')).toBeInTheDocument();
    await userEvent.clear(box);
    await userEvent.type(box, 'ORD-m11');
    expect(screen.getByText('Person L · TEST-M11 · M 41')).toBeInTheDocument();
    await userEvent.clear(box);
    await userEvent.type(box, 'nobody');
    expect(screen.getByText('No to do requests match “nobody”.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(within(screen.getByRole('list', { name: 'To do' })).getAllByRole('listitem')).toHaveLength(12);
  });

  it('Show older (30 days) is one tap; absent once widened', async () => {
    const onShowOlder = jest.fn();
    const a = setup({ onShowOlder, olderDays: 30 });
    await userEvent.click(screen.getByRole('button', { name: 'Show older (30 days)' }));
    expect(onShowOlder).toHaveBeenCalledTimes(1);
    a.unmount();
    setup({ days: 30 });
    expect(screen.queryByRole('button', { name: /Show older/ })).not.toBeInTheDocument();
    expect(screen.getByText('Last 30 days')).toBeInTheDocument();
  });
});

describe('TASK-0042 #2: critical value at the bench', () => {
  it('criticalEntries: only typed numeric values at/beyond the critical limits', () => {
    expect(criticalEntries(potassium, { k: '6.9' })).toEqual([
      { uuid: 'k', name: 'Serum potassium', value: 6.9, units: 'mmol/L', flag: 'critical-high' },
    ]);
    expect(criticalEntries(potassium, { k: '2.5' })[0].flag).toBe('critical-low');
    expect(criticalEntries(potassium, { k: '5.8' })).toEqual([]);
    expect(criticalEntries(potassium, { k: '99' })).toEqual([]); // impossible: refused, not critical
    expect(criticalEntries(potassium, { k: '' })).toEqual([]);
  });

  it('sameName: a single test is not named twice when order and concept names differ only in case/spacing', () => {
    expect(sameName('Serum potassium', ' Serum  Potassium ')).toBe(true);
    expect(sameName('Sodium', 'Electrolytes')).toBe(false);
  });

  it('after Save: Critical result step names the orderer; who + read back recorded in one write', async () => {
    const { props } = setup();
    await enterFromTodo('6.9');
    expect(props.onSaveResults).toHaveBeenCalledTimes(1);
    const step = await screen.findByRole('dialog', { name: 'Critical result' });
    expect(within(step).getByText('Serum potassium 6.9 mmol/L, critically high')).toBeInTheDocument();
    expect(within(step).getByText(/Tell Dr Test now, by phone or in person/)).toBeInTheDocument();
    const who = within(step).getByLabelText('Who you told');
    expect(who).toHaveValue('Dr Test');
    // nothing written until the tech taps
    expect(props.onRecordCritical).not.toHaveBeenCalled();
    await userEvent.clear(who);
    await userEvent.click(within(step).getByRole('button', { name: 'I told them' }));
    expect(within(step).getByText('Enter the name of the person you told.')).toBeInTheDocument();
    expect(props.onRecordCritical).not.toHaveBeenCalled();
    await userEvent.type(who, 'Dr Night Cover');
    await userEvent.click(within(step).getByRole('checkbox', { name: 'They read the value back to me' }));
    await userEvent.click(within(step).getByRole('button', { name: 'I told them' }));
    expect(props.onRecordCritical).toHaveBeenCalledTimes(1);
    const [req, input] = (props.onRecordCritical as jest.Mock).mock.calls[0];
    expect(req).toMatchObject({ uuid: '1' });
    // TASK-0046: structured record (obs group), not a fulfillerComment sentence
    expect(input).toEqual({ person: 'Dr Night Cover', methodUuid: 'm-tel', readBack: true, note: undefined, at: expect.any(Date) });
    expect(screen.queryByRole('dialog', { name: 'Critical result' })).not.toBeInTheDocument();
  });

  it('Message opens messages for this patient; record failure keeps the step with a retry line', async () => {
    const onRecordCritical = jest.fn(() => Promise.reject({ response: { status: 500 } }));
    const { props } = setup({ onRecordCritical });
    await enterFromTodo('2.1');
    const step = await screen.findByRole('dialog', { name: 'Critical result' });
    expect(within(step).getByText('Serum potassium 2.1 mmol/L, critically low')).toBeInTheDocument();
    await userEvent.click(within(step).getByRole('checkbox', { name: 'They read the value back to me' }));
    await userEvent.click(within(step).getByRole('button', { name: 'I told them' }));
    expect(await within(step).findByText(/The result is saved; tap I told them again/)).toBeInTheDocument();
    await userEvent.click(within(step).getByRole('button', { name: 'Message' }));
    expect(props.onMessage).toHaveBeenCalledWith(expect.objectContaining({ patientUuid: 'pt-1' }));
  });

  it('no critical step when the screen gives no record action (chart results entry)', async () => {
    setup({ onRecordCritical: undefined });
    await enterFromTodo('6.9');
    expect(screen.queryByRole('dialog', { name: 'Critical result' })).not.toBeInTheDocument();
  });

  it('done request: an old who-was-told note (fulfillerComment) stays readable, not as a "Lab note"', async () => {
    setup();
    await userEvent.click(within(screen.getByRole('group', { name: 'Lab request status' })).getByRole('button', { name: /^Done/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Open Serum potassium for Asha Example' }));
    expect(screen.getByText('Critical value told (earlier note)')).toBeInTheDocument();
    expect(screen.queryByText('Lab note')).not.toBeInTheDocument();
    expect(screen.getByText(/Critical value told to Dr Test at 10:42/)).toBeInTheDocument();
  });
});
