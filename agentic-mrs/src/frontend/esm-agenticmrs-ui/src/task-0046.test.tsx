/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import fs from 'fs';
import path from 'path';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch } from '@openmrs/esm-framework';
import { LabView, type LabViewProps } from './screens/lab.component';
import {
  type CriticalNotice,
  alreadyRecorded,
  buildCriticalNotificationPayload,
  criticalNoticesUrl,
  isLegacyCriticalNote,
  mapCriticalNotices,
  mapLabConcept,
  mapLabOrder,
  normaliseCriticalNotification,
  noticesForOrder,
  recordCriticalNotification,
  sortWorklist,
} from './resources/lab-worklist.resource';
import { ok } from './design-gallery/fixtures';
import { renderInApp } from './test-utils/render';

// TASK-0046 (ADR 0010): who was told about a critical value = one obs group on the lab order. Synthetic data only.
const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => fetchMock.mockReset());

const RAW = {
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
};
const CFG = normaliseCriticalNotification(RAW)!;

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
const REQ = mapLabOrder(order('1', null));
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

const restObs = (uuid: string, orderUuid: string, at: string, members: Array<[string, unknown]>, by = 'labtech - Lab Person') => ({
  uuid,
  obsDatetime: at,
  order: { uuid: orderUuid },
  auditInfo: { creator: { display: by }, dateCreated: at },
  groupMembers: members.map(([concept, value]) => ({ concept: { uuid: concept }, value })),
});

describe('TASK-0046: config', () => {
  it('normalises the served config; missing concepts or methods = not set up (null)', () => {
    expect(CFG).toMatchObject({ status: 'draft', groupConcept: 'grp', noteConcept: 'nte', defaultMethod: 'telephone', readBackExpectedForVerbal: true });
    expect(CFG.methods.map((m) => [m.id, m.verbal])).toEqual([
      ['telephone', true],
      ['in-person', true],
      ['secure-message', false],
      ['other', false],
    ]);
    expect(normaliseCriticalNotification({})).toBeNull();
    expect(normaliseCriticalNotification(undefined)).toBeNull();
    expect(normaliseCriticalNotification({ ...RAW, readBackConcept: '' })).toBeNull();
    expect(normaliseCriticalNotification({ ...RAW, methods: [] })).toBeNull();
  });

  it('the config schema has the served key; no concept uuid of the record is hard-coded in the phone code', () => {
    const src = (f: string) => fs.readFileSync(path.join(__dirname, f), 'utf8');
    expect(src('config-schema.ts')).toMatch(/criticalNotification: \{\s*_type: Type\.Object/);
    for (const f of ['resources/lab-worklist.resource.ts', 'screens/lab.component.tsx', 'screens/lab-critical-step.component.tsx']) {
      expect(src(f)).not.toMatch(/c7e1a046-0000-4000-8000/);
      const code = src(f).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''); // comments may name it; code must not call it
      expect(code).not.toMatch(/criticalresultack|criticalAck/);
      expect(src(f)).not.toMatch(/SEC-1121/);
    }
  });
});

