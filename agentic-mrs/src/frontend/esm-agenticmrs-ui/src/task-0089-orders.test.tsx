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
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { NewOrderView, type NewOrderViewProps } from './chart/order-new.component';
import { AllergyChip, AllergyNotice } from './components/allergy-state.component';
import { DoseCheckNotice } from './components/dose-check.component';
import type { SupervisorFeature } from './components/supervisor.component';
import { CosignInboxView, PendingOrderView } from './screens/cosign.component';
import { PatientPendingOrders, PendingRow, ReturnedAlert, SentForCosignSection } from './screens/cosign-lists.component';
import { KB_ORDER_DEFAULTS, doseNotice, normaliseOrderDefaults } from './resources/order-defaults';
import { type DrugItem, type OrderEntryConfig, basketLine, dosingLine, formatAmount } from './resources/orders.resource';
import { strengthText } from './resources/med-label.resource';
import type { AllergyItem } from './resources/patient-summary.resource';
import type { TrackedResult } from './resources/use-tracked-swr';
import { type PendingList, type RawPendingOrder, mapPendingOrder, requestMix } from './resources/pending-order.resource';
import type { OrderingStatus } from './resources/ordering-status.resource';
import { showToast } from './kit/overlays.component';
import { testConfig, tracked } from './test-utils/fixtures';
import { renderInApp } from './test-utils/render';

// TASK-0089 lane A: H1 H2 H5 H8 H16 H18 H21, BUG-0406 and the large-count dose notice. Synthetic data only.

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));
const toast = showToast as jest.Mock;
const fetchMock = openmrsFetch as jest.Mock;
const P = '00000000-0000-4000-8000-000000000089';
const PATIENT = { name: [{ given: ['Zzsc'], family: 'Example' }], gender: 'female', birthDate: '1990-01-01', identifier: [{ value: 'TEST-89', use: 'official' }] };

/** What GET /patient/{uuid}?v=custom:(uuid,allergyStatus) answers. */
let allergyStatus: () => Promise<unknown>;
beforeEach(() => {
  toast.mockReset();
  allergyStatus = async () => ({ data: { allergyStatus: 'No known allergies' } });
  fetchMock.mockReset();
  fetchMock.mockImplementation((url: string) => (String(url).includes('allergyStatus') ? allergyStatus() : Promise.resolve({ data: { results: [] } })));
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u-doc', display: 'doctor' }, currentProvider: { uuid: 'prov-doc' } });
});
const fresh = (ui: React.ReactElement) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>;

const allergy = (allergen: string, severity: AllergyItem['severity'] = 'moderate', highCriticality = false): AllergyItem => ({ id: allergen, allergen, severity, highCriticality, reactions: [] });
type Allergies = TrackedResult<Array<AllergyItem>>;
const refused = (status: number) => Object.assign(new Error(String(status)), { response: { status } });

// ------------------------------------------------------------------------------------------------- fixtures

const ciel = (code: string) => `${code}${'A'.repeat(36 - code.length)}`;
const [TAB, CAP, MG, ML, ORAL, DAYS] = ['1513', '1608', '161553', '162263', '160240', '1072'].map(ciel);
const cfg: OrderEntryConfig = {
  doseUnits: [
    { uuid: MG, display: 'Milligram' },
    { uuid: TAB, display: 'Tablet' },
    { uuid: CAP, display: 'Capsule' },
    { uuid: ML, display: 'Milliliter' },
    { uuid: 'u-puff', display: 'Puff' },
    { uuid: 'u-supp', display: 'Suppository' },
  ],
  routes: [{ uuid: ORAL, display: 'Oral' }],
  frequencies: [{ uuid: 'f-tds', display: 'Thrice daily' }],
  durationUnits: [{ uuid: DAYS, display: 'Days' }],
  dispensingUnits: [{ uuid: TAB, display: 'Tablet' }],
};
const amox: DrugItem = { uuid: 'dr-amox', display: 'Amoxicillin 500mg', strength: '500mg', form: 'Tablet', formUuid: TAB, conceptUuid: 'c-amox', generic: 'Amoxicillin' };
const drugLine = (dose: number) => ({
  id: 'b1',
  draft: {
    kind: 'drug' as const,
    drug: amox,
    dose,
    doseUnits: cfg.doseUnits[1],
    route: cfg.routes[0],
    frequency: cfg.frequencies[0],
    duration: 5,
    durationUnits: cfg.durationUnits[0],
    quantity: 15,
    quantityUnits: cfg.dispensingUnits[0],
    asNeeded: false,
  },
});
const cbc = { id: 'b2', draft: { kind: 'lab' as const, test: { uuid: 'c-cbc', display: 'Complete blood count' }, urgency: 'ROUTINE' as const, instructions: '' } };

