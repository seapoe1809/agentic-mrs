/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useSession } from '@openmrs/esm-framework';
import { VitalsView, splitValues } from './vitals.component';
import PatientHeader from './patient-header.component';
import { ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';
import type { VitalsConceptConfig } from '../config-schema';
import type { ConceptRange } from '../resources/vitals.resource';
import {
  NOT_TESTABLE,
  bmiBand,
  buildFlowsheetObs,
  computeBmi,
  mapFlowsheetLatest,
  normalizeBmi,
  normalizeFlowsheet,
  scoreComponents,
  scoreResult,
} from '../resources/flowsheet.resource';
import { TEST_FLOWSHEET } from '../test-utils/flowsheet-fixture';
import { formatDeathDateTime } from '../utils/format';

// TASK-0027 items 3, 4 and 6: Vitals+ entry rules from the research doc, BMI, deceased. Test-only placeholder numbers
// (the real ones live in knowledgebase/clinical/flowsheet-fields.json).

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
const r = (concept: string, units: string, lo: number, hi: number, abs: [number, number]): ConceptRange => ({
  concept,
  units,
  lowNormal: lo,
  hiNormal: hi,
  lowCritical: null,
  hiCritical: null,
  lowAbsolute: abs[0],
  hiAbsolute: abs[1],
  allowDecimal: true,
});
const ranges = {
  'c-sys': r('c-sys', 'mmHg', 90, 140, [0, 1000]),
  'c-dia': r('c-dia', 'mmHg', 60, 90, [0, 1000]),
  'c-pulse': r('c-pulse', 'beats/min', 60, 100, [0, 1000]),
  'c-wt': r('c-wt', 'kg', 1, 500, [0, 1000]),
  'c-ht': r('c-ht', 'cm', 1, 500, [0, 1000]),
};

const raw = JSON.parse(JSON.stringify(TEST_FLOWSHEET));
raw.groups[0].fields = [
  { id: 'systolicBloodPressure', type: 'vital', vitalsKey: 'systolicBloodPressure', min: 40, max: 300 },
  { id: 'diastolicBloodPressure', type: 'vital', vitalsKey: 'diastolicBloodPressure', min: 10, max: 200 },
  { id: 'pulse', type: 'vital', vitalsKey: 'pulse', min: 20, max: 300 },
];
raw.groups.splice(1, 0, {
  id: 'biometrics',
  label: 'Biometrics',
  fields: [
    { id: 'weight', type: 'vital', vitalsKey: 'weight' },
    { id: 'height', type: 'vital', vitalsKey: 'height' },
  ],
});
const glucose = raw.groups[2].fields[0];
glucose.offScale = { low: 'LO', high: 'HI', help: 'Meter LO / HI help.' };
raw.groups[3].fields[0].confirmAbove = 200; // oral, max 500 in the fixture
const score = raw.groups[4];
score.fields[0].abbr = 'E';
score.fields[0].notTestable = true;
score.fields[0].prompt = 'Ask "How are you?" Observation.';
score.fields[1].abbr = 'V';
score.fields[1].notTestable = true;
score.scores[0].short = 'TS';
score.scores[0].help = 'Help text only, never a rule.';
raw.bmi = {
  activeStandard: 'asianIndian',
  adultAgeYears: 18,
  warnBelow: 10,
  warnAbove: 80,
  standards: {
    who: { label: 'WHO', bands: [{ min: 0, label: 'Underweight', level: 'warning' }, { min: 18.5, label: 'Normal', level: 'success' }, { min: 25, label: 'Overweight', level: 'warning' }, { min: 30, label: 'Obese', level: 'warning' }] },
    asianIndian: { label: 'Asian-Indian', bands: [{ min: 0, label: 'Underweight', level: 'warning' }, { min: 18.5, label: 'Normal', level: 'success' }, { min: 23, label: 'Overweight', level: 'warning' }, { min: 25, label: 'Obese', level: 'warning' }] },
  },
};
const flowsheet = normalizeFlowsheet(raw);

const adult = { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14', identifier: [{ value: 'TEST-000123' }] };

function setup(over: Partial<React.ComponentProps<typeof VitalsView>> = {}) {
  const onSave = jest.fn(() => Promise.resolve());
  renderInApp(
    <VitalsView
      patientUuid="p1"
      patient={adult}
      visit={ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-03T08:00:00Z' })}
      allergies={ok([])}
      latest={ok({ latest: {}, history: {} })}
      ranges={ok(ranges)}
      concepts={concepts}
      unitLabels={{}}
      chartBasePath="${openmrsSpaBase}patient/${patientUuid}/chart"
      online
      onSave={onSave}
      flowsheet={flowsheet}
      {...over}
    />,
    '/patient/p1/vitals',
  );
  return { onSave };
}

const openGroup = (name: string) => userEvent.click(screen.getByRole('button', { name: new RegExp(`^› ${name}|^${name}`) }));

beforeEach(() => {
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
});

describe('entry limits and BP order (research §5, §7a)', () => {
  it('knowledgebase limits apply on top of the server absolute range; systolic must be higher than diastolic', async () => {
    const { onSave } = setup();
    await userEvent.type(screen.getByLabelText('Pulse, beats/min'), '350');
    expect(screen.getByText("350 beats/min can't be right. Check the reading and enter it again.")).toBeInTheDocument();
    await userEvent.clear(screen.getByLabelText('Pulse, beats/min'));
    await userEvent.type(screen.getByLabelText('Systolic, mmHg'), '80');
    await userEvent.type(screen.getByLabelText('Diastolic, mmHg'), '90');
    expect(screen.getByText('Systolic must be higher than diastolic. Check the order.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onSave).not.toHaveBeenCalled();
    await userEvent.clear(screen.getByLabelText('Systolic, mmHg'));
    await userEvent.type(screen.getByLabelText('Systolic, mmHg'), '120');
    expect(screen.queryByText(/Systolic must be higher/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ systolicBloodPressure: 120, diastolicBloodPressure: 90 }));
  });
});

describe('glucose LO / HI and I/O "Are you sure?"', () => {
  it('LO is stored as below the measurable range, critical, and needs a confirm', async () => {
    const { onSave } = setup();
    await openGroup('Glucose');
    await userEvent.click(screen.getByRole('button', { name: 'LO: below the meter range' }));
    expect(screen.getByRole('button', { name: 'LO: below the meter range' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/POC glucose: LO, below the meter range \(under 10 u1\)\./)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(within(screen.getByTestId('check-values-list')).getByText('Below meter range')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Values checked, save' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ glucose: 'LO' }));
    const obs = buildFlowsheetObs(flowsheet.groups, { glucose: 'HI' });
    expect(obs).toEqual([
      { concept: 'g-glu', groupMembers: [{ concept: 'c-glu1', value: 100, interpretation: 'OFF_SCALE_HIGH', comment: 'HI: above measurable range (> 100 u1)' }] },
    ]);
  });

  it('the summary tile reads LO / HI and is critical, never the limit number', () => {
    const tiles = mapFlowsheetLatest(
      {
        resourceType: 'Bundle',
        entry: [{ resource: { id: 'o', code: { coding: [{ code: 'c-glu1' }] }, valueQuantity: { value: 10, unit: 'u1' }, interpretation: [{ coding: [{ code: '<' }] }], effectiveDateTime: '2026-12-05T10:00:00Z' } }],
      },
      flowsheet,
    );
    expect(tiles[0]).toMatchObject({ value: 'LO', band: { level: 'critical', label: 'Below meter range' } });
  });

  it('above the single-entry volume asks "Are you sure?" before saving', async () => {
    const { onSave } = setup();
    await openGroup('Intake & output');
    await userEvent.type(screen.getByLabelText('Oral, mL'), '300');
    expect(screen.getByText('300 mL in one entry is more than 200 mL.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(within(screen.getByTestId('check-values-list')).getByText('Out of usual range')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Values checked, save' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ oralIntake: 300 }));
  });
});

describe('scores: NT, components, help (GCS / CIWA-Ar)', () => {
  const s = flowsheet.groups.find((g) => g.id === 'score')!;
  it('any NT item: no total, no band, components "E2 V NT"; NT stored on the group, never as a number', () => {
    const v = { itemA: 2, itemB: NOT_TESTABLE };
    expect(scoreResult(s.scores![0], v)).toMatchObject({ total: undefined, band: undefined, nt: ['itemB'], scored: 2 });
    expect(scoreComponents(s.scores![0], s.fields, v)).toBe('E2 V NT');
    expect(buildFlowsheetObs([s], v)).toEqual([{ concept: 'g-score', groupMembers: [{ concept: 'c-a', value: 2 }], comment: 'NT: V' }]);
    expect(buildFlowsheetObs([s], { itemA: 2, itemB: 1 })).toEqual([
      { concept: 'g-score', groupMembers: [{ concept: 'c-a', value: 2 }, { concept: 'c-b', value: 1 }, { concept: 'c-total', value: 3 }] },
    ]);
  });

  it('screen: "TS 3 (E2 V1)" with band; NT shows the components and no total; prompt and help shown', async () => {
    setup();
    await openGroup('Test score');
    expect(screen.getByText('Ask "How are you?" Observation.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: '2, lots' }));
    await userEvent.click(within(screen.getByRole('group', { name: 'Item B' })).getByRole('radio', { name: '1' }));
    expect(screen.getByText('TS 3 (E2 V1)')).toBeInTheDocument();
    expect(screen.getAllByText('Help text only, never a rule.').length).toBeGreaterThan(0);
    await userEvent.click(within(screen.getByRole('group', { name: 'Item B' })).getByRole('radio', { name: 'Not testable (NT)' }));
    expect(screen.getByText('TS E2 V NT')).toBeInTheDocument();
    expect(screen.getByText('No total: an item is not testable (NT).')).toBeInTheDocument();
    expect(screen.queryByText(/TS 2/)).not.toBeInTheDocument();
  });

  it('BUG-0014: anchor text is visible before a choice (anchored levels only); the chosen one is marked', async () => {
    setup();
    await openGroup('Test score');
    const anchors = within(screen.getByRole('group', { name: 'Item A' })).getByTestId('score-anchors');
    expect(anchors).toHaveTextContent('0none');
    expect(anchors).toHaveTextContent('2lots');
    expect(anchors.querySelectorAll('li')).toHaveLength(2);
    expect(within(screen.getByRole('group', { name: 'Item B' })).queryByTestId('score-anchors')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: '2, lots' }));
    expect(anchors.querySelectorAll('li')[1].className).toMatch(/anchorOn/);
  });

    it('summary tile shows the components next to the total', () => {
    const at = '2026-12-05T10:00:00Z';
    const ob = (id: string, code: string, value: number) => ({ resource: { id, code: { coding: [{ code }] }, valueQuantity: { value }, effectiveDateTime: at } });
    const tiles = mapFlowsheetLatest({ resourceType: 'Bundle', entry: [ob('t', 'c-total', 3), ob('a', 'c-a', 2), ob('b', 'c-b', 1)] }, flowsheet);
    expect(tiles.find((x) => x.key === 'testScore')).toMatchObject({ value: '3', detail: 'E2 V1' });
  });
});

describe('BMI (research §7a + owner addendum)', () => {
  it('weight / height², one decimal; cut-offs per market; India default Asian-Indian', () => {
    expect(computeBmi(70, 170)).toBe(24.2);
    expect(computeBmi(70, undefined)).toBeUndefined();
    const ai = normalizeBmi(raw.bmi)!;
    expect(ai.standardLabel).toBe('Asian-Indian');
    expect(bmiBand(ai, 24.2)?.label).toBe('Overweight');
    expect(bmiBand(normalizeBmi({ ...raw.bmi, activeStandard: 'who' }), 24.2)?.label).toBe('Normal');
    expect(normalizeBmi({ ...raw.bmi, activeStandard: 'nope' })).toBeUndefined();
  });

  it('screen: adult shows the category and the active standard; the BMI is saved with the reading', async () => {
    const { onSave } = setup();
    await userEvent.type(screen.getByLabelText('Weight, kg'), '70');
    await userEvent.type(screen.getByLabelText('Height, cm'), '170');
    const line = screen.getByTestId('bmi-line');
    expect(line).toHaveTextContent('BMI 24.2 kg/m²');
    expect(line).toHaveTextContent('Overweight');
    expect(line).toHaveTextContent('Asian-Indian cut-offs');
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ weight: 70, height: 170, bmi: 24.2 }));
    expect(splitValues({ weight: 70, height: 170, bmi: 24.2 }, flowsheet.groups).vitals).toEqual({ weight: 70, height: 170, bmi: 24.2 });
  });

  it('adults reuse the latest height; children get no adult category; implausible BMI warns and is not saved', async () => {
    const { onSave } = setup({ latest: ok({ latest: { height: { id: 'h', name: 'Height', value: '160', effective: '2026-11-01T10:00:00Z' } }, history: {} }) as never });
    await userEvent.type(screen.getByLabelText('Weight, kg'), '64');
    expect(screen.getByTestId('bmi-line')).toHaveTextContent('BMI 25.0 kg/m²');
    expect(screen.getByTestId('bmi-line')).toHaveTextContent('Height 160 from');
    await userEvent.clear(screen.getByLabelText('Weight, kg'));
    await userEvent.type(screen.getByLabelText('Weight, kg'), '300');
    expect(screen.getByTestId('bmi-line')).toHaveTextContent('is unlikely');
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onSave).toHaveBeenCalledWith(expect.not.objectContaining({ bmi: expect.anything() }));
  });

  it('under 18: BMI without an adult category', async () => {
    setup({ patient: { ...adult, birthDate: '2016-01-01' } });
    await userEvent.type(screen.getByLabelText('Weight, kg'), '30');
    await userEvent.type(screen.getByLabelText('Height, cm'), '130');
    // TASK-0038 #5: BMI-for-age from the WHO tables in the knowledgebase (lazy), instead of the old "Use a growth chart"
    await waitFor(() => expect(screen.getByTestId('bmi-line')).toHaveTextContent(/BMI-for-age \(WHO\): centile \d+, z [+−]\d\.\d/));
    expect(within(screen.getByTestId('bmi-line')).queryByText(/Normal|Overweight|Obese|Underweight/)).not.toBeInTheDocument();
  });
});

describe('deceased (item 6)', () => {
  it('header shows the Deceased badge with date and time; vitals cannot be recorded and no visit is offered', async () => {
    expect(formatDeathDateTime('2026-12-03T14:20:00')).toBe('3 Dec 2026, 14:20');
    expect(formatDeathDateTime('2026-12-03')).toBe('3 Dec 2026');
    renderInApp(<PatientHeader patientUuid="p1" patient={{ ...adult, deceasedDateTime: '2026-12-03T14:20:00' }} />);
    expect(screen.getByText(/Deceased/)).toHaveTextContent('Deceased · 3 Dec 2026, 14:20');
  });

  it('vitals screen: alert, no form, no Save, no Start visit sheet', async () => {
    setup({ patient: { ...adult, deceasedBoolean: true }, visit: ok(null) });
    await act(() => new Promise((r2) => setTimeout(r2, 10)));
    expect(screen.getByText('Asha Example is recorded as deceased. Vitals are not recorded.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save vitals' })).not.toBeInTheDocument();
    expect(screen.queryByText('No active visit')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Pulse, beats/min')).not.toBeInTheDocument();
  });
});
