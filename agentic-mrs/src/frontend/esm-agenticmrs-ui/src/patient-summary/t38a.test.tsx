/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import fs from 'fs';
import path from 'path';
import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig } from '@openmrs/esm-framework';
import { renderInApp } from '../test-utils/render';
import { testConfig, tracked } from '../test-utils/fixtures';
import AppShell from '../shell/app-shell.component';
import { uiStore } from '../assistant/assistant-store';
import PatientHeader from '../screens/patient-header.component';
import AllergySheet, { categoryFromWord } from './allergy-sheet.component';
import LatestLabsSection from './latest-labs-section.component';
import { isDrugOrder } from './care-plan-card.component';
import { CarePlanSectionView } from './care-plan-section.component';
import { GrowthSection } from '../chart/growth.component';
import {
  type GrowthTables,
  ageInDays,
  formatCentile,
  formatZ,
  growthResult,
  lmsAt,
  lmsZ,
  normalCdf,
  ordinal,
  valueAtZ,
} from '../chart/growth-lms';

// TASK-0038 Lane A (shell, summary, vitals, allergy sheet). Synthetic data only.
const fetchMock = openmrsFetch as jest.Mock;
const P = '0f000000-0000-4000-8000-000000000038';
const NOW = new Date('2026-12-09T12:00:00Z');
const KB: GrowthTables = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../../../../knowledgebase/clinical/growth-who.json'), 'utf8'),
);
const settled = async () => waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('dialog'));
const isolated = (ui: React.ReactElement) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>;
const patient = { name: [{ given: ['Test'], family: 'Child-Example' }], gender: 'female', birthDate: '2024-12-01', identifier: [{ value: 'T-38' }] };

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ data: { resourceType: 'Bundle', entry: [] } });
  (useConfig as jest.Mock).mockReturnValue(testConfig());
});

