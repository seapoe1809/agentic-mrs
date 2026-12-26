/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0340: Medicines › Due in one tap from the chart summary (dose recorders only, no layout shift).
// BUG-0341: the Due safety strip flags an out-of-date child weight with the knowledgebase limits. Synthetic data only.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { PATIENT_UUID, setOnline, testConfig, tracked } from './test-utils/fixtures';
import { BUTTON_PRIVILEGES } from './shell/button-privileges';
import { resetMarMissingCache } from './resources/mar.resource';
import { SummaryLoadPhaseContext } from './patient-summary/summary-load-phase';
import MedicinesDueEntry from './patient-summary/medicines-due-entry.component';
import { MedicinesDue, SafetyStrip, useMarFeature } from './chart/medicines-due.component';
import { PaediatricWeightLine, weightAge } from './chart/paediatric-dose.component';

const fetchMock = openmrsFetch as jest.Mock;
const configMock = useConfig as jest.Mock;
const sessionMock = useSession as jest.Mock;

const REPO = path.resolve(__dirname, '../../../..');
const readJson = (f: string) => JSON.parse(fs.readFileSync(path.join(REPO, f), 'utf8'));
const buttons = readJson('knowledgebase/ui/buttons.json');
const personas = ['doctor', 'nurse', 'midlevel', 'pharmacist', 'lab_tech', 'clerk'].map((f) => readJson(`knowledgebase/ui/${f}.json`));
const KB_BUTTONS = {
  default: buttons.default,
  defaults: Object.fromEntries(buttons.buttons.filter((b: { default?: number }) => b.default === 0 || b.default === 1).map((b: { id: string; default: number }) => [b.id, b.default])),
  personas: personas.map((p) => ({ id: p.id, roles: p.roles, show: p.show, order_policy: p.order_policy, note_policy: p.note_policy })),
};
const PRIVS = BUTTON_PRIVILEGES['medicine.administer'][0];
const signIn = (role: string, privileges: ReadonlyArray<string>) =>
  sessionMock.mockReturnValue({
    authenticated: true,
    user: { uuid: `u-${role}`, display: role, roles: [{ display: role }], privileges: privileges.map((display) => ({ display })) },
  });
const swr = (ui: React.ReactElement) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>;
const answer = (counts: object, over: object = {}) => ({ data: { patient: PATIENT_UUID, configured: true, warnings: [], counts, results: [], ...over } });

beforeEach(() => {
  setOnline(true);
  resetMarMissingCache();
  fetchMock.mockReset();
  configMock.mockReturnValue(testConfig({ buttons: KB_BUTTONS } as never));
  signIn('Organizational: Nurse', PRIVS);
});