describe('TASK-0046: the write', () => {
  const at = new Date('2026-12-15T10:42:31.789Z');

  it('one obs group: person, encounter, order, time (whole seconds) repeated on every member; note omitted when empty', () => {
    const body = buildCriticalNotificationPayload(REQ, CFG, { person: ' Dr X (ward doctor) ', methodUuid: 'm-tel', readBack: true, note: '  ', at });
    const base = { person: 'pt-1', encounter: 'enc-1', order: '1', obsDatetime: '2026-12-15T10:42:31.000+0000' };
    expect(body).toEqual({
      ...base,
      concept: 'grp',
      groupMembers: [
        { ...base, concept: 'per', value: 'Dr X (ward doctor)' },
        { ...base, concept: 'met', value: 'm-tel' },
        { ...base, concept: 'rb', value: true },
      ],
    });
    const withNote = buildCriticalNotificationPayload(REQ, CFG, { person: 'Dr X', methodUuid: 'm-face', readBack: false, note: 'No answer first', at });
    expect(withNote.groupMembers.map((m) => [m.concept, m.value])).toEqual([
      ['per', 'Dr X'],
      ['met', 'm-face'],
      ['rb', false],
      ['nte', 'No answer first'],
    ]);
  });

  it('POSTs once to /obs; never fulfillerdetails (no fulfillerComment) and never criticalresultack', async () => {
    fetchMock.mockResolvedValue({ data: { uuid: 'g1' } });
    await recordCriticalNotification(REQ, CFG, { person: 'Dr X', methodUuid: 'm-tel', readBack: true, at });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/obs$/);
    expect(init).toMatchObject({ method: 'POST', body: expect.objectContaining({ concept: 'grp', order: '1' }) });
    expect(JSON.stringify(fetchMock.mock.calls)).not.toMatch(/fulfillerComment|fulfillerdetails|criticalresultack/);
  });

  it('refuses a request without an encounter (nothing sent)', async () => {
    await expect(recordCriticalNotification({ ...REQ, encounterUuid: undefined }, CFG, { person: 'X', methodUuid: 'm-tel', readBack: true, at })).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('TASK-0046: the read', () => {
  const raw = {
    results: [
      restObs('a', '1', '2026-12-15T10:42:31.000+0000', [
        ['per', 'Dr X'],
        ['met', { uuid: 'm-tel', display: 'Told by telephone' }],
        ['rb', { uuid: '1065AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', display: 'True' }],
      ]),
      restObs('b', '1', '2026-12-15T16:20:00.000+0530', [
        ['per', 'Nurse Y'],
        ['met', { uuid: 'm-face', display: 'Told in person' }],
        ['rb', { uuid: '1066AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', display: 'False' }],
        ['nte', 'Doctor in theatre'],
      ]),
      restObs('c', 'other-order', '2026-12-14T09:00:00.000+0000', [
        ['per', 'Dr Z'],
        ['met', { uuid: 'm-msg', display: 'Secure message' }],
        ['rb', { display: 'False' }],
      ]),
      { ...restObs('v', '1', '2026-12-15T11:00:00.000+0000', []), voided: true },
    ],
  };

  it('URL: by patient and the group concept from config (REST has no order filter)', () => {
    expect(criticalNoticesUrl('pt-1', CFG)).toMatch(/\/obs\?patient=pt-1&concept=grp&.*v=custom:\(uuid,obsDatetime,voided,order:\(uuid\),auditInfo/);
  });

  it('maps who / when / how / read back / note / recorded by; filters by order; drops voided', () => {
    const all = mapCriticalNotices(raw, CFG);
    // newest first as instants: b (16:20 +0530 = 10:50 UTC) before a (10:42 UTC)
    expect(all.map((n) => n.uuid)).toEqual(['b', 'a', 'c']);
    expect(all[1]).toEqual<CriticalNotice>({
      uuid: 'a',
      orderUuid: '1',
      at: '2026-12-15T10:42:31.000+0000',
      by: 'Lab Person',
      person: 'Dr X',
      methodUuid: 'm-tel',
      methodLabel: 'Telephone',
      verbal: true,
      readBack: true,
    });
    expect(all[0]).toMatchObject({ person: 'Nurse Y', methodLabel: 'In person', readBack: false, note: 'Doctor in theatre' });
    expect(noticesForOrder(all, '1').map((n) => n.uuid)).toEqual(['b', 'a']);
    expect(noticesForOrder(all, undefined)).toEqual([]);
  });

  it('alreadyRecorded: the same order at the same second (any offset) = saved; another time or order = not', () => {
    const all = mapCriticalNotices(raw, CFG);
    expect(alreadyRecorded(all, '1', new Date('2026-12-15T10:42:31.400Z'))).toBe(true);
    expect(alreadyRecorded(all, '1', new Date('2026-12-15T10:50:00.000Z'))).toBe(true); // b: 16:20 +0530
    expect(alreadyRecorded(all, '1', new Date('2026-12-15T10:43:00.000Z'))).toBe(false);
    expect(alreadyRecorded(all, 'other-order', new Date('2026-12-15T10:42:31.000Z'))).toBe(false);
  });

  it('old fulfillerComment records are recognised (read-only); a real lab note is not', () => {
    expect(isLegacyCriticalNote('Critical value told to Dr Test at 10:42 by Lab Person. Read back: yes.')).toBe(true);
    expect(isLegacyCriticalNote('Sample haemolysed')).toBe(false);
    expect(isLegacyCriticalNote(undefined)).toBe(false);
  });
});

// ---------------- the screen ----------------

const NOW = new Date('2026-12-10T12:00:00Z');
function setup(over: Partial<LabViewProps> = {}) {
  const props: LabViewProps = {
    worklist: ok(sortWorklist([order('1', null), order('2', 'COMPLETED')].map(mapLabOrder))),
    days: 7,
    online: true,
    can: { start: true, decline: true, enterResults: true },
    useDefinition: () => ok(potassium),
    onStart: jest.fn(() => Promise.resolve()),
    onDecline: jest.fn(() => Promise.resolve()),
    onSaveResults: jest.fn(() => Promise.resolve()),
    onMarkDone: jest.fn(() => Promise.resolve()),
    onRecordCritical: jest.fn(() => Promise.resolve()),
    notification: CFG,
    now: NOW,
    ...over,
  };
  return { props, ...renderInApp(<LabView {...props} />, '/lab') };
}

async function enterCritical(value = '6.9') {
  await userEvent.click(screen.getAllByRole('button', { name: 'Open Serum potassium for Asha Example' })[0]);
  const req = screen.getByRole('dialog', { name: 'Serum potassium' });
  await userEvent.click(within(req).getByRole('button', { name: 'Enter results' }));
  const sheet = screen.getByRole('dialog', { name: 'Results: Serum potassium' });
  await act(() => new Promise((r) => setTimeout(r, 60)));
  await userEvent.type(within(sheet).getByLabelText('Serum potassium'), value);
  await userEvent.click(within(sheet).getByRole('button', { name: 'Save results' }));
  return screen.findByRole('dialog', { name: 'Critical result' });
}

describe('TASK-0046: critical step', () => {
  it('telephone is the default; methods are 48 px rows (radio); Draft is shown while the rule is a draft', async () => {
    setup();
    const step = await enterCritical();
    const how = within(step).getByRole('radiogroup', { name: 'How you told them' });
    expect(within(how).getAllByRole('radio').map((r) => r.textContent?.replace('✓', ''))).toEqual(['Telephone', 'In person', 'Secure message', 'Other']);
    expect(within(how).getByRole('radio', { name: /Telephone/ })).toHaveAttribute('aria-checked', 'true');
    expect(within(step).getByText('Draft')).toBeInTheDocument();
    expect(within(step).getByText('The read-back check is waiting for lab director sign-off.')).toBeInTheDocument();
  });

  it('verbal without read-back: asks once ("Save without read-back"), never blocks; the record says not read back', async () => {
    const { props } = setup();
    const step = await enterCritical();
    await userEvent.click(within(step).getByRole('button', { name: 'I told them' }));
    expect(props.onRecordCritical).not.toHaveBeenCalled();
    expect(within(step).getByText('They have not read the value back.')).toBeInTheDocument();
    await userEvent.type(within(step).getByLabelText('Note (optional)'), 'Line busy, called back');
    await userEvent.click(within(step).getByRole('button', { name: 'Save without read-back' }));
    expect(props.onRecordCritical).toHaveBeenCalledTimes(1);
    expect((props.onRecordCritical as jest.Mock).mock.calls[0][1]).toMatchObject({
      person: 'Dr Test',
      methodUuid: 'm-tel',
      readBack: false,
      note: 'Line busy, called back',
    });
  });

  it('ticking read-back after the prompt goes back to "I told them" and saves read back = true', async () => {
    const { props } = setup();
    const step = await enterCritical();
    await userEvent.click(within(step).getByRole('button', { name: 'I told them' }));
    await userEvent.click(within(step).getByRole('checkbox', { name: 'They read the value back to me' }));
    expect(within(step).queryByText('They have not read the value back.')).not.toBeInTheDocument();
    await userEvent.click(within(step).getByRole('button', { name: 'I told them' }));
    expect((props.onRecordCritical as jest.Mock).mock.calls[0][1]).toMatchObject({ readBack: true });
  });

  it('secure message: no read-back box, no prompt, one tap saves (read back = false)', async () => {
    const { props } = setup();
    const step = await enterCritical('2.1');
    await userEvent.click(within(step).getByRole('radio', { name: /Secure message/ }));
    expect(within(step).queryByRole('checkbox')).not.toBeInTheDocument();
    await userEvent.click(within(step).getByRole('button', { name: 'I told them' }));
    expect((props.onRecordCritical as jest.Mock).mock.calls[0][1]).toMatchObject({ methodUuid: 'm-msg', readBack: false });
  });

  it('not set up (no config): says so; no record button; Message stays', async () => {
    setup({ notification: null, onMessage: jest.fn() });
    const step = await enterCritical();
    expect(within(step).getByText("Recording who you told isn't set up on this system.")).toBeInTheDocument();
    expect(within(step).queryByRole('button', { name: 'I told them' })).not.toBeInTheDocument();
    expect(within(step).getByRole('button', { name: 'Message' })).toBeInTheDocument();
  });

  it('a retry after a lost reply finds the stored record and closes without a second write', async () => {
    let stored: Array<CriticalNotice> = [];
    const onRecordCritical = jest.fn((r: { uuid: string }, input: { at: Date; person: string }) => {
      stored = [{ uuid: 'g1', orderUuid: r.uuid, at: input.at.toISOString().replace('Z', '+0000'), person: input.person, readBack: true }];
      return Promise.reject(new Error('reply lost'));
    });
    function useNotices(patientUuid: string | undefined) {
      const [data, setData] = useState<Array<CriticalNotice>>([]);
      return { data: patientUuid ? data : [], isLoading: false, retry: () => setData(stored) };
    }
    setup({ onRecordCritical: onRecordCritical as LabViewProps['onRecordCritical'], useNotices });
    const step = await enterCritical();
    await userEvent.click(within(step).getByRole('checkbox', { name: 'They read the value back to me' }));
    await userEvent.click(within(step).getByRole('button', { name: 'I told them' }));
    expect(onRecordCritical).toHaveBeenCalledTimes(1);
    // the re-read shows the record: the sheet closes as saved. That takes several React updates after the click (the
    // rejected save, the re-read, then the closing effect), scheduled by React, so wait for it (was flaky in full runs)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Critical result' })).not.toBeInTheDocument());
    expect(onRecordCritical).toHaveBeenCalledTimes(1);
  });
});

describe('TASK-0046: request sheet shows who was told', () => {
  it('done request: "Critical value told" = who · when · how · read back, plus note and who recorded it', async () => {
    const notices: Array<CriticalNotice> = [
      { uuid: 'a', orderUuid: '2', at: '2026-12-10T10:42:00.000+0000', person: 'Dr X', methodUuid: 'm-tel', methodLabel: 'Telephone', verbal: true, readBack: true, by: 'Lab Person' },
      { uuid: 'b', orderUuid: '2', at: '2026-12-10T10:30:00.000+0000', person: 'Nurse Y', methodUuid: 'm-face', verbal: true, readBack: false, note: 'Doctor in theatre' },
      { uuid: 'c', orderUuid: 'other', at: '2026-12-10T09:00:00.000+0000', person: 'Not this order', readBack: true },
    ];
    const useNotices = jest.fn((p: string | undefined) => ({ data: p ? notices : [], isLoading: false, retry: jest.fn() }));
    setup({ useNotices });
    await userEvent.click(within(screen.getByRole('group', { name: 'Lab request status' })).getByRole('button', { name: /^Done/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Open Serum potassium for Asha Example' }));
    const sheet = screen.getByRole('dialog', { name: 'Serum potassium' });
    expect(within(sheet).getByText('Critical value told')).toBeInTheDocument();
    expect(within(sheet).getByText(/^Told Dr X · .+ · Telephone · read back$/)).toBeInTheDocument();
    expect(within(sheet).getByText(/^Told Nurse Y · .+ · In person · not read back$/)).toBeInTheDocument();
    expect(within(sheet).getByText('“Doctor in theatre”')).toBeInTheDocument();
    expect(within(sheet).getByText('Recorded by Lab Person')).toBeInTheDocument();
    expect(within(sheet).queryByText(/Not this order/)).not.toBeInTheDocument();
    expect(useNotices).toHaveBeenCalledWith('pt-2');
  });

  it('a request that is not done does not read notifications', async () => {
    const useNotices = jest.fn(() => ({ data: [], isLoading: false, retry: jest.fn() }));
    setup({ useNotices });
    await userEvent.click(screen.getByRole('button', { name: 'Open Serum potassium for Asha Example' }));
    expect(useNotices).not.toHaveBeenCalledWith('pt-1');
  });

  it('a failed read says so with Try again (never a silent "nobody was told")', async () => {
    const retry = jest.fn();
    setup({ useNotices: (p) => (p ? { error: new Error('down'), isLoading: false, retry } : { data: [], isLoading: false, retry }) });
    await userEvent.click(within(screen.getByRole('group', { name: 'Lab request status' })).getByRole('button', { name: /^Done/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Open Serum potassium for Asha Example' }));
    expect(screen.getByText("Couldn't check who was told about a critical value. Try again.")).toBeInTheDocument();
  });
});
