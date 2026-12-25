/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0074 tap budgets 2026-12-24 (VERIFY37 over budget: Held 5 / 4, Entered in error 7 / 5, label mismatch 7 / 6).
// Each journey is counted tap by tap; typing is not a tap (proposal §4.1). "Medicines" (the chart summary's Medicines
// due row, 1 tap, BUG-0340) is counted as the first tap: the panel is rendered at Medicines › Due. The safety steps stay:
// a reason is required, high-alert medicines need the label step, and a label mismatch needs the user's own choice.
// The episodes module and the ai-gateway are mocked. Synthetic data only.
import React from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { PATIENT_UUID, fakePatient, testConfig } from './test-utils/fixtures';
import { MAR, type MarItem, type MarPatientDue, type MarRecord, rememberMyDose, resetMarMissingCache, resetMyDoses } from './resources/mar.resource';
import { MedicinesDue, useMarFeature } from './chart/medicines-due.component';

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));

const fetchMock = openmrsFetch as jest.Mock;
const sessionMock = useSession as jest.Mock;
const configMock = useConfig as jest.Mock;

const NOW = Date.now();
const iso = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const VISIT = 'bbbbbbbb-0000-4000-8000-000000000074';
const ORDER_PARA = 'aaaaaaaa-0000-4000-8000-000000000741';
const ORDER_INS = 'aaaaaaaa-0000-4000-8000-000000000742';
const C = '3a7d0174-0000-4000-8000-000000000';
const BUDGET = { held: 4, notGiven: 4, enteredInError: 5, mismatch: 6 } as const;

const item = (over: Partial<MarItem>): MarItem => ({
  order: ORDER_PARA,
  drug: { uuid: 'd1', display: 'Paracetamol 500 mg', strength: '500 mg', dosageForm: { uuid: 'f1', display: 'Tablet' } },
  concept: { uuid: 'c1', display: 'Paracetamol' },
  dose: 1,
  doseUnits: { uuid: 'u1', display: 'Tablet' },
  route: { uuid: 'r1', display: 'Oral' },
  frequency: { uuid: 'q1', display: 'Every 6 hours' },
  kind: 'SCHEDULED',
  windowMinutes: 60,
  slots: [],
  records: [],
  ...over,
});
const due = (results: Array<MarItem>, over: Partial<MarPatientDue> = {}): MarPatientDue => ({
  patient: PATIENT_UUID,
  configured: true,
  secondCheckMode: 'off',
  warnings: [],
  counts: {},
  results,
  ...over,
});
const PARA = item({ slots: [{ scheduled: iso(-10), windowStart: iso(-70), windowEnd: iso(50), status: 'due_now' }] });
const INSULIN = item({
  order: ORDER_INS,
  drug: { uuid: 'd2', display: 'Insulin regular 100 units/mL' },
  dose: 6,
  doseUnits: { uuid: 'u2', display: 'units' },
  route: { uuid: 'r2', display: 'Subcutaneous' },
  highAlert: true,
  highAlertClasses: ['Insulin'],
  slots: [{ scheduled: iso(-5), windowStart: iso(-35), windowEnd: iso(25), status: 'due_now' }],
});
const GIVEN_REC: MarRecord = { uuid: 'eeeeeeee-0000-4000-8000-000000000741', outcome: 'given', actual: iso(-40), scheduled: iso(-45), by: 'Asha Rao' };
const NG_REC: MarRecord = { uuid: 'eeeeeeee-0000-4000-8000-000000000742', outcome: 'not_given', actual: iso(-30), scheduled: iso(-45), by: 'Asha Rao' };

const PATIENT_URL = `/ws/rest/v1/agenticmrs/mar?patient=${PATIENT_UUID}`;
const isDueUrl = (u: string) => u.startsWith(`${PATIENT_URL}&from=`) && !u.includes('&to=');
const isPost = (u: string, init?: { method?: string }) => u.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST';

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
const reject = (s: number, code: string, message: string) =>
  Promise.reject({ response: { status: s }, responseBody: { error: { message: '[Invalid Submission]', globalErrors: [{ code, message }] } } });
type Body = { obs: Array<{ groupMembers: Array<{ concept: string; value: unknown }> }> };
const members = (b: unknown) => Object.fromEntries((b as Body).obs[0].groupMembers.map((x) => [x.concept, x.value]));

function Panel() {
  const feature = useMarFeature(PATIENT_UUID);
  return feature.shown ? <MedicinesDue patientUuid={PATIENT_UUID} visit={{ uuid: VISIT } as never} feature={feature} online /> : <p>no due segment</p>;
}
const view = () => renderInApp(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><Panel /></SWRConfig>, `/patient/${PATIENT_UUID}/medicines`);

