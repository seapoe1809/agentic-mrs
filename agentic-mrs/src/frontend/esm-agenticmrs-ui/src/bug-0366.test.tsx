/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0366: the as-needed Give sheet showed the reason twice ("pain" from the order and the fixed "Pain"). One chip per
// reason (trimmed, case-insensitive); a tap on it saves the order's own text. Nothing is preselected (a default needs
// owner sign-off, DEFERRED 2026-12-24): Save stays blocked until a reason is chosen. A condition that is not a fixed
// reason stays its own first chip. The server is mocked. Synthetic data only.
import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { PATIENT_UUID, fakePatient, testConfig } from './test-utils/fixtures';
import { MAR, type MarItem, type MarPatientDue, type buildDoseBody, resetMarMissingCache, resetMyDoses } from './resources/mar.resource';
import { MedicinesDue, prnReasonOptions, useMarFeature } from './chart/medicines-due.component';

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));

const fetchMock = openmrsFetch as jest.Mock;
const sessionMock = useSession as jest.Mock;
const configMock = useConfig as jest.Mock;

const ORDER = 'aaaaaaaa-0000-4000-8000-000000000366';
const VISIT = 'bbbbbbbb-0000-4000-8000-000000000366';
const PATIENT_URL = `/ws/rest/v1/agenticmrs/mar?patient=${PATIENT_UUID}`;
const isDueUrl = (u: string) => u.startsWith(`${PATIENT_URL}&from=`) && !u.includes('&to=');

const prnItem = (asNeededCondition?: string): MarItem => ({
  order: ORDER,
  drug: { uuid: 'd1', display: 'Paracetamol 500mg', strength: '500 mg', dosageForm: { uuid: 'f1', display: 'Tablet' } },
  concept: { uuid: 'c1', display: 'Paracetamol' },
  dose: 1,
  doseUnits: { uuid: 'u1', display: 'Tablet' },
  route: { uuid: 'r1', display: 'Oral' },
  frequency: { uuid: 'q1', display: 'Every 4 hours' },
  kind: 'PRN',
  asNeeded: true,
  ...(asNeededCondition !== undefined ? { asNeededCondition } : {}),
  windowMinutes: 60,
  slots: [],
  records: [],
  prn: { last: null, givenLast24h: 0, maxPer24h: 4, nextAllowedAt: null, limitReached: false },
});
const due = (results: Array<MarItem>): MarPatientDue => ({ patient: PATIENT_UUID, configured: true, secondCheckMode: 'off', warnings: [], counts: {}, results });

function serve(item: MarItem, onPost: (body: ReturnType<typeof buildDoseBody>) => void) {
  fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
    if (isDueUrl(url)) {
      return { data: due([item]) };
    }
    if (url.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST') {
      onPost(init.body as never);
      return { data: { uuid: 'x', patient: { uuid: PATIENT_UUID } } };
    }
    if (url.includes('/Patient/')) {
      return { data: fakePatient };
    }
    if (url.includes('AllergyIntolerance') || url.includes('/Observation')) {
      return { data: { resourceType: 'Bundle', entry: [] } };
    }
    return { data: { results: [] } };
  });
}

function Panel() {
  const feature = useMarFeature(PATIENT_UUID);
  return feature.shown ? <MedicinesDue patientUuid={PATIENT_UUID} visit={{ uuid: VISIT } as never} feature={feature} online /> : <p>no due segment</p>;
}
const view = () =>
  renderInApp(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <Panel />
    </SWRConfig>,
    `/patient/${PATIENT_UUID}/medicines`,
  );

async function openGive() {
  await userEvent.click(await screen.findByRole('button', { name: 'Give: Paracetamol 500mg' }));
  const sheet = await screen.findByTestId('dose-sheet');
  return within(sheet).getByRole('group', { name: 'Given for' });
}
const chipNames = (group: HTMLElement) => within(group).getAllByRole('button').map((b) => b.textContent?.replace('✓', '').trim());

beforeEach(() => {
  fetchMock.mockReset();
  resetMarMissingCache();
  resetMyDoses();
  configMock.mockReturnValue(testConfig());
  sessionMock.mockReturnValue({
    authenticated: true,
    user: { uuid: 'u-nurse', display: 'nurse1', person: { display: 'Asha Rao' }, roles: [] },
    sessionLocation: { uuid: 'loc-ward', display: 'Ward A' },
    currentProvider: { uuid: 'prov-1' },
  });
});

const FIXED = [
  { key: 'Pain', label: 'Pain' },
  { key: 'Fever', label: 'Fever' },
  { key: 'Nausea', label: 'Nausea' },
];

