/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0075 "Token bound to order + patient" (SEC-1563): the label photo is sent with the dose's order + patient;
// the token is kept with that context and dropped when the sheet's order or patient differs; 400 invalid_context;
// the module's LABEL_TOKEN_CONTEXT warning after save shows a not_done label check on the dose. Synthetic data only.
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { PATIENT_UUID, fakePatient, testConfig } from './test-utils/fixtures';
import { MAR, type MarItem, type MarPatientDue, buildDoseBody, labelNotCounted, resetMarMissingCache, resetMyDoses, savedWarnings } from './resources/mar.resource';
import { labelContextValid, medLabelUrl, readLabel, sameLabelContext } from './resources/med-label.resource';
import { DoseSheet, MedicinesDue, useMarFeature } from './chart/medicines-due.component';

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { showToast } = require('./kit/overlays.component') as { showToast: jest.Mock };

const fetchMock = openmrsFetch as jest.Mock;
const sessionMock = useSession as jest.Mock;
const configMock = useConfig as jest.Mock;

const NOW = Date.now();
const iso = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const ORDER_INS = 'aaaaaaaa-0000-4000-8000-000000000002';
const ORDER_OTHER = 'aaaaaaaa-0000-4000-8000-000000000009';
const OTHER_PATIENT = '00000000-0000-4000-8000-000000000999';
const VISIT = 'bbbbbbbb-0000-4000-8000-000000000001';
const ADMIN_PRIVS = ['AgenticMRS: Administer Medications', 'Add Encounters', 'Add Observations', 'Get Visits', 'Get Concepts', 'Get Observations', 'Get Orders', 'Get Allergies'];

const INSULIN: MarItem = {
  order: ORDER_INS,
  drug: { uuid: 'd2', display: 'Insulin regular 100 units/mL' },
  concept: { uuid: 'c2', display: 'Insulin' },
  dose: 6,
  doseUnits: { uuid: 'u2', display: 'units' },
  route: { uuid: 'r2', display: 'Subcutaneous' },
  frequency: { uuid: 'q1', display: 'Every 6 hours' },
  kind: 'SCHEDULED',
  windowMinutes: 60,
  highAlert: true,
  highAlertClasses: ['Insulin'],
  slots: [{ scheduled: iso(-5), windowStart: iso(-35), windowEnd: iso(25), status: 'due_now' }],
  records: [],
};
const due = (results: Array<MarItem>): MarPatientDue => ({ patient: PATIENT_UUID, configured: true, secondCheckMode: 'ai_label', warnings: [], counts: {}, results });
const PATIENT_URL = `/ws/rest/v1/agenticmrs/mar?patient=${PATIENT_UUID}`;
// BUG-0356: the due list is read with `from` = now - late_entry_max_hours (the dose history also sends `to`)
const isDueUrl = (u: string) => u.startsWith(`${PATIENT_URL}&from=`) && !u.includes('&to=');
const JPEG = () => new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'l.jpg', { type: 'image/jpeg' });
const READ = { legible: true, label: { drug_name: 'Insulin regular' }, engine: 'medgemma', model: 'm', local: true, token: 'v2.tok' };

type Call = { url: string; method: string; body?: unknown };
function serve(routes: (url: string, init?: { method?: string; body?: unknown }) => unknown) {
  const calls: Array<Call> = [];
  fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body });
    const r = routes(url, init);
    if (r instanceof Promise) {
      return r;
    }
    if (r !== undefined) {
      return { data: r };
    }
    if (url.includes('/Patient/')) {
      return { data: fakePatient };
    }
    if (url.includes('AllergyIntolerance') || url.includes('/Observation')) {
      return { data: { resourceType: 'Bundle', entry: [] } };
    }
    return { data: { results: [] } };
  });
  return calls;
}
const gatewayReject = (s: number, error: string) => Promise.reject({ response: { status: s }, responseBody: { error } });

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

beforeEach(() => {
  fetchMock.mockReset();
  showToast.mockReset();
  resetMarMissingCache();
  resetMyDoses();
  configMock.mockReturnValue(testConfig());
  sessionMock.mockReturnValue({
    authenticated: true,
    user: { uuid: 'u-nurse', display: 'nurse1', person: { display: 'Asha Rao' }, roles: [], privileges: ADMIN_PRIVS.map((display) => ({ display })) },
    sessionLocation: { uuid: 'loc-ward', display: 'Ward A' },
    currentProvider: { uuid: 'prov-1' },
  });
});

