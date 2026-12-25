/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0351 (allergy status never guessed), BUG-0350 (dose history up to now), BUG-0353 (inpatient orders in All
// medicines), BUG-0354 (as-needed reason kept), BUG-0355 (already active order refused). Synthetic data only.
import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { PATIENT_UUID, setOnline, testConfig, tracked } from './test-utils/fixtures';
import { ok } from './design-gallery/fixtures';
import { DoseHistorySheet, SafetyStrip as DueStrip } from './chart/medicines-due.component';
import SummaryStrip, { type SafetyStripProps } from './patient-summary/safety-strip.component';
import { AllergiesView } from './chart/allergies-problems.component';
import MedicinesScreen, { MedicinesView, type MedicinesViewProps } from './chart/medicines.component';
import { NewOrderView, type NewOrderViewProps } from './chart/order-new.component';
import { referralNoteText } from './chart/patient-instructions.component';
import { type MedicineRow, collapseRepeats, withInpatient } from './resources/medicines-history.resource';
import { type DrugItem, type OrderEntryConfig, buildBasketPayload, draftFromExisting, fetchExistingOrder, mapExistingOrder } from './resources/orders.resource';
import type { OrderItem } from './resources/chart-lists.resource';
import { isAlreadyActiveOrder } from './utils/errors';
import { useRoundFacts } from './screens/ward.component';

const fetchMock = openmrsFetch as jest.Mock;
const swr = (ui: React.ReactElement) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>;
const refuse = (status: number, error: object = {}) => ({ response: { status }, responseBody: { error } });
const NKA = 'No known allergies';

beforeEach(() => {
  setOnline(true);
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: { results: [], entry: [] } });
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u1', display: 'admin' } });
});

