/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import fs from 'fs';
import path from 'path';
import { fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { ExtensionSlot, openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { FormFillView, type FormFillViewProps } from './chart/forms.component';
import { usePlainFormErrorsInPage } from './chart/form-errors';
import { bedModuleMissing, mapBeds, mapEmrConfig, mapWards, useWards } from './resources/ward.resource';
import { WardView, type WardViewProps, WardsView } from './screens/ward.component';
import { NoAccessView } from './shell/access-gate.component';
import { CriticalCheckIncomplete, useCheckedLine } from './components/paging-notes.component';
import VitalsSection from './patient-summary/vitals-section.component';
import type { VitalsSummary } from './resources/patient-summary.resource';
import type { PageInfo } from './resources/paging';
import { failed, ok } from './design-gallery/fixtures';
import { renderInApp } from './test-utils/render';
import { testConfig, tracked } from './test-utils/fixtures';

// Regression tests for BUG-0059..0063 (ui-tester, 2026-12-15). Synthetic data only.
const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => {
  fetchMock.mockReset();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { uuid: 'u-doc', display: 'doc' } });
});

// ---------------- BUG-0059 ----------------

describe('BUG-0059: clinical form offline: Save sends nothing, says why, keeps the answers', () => {
  const slot = ExtensionSlot as unknown as jest.Mock;
  const engineSubmit = jest.fn();
  // Stand-in for the server form engine: a form whose own submit handler would POST.
  function FakeEngine() {
    return (
      <form
        ref={(f) => {
          if (f && !f.dataset.wired) {
            f.dataset.wired = '1';
            f.addEventListener('submit', (e) => (e.preventDefault(), engineSubmit()));
          }
        }}
      >
        <label htmlFor="Ht">Taille</label>
        <input id="Ht" type="number" />
        <button type="submit">Save</button>
      </form>
    );
  }
  beforeEach(() => {
    engineSubmit.mockReset();
    slot.mockImplementation(() => <FakeEngine />);
  });
  afterEach(() => slot.mockReset());

  function setup(over: Partial<FormFillViewProps> = {}) {
    const props: FormFillViewProps = {
      patientUuid: 'p1',
      patient: { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14' } as FormFillViewProps['patient'],
      formUuid: 'f1',
      formName: 'Test Form 1',
      activeVisit: { uuid: 'v1', type: 'Facility Visit', started: '2026-12-05T09:00:00.000+0000' },
      online: true,
      canFill: true,
      onSaved: jest.fn(),
      onLeave: jest.fn(),
      ...over,
    };
    const r = renderInApp(<FormFillView {...props} />, '/patient/p1/forms/f1');
    const rerender = (p: Partial<FormFillViewProps>) =>
      r.rerender(
        <MemoryRouter initialEntries={['/patient/p1/forms/f1']}>
          <FormFillView {...props} {...p} />
        </MemoryRouter>,
      );
    return { props, rerender };
  }

  it('online: Save reaches the engine (nothing changed)', () => {
    setup();
    fireEvent.submit(screen.getByLabelText('Taille').closest('form')!);
    expect(engineSubmit).toHaveBeenCalledTimes(1);
  });

  it('offline mid-fill: the note uses the app banner words; Save is stopped before the engine; answers kept; back online Save works', async () => {
    const { rerender } = setup();
    const input = screen.getByLabelText('Taille') as HTMLInputElement;
    await userEvent.type(input, '172');
    rerender({ online: false });
    expect(screen.getByText('Offline. Your answers stay here. Saving needs a connection.')).toBeInTheDocument();
    expect(screen.queryByText(/can't be saved until/)).not.toBeInTheDocument();

    fireEvent.submit(input.closest('form')!);
    expect(engineSubmit).not.toHaveBeenCalled(); // no POST
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Not saved. Saving needs a connection.');
    expect(alert).toHaveTextContent("Your answers stay here. Tap Save again when you're back online.");
    expect(alert).not.toHaveTextContent(/critical/i);
    expect(screen.getByLabelText<HTMLInputElement>('Taille').value).toBe('172');

    rerender({ online: true });
    expect(screen.queryByText('Not saved. Saving needs a connection.')).not.toBeInTheDocument();
    fireEvent.submit(screen.getByLabelText('Taille').closest('form')!);
    expect(engineSubmit).toHaveBeenCalledTimes(1);
  });

  it('connection lost while the phone thought it was online: the engine toast "Failed to fetch" gets plain words', async () => {
    function Probe() {
      usePlainFormErrorsInPage(true);
      return null;
    }
    render(<Probe />);
    const toast = document.createElement('div');
    toast.textContent = 'Failed to fetch';
    document.body.appendChild(toast);
    await waitFor(() => expect(toast).toHaveTextContent('Not saved: saving needs a connection. Your answers stay here.'));
    toast.remove();
  });
});

// ---------------- BUG-0060 ----------------

describe('BUG-0060: Wards tell "bed management not installed" (404) apart from a server error', () => {
  const httpError = (status: number, message?: string) =>
    Object.assign(new Error(`http ${status}`), { response: { status }, responseBody: message ? { error: { message } } : undefined });

  it('bedModuleMissing: 404 or "Unknown resource" only', () => {
    expect(bedModuleMissing(httpError(404))).toBe(true);
    expect(bedModuleMissing(httpError(400, 'Unknown resource: admissionLocation'))).toBe(true);
    expect(bedModuleMissing(httpError(500))).toBe(false);
    expect(bedModuleMissing(httpError(503))).toBe(false);
    expect(bedModuleMissing(new TypeError('Failed to fetch'))).toBe(false);
    expect(bedModuleMissing(undefined)).toBe(false);
  });

  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>
  );

  it('500 on /admissionLocation: error + retry, no tag fallback, beds kept as a module', async () => {
    fetchMock.mockImplementation((url: string) =>
      url.includes('/admissionLocation') ? Promise.reject(httpError(500)) : Promise.resolve({ data: { results: [{ uuid: 'w1', display: 'Ward 1' }] } }),
    );
    const { result } = renderHook(() => useWards(), { wrapper });
    await waitFor(() => expect(result.current.error).toBeDefined());
    expect(result.current.bedsModule).toBe(true);
    expect(result.current.data).toBeUndefined();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/location?tag='))).toBe(false);
  });

  it('404 on /admissionLocation: the Admission Location tag list, no beds', async () => {
    fetchMock.mockImplementation((url: string) =>
      url.includes('/admissionLocation') ? Promise.reject(httpError(404)) : Promise.resolve({ data: { results: [{ uuid: 'w1', display: 'Ward 1' }] } }),
    );
    const { result } = renderHook(() => useWards(), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual([{ uuid: 'w1', name: 'Ward 1' }]));
    expect(result.current.bedsModule).toBe(false);
    expect(result.current.error).toBeUndefined();
  });

  it('Wards screen on a server error: "Wards didn\'t load" + Try again, no "not installed" line', async () => {
    const retry = jest.fn();
    renderInApp(
      <WardsView wards={{ ...failed(500), retry, bedsModule: true }} inpatients={ok([])} requests={ok([])} onOpen={jest.fn()} />,
      '/ward',
    );
    expect(screen.getByText("Wards didn't load. Try again.")).toBeInTheDocument();
    expect(screen.queryByText(/Bed management is not installed/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
  });

  it('ward with beds whose bed list failed: says so with Try again, and discharge waits (a bed is never dropped)', async () => {
    const wards = mapWards({ results: [{ ward: { uuid: 'w1', display: 'Ward 1' }, totalBeds: 4, occupiedBeds: 1 }] });
    const retry = jest.fn();
    const props: WardViewProps = {
      ward: wards[0],
      wards: ok(wards),
      inpatients: ok([{ patientUuid: 'p1', patientName: 'Asha Example', visitUuid: 'v1', wardUuid: 'w1' }]),
      requests: ok([]),
      beds: { ...failed(500), retry },
      showBeds: true,
      config: ok(
        mapEmrConfig({
          admissionEncounterType: { uuid: 'adm' },
          transferWithinHospitalEncounterType: { uuid: 'xfer' },
          exitFromInpatientEncounterType: { uuid: 'dis' },
          transferRequestEncounterType: { uuid: 'treq' },
          clinicianEncounterRole: { uuid: 'role' },
          dispositions: [{ type: 'TRANSFER', conceptCode: 'CIEL:167731' }],
          dispositionDescriptor: { dispositionSetConcept: { uuid: 'set' }, dispositionConcept: { uuid: 'disp' }, internalTransferLocationConcept: { uuid: 'loc' } },
        }),
      ),
      online: true,
      can: { admit: true, transfer: true, discharge: true },
      onAdmit: jest.fn(() => Promise.resolve()),
      onTransfer: jest.fn(() => Promise.resolve()),
      onDischarge: jest.fn(() => Promise.resolve()),
      now: new Date('2026-12-05T12:00:00Z'),
    };
    const r = renderInApp(<WardView {...props} />, '/ward/w1');
    expect(screen.getByText("Beds didn't load, so bed numbers are not shown and discharge waits. Try again.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Open Asha Example' }));
    const sheet = screen.getByRole('dialog', { name: 'Asha Example' });
    expect(within(sheet).queryByRole('button', { name: 'Discharge' })).not.toBeInTheDocument();
    r.unmount();
    // beds loaded: discharge is back
    const beds = mapBeds({ bedLayouts: [{ bedId: 2, bedUuid: 'b2', bedNumber: '2', status: 'OCCUPIED', patients: [{ uuid: 'p1' }] }] });
    renderInApp(<WardView {...props} beds={ok(beds)} />, '/ward/w1');
    expect(screen.queryByText(/Beds didn't load/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open Asha Example' }));
    expect(within(screen.getByRole('dialog', { name: 'Asha Example' })).getByRole('button', { name: 'Discharge' })).toBeInTheDocument();
  });
});

// ---------------- BUG-0061 ----------------

describe('BUG-0061: no-access page hides the stock O3 chrome (Help button) like every other phone screen', () => {
  it('marks <html data-amrs-shell> while shown (shell.scss phone rule), and clears it after', () => {
    document.documentElement.removeAttribute('data-amrs-shell');
    const { unmount } = render(<NoAccessView name="Test Persona" onSignOut={jest.fn()} />);
    expect(document.documentElement).toHaveAttribute('data-amrs-shell');
    unmount();
    expect(document.documentElement).not.toHaveAttribute('data-amrs-shell');
  });

  it('the shell rule it relies on hides the O3 help-menu app on phones', () => {
    const scss = fs.readFileSync(path.join(__dirname, 'shell/shell.scss'), 'utf8');
    expect(scss).toMatch(/:root\[data-amrs-shell\] #single-spa-application\\:\\@openmrs\\\/esm-help-menu-app-page-0/);
  });
});

// ---------------- BUG-0062 ----------------

describe('BUG-0062: module worklist names what was counted (critical values, not lab results)', () => {
  const page: PageInfo = { fetched: 2, total: 12, complete: false, capped: false, pageError: new Error('503') };

  it('checked line per source', () => {
    const ack = renderHook(() => useCheckedLine('ack')).result.current;
    const scan = renderHook(() => useCheckedLine('scan')).result.current;
    expect(ack(page)).toBe('Checked 2 of 12 critical values');
    expect(ack({ fetched: 1, complete: true, capped: false })).toBe('Checked 1 critical value');
    expect(scan(page)).toBe('Checked 2 of 12 lab results from the last 72 h');
    expect(renderHook(() => useCheckedLine()).result.current(page)).toBe('Checked 2 of 12 lab results from the last 72 h');
  });

  it('module path alert: critical values; scan path alert unchanged', () => {
    const { unmount } = render(<CriticalCheckIncomplete page={page} onRetry={jest.fn()} source="ack" />);
    let alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent("Couldn't check all critical values from the last 72 h");
    expect(alert).toHaveTextContent('Checked 2 of 12 critical values. The connection stopped while checking.');
    expect(alert).not.toHaveTextContent('lab results');
    unmount();
    render(<CriticalCheckIncomplete page={{ ...page, fetched: 10, total: 355 }} onRetry={jest.fn()} source="scan" />);
    alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent("Couldn't check all lab results from the last 72 h");
    expect(alert).toHaveTextContent('Checked 10 of 355 lab results from the last 72 h.');
  });
});

// ---------------- BUG-0063 ----------------

describe('BUG-0063: Latest vitals tiles wrap or stack at 200 % text', () => {
  it('the vitals tiles use the tile grid that drops to one column at large text', () => {
    render(
      <VitalsSection
        result={tracked<VitalsSummary>({
          data: {
            latest: {
              systolicBloodPressure: { id: 's', name: 'SBP', value: '128', unit: 'mmHg' },
              diastolicBloodPressure: { id: 'd', name: 'DBP', value: '78', unit: 'mmHg' },
              pulse: { id: 'p', name: 'Pulse', value: '92', unit: 'bpm' },
            },
            history: {},
            lastRecorded: new Date().toISOString(),
          },
        })}
        criticalCodes={['HH', 'LL']}
        staleHours={24}
        unitLabels={{}}
      />,
    );
    const grid = screen.getByTestId('vitals-tiles');
    expect(grid).toHaveClass('gridTiles');
    expect(grid).not.toHaveClass('grid2');
    expect(within(grid).getByText('128/78')).toBeInTheDocument();
    // the unit is its own element (a separate flex item that can wrap under the value)
    expect(within(grid).getByText('mmHg').tagName).toBe('SMALL');
  });

  it('kit CSS: tile value row wraps, unit can move under the value, grid track needs 8em (one column at 200 %)', () => {
    const scss = fs.readFileSync(path.join(__dirname, 'kit/kit.scss'), 'utf8');
    const block = (sel: string) => scss.slice(scss.indexOf(`${sel} {`), scss.indexOf('}', scss.indexOf(`${sel} {`)));
    expect(block('.tile .bignum')).toMatch(/flex-wrap: wrap/);
    expect(block('.tile .bignum')).toMatch(/min-width: 0/);
    expect(block('.tile .bignum')).toMatch(/overflow-wrap: anywhere/);
    expect(block('.gridTiles')).toMatch(/grid-template-columns: repeat\(auto-fill, minmax\(min\(100%, max\(8em, calc\(50% - 4px\)\)\), 1fr\)\)/);
  });
});