describe('TASK-0075 med-label resource: the dose context', () => {
  it('the URL carries order + patient, URL-encoded', () => {
    expect(medLabelUrl(undefined, { order: ORDER_INS, patient: PATIENT_UUID })).toBe(`/agenticmrs-ai/v1/med-label?order=${ORDER_INS}&patient=${PATIENT_UUID}`);
    expect(medLabelUrl('/gw/v1/', { order: 'a b&c', patient: 'p=1' })).toBe('/gw/v1/med-label?order=a%20b%26c&patient=p%3D1');
  });

  it('labelContextValid / sameLabelContext', () => {
    expect(labelContextValid({ order: ORDER_INS, patient: PATIENT_UUID })).toBe(true);
    expect(labelContextValid({ order: 'not-a-uuid', patient: PATIENT_UUID })).toBe(false);
    expect(labelContextValid({ order: ORDER_INS, patient: '' })).toBe(false);
    expect(labelContextValid(undefined)).toBe(false);
    const a = { order: ORDER_INS, patient: PATIENT_UUID };
    expect(sameLabelContext(a, { ...a })).toBe(true);
    expect(sameLabelContext(a, { ...a, order: ORDER_OTHER })).toBe(false);
    expect(sameLabelContext(a, { ...a, patient: OTHER_PATIENT })).toBe(false);
    expect(sameLabelContext(undefined, a)).toBe(false);
  });

  it('readLabel: posts to the context URL; a non-uuid context is never sent; 400 invalid_context → invalidContext; other 400 → invalidImage', async () => {
    const calls = serve((url) => (url.includes('/med-label?') ? READ : undefined));
    const blob = new Blob([new Uint8Array([0xff, 0xd8])], { type: 'image/jpeg' });
    const ok = await readLabel(undefined, blob, { order: ORDER_INS, patient: PATIENT_UUID });
    expect(ok).toMatchObject({ kind: 'read', reply: { token: 'v2.tok' } });
    expect(calls[0].url).toBe(`/agenticmrs-ai/v1/med-label?order=${ORDER_INS}&patient=${PATIENT_UUID}`);

    fetchMock.mockClear();
    expect(await readLabel(undefined, blob, { order: 'x', patient: PATIENT_UUID })).toEqual({ kind: 'unavailable', why: 'invalidContext' });
    expect(fetchMock).not.toHaveBeenCalled();

    serve(() => gatewayReject(400, 'invalid_context'));
    expect(await readLabel(undefined, blob, { order: ORDER_INS, patient: PATIENT_UUID })).toEqual({ kind: 'unavailable', why: 'invalidContext' });
    serve(() => gatewayReject(400, 'body_size'));
    expect(await readLabel(undefined, blob, { order: ORDER_INS, patient: PATIENT_UUID })).toEqual({ kind: 'unavailable', why: 'invalidImage' });
  });
});

describe('TASK-0075 mar resource: the server warnings on a saved dose', () => {
  const rec = (warnings?: unknown) => ({
    uuid: 'x',
    obs: [{ concept: { uuid: MAR.group }, groupMembers: warnings === undefined ? [] : [{ concept: { uuid: MAR.warnings }, value: warnings }] }],
  });
  it('savedWarnings splits obs 111; labelNotCounted maps LABEL_TOKEN_CONTEXT / _INVALID', () => {
    expect(MAR.warnings).toBe('3a7d0174-0000-4000-8000-000000000111');
    expect(savedWarnings(rec('HIGH_ALERT;LABEL_TOKEN_CONTEXT'))).toEqual(['HIGH_ALERT', 'LABEL_TOKEN_CONTEXT']);
    expect(savedWarnings(rec())).toEqual([]);
    expect(savedWarnings(undefined)).toEqual([]);
    expect(labelNotCounted(rec('HIGH_ALERT;LABEL_TOKEN_CONTEXT'))).toBe('context');
    expect(labelNotCounted(rec('LABEL_TOKEN_INVALID'))).toBe('invalid');
    expect(labelNotCounted(rec('LABEL_MATCH'))).toBeUndefined();
    expect(labelNotCounted(rec({ display: 'LABEL_TOKEN_CONTEXT' }))).toBe('context');
  });
});