describe('BUG-0351 an allergy status is never guessed', () => {
  /** `status`: what GET patient?v=custom:(uuid,allergyStatus) does. */
  const serveStatus = (status: () => Promise<unknown>) =>
    fetchMock.mockImplementation((url: string) => (url.includes('allergyStatus') ? status() : Promise.resolve({ data: { results: [], entry: [] } })));
  const answer = (allergyStatus: string) => () => Promise.resolve({ data: { allergyStatus } });
  const strip = (over: object = {}) => render(swr(<DueStrip patientUuid={PATIENT_UUID} birthDate="1980-01-01" allergies={tracked({ data: [] }) as never} {...over} />));

  it('Due strip without the dose list (loading or failed): the recorded status decides', async () => {
    serveStatus(answer('Unknown'));
    const a = strip();
    expect(screen.getByText('Loading allergies…')).toBeInTheDocument();
    expect(screen.queryByText(NKA)).not.toBeInTheDocument();
    expect(await screen.findByText('Allergies not recorded. Ask the patient before you give a medicine.')).toBeInTheDocument();
    a.unmount();
    serveStatus(answer('No known allergies'));
    strip();
    expect(await screen.findByText(NKA)).toBeInTheDocument();
  });

  it('Due strip: status failed, or "See list" with an empty list = could not be checked, with Try again', async () => {
    serveStatus(() => Promise.reject(refuse(500)));
    const a = strip();
    const words = "Allergies couldn't be checked. Ask the patient before you give a medicine.";
    expect(await screen.findByText(words)).toBeInTheDocument();
    serveStatus(answer('Unknown'));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Allergies not recorded/)).toBeInTheDocument();
    a.unmount();
    serveStatus(answer('See list'));
    strip();
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.queryByText(NKA)).not.toBeInTheDocument();
  });

  it('Due strip: a recorded allergy does not wait for the status', () => {
    serveStatus(() => new Promise(() => undefined));
    strip({ allergies: tracked({ data: [{ id: 'a', allergen: 'Penicillin', reactions: [], severity: 'severe' }] }) });
    expect(screen.getByText('Allergies: Penicillin')).toBeInTheDocument();
  });

  it('summary strip: a failed status is neither "not recorded" nor "none"', async () => {
    const onRetry = jest.fn();
    const props = {
      patientUuid: PATIENT_UUID,
      chartUrl: '/chart',
      allergies: tracked({ data: [] }),
      criticalResults: tracked({ data: [] }),
      flags: tracked({ data: [] }),
      allergyStatusFailed: true,
      onRetryAllergyStatus: onRetry,
    } as unknown as SafetyStripProps;
    render(<SummaryStrip {...props} />);
    expect(screen.getByText("Allergies couldn't be checked. Ask the patient.")).toBeInTheDocument();
    expect(screen.queryByText('Allergies not recorded')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalled();
  });

  it('Allergies screen: loading and failed status are said as such', () => {
    const view = (allergyStatus: undefined | 'unknown', error?: Error) =>
      renderInApp(
        <AllergiesView
          {...({ patientUuid: PATIENT_UUID, patient: undefined, records: ok([]), can: {}, useOptions: () => ({ allergens: ok([]), reactions: ok([]) }), allergyStatus, allergyStatusRead: { error, retry: jest.fn() } } as unknown as React.ComponentProps<typeof AllergiesView>)}
        />,
      );
    const a = view(undefined);
    expect(screen.queryByText('Allergies not recorded')).not.toBeInTheDocument();
    a.unmount();
    const b = view(undefined, new Error('x'));
    expect(screen.getByText(/Couldn't check if allergies were asked about/)).toBeInTheDocument();
    b.unmount();
    view('unknown');
    expect(screen.getByText('Allergies not recorded')).toBeInTheDocument();
  });

  it('ward round facts: a failed list or status is flagged', async () => {
    const Facts = () => <p>{String(useRoundFacts(PATIENT_UUID, true).allergiesFailed)}</p>;
    serveStatus(() => Promise.reject(refuse(500)));
    const a = render(swr(<Facts />));
    expect(await screen.findByText('true')).toBeInTheDocument();
    a.unmount();
    serveStatus(answer('No known allergies'));
    render(swr(<Facts />));
    await act(async () => undefined);
    expect(screen.getByText('false')).toBeInTheDocument();
  });

  it('referral note: "no known allergies" only when recorded', () => {
    const r = { to: 'X', reason: 'Y', urgency: 'routine' as const };
    expect(referralNoteText(r, { allergies: [], allergyStatus: 'none' })).toContain('Allergies: no known allergies');
    expect(referralNoteText(r, { allergies: [], allergyStatus: 'unknown' })).toContain('Allergies: not recorded or not confirmed. Ask the patient.');
  });
});

describe('BUG-0350 dose history reaches the dose just recorded', () => {
  const item = { order: 'o1', drug: { uuid: 'd', display: 'Lisinopril 10 mg' }, kind: 'SCHEDULED', slots: [], records: [] } as never;
  const sheet = (cache: Map<string, never>) => (
    <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>
      <DoseHistorySheet item={item} patientUuid={PATIENT_UUID} onClose={jest.fn()} now={new Date(Date.now() - 30_000)} canCorrect={() => false} onCorrect={jest.fn()} />
    </SWRConfig>
  );
  const history = (records: Array<object>) => ({ data: { patient: PATIENT_UUID, configured: true, warnings: [], counts: {}, results: [{ order: 'o1', kind: 'SCHEDULED', slots: [], records }] } });
  const given = { uuid: 'r1', outcome: 'given', actual: new Date().toISOString(), by: 'Test Nurse' };

  it('the period ends after now and is not longer than 72 h', async () => {
    fetchMock.mockResolvedValue(history([given]));
    renderInApp(sheet(new Map<string, never>()));
    expect(await screen.findByText(/Given .* by Test Nurse/)).toBeInTheDocument();
    const q = new URL(fetchMock.mock.calls[0][0], 'http://x').searchParams;
    const at = (k: string) => new Date(q.get(k)!.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')).getTime();
    expect(at('to')).toBeGreaterThan(Date.now());
    expect(at('to') - at('from')).toBeLessThanOrEqual(72 * 3_600_000);
  });

  it('opened again: an earlier empty answer is not shown while the new one is on its way', async () => {
    const cache = new Map<string, never>();
    fetchMock.mockResolvedValue(history([]));
    const a = renderInApp(sheet(cache));
    expect(await screen.findByText('No doses recorded in the last 3 days.')).toBeInTheDocument();
    a.unmount();
    await new Promise((r) => setTimeout(r, 5));
    let reply: (v: unknown) => void = () => undefined;
    fetchMock.mockReturnValue(new Promise((r) => (reply = r)));
    renderInApp(sheet(cache));
    expect(screen.queryByText('No doses recorded in the last 3 days.')).not.toBeInTheDocument();
    await act(async () => reply(history([given])));
    expect(await screen.findByText(/by Test Nurse/)).toBeInTheDocument();
  });
});

describe('BUG-0353 All medicines lists inpatient orders', () => {
  const med = (uuid: string, over: Partial<MedicineRow> = {}): MedicineRow => ({ uuid, name: `Med ${uuid}`, past: false, activated: '2026-12-20T08:00:00Z', ...over }) as MedicineRow;
  const none = 'No medicines ordered for this patient.';
  const view = (over: Partial<MedicinesViewProps>) => {
    const fns = { onRenew: jest.fn(), onChangeDose: jest.fn(), onStop: jest.fn(), onOrderAgain: jest.fn() };
    renderInApp(<MedicinesView {...({ patientUuid: PATIENT_UUID, medicines: ok([]), ...fns, ...over } as unknown as MedicinesViewProps)} />);
  };

  it('listed and marked, without Renew, Change dose, Stop or Order again; own orders keep theirs', () => {
    view({ medicines: ok([med('out')]) as never, inpatient: ok([med('in'), med('old', { past: true, ended: '2026-12-01T00:00:00Z' })]) as never });
    expect(screen.queryByText(none)).not.toBeInTheDocument();
    expect(screen.getByText('Med in')).toBeInTheDocument();
    expect(screen.getAllByText('Inpatient order')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Renew Med out' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Med (in|old)/ })).not.toBeInTheDocument();
    expect(screen.getByText("Inpatient orders are shown to read. They can't be renewed, changed or stopped here.")).toBeInTheDocument();
  });

  it('"none ordered" only when both reads came back empty', async () => {
    view({ inpatient: ok([]) as never });
    expect(screen.getByText(none)).toBeInTheDocument();
  });
  it('inpatient read loading: no "none ordered" yet', () => {
    view({ inpatient: { isLoading: true, retry: jest.fn() } as never });
    expect(screen.queryByText(none)).not.toBeInTheDocument();
  });
  it('inpatient read failed: says what may be missing, with Try again', async () => {
    const retry = jest.fn();
    view({ inpatient: { error: new Error('x'), isLoading: false, retry } as never });
    expect(screen.queryByText(none)).not.toBeInTheDocument();
    expect(screen.getByText(/Inpatient orders didn't load, so medicines may be missing here/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(retry).toHaveBeenCalled();
  });

  it('the screen reads both care settings; order kept, repeats not merged across them', async () => {
    renderInApp(swr(<MedicinesScreen patientUuid={PATIENT_UUID} />), `/patient/${PATIENT_UUID}/medicines`);
    const cfg = testConfig().orders;
    await waitFor(() => {
      const urls = fetchMock.mock.calls.map((c) => String(c[0]));
      expect(urls.some((u) => u.includes(`careSetting=${cfg.careSettingUuid}`) && u.includes('status=any'))).toBe(true);
      expect(urls.some((u) => u.includes(`careSetting=${cfg.inpatientCareSettingUuid}`))).toBe(true);
    });
    const past = { past: true, name: 'A' };
    expect(collapseRepeats(withInpatient([med('1', past)], [med('2', past)]), () => '')).toHaveLength(2);
  });
});

const DRUG_TYPE = 'ot-drug';
const raw = {
  uuid: 'o-pcm',
  type: 'drugorder',
  concept: { uuid: 'c-pcm', display: 'Paracetamol' },
  drug: { uuid: 'dr-pcm', display: 'Paracetamol 500 mg' },
  dose: 1,
  doseUnits: { uuid: 'u-tab', display: 'Tablet' },
  route: { uuid: 'r-oral', display: 'Oral' },
  frequency: { uuid: 'f-od', display: 'Once daily' },
  duration: 3,
  durationUnits: { uuid: 'd-days', display: 'Days' },
  quantity: 3,
  quantityUnits: { uuid: 'u-tab', display: 'Tablet' },
  asNeeded: true,
  asNeededCondition: 'pain',
  dateActivated: '2026-12-20T08:00:00.000+0000',
  dateStopped: null,
  autoExpireDate: '2099-01-01T00:00:00.000+0000',
};
const pcm = mapExistingOrder(raw as never);
const orderConfig: OrderEntryConfig = {
  doseUnits: [raw.doseUnits],
  routes: [raw.route],
  frequencies: [raw.frequency],
  durationUnits: [raw.durationUnits],
  dispensingUnits: [raw.quantityUnits],
};
const active = [{ uuid: 'o-pcm', type: 'Drug Order', name: 'Paracetamol', orderTypeUuid: DRUG_TYPE, conceptUuid: 'c-pcm', activated: '2026-12-20T08:00:00Z' }] as Array<OrderItem>;
function form(over: Partial<NewOrderViewProps> = {}) {
  const onSign = jest.fn((_o: unknown) => Promise.resolve());
  renderInApp(
    <NewOrderView
      patientUuid={PATIENT_UUID}
      patient={{ name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1980-01-01', identifier: [] }}
      visit={ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-20T08:00:00Z' })}
      allergies={ok([])}
      online
      providerUuid="pr1"
      orderConfig={ok(orderConfig)}
      labTests={ok([])}
      useDrugs={() => ok<Array<DrugItem>>([])}
      onSign={onSign}
      drugOrderTypeUuid={DRUG_TYPE}
      {...over}
    />,
    `/patient/${PATIENT_UUID}/orders/new`,
  );
  return onSign;
}

describe('BUG-0354 the as-needed reason is carried over', () => {
  const ctx = { patientUuid: PATIENT_UUID, visitUuid: 'v1', providerUuid: 'pr1', locationUuid: 'l1', cfg: testConfig().orders };
  const payload = (r: object, mode: 'renew' | 'change' | 'again') => buildBasketPayload(ctx, [draftFromExisting(mapExistingOrder({ ...raw, ...r } as never), mode)!], {}).orders[0];

  it('payload: exactly what the order holds, only on an as-needed order', () => {
    for (const mode of ['renew', 'change', 'again'] as const) {
      expect(payload({}, mode)).toMatchObject({ asNeeded: true, asNeededCondition: 'pain' });
    }
    expect(payload({ asNeededCondition: null }, 'renew')).not.toHaveProperty('asNeededCondition');
    expect(payload({ asNeeded: false }, 'renew')).not.toHaveProperty('asNeededCondition');
  });

  it('shown on Review and signed; still there after Edit', async () => {
    const onSign = form({ prefill: { mode: 'renew', order: ok(pcm) } });
    expect(await screen.findByText('As needed for')).toBeInTheDocument();
    expect(screen.getByText('pain')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Paracetamol 500 mg' }));
    expect(screen.getByText('As needed for: pain')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Review order' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sign order' }));
    expect((onSign.mock.calls[0][0] as Array<unknown>)[0]).toMatchObject({ asNeeded: true, asNeededCondition: 'pain' });
  });

  it('as needed switched off: the reason goes with it', async () => {
    const onSign = form({ prefill: { mode: 'change', order: ok(pcm) } });
    await userEvent.click(await screen.findByRole('switch', { name: 'As needed (PRN)' }));
    expect(screen.queryByText('As needed for: pain')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Review order' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sign order' }));
    expect((onSign.mock.calls[0][0] as Array<unknown>)[0]).not.toHaveProperty('asNeededCondition');
  });

  it('read: the reason comes with the second GET; if that fails, the renewal does not go on without it', async () => {
    const { asNeededCondition: _c, ...full } = raw;
    fetchMock.mockImplementation((url: string) => Promise.resolve({ data: url.includes('custom:(') ? { asNeededCondition: 'pain' } : full }));
    expect((await fetchExistingOrder('/ws/rest/v1/order/o-pcm?v=full')).data).toMatchObject({ asNeededCondition: 'pain' });
    fetchMock.mockImplementation((url: string) => (url.includes('custom:(') ? Promise.reject(new Error('x')) : Promise.resolve({ data: full })));
    await expect(fetchExistingOrder('/ws/rest/v1/order/o-pcm?v=full')).rejects.toThrow('x');
    fetchMock.mockImplementation((url: string) => (url.includes('custom:(') ? Promise.reject(new Error('x')) : Promise.resolve({ data: { ...full, asNeeded: false } })));
    expect((await fetchExistingOrder('/ws/rest/v1/order/o-pcm?v=full')).data).toMatchObject({ uuid: 'o-pcm' });
  });
});

describe('BUG-0355 a medicine the patient already has', () => {
  const live = refuse(500, { message: '[Order.cannot.have.more.than.one]', code: 'org.openmrs.api.impl.OrderServiceImpl:1', detail: 'org.openmrs.api.AmbiguousOrderException: Order.cannot.have.more.than.one' });

  it('recognised at 500 and 400, by message or detail; other 500s are not', () => {
    expect(isAlreadyActiveOrder(live)).toBe(true);
    expect(isAlreadyActiveOrder(refuse(400, { message: 'Order.cannot.have.more.than.one' }))).toBe(true);
    expect(isAlreadyActiveOrder(refuse(500, { message: 'x', detail: 'org.openmrs.api.AmbiguousOrderException' }))).toBe(true);
    expect(isAlreadyActiveOrder(refuse(500, { message: 'Lock wait timeout' }))).toBe(false);
    expect(isAlreadyActiveOrder(new Error('offline'))).toBe(false);
  });

  it('names the medicine, offers Renew / Change dose, no retry words and no way round', async () => {
    const onOpenExisting = jest.fn();
    form({ prefill: { mode: 'again', order: ok(pcm) }, activeOrders: active, onOpenExisting, onSign: jest.fn(() => Promise.reject(live)) });
    await userEvent.click(await screen.findByRole('button', { name: 'Sign order' }));
    const words = await screen.findByText(
      "Order not signed. Paracetamol 500 mg is already an active order for this patient, so it can't be ordered again. Renew it or change its dose instead.",
    );
    expect(screen.queryByText(/did not respond/)).not.toBeInTheDocument();
    const alert = words.closest('[role="alert"], [role="status"]') as HTMLElement;
    expect(within(alert).getAllByRole('button').map((b) => b.textContent)).toEqual(['Renew', 'Change dose']);
    await userEvent.click(within(alert).getByRole('button', { name: 'Renew' }));
    expect(onOpenExisting).toHaveBeenCalledWith('renew', 'o-pcm');
  });

  it('active order not known to the phone: the general words, no buttons', async () => {
    form({ prefill: { mode: 'again', order: ok(pcm) }, activeOrders: [], onOpenExisting: jest.fn(), onSign: jest.fn(() => Promise.reject(live)) });
    await userEvent.click(await screen.findByRole('button', { name: 'Sign order' }));
    expect(await screen.findByText(/The patient already has an active order for this/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Renew' })).not.toBeInTheDocument();
  });
});