function newOrder(over: Partial<NewOrderViewProps> = {}) {
  const onSign = jest.fn((_o: unknown) => Promise.resolve());
  const view = renderInApp(
    fresh(
      <NewOrderView
        patientUuid={P}
        patient={PATIENT}
        visit={tracked({ data: { uuid: 'v-1', type: 'OPD visit' } })}
        allergies={tracked({ data: [] })}
        online
        providerUuid="prov-doc"
        orderConfig={tracked({ data: cfg })}
        labTests={tracked({ data: [{ uuid: 'c-cbc', display: 'Complete blood count', panel: false }] })}
        useDrugs={(q) => tracked({ data: q.trim().length < 2 ? [] : [amox] })}
        orderDefaults={KB_ORDER_DEFAULTS}
        onSign={onSign}
        {...over}
      />,
    ),
    `/patient/${P}/orders/new`,
  );
  return { onSign, view };
}

const NEW = { type: 'testorder', action: 'NEW', name: 'Complete blood count', detail: 'Routine' };
const STOP = { type: 'drugorder', action: 'DISCONTINUE', name: 'Omeprazole Co 20mg', previousOrder: 'o-1', reason: 'Not needed', stops: 'Omeprazole Co 20mg ORD-1' };
const raw = (lines: Array<Record<string, unknown>>, over: Partial<RawPendingOrder> = {}): RawPendingOrder =>
  ({
    uuid: 'po-1',
    status: 'PENDING',
    patient: { uuid: P, display: 'TEST-89 - Zzsc Example' },
    submitter: { uuid: 'u-nurse', display: 'nia', provider: { uuid: 'prov-nurse', display: 'Nia Nurse' } },
    cosigner: { uuid: 'prov-doc', display: 'Ada Okafor' },
    dateSubmitted: '2026-12-25T03:00:00.000+0000',
    basket: { orders: [] },
    lines,
    events: [],
    ...over,
  }) as unknown as RawPendingOrder;
const row = (lines: Array<Record<string, unknown>>, over: Partial<RawPendingOrder> = {}) => mapPendingOrder(raw(lines, over));
const page = (...rows: Array<ReturnType<typeof row>>): TrackedResult<PendingList> => tracked<PendingList>({ data: { rows, total: rows.length } });

type ViewProps = React.ComponentProps<typeof PendingOrderView>;
const DOCTOR: ViewProps['feature'] = { canCosign: true, canSubmit: false, cosignAny: false, me: { user: 'u-doc', provider: 'prov-doc' } };
const NURSE: ViewProps['feature'] = { canCosign: false, canSubmit: true, cosignAny: false, me: { user: 'u-nurse', provider: 'prov-nurse' } };
function pending(item: ReturnType<typeof row>, over: Partial<ViewProps> = {}) {
  const props: ViewProps = {
    item: tracked({ data: item }),
    feature: DOCTOR,
    online: true,
    patient: PATIENT,
    allergies: tracked({ data: [allergy('Dust')] }),
    onCosign: jest.fn(async () => ({ alreadyCosigned: false, count: 1 })),
    onReturn: jest.fn(async () => undefined),
    onWithdraw: jest.fn(async () => undefined),
    onEditAndCosign: jest.fn(),
    onEditAndResend: jest.fn(),
    onDone: jest.fn(),
    ...over,
  };
  const view = renderInApp(fresh(<PendingOrderView {...props} />), '/cosign/po-1');
  return { props, view };
}
const banner = () => screen.getByTestId('patient-banner-compact');

// ------------------------------------------------------------------------------------------------- H1