describe('TASK-0075 Check the label: one photo = one dose', () => {
  it('400 invalid_context: "Couldn\'t check the label. Try again." + Retake photo; nothing to send', async () => {
    serve((url) => {
      if (isDueUrl(url)) {
        return due([INSULIN]);
      }
      if (url.endsWith('/status')) {
        return { features: { medLabel: true } };
      }
      if (url.includes('/med-label?')) {
        return gatewayReject(400, 'invalid_context');
      }
      return undefined;
    });
    view();
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Insulin regular 100 units/mL' }));
    const step = await screen.findByTestId('mar-label-step');
    await waitFor(() => expect(within(step).getByRole('button', { name: 'Check the label' })).toBeEnabled());
    await act(async () => {
      fireEvent.change(screen.getByTestId('mar-label-input'), { target: { files: [JPEG()] } });
    });
    expect(await screen.findByText("Couldn't check the label. Try again.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retake photo' })).toBeInTheDocument();
    expect(screen.queryByText("The label check isn't working right now. Check the label yourself.")).not.toBeInTheDocument();
  });

  it('warning LABEL_TOKEN_CONTEXT after save: the dose shows a not_done label check (not counted)', async () => {
    let posted: ReturnType<typeof buildDoseBody> | undefined;
    serve((url, init) => {
      if (isDueUrl(url)) {
        return due([INSULIN]);
      }
      if (url.endsWith('/status')) {
        return { features: { medLabel: true } };
      }
      if (url.includes('/med-label?')) {
        return READ;
      }
      if (url.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST') {
        posted = init.body as never;
        return {
          uuid: 'x',
          patient: { uuid: PATIENT_UUID },
          obs: [
            {
              concept: { uuid: MAR.group },
              groupMembers: [
                { concept: { uuid: MAR.labelResult }, value: { uuid: '3a7d0174-0000-4000-8000-000000000064' } },
                { concept: { uuid: MAR.warnings }, value: 'HIGH_ALERT;LABEL_TOKEN_CONTEXT' },
              ],
            },
          ],
        };
      }
      return undefined;
    });
    view();
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Insulin regular 100 units/mL' }));
    const step = await screen.findByTestId('mar-label-step');
    await waitFor(() => expect(within(step).getByRole('button', { name: 'Check the label' })).toBeEnabled());
    await act(async () => {
      fireEvent.change(screen.getByTestId('mar-label-input'), { target: { files: [JPEG()] } });
    });
    await screen.findByTestId('mar-label-read');
    await userEvent.click(screen.getByRole('button', { name: /^Save: Insulin/ }));
    await waitFor(() => expect(posted).toBeDefined());
    const m = Object.fromEntries(posted!.obs[0].groupMembers.map((x) => [x.concept, x.value]));
    expect(m[MAR.labelExtracted]).toBe('{"token":"v2.tok"}');
    expect(await screen.findByTestId('mar-label-not-counted')).toHaveTextContent(
      'Label check: not done. The photo was taken for another dose or patient, so it was not counted.',
    );
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('Label check not counted.'), 'success', undefined, expect.anything());
    expect(showToast).not.toHaveBeenCalledWith(expect.stringContaining('Label matches the order.'), expect.anything(), undefined, expect.anything());
  });

  it("the sheet's order or patient changes after the photo: the token is dropped, a new photo is asked for, Save never sends it", async () => {
    const posts: Array<ReturnType<typeof buildDoseBody>> = [];
    const calls = serve((url, init) => {
      if (url.includes('/med-label?')) {
        return READ;
      }
      if (url.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST') {
        posts.push(init.body as never);
        return { uuid: 'x', patient: { uuid: init.body && (init.body as { patient?: string }).patient } };
      }
      return undefined;
    });
    const props = (item: MarItem, patientUuid = PATIENT_UUID) => ({
      // the same entry key on purpose: only the item's order / the patient differ (DoseSheet's key would remount otherwise)
      open: { entry: { key: 'k1', item, slot: item.slots[0] }, mode: 'given' as const },
      onClose: jest.fn(),
      onSwitch: jest.fn(),
      patientUuid,
      patient: fakePatient as never,
      visit: { uuid: VISIT } as never,
      allergies: [],
      allergyHitsOf: () => [],
      mode2nd: 'ai_label',
      label: 'on' as const,
      online: true,
      onSaved: jest.fn(),
      onListNote: jest.fn(),
    });
    const ui = (p: ReturnType<typeof props>) => (
      <MemoryRouter>
        <DoseSheet {...p} />
      </MemoryRouter>
    );
    const { rerender } = render(ui(props(INSULIN)));
    await screen.findByTestId('mar-label-step');
    await act(async () => {
      fireEvent.change(screen.getByTestId('mar-label-input'), { target: { files: [JPEG()] } });
    });
    await screen.findByTestId('mar-label-read');
    expect(calls.find((c) => c.url.includes('/med-label?'))!.url).toBe(`/agenticmrs-ai/v1/med-label?order=${ORDER_INS}&patient=${PATIENT_UUID}`);

    // another order under the same sheet
    rerender(ui(props({ ...INSULIN, order: ORDER_OTHER })));
    expect(await screen.findByText('This label photo was for another dose. Take a new photo for this one.')).toBeInTheDocument();
    expect(screen.queryByTestId('mar-label-read')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retake photo' })).toBeInTheDocument();
    expect(screen.getByTestId('mar-save-reason')).toHaveTextContent('Add why the label was not checked.');

    // back to the first order: the dropped token stays dropped
    rerender(ui(props(INSULIN)));
    expect(await screen.findByText('This label photo was for another dose. Take a new photo for this one.')).toBeInTheDocument();
    expect(posts).toHaveLength(0);

    // a new photo for this dose binds the new context
    rerender(ui(props(INSULIN, OTHER_PATIENT)));
    await act(async () => {
      fireEvent.change(screen.getByTestId('mar-label-input'), { target: { files: [JPEG()] } });
    });
    await screen.findByTestId('mar-label-read');
    const last = calls.filter((c) => c.url.includes('/med-label?')).pop()!;
    expect(last.url).toBe(`/agenticmrs-ai/v1/med-label?order=${ORDER_INS}&patient=${OTHER_PATIENT}`);
  });
});
