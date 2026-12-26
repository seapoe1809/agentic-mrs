/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
/**
 * TASK-0052 / ADR 0014 phase 1: duplicate-safe retries on the wired screens (vitals, order sign, allergy, register,
 * start visit). A fake server keeps records by uuid and answers like the dev stack did live: a same-uuid create is a
 * duplicate-key 500 (allergy: duplicateAllergen 400, visit: overlap 400). "Lost reply" = the server commits, the phone
 * sees a network error. Each test ends with ONE record and every POST carried the same uuid. Synthetic data only.
 */
import React, { useState } from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { testConfig } from './test-utils/fixtures';
import { UUID_V4 } from './utils/client-uuid';
import { showToast } from './kit/overlays.component';
import VitalsScreen from './screens/vitals.component';
import RegisterScreen from './screens/register.component';
import { AllergiesScreen } from './chart/allergies-problems.component';
import { StartVisitSheet, useVisitStart } from './components/visit-sheets.component';
import NewOrderScreen from './chart/order-new.component';
import { buildBasketPayload } from './resources/orders.resource';
import { buildVitalsPayload } from './resources/vitals.resource';
import { buildRestCodedCondition } from './resources/conditions.resource';
import { buildAddToQueuePayload } from './resources/queue.resource';

// BUG-0451: a lost reply whose read-back fails too is "not confirmed", never "not saved"
const NOT_CONFIRMED = 'The server did not answer, so this may already be saved. Your entries are kept. Tap the button again: it checks first and never saves twice.';

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));
const revalidateSpy = jest.fn(async () => undefined);
jest.mock('./resources/revalidate', () => ({ ...jest.requireActual('./resources/revalidate'), useRevalidatePatient: () => revalidateSpy }));

const P = '00000000-0000-4000-8000-0000000000c1';
const fetchMock = openmrsFetch as jest.Mock;
const toast = showToast as jest.Mock;

type Mode = 'ok' | 'lose-reply' | 'drop';
interface Rec {
  uuid: string;
  patient?: string;
  identifiers?: Array<{ identifier: string }>;
  body: Record<string, unknown>;
}

/** The fake server: records by uuid, a queue of POST and read behaviours, every create POST logged. */
function fakeServer(gets: (url: string) => unknown = () => undefined) {
  const records = new Map<string, Rec>();
  const posts: Array<{ url: string; body: Record<string, unknown> }> = [];
  const postModes: Array<Mode> = [];
  const readModes: Array<'ok' | 'network'> = [];
  let ids = 0;
  const net = () => Promise.reject(new TypeError('Failed to fetch'));
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
    const method = init?.method ?? 'GET';
    if (method === 'POST' && url.includes('/idgen/identifiersource/')) {
      ids += 1;
      return { data: { identifier: `TEST-${ids}` } };
    }
    const create = /\/(encounter|visit|patient|condition)$|\/patient\/[^/]+\/allergy$/.exec(url.split('?')[0]);
    if (method === 'POST' && create) {
      const body = (init?.body ?? {}) as Record<string, unknown>;
      posts.push({ url, body });
      const uuid = body.uuid as string;
      if (uuid && records.has(uuid)) {
        if (url.endsWith('/allergy')) {
          return Promise.reject({ response: { status: 400 }, responseBody: { error: { message: '[allergyapi.message.duplicateAllergen]' } } });
        }
        if (url.endsWith('/visit')) {
          return Promise.reject({ response: { status: 400 }, responseBody: { error: { globalErrors: [{ code: 'Visit.visitCannotOverlapAnotherVisitOfTheSamePatient' }] } } });
        }
        return Promise.reject({
          response: { status: 500 },
          responseBody: { error: { message: `Duplicate entry '${uuid}' for key 'uuid'`, detail: 'java.sql.SQLIntegrityConstraintViolationException\n\tat org.hibernate.X.y(X.java:1)' } },
        });
      }
      const mode = postModes.shift() ?? 'ok';
      if (mode === 'drop') {
        return net();
      }
      const owner = url.endsWith('/allergy') ? url.split('/patient/')[1].split('/')[0] : url.endsWith('/patient') ? uuid : (body.patient as string);
      const rec: Rec = {
        uuid: uuid ?? `srv-${records.size + 1}`,
        patient: owner,
        body,
        ...(url.endsWith('/patient') ? { identifiers: (body.identifiers as Array<{ identifier: string }>).map((i) => ({ identifier: i.identifier })) } : {}),
      };
      records.set(rec.uuid, rec);
      return mode === 'lose-reply' ? net() : { data: { uuid: rec.uuid } };
    }
    const read = /\/(?:encounter|visit|condition|patient\/[^/]+\/allergy|patient)\/([0-9a-f-]{36})\?v=custom:\(uuid,voided/.exec(url);
    if (method === 'GET' && read) {
      if ((readModes.shift() ?? 'ok') === 'network') {
        return net();
      }
      const rec = records.get(read[1]);
      if (!rec) {
        return Promise.reject({ response: { status: 404 }, responseBody: { error: { message: "Object with given uuid doesn't exist" } } });
      }
      return { data: { uuid: rec.uuid, voided: false, patient: { uuid: rec.patient }, ...(rec.identifiers ? { identifiers: rec.identifiers } : {}) } };
    }
    const own = gets(url);
    if (own !== undefined) {
      return { data: own };
    }
    return { data: { results: [], entry: [] } };
  });
  return { records, posts, postModes, readModes };
}

