/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { BUTTON_PRIVILEGES } from './shell/button-privileges';
import { PendingOrderScreen } from './screens/cosign.component';
import { PendingRow } from './screens/cosign-lists.component';
import { type RawPendingOrder, mapPendingOrder, pendingDoses } from './resources/pending-order.resource';
import { testConfig } from './test-utils/fixtures';
import { renderInApp } from './test-utils/render';

// BUG-0397 on "Order for cosign" (VERIFY45: "500 Tablet · Qty 5000", one-tap Cosign, no notice). DRAFT rule, not
// clinically approved. Synthetic data only.

const fetchMock = openmrsFetch as jest.Mock;
const BASE = '/ws/rest/v1/agenticmrs/pendingorder';
const P = '00000000-0000-4000-8000-0000000003c7';
const line = (over: Record<string, unknown> = {}) => ({ type: 'drugorder', action: 'NEW', drug: 'dr-amox', dose: 500, doseUnits: 'u-tab', quantity: 5000, quantityUnits: 'u-tab', ...over });
const LINE = { type: 'drugorder', action: 'NEW', name: 'Amoxicillin 500mg', detail: '500 Tablet · Oral · Twice daily · 5 Days · Qty 5000 Tablet' };
const CBC = { type: 'testorder', action: 'NEW', concept: 'c-cbc' };
const CBC_LINE = { type: 'testorder', action: 'NEW', name: 'Complete blood count', detail: 'Routine' };
const rep = (orders: Array<Record<string, unknown>> = [line()], lines: Array<Record<string, unknown>> = [LINE], over: Partial<RawPendingOrder> = {}) =>
  ({
    uuid: 'po-1',
    status: 'PENDING',
    patient: { uuid: P, display: 'TEST-1 - Zzsc Example' },
    submitter: { uuid: 'u-nurse', display: 'nia', provider: { uuid: 'prov-nurse', display: 'Nia Nurse' } },
    cosigner: { uuid: 'prov-doc', display: 'Ada Okafor' },
    dateSubmitted: '2026-12-25T03:00:00.000+0000',
    basket: { orders },
    lines,
    events: [],
    ...over,
  }) as unknown as RawPendingOrder;

const refuse = (s: number) => Promise.reject({ response: { status: s } });
function open(r: RawPendingOrder, over: { drug?: () => unknown; config?: () => unknown } = {}) {
  const urls: Array<string> = [];
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (url: string) => {
    urls.push(url);
    if (url.startsWith(`${BASE}?`)) return { data: { results: [r], totalCount: 1 } };
    if (url === `${BASE}/po-1`) return { data: r };
    if (url.includes('/Patient/')) {
      return { data: { resourceType: 'Patient', id: P, name: [{ given: ['Zzsc'], family: 'Example' }], gender: 'female', birthDate: '1990-01-01', identifier: [{ value: 'TEST-1' }] } };
    }
    if (url.includes('/drug/')) return over.drug ? over.drug() : { data: { uuid: 'dr-amox', display: 'Amoxicillin 500mg', strength: '500mg', dosageForm: { uuid: 'u-tab', display: 'Tablet' } } };
    if (url.endsWith('/orderentryconfig')) {
      return over.config ? over.config() : { data: { drugDosingUnits: [{ uuid: 'u-tab', display: 'Tablet' }, { uuid: 'u-mg', display: 'Milligram' }] } };
    }
    return { data: { results: [], entry: [] } };
  });
  renderInApp(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <Routes>
        <Route path="/cosign/:pendingUuid" element={<PendingOrderScreen />} />
      </Routes>
    </SWRConfig>,
    '/cosign/po-1',
  );
  return urls;
}
const cosignOn = () => waitFor(() => expect(screen.getByRole('button', { name: 'Cosign' })).toBeEnabled());
const settled = async (urls: Array<string>, part: string) => {
  await waitFor(() => expect(urls.some((u) => u.includes(part))).toBe(true));
  await cosignOn();
  await new Promise((r) => setTimeout(r, 30));
};

beforeEach(() => {
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  const privileges = ['Get Orders', ...BUTTON_PRIVILEGES['order.cosign']![0], ...BUTTON_PRIVILEGES['order.new']![0]].map((display) => ({ display }));
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u-doc', display: 'ada', roles: [{ display: 'System Developer' }], privileges }, currentProvider: { uuid: 'prov-doc' } });
});

describe('BUG-0397 the dose notice on Order for cosign', () => {
  it('500 Tablet of a 500 mg tablet: the same words with the medicine, no correction buttons, Cosign stays on', async () => {
    const urls = open(rep());
    const title = await screen.findByText('Amoxicillin 500mg: 500 tablets per dose?');
    const box = title.closest<HTMLElement>('[data-level]')!;
    expect(box).toHaveAttribute('data-level', 'warning');
    expect(box).toHaveTextContent('This medicine is 500 mg per tablet. Check the dose and unit.');
    expect(within(box).queryByRole('button')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Change to/ })).toBeNull();
    await cosignOn();
    expect(urls.filter((u) => u.includes('/drug/'))).toHaveLength(1);
  });

  it('names the right line among several; one read per distinct medicine', async () => {
    const urls = open(rep([CBC, line({ dose: 1 }), line()], [CBC_LINE, { ...LINE, name: 'Amox first' }, { ...LINE, name: 'Amox second' }]));
    expect(await screen.findByText('Amox second: 500 tablets per dose?')).toBeInTheDocument();
    expect(screen.getAllByText(/per dose\?/)).toHaveLength(1);
    expect(urls.filter((u) => u.includes('/drug/'))).toHaveLength(1);
  });

  it.each([
    ['the drug read fails', { drug: () => refuse(403) }, '/drug/'],
    ['the unit list fails', { config: () => refuse(500) }, '/orderentryconfig'],
  ])('%s: no notice, no error, Cosign stays on', async (_n, over, part) => {
    const urls = open(rep(), over);
    await settled(urls, part);
    expect(screen.queryByText(/per dose\?/)).toBeNull();
    expect(screen.queryByText(/didn't load/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Cosign' })).toBeEnabled();
  });

  it('dose 1: no notice; a tests-only or stop request reads no medicine', async () => {
    await settled(open(rep([line({ dose: 1 })])), '/drug/');
    expect(screen.queryByText(/per dose\?/)).toBeNull();
    expect(pendingDoses(mapPendingOrder(rep([CBC], [CBC_LINE])))).toEqual([]);
    expect(pendingDoses(mapPendingOrder(rep([line({ action: 'DISCONTINUE' })], [{ ...LINE, action: 'DISCONTINUE' }])))).toEqual([]);
  });

  it('lines and basket that do not pair, or a decided request: nothing (never the wrong medicine)', () => {
    expect(pendingDoses(mapPendingOrder(rep()))).toEqual([{ name: 'Amoxicillin 500mg', drugUuid: 'dr-amox', dose: 500, unitUuid: 'u-tab' }]);
    expect(pendingDoses(mapPendingOrder(rep([line(), CBC], [LINE])))).toEqual([]);
    expect(pendingDoses(mapPendingOrder(rep([CBC, line()], [LINE, CBC_LINE])))).toEqual([]);
    expect(pendingDoses(mapPendingOrder(rep([line()], [LINE], { status: 'COSIGNED' })))).toEqual([]);
  });

  it('an inbox row has no Cosign of its own: the request screen (with the notice) is always between', () => {
    renderInApp(<PendingRow row={mapPendingOrder(rep())} mode="inbox" onOpen={jest.fn()} />);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /^Cosign/ })).toBeNull();
  });
});