describe('#5 growth: WHO LMS (tables from the knowledgebase)', () => {
  it('knowledgebase file: draft, cited, every indicator for both sexes, no table numbers in code', () => {
    expect(KB.status).toBe('draft');
    expect(JSON.stringify((KB as unknown as { sources: Array<string> }).sources)).toMatch(/who\.int/);
    for (const ind of ['wfa', 'lhfa', 'bfa', 'hcfa'] as const) {
      expect(KB.tables[ind].M.length).toBeGreaterThan(50);
      expect(KB.tables[ind].F.length).toBeGreaterThan(50);
    }
    const src = fs.readFileSync(path.resolve(__dirname, '../chart/growth-lms.ts'), 'utf8');
    expect(src).not.toMatch(/3\.2322|3\.3464|49\.8842/); // WHO medians live in the knowledgebase only
  });

  it('LMS: z = 0 at the median, matches the WHO SD curves, restricted rule beyond ±3 for weight', () => {
    const birthGirl = lmsAt(KB.tables.wfa.F, 0)!;
    expect(lmsZ(birthGirl.M, birthGirl, true)).toBeCloseTo(0, 6);
    // WHO weight-for-age girls 24 months: -2 SD = 9.0 kg, +2 SD = 14.8 kg (WHO simplified field tables)
    const g24 = lmsAt(KB.tables.wfa.F, 730)!;
    expect(lmsZ(9.0, g24, true)).toBeCloseTo(-2, 1);
    expect(lmsZ(14.8, g24, true)).toBeCloseTo(2, 1);
    // restricted: exactly 3 at the +3 SD curve, continuous beyond
    const sd3 = valueAtZ(g24, 3);
    expect(lmsZ(sd3, g24, true)).toBeCloseTo(3, 6);
    expect(lmsZ(sd3 + (sd3 - valueAtZ(g24, 2)), g24, true)).toBeCloseTo(4, 6);
    // WHO 2007 height-for-age boys 10 y (120 months): median 137.8 cm
    expect(lmsAt(KB.tables.lhfa.M, Math.round(120 * 30.4375))!.M).toBeCloseTo(137.8, 1);
    expect(lmsAt(KB.tables.wfa.M, 99999)).toBeUndefined(); // weight-for-age ends at 10 y
  });

  it('centile, words and formatting', () => {
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    expect(normalCdf(-1.880794)).toBeCloseTo(0.03, 4);
    expect(formatCentile(42.4)).toBe('42');
    expect(formatCentile(0.05)).toBe('<0.1');
    expect(formatCentile(99.5)).toBe('99.5');
    expect(formatZ(-1.24)).toBe('−1.2');
    expect(formatZ(0.36)).toBe('+0.4');
    expect(ordinal(3)).toBe('3rd');
    expect(ordinal(97)).toBe('97th');
    expect(ageInDays('2024-12-01', '2026-12-01T10:00:00Z')).toBe(730);
    // child K (synthetic): F 2 y, 15.5 kg -> above the 97th centile (word flag from the knowledgebase cut-off)
    const r = growthResult(KB, 'wfa', 'F', 730, 15.5)!;
    expect(r.flag).toBe('high');
    expect(growthResult(KB, 'wfa', 'F', 730, 11.5)!.flag).toBeNull();
  });

  it('summary: a child gets weight-, height- and BMI-for-age with centile words; an adult gets no growth section', async () => {
    const latest = {
      weight: { value: '15.5', unit: 'kg', effective: '2026-12-01T10:00:00Z' },
      height: { value: '86', unit: 'cm', effective: '2026-12-01T10:00:00Z' },
      bmi: { value: '16.4', unit: 'kg/m2', effective: '2026-12-01T10:00:00Z' },
    };
    const { unmount } = renderInApp(isolated(<GrowthSection patientUuid={P} patient={patient} latest={latest} now={NOW} onOpenChart={jest.fn()} />), `/patient/${P}/summary`);
    const list = await screen.findByRole('list', { name: 'Growth, WHO centiles' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^Weight-for-age15\.5 kg.*Centile [\d.>]+z \+\d\.\dAbove 97th centile$/),
      expect.stringMatching(/^Height-for-age86 cm.*Centile \d+z [+−]/),
      expect.stringMatching(/^BMI-for-age16\.4.*Centile \d+z [+−]/),
    ]);
    expect(screen.getByRole('button', { name: 'Open growth chart' })).toBeInTheDocument();
    unmount();
    renderInApp(isolated(<GrowthSection patientUuid={P} patient={{ ...patient, birthDate: '1990-01-01' }} latest={latest} now={NOW} />), `/patient/${P}/summary`);
    expect(screen.queryByText('Growth')).not.toBeInTheDocument();
  });
});

describe('BUG-0042: summary growth without `now` (as the summary renders it) still shows head circumference', () => {
  it('requests the HC observations and shows Head circumference-for-age', async () => {
    const day = 86400000;
    const birth = new Date(Date.now() - 450 * day).toISOString().slice(0, 10); // ~15 months, real clock (no `now`)
    const taken = new Date(Date.now() - day).toISOString();
    const hcUuid = KB.concepts!.head_circumference!.uuid;
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve({
        data: url.includes(`code=${hcUuid}`)
          ? { resourceType: 'Bundle', entry: [{ resource: { resourceType: 'Observation', id: 'hc1', status: 'final', code: { coding: [{ code: hcUuid }], text: 'Head circumference' }, effectiveDateTime: taken, valueQuantity: { value: 45.5, unit: 'cm' } } }] }
          : { resourceType: 'Bundle', entry: [] },
      }),
    );
    const latest = { weight: { value: '10', unit: 'kg', effective: taken } };
    renderInApp(isolated(<GrowthSection patientUuid={P} patient={{ ...patient, birthDate: birth }} latest={latest} />), `/patient/${P}/summary`);
    const list = await screen.findByRole('list', { name: 'Growth, WHO centiles' });
    await waitFor(() => expect(within(list).getByText(/Head circumference-for-age/)).toBeInTheDocument());
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes(`code=${hcUuid}`))).toBe(true);
    expect(within(list).getAllByRole('listitem').map((r) => r.textContent)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^Head circumference-for-age45\.5 cm.*Centile/)]),
    );
  });
});