const config = testConfig();
beforeEach(() => {
  toast.mockClear();
  revalidateSpy.mockClear();
  (useConfig as jest.Mock).mockReturnValue(config);
  (useSession as jest.Mock).mockReturnValue({
    authenticated: true,
    user: { display: 'admin', roles: [] },
    sessionLocation: { uuid: 'loc-1', display: 'Test ward' },
    currentProvider: { uuid: 'prov-1' },
  });
  (usePatient as jest.Mock).mockReturnValue({ patient: { id: P, name: [{ given: ['Test'], family: 'Retry' }], gender: 'female', birthDate: '1990-01-01' }, isLoading: false });
});

const visitList = (url: string) =>
  url.includes('/visit?patient=') ? { results: [{ uuid: 'v-1', visitType: { display: 'OPD' }, startDatetime: '2026-12-16T08:00:00.000+0000' }] } : undefined;
const sameUuidOnEveryPost = (posts: Array<{ body: Record<string, unknown> }>) => {
  const all = posts.map((p) => p.body.uuid);
  expect(all[0]).toMatch(UUID_V4);
  expect(new Set(all).size).toBe(1);
};

describe('TASK-0052 vitals', () => {
  it('lost reply, the read-back cannot run, Try again: same uuids (encounter and obs), one encounter, "reached the server the first time"', async () => {
    const s = fakeServer(visitList);
    s.postModes.push('lose-reply');
    s.readModes.push('network');
    renderInApp(<VitalsScreen patientUuid={P} />, `/patient/${P}/vitals`);
    await userEvent.type(await screen.findByLabelText(/^Pulse/), '72');
    const save = () => userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save vitals' })).toBeEnabled());
    await save();
    expect(await screen.findByText(NOT_CONFIRMED)).toBeInTheDocument();
    expect(s.posts).toHaveLength(1);
    await save();
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved. It reached the server the first time.'));
    expect(s.posts).toHaveLength(2);
    sameUuidOnEveryPost(s.posts);
    const obs = s.posts.map((p) => (p.body.obs as Array<{ uuid: string }>).map((o) => o.uuid));
    expect(obs[0][0]).toMatch(UUID_V4);
    expect(obs[1]).toEqual(obs[0]);
    expect(s.records.size).toBe(1);
    // SEC-1242: the duplicate-key text never reached the screen
    expect(screen.queryByText(/Duplicate entry|SQLIntegrity/)).toBeNull();
  });

  it('lost reply, the read-back finds it: no second POST at all', async () => {
    const s = fakeServer(visitList);
    s.postModes.push('lose-reply');
    renderInApp(<VitalsScreen patientUuid={P} />, `/patient/${P}/vitals`);
    await userEvent.type(await screen.findByLabelText(/^Pulse/), '72');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save vitals' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved. It reached the server the first time.'));
    expect(s.posts).toHaveLength(1);
    expect(s.records.size).toBe(1);
  });

  it('edited after the lost try: says only the first version was saved, opens the saved readings', async () => {
    const s = fakeServer(visitList);
    s.postModes.push('lose-reply');
    s.readModes.push('network');
    renderInApp(<VitalsScreen patientUuid={P} />, `/patient/${P}/vitals`);
    const pulse = await screen.findByLabelText(/^Pulse/);
    await userEvent.type(pulse, '72');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save vitals' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    await screen.findByText(NOT_CONFIRMED);
    await userEvent.clear(pulse);
    await userEvent.type(pulse, '74');
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith('The first version was saved. Your later changes were not saved. Check it and add the changes if needed.', 'warning', 8000),
    );
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${P}/vitals/history`));
    expect(s.records.size).toBe(1);
    expect((s.records.values().next().value!.body.obs as Array<{ value: number }>)[0].value).toBe(72);
  });

  it('never reached the server (404): Try again sends the same uuid and saves once', async () => {
    const s = fakeServer(visitList);
    s.postModes.push('drop');
    renderInApp(<VitalsScreen patientUuid={P} />, `/patient/${P}/vitals`);
    await userEvent.type(await screen.findByLabelText(/^Pulse/), '72');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save vitals' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    await screen.findByText(/Vitals not saved/);
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Vitals saved.'));
    sameUuidOnEveryPost(s.posts);
    expect(s.records.size).toBe(1);
  });
});

describe('TASK-0052 start visit', () => {
  function Harness() {
    const v = useVisitStart(P);
    const [open, setOpen] = useState(true);
    return open ? (
      <StartVisitSheet open onClose={() => setOpen(false)} visitTypes={v.visitTypes} defaultVisitTypeUuid="vt-1" locationName={v.locationName} online onStart={v.onStart} />
    ) : (
      <p>closed</p>
    );
  }

  it('lost reply + no read-back, Try again: overlap 400 is recognised as ours by uuid, one visit', async () => {
    const s = fakeServer((url) => (url.includes('/visittype') ? { results: [{ uuid: 'vt-1', display: 'OPD' }] } : undefined));
    s.postModes.push('lose-reply');
    s.readModes.push('network');
    renderInApp(<Harness />);
    const start = await screen.findByRole('button', { name: 'Start visit' });
    await waitFor(() => expect(start).toBeEnabled());
    await userEvent.click(start);
    expect(await screen.findByText(NOT_CONFIRMED)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Start visit' }));
    await screen.findByText('closed');
    expect(toast).toHaveBeenCalledWith('Saved. It reached the server the first time.');
    sameUuidOnEveryPost(s.posts);
    expect(s.records.size).toBe(1);
  });
});

describe('TASK-0052 register patient', () => {
  const auto = (url: string) =>
    url.includes('/idgen/autogenerationoption')
      ? { results: [{ identifierType: { uuid: config.registration.identifierTypeUuid }, automaticGenerationEnabled: true, source: { uuid: 'src-1' } }] }
      : undefined;

  it('lost reply + no read-back, Try again: same patient uuid AND the same reserved ID (idgen asked once), one patient', async () => {
    const s = fakeServer(auto);
    s.postModes.push('lose-reply');
    s.readModes.push('network');
    renderInApp(<RegisterScreen />, '/patients/register');
    await userEvent.type(await screen.findByLabelText('First name'), 'Test');
    await userEvent.type(screen.getByLabelText('Family name'), 'Retry');
    await userEvent.click(screen.getByRole('radio', { name: 'Female' }));
    await userEvent.type(screen.getByLabelText('Date of birth'), '1990-01-01');
    const register = screen.getByRole('button', { name: 'Register patient' });
    await waitFor(() => expect(register).toBeEnabled());
    await userEvent.click(register);
    expect(await screen.findByText(NOT_CONFIRMED)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Register patient' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved. It reached the server the first time. ID TEST-1'));
    const idgenCalls = fetchMock.mock.calls.filter(([u, i]) => String(u).includes('/idgen/identifiersource/') && i?.method === 'POST');
    expect(idgenCalls).toHaveLength(1);
    sameUuidOnEveryPost(s.posts);
    expect(s.posts.every((p) => (p.body.person as { uuid: string }).uuid === p.body.uuid)).toBe(true);
    expect(s.posts.map((p) => (p.body.identifiers as Array<{ identifier: string }>)[0].identifier)).toEqual(['TEST-1', 'TEST-1']);
    expect(s.records.size).toBe(1);
    const uuid = s.posts[0].body.uuid as string;
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${uuid}/summary`));
  });
});