/** Counts the user's taps; starts at 1 for "Medicines" (the summary row into Medicines › Due). */
function tapCounter() {
  const log: Array<string> = ['Medicines'];
  return {
    log,
    tap: async (el: HTMLElement, name?: string) => {
      log.push(name ?? el.textContent?.trim() ?? el.getAttribute('aria-label') ?? '?');
      await userEvent.click(el);
    },
    /** The camera shutter (the OS file input): one tap. */
    shutter: async () => {
      log.push('shutter');
      await act(async () => {
        fireEvent.change(screen.getByTestId('mar-label-input'), { target: { files: [new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'l.jpg', { type: 'image/jpeg' })] } });
      });
    },
  };
}
const enabled = async (name: RegExp | string) => {
  const b = await screen.findByRole('button', { name });
  await waitFor(() => expect(b).toBeEnabled());
  return b;
};

beforeEach(() => {
  fetchMock.mockReset();
  resetMarMissingCache();
  resetMyDoses();
  configMock.mockReturnValue(testConfig());
  sessionMock.mockReturnValue({ authenticated: true, user: { uuid: 'u-nurse', display: 'nurse1', person: { display: 'Asha Rao' }, roles: [] }, sessionLocation: { uuid: 'loc-ward', display: 'Ward A' }, currentProvider: { uuid: 'prov-1' } });
});

