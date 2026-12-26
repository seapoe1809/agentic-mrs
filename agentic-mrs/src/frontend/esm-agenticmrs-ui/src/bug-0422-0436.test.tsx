/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0422 (empty host nav), BUG-0430 / 0436 (sheet body and head), BUG-0433 (fields side by side), BUG-0423 (row details).
// jsdom has no layout: the pixels were checked in a browser; here the rules and the behaviour are held. Synthetic data only.
import fs from 'fs';
import path from 'path';
import React from 'react';
import { act, screen, waitFor, within } from '@testing-library/react';
import { useSession } from '@openmrs/esm-framework';
import { List, ListRow } from './kit/collections.component';
import { type PendingOrder, type PendingOrders, mapPendingOrder } from './resources/order-ack.resource';
import type { OrderAckFeature } from './components/order-ack.component';
import { OrdersToAcknowledgeView } from './screens/orders-to-acknowledge.component';
import AppShell from './shell/app-shell.component';
import { renderInApp } from './test-utils/render';

const read = (f: string) => fs.readFileSync(path.join(__dirname, f), 'utf8');
function block(src: string, selector: string): string {
  const start = src.indexOf(`\n${selector} {`);
  expect(start).toBeGreaterThan(-1);
  return src.slice(start, src.indexOf('\n}', start));
}

describe('BUG-0422 the host top nav container', () => {
  const root = document.documentElement;
  let nav: HTMLElement;
  beforeEach(() => {
    (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'x', person: { display: 'Nurse Sample' } } });
    nav = document.createElement('div');
    nav.id = 'omrs-top-nav-app-container';
    // the host gives it a fixed height; hidden (phone width or our rule) = 0
    nav.getBoundingClientRect = () => ({ height: root.hasAttribute('data-amrs-no-top-nav') ? 0 : 60 }) as DOMRect;
    document.body.prepend(nav);
  });
  afterEach(() => nav.remove());
  const height = () => root.style.getPropertyValue('--amrs-nav-h');
  const show = () => renderInApp(<AppShell title="Today">x</AppShell>);

  it.each([
    ['nothing', ''],
    ['the empty wrapper of an app that left', ' <div id="single-spa-application:x"><div></div></div>\n'],
    ['only a style element', '<style>.a { color: red }</style>'],
  ])('%s in it: no band', (_n, html) => {
    nav.innerHTML = html;
    show();
    expect(root).toHaveAttribute('data-amrs-no-top-nav');
    expect(height()).toBe('0px');
  });

  it.each([
    ['a header without words yet', '<div><header></header></div>'],
    ['text', '<div>Clinic</div>'],
  ])('%s: the offset stays', (_n, html) => {
    nav.innerHTML = html;
    show();
    expect(root).not.toHaveAttribute('data-amrs-no-top-nav');
    expect(height()).toBe('60px');
  });

  it('a header that arrives later gets its room, and gives it back when it goes; the mark goes with the shell', async () => {
    const { unmount } = show();
    expect(height()).toBe('0px');
    act(() => void (nav.innerHTML = '<header>Stock</header>'));
    await waitFor(() => expect(height()).toBe('60px'));
    act(() => void (nav.innerHTML = ''));
    await waitFor(() => expect(height()).toBe('0px'));
    unmount();
    expect(root).not.toHaveAttribute('data-amrs-no-top-nav');
  });

  it('no such container: no offset', () => {
    nav.remove();
    show();
    expect(height()).toBe('0px');
  });
});

describe('style rules', () => {
  const kit = read('kit/kit.scss');
  it('BUG-0430: each of the three scrolling sheet bodies holds what is hidden inside it', () => {
    expect(block(kit, '.sheetBody')).toMatch(/position: relative;/);
    expect(block(kit, '.sheetHeld')).toMatch(/> \.stack \{\s*position: relative;/);
    expect(block(kit, '.sheetNatural')).toMatch(/> \.stack \{\s*position: relative;/);
  });
  it('BUG-0436: the sheet head is never wider than the sheet; a long word wraps; the X keeps its size', () => {
    expect(block(kit, '.sheetHead')).toMatch(/grid-template-columns: minmax\(0, 1fr\);/);
    expect(block(kit, '.sheetTitleRow')).toMatch(/overflow-wrap: anywhere;[\s\S]*> button \{\s*flex: none;/);
  });
  it('BUG-0433: a field keeps its label and box at the top beside a taller one', () => {
    expect(block(kit, '.fieldWrap')).toMatch(/align-content: start;/);
  });
});

describe('BUG-0423 orders to acknowledge row', () => {
  const show = (over: object = {}) => {
    const o = mapPendingOrder({
      uuid: 'o1',
      display: 'x',
      type: 'drugorder',
      orderType: { display: 'Drug Order' },
      concept: { display: 'Acetaminophen' },
      patient: { uuid: 'p1', display: '1002EL3 - Test Zzfortysevenlongsurnamewithoutanyspacesabc' },
      orderer: { display: 'T-1 - Test Doctor-One', person: { display: 'Test Doctor-One' } },
      drug: { display: 'Acetaminophen 325 mg' },
      dosingType: 'org.openmrs.SimpleDosingInstructions',
      dose: 1,
      doseUnits: { uuid: 't', display: 'Tab' },
      route: { display: 'Oral' },
      frequency: { display: 'every six hours' },
      duration: 5,
      durationUnits: { display: 'Days' },
      asNeeded: true,
      asNeededCondition: 'pain',
      dosingInstructions: 'With food',
      ...over,
    } as unknown as Parameters<typeof mapPendingOrder>[0]) as PendingOrder;
    const list = { data: [o], total: 1, error: undefined, isLoading: false, loadingMore: false, hasMore: false, loadMore: jest.fn(), retry: jest.fn() } as PendingOrders;
    const feature: OrderAckFeature = { on: true, availability: 'available', keys: ['pharmacist'], path: 'agenticmrs', types: {}, me: 'u-me' };
    renderInApp(<OrdersToAcknowledgeView feature={feature} scope="pharmacist" onScope={jest.fn()} list={list} online needsLocation={false} referralOrdersSetUp={false} />, '/tasks');
    return screen.getByRole('button', { name: /open orders/ });
  };

  it('the whole order is in the full-width part; name and ID above it; nothing beside it or shortened', () => {
    const row = show();
    const details = row.querySelector('.rowDetails') as HTMLElement;
    expect(Array.from(details.children).map((e) => e.textContent)).toEqual([
      'Acetaminophen 1 Tab · oral · every six hours · 5 days · as needed for pain',
      'Product: Acetaminophen 325 mg',
      'Instructions: With food',
      'Ordered by Test Doctor-One',
    ]);
    expect(row.querySelector('.meta')).toHaveTextContent('Test Zzfortysevenlongsurnamewithoutanyspacesabc');
    expect(row.querySelector('.meta')).toHaveTextContent('1002EL3');
    expect(row.querySelector('.end')).toBeNull();
    expect(screen.getByRole('button', { name: /^Acknowledge/ })).toBeInTheDocument();
  });

  it('a row without details is as before (no empty part)', () => {
    renderInApp(
      <List label="Rows">
        <ListRow title="Plain" subtitle="sub" end="10:00" />
      </List>,
    );
    expect(within(screen.getByRole('list', { name: 'Rows' })).getByRole('listitem').querySelector('.rowDetails')).toBeNull();
  });
});