describe('#3 #4 #9 shell', () => {
  it('#4: the app bar drops the name crumb when the screen shows the patient banner; other screens keep it', () => {
    const { unmount } = renderInApp(
      <AppShell title="Orders" crumb="TEST CHILD-EXAMPLE" back={{ label: 'Back', to: -1 }}>
        <PatientHeader patientUuid={P} patient={patient} />
      </AppShell>,
      `/patient/${P}/orders`,
    );
    expect(within(screen.getByRole('banner')).queryByText('TEST CHILD-EXAMPLE')).not.toBeInTheDocument();
    expect(screen.getByTestId('patient-banner-compact')).toHaveTextContent('Test Child-Example');
    unmount();
    renderInApp(<AppShell title="Tasks" crumb="Outpatient Clinic">x</AppShell>, '/tasks');
    expect(within(screen.getByRole('banner')).getByText('Outpatient Clinic')).toBeInTheDocument();
  });

  it('#9: only the current tab is selected (aria-current); the Assistant is not, and its pill fills only when open', () => {
    renderInApp(<AppShell title="Orders">x</AppShell>, `/patient/${P}/orders`);
    const nav = screen.getByRole('navigation', { name: 'Patient navigation' });
    const current = within(nav).getAllByRole('link').filter((a) => a.getAttribute('aria-current') === 'page');
    expect(current.map((a) => a.textContent)).toEqual(['Orders']);
    const assistant = within(nav).getByRole('button', { name: 'Ask the assistant' });
    expect(assistant).not.toHaveAttribute('aria-current');
    expect(assistant).toHaveAttribute('aria-expanded', 'false');
  });

  it('#3: labels wider than their slot switch the bar to icons; the words stay the accessible names', () => {
    const sw = jest.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-seg-label') ? 200 : 0;
    });
    const cw = jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => 54);
    renderInApp(<AppShell title="Summary">x</AppShell>, `/patient/${P}/summary`);
    const nav = screen.getByRole('navigation', { name: 'Patient navigation' });
    expect(nav).toHaveAttribute('data-fit', 'icons');
    expect(within(nav).getByRole('link', { name: 'Summary' })).toHaveAttribute('aria-current', 'page');
    sw.mockRestore();
    cw.mockRestore();
  });

  it('#19: Care team is in the Clinical group; Sign out sits in the account area at the top and still asks first', async () => {
    renderInApp(<AppShell title="Orders" back={{ label: 'Back', to: -1 }}>x</AppShell>, `/patient/${P}/orders`);
    act(() => uiStore.openDrawer());
    const dialog = await screen.findByRole('dialog', { name: 'Menu' });
    const clinical = within(dialog).getByRole('region', { name: 'This patient · Clinical' });
    expect(within(clinical).getByRole('link', { name: /Care team/ })).toHaveAttribute('href', expect.stringContaining('/summary#careteam'));
    const signOut = within(dialog).getByTestId('menu-sign-out');
    const firstNavLink = within(dialog).getAllByRole('link')[0];
    expect(signOut.compareDocumentPosition(firstNavLink) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await userEvent.click(signOut);
    expect(await screen.findByRole('dialog', { name: 'Sign out of AgenticMRS on this phone?' })).toBeInTheDocument();
    act(() => uiStore.closeDrawer());
  });
});

describe('#11 care plan, #12 latest labs', () => {
  it('#11: active drug orders are not "upcoming"; sub-head actions are the section pill (secondary)', () => {
    expect(isDrugOrder({ uuid: 'o', type: 'Drug Order', name: 'Test-amox', orderTypeUuid: 'drug-t' }, 'drug-t')).toBe(true);
    expect(isDrugOrder({ uuid: 'o', type: 'Test Order', name: 'CBC', orderTypeUuid: 'test-t' }, 'drug-t')).toBe(false);
    expect(isDrugOrder({ uuid: 'o', type: 'Drug Order', name: 'X' })).toBe(true);
    render(
      <CarePlanSectionView
        part="plan"
        orders={tracked({ data: [] })}
        appointments={tracked({ data: [] })}
        seen={tracked({ data: [] })}
        shown={3}
        online
        onSeeOrders={jest.fn()}
        onAddOrder={jest.fn()}
        onSeeVisits={jest.fn()}
        onBookVisit={jest.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Add order' }).className).toMatch(/secondary/);
    expect(screen.getByRole('button', { name: 'Book appointment' }).className).toMatch(/secondary/);
  });

  it('#12: one shared time goes in the head, not on every row', async () => {
    const entry = (id: string, v: number) => ({
      resource: { resourceType: 'Observation', id, code: { text: `Test-${id}` }, valueQuantity: { value: v, unit: 'mmol/L' }, effectiveDateTime: '2026-12-08T15:35:00Z' },
    });
    fetchMock.mockResolvedValue({ data: { resourceType: 'Bundle', entry: [entry('a', 1), entry('b', 2)] } });
    renderInApp(isolated(<LatestLabsSection patientUuid={P} criticalCodes={['HH']} lookback={50} onAll={jest.fn()} now={NOW} />));
    const list = await screen.findByRole('list', { name: 'Latest lab results, flagged first' });
    expect(within(list).queryByText('15:35')).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: /Latest labs/ })).toHaveTextContent('Yesterday · 15:35');
  });
});