describe('Tap budget 2026-12-24: Held (budget 4)', () => {
  it('Medicines → Not given → a Held reason → Save: held = 4; the reason is the chosen one; the prescriber line shows', async () => {
    let posted: unknown;
    serve((url, init) => (isDueUrl(url) ? due([PARA]) : isPost(url, init) ? ((posted = init!.body), { uuid: 'x', patient: { uuid: PATIENT_UUID } }) : undefined));
    view();
    const c = tapCounter();
    await c.tap(await screen.findByRole('button', { name: 'Not given: Paracetamol 500 mg' }));
    const sheet = await screen.findByTestId('dose-sheet');
    // a reason is still required: Save off on the Not given sheet
    expect(screen.getByRole('button', { name: /^Save: Paracetamol 500 mg not given/ })).toBeDisabled();
    const other = within(sheet).getByTestId('mar-other-outcome-reasons');
    expect(within(other).getByText('Or held (clinical decision): why?')).toBeInTheDocument();
    await c.tap(within(other).getByRole('button', { name: 'Observations outside limits' }));
    const held = await screen.findByTestId('dose-sheet');
    expect(screen.getByRole('heading', { name: 'Held' })).toBeInTheDocument();
    expect(within(held).getByRole('button', { name: 'Observations outside limits' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(held).getByText('The prescriber is not told automatically. Tell them if the order should change.')).toBeInTheDocument();
    await c.tap(await enabled(/^Save: Paracetamol 500 mg held/));
    await waitFor(() => expect(posted).toBeDefined());
    const m = members(posted);
    expect(m[MAR.outcome]).toBe(`${C}013`);
    expect(m[MAR.reasonNotGiven]).toBe(`${C}031`);
    expect(c.log).toEqual(['Medicines', 'Not given', 'Observations outside limits', 'Save: held']);
    expect(c.log.length).toBeLessThanOrEqual(BUDGET.held);
  });

  it('Held "Other" still needs the note (typing, not a tap): 4 taps', async () => {
    let posted: unknown;
    serve((url, init) => (isDueUrl(url) ? due([PARA]) : isPost(url, init) ? ((posted = init!.body), { uuid: 'x', patient: { uuid: PATIENT_UUID } }) : undefined));
    view();
    const c = tapCounter();
    await c.tap(await screen.findByRole('button', { name: 'Not given: Paracetamol 500 mg' }));
    await c.tap(within(screen.getByTestId('mar-other-outcome-reasons')).getByRole('button', { name: 'Other, held' }));
    await screen.findByRole('heading', { name: 'Held' });
    expect(screen.getByRole('button', { name: /^Save: Paracetamol 500 mg held/ })).toBeDisabled();
    expect(screen.getByTestId('mar-save-reason')).toHaveTextContent('Add a note for Other.');
    await userEvent.type(screen.getByLabelText('Note (required for Other)'), 'Surgeon review first');
    await c.tap(await enabled(/^Save: Paracetamol 500 mg held/));
    await waitFor(() => expect(posted).toBeDefined());
    expect(members(posted)[MAR.reasonNotGiven]).toBe(`${C}034`);
    expect(members(posted)[MAR.note]).toBe('Surgeon review first');
    expect(c.log.length).toBe(BUDGET.held);
  });

  it('the other way: a Not given reason on the Held sheet switches back with it chosen; Not given stays 4', async () => {
    let posted: unknown;
    serve((url, init) => (isDueUrl(url) ? due([PARA]) : isPost(url, init) ? ((posted = init!.body), { uuid: 'x', patient: { uuid: PATIENT_UUID } }) : undefined));
    view();
    const c = tapCounter();
    await c.tap(await screen.findByRole('button', { name: 'Not given: Paracetamol 500 mg' }));
    await c.tap(screen.getByRole('button', { name: 'Patient refused' }));
    await c.tap(await enabled(/^Save: Paracetamol 500 mg not given/));
    await waitFor(() => expect(posted).toBeDefined());
    expect(members(posted)[MAR.outcome]).toBe(`${C}012`);
    expect(c.log.length).toBeLessThanOrEqual(BUDGET.notGiven);
  });
});

describe('Tap budget 2026-12-24: Entered in error (budget 5)', () => {
  const serveRecorded = (rec: MarRecord) => {
    const calls = serve((url, init) => (isDueUrl(url) ? due([item({ records: [rec] })]) : init?.method === 'DELETE' ? null : undefined));
    return calls;
  };
  const deleted = (calls: Array<Call>) => calls.find((c) => c.method === 'DELETE');

  it('Given record, still in its Undo window: Medicines → Show given and recorded → Entered in error → reason → "It was given: mark" = 5', async () => {
    rememberMyDose(GIVEN_REC.uuid);
    const calls = serveRecorded(GIVEN_REC);
    view();
    const c = tapCounter();
    await c.tap(await screen.findByRole('button', { name: 'Show given and recorded (1)' }));
    // Undo and Entered in error side by side on the row
    expect(screen.getByRole('button', { name: /^Undo: Paracetamol 500 mg at/ })).toBeInTheDocument();
    await c.tap(screen.getByRole('button', { name: /^Entered in error: Paracetamol 500 mg at/ }), 'Entered in error');
    await screen.findByRole('heading', { name: 'Entered in error?' });
    const answers = screen.getByTestId('mar-in-error-answers');
    // the reason is still required: the three answers are off until it is chosen
    for (const b of within(answers).getAllByRole('button').filter((x) => x.textContent !== 'Cancel')) {
      expect(b).toBeDisabled();
    }
    expect(within(answers).getByText('Choose why it is in error first.')).toBeInTheDocument();
    await c.tap(screen.getByRole('button', { name: 'Recorded twice' }));
    await c.tap(await enabled('Mark as entered in error. The dose was given.'), 'It was given: mark');
    await waitFor(() => expect(deleted(calls)).toBeDefined());
    const reason = decodeURIComponent(deleted(calls)!.url.split('?reason=')[1]);
    expect(reason).toBe('Entered in error: Recorded twice. Dose actually given: yes.');
    expect(c.log).toEqual(['Medicines', expect.stringMatching(/^Show given and recorded/), 'Entered in error', 'Recorded twice', 'It was given: mark']);
    expect(c.log.length).toBeLessThanOrEqual(BUDGET.enteredInError);
  });

  it('Given record from a due row\'s dose history: Medicines → row → Entered in error → reason → answer = 5; "Not sure" is stored', async () => {
    const calls = serve((url, init) => {
      if (url.startsWith(`${PATIENT_URL}&from=`)) {
        return due([{ ...PARA, records: [GIVEN_REC] }]);
      }
      return init?.method === 'DELETE' ? null : undefined;
    });
    view();
    const c = tapCounter();
    await c.tap(await screen.findByRole('button', { name: /^Paracetamol 500 mg, .*open dose history$/ }), 'row');
    await c.tap(await screen.findByRole('button', { name: /^Entered in error: Paracetamol 500 mg at/ }), 'Entered in error');
    await c.tap(await screen.findByRole('button', { name: 'Wrong patient' }));
    await c.tap(await enabled('Mark as entered in error. Not sure if the dose was given.'), 'Not sure: mark');
    await waitFor(() => expect(deleted(calls)).toBeDefined());
    expect(decodeURIComponent(deleted(calls)!.url.split('?reason=')[1])).toBe('Entered in error: Wrong patient. Dose actually given: not sure.');
    expect(c.log.length).toBeLessThanOrEqual(BUDGET.enteredInError);
  });

  it('Not given record: one Mark button (no "was it given?"): 5', async () => {
    const calls = serveRecorded(NG_REC);
    view();
    const c = tapCounter();
    await c.tap(await screen.findByRole('button', { name: 'Show given and recorded (1)' }));
    await c.tap(screen.getByRole('button', { name: /^Entered in error: Paracetamol 500 mg at/ }), 'Entered in error');
    expect(screen.queryByTestId('mar-in-error-answers')).toBeNull();
    await c.tap(screen.getByRole('button', { name: 'Wrong dose time' }));
    await c.tap(await enabled('Mark as entered in error'));
    await waitFor(() => expect(deleted(calls)).toBeDefined());
    expect(decodeURIComponent(deleted(calls)!.url.split('?reason=')[1])).toBe('Entered in error: Wrong dose time.');
    expect(c.log.length).toBeLessThanOrEqual(BUDGET.enteredInError);
  });
});

describe('Tap budget 2026-12-24: high-alert label mismatch resolved (budget 6)', () => {
  it('Medicines → Given → Check the label → shutter → Save (refused) → [reason typed] → "I checked, it\'s correct: save" = 6', async () => {
    const posts: Array<unknown> = [];
    serve((url, init) => {
      if (isDueUrl(url)) {
        return due([INSULIN], { secondCheckMode: 'ai_label' });
      }
      if (url.endsWith('/status')) {
        return { features: { medLabel: true } };
      }
      if (url.includes('/med-label?')) {
        return { legible: true, label: { drug_name: 'Insulin glargine' }, engine: 'medgemma', model: 'm', local: true, token: 'tok.sig' };
      }
      if (isPost(url, init)) {
        posts.push(init!.body);
        return posts.length === 1 ? reject(400, 'agenticmrs.mar.labelMismatch', 'The label does not match the order (drug).') : { uuid: 'x', patient: { uuid: PATIENT_UUID } };
      }
      return undefined;
    });
    view();
    const c = tapCounter();
    await c.tap(await screen.findByRole('button', { name: 'Given: Insulin regular 100 units/mL' }));
    const step = await screen.findByTestId('mar-label-step');
    await c.tap(await waitFor(() => {
      const b = within(step).getByRole('button', { name: 'Check the label' });
      expect(b).toBeEnabled();
      return b;
    }));
    await c.shutter();
    await screen.findByTestId('mar-label-read');
    await c.tap(await enabled(/^Save: Insulin/), 'Save: given');
    expect(await screen.findByText('The label does not match the order (drug).')).toBeInTheDocument();
    // the explicit choices stay: Retake, Don't give, and the reasoned "I checked" (off until the reason is typed)
    expect(screen.getByRole('button', { name: 'Retake photo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: "Don't give" })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Save: Insulin/ })).toBeDisabled();
    expect(screen.getByTestId('mar-label-checked-save')).toBeDisabled();
    await userEvent.type(screen.getByLabelText("If you checked and it's correct, say why (required to give it)"), 'Pharmacy relabelled, checked vial');
    expect(posts).toHaveLength(1);
    await c.tap(screen.getByTestId('mar-label-checked-save'), "I checked, it's correct: save");
    await waitFor(() => expect(posts).toHaveLength(2));
    const m = members(posts[1]);
    expect(m[MAR.labelOverride]).toBe(`${C}071`);
    expect(m[MAR.labelOverrideNote]).toBe('Pharmacy relabelled, checked vial');
    expect(m[MAR.labelExtracted]).toBe('{"token":"tok.sig"}');
    expect((posts[1] as { uuid: string }).uuid).toBe((posts[0] as { uuid: string }).uuid);
    expect(c.log).toEqual(['Medicines', 'Given', 'Check the label', 'shutter', 'Save: given', "I checked, it's correct: save"]);
    expect(c.log.length).toBeLessThanOrEqual(BUDGET.mismatch);
  });

  it('Don\'t give still switches to Not given (the reason then required)', async () => {
    serve((url, init) => {
      if (isDueUrl(url)) {
        return due([INSULIN], { secondCheckMode: 'ai_label' });
      }
      if (url.endsWith('/status')) {
        return { features: { medLabel: true } };
      }
      if (url.includes('/med-label?')) {
        return { legible: true, label: { drug_name: 'Insulin glargine' }, engine: 'medgemma', token: 'tok.sig' };
      }
      return isPost(url, init) ? reject(400, 'agenticmrs.mar.labelMismatch', 'The label does not match the order (drug).') : undefined;
    });
    view();
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Insulin regular 100 units/mL' }));
    await screen.findByTestId('mar-label-step');
    await act(async () => {
      fireEvent.change(screen.getByTestId('mar-label-input'), { target: { files: [new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'l.jpg', { type: 'image/jpeg' })] } });
    });
    await screen.findByTestId('mar-label-read');
    await userEvent.click(await enabled(/^Save: Insulin/));
    await userEvent.click(await screen.findByRole('button', { name: "Don't give" }));
    expect(await screen.findByRole('heading', { name: 'Not given' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Save: Insulin regular 100 units\/mL not given/ })).toBeDisabled();
  });
});
