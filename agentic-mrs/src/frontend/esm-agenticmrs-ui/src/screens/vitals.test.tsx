/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { within, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useConfig, useSession } from '@openmrs/esm-framework';
import { VitalsView, draftToForm, parseNumber, unitLabel } from './vitals.component';
import { failed, loading, ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';
import type { VitalsConceptConfig } from '../config-schema';
import type { ConceptRange } from '../resources/vitals.resource';
import { normalizeFlowsheet } from '../resources/flowsheet.resource';
import { TEST_FLOWSHEET } from '../test-utils/flowsheet-fixture';

// Test-only placeholder ranges, shaped like /conceptreferencerange; real ranges come from the backend.
const concepts = {
  systolicBloodPressure: 'c-sys',
  diastolicBloodPressure: 'c-dia',
  pulse: 'c-pulse',
  temperature: 'c-temp',
  respiratoryRate: 'c-rr',
  oxygenSaturation: 'c-spo2',
  weight: 'c-wt',
  height: 'c-ht',
  bmi: 'c-bmi',
} as VitalsConceptConfig;
const range = (
  concept: string,
  units: string,
  lowNormal: number,
  hiNormal: number,
  lowCritical: number,
  hiCritical: number,
  lowAbsolute: number,
  hiAbsolute: number,
  allowDecimal = true,
): ConceptRange => ({
  concept,
  units,
  lowNormal,
  hiNormal,
  lowCritical,
  hiCritical,
  lowAbsolute,
  hiAbsolute,
  allowDecimal,
});
const ranges = {
  'c-pulse': range('c-pulse', 'beats/min', 10, 20, 5, 30, 0, 50, false),
  'c-temp': range('c-temp', 'DEG C', 10, 20, 5, 30, 0, 50),
  'c-sys': range('c-sys', 'mmHg', 10, 20, 5, 30, 0, 50, false),
  'c-dia': range('c-dia', 'mmHg', 10, 20, 5, 30, 0, 50, false),
};

function setup(over: Partial<React.ComponentProps<typeof VitalsView>> = {}) {
  const onSave = jest.fn(() => Promise.resolve());
  renderInApp(
    <VitalsView
      patientUuid="p1"
      patient={{
        name: [{ given: ['Asha'], family: 'Example' }],
        gender: 'female',
        birthDate: '1991-02-14',
        identifier: [{ value: 'TEST-000123' }],
      }}
      visit={ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-03T08:00:00Z' })}
      allergies={ok([{ id: 'a', allergen: 'Penicillin', reactions: [], severity: 'severe', highCriticality: true }])}
      latest={ok({ latest: {}, history: {} })}
      ranges={ok(ranges)}
      concepts={concepts}
      unitLabels={{ 'DEG C': '°C', 'beats/min': 'bpm' }}
      chartBasePath="${openmrsSpaBase}patient/${patientUuid}/chart"
      online
      onSave={onSave}
      {...over}
    />,
    '/patient/p1/vitals',
  );
  return { onSave };
}

beforeEach(() => {
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
});

describe('Vitals capture', () => {
  it('numeric keypad fields with human-friendly units; allergy reminder stays visible', () => {
    setup();
    const temp = screen.getByLabelText('Temperature, °C');
    expect(temp).toHaveAttribute('inputmode', 'decimal');
    expect(screen.getByLabelText('Pulse, bpm')).toBeInTheDocument();
    expect(screen.queryByText('DEG C')).not.toBeInTheDocument();
    expect(screen.getByText('Allergies: Penicillin (severe)')).toBeInTheDocument();
  });

  it('normal value: no badge; saves only when the human taps Save', async () => {
    const { onSave } = setup();
    await userEvent.type(screen.getByLabelText('Pulse, bpm'), '15');
    expect(onSave).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onSave).toHaveBeenCalledWith({ pulse: 15 });
  });

  it('abnormal: High badge (icon + word), does not block', async () => {
    const { onSave } = setup();
    await userEvent.type(screen.getByLabelText('Temperature, °C'), '25');
    expect(screen.getByText('High')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onSave).toHaveBeenCalledWith({ temperature: 25 });
  });

  it('critical: Save opens one "Values checked" sheet (+1 tap, J4.4; TASK-0039 #3)', async () => {
    const { onSave } = setup();
    await userEvent.type(screen.getByLabelText('Pulse, bpm'), '35');
    expect(screen.getByTestId('crit-pulse')).toHaveTextContent('Critical high35 bpm');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByText('Error')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText('Check this value')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Values checked, save' }));
    expect(onSave).toHaveBeenCalledWith({ pulse: 35 });
  });

  it('critical: "Check again" closes the sheet and saves nothing', async () => {
    const { onSave } = setup();
    await userEvent.type(screen.getByLabelText('Pulse, bpm'), '35');
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    await userEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(screen.queryByText('Check this value')).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('outside the absolute range or not whole: blocked with a fix-it message', async () => {
    const { onSave } = setup();
    await userEvent.type(screen.getByLabelText('Temperature, °C'), '60');
    expect(screen.getByText("60 °C can't be right. Check the reading and enter it again.")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Pulse, bpm'), '15.5');
    expect(screen.getByText('Enter a whole number.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onSave).not.toHaveBeenCalled();
  });

  it('nothing entered: asks for at least one value', async () => {
    const { onSave } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText('Enter at least one vital sign.')).toBeInTheDocument();
  });

  it('W-08 no active visit: Save disabled; the Start visit sheet opens with the config default; one tap starts it', async () => {
    const onStart = jest.fn(() => Promise.resolve());
    const visitStart = {
      visitTypes: ok([
        { uuid: 'vt-opd', name: 'OPD Visit' },
        { uuid: 'vt-fac', name: 'Facility Visit' },
      ]),
      defaultVisitTypeUuid: 'vt-fac',
      locationName: 'OPD Block A',
      onStart,
    };
    setup({ visit: ok(null), visitStart });
    expect(screen.getByRole('button', { name: 'Save vitals' })).toBeDisabled();
    expect(screen.getByText('No active visit')).toBeInTheDocument();
    const dialog = await screen.findByRole('dialog', { name: 'Start a visit to record vitals?' });
    expect(within(dialog).getByRole('radio', { name: 'Facility Visit' })).toHaveAttribute('aria-checked', 'true');
    expect(dialog).toHaveTextContent('The visit starts now at OPD Block A.');
    expect(onStart).not.toHaveBeenCalled(); // nothing is written until the tap
    await userEvent.click(within(dialog).getByRole('radio', { name: 'OPD Visit' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start visit' }));
    expect(onStart).toHaveBeenCalledWith('vt-opd');
  });

  it('W-08 start visit failed: the sheet stays open and says what to do; 403 says who to ask', async () => {
    const onStart = jest
      .fn()
      .mockRejectedValueOnce({ response: { status: 500 } })
      .mockRejectedValueOnce({ response: { status: 403 } });
    setup({
      visit: ok(null),
      visitStart: { visitTypes: ok([{ uuid: 'vt', name: 'Facility Visit' }]), locationName: 'OPD', onStart },
    });
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start visit' }));
    expect(
      await within(dialog).findByText("The visit didn't start. Check your connection and try again."),
    ).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start visit' }));
    expect(await within(dialog).findByText(/You don't have access to start visits/)).toBeInTheDocument();
  });

  it('W-08 no session location: Start visit disabled with the reason', async () => {
    setup({
      visit: ok(null),
      visitStart: { visitTypes: ok([{ uuid: 'vt', name: 'Facility Visit' }]), onStart: jest.fn() },
    });
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Start visit' })).toBeDisabled();
    expect(dialog).toHaveTextContent('Choose your work location on More first.');
  });

  it('ranges loading: fields not shown yet; ranges failed: no form, retry', () => {
    const { unmount } = (() => {
      setup({ ranges: loading() });
      return { unmount: () => document.body.replaceChildren() };
    })();
    expect(screen.getByRole('status', { name: 'Loading the vitals form' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save vitals' })).toBeDisabled();
    unmount();
    setup({ ranges: failed() });
    expect(screen.getByText("Vitals form didn't load. Try again.")).toBeInTheDocument();
    expect(screen.queryByLabelText('Pulse, bpm')).not.toBeInTheDocument();
  });

  it('save failed: entries kept and the error says what to do', async () => {
    setup({ onSave: jest.fn(() => Promise.reject({ response: { status: 500 } })) });
    await userEvent.type(screen.getByLabelText('Pulse, bpm'), '15');
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(
      await screen.findByText('Vitals not saved. The server did not respond. Your entries are kept. Try again.'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Pulse, bpm')).toHaveValue('15');
  });

  it('offline: Save disabled with the reason', () => {
    setup({ online: false });
    expect(screen.getByRole('button', { name: 'Save vitals' })).toBeDisabled();
    expect(screen.getByText('Offline. Connect to save vitals.')).toBeInTheDocument();
  });

  it('cancel with entries asks before discarding', async () => {
    setup();
    await userEvent.type(screen.getByLabelText('Pulse, bpm'), '15');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/patient/p1/summary');
  });

  it('helpers', () => {
    expect(parseNumber(' 37,5 ')).toBe(37.5);
    expect(parseNumber('')).toBeUndefined();
    expect(parseNumber('abc')).toBe('nan');
    expect(unitLabel('DEG C', { 'DEG C': '°C' })).toBe('°C');
    expect(unitLabel('mmHg', {})).toBe('mmHg');
  });
});

describe('Vitals prefill from the assistant (TASK-0013, review tier)', () => {
  it('maps contract v1 keys to the form and drops anything that is not a number', () => {
    expect(draftToForm({ systolic: 120, diastolic: 80, pulse: 72, spo2: 97 })).toEqual({
      systolicBloodPressure: 120,
      diastolicBloodPressure: 80,
      pulse: 72,
      oxygenSaturation: 97,
    });
    expect(draftToForm({ pulse: 'x' as unknown as number })).toBeUndefined();
    expect(draftToForm(undefined)).toBeUndefined();
  });

  it('prefills, marks as draft, runs the normal range checks, and saves only on the human Save tap', async () => {
    const { onSave } = setup({ draft: { systolicBloodPressure: 15, diastolicBloodPressure: 12, pulse: 25 } });
    expect(screen.getByText('Draft from Assistant: review before saving')).toBeInTheDocument();
    expect(screen.getByLabelText('Pulse, bpm')).toHaveValue('25');
    expect(screen.getAllByText('From Assistant').length).toBe(3);
    // normal range alerts still run on drafted values (placeholder test range: pulse high above 20)
    expect(screen.getByText('High')).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onSave).toHaveBeenCalledWith({ systolicBloodPressure: 15, diastolicBloodPressure: 12, pulse: 25 });
  });

  it('a critical drafted value still needs the "Values checked" confirmation before Save', async () => {
    const { onSave } = setup({ draft: { pulse: 40 } });
    expect(screen.getByTestId('crit-pulse')).toHaveTextContent('Critical high');
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onSave).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Values checked, save' }));
    expect(onSave).toHaveBeenCalledWith({ pulse: 40 });
  });

  it('editing a drafted value removes its "From Assistant" mark', async () => {
    setup({ draft: { pulse: 15 } });
    const pulse = screen.getByLabelText('Pulse, bpm');
    await userEvent.clear(pulse);
    await userEvent.type(pulse, '16');
    expect(screen.queryByText('From Assistant')).not.toBeInTheDocument();
  });
});

describe('Vitals+ configured groups (TASK-0024)', () => {
  const flowsheet = normalizeFlowsheet(TEST_FLOWSHEET);
  const expand = (name: string) => userEvent.click(screen.getByRole('button', { name: new RegExp(`^${name}`) }));

  it('renders only the configured groups and fields, in order; extra groups start closed', async () => {
    setup({ flowsheet });
    expect(screen.getByLabelText('Pulse, bpm')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Temperature/)).not.toBeInTheDocument(); // not in this config
    const toggles = screen.getAllByRole('button', { expanded: false }).filter((b) => b.hasAttribute('aria-controls'));
    expect(toggles.map((b) => b.textContent)).toEqual(['›Glucose', '›Intake & output', '›Test score']);
    expect(screen.getByLabelText('POC glucose, u1')).not.toBeVisible();
    await expand('Glucose');
    expect(screen.getByRole('button', { name: /^Glucose/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('POC glucose, u1')).toBeVisible();
  });

  it('location preset: only the preset groups', () => {
    setup({ flowsheet, locationUuid: 'loc-clinic' });
    expect(screen.getByRole('button', { name: /^Glucose/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Intake/ })).not.toBeInTheDocument();
  });

  it('min/max from config: blocks Save with a fix-it message; the unit switch changes the limits and the concept', async () => {
    const { onSave } = setup({ flowsheet });
    await expand('Glucose');
    await userEvent.type(screen.getByLabelText('POC glucose, u1'), '6.2');
    expect(screen.getByText('Enter a whole number.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onSave).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('radio', { name: 'u2' }));
    expect(screen.queryByText('Enter a whole number.')).not.toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText('POC glucose, u2'));
    await userEvent.type(screen.getByLabelText('POC glucose, u2'), '60');
    expect(screen.getByText("60 u2 can't be right. Enter a value from 1 to 10 u2.")).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText('POC glucose, u2'));
    await userEvent.type(screen.getByLabelText('POC glucose, u2'), '6.2');
    await userEvent.click(screen.getByRole('radio', { name: 'Fasting' }));
    expect(onSave).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onSave).toHaveBeenCalledWith({ glucose: 6.2, 'glucose:unit': 'u2', glucoseTiming: 'a-fast' });
  });

  it('I/O: steppers, running balance with earlier entries, plain sums', async () => {
    const { onSave } = setup({ flowsheet, ioHistory: ok({ intake: 1000, output: 400, balance: 600 }) });
    await expand('Intake & output');
    await userEvent.click(screen.getByRole('button', { name: 'More Oral, plus 50' }));
    await userEvent.click(screen.getByRole('button', { name: 'More Oral, plus 50' }));
    expect(screen.getByLabelText('Oral, mL')).toHaveValue('100');
    await userEvent.type(screen.getByLabelText('Urine, mL'), '300');
    const status = screen.getByText('Last 24 h, with this entry').parentElement!;
    expect(status).toHaveTextContent('In 1,100 · Out 700 · Balance +400 mL');
    await userEvent.click(screen.getByRole('button', { name: 'Less Oral, minus 50' }));
    expect(screen.getByLabelText('Oral, mL')).toHaveValue('50');
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onSave).toHaveBeenCalledWith({ oralIntake: 50, urineOutput: 300 });
  });

  it('I/O history failed: says so and shows this entry only', async () => {
    setup({ flowsheet, ioHistory: failed() });
    await expand('Intake & output');
    await userEvent.type(screen.getByLabelText('Urine, mL'), '100');
    expect(screen.getByText("Earlier entries didn't load, so this shows this entry only.")).toBeInTheDocument();
    expect(screen.getByText('This entry').parentElement).toHaveTextContent('In 0 · Out 100 · Balance -100 mL');
  });

  it('score: one tap per item, tap again clears; total + band only when complete', async () => {
    const { onSave } = setup({ flowsheet });
    await expand('Test score');
    await userEvent.click(screen.getByRole('radio', { name: '2, lots' }));
    expect(screen.getByText('1 of 2 scored. The total shows when all are scored.')).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('radio', { name: '1' })[1]);
    expect(screen.getByText('Test total: 3')).toBeInTheDocument();
    expect(screen.getByText('High band')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Test score/ })).toHaveTextContent('3 · High band');
    await userEvent.click(screen.getByRole('radio', { name: '2, lots' })); // clear
    expect(screen.queryByText('Test total: 3')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: '0, none' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Yes' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onSave).toHaveBeenCalledWith({ itemA: 0, itemB: 1, aware: 'yes' });
  });

  it('assistant draft for glucose / fluids opens that group and marks the value', () => {
    setup({ flowsheet, draft: { glucose: 54, urineOutput: 200 } });
    expect(screen.getByLabelText('POC glucose, u1')).toBeVisible();
    expect(screen.getByLabelText('POC glucose, u1')).toHaveValue('54');
    expect(screen.getByLabelText('Urine, mL')).toHaveValue('200');
    expect(screen.getAllByText('From Assistant')).toHaveLength(2);
  });

  it('loading: only the first group skeleton; error: no groups', () => {
    setup({ flowsheet, ranges: loading() });
    expect(screen.getByRole('status', { name: 'Loading the vitals form' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Glucose/ })).not.toBeInTheDocument();
  });
});

describe('per-persona buttons on Vitals', () => {
  afterEach(() => (useConfig as jest.Mock).mockReturnValue({}));
  it("vitals.save = 0 for the user's persona: no Save vitals button", () => {
    (useSession as jest.Mock).mockReturnValue({
      authenticated: true,
      user: { display: 'n', roles: [{ display: 'Organizational: Nurse' }] },
    });
    (useConfig as jest.Mock).mockReturnValue({
      buttons: {
        default: 1,
        personas: [{ id: 'nurse', roles: ['Organizational: Nurse'], show: { 'vitals.save': 0 } }],
      },
    });
    setup();
    expect(screen.queryByRole('button', { name: 'Save vitals' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });
});

describe('TASK-0039 #3: one "Values checked" confirmation for a set of critical vitals', () => {
  it('4 critical values: per-field badges with words, no checkboxes, no "Error"; Save + 1 tap saves the set', async () => {
    const { onSave } = setup();
    await userEvent.type(screen.getByLabelText('Systolic, mmHg'), '35');
    await userEvent.type(screen.getByLabelText('Diastolic, mmHg'), '3');
    await userEvent.type(screen.getByLabelText('Pulse, bpm'), '35');
    await userEvent.type(screen.getByLabelText('Temperature, °C'), '4');
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByText('Error')).toBeNull();
    // BP flags sit together under the pair (full row), each naming its field
    const sys = screen.getByTestId('crit-systolicBloodPressure');
    expect(sys).toHaveTextContent('Systolic: Critical high');
    expect(screen.getByTestId('crit-diastolicBloodPressure').parentElement).toBe(sys.parentElement);
    expect(screen.getByTestId('crit-temperature')).toHaveTextContent('Critical low');
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    const sheet = screen.getByRole('dialog', { name: 'Check 4 values' });
    const rows = within(within(sheet).getByTestId('check-values-list')).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual([
      'Systolic35 mmHgCritical high',
      'Diastolic3 mmHgCritical low',
      'Pulse35 bpmCritical high',
      'Temperature4 °CCritical low',
    ]);
    expect(onSave).not.toHaveBeenCalled();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Values checked, save' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith({ systolicBloodPressure: 35, diastolicBloodPressure: 3, pulse: 35, temperature: 4 });
  });

  it('a value changed after the check needs the check again', async () => {
    const { onSave } = setup({ onSave: jest.fn(() => Promise.reject(new Error('x'))) } as never);
    await userEvent.type(screen.getByLabelText('Pulse, bpm'), '35');
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    await userEvent.click(screen.getByRole('button', { name: 'Values checked, save' }));
    await userEvent.clear(screen.getByLabelText('Pulse, bpm'));
    await userEvent.type(screen.getByLabelText('Pulse, bpm'), '36');
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(screen.getByRole('dialog', { name: 'Check this value' })).toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });
});
