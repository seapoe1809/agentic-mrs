/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0083 (app-bar "Back to summary" chevrons pushed the summary), BUG-0084 ("1 units": i18next plurals) and the
// TASK-0049 cold path (allergies paint without waiting for the patient-flags read). Synthetic data only.
import fs from 'fs';
import path from 'path';
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { useConfig, usePatient } from '@openmrs/esm-framework';
import Checkout from './checkout/checkout.component';
import * as resource from './resources/checkout.resource';
import { goUpTo, resetHistoryTrailForTests, useHistoryTrail } from './hooks/useLeaveGuard';
import { PATIENT_UUID, fakePatient, testConfig, testKeyValues, tracked } from './test-utils/fixtures';
import SafetyStrip, { type SafetyStripProps } from './patient-summary/safety-strip.component';
import type { AllergyItem } from './resources/patient-summary.resource';

jest.mock('./resources/checkout.resource', () => {
  const actual = jest.requireActual('./resources/checkout.resource');
  return { ...actual, usePatientBill: jest.fn(), useBillableServices: jest.fn(), usePaymentModes: jest.fn() };
});
const mocked = resource as jest.Mocked<typeof resource>;

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0083: app-bar "Back to summary" is one step back when the summary is the previous entry', () => {
  const P = PATIENT_UUID;
  const summary = `/patient/${P}/summary`;
  const checkout = `/patient/${P}/checkout`;
  let unmount: () => void = () => undefined;

  beforeEach(() => {
    resetHistoryTrailForTests();
    (useConfig as jest.Mock).mockReturnValue(
      testConfig({ billing: { keyValues: testKeyValues, modifierCodes: ['TST-MOD'] } as never }),
    );
    (usePatient as jest.Mock).mockReturnValue({ patient: fakePatient, isLoading: false, error: null });
    mocked.usePatientBill.mockReturnValue(
      tracked({
        data: {
          uuid: 'b1',
          status: 'PAID',
          lineItems: [{ uuid: 'l1', billableService: 's1:Test base service', quantity: 1, price: 10 }],
          payments: [{ amount: 10, amountTendered: 10 }],
        },
      }) as never,
    );
    mocked.useBillableServices.mockReturnValue(
      tracked({ data: [{ uuid: 's1', name: 'Test base service', shortName: 'TST-BASE' }] }) as never,
    );
    mocked.usePaymentModes.mockReturnValue(tracked({ data: [] }) as never);
  });
  afterEach(() => unmount());

  function Probe() {
    return <output data-testid="location">{useLocation().pathname}</output>;
  }
  /** What root.component.tsx's ScreenFrame does for every route. */
  function Trail({ on }: { on: boolean }) {
    const { pathname } = useLocation();
    useHistoryTrail(on ? pathname : '');
    return null;
  }
  function Go({ to, label }: { to: string; label: string }) {
    const navigate = useNavigate();
    return (
      <button type="button" onClick={() => navigate(to)}>
        {label}
      </button>
    );
  }

  /** Today -> `from` -> checkout, in a real browser history (jsdom). Returns checkout's history index. */
  async function openCheckout(from: string, trail = true) {
    window.history.replaceState(null, '', '/today');
    ({ unmount } = render(
      <BrowserRouter>
        <Trail on={trail} />
        <Routes>
          <Route path="today" element={<Go to={from} label="Open" />} />
          <Route path="patient/:p/summary" element={<Go to={checkout} label="Checkout" />} />
          <Route path="tasks" element={<Go to={checkout} label="Checkout" />} />
          <Route path="patient/:p/checkout" element={<Checkout patientUuid={P} />} />
        </Routes>
        <Probe />
      </BrowserRouter>,
    ));
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Checkout' }));
    await screen.findByTestId('balance-hero');
    return window.history.state?.idx as number;
  }
  const chevron = () => screen.getAllByRole('button', { name: 'Back to summary' })[0];

  it('checkout chevron from the summary: back to the summary entry (no push); the next Back is Today', async () => {
    const idx = await openCheckout(summary);
    await userEvent.click(chevron());
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(summary));
    expect(window.history.state?.idx).toBe(idx - 1);
    await new Promise((r) => setTimeout(r, 30));
    expect(window.history.state?.idx).toBe(idx - 1);
    act(() => window.history.back());
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/today'));
  });

  it('same without a recorded trail (after a reload): steps back, finds the summary, stays', async () => {
    const idx = await openCheckout(summary, false);
    await userEvent.click(chevron());
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(summary));
    await new Promise((r) => setTimeout(r, 30));
    expect(window.history.state?.idx).toBe(idx - 1);
  });

  it('opened from somewhere else (Tasks): the summary opens on top, nothing is lost', async () => {
    const idx = await openCheckout('/tasks');
    await userEvent.click(chevron());
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(summary));
    expect(window.history.state?.idx).toBe(idx + 1);
    act(() => window.history.back());
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(checkout));
  });

  it('cold start (first entry): replaces, like exitFormTo', () => {
    window.history.replaceState({ idx: 0 }, '', checkout);
    const navigate = jest.fn();
    goUpTo(navigate, summary);
    expect(navigate).toHaveBeenCalledWith(summary, { replace: true });
  });

  it('sweep: no app-bar chevron named for a parent pushes it any more (AppBar routes every string `to` via goUpTo)', () => {
    const src = fs.readFileSync(path.join(__dirname, 'shell/app-shell.component.tsx'), 'utf8');
    expect(src).toMatch(/goUpTo\(navigate, back\.to\)/);
    expect(src).not.toMatch(/navigate\(back\.to === -1 \? \(back\.fallback \?\? '\/today'\) : back\.to\)/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('BUG-0084: count strings use i18next plural forms', () => {
  const en = JSON.parse(fs.readFileSync(path.join(__dirname, '../translations/en.json'), 'utf8')) as Record<string, string>;

  it('real i18next with en.json: "1 unit", "3 units", "1 reading", "1 result", "1 order signed."', async () => {
    const i18next = jest.requireActual('i18next').default ?? jest.requireActual('i18next');
    const i18n = i18next.createInstance();
    await i18n.init({ lng: 'en', resources: { en: { translation: en } }, interpolation: { escapeValue: false } });
    expect(i18n.t('nUnits', { count: 1 })).toBe('1 unit');
    expect(i18n.t('nUnits', { count: 3 })).toBe('3 units');
    expect(i18n.t('unitMath', { count: 1, rate: '₹5,000.00', amount: '₹5,000.00' })).toBe('1 unit × ₹5,000.00 = ₹5,000.00');
    expect(i18n.t('unitMath', { count: 2, rate: '₹10', amount: '₹20' })).toBe('2 units × ₹10 = ₹20');
    expect(i18n.t('readingsCount', { count: 1 })).toBe('1 reading');
    expect(i18n.t('nResults', { count: 1 })).toBe('1 result');
    expect(i18n.t('ordersSignedN', { count: 1 })).toBe('1 order signed.');
    expect(i18n.t('tileBills', { n: 1, count: 1 })).toBe('1 bill to take payment for. Open tasks.');
    expect(i18n.t('tileBills', { n: 0, count: 0 })).toBe('0 bills to take payment for. Open tasks.');
    // not loaded yet: the tile shows a dash; count NaN picks the plural form
    expect(i18n.t('tileBills', { n: '–', count: Number.NaN })).toBe('– bills to take payment for. Open tasks.');
  });

  it('every t() call with defaultValue_one has matching _one / _other keys in en.json (same text as the defaults)', () => {
    const files: Array<string> = [];
    const walk = (d: string) =>
      fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
        const f = path.join(d, e.name);
        if (e.isDirectory()) {
          walk(f);
        } else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) {
          files.push(f);
        }
      });
    walk(__dirname);
    const str = `('(?:[^'\\\\]|\\\\.)*'|"(?:[^"\\\\]|\\\\.)*")`;
    const call = new RegExp(`t\\('(\\w+)',\\s*${str},\\s*\\{\\s*defaultValue_one:\\s*${str}`, 'g');
    const unq = (s: string) => s.slice(1, -1).replace(/\\(.)/g, '$1');
    let n = 0;
    for (const f of files) {
      for (const m of fs.readFileSync(f, 'utf8').matchAll(call)) {
        n++;
        expect({ key: m[1], one: en[`${m[1]}_one`], other: en[`${m[1]}_other`] }).toEqual({
          key: m[1],
          one: unq(m[3]),
          other: unq(m[2]),
        });
        expect(en[m[1]]).toBeUndefined();
      }
    }
    expect(n).toBeGreaterThanOrEqual(30);
  });

  it('no count string left that reads "1 units" / "1 results" / "1 readings" / "1 orders" (plural-only key with count)', () => {
    const plainPlural = Object.entries(en).filter(
      ([k, v]) => !/_(one|other)$/.test(k) && /^\{\{count\}\} (units|results|readings|orders|items|patients|tests|notes)\b/.test(v),
    );
    expect(plainPlural).toEqual([]);
  });

  it('checkout: a 1-unit bill says "1 unit" in the badge and the item line', async () => {
    (useConfig as jest.Mock).mockReturnValue(
      testConfig({ billing: { keyValues: testKeyValues, modifierCodes: ['TST-MOD'] } as never }),
    );
    (usePatient as jest.Mock).mockReturnValue({ patient: fakePatient, isLoading: false, error: null });
    mocked.usePatientBill.mockReturnValue(
      tracked({
        data: {
          uuid: 'b1',
          status: 'PENDING',
          lineItems: [{ uuid: 'l2', billableService: 's2:Test modifier', quantity: 1, price: 10 }],
          payments: [],
        },
      }) as never,
    );
    mocked.useBillableServices.mockReturnValue(
      tracked({ data: [{ uuid: 's2', name: 'Test modifier', shortName: 'TST-MOD' }] }) as never,
    );
    mocked.usePaymentModes.mockReturnValue(tracked({ data: [] }) as never);
    window.history.replaceState(null, '', `/patient/${PATIENT_UUID}/checkout`);
    const { unmount } = render(
      <BrowserRouter>
        <Checkout patientUuid={PATIENT_UUID} />
      </BrowserRouter>,
    );
    expect(screen.getByTestId('balance-hero')).toHaveTextContent('1 unit');
    expect(screen.getByTestId('balance-hero')).not.toHaveTextContent('1 units');
    expect(screen.getByText(/^1 unit × /)).toBeInTheDocument();
    unmount();
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('TASK-0049 cold path: allergies paint before the patient-flags read answers', () => {
  const allergy: AllergyItem = { id: 'a1', allergen: 'Test-penicillin', reactions: ['Rash'], severity: 'severe', highCriticality: false };
  const base = (o: Partial<SafetyStripProps> = {}): SafetyStripProps => ({
    patientUuid: PATIENT_UUID,
    chartBasePath: '${openmrsSpaBase}patient/${patientUuid}/chart',
    criticalCodes: ['HH', 'LL', 'AA'],
    allergies: tracked({ data: [allergy] }),
    criticalResults: tracked({ data: [] }),
    flags: tracked({ isLoading: true }),
    ...o,
  });

  it('allergies and critical results show while flags load; flags fill their own row at the end', () => {
    const { rerender } = render(<SafetyStrip {...base()} />);
    expect(screen.getByText('Test-penicillin')).toBeInTheDocument();
    expect(screen.getByText(/No critical results/)).toBeInTheDocument();
    const slot = screen.getByTestId('flags-loading');
    expect(slot).toHaveTextContent('Checking patient flags…');
    expect(slot).toHaveAttribute('aria-busy', 'true');
    rerender(<SafetyStrip {...base({ flags: tracked({ data: [{ id: 'f1', message: 'Test flag: fall risk' }] as never }) })} />);
    expect(screen.queryByTestId('flags-loading')).not.toBeInTheDocument();
    expect(screen.getByText('Test flag: fall risk')).toBeInTheDocument();
    // the flags block is last in the card: nothing above it moved
    const card = screen.getByText('Test-penicillin').closest('section')!;
    expect(card.textContent!.indexOf('Test-penicillin')).toBeLessThan(card.textContent!.indexOf('Test flag: fall risk'));
  });

  it('never "No known allergies" (or "not recorded") before the allergy status answers', () => {
    const { rerender } = render(
      <SafetyStrip {...base({ allergies: tracked({ data: [] }), allergyStatusLoading: true, flags: tracked({ data: [] }) })} />,
    );
    expect(screen.queryByText('No known allergies')).not.toBeInTheDocument();
    expect(screen.queryByText('Allergies not recorded')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Loading allergies and alerts…')).toBeInTheDocument();
    rerender(<SafetyStrip {...base({ allergies: tracked({ data: [] }), allergyStatus: 'none' })} />);
    expect(screen.getByText('No known allergies')).toBeInTheDocument();
    expect(screen.getByTestId('flags-loading')).toBeInTheDocument();
  });

  it('recorded allergies do not wait for the status read', () => {
    render(<SafetyStrip {...base({ allergyStatusLoading: true, flags: tracked({ data: [] }) })} />);
    expect(screen.getByText('Test-penicillin')).toBeInTheDocument();
  });

  it('allergies still loading: skeleton, even if flags already answered', () => {
    render(<SafetyStrip {...base({ allergies: tracked({ isLoading: true }), flags: tracked({ data: [] }) })} />);
    expect(screen.queryByText('No known allergies')).not.toBeInTheDocument();
    expect(screen.queryByText('Allergies not recorded')).not.toBeInTheDocument();
    expect(screen.queryByTestId('flags-loading')).not.toBeInTheDocument();
  });

  it('a failed flags read still blocks the strip (unchanged): "Don\'t rely on this screen"', () => {
    render(<SafetyStrip {...base({ flags: tracked({ error: new Error('x') }) })} />);
    expect(screen.getByText(/Don't rely on this screen/)).toBeInTheDocument();
  });
});