describe('TASK-0052 allergy', () => {
  const sets = config.summaryEditing.allergenConceptSets;
  const gets = (url: string) => {
    if (sets.DRUG && url.includes(`/concept/${sets.DRUG}`)) {
      return { uuid: sets.DRUG, setMembers: [{ uuid: 'c-pen', display: 'Test-penicillin' }] };
    }
    if (url.includes('/concept/')) {
      return { setMembers: [] };
    }
    return visitList(url);
  };

  it('lost reply + no read-back, Try again: duplicate-allergen 400 is recognised as ours by uuid, one allergy', async () => {
    const s = fakeServer(gets);
    s.postModes.push('lose-reply');
    s.readModes.push('network');
    renderInApp(<AllergiesScreen patientUuid={P} />, `/patient/${P}/allergies`);
    await userEvent.click(await screen.findByRole('button', { name: /Add allergy/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(await within(dialog).findByLabelText('Search allergens'), 'pen');
    await userEvent.click(await within(dialog).findByText('Test-penicillin'));
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Severe' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(within(dialog).queryByText(/Duplicate entry|SQLIntegrity/)).toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved. It reached the server the first time.'));
    sameUuidOnEveryPost(s.posts);
    expect(s.records.size).toBe(1);
  });
});

describe('TASK-0052 order sign', () => {
  const setUuid = config.orders.labOrderablesConceptSetUuid;
  const gets = (url: string) => {
    if (setUuid && url.includes(`/concept/${setUuid}`)) {
      return { uuid: setUuid, setMembers: [{ uuid: 't-k', display: 'Test-serum potassium', conceptClass: { display: 'Test' } }] };
    }
    return visitList(url);
  };

  it('lost reply + no read-back, Sign again: same encounter and order uuids, ONE active order', async () => {
    const s = fakeServer(gets);
    s.postModes.push('lose-reply');
    s.readModes.push('network');
    renderInApp(<NewOrderScreen patientUuid={P} />, `/patient/${P}/orders/new`);
    await userEvent.type(await screen.findByLabelText('Search tests'), 'potass');
    await userEvent.click(await screen.findByRole('radio', { name: /Test-serum potassium/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Review order' }));
    const sign = await screen.findByRole('button', { name: 'Sign order' });
    await waitFor(() => expect(sign).toBeEnabled());
    await userEvent.click(sign);
    expect(await screen.findByText('Not confirmed. The server did not answer, so the order may already be signed. Your entries are kept. Tap Sign again: it checks first and never orders twice.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sign order' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Saved. It reached the server the first time.'));
    sameUuidOnEveryPost(s.posts);
    const lines = s.posts.map((p) => (p.body.orders as Array<{ uuid: string }>).map((o) => o.uuid));
    expect(lines[0][0]).toMatch(UUID_V4);
    expect(lines[1]).toEqual(lines[0]);
    expect(s.records.size).toBe(1);
  });
});

describe('TASK-0052 resource builders carry the client uuids', () => {
  const cfg = { ...config.orders, encounterTypeUuid: 'et', encounterRoleUuid: 'er', careSettingUuid: 'cs' };
  const ctx = { patientUuid: P, visitUuid: 'v-1', providerUuid: 'prov-1', cfg };
  const lab = { kind: 'lab' as const, test: { uuid: 't-1', display: 'Test-CBC' }, urgency: 'ROUTINE' as const };

  it('order basket: encounter uuid + one uuid per line; without uuids the body is unchanged', () => {
    const plain = buildBasketPayload(ctx, [lab, lab], {});
    expect(plain).not.toHaveProperty('uuid');
    expect(plain.orders.every((o) => !('uuid' in o))).toBe(true);
    const withIds = buildBasketPayload({ ...ctx, uuid: 'e-1', orderUuids: ['o-1', 'o-2'] }, [lab, lab], {});
    expect(withIds.uuid).toBe('e-1');
    expect(withIds.orders.map((o) => o.uuid)).toEqual(['o-1', 'o-2']);
    expect({ ...withIds, uuid: undefined, orders: withIds.orders.map(({ uuid: _u, ...o }) => o) }).toEqual({ ...plain, uuid: undefined });
  });

  it('vitals: encounter uuid and a stable uuid per obs and group member', () => {
    const ids = new Map<string, string>();
    const uuidFor = (k: string) => ids.get(k) ?? (ids.set(k, `u${ids.size}`), ids.get(k)!);
    const args = {
      patientUuid: P,
      encounterTypeUuid: 'et',
      visitUuid: 'v-1',
      values: { pulse: 72 },
      concepts: config.vitals,
      extraObs: [{ concept: 'g', groupMembers: [{ concept: 'm', value: 1 }] }],
      uuid: 'e-1',
      obsUuid: uuidFor,
    };
    const a = buildVitalsPayload(args);
    const b = buildVitalsPayload(args);
    expect(a.uuid).toBe('e-1');
    expect(a).toEqual(b);
    expect(a.obs.map((o) => o.uuid)).toEqual(['u0', 'u1']);
    expect((a.obs[1] as unknown as { groupMembers: Array<{ uuid: string }> }).groupMembers[0].uuid).toBe('u2');
  });

  it('coded problem goes to REST with its uuid; queue add carries both uuids', () => {
    expect(buildRestCodedCondition(P, { concept: { uuid: 'c', display: 'x' }, status: 'active', uuid: 'k-1' })).toMatchObject({ uuid: 'k-1', condition: { coded: 'c' } });
    const q = buildAddToQueuePayload({ visitUuid: 'v', patientUuid: P, queueUuid: 'q', statusUuid: 's', priorityUuid: 'p', uuid: 'vq-1', entryUuid: 'qe-1' });
    expect(q).toMatchObject({ uuid: 'vq-1', queueEntry: { uuid: 'qe-1' } });
  });
});
