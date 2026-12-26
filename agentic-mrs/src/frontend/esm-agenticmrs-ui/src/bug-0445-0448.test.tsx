/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import { AdmitSheet } from './chart/admit-sheet.component';
import { MedicinesDue, useMarFeature } from './chart/medicines-due.component';
import { NewOrderView } from './chart/order-new.component';
import LateAllergyChecks, { LATE_CHECK_RETRY_MS, checkAllergiesLater, resetLateAllergyChecksForTests } from './components/late-allergy-check.component';
import { EndVisitSheet, QUEUE_TIDY_MS } from './components/visit-sheets.component';
import { fixtureQueueEntries, fixtureQueues } from './design-gallery/wire-gallery';
import { showToast } from './kit/overlays.component';
import { QueueView } from './queue/queue.component';
import { resetAllergyChangesForTests } from './resources/allergy-changes';
import { buildAllergyPayload, deleteAllergy, saveAllergy, updateAllergy } from './resources/allergies.resource';
import { READ_BACK_MS } from './resources/decide-once';
import { MAR_REFRESH_MS, groupDue, mapPatientDue, resetMarMissingCache } from './resources/mar.resource';
import { FulfillerStatusNotSaved, resetDispenseTriesForTests, saveDispense, type Prescription } from './resources/dispensing.resource';
import { MARK_AFTER_MS, markRowSaved, resetCurrencyForTests, rowKey, rowWait, writeClock } from './resources/list-currency';
import { useAllergies } from './resources/patient-summary.resource';
import { type RawPendingOrder } from './resources/pending-order.resource';
import { ALLERGIES_STAY, REFRESH_SLOW_MS, isSharedListKey, useRevalidatePatient } from './resources/revalidate';
import { useTrackedSWR } from './resources/use-tracked-swr';
import { PendingOrderScreen } from './screens/cosign.component';
import DispensingScreen from './screens/dispensing.component';
import { WardScreen } from './screens/ward.component';
import { BUTTON_PRIVILEGES } from './shell/button-privileges';
import AppShell from './shell/app-shell.component';
import { testConfig, tracked } from './test-utils/fixtures';
import { SECOND_STEP_MS } from './utils/within';

// BUG-0445 (old lists after a write), 0446 (a lost reply to cosign), 0447 (the same action twice from an old row),
// 0448 (a second step that holds the screen). Real screens and resources over a fake server. Synthetic data only.

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));
const toast = showToast as jest.Mock;
const said = () => toast.mock.calls.map(([m]) => String(m));
const fetchMock = openmrsFetch as jest.Mock;
const P = '00000000-0000-4000-8000-000000000445';
const PATIENT = { id: P, name: [{ given: ['Zzsc'], family: 'Example' }], gender: 'female', birthDate: '1990-01-01', identifier: [{ value: 'TEST-445', use: 'official' }] };
const never = () => new Promise<never>(() => undefined);
const refused = (status: number, message = '') => Object.assign(new Error(String(status)), { response: { status }, responseBody: { error: { message } } });
const lost = () => Promise.reject(new TypeError('Failed to fetch'));

type Init = { method?: string; body?: Record<string, unknown> };
interface Call {
  url: string;
  method: string;
  body?: Record<string, unknown>;
}
function serve(routes: (url: string, init: Init & { method: string }) => unknown) {
  const calls: Array<Call> = [];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init?: Init) => {
    const method = init?.method ?? 'GET';
    calls.push({ url: String(url), method, body: init?.body });
    const r = await routes(String(url), { ...init, method });
    return { data: r !== undefined ? r : String(url).includes(`/Patient/${P}`) ? PATIENT : { results: [], entry: [] } };
  });
  return calls;
}
const writes = (calls: Array<Call>, re: RegExp) => calls.filter((c) => c.method !== 'GET' && re.test(c.url));

beforeEach(() => {
  resetDispenseTriesForTests();
  toast.mockReset();
  resetCurrencyForTests();
  resetAllergyChangesForTests();
  resetLateAllergyChecksForTests();
  const buttons = ['order.cosign', 'order.new', 'dispense.dispense', 'ward.admit', 'ward.transfer', 'ward.discharge'] as const;
  const privileges = ['Get Orders', ...buttons.flatMap((b) => (BUTTON_PRIVILEGES as unknown as Record<string, Array<Array<string>>>)[b]?.[0] ?? [])];
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({
    authenticated: true,
    user: { uuid: 'u-doc', display: 'ada', roles: [{ display: 'System Developer' }], privileges: privileges.map((display) => ({ display })) },
    sessionLocation: { uuid: 'loc-1', display: 'Test ward' },
    currentProvider: { uuid: 'prov-doc' },
  });
  (usePatient as jest.Mock).mockReturnValue({ patient: PATIENT, isLoading: false });
});
afterEach(() => jest.useRealTimers());

const own = (children: React.ReactNode, map: Map<string, never> = new Map<string, never>()) => <SWRConfig value={{ provider: () => map, dedupingInterval: 0 }}>{children}</SWRConfig>;
const flush = (ms = 0) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
/** user-event over fake timers. */
const fakeUser = () => userEvent.setup({ advanceTimers: (ms) => jest.advanceTimersByTime(ms) });

/** Plain `useSWR`: each checked by hand: names, dictionaries, "is this module there" and settings; no patient's records. */
const NO_PATIENT_LIST = [
  'assistant/assistant-sheet.component.tsx',
  'chart/patient-instructions.component.tsx',
  'resources/conditions.resource.ts',
  'resources/consult.resource.ts',
  'resources/credentialing.resource.ts',
  'resources/critical-worklist.resource.ts',
  'resources/med-label.resource.ts',
  'resources/order-ack.resource.ts',
  'resources/order-complete.resource.ts',
  'resources/orders.resource.ts',
  'resources/queue-admin.resource.ts',
  'resources/queue.resource.ts',
  'resources/result-groups.resource.ts',
  'resources/supervisor.resource.ts',
  'resources/user-names.resource.ts',
  'utils/server-text.ts', // the patient's name: emptied by `isPatientRecordKey` after an edit
];

// ------------------------------------------------------------------------------------------------- 0445 the shared rule