describe('H1 the allergy state is always said, and never blocks', () => {
  type Case = [string, Allergies, () => Promise<unknown>, string, string, boolean];
  const none = async () => ({ data: { allergyStatus: 'No known allergies' } });
  const unknown = async () => ({ data: { allergyStatus: 'Unknown' } });
  const seeList = async () => ({ data: { allergyStatus: 'See list' } });
  const fails = () => Promise.reject(refused(500));
  const pendingRead = () => new Promise(() => undefined);
  const cases: Array<Case> = [
    // state, allergies, status answer, header chip, words above the lines ({} = order / cosign), Try again
    ['failed', tracked({ error: refused(500) }), none, "Allergies didn't load", "Allergies didn't load. Try again before you {}.", true],
    ['not recorded', tracked({ data: [] }), unknown, 'Allergies not recorded', 'Allergies not recorded. Ask the patient before you {}.', false],
    ['none', tracked({ data: [] }), none, 'No known allergies', 'No known allergies', false],
    ['loading', tracked({ isLoading: true }), none, 'Loading allergies…', 'Loading allergies…', false],
    ['empty, status still loading', tracked({ data: [] }), pendingRead, 'Loading allergies…', 'Loading allergies…', false],
    ['empty, status failed', tracked({ data: [] }), fails, "Allergies couldn't be checked", "Allergies couldn't be checked. Ask the patient before you {}.", true],
    ['empty, status says there is a list', tracked({ data: [] }), seeList, "Allergies couldn't be checked", "Allergies couldn't be checked. Ask the patient before you {}.", true],
    ['role may not read them', tracked({ error: refused(403) }), none, 'Allergies not shown for your role', "Your role can't see allergies here. Ask the patient before you {}.", false],
  ];

  it.each(cases)('Review: %s', async (_n, allergies, status, chip, words, again) => {
    allergyStatus = status;
    const { onSign } = newOrder({ allergies, seedBasket: [cbc, drugLine(1)] });
    await waitFor(() => expect(screen.getByTestId('allergy-state')).toHaveTextContent(words.replace('{}', 'order')));
    expect(banner()).toHaveTextContent(chip);
    expect(within(screen.getByTestId('allergy-state')).queryAllByRole('button', { name: 'Try again' })).toHaveLength(again ? 1 : 0);
    const sign = screen.getByRole('button', { name: 'Sign 2 orders' });
    expect(sign).toBeEnabled();
    await userEvent.click(sign);
    expect(onSign).toHaveBeenCalledTimes(1);
  });

  it.each(cases)('Order for cosign: %s', async (_n, allergies, status, chip, words) => {
    allergyStatus = status;
    const { props } = pending(row([NEW]), { allergies });
    await waitFor(() => expect(screen.getByTestId('allergy-state')).toHaveTextContent(words.replace('{}', 'cosign')));
    expect(banner()).toHaveTextContent(chip);
    const btn = screen.getByRole('button', { name: 'Cosign' });
    expect(btn).toBeEnabled();
    await userEvent.click(btn);
    await waitFor(() => expect(props.onCosign).toHaveBeenCalledTimes(1));
  });

  it('New order form: a problem is said above the form; "no known allergies" only in the header', async () => {
    const retry = jest.fn();
    const { view } = newOrder({ allergies: tracked({ error: refused(500), retry }) });
    expect(screen.getByTestId('allergy-state')).toHaveTextContent("Allergies didn't load. Try again before you order.");
    await userEvent.click(within(screen.getByTestId('allergy-state')).getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledTimes(1);
    view.unmount();
    newOrder();
    await waitFor(() => expect(banner()).toHaveTextContent('No known allergies'));
    expect(screen.queryByTestId('allergy-state')).toBeNull();
  });

  it('a refresh that fails keeps the known list, says it may be old, and the allergy match still asks for its reason', async () => {
    const { onSign } = newOrder({ allergies: tracked({ data: [allergy('Amoxicillin', 'severe')], error: refused(500) }), seedBasket: [drugLine(1)] });
    const box = screen.getByTestId('allergy-state');
    expect(box).toHaveTextContent('Allergies: Amoxicillin (severe)');
    expect(box).toHaveTextContent('It may be out of date.');
    expect(within(box).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign order' })).toBeDisabled();
    await userEvent.click(screen.getByRole('radio', { name: 'Benefit outweighs the risk' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sign order' }));
    expect(onSign).toHaveBeenCalledTimes(1);
  });

  it('a stop-only request, or the sender looking at their own: the header chip only', () => {
    const allergies = tracked<Array<AllergyItem>>({ error: refused(500) });
    const { view } = pending(row([STOP]), { allergies });
    expect(screen.queryByTestId('allergy-state')).toBeNull();
    expect(banner()).toHaveTextContent("Allergies didn't load");
    view.unmount();
    pending(row([NEW]), { allergies, feature: NURSE });
    expect(screen.queryByTestId('allergy-state')).toBeNull();
    expect(banner()).toHaveTextContent("Allergies didn't load");
  });

  it('the status is asked for only when the list is empty', async () => {
    renderInApp(fresh(<AllergyNotice patientUuid={P} allergies={tracked({ data: [allergy('Dust')] })} before="order" />));
    expect(screen.getByText('Allergies: Dust')).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('allergyStatus'))).toHaveLength(0);
  });
});

// ------------------------------------------------------------------------------------------------- H5

describe('H5 no allergy is left out silently', () => {
  const chip = (list: Array<AllergyItem>, full = false) => {
    const { container, unmount } = renderInApp(fresh(<AllergyChip patientUuid={P} allergies={tracked({ data: list })} full={full} />));
    const text = container.querySelector('[data-level]')!.textContent;
    unmount();
    return text;
  };
  const long = (n: number) => Array.from({ length: n }, (_, i) => allergy(`Moderate allergen ${i + 1}`));

  it('short lists are complete, severe first', () => {
    expect(chip([allergy('Latex'), allergy('Peanut', 'severe'), allergy('Penicillin')])).toBe('Allergies: Peanut (severe), Latex, Penicillin');
    expect(chip([allergy('Bee venom', 'mild', true)])).toBe('Allergies: Bee venom (high risk)');
  });

  it('long lists say how many more; full never cuts', () => {
    expect(chip([allergy('Peanut', 'severe'), ...long(4)])).toBe('Allergies: Peanut (severe), Moderate allergen 1 +3 more');
    expect(chip([allergy('Peanut', 'severe'), ...long(4)], true)).toContain('Moderate allergen 4');
    expect(chip([allergy('A very long allergen name that does not fit in one short chip'), allergy('Latex')])).toMatch(/ \+1 more$/);
  });

  it('every severe one is named, whatever the length', () => {
    const severe = ['Benzathine benzylpenicillin', 'Sulfamethoxazole / trimethoprim', 'Iodinated contrast medium'].map((x) => allergy(x, 'severe'));
    const text = chip([allergy('Latex'), ...severe]);
    severe.forEach((a) => expect(text).toContain(`${a.allergen} (severe)`));
    expect(text).toMatch(/ \+1 more$/);
  });

  it('Review and Order for cosign list all of them', () => {
    const list = [allergy('Peanut', 'severe'), ...long(4)];
    const all = 'Allergies: Peanut (severe), Moderate allergen 1, Moderate allergen 2, Moderate allergen 3, Moderate allergen 4';
    const { view } = newOrder({ allergies: tracked({ data: list }), seedBasket: [cbc] });
    expect(banner()).toHaveTextContent('+3 more');
    expect(screen.getByTestId('allergy-state')).toHaveTextContent(all);
    view.unmount();
    pending(row([NEW]), { allergies: tracked({ data: list }) });
    expect(screen.getByTestId('allergy-state')).toHaveTextContent(all);
  });

  it('a request with no list above its lines (a stop) shows all in the header', () => {
    pending(row([STOP]), { allergies: tracked({ data: [allergy('Peanut', 'severe'), ...long(4)] }) });
    expect(banner()).toHaveTextContent('Moderate allergen 4');
    expect(banner()).not.toHaveTextContent('more');
  });
});

// ------------------------------------------------------------------------------------------------- H2 + H18

describe('H2 stop requests are not called "not active"', () => {
  const NOT_ACTIVE = /None of these is active|^Not active yet/;
  const inbox = (...rows: Array<ReturnType<typeof row>>) => renderInApp(<CosignInboxView feature={{ cosignAny: false }} list={page(...rows)} />);
  const one = (n: string, lines: Array<Record<string, unknown>>) => row(lines, { uuid: n });

  it('requestMix', () => {
    expect(requestMix([row([NEW])])).toBe('orders');
    expect(requestMix([row([STOP, STOP])])).toBe('stops');
    expect(requestMix([row([NEW, STOP])])).toBe('mixed');
    expect(requestMix([row([NEW]), row([STOP])])).toBe('mixed');
    expect(requestMix([row([])])).toBe('orders');
    expect(requestMix([row([]), row([STOP])])).toBe('mixed');
  });

  it('inbox: orders only, stops only, separate rows of each, and one request with both', () => {
    let v = inbox(one('a', [NEW]));
    expect(screen.getByText(/None of these is active yet/)).toBeInTheDocument();
    v.unmount();
    v = inbox(one('a', [STOP]));
    expect(screen.getByText('Oldest first. These are stop requests: the orders are still active until you cosign.')).toBeInTheDocument();
    expect(screen.queryByText(NOT_ACTIVE)).toBeNull();
    expect(screen.getByText('Still active, stop requested')).toBeInTheDocument();
    v.unmount();
    for (const rows of [[one('a', [NEW]), one('b', [STOP])], [one('a', [NEW, STOP])]]) {
      v = inbox(...rows);
      expect(screen.getByText(/New orders are not active yet\. Orders with a stop request are still active\./)).toBeInTheDocument();
      expect(screen.queryByText(NOT_ACTIVE)).toBeNull();
      v.unmount();
    }
  });

  it.each([
    ['orders', [NEW], 'Not active yet. Nothing goes to the lab or pharmacy until a doctor cosigns.'],
    ['stops', [STOP], 'Stop requests. These orders are still active until a doctor cosigns.'],
    ['both', [NEW, STOP], 'New orders are not active yet. Orders with a stop request are still active. Both wait for a doctor to cosign.'],
  ])('chart Orders: %s', async (_n, lines, words) => {
    fetchMock.mockResolvedValue({ data: { results: [raw(lines)], totalCount: 1 } });
    renderInApp(fresh(<PatientPendingOrders patientUuid={P} feature={DOCTOR as never} />));
    expect(await screen.findByText(words)).toBeInTheDocument();
  });

  it('the chip: only a waiting stop says "Still active"; it is in the row label too', () => {
    const { unmount } = renderInApp(<PendingRow row={row([STOP])} mode="sent" onOpen={jest.fn()} />);
    expect(screen.getByRole('button')).toHaveAccessibleName(/Still active, stop requested/);
    unmount();
    const r = renderInApp(<PendingRow row={row([STOP], { status: 'RETURNED' })} mode="sent" onOpen={jest.fn()} />);
    expect(screen.getByText('Returned')).toBeInTheDocument();
    expect(screen.queryByText(/Still active/)).toBeNull();
    r.unmount();
    renderInApp(<PendingRow row={row([NEW, STOP])} mode="patient" onOpen={jest.fn()} />);
    expect(screen.queryByText(/Still active/)).toBeNull();
  });
});

describe('H18 cosigning a stop says so', () => {
  it('stop only: "Stop request", "Cosign stop"', async () => {
    const { props } = pending(row([STOP]));
    expect(screen.getByRole('heading', { name: 'Stop request' })).toBeInTheDocument();
    expect(screen.getByText('Stop request. The order stays active until you cosign. Cosign stops it now, under your name.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cosign' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Cosign stop' }));
    await waitFor(() => expect(props.onCosign).toHaveBeenCalledTimes(1));
    expect(toast).toHaveBeenCalledWith('Cosigned. The order is stopped now, under your name.', 'success');
  });

  it('two stops: plural words', () => {
    pending(row([STOP, { ...STOP, name: 'Paracetamol' }]));
    expect(screen.getByText('Stop request. The orders stay active until you cosign. Cosign stops them now, under your name.')).toBeInTheDocument();
  });

  it('a mix: the usual title and button; every line of text is true for both parts', async () => {
    const { props } = pending(row([NEW, STOP]));
    expect(screen.getByRole('heading', { name: 'Order for cosign' })).toBeInTheDocument();
    expect(screen.getByText(/The new orders are not active yet\. The orders to stop are still active\. Cosign places the new ones and stops the others now/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^Return to Nia Nurse/ }));
    const sheet = within(screen.getByRole('dialog', { name: 'Return this request?' }));
    expect(sheet.getByText('Nothing is ordered or stopped. Nia Nurse sees your reason.')).toBeInTheDocument();
    await userEvent.click(sheet.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cosign' }));
    await waitFor(() => expect(props.onCosign).toHaveBeenCalledTimes(1));
    expect(toast).toHaveBeenCalledWith('Cosigned, under your name. The new orders are active now, and the orders to stop are stopped.', 'success');
  });

  it.each([
    ['COSIGNED', [STOP], 'The orders to stop were stopped.'],
    ['COSIGNED', [NEW, STOP], 'The new orders were placed, and the orders to stop were stopped.'],
    ['COSIGNED', [NEW], 'The orders are active now.'],
    ['RETURNED', [NEW, STOP], 'Nothing was ordered and nothing was stopped. To ask again, place a new order, or tap Request stop on the order to stop.'],
  ])('%s: %#', (status, lines, words) => {
    pending(row(lines, { status }), { feature: NURSE });
    expect(screen.getByText(words)).toBeInTheDocument();
  });
});

// ------------------------------------------------------------------------------------------------- BUG-0406

describe('BUG-0406 returned alert', () => {
  const alertFor = (...rows: Array<ReturnType<typeof row>>) =>
    renderInApp(<ReturnedAlert feature={{ ...NURSE, sent: page(...rows) } as never} />);
  const back = { status: 'RETURNED' };

  it.each([['TEST-89 - '], ['TEST-89 -'], [''], [undefined]])('no usable name (%p): a whole sentence and the inbox fallback', (display) => {
    const r = row([NEW], { ...back, patient: { uuid: P, display } });
    expect(r.patientName).toBe('');
    alertFor(r);
    expect(screen.getByText('An order was returned to you. It was not placed. Patient details not available.')).toBeInTheDocument();
    expect(screen.queryByText(/for was/)).toBeNull();
  });

  it('with a name: orders, a stop, a mix; and several', () => {
    const named: Array<[Array<Record<string, unknown>>, string]> = [
      [[NEW], 'An order for Zzsc Example was returned to you. It was not placed.'],
      [[STOP], 'A stop request for Zzsc Example was returned to you. Nothing was stopped.'],
      [[NEW, STOP], 'A request for Zzsc Example was returned to you. Nothing was ordered or stopped.'],
    ];
    for (const [lines, words] of named) {
      const v = alertFor(row(lines, back));
      expect(screen.getByText(words)).toBeInTheDocument();
      v.unmount();
    }
    alertFor(row([NEW], back), row([STOP], { ...back, uuid: 'po-2' }));
    expect(screen.getByText('2 requests were returned to you. Nothing was ordered or stopped.')).toBeInTheDocument();
  });

  it('Sent for cosign: the row and its button have a name without the patient name', () => {
    renderInApp(<SentForCosignSection feature={{ ...NURSE, sent: page(row([NEW], { ...back, patient: { uuid: P, display: 'TEST-89 -' } })) } as never} />);
    expect(screen.getByText('Patient details not available')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit and resend. Patient details not available' })).toBeInTheDocument();
  });
});

// ------------------------------------------------------------------------------------------------- H8

describe('H8 ordering off: no order can be started, a referral still can', () => {
  const off: OrderingStatus = { canOrder: false, state: 'not_credentialed', reason: 'Licence renewal not yet verified', notices: [] } as never;
  const ordering = { status: off, retry: jest.fn() };

  it('Review order is off for a test and for a medicine, once and in plain words', async () => {
    newOrder({ ordering, onSaveReferral: jest.fn() });
    const box = screen.getByTestId('ordering-blocked');
    expect(box).toHaveTextContent('Reason: Licence renewal not yet verified');
    expect(box).toHaveTextContent('To turn ordering back on, ask your clinic admin.');
    expect(box).not.toHaveTextContent("An expired licence doesn't do this");
    expect(box).toHaveTextContent('You can still refer the patient: tap Refer.');
    expect(screen.getByText('Ordering is off for you.')).toBeInTheDocument();
    expect(screen.getAllByText("You can't sign new orders")).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Review order' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Search tests'), 'complete');
    await userEvent.click(screen.getByRole('radio', { name: /Complete blood count/ }));
    expect(screen.getByRole('button', { name: 'Review order' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Add another' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });

  it('Refer: the letter is saved (the server blocks orders only) and Request a consult stays', async () => {
    const onSaveReferral = jest.fn(async () => undefined);
    newOrder({ ordering, onSaveReferral, onRequestConsult: jest.fn(), initialKind: 'referral' });
    expect(screen.getByTestId('ordering-blocked')).not.toHaveTextContent('tap Refer');
    expect(screen.queryByText('Ordering is off for you.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Request a consult' })).toBeEnabled();
    await userEvent.type(screen.getByLabelText('Refer to'), 'Cardiology');
    await userEvent.type(screen.getByLabelText('Reason for referral'), 'Chest pain');
    await userEvent.click(screen.getByRole('button', { name: 'Save referral' }));
    await waitFor(() => expect(onSaveReferral).toHaveBeenCalledTimes(1));
  });

  it('no Refer tab: not mentioned. Status unknown or allowed: Review order as soon as something is chosen', async () => {
    const { view } = newOrder({ ordering });
    expect(screen.getByTestId('ordering-blocked')).not.toHaveTextContent('Refer');
    view.unmount();
    newOrder({ ordering: { status: undefined, retry: jest.fn() } });
    expect(screen.queryByTestId('ordering-blocked')).toBeNull();
    // nothing chosen: off, and a screen reader hears why
    expect(screen.getByRole('button', { name: 'Review order' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Review order' })).toHaveAccessibleDescription('Choose what to order first.');
    await userEvent.type(screen.getByLabelText('Search tests'), 'complete');
    await userEvent.click(screen.getByRole('radio', { name: /Complete blood count/ }));
    expect(screen.queryByText('Choose what to order first.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Review order' })).toBeEnabled();
  });
});

// ------------------------------------------------------------------------------------------------- H16

describe('H16 Review names the supervising doctor', () => {
  const doc = { uuid: 'prov-sup', name: 'Ada Okafor', familyName: 'Okafor', label: 'Doctor' };
  const feature = (over: Partial<SupervisorFeature> = {}): SupervisorFeature =>
    ({ status: 'ready', active: true, supervisor: doc, reason: null, configured: true, blocked: false, canChoose: true, update: jest.fn(), retry: jest.fn(), ...over }) as SupervisorFeature;

  it('the name with Change, which opens the picker over the review', async () => {
    newOrder({ supervisor: feature(), seedBasket: [cbc] });
    expect(screen.getByTestId('review-supervisor')).toHaveTextContent('Ada Okafor');
    await userEvent.click(screen.getByRole('button', { name: 'Change supervising doctor, now Ada Okafor' }));
    expect(await screen.findByRole('dialog', { name: 'Who is supervising you today?' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Check before you sign' })).toBeInTheDocument();
  });

  it.each([
    ['a doctor (no supervisor needed)', { supervisor: feature({ active: false, supervisor: null }) }],
    ['none chosen yet (the gate says so)', { supervisor: feature({ blocked: true, supervisor: null }) }],
    ['Send for cosign (no supervisor recorded)', { supervisor: feature(), reviewMode: 'send' as const }],
  ])('%s: no line', (_n, over) => {
    newOrder({ seedBasket: [cbc], ...over });
    expect(screen.queryByTestId('review-supervisor')).toBeNull();
  });

  it('may not choose: the name without Change', () => {
    newOrder({ supervisor: feature({ canChoose: false }), seedBasket: [cbc] });
    expect(screen.getByTestId('review-supervisor')).toHaveTextContent('Ada Okafor');
    expect(screen.queryByRole('button', { name: /Change supervising doctor/ })).toBeNull();
  });
});

// ------------------------------------------------------------------------------------------------- O5 + H21

describe('O5 large-count dose notice (DRAFT rule)', () => {
  const max = KB_ORDER_DEFAULTS.largeCount!.max;
  const kb = (n: unknown, forms: unknown = ['1513', '1608', 'Suppository']) => normaliseOrderDefaults({ large_count_notice: { max_per_dose: n, forms } });
  const check = (d: DrugItem, dose: number | undefined, unit: string, defaults = KB_ORDER_DEFAULTS) => doseNotice(d, dose, unit, cfg.doseUnits, defaults);

  it('the knowledgebase limit is read, and only a number above it is noticed', () => {
    expect(max).toBeGreaterThan(0);
    expect(check(amox, max, TAB)).toBeUndefined();
    expect(check(amox, max + 1, TAB)).toMatchObject({ kind: 'largeCount', dose: max + 1 });
    expect(check(amox, 1000, TAB)).toMatchObject({ total: { value: 500000, unit: 'mg' } });
    expect(check(amox, 5, TAB, kb(4))).toBeDefined();
    expect(check(amox, 4, TAB, kb(4))).toBeUndefined();
    expect(check(amox, undefined, TAB)).toBeUndefined();
  });

  it.each([[undefined], [null], ['10'], [0], [-1], [Number.NaN]])('limit %p: this notice is off, the strength notice still works', (n) => {
    expect(kb(n).largeCount).toBeUndefined();
    expect(check(amox, 1000, TAB, kb(n))).toBeUndefined();
    expect(check(amox, 500, TAB, kb(n))).toMatchObject({ dose: 500, strength: '500 mg' });
  });

  it('no forms, or no block at all: off', () => {
    expect(kb(10, []).largeCount).toBeUndefined();
    expect(kb(10, 'Tablet').largeCount).toBeUndefined();
    expect(normaliseOrderDefaults({}).largeCount).toBeUndefined();
  });

  it('both rules match: only the strength notice', () => {
    expect(check(amox, 500, TAB)).not.toHaveProperty('kind');
  });

  it('not for liquids, puffs, weight or volume, or a unit that is not the own form', () => {
    const of = (form: string, formUuid: string): DrugItem => ({ ...amox, form, formUuid, strength: '100 mg' });
    expect(check(of('Puff', 'u-puff'), 200, 'u-puff')).toBeUndefined();
    expect(check(of('Milliliter', ML), 200, ML)).toBeUndefined();
    expect(check(of('Milligram', MG), 200, MG)).toBeUndefined();
    expect(check(amox, 1000, MG)).toBeUndefined();
    expect(check(amox, 1000, CAP)).toBeUndefined();
    expect(check(of('Capsule', CAP), 20, CAP)).toBeDefined();
    expect(check({ ...amox, form: 'Suppository', formUuid: undefined }, 20, 'u-supp')).toBeDefined();
  });

  it('a total only for one plain amount, without floating-point noise', () => {
    for (const strength of ['250mg/5ml', '250 mg + 125 mg', '1,000 mg', undefined, '1 tablet']) {
      const c = check({ ...amox, strength }, 30, TAB);
      expect(c).toMatchObject({ kind: 'largeCount', dose: 30 });
      expect(c).not.toHaveProperty('total');
    }
    expect(check({ ...amox, strength: '0.1 mg' }, 12, TAB)).toMatchObject({ total: { value: 1.2, unit: 'mg' } });
  });

  it('words with and without a total; no correction is offered', () => {
    const show = (d: DrugItem, dose: number, unit: string) => {
      const { container, unmount } = renderInApp(<DoseCheckNotice check={check(d, dose, unit)} dose={dose} unitUuid={unit} hasQuantity onFix={jest.fn()} />);
      const text = container.querySelector('[data-level="warning"]')!.textContent;
      expect(screen.queryByRole('button')).toBeNull();
      unmount();
      return text;
    };
    expect(show(amox, 1000, TAB)).toContain('1000 tablets per dose is 500,000 mg.Check the dose.');
    expect(show({ ...amox, strength: '250 mg + 125 mg' }, 30, TAB)).toContain('30 tablets per dose.Check the dose.');
    expect(show({ ...amox, form: 'Capsule', formUuid: CAP }, 20, CAP)).toContain('20 capsules per dose is 10,000 mg.');
    expect(show({ ...amox, form: 'Suppository', formUuid: 'u-supp' }, 20, 'u-supp')).toContain('Dose: 20 × suppository is 10,000 mg.');
  });

  it('order form, then Review: shown on both, no button, signed as typed', async () => {
    const { onSign } = newOrder({ initialKind: 'drug', seedBasket: undefined });
    await userEvent.type(screen.getByLabelText('Search medicines'), 'amox');
    await userEvent.click(screen.getByRole('radio', { name: /Amoxicillin 500mg/ }));
    await userEvent.type(await screen.findByLabelText('Dose'), '1000');
    expect(screen.getByText('1000 tablets per dose is 500,000 mg.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Change to/ })).toBeNull();
    await userEvent.click(within(screen.getByRole('group', { name: 'How often' })).getByRole('button', { name: 'Thrice daily' }));
    await userEvent.click(within(screen.getByRole('group', { name: 'For how long' })).getByRole('button', { name: '5 days' }));
    await userEvent.type(screen.getByLabelText('Quantity to dispense'), '15');
    await userEvent.click(screen.getByRole('button', { name: 'Review order' }));
    expect(screen.getByText('1000 tablets per dose is 500,000 mg.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sign order' }));
    expect((onSign.mock.calls[0][0] as Array<Record<string, unknown>>)[0]).toMatchObject({ dose: 1000, doseUnits: { uuid: TAB } });
  });

  const drugRow = (dose: number, lines: Array<Record<string, unknown>> = [], orders: Array<Record<string, unknown>> = []) =>
    row([{ type: 'drugorder', action: 'NEW', name: 'Amoxicillin 500mg', detail: `${dose} Tablet` }, ...lines], {
      basket: { orders: [{ type: 'drugorder', action: 'NEW', drug: 'dr-amox', dose, doseUnits: TAB }, ...orders] } as never,
    });
  const facts = { drugFacts: { 'dr-amox': amox }, doseUnits: cfg.doseUnits };
  const box = (text: RegExp) => screen.getByText(text).closest<HTMLElement>('[data-level]')!;

  it('Order for cosign: display only, says how to correct it (H21), Cosign stays on', () => {
    pending(drugRow(1000), facts);
    const n = box(/Amoxicillin 500mg: 1000 tablets per dose is 500,000 mg\./);
    expect(n).toHaveTextContent('Check the dose. To correct it, tap Edit and cosign. Or return it to Nia Nurse.');
    expect(within(n).queryByRole('button')).toBeNull();
    expect(screen.getByRole('button', { name: 'Cosign' })).toBeEnabled();
  });

  it('H21 on the strength notice; no mention of Edit and cosign where it is not there; nothing for the sender', () => {
    let v = pending(drugRow(500), facts).view;
    expect(box(/500 tablets per dose\?/)).toHaveTextContent('Check the dose and unit. To correct it, tap Edit and cosign. Or return it to Nia Nurse.');
    v.unmount();
    v = pending(drugRow(500, [STOP], [{ type: 'drugorder', action: 'DISCONTINUE' }]), facts).view;
    expect(screen.queryByRole('button', { name: 'Edit and cosign' })).toBeNull();
    expect(box(/500 tablets per dose\?/)).toHaveTextContent('Check the dose and unit. To correct it, return it to Nia Nurse.');
    v.unmount();
    pending(drugRow(500), { ...facts, feature: NURSE });
    expect(box(/500 tablets per dose\?/)).not.toHaveTextContent('To correct it');
  });
});

// ------------------------------------------------------------------------------------------------- BUG-0407

describe('BUG-0407 a dose is shown exactly as ordered', () => {
  it('formatAmount: exact, no float noise, no exponent, no grouping', () => {
    const cases: Array<[number | undefined, string]> = [
      [0.0625, '0.0625'],
      [0.0125, '0.0125'],
      [0.00025, '0.00025'],
      [0.00000025, '0.00000025'],
      [2.5, '2.5'],
      [1000, '1000'],
      [1500000, '1500000'],
      [650.0, '650'],
      [0, '0'],
      [0.1 + 0.2, '0.3'],
      [3 * 0.0625, '0.1875'],
      [undefined, ''],
      [Number.NaN, ''],
      [Number.POSITIVE_INFINITY, ''],
    ];
    cases.forEach(([n, s]) => expect(formatAmount(n)).toBe(s));
  });

  const dosing = (dose: number, route = 'Oral', frequency = 'Once daily') =>
    ({ dose, doseUnits: { uuid: MG, display: 'Milligram', short: 'mg' }, route: { uuid: 'r', display: route }, frequency: { uuid: 'f', display: frequency }, asNeeded: false }) as never;

  it('chart line: the exact dose; abbreviations keep their capitals', () => {
    expect(dosingLine(dosing(0.0625))).toBe('0.0625 mg · oral · once daily');
    expect(dosingLine(dosing(2.5, 'IV', 'PRN'))).toBe('2.5 mg · IV · PRN');
    expect(dosingLine(dosing(1, 'IM', 'Every 8 hours'))).toBe('1 mg · IM · every 8 hours');
    expect(dosingLine(dosing(1, 'IV push'))).toContain('IV push');
  });

  it('basket line and Review', () => {
    const item = drugLine(0.0625);
    const draft = { ...item.draft, doseUnits: cfg.doseUnits[0], quantity: 0.9375 };
    expect(basketLine(draft).detail).toContain('0.0625');
    newOrder({ seedBasket: [{ ...item, draft }] });
    expect(screen.getByText('0.0625 Milligram')).toBeInTheDocument();
    expect(screen.getByText('0.9375 Tablet')).toBeInTheDocument();
  });

  it('cosign line: the server text, untouched', () => {
    pending(row([{ type: 'drugorder', action: 'NEW', name: 'Digoxin', detail: '0.0625 Milligram · Oral · Once daily' }]));
    expect(screen.getByText('0.0625 Milligram · Oral · Once daily')).toBeInTheDocument();
  });

  it('quantity worked out from a small dose: the sum shows the exact dose', async () => {
    newOrder({ initialKind: 'drug', frequencyPerDay: { 'f-tds': 3 } });
    await userEvent.type(screen.getByLabelText('Search medicines'), 'amox');
    await userEvent.click(screen.getByRole('radio', { name: /Amoxicillin 500mg/ }));
    await userEvent.type(await screen.findByLabelText('Dose'), '0.0625');
    await userEvent.click(within(screen.getByRole('group', { name: 'How often' })).getByRole('button', { name: 'Thrice daily' }));
    await userEvent.click(within(screen.getByRole('group', { name: 'For how long' })).getByRole('button', { name: '7 days' }));
    expect(screen.getByText('Worked out: 0.0625 × 3 a day × 7 days. Check it.')).toBeInTheDocument();
    expect(screen.getByLabelText('Quantity to dispense')).toHaveValue('2'); // 1.3125, rounded up as before
  });

  it('strength read from a label (display only)', () => {
    expect(strengthText({ value: 0.0625, unit: 'mg' })).toBe('0.0625 mg');
  });
});