describe('BUG-0366 prnReasonOptions: one chip per reason', () => {
  it('a condition matching a fixed reason (any case, padded) takes that chip and keeps the order text in the key', () => {
    for (const cond of ['pain', 'PAIN', '  Pain ', 'pAiN']) {
      const r = prnReasonOptions(cond, FIXED);
      expect(r.options.map((o) => o.label)).toEqual(['Pain', 'Fever', 'Nausea']);
      expect(r.options[0].key).toBe(`cond:${cond.trim()}`);
    }
  });

  it('matches the translated label too', () => {
    const r = prnReasonOptions('dard', [{ key: 'Pain', label: 'Dard' }, ...FIXED.slice(1)]);
    expect(r.options.map((o) => o.label)).toEqual(['Dard', 'Fever', 'Nausea']);
    expect(r.options[0].key).toBe('cond:dard');
  });

  it('another condition is its own first chip; no condition = the fixed chips only', () => {
    const r = prnReasonOptions('breakthrough pain', FIXED);
    expect(r.options.map((o) => o.label)).toEqual(['breakthrough pain', 'Pain', 'Fever', 'Nausea']);
    expect(r.options[0].key).toBe('cond:breakthrough pain');
    for (const none of [undefined, null, '', '   ']) {
      const n = prnReasonOptions(none, FIXED);
      expect(n.options).toEqual(FIXED);
    }
  });
});

describe('BUG-0366 Give sheet (as needed)', () => {
  it('order condition "pain": chips are Pain · Fever · Nausea · Other, none pressed, Save blocked; tap Pain → saves "pain"', async () => {
    let posted: ReturnType<typeof buildDoseBody> | undefined;
    serve(prnItem('pain'), (b) => (posted = b));
    view();
    const group = await openGive();
    expect(chipNames(group)).toEqual(['Pain', 'Fever', 'Nausea', 'Other']);
    expect(within(group).queryByRole('button', { name: 'pain' })).not.toBeInTheDocument();
    for (const b of within(group).getAllByRole('button')) {
      expect(b).toHaveAttribute('aria-pressed', 'false');
    }
    expect(screen.getByRole('button', { name: /^Save: Paracetamol/ })).toBeDisabled();
    expect(screen.getByTestId('mar-save-reason')).toHaveTextContent('Choose what it is for.');
    await userEvent.click(within(group).getByRole('button', { name: 'Pain' }));
    expect(within(group).getByRole('button', { name: 'Pain' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: /^Save: Paracetamol/ }));
    await waitFor(() => expect(posted).toBeDefined());
    const m = Object.fromEntries(posted!.obs[0].groupMembers.map((x) => [x.concept, x.value]));
    expect(m[MAR.givenFor]).toBe('pain');
  });

  it('the nurse can pick another fixed reason', async () => {
    let posted: ReturnType<typeof buildDoseBody> | undefined;
    serve(prnItem('pain'), (b) => (posted = b));
    view();
    const group = await openGive();
    await userEvent.click(within(group).getByRole('button', { name: 'Fever' }));
    expect(within(group).getByRole('button', { name: 'Fever' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(group).getByRole('button', { name: 'Pain' })).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(screen.getByRole('button', { name: /^Save: Paracetamol/ }));
    await waitFor(() => expect(posted).toBeDefined());
    const m = Object.fromEntries(posted!.obs[0].groupMembers.map((x) => [x.concept, x.value]));
    expect(m[MAR.givenFor]).toBe('Fever');
  });

  it('a condition that is not a fixed reason stays its own first chip (not pressed); a tap saves it', async () => {
    let posted: ReturnType<typeof buildDoseBody> | undefined;
    serve(prnItem('Itching'), (b) => (posted = b));
    view();
    const group = await openGive();
    expect(chipNames(group)).toEqual(['Itching', 'Pain', 'Fever', 'Nausea', 'Other']);
    expect(within(group).getByRole('button', { name: 'Itching' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: /^Save: Paracetamol/ })).toBeDisabled();
    await userEvent.click(within(group).getByRole('button', { name: 'Itching' }));
    await userEvent.click(screen.getByRole('button', { name: /^Save: Paracetamol/ }));
    await waitFor(() => expect(posted).toBeDefined());
    const m = Object.fromEntries(posted!.obs[0].groupMembers.map((x) => [x.concept, x.value]));
    expect(m[MAR.givenFor]).toBe('Itching');
  });

  it('no condition on the order: fixed chips, nothing pressed, Save blocked until a reason is chosen', async () => {
    serve(prnItem(), () => undefined);
    view();
    const group = await openGive();
    expect(chipNames(group)).toEqual(['Pain', 'Fever', 'Nausea', 'Other']);
    for (const b of within(group).getAllByRole('button')) {
      expect(b).toHaveAttribute('aria-pressed', 'false');
    }
    expect(screen.getByRole('button', { name: /^Save: Paracetamol/ })).toBeDisabled();
    await userEvent.click(within(group).getByRole('button', { name: 'Fever' }));
    expect(screen.getByRole('button', { name: /^Save: Paracetamol/ })).toBeEnabled();
  });
});