describe('BUG-0445 the rule: after a write everything it can have changed is not current', () => {
  function list(answers: Array<() => Promise<unknown>>, url = `/thing?patient=${P}`) {
    jest.useFakeTimers();
    let n = 0;
    serve(() => answers[Math.min(n++, answers.length - 1)]());
    return renderHook(
      () => ({ row: useTrackedSWR<{ rows: Array<string> }, Array<string>>(url, (r) => r.rows), write: useRevalidatePatient() }),
      { wrapper: ({ children }) => own(children) },
    );
  }
  const rows = (...r: Array<string>) => async () => ({ rows: r });
  const later = (ms: number, ...r: Array<string>) => () => new Promise((ok) => setTimeout(() => ok({ rows: r }), ms));

  it('normal: the caller names nothing; the rows never leave and nothing is said on screen', async () => {
    const { result } = list([rows('a'), later(MARK_AFTER_MS - 100, 'a', 'b')]);
    await flush();
    act(() => result.current.write(P));
    await flush();
    expect(result.current.row).toMatchObject({ data: ['a'], updating: true, behind: false, isLoading: false });
    await flush(MARK_AFTER_MS);
    expect(result.current.row).toMatchObject({ data: ['a', 'b'], updating: false, behind: false });
  });

  it('the same content back is current too', async () => {
    const { result } = list([rows('a'), rows('a')]);
    await flush();
    act(() => result.current.write(P));
    await flush();
    expect(result.current.row).toMatchObject({ data: ['a'], updating: false });
  });

  it('slow: marked as long as it is true, also after a minute, then current', async () => {
    const { result } = list([rows('a'), later(60_000, 'b')]);
    await flush();
    act(() => result.current.write(P));
    await flush(59_000);
    expect(result.current.row).toMatchObject({ data: ['a'], updating: true, behind: true });
    await flush(2000);
    expect(result.current.row).toMatchObject({ data: ['b'], updating: false, behind: false });
  });

  it('hangs on an empty list: loading, never "none"', async () => {
    const { result } = list([rows(), never]);
    await flush();
    expect(result.current.row.data).toEqual([]);
    act(() => result.current.write(P));
    await flush(MARK_AFTER_MS + 1);
    expect(result.current.row).toMatchObject({ data: undefined, isLoading: true, updating: true });
  });

  it('fails: still not current, and not current after leaving that error', async () => {
    const { result } = list([rows('a'), () => Promise.reject(refused(500)), rows('a', 'b')]);
    await flush();
    act(() => result.current.write(P));
    await flush(MARK_AFTER_MS + 1);
    expect(result.current.row).toMatchObject({ data: ['a'], updating: true });
    expect(result.current.row.error).toBeTruthy();
    act(() => result.current.row.retry());
    await flush();
    expect(result.current.row).toMatchObject({ data: ['a', 'b'], updating: false });
  });

  it('an answer to a question asked BEFORE the write proves nothing', async () => {
    let answer: (v: unknown) => void = () => undefined;
    const { result } = list([() => new Promise((ok) => (answer = ok)), never]);
    await flush();
    act(() => result.current.write(P));
    await act(async () => answer({ rows: ['old'] }));
    await flush(MARK_AFTER_MS + 1);
    expect(result.current.row.data === undefined || result.current.row.updating).toBe(true);
  });

  it('only what the caller states stays valid; another patient is left alone', async () => {
    const a = list([rows('a'), never], `/AllergyIntolerance?patient=${P}`);
    await flush();
    act(() => a.result.current.write(P, ALLERGIES_STAY));
    await flush(MARK_AFTER_MS + 1);
    expect(a.result.current.row).toMatchObject({ data: ['a'], updating: false });
    act(() => a.result.current.write('00000000-0000-4000-8000-00000000ffff'));
    await flush(MARK_AFTER_MS + 1);
    expect(a.result.current.row.updating).toBe(false);
  });

  it('the lists over all patients count as well', () => {
    expect(isSharedListKey('/ws/rest/v1/emrapi/inpatient/admission?v=x')).toBe(true);
    expect(isSharedListKey(['amrs-paged', 'fhir', 5, '/Encounter?_query=encountersWithMedicationRequests'])).toBe(true);
    expect(isSharedListKey(`/ws/rest/v1/order?patient=${P}`)).toBe(false);
    expect(isSharedListKey('/ws/rest/v1/visittype?v=x')).toBe(false);
  });

  it('no screen reads patient data past the shared hooks (source check)', () => {
    // a plain useSWR has no `updating`: these are the ones that hold no patient list
    const allowed = new Set(['resources/list-currency.ts']);
    const found: Array<string> = [];
    const walk = (dir: string) => {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, f.name);
        if (f.isDirectory()) {
          walk(p);
        } else if (/\.tsx?$/.test(f.name) && !/\.test\./.test(f.name) && /\buseSWR(Infinite)?(<|\()/.test(fs.readFileSync(p, 'utf8')) && !allowed.has(path.relative(__dirname, p))) {
          found.push(path.relative(__dirname, p));
        }
      }
    };
    walk(__dirname);
    expect(found.sort()).toEqual(NO_PATIENT_LIST);
  });

  it('the app bar says it, then a notice with Try again, until it is true no more', async () => {
    jest.useFakeTimers();
    let mode: 'first' | 'hang' | 'ok' = 'first';
    serve((url) => (url.includes('/thing?') ? (mode === 'hang' ? never() : { rows: [mode] }) : undefined));
    let write: ReturnType<typeof useRevalidatePatient>;
    const Page = () => {
      write = useRevalidatePatient();
      const r = useTrackedSWR<{ rows: Array<string> }, Array<string>>(`/thing?patient=${P}`, (x) => x.rows);
      return <AppShell title="Chart"><p data-testid="rows">{r.data?.join()}</p></AppShell>;
    };
    render(own(<MemoryRouter><Page /></MemoryRouter>));
    await flush();
    mode = 'hang';
    act(() => write(P));
    await flush(MARK_AFTER_MS - 50);
    expect(screen.queryByTestId('updating-word')).toBeNull();
    await flush(100);
    expect(screen.getByTestId('updating-word')).toHaveTextContent('Updating…');
    await flush(REFRESH_SLOW_MS);
    expect(screen.getByTestId('not-up-to-date')).toHaveTextContent('This page is not up to date.');
    await flush(120_000);
    expect(screen.getByTestId('not-up-to-date')).toBeInTheDocument();
    mode = 'ok';
    await act(async () => within(screen.getByTestId('not-up-to-date')).getByRole('button', { name: 'Try again' }).click());
    await flush(10);
    expect(screen.getByTestId('rows')).toHaveTextContent('ok');
    expect(screen.queryByTestId('not-up-to-date')).toBeNull();
    expect(screen.queryByTestId('updating-word')).toBeNull();
    expect(said()).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------- 0445 allergies

const draft = (display: string) => ({ allergen: { uuid: `c-${display}`, display, type: 'DRUG' as const }, reactions: [], severity: 'severe' as const });
const body = (display: string) => buildAllergyPayload(draft(display), testConfig().summaryEditing as never);
const fhirAllergy = (id: string, text: string) => ({ resource: { resourceType: 'AllergyIntolerance', id, code: { text }, clinicalStatus: { coding: [{ code: 'active' }] } } });
const cfgOrders = {
  doseUnits: [{ uuid: 'u-tab', display: 'Tablet' }],
  routes: [{ uuid: 'r', display: 'Oral' }],
  frequencies: [{ uuid: 'f', display: 'Twice daily' }],
  durationUnits: [{ uuid: 'd', display: 'Days' }],
  dispensingUnits: [{ uuid: 'u-tab', display: 'Tablet' }],
};
const amoxLine = {
  id: 'b1',
  draft: {
    kind: 'drug' as const,
    drug: { uuid: 'dr', display: 'Amoxicillin 500mg', strength: '500mg', form: 'Tablet', formUuid: 'u-tab', conceptUuid: 'c-amox', generic: 'Amoxicillin' },
    dose: 1,
    doseUnits: cfgOrders.doseUnits[0],
    route: cfgOrders.routes[0],
    frequency: cfgOrders.frequencies[0],
    duration: 5,
    durationUnits: cfgOrders.durationUnits[0],
    quantity: 10,
    quantityUnits: cfgOrders.dispensingUnits[0],
    asNeeded: false,
  },
};

describe('BUG-0445 allergies and the order check', () => {
  let list: () => unknown;
  let onSign: jest.Mock;
  let refresh: ReturnType<typeof useRevalidatePatient>;
  function Review() {
    refresh = useRevalidatePatient();
    const allergies = useAllergies(P);
    return (
      <NewOrderView
        patientUuid={P}
        patient={PATIENT}
        visit={tracked({ data: { uuid: 'v-1', type: 'OPD' } })}
        allergies={allergies}
        online
        providerUuid="prov-doc"
        orderConfig={tracked({ data: cfgOrders })}
        labTests={tracked({ data: [] })}
        useDrugs={() => tracked({ data: [] })}
        seedBasket={[amoxLine] as never}
        allergyClasses={(testConfig() as unknown as { allergyClasses: never }).allergyClasses}
        onSign={onSign}
      />
    );
  }
  async function open(first: Array<unknown> = []) {
    list = () => ({ entry: first });
    onSign = jest.fn(() => Promise.resolve());
    serve((url, init) => {
      if (init.method !== 'GET') {
        return { uuid: 'al-1' };
      }
      return url.includes('/AllergyIntolerance') ? list() : url.includes('allergyStatus') ? { allergyStatus: first.length ? 'See list' : 'No known allergies' } : undefined;
    });
    render(own(<MemoryRouter initialEntries={[`/patient/${P}/orders/new`]}><Review /></MemoryRouter>));
    await waitFor(() => expect(screen.getByTestId('allergy-state')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('allergy-state')).not.toHaveTextContent('Loading'));
  }
  const add = async (name: string) => {
    await act(async () => void (await saveAllergy(P, body(name))));
    act(() => refresh(P));
  };
  const box = () => screen.getByTestId('allergy-state');
  const sign = () => screen.getByRole('button', { name: 'Sign order' });

  it('added elsewhere in the app, the reload hangs: known at once, "still loading" is said, the reason is asked', async () => {
    await open();
    expect(sign()).toBeEnabled();
    list = never;
    await add('Amoxicillin');
    expect(box()).toHaveTextContent('Amoxicillin (severe)');
    expect(box()).toHaveTextContent('Allergies are still loading. There may be more than these.');
    expect(sign()).toBeDisabled();
    await userEvent.click(screen.getByRole('radio', { name: 'Benefit outweighs the risk' }));
    expect(sign()).toBeEnabled();
  });

  it('the reload fails: the new allergy stays known and the list is not called complete', async () => {
    await open();
    list = () => Promise.reject(refused(500));
    await add('Amoxicillin');
    await waitFor(() => expect(box()).toHaveTextContent('Amoxicillin (severe)'));
    expect(sign()).toBeDisabled();
  });

  it('normal: once the list has answered it is the truth, without the extra words', async () => {
    await open();
    list = () => ({ entry: [fhirAllergy('al-1', 'Amoxicillin')] });
    await add('Amoxicillin');
    await waitFor(() => expect(box()).not.toHaveTextContent('still loading'));
    expect(box()).toHaveTextContent('Amoxicillin');
    expect(sign()).toBeDisabled();
  });

  it('an old list is never complete: Sign stays on, and the alert comes when the list arrives while Review is open', async () => {
    await open([fhirAllergy('al-9', 'Dust')]);
    let answer: (v: unknown) => void = () => undefined;
    list = () => new Promise((ok) => (answer = ok));
    act(() => refresh(P)); // e.g. a form that may have recorded an allergy
    await waitFor(() => expect(box()).toHaveTextContent('Allergies are still loading. There may be more than these.'), { timeout: 2000 });
    expect(sign()).toBeEnabled();
    await act(async () => answer({ entry: [fhirAllergy('al-9', 'Dust'), fhirAllergy('al-2', 'Amoxicillin')] }));
    await waitFor(() => expect(sign()).toBeDisabled());
    expect(screen.getByRole('radio', { name: 'Benefit outweighs the risk' })).toBeInTheDocument();
  });

  it('edited: the new words count at once; deleted: gone at once, and an empty rest is "loading", not "none"', async () => {
    await open([fhirAllergy('al-1', 'Dust')]);
    list = never;
    await act(async () => void (await updateAllergy(P, 'al-1', body('Amoxicillin'))));
    act(() => refresh(P));
    expect(box()).toHaveTextContent('Amoxicillin (severe)');
    expect(box()).not.toHaveTextContent('Dust');
    await act(async () => void (await deleteAllergy(P, 'al-1')));
    expect(box()).toHaveTextContent('Loading allergies…');
    expect(box()).not.toHaveTextContent('No known allergies');
    expect(sign()).toBeEnabled();
  });

  it('signed while the list is still loading: Sign goes through, and the match is told when the list answers', async () => {
    await open([fhirAllergy('al-9', 'Dust')]);
    let answer: (v: unknown) => void = () => undefined;
    list = () => new Promise((ok) => (answer = ok));
    act(() => refresh(P));
    await waitFor(() => expect(box()).toHaveTextContent('still loading'), { timeout: 2000 });
    await userEvent.click(sign());
    expect(onSign).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('late-allergy-check')).toBeNull();
    await act(async () => answer({ entry: [fhirAllergy('al-9', 'Dust'), fhirAllergy('al-2', 'Amoxicillin')] }));
    expect(await screen.findByTestId('late-allergy-check')).toHaveTextContent('Amoxicillin 500mg: patient is allergic to Amoxicillin');
  });

  describe('the list arrives after the tap', () => {
    const med = { name: 'Amoxicillin 500mg', names: ['Amoxicillin 500mg', 'Amoxicillin'], seen: [] as Array<string> };
    async function after(answers: Array<() => unknown>, step: 'sign' | 'send' | 'cosign' = 'sign', seen: Array<string> = []) {
      jest.useFakeTimers();
      let n = 0;
      serve((url) => (url.includes('/AllergyIntolerance') ? answers[Math.min(n++, answers.length - 1)]() : undefined));
      render(own(<MemoryRouter><LateAllergyChecks /><p>any screen</p></MemoryRouter>));
      act(() => checkAllergiesLater({ by: 'u-doc', step, patientUuid: P, patientName: 'Zzsc Example', medicines: [{ ...med, seen }] }));
      await flush(10);
    }
    const hit = () => ({ entry: [fhirAllergy('al-2', 'Amoxicillin')] });

    it('a match is told on any screen, stays, and says what can be done', async () => {
      await after([hit]);
      const sheet = screen.getByRole('dialog', { name: 'Check this order again' });
      expect(sheet).toHaveTextContent('Amoxicillin 500mg: patient is allergic to Amoxicillin');
      expect(sheet).toHaveTextContent('It is active now. If it is not safe, stop it.');
      await flush(120_000);
      expect(screen.getByRole('dialog', { name: 'Check this order again' })).toBeInTheDocument();
      await act(async () => screen.getByRole('button', { name: 'I have checked it' }).click());
      await flush(1000);
      expect(screen.queryByTestId('late-allergy-check')).toBeNull();
    });
    it('hangs or fails first: asked again until it answers', async () => {
      await after([() => Promise.reject(refused(500)), hit], 'send');
      expect(screen.queryByTestId('late-allergy-check')).toBeNull();
      await flush(LATE_CHECK_RETRY_MS + 10);
      expect(screen.getByTestId('late-allergy-check')).toHaveTextContent('It is not active until a doctor cosigns it.');
    });
    it('no match, or one that was already answered before the tap: nothing is said', async () => {
      await after([hit], 'cosign', ['al-2']);
      expect(screen.queryByTestId('late-allergy-check')).toBeNull();
      await after([() => ({ entry: [fhirAllergy('al-3', 'Dust')] })]);
      expect(screen.queryByTestId('late-allergy-check')).toBeNull();
    });
  });
});

// ------------------------------------------------------------------------------------------------- 0446

const pendingRep = (over: Partial<RawPendingOrder> = {}): RawPendingOrder => ({
  uuid: 'po-1',
  status: 'PENDING',
  patient: { uuid: P, display: 'Zzsc Example' },
  visit: { uuid: 'v-1' },
  submitter: { uuid: 'u-nurse', display: 'nia', provider: { uuid: 'prov-nurse', display: 'Nia Nurse' } },
  cosigner: { uuid: 'prov-doc', display: 'Ada Okafor' },
  dateSubmitted: '2026-12-19T10:15:00.000+0000',
  lines: [{ type: 'drugorder', action: 'NEW', name: 'Amoxicillin 500mg', detail: '1 Capsule' }],
  events: [],
  ...over,
});

describe('BUG-0445 cosigned while the allergy list is still loading', () => {
  it('Cosign goes through, and a match is told on the next screen when the list answers', async () => {
    let list: (v: unknown) => void = () => undefined;
    let saved = false;
    const calls = serve((url, init) => {
      if (init.method === 'POST') {
        saved = true;
        return pendingRep({ status: 'COSIGNED' });
      }
      if (url.includes('/AllergyIntolerance')) return new Promise((ok) => (list = ok));
      return url.endsWith('/pendingorder/po-1') ? pendingRep(saved ? { status: 'COSIGNED' } : {}) : undefined;
    });
    render(
      own(
        <MemoryRouter initialEntries={['/cosign/po-1']}>
          <LateAllergyChecks />
          <Routes>
            <Route path="/cosign/:pendingUuid" element={<PendingOrderScreen />} />
            <Route path="*" element={<p>the list</p>} />
          </Routes>
        </MemoryRouter>,
      ),
    );
    const b = await screen.findByRole('button', { name: 'Cosign' });
    await waitFor(() => expect(b).toBeEnabled());
    await userEvent.click(b);
    expect(await screen.findByText('the list')).toBeInTheDocument();
    expect(writes(calls, /\/cosign$/)).toHaveLength(1);
    expect(screen.queryByTestId('late-allergy-check')).toBeNull();
    await act(async () => list({ entry: [fhirAllergy('al-1', 'Amoxicillin')] }));
    expect(await screen.findByTestId('late-allergy-check')).toHaveTextContent('Amoxicillin 500mg: patient is allergic to Amoxicillin');
  });
});

describe('BUG-0446 a lost reply to cosign, return or withdraw', () => {
  /** The reply is lost; `then` = what the request reads afterwards. */
  async function open(then: () => unknown, action: 'Cosign' | 'Return' | 'Withdraw' = 'Cosign', opts: { fake?: boolean } = {}) {
    let sent = false;
    const mine = action === 'Withdraw' ? { submitter: { uuid: 'u-doc', display: 'ada', provider: { uuid: 'prov-doc', display: 'Ada Okafor' } } } : {};
    if (action === 'Withdraw') {
      const s = (useSession as jest.Mock)();
      (useSession as jest.Mock).mockReturnValue({ ...s, user: { ...s.user, privileges: [...s.user.privileges, ...((BUTTON_PRIVILEGES as unknown as Record<string, Array<Array<string>>>)['order.submitForCosign']?.[0] ?? ['Submit Orders For Cosign']).map((display) => ({ display }))] } });
    }
    const calls = serve((url, init) => {
      if (init.method === 'POST') {
        sent = true;
        return lost();
      }
      return url.endsWith('/pendingorder/po-1') ? (sent ? then() : pendingRep(mine)) : undefined;
    });
    const user = opts.fake ? fakeUser() : userEvent.setup();
    render(
      own(
        <MemoryRouter initialEntries={['/cosign/po-1']}>
          <Routes>
            <Route path="/cosign/:pendingUuid" element={<PendingOrderScreen />} />
            <Route path="*" element={<p>the list</p>} />
          </Routes>
        </MemoryRouter>,
      ),
    );
    return { calls, user };
  }
  const tapCosign = async (user: ReturnType<typeof userEvent.setup>) => {
    const b = await screen.findByRole('button', { name: 'Cosign' });
    await waitFor(() => expect(b).toBeEnabled());
    await user.click(b);
  };
  const DONE = { status: 'COSIGNED', decidedBy: { uuid: 'u-doc', display: 'ada' } } as Partial<RawPendingOrder>;

  it('it is cosigned: said, one POST, and the screen moves on', async () => {
    const { calls, user } = await open(() => pendingRep(DONE));
    await tapCosign(user);
    expect(await screen.findByText('the list')).toBeInTheDocument();
    expect(said()).toContain('1 order cosigned. It is active now, under your name.');
    expect(writes(calls, /\/cosign$/)).toHaveLength(1);
  });

  it('it is still waiting: "Not cosigned yet", and a second try is possible', async () => {
    const { user } = await open(() => pendingRep());
    await tapCosign(user);
    expect(await screen.findByText(/^Not cosigned yet\. The server did not answer, and the request is still waiting\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cosign' })).toBeEnabled();
    expect(toast).not.toHaveBeenCalled();
  });

  it('it was returned meanwhile: said with its state', async () => {
    const { user } = await open(() => pendingRep({ status: 'RETURNED' }));
    await tapCosign(user);
    expect(await screen.findByText('Not done. This request was decided meanwhile. It is now: Returned.')).toBeInTheDocument();
  });

  it('the read fails too: "Not confirmed", never "Not done"', async () => {
    const { user } = await open(() => Promise.reject(refused(503)));
    await tapCosign(user);
    const alert = await screen.findByText(/^Not confirmed\. The server did not answer, so the orders may already be cosigned and active\./);
    expect(alert).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('Not done');
  });

  it('the read hangs: "Not confirmed" at the limit, not later', async () => {
    jest.useFakeTimers();
    const { user } = await open(never, 'Cosign', { fake: true });
    await flush(50);
    await user.click(screen.getByRole('button', { name: 'Cosign' }));
    await flush(READ_BACK_MS - 1000);
    expect(screen.queryByText(/^Not confirmed/)).toBeNull();
    await flush(2000);
    expect(screen.getByText(/^Not confirmed/)).toBeInTheDocument();
  });

  it.each([
    ['returned', () => pendingRep({ status: 'RETURNED', returnReason: 'Too high' }), undefined],
    ['still waiting', () => pendingRep(), /^Not returned yet\. The request is still waiting for cosign/],
    ['unknown', () => Promise.reject(refused(500)), /^Not confirmed\. The server did not answer, so the request may already be returned/],
  ])('return, %s', async (_n, then, words) => {
    const { user } = await open(then as () => unknown);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cosign' })).toBeEnabled());
    await user.click(screen.getAllByRole('button', { name: /^Return/ })[0]);
    const sheet = await screen.findByRole('dialog');
    await user.type(within(sheet).getByRole('textbox'), 'Too high');
    await user.click(within(sheet).getAllByRole('button', { name: /^Return/ }).pop()!);
    if (words) {
      expect((await screen.findAllByText(words)).length).toBeGreaterThan(0);
      expect(toast).not.toHaveBeenCalled();
    } else {
      expect(await screen.findByText('the list')).toBeInTheDocument();
      expect(said()).toContain('Returned to Nia Nurse with your reason.');
    }
  });
});

describe('BUG-0450 cosign: the next request opened while the first is being saved', () => {
  it('stays on it; the first is said with its patient', async () => {
    let answer: (v: unknown) => void = () => undefined;
    serve((url, init) => {
      if (init.method === 'POST') {
        return new Promise((ok) => (answer = ok));
      }
      return url.endsWith('/pendingorder/po-1') ? pendingRep() : url.endsWith('/pendingorder/po-2') ? pendingRep({ uuid: 'po-2' }) : undefined;
    });
    window.history.replaceState({ idx: 0 }, '', '/cosign/po-1');
    let go: ReturnType<typeof useNavigate>;
    const Nav = () => {
      go = useNavigate();
      return null;
    };
    render(
      own(
        <BrowserRouter>
          <Nav />
          <Routes>
            <Route path="/cosign/:pendingUuid" element={<PendingOrderScreen />} />
            <Route path="*" element={<p>the list</p>} />
          </Routes>
        </BrowserRouter>,
      ),
    );
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cosign' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Cosign' }));
    act(() => go('/cosign/po-2'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cosign' })).toBeEnabled()); // not "Saving…" of the first
    await act(async () => answer(pendingRep({ status: 'COSIGNED' })));
    await waitFor(() => expect(said()).toHaveLength(1));
    expect(said()[0]).toMatch(/^Zzsc Example: 1 order cosigned\./);
    expect(window.location.pathname).toBe('/cosign/po-2');
  });
});

// ------------------------------------------------------------------------------------------------- 0447 dispensing

const RX = '00000000-0000-4000-8000-0000000000a1';
const today = new Date().toISOString();
const request = { resourceType: 'MedicationRequest', id: RX, status: 'active', intent: 'order', subject: { reference: `Patient/${P}`, display: 'Zzsc Example (OpenMRS ID: TEST-445)' }, authoredOn: today, medicationReference: { reference: 'Medication/m1', display: 'Amoxicillin 500mg' }, dispenseRequest: { quantity: { value: 10, unit: 'Tablet', code: 'u-tab' }, validityPeriod: { start: today } } };
const event = (n: number) => ({ resourceType: 'MedicationDispense', id: `d-${n}`, status: 'completed', authorizingPrescription: [{ reference: `MedicationRequest/${RX}` }], quantity: { value: 5, unit: 'Tablet' }, whenHandedOver: new Date().toISOString() });

describe('BUG-0447 dispensing', () => {
  type Reads = 'normal' | 'hang' | 'fail';
  function pharmacy(post: () => unknown = () => ({ id: 'd' })) {
    const s = { reads: 'normal' as Reads, dispensed: 0, map: new Map<string, never>() };
    const calls = serve((url, init) => {
      if (init.method === 'POST' && url.endsWith('/MedicationDispense')) {
        s.dispensed += 1;
        return post();
      }
      if (url.includes('encountersWithMedicationRequests')) {
        const resources = [request, ...Array.from({ length: s.dispensed }, (_, i) => event(i))];
        return s.reads === 'hang' ? never() : s.reads === 'fail' ? Promise.reject(refused(500)) : { entry: resources.map((resource) => ({ resource })) };
      }
      return url.includes('/AllergyIntolerance') ? { entry: [fhirAllergy('al-9', 'Dust')] } : undefined;
    });
    const mount = () => render(own(<MemoryRouter initialEntries={['/dispensing']}><DispensingScreen /></MemoryRouter>, s.map));
    return { s, calls, mount };
  }
  const openRow = async () => userEvent.click(await screen.findByRole('button', { name: /^Open Amoxicillin 500mg/ }));
  const dispense = async () => {
    await openRow();
    const sheet = await screen.findByRole('dialog');
    await userEvent.click(within(sheet).getByRole('button', { name: /^Dispense/ }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Dispense' }));
  };
  const gone = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

  it.each<Reads>(['hang', 'fail'])('the reload %ss: said at once, the row stays, marked, and is not offered again, also after leaving and returning', async (mode) => {
    const { s, calls, mount } = pharmacy();
    const first = mount();
    await screen.findByRole('button', { name: /^Open Amoxicillin/ });
    s.reads = mode;
    await dispense();
    await waitFor(() => expect(said()).toContain('Dispensed. It is under Dispensed.'));
    await gone();
    expect(await screen.findByTestId('row-wait')).toHaveTextContent('Saved, updating…');
    for (const again of [false, true]) {
      if (again) {
        first.unmount();
        mount();
        expect(await screen.findByTestId('row-wait')).toBeInTheDocument();
      }
      await openRow();
      const sheet = await screen.findByRole('dialog');
      expect(within(sheet).getByTestId('row-wait-notice')).toHaveTextContent('The buttons come back when the new list has loaded.');
      expect(within(sheet).queryByRole('button', { name: /^Dispense/ })).toBeNull();
      expect(within(sheet).getByRole('button', { name: 'Try again' })).toBeEnabled();
      if (!again) {
        await userEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
        await gone();
      }
    }
    expect(writes(calls, /MedicationDispense/)).toHaveLength(1);
    // Try again with a server that answers: a second, partial dispense is possible
    s.reads = 'normal';
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Try again' }));
    await userEvent.click(await within(screen.getByRole('dialog')).findByRole('button', { name: 'Dispense again' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Dispense' }));
    await waitFor(() => expect(writes(calls, /MedicationDispense/)).toHaveLength(2));
  });

  it('normal: no mark is seen; it is under Dispensed and can be dispensed again', async () => {
    const { mount } = pharmacy();
    mount();
    await dispense();
    await gone();
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Open Amoxicillin/ })).toBeNull());
    expect(screen.queryByTestId('row-wait')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /^Dispensed/ }));
    await openRow();
    expect(await screen.findByRole('button', { name: 'Dispense again' })).toBeEnabled();
  });

  it('the reply is lost: "Not confirmed", nothing to tap until the list has answered', async () => {
    const { s, calls, mount } = pharmacy(lost);
    mount();
    await screen.findByRole('button', { name: /^Open Amoxicillin/ });
    s.reads = 'hang';
    await dispense();
    const sheet = screen.getByRole('dialog');
    expect(await within(sheet).findByTestId('row-wait-notice')).toHaveTextContent('Not confirmed. The server did not answer, so this may already be saved.');
    expect(within(sheet).queryByRole('button', { name: /^Dispense/ })).toBeNull();
    expect(sheet).not.toHaveTextContent('Your entries are kept');
    expect(toast).not.toHaveBeenCalled();
    expect(writes(calls, /MedicationDispense/)).toHaveLength(1);
  });

  it('refused by the server: said, and the same sheet can try again', async () => {
    const { mount } = pharmacy(() => Promise.reject(refused(400, 'no')));
    mount();
    await dispense();
    expect(await screen.findByText('Not saved. Your entries are kept. Try again.')).toBeInTheDocument();
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Dispense' })).toBeEnabled();
  });

  it('BUG-0448: the status after a saved dispense never answers: the sheet is free at the limit', async () => {
    jest.useFakeTimers();
    serve((_url, init) => (init.method === 'PATCH' ? never() : { id: 'd' }));
    const p = { uuid: RX, patientUuid: P, fulfillerStatus: 'ON_HOLD', quantity: { value: 1 }, dispenses: [], raw: request } as unknown as Prescription;
    let got: unknown;
    saveDispense(p, { quantity: '1', substitute: false }, {}).catch((e) => (got = e));
    await flush(SECOND_STEP_MS - 1);
    expect(got).toBeUndefined();
    await flush(2);
    expect(got).toBeInstanceOf(FulfillerStatusNotSaved);
  });
});

// ------------------------------------------------------------------------------------------------- 0447 ward

const W = '00000000-0000-4000-8000-0000000000b1';
const patientRef = { uuid: P, display: 'TEST-445 - Zzsc Example' };
const ADT = {
  admissionEncounterType: { uuid: 'adm' },
  transferWithinHospitalEncounterType: { uuid: 'xfer' },
  exitFromInpatientEncounterType: { uuid: 'dis' },
  transferRequestEncounterType: { uuid: 'treq' },
  clinicianEncounterRole: { uuid: 'role' },
  dispositions: [
    { type: 'ADMIT', conceptCode: 'CIEL:168619' },
    { type: 'TRANSFER', conceptCode: 'CIEL:167731' },
  ],
  dispositionDescriptor: { dispositionSetConcept: { uuid: 'set' }, dispositionConcept: { uuid: 'disp' }, internalTransferLocationConcept: { uuid: 'loc' }, admissionLocationConcept: { uuid: 'aloc' } },
};

describe('BUG-0447 ward', () => {
  function hospital(stays: boolean, post: () => unknown = () => ({ uuid: 'enc' })) {
    const s = { hang: false, map: new Map<string, never>(), stays, requested: !stays };
    const calls = serve((url, init) => {
      if (init.method === 'POST') {
        return post();
      }
      if (url.includes('/emrapi/inpatient/')) {
        if (s.hang) {
          return never();
        }
        return url.includes('/request')
          ? { results: s.requested ? [{ patient: patientRef, visit: { uuid: 'v-1' }, dispositionType: 'ADMIT', dispositionLocation: { uuid: W, display: 'Ward 2' }, dispositionEncounter: { uuid: 'e', encounterDatetime: '2026-12-25T08:00:00.000+0000' } }] : [] }
          : { results: s.stays ? [{ visit: { uuid: 'v-1' }, patient: patientRef, currentInpatientLocation: { uuid: W, display: 'Ward 2' }, encounterAssigningToCurrentInpatientLocation: { encounterDatetime: '2026-12-05T08:00:00.000+0000' }, currentInpatientRequest: null }] : [] };
      }
      if (url.includes('/admissionLocation?')) {
        return { results: [{ ward: { uuid: W, display: 'Ward 2' }, totalBeds: 0, occupiedBeds: 0 }, { ward: { uuid: 'w-3', display: 'Ward 3' }, totalBeds: 0, occupiedBeds: 0 }] };
      }
      return url.includes('/emrapi/configuration') ? ADT : undefined;
    });
    const mount = () =>
      render(own(<MemoryRouter initialEntries={[`/ward/${W}`]}><Routes><Route path="/ward/:wardUuid" element={<WardScreen />} /></Routes></MemoryRouter>, s.map));
    return { s, calls, mount };
  }
  const encounters = (calls: Array<Call>) => writes(calls, /\/encounter$/);
  const toRequests = async () => userEvent.click(await screen.findByRole('button', { name: /^Requests/ }));

  it('admit, the reload hangs: said and closed at once; the request stays marked, no second admission, also after returning', async () => {
    const { s, calls, mount } = hospital(false);
    const first = mount();
    await toRequests();
    await userEvent.click(await screen.findByRole('button', { name: /^Open request for/ }));
    s.hang = true;
    await userEvent.click(await screen.findByRole('button', { name: 'Admit to Ward 2' }));
    await waitFor(() => expect(said()).toContain('Zzsc Example admitted to Ward 2.'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByTestId('row-wait')).toHaveTextContent('Saved, updating…');
    first.unmount();
    mount();
    await toRequests();
    await userEvent.click(await screen.findByRole('button', { name: /^Open request for/ }));
    expect(await screen.findByTestId('row-wait-notice')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Admit to Ward 2' })).toBeNull();
    expect(encounters(calls)).toHaveLength(1);
    // the fresh list still shows a request (e.g. asked for again): it can be admitted again
    s.hang = false;
    await userEvent.click(within(screen.getByTestId('row-wait-notice')).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Admit to Ward 2' })).toBeEnabled();
  });

  it('discharge, the reload hangs: the next step opens, the old row offers no Transfer or Discharge', async () => {
    const { s, calls, mount } = hospital(true);
    mount();
    await userEvent.click(await screen.findByRole('button', { name: /^Open Zzsc Example/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Discharge' }));
    s.hang = true;
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm discharge' }));
    await waitFor(() => expect(said()).toContain('Zzsc Example discharged.'));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Zzsc Example discharged' })).getAllByRole('button', { name: 'Close' }).pop()!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.click(await screen.findByRole('button', { name: /^Open Zzsc Example/ }));
    expect(await screen.findByTestId('row-wait-notice')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Discharge' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Transfer' })).toBeNull();
    expect(encounters(calls)).toHaveLength(1);
  });

  it('BUG-0451: the reply to Discharge is lost: "Not confirmed", nothing to tap again until the list has answered', async () => {
    const { s, calls, mount } = hospital(true, lost);
    mount();
    await userEvent.click(await screen.findByRole('button', { name: /^Open Zzsc Example/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Discharge' }));
    s.hang = true;
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm discharge' }));
    const sheet = await screen.findByRole('dialog');
    await waitFor(() => expect(sheet).toHaveTextContent('Not confirmed'));
    expect(sheet).not.toHaveTextContent('Not saved. '); // ("Not saved yet" is the summary's own line)
    const again = within(sheet).queryByRole('button', { name: 'Confirm discharge' });
    if (again) {
      await userEvent.click(again); // same uuids: the server keeps one
    }
    expect(new Set(encounters(calls).map((c) => c.body?.uuid)).size).toBe(1);
    expect(toast).not.toHaveBeenCalled();
  });

  it('the chart\'s Admit sheet knows it too', async () => {
    const { s, calls } = hospital(false);
    s.requested = false;
    const sheet = () => render(own(<MemoryRouter><AdmitSheet open onClose={() => undefined} patientUuid={P} patientName="Zzsc Example" visitUuid="v-1" hasVisit stay={null} online canAdmitNow /></MemoryRouter>, s.map));
    const first = sheet();
    await userEvent.click(await screen.findByRole('radio', { name: 'Ward 2' }));
    s.hang = true;
    await userEvent.click(screen.getByTestId('admit-now'));
    await waitFor(() => expect(said()).toContain('Zzsc Example admitted to Ward 2.'));
    first.unmount();
    sheet();
    expect(await screen.findByTestId('row-wait-notice')).toHaveTextContent('Saved, updating…');
    expect(screen.getByTestId('admit-now')).toBeDisabled();
    expect(encounters(calls)).toHaveLength(2); // the request and the admission of the ONE tap
  });

  it('a row waits for a list asked for after the save, not before', () => {
    const before = writeClock();
    markRowSaved(rowKey.prescription('x'));
    expect(rowWait(rowKey.prescription('x'), before)).toBe('saved');
    expect(rowWait(rowKey.prescription('x'), undefined)).toBe('saved');
    expect(rowWait(rowKey.prescription('x'), writeClock())).toBeUndefined();
    expect(rowWait(rowKey.prescription('y'), before)).toBeUndefined();
  });
});

// ------------------------------------------------------------------------------------------------- 0448

describe('BUG-0447 queue and doses', () => {
  const NOW = new Date('2026-12-22T10:05:00Z');
  it('queue: a row whose Done or Call in is saved is not offered again; Call next names the next one', async () => {
    const entries = fixtureQueueEntries(NOW);
    const statusNames = testConfig().queueStatus;
    const view = (readAt: number) =>
      own(
        <MemoryRouter>
          <QueueView queues={tracked({ data: fixtureQueues })} entries={{ ...tracked({ data: entries }), readAt, behind: true }} selected="q-consult" onSelect={jest.fn()} statusNames={statusNames} online onCallIn={jest.fn()} onDone={jest.fn()} now={NOW} />
        </MemoryRouter>,
      );
    const before = writeClock();
    const h = render(view(before));
    act(() => {
      markRowSaved(rowKey.queueEntry('qe-4'));
      markRowSaved(rowKey.queueEntry('qe-2'));
    });
    await waitFor(() => expect(screen.getAllByTestId('row-wait')).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'Done with Ravi Sample' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Call in Meera Testcase' })).toBeDisabled();
    h.rerender(view(writeClock()));
    expect(screen.queryByTestId('row-wait')).toBeNull();
    expect(screen.getByRole('button', { name: 'Done with Ravi Sample' })).toBeEnabled();
  });

  it('a recorded dose is not offered again from the old list', async () => {
    jest.useFakeTimers({ now: NOW });
    resetMarMissingCache();
    const slot = { scheduled: '2026-12-22T10:00:00Z', windowStart: '2026-12-22T09:00:00Z', windowEnd: '2026-12-22T11:00:00Z', status: 'due_now' };
    const due = { patient: P, configured: true, warnings: [], counts: { due_now: 1 }, results: [{ order: 'o1', drug: { uuid: 'd1', display: 'Paracetamol 500 mg' }, dose: 1, kind: 'SCHEDULED', slots: [slot], records: [] }] };
    serve((url) => (url.includes('/agenticmrs/mar') ? due : undefined));
    const Due = () => <MedicinesDue patientUuid={P} visit={{ uuid: 'v1' } as never} feature={useMarFeature(P)} online />;
    render(own(<MemoryRouter><Due /></MemoryRouter>));
    await flush(50);
    expect(screen.getByRole('button', { name: 'Given: Paracetamol 500 mg' })).toBeInTheDocument();
    const key = groupDue(mapPatientDue(due)).dueNow[0].key;
    act(() => markRowSaved(rowKey.dose(key)));
    await flush(10);
    expect(screen.queryByRole('button', { name: 'Given: Paracetamol 500 mg' })).toBeNull();
    await flush(MAR_REFRESH_MS + 100); // the list asked for after the save still has it due
    expect(screen.getByRole('button', { name: 'Given: Paracetamol 500 mg' })).toBeInTheDocument();
  });
});

// ------------------------------------------------------------------------------------------------- 0448 (Finish visit)

describe('BUG-0448 Finish visit', () => {
  const entry = { uuid: 'q-1', visit: { uuid: 'v-1' }, patient: { uuid: P, person: {} }, queue: { uuid: 'q', display: 'OPD' }, status: { uuid: 's', display: 'Waiting' }, startedAt: '2026-12-25T08:00:00.000+0000' };
  async function finish(read: () => unknown, end: () => unknown = () => ({})) {
    jest.useFakeTimers();
    const onClose = jest.fn();
    let ended = false;
    serve((url, init) => (init.method !== 'GET' ? end() : url.includes('/queue-entry') && ended ? read() : undefined));
    render(
      own(
        <MemoryRouter initialEntries={[`/patient/${P}/summary`]}>
          <Routes>
            <Route path="/patient/:patientUuid/summary" element={<EndVisitSheet open onClose={onClose} visit={{ uuid: 'v-1', type: 'OPD' } as never} patientName="Zzsc Example" online onEnd={async () => void (ended = true)} />} />
          </Routes>
        </MemoryRouter>,
      ),
    );
    await flush(10);
    await act(async () => screen.getByRole('button', { name: 'Finish visit' }).click());
    await flush(10);
    expect(onClose).toHaveBeenCalledTimes(1); // whatever the queue does
    return { onClose };
  }
  const UNKNOWN = "Visit ended. The queue didn't answer, so this patient may still be in it. Check the Queue screen.";

  it('the queue never answers: closed at once, and said at the limit', async () => {
    await finish(never);
    expect(said()).toEqual([]);
    await flush(QUEUE_TIDY_MS + 10);
    expect(said()).toEqual([UNKNOWN]);
  });
  it('BUG-0450: the user is on another page by then: the patient is named', async () => {
    window.history.replaceState({}, '', '/one');
    await finish(never);
    window.history.replaceState({}, '', '/two');
    await flush(QUEUE_TIDY_MS + 10);
    expect(said()).toEqual([`Zzsc Example: ${UNKNOWN}`]);
  });
  it('the queue read fails: said', async () => {
    await finish(() => Promise.reject(refused(500)));
    expect(said()).toEqual([UNKNOWN]);
  });
  it('an entry could not be ended: said that it is still open', async () => {
    await finish(() => ({ results: [entry] }), () => Promise.reject(refused(500)));
    expect(said()).toEqual(['Visit ended. The queue entry is still open: mark it Done on the Queue screen.']);
  });
  it('slow or normal: nothing more to say', async () => {
    await finish(() => new Promise((ok) => setTimeout(() => ok({ results: [entry] }), 3000)));
    await flush(QUEUE_TIDY_MS * 2);
    expect(said()).toEqual([]);
  });
});

describe('BUG-0445 a list that hangs does not hold up the next read of it', () => {
  it('the same read asked again while the first is open goes round the browser cache; other reads are unchanged', async () => {
    const real = jest.requireActual('./utils/server-text') as typeof import('./utils/server-text');
    let first: (v: unknown) => void = () => undefined;
    fetchMock.mockReset();
    fetchMock.mockImplementationOnce(() => new Promise((ok) => (first = ok))).mockResolvedValue({ data: {} });
    const hung = real.openmrsFetch('/ws/rest/v1/x');
    await real.openmrsFetch('/ws/rest/v1/x', { priority: 'high' } as never);
    expect(fetchMock.mock.calls).toEqual([['/ws/rest/v1/x'], ['/ws/rest/v1/x', { priority: 'high', cache: 'no-store' }]]);
    await real.openmrsFetch('/ws/rest/v1/y');
    await real.openmrsFetch('/ws/rest/v1/x', { method: 'POST' });
    expect(fetchMock.mock.calls.slice(2)).toEqual([['/ws/rest/v1/y'], ['/ws/rest/v1/x', { method: 'POST' }]]);
    first({ data: {} });
    await hung;
    await real.openmrsFetch('/ws/rest/v1/x');
    expect(fetchMock.mock.calls[4]).toEqual(['/ws/rest/v1/x']);
  });
});