describe('BUG-0340 summary › Medicines due', () => {
  const entry = () => renderInApp(swr(<MedicinesDueEntry patientUuid={PATIENT_UUID} />), `/patient/${PATIENT_UUID}/summary`);

  it('nurse: one tap opens Medicines › Due; the same single row before and after the counts load', async () => {
    let reply: (v: unknown) => void = () => undefined;
    fetchMock.mockReturnValue(new Promise((r) => (reply = r)));
    entry();
    const row = screen.getByRole('button', { name: /Medicines due/ });
    expect(row).toHaveTextContent('Checking doses…');
    const shape = () => [...row.querySelectorAll('*')].map((e) => `${e.tagName}.${e.className}`);
    const before = shape();
    reply(answer({ overdue: 1, due_now: 2, no_set_times: 1 }));
    await waitFor(() => expect(row).toHaveTextContent('3 due · 1 overdue · 1 no set times'));
    expect(screen.getByRole('button', { name: /Medicines due/ })).toBe(row);
    expect(shape()).toEqual(before);
    await userEvent.click(row);
    expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${PATIENT_UUID}/medicines?view=due`);
  });

  it('usable while the count is loading, when nothing is due, when the read fails and offline', async () => {
    fetchMock.mockResolvedValue(answer({}));
    const a = entry();
    expect(await screen.findByText('No doses due now.')).toBeInTheDocument();
    a.unmount();
    fetchMock.mockRejectedValue({ response: { status: 500 } });
    const b = entry();
    expect(await screen.findByText("Doses due didn't load. Tap to open.")).toBeInTheDocument();
    b.unmount();
    setOnline(false);
    entry();
    expect(screen.getByText("Offline. Can't check doses due.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Medicines due/ }));
    expect(screen.getByTestId('location')).toHaveTextContent('medicines?view=due');
  });

  it.each([
    ['nurse without Administer Medications', 'Organizational: Nurse', PRIVS.filter((p) => p !== 'AgenticMRS: Administer Medications')],
    ['pharmacist (switch 0), even with the privileges', 'Inventory Dispensing', PRIVS],
  ])('%s: no row and no request', (_n, role, privs) => {
    signIn(role, privs);
    entry();
    expect(screen.queryByText('Medicines due')).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('the read waits for the summary step 2; the row is already there', () => {
    renderInApp(
      swr(
        <SummaryLoadPhaseContext.Provider value={{ secondary: false, later: false }}>
          <MedicinesDueEntry patientUuid={PATIENT_UUID} />
        </SummaryLoadPhaseContext.Provider>,
      ),
    );
    expect(screen.getByRole('button', { name: /Medicines due/ })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('404 (module older than 1.7.0): the row goes, and stays away for the session', async () => {
    fetchMock.mockRejectedValue({ response: { status: 404 } });
    const a = entry();
    await waitFor(() => expect(screen.queryByText('Medicines due')).not.toBeInTheDocument());
    a.unmount();
    entry();
    expect(screen.queryByText('Medicines due')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('SEC-REVIEW-2026-12-22 S1: the row never reads as "nothing due" when the doses are not known', () => {
  const NOTHING = 'No doses due now.';
  const ui = <MedicinesDueEntry patientUuid={PATIENT_UUID} />;
  const row = () => screen.getByRole('button', { name: /Medicines due/ });
  const shape = () => [...row().querySelectorAll('*')].map((e) => `${e.tagName}.${e.className}`);
  afterEach(() => jest.useRealTimers());

  it('rules not loaded (configured: false): says so, same DOM; still opens the Due screen', async () => {
    fetchMock.mockResolvedValue(answer({ overdue: 0, due_now: 0 }, { configured: false }));
    renderInApp(swr(ui));
    const before = shape();
    expect(await screen.findByText("Can't show doses due. Not set up yet.")).toBeInTheDocument();
    expect(screen.queryByText(NOTHING)).not.toBeInTheDocument();
    expect(shape()).toEqual(before);
    await userEvent.click(row());
    expect(screen.getByTestId('location')).toHaveTextContent('medicines?view=due');
  });

  it('a refresh that fails, or going offline, replaces "No doses due now."', async () => {
    jest.useFakeTimers();
    fetchMock.mockResolvedValue(answer({ overdue: 0, due_now: 0 }));
    renderInApp(swr(ui));
    await act(() => jest.advanceTimersByTimeAsync(10));
    expect(row()).toHaveTextContent(NOTHING);
    const before = shape();
    fetchMock.mockRejectedValue({ response: { status: 500 } });
    await act(() => jest.advanceTimersByTimeAsync(61_000));
    expect(row()).toHaveTextContent("Doses due didn't load. Tap to open.");
    expect(row()).not.toHaveTextContent(NOTHING);
    setOnline(false);
    act(() => void window.dispatchEvent(new Event('offline')));
    expect(row()).toHaveTextContent("Offline. Can't check doses due.");
    expect(shape()).toEqual(before);
  });

  it('no answer to the refresh: after 2 minutes the old line goes', async () => {
    jest.useFakeTimers();
    fetchMock.mockResolvedValue(answer({ overdue: 0, due_now: 0 }));
    renderInApp(swr(ui));
    await act(() => jest.advanceTimersByTimeAsync(10));
    expect(row()).toHaveTextContent(NOTHING);
    fetchMock.mockReturnValue(new Promise(() => undefined));
    await act(() => jest.advanceTimersByTimeAsync(151_000));
    expect(row()).toHaveTextContent('Checking doses…');
  });

  it('opened again with an old list in the cache: "Checking doses…" until the new answer', async () => {
    jest.useFakeTimers();
    const cache = new Map();
    const again = () =>
      renderInApp(<SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>{ui}</SWRConfig>);
    fetchMock.mockResolvedValue(answer({ overdue: 0, due_now: 0 }));
    const a = again();
    await act(() => jest.advanceTimersByTimeAsync(10));
    expect(row()).toHaveTextContent(NOTHING);
    a.unmount();
    jest.setSystemTime(Date.now() + 10 * 60_000);
    let reply: (v: unknown) => void = () => undefined;
    fetchMock.mockReturnValue(new Promise((r) => (reply = r)));
    again();
    expect(row()).toHaveTextContent('Checking doses…');
    reply(answer({ overdue: 1, due_now: 0 }));
    await act(() => jest.advanceTimersByTimeAsync(10));
    expect(row()).toHaveTextContent('1 due · 1 overdue');
  });

  it('a one-time dose ordered before the period (no slot, not in the counts) is still named', async () => {
    fetchMock.mockResolvedValue(answer({ overdue: 0, due_now: 0 }, { results: [{ order: 'o1', kind: 'ONE_TIME', slots: [], records: [] }] }));
    renderInApp(swr(ui));
    expect(await screen.findByText('1 one-time')).toBeInTheDocument();
    expect(screen.queryByText(NOTHING)).not.toBeInTheDocument();
  });

  it('Due screen, rules not loaded: says doses cannot be shown, not "No active medicines"', async () => {
    fetchMock.mockImplementation((url: string) => Promise.resolve(url.includes('/agenticmrs/mar') ? answer({}, { configured: false }) : { data: { entry: [], results: [] } }));
    const Panel = () => <MedicinesDue patientUuid={PATIENT_UUID} visit={null} feature={useMarFeature(PATIENT_UUID)} online />;
    renderInApp(swr(<Panel />));
    expect(await screen.findByText('Recording doses is not set up on this server yet. Ask your system administrator.')).toBeInTheDocument();
    expect(screen.getByText("Doses due can't be shown here. See All medicines for the active orders.")).toBeInTheDocument();
    expect(screen.queryByText(/No active medicines/)).not.toBeInTheDocument();
  });
});

describe('BUG-0341 a child’s out-of-date weight', () => {
  const NOW = new Date('2026-12-22T10:00:00Z');
  const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();
  // not the knowledgebase numbers: the limits must come from the config
  const limits = { under1Year: 3, from1Year: 12 };
  const CHILD = '2014-03-01';
  const INFANT = '2026-06-01';
  const weigh = (at: string | null) =>
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve({ data: { entry: at && url.includes('code=5089') ? [{ resource: { id: 'w', valueQuantity: { value: 48.8, unit: 'kg' }, effectiveDateTime: at } }] : [] } }),
    );
  const strip = (birthDate: string) =>
    render(swr(<SafetyStrip patientUuid={PATIENT_UUID} birthDate={birthDate} allergies={tracked({ data: [] }) as never} now={NOW} />));

  beforeEach(() => configMock.mockReturnValue(testConfig({ paediatric: { weightMaxAgeDays: limits } })));

  it('the build step copies the limits from the knowledgebase', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amrs-kb-'));
    try {
      const out = path.join(dir, 'ui.json');
      execFileSync(process.execPath, [path.join(REPO, 'src/frontend/esm-agenticmrs-ui/tools/kb-frontend-config.mjs'), out]);
      const kb = readJson('knowledgebase/clinical/medication-administration.json').paediatric.weight_max_age_days;
      expect(JSON.parse(fs.readFileSync(out, 'utf8'))['@agenticmrs/esm-agenticmrs-ui'].paediatric).toEqual({
        weightMaxAgeDays: { under1Year: kb.under_1_year, from1Year: kb.default },
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('weightAge: the limit by age, elapsed time as the server; no limits loaded = flagged unless from today', () => {
    expect(weightAge({ at: daysAgo(12), birthDate: CHILD, limits, now: NOW })).toEqual({ ageDays: 12, old: false });
    expect(weightAge({ at: daysAgo(12.1), birthDate: CHILD, limits, now: NOW })).toEqual({ ageDays: 12, old: true });
    expect(weightAge({ at: daysAgo(4), birthDate: CHILD, limits, now: NOW }).old).toBe(false);
    expect(weightAge({ at: daysAgo(4), birthDate: INFANT, limits, now: NOW }).old).toBe(true);
    expect(weightAge({ at: daysAgo(4), limits, now: NOW }).old).toBe(true); // S5: age not known = the shorter limit
    expect(weightAge({ at: daysAgo(4), birthDate: 'unknown', limits, now: NOW }).old).toBe(true);
    expect(weightAge({ at: daysAgo(2), limits, now: NOW }).old).toBe(false);
    expect(weightAge({ at: daysAgo(1), birthDate: CHILD, now: NOW }).old).toBe(true);
    expect(weightAge({ at: daysAgo(0), birthDate: CHILD, now: NOW }).old).toBe(false);
  });

  it('old weight: warning with the age and the year', async () => {
    weigh('2026-01-20T10:00:00Z');
    strip(CHILD);
    const s = screen.getByTestId('mar-safety-strip');
    const title = await within(s).findByText('Weight 48.8 kg · 336 days old (20 Jan 2026). Weigh the child before weight-based doses.');
    expect(title.closest('[role="status"]')).toHaveTextContent(/warning/i);
  });

  it('an infant uses the shorter limit; the same weight is fine for an older child', async () => {
    weigh(daysAgo(4));
    const a = strip(INFANT);
    expect(await screen.findByText(/^Weight 48\.8 kg · 4 days old/)).toBeInTheDocument();
    a.unmount();
    strip(CHILD);
    await waitFor(() => expect(screen.getByTestId('mar-safety-strip')).toHaveTextContent('Weight 48.8 kg · 18 Dec 2026 (4 days ago)'));
    expect(screen.queryByText(/Weigh the child/)).not.toBeInTheDocument();
  });

  it('no weight keeps its own warning; a failed read does not say "no weight"', async () => {
    weigh(null);
    const a = strip(CHILD);
    expect(await screen.findByText('No weight recorded. Weigh the child before weight-based doses.')).toBeInTheDocument();
    a.unmount();
    fetchMock.mockImplementation((url: string) => (url.includes('code=5089') ? Promise.reject({ response: { status: 500 } }) : Promise.resolve({ data: { entry: [] } })));
    strip(CHILD);
    expect(await screen.findByText("The child's weight didn't load.")).toBeInTheDocument();
    expect(screen.queryByText(/No weight recorded/)).not.toBeInTheDocument();
  });

  it('the dose sheet line follows the same limits', async () => {
    weigh(new Date(Date.now() - 20 * 86_400_000).toISOString());
    render(swr(<PaediatricWeightLine patientUuid={PATIENT_UUID} birthDate={CHILD} dose="5" doseUnit="mg" />));
    expect(await screen.findByText('Weight is 20 days old. Weigh again before dosing.')).toBeInTheDocument();
  });

  it('S5: the server says child, no birth date on the phone: shorter limit; neither says child: no weight line (as the server)', async () => {
    weigh(daysAgo(4));
    const show = (warnings: Array<string>) =>
      render(swr(<SafetyStrip patientUuid={PATIENT_UUID} due={{ patient: PATIENT_UUID, configured: true, warnings, counts: {}, results: [] }} allergies={tracked({ data: [] }) as never} now={NOW} />));
    const a = show(['PAEDIATRIC']);
    expect(await screen.findByText(/^Weight 48\.8 kg · 4 days old/)).toBeInTheDocument();
    a.unmount();
    show([]);
    expect(screen.getByTestId('mar-safety-strip')).not.toHaveTextContent('Weight');
  });

  it('an adult: no weight line, no weight request', () => {
    weigh(daysAgo(400));
    strip('1980-01-01');
    expect(screen.getByTestId('mar-safety-strip')).not.toHaveTextContent('Weight');
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('code=5089'))).toBe(false);
  });
});