describe('#17 allergen category', () => {
  const allergens = tracked({ data: [{ uuid: 'a2', display: 'Test-peanut', type: 'FOOD' as const }] });
  const reactions = tracked({ data: [{ uuid: 'r1', display: 'Rash' }] });

  it('free text cannot be saved without a category; Other is offered; a coded peanut preselects Food', async () => {
    const onSave = jest.fn(() => Promise.resolve());
    render(<AllergySheet open onClose={jest.fn()} online existing={[]} allergens={allergens} reactions={reactions} onSave={onSave} />);
    const dialog = await screen.findByRole('dialog', { name: 'Add allergy' });
    await settled();
    await userEvent.type(within(dialog).getByLabelText('Search allergens'), 'Test latex');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Use "Test latex" as written' }));
    const cat = within(dialog).getByRole('radiogroup', { name: 'Category' });
    expect(within(cat).getAllByRole('radio').map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false', 'false']);
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Mild' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(within(dialog).getByText('Choose a category.')).toBeInTheDocument();
    await userEvent.click(within(cat).getByRole('radio', { name: 'Other' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ freeText: 'Test latex', freeTextType: 'OTHER' }));
  });

  it('coded allergen: the concept list type is preselected; draft category words map, unknown words do not', async () => {
    render(<AllergySheet open onClose={jest.fn()} online existing={[]} allergens={allergens} reactions={reactions} onSave={jest.fn()} />);
    const dialog = await screen.findByRole('dialog', { name: 'Add allergy' });
    await settled();
    await userEvent.type(within(dialog).getByLabelText('Search allergens'), 'peanut');
    await userEvent.click(within(dialog).getByRole('radio', { name: /Test-peanut/ }));
    await waitFor(() => expect(within(dialog).getByRole('radio', { name: /Food/ })).toHaveAttribute('aria-checked', 'true'));
    expect(categoryFromWord('Medicine')).toBe('DRUG');
    expect(categoryFromWord('food')).toBe('FOOD');
    expect(categoryFromWord('environmental')).toBe('ENVIRONMENT');
    expect(categoryFromWord('latex')).toBeUndefined();
  });
});

describe('#12 units on the summary (Lane B formatter)', () => {
  it('Latest labs show ×10³/µL, never "10^" or "uL", and the row name says the unit in words', async () => {
    fetchMock.mockResolvedValue({
      data: { resourceType: 'Bundle', entry: [{ resource: { resourceType: 'Observation', id: 'p', code: { text: 'Test-platelets' }, valueQuantity: { value: 261, unit: '10^3/uL' }, effectiveDateTime: '2026-12-08T15:35:00Z' } }] },
    });
    renderInApp(isolated(<LatestLabsSection patientUuid={P} criticalCodes={['HH']} lookback={50} onAll={jest.fn()} now={NOW} />));
    const list = await screen.findByRole('list', { name: 'Latest lab results, flagged first' });
    expect(list).toHaveTextContent('261 ×10³/µL');
    expect(list.textContent).not.toMatch(/10\^|uL/);
    expect(within(list).getByRole('button', { name: /261 thousand per microlitre/ })).toBeInTheDocument();
  });
});
