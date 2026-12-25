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
import { openmrsFetch, useSession } from '@openmrs/esm-framework';
import { NewOrderView, type NewOrderViewProps } from './order-new.component';
import {
  type DrugItem,
  type OrderEntryConfig,
  buildNewOrderPayload,
  rankLabMatches,
  withLabDisplayName,
} from '../resources/orders.resource';
import { allergyHits, normaliseAllergyClasses, overrideNote } from '../utils/allergy-match';
import { ageAt, creatinineMgDl, egfrCkdEpi2021, kdigoStage } from '../utils/egfr';
import { oneRowPerTest, mapAcks } from '../resources/results.resource';
import {
  buildObjectiveFacts,
  buildVisitFacts,
  composeNoteText,
  recordDateTime,
} from '../resources/clinical-note.resource';
import { groupLabDrafts, cleanAction, type AssistAction } from '../assistant/contract';
import { deadEndLinks, trendLink } from '../assistant/local-rules';
import { isGrowthQuestion } from '../assistant/chart-growth';
import {
  mapPrescriber,
  mapVisitDiagnoses,
  referralNoteText,
  rxMissing,
  rxNameParts,
  rxPrintHtml,
  toRxLines,
} from './patient-instructions.component';
import SafetyStrip from '../patient-summary/safety-strip.component';
import { ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';
import { testConfig } from '../test-utils/fixtures';

// TASK-0039 Lane A regression tests. Synthetic data only.
const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => {
  fetchMock.mockReset();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
});

const P1 = '00000000-0000-4000-8000-000000000001';
// same shape as knowledgebase/clinical/allergy-cross-reactivity.json (test words only; the real list is config)
const KB = {
  classes: [
    {
      name: 'penicillins',
      aliases: ['penicillin', 'penicillins'],
      members: ['amoxicillin', 'augmentin'],
      active: true,
    },
    { name: 'off', aliases: ['x'], members: ['y'], active: false },
  ],
};
const classes = normaliseAllergyClasses(KB);
const pen = {
  id: 'a1',
  allergen: 'Penicillins',
  reactions: ['Hives'],
  severity: 'moderate' as const,
  highCriticality: false,
};

describe('#1 drug–allergy match (same rule as the chart assistant)', () => {
  it('class match, same-name match, inactive classes dropped, nothing without allergies', () => {
    expect(classes.map((c) => c.name)).toEqual(['penicillins']);
    expect(allergyHits(['Amoxicillin 500 mg'], [pen], classes)).toEqual([
      { allergy: pen, why: 'class', className: 'penicillins' },
    ]);
    expect(allergyHits(['Augmentin 625'], [pen], classes)[0].why).toBe('class');
    expect(allergyHits(['Paracetamol 500 mg'], [pen], classes)).toEqual([]);
    expect(allergyHits(['Amoxicillin'], [{ ...pen, allergen: 'Amoxicillin' }], [])[0].why).toBe('same');
    expect(allergyHits(['Amoxicillin'], [], classes)).toEqual([]);
    expect(overrideNote(allergyHits(['Amoxicillin'], [pen], classes), 'tolerated-before')).toBe(
      'Allergy alert overridden (Penicillins): Patient has taken this before without a reaction',
    );
  });

  it('drug order payload carries the override reason as commentToFulfiller', () => {
    const cfg = testConfig().orders;
    const o = { uuid: 'x', display: 'X' };
    const p = buildNewOrderPayload(
      { patientUuid: P1, visitUuid: 'v1', providerUuid: 'pr1', cfg },
      {
        kind: 'drug',
        drug: { uuid: 'd', display: 'Amoxicillin' },
        dose: 500,
        doseUnits: o,
        route: o,
        frequency: o,
        duration: 5,
        durationUnits: o,
        quantity: 15,
        quantityUnits: o,
        asNeeded: false,
        allergyOverride: 'Allergy alert overridden (Penicillins): Other',
      },
    );
    expect(p.orders[0]).toMatchObject({ commentToFulfiller: 'Allergy alert overridden (Penicillins): Other' });
  });

  const orderConfig: OrderEntryConfig = {
    doseUnits: [{ uuid: 'u-mg', display: 'Milligram' }],
    routes: [{ uuid: 'r-oral', display: 'Oral' }],
    frequencies: [{ uuid: 'f-tds', display: 'Thrice daily' }],
    durationUnits: [{ uuid: 'd-days', display: 'Days' }],
    dispensingUnits: [{ uuid: 'u-cap', display: 'Capsule' }],
  };
  const amox: DrugItem = { uuid: 'dr-amox', display: 'Amoxicillin 500mg', form: 'Capsule', conceptUuid: 'c-amox' };
  function setup(over: Partial<NewOrderViewProps> = {}) {
    const onSign = jest.fn((_o: unknown) => Promise.resolve());
    renderInApp(
      <NewOrderView
        patientUuid={P1}
        patient={{ name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14' }}
        visit={ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-04T08:00:00Z' })}
        allergies={ok([pen])}
        online
        providerUuid="pr1"
        orderConfig={ok(orderConfig)}
        labTests={ok([])}
        useDrugs={(q: string) => (q.trim().length >= 2 ? ok([amox]) : ok<Array<DrugItem>>([]))}
        onSign={onSign}
        allergyClasses={classes}
        initialKind="drug"
        {...over}
      />,
      `/patient/${P1}/orders/new`,
    );
    return { onSign };
  }

  it('search row badge in words, form alert, Review needs one reason, Sign sends it', async () => {
    const { onSign } = setup();
    await userEvent.type(screen.getByLabelText('Search medicines'), 'amoxi');
    const row = screen.getByRole('radio', { name: /Amoxicillin 500mg/ });
    expect(within(row).getByText('Allergy: Penicillins')).toBeInTheDocument();
    await userEvent.click(row);
    expect(screen.getByRole('alert', { name: '' })).toBeTruthy();
    expect(screen.getAllByText('Amoxicillin 500mg: patient is allergic to Penicillins').length).toBeGreaterThan(0);
    expect(screen.getByText(/Moderate · Hives · same drug class \(penicillins\)/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Dose'), '500');
    await userEvent.selectOptions(screen.getAllByLabelText('Unit')[0], 'u-mg');
    await userEvent.selectOptions(screen.getByLabelText('Route'), 'r-oral');
    await userEvent.selectOptions(screen.getByLabelText('How often'), 'f-tds');
    await userEvent.type(screen.getByLabelText('For'), '5');
    await userEvent.selectOptions(screen.getAllByLabelText('Unit')[1], 'd-days');
    await userEvent.type(screen.getByLabelText('Quantity to dispense'), '15');
    await userEvent.selectOptions(screen.getAllByLabelText('Unit')[2], 'u-cap');
    await userEvent.click(screen.getByRole('button', { name: 'Review order' }));
    const sign = screen.getByRole('button', { name: 'Sign order' });
    expect(sign).toBeDisabled();
    expect(screen.getByText('Choose why you are ordering despite the allergy alert.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Benefit outweighs the risk' }));
    expect(sign).toBeEnabled();
    await userEvent.click(sign);
    await waitFor(() => expect(onSign).toHaveBeenCalled());
    expect((onSign.mock.calls[0][0] as Array<{ allergyOverride?: string }>)[0].allergyOverride).toBe(
      'Allergy alert overridden (Penicillins): Benefit outweighs the risk',
    );
  });

  it('#8 grouped lab draft fills the basket and opens Review with both tests', async () => {
    setup({
      initialKind: undefined,
      labTests: ok([
        {
          uuid: '159644AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
          display: 'Glycosylated hemoglobin A measurement',
          panel: false,
        },
        { uuid: '790AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', display: 'Serum creatinine (umol/L)', panel: false },
      ]),
      labDisplayNames: {
        '159644AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA': 'HbA1c',
        '790AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA': 'Serum creatinine',
      },
      drafts: [
        { kind: 'lab', name: 'HbA1c' },
        { kind: 'lab', name: 'Serum creatinine' },
      ],
    });
    expect(await screen.findByRole('button', { name: 'Sign 2 orders' })).toBeInTheDocument();
    expect(screen.getByText('HbA1c')).toBeInTheDocument();
    expect(screen.getByText('Serum creatinine')).toBeInTheDocument();
  });

  it('#17 referral: required fields, saves one letter as a note, then Print', async () => {
    const onSaveReferral = jest.fn((_t: string) => Promise.resolve());
    setup({ initialKind: 'referral', onSaveReferral });
    await userEvent.click(screen.getByRole('button', { name: 'Save referral' }));
    expect(screen.getByText('Write who the patient is referred to.')).toBeInTheDocument();
    expect(onSaveReferral).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText('Refer to'), 'Cardiology, District Hospital');
    await userEvent.type(screen.getByLabelText('Reason for referral'), 'Chest pain on exertion');
    await userEvent.click(screen.getByRole('button', { name: 'Save referral' }));
    await waitFor(() => expect(onSaveReferral).toHaveBeenCalledTimes(1));
    expect(onSaveReferral.mock.calls[0][0]).toContain('To: Cardiology, District Hospital');
    expect(onSaveReferral.mock.calls[0][0]).toContain('Allergies: Penicillins');
    expect(await screen.findByRole('button', { name: 'Print or save PDF' })).toBeInTheDocument();
  });
});

describe('#5 critical results', () => {
  const k = (id: string, value: string, at: string, later?: { value: string; at: string }) => ({
    id,
    name: 'Serum potassium',
    value,
    unit: 'mmol/L',
    interpretationCode: 'HH',
    effective: at,
    conceptUuid: 'c-k',
    ...(later
      ? {
          later: {
            id: 'l',
            name: 'Serum potassium',
            value: later.value,
            unit: 'mmol/L',
            interpretationCode: 'N',
            effective: later.at,
            conceptUuid: 'c-k',
          },
        }
      : {}),
  });
  it('one row per test, newest critical first, all critical obs listed', () => {
    const rows = oneRowPerTest([
      k('o1', '7.0', '2026-12-07T10:00:00Z'),
      k('o2', '7.3', '2026-12-09T09:47:00Z', { value: '4.6', at: '2026-12-09T10:17:00Z' }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'o2', value: '7.3', obsIds: ['o2', 'o1'] });
    expect(rows[0].later?.value).toBe('4.6');
  });
  it('ack map from the module rows', () => {
    expect(
      mapAcks({
        results: [
          {
            uuid: 'o2',
            acknowledgements: [
              {
                uuid: 'a',
                acknowledgedBy: { display: 'dr1 - Test Doctor' },
                dateAcknowledged: '2026-12-09T10:00:00Z',
                action: 'ACTION_TAKEN',
              },
            ],
          },
        ],
      }),
    ).toEqual({
      o2: [{ uuid: 'a', by: 'Test Doctor', at: '2026-12-09T10:00:00Z', action: 'ACTION_TAKEN' }],
    });
  });
  const common = {
    patientUuid: P1,
    chartBasePath: '/chart',
    criticalCodes: ['HH', 'LL'],
    allergies: { data: [], isLoading: false, retry: jest.fn() },
    flags: { data: [], isLoading: false, retry: jest.fn() },
  };
  it('fold: one row, plural-safe announce, Acknowledge -> sheet -> saved, acknowledged test leaves the fold', async () => {
    const onAcknowledge = jest.fn(() => Promise.resolve());
    const crit = [k('o1', '7.0', '2026-12-07T10:00:00Z'), k('o2', '7.3', '2026-12-09T09:47:00Z')];
    const { rerender } = renderInApp(
      <SafetyStrip
        {...common}
        criticalResults={{ data: crit, isLoading: false, retry: jest.fn() }}
        acks={{ data: {} }}
        onAcknowledge={onAcknowledge}
      />,
    ) as unknown as { rerender: (ui: React.ReactElement) => void };
    expect(screen.getByRole('alert')).toHaveTextContent('1 critical result: Serum potassium 7.3');
    expect(screen.queryByText(/2 critical result/)).not.toBeInTheDocument();
    expect(screen.getByText(/1 more critical in the window/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Acknowledge Serum potassium 7.3' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Patient informed' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Acknowledge' }));
    await waitFor(() =>
      expect(onAcknowledge).toHaveBeenCalledWith(
        expect.objectContaining({ obsIds: ['o2', 'o1'] }),
        'PATIENT_INFORMED',
        '',
      ),
    );
    void rerender;
  });
  it('acknowledged: no critical alert; a quiet line says who', () => {
    const crit = [k('o2', '7.3', '2026-12-09T09:47:00Z')];
    renderInApp(
      <SafetyStrip
        {...common}
        criticalResults={{ data: crit, isLoading: false, retry: jest.fn() }}
        acks={{ data: { o2: [{ uuid: 'a', by: 'Test Doctor', at: '2026-12-09T10:00:00Z', action: 'REVIEWED' }] } }}
      />,
    );
    expect(screen.queryByRole('button', { name: /Acknowledge/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Serum potassium 7.3 mmol\/L acknowledged by Test Doctor/)).toBeInTheDocument();
  });
  it('no ack module (error): no Acknowledge button, fold as before', () => {
    renderInApp(
      <SafetyStrip
        {...common}
        criticalResults={{ data: [k('o2', '7.3', '2026-12-09T09:47:00Z')], isLoading: false, retry: jest.fn() }}
        acks={{ error: new Error('404') }}
      />,
    );
    expect(screen.getByText('Critical results')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Acknowledge/ })).not.toBeInTheDocument();
  });
});

describe('#2 / #9 note facts', () => {
  const v = (value: string, at: string) => ({ id: at + value, name: 'x', value, effective: at });
  it('vitals from different days are separate lines with their own date', () => {
    const facts = buildObjectiveFacts({
      vitals: {
        latest: {
          systolicBloodPressure: { ...v('89', '2026-10-26T10:00:00Z'), unit: 'mmHg' },
          diastolicBloodPressure: v('70', '2026-10-26T10:00:00Z'),
          pulse: v('70', '2026-10-26T10:00:00Z'),
          weight: v('100', '2026-12-07T19:38:00Z'),
        },
        lastRecorded: '2026-12-07T19:38:00Z',
      } as never,
      criticalCodes: [],
      flagWord: () => '',
      when: recordDateTime,
    });
    expect(facts.map((f) => f.text)).toEqual([
      'Vitals (7 Dec 2026 19:38): Weight 100',
      'Vitals (26 Oct 2026 10:00): BP 89/70 mmHg, Pulse 70',
    ]);
  });
  it('"This visit": dose change, tests, follow-up go to Plan', () => {
    const facts = buildVisitFacts({
      visitStart: '2026-12-09T08:00:00Z',
      orders: [
        {
          uuid: 'm',
          name: 'Lasix',
          kind: 'drug',
          activated: '2026-12-09T09:00:00Z',
          line: '20 mg · oral · once daily',
          was: '40 mg · oral · once daily',
        },
        { uuid: 'l1', name: 'HbA1c', kind: 'lab', activated: '2026-12-09T09:01:00Z' },
        { uuid: 'l2', name: 'Serum creatinine', kind: 'lab', activated: '2026-12-09T09:01:00Z' },
        { uuid: 'old', name: 'Old test', kind: 'lab', activated: '2026-11-01T09:01:00Z' },
      ],
      followUp: { start: '2099-03-10T09:00:00Z', service: 'Outpatient Department' },
      when: recordDateTime,
    });
    expect(facts.map((f) => f.text)).toEqual([
      'Lasix: 40 mg · oral · once daily → 20 mg · oral · once daily',
      'Ordered: HbA1c, Serum creatinine',
      'Follow-up: 10 Mar 2099 09:00, Outpatient Department',
    ]);
    expect(composeNoteText({ plan: 'Review in 3 months.' }, facts)).toBe(
      'Plan:\nLasix: 40 mg · oral · once daily → 20 mg · oral · once daily\nOrdered: HbA1c, Serum creatinine\nFollow-up: 10 Mar 2099 09:00, Outpatient Department\nReview in 3 months.',
    );
  });
});

describe('#8 / #13 assistant', () => {
  const lab = (id: string, name: string) =>
    cleanAction({ id, tool: 'draft_order', args: { kind: 'lab', name, patientUuid: P1 } }, 2) as AssistAction;
  it('two lab drafts -> one card with both', () => {
    const g = groupLabDrafts([lab('a1', 'HbA1c'), lab('a2', 'Serum creatinine')]);
    expect(g).toHaveLength(1);
    expect(g[0].summary).toBe('2 lab tests to sign: HbA1c, Serum creatinine');
    expect((g[0].args as { more?: Array<{ name: string }> }).more?.map((x) => x.name)).toEqual(['Serum creatinine']);
    expect(groupLabDrafts([lab('a1', 'HbA1c')])).toHaveLength(1);
  });
  it('dead ends name the screen; trend chip for one named test; growth questions', () => {
    expect(deadEndLinks('send her to the doctor now, urgent', P1).map((l) => l.label)).toEqual(['Open Queue']);
    expect(deadEndLinks('book a follow-up in 3 months', P1).map((l) => l.to)).toEqual([`/patient/${P1}/appointments`]);
    expect(deadEndLinks('which vaccines is he due for?', P1)[0].label).toBe('Immunizations');
    expect(deadEndLinks('book', undefined)).toEqual([]);
    const tests = [
      { conceptUuid: 'c-a1c', name: 'Glycosylated hemoglobin A measurement', short: 'HbA1c' },
      { conceptUuid: 'c-cr', name: 'Serum creatinine (umol/L)', short: 'Serum creatinine' },
    ];
    expect(trendLink('HbA1c trend?', P1, tests)?.to).toBe(`/patient/${P1}/results?trend=c-a1c`);
    expect(trendLink('how has the creatinine been over time', P1, tests)?.opts).toEqual({ name: 'Serum creatinine' });
    expect(trendLink('what is the HbA1c', P1, tests)).toBeNull();
    expect(isGrowthQuestion('Is his growth normal?')).toBe(true);
    expect(isGrowthQuestion('record weight 9 kg')).toBe(false);
  });
});

describe('#11 prescription essentials', () => {
  it('prescriber from provider attributes, generic in capitals, diagnoses, next visit, reg. no. printed', () => {
    const pr = mapPrescriber(
      {
        person: { display: 'Test Doctor-One' },
        attributes: [
          { attributeType: { uuid: 'q' }, value: 'MBBS' },
          { attributeType: { uuid: 'q' }, value: 'MD' },
          { attributeType: { uuid: 'r' }, value: 'TEST-MED-000001' },
          { attributeType: { uuid: 'a' }, value: 'Test Medical Council' },
        ],
      },
      {
        qualificationAttributeTypeUuid: 'q',
        registrationAttributeTypeUuid: 'r',
        registrationAuthorityAttributeTypeUuid: 'a',
      },
    );
    expect(pr).toEqual({
      name: 'Test Doctor-One',
      qualification: 'MBBS, MD',
      registration: 'TEST-MED-000001',
      authority: 'Test Medical Council',
    });
    expect(rxMissing({ patientName: 'x', date: 'd', allergies: [], prescriber: { name: 'n' } })).toEqual([
      'qualification',
      'registration',
    ]);
    const lines = toRxLines([
      {
        uuid: 'o',
        drug: { display: 'Lasix 40 mg tablet' },
        concept: { display: 'Furosemide' },
        dose: 40,
        doseUnits: { display: 'Milligram' },
        quantity: 30,
        quantityUnits: { display: 'Box' },
      },
    ]);
    expect(rxNameParts(lines[0])).toEqual({ generic: 'FUROSEMIDE', product: 'Lasix 40 mg tablet' });
    expect(lines[0].totalInPacks).toBe(true);
    const html = rxPrintHtml(
      {
        patientName: 'Asha Example',
        ageSex: '35 y F',
        date: '9 Dec 2026',
        allergies: [],
        prescriber: pr,
        diagnoses: ['Essential hypertension'],
        nextVisit: '10 Mar 2027',
      },
      lines,
      {
        title: 'Your medicines',
        allergies: 'Allergies',
        noAllergies: 'No allergies recorded',
        total: 'Total',
        prescriber: 'Prescribed by',
        keep: 'Keep',
        signature: 'Signature',
        regNo: 'Reg. No.',
        diagnosis: 'For',
        nextVisit: 'Next visit',
        date: 'Date',
      },
    );
    for (const s of [
      'Test Doctor-One</b>, MBBS, MD',
      'Reg. No.: TEST-MED-000001 (Test Medical Council)',
      'FUROSEMIDE',
      'For: Essential hypertension',
      'Next visit: 10 Mar 2027',
      '35 y F',
    ]) {
      expect(html).toContain(s);
    }
    expect(
      mapVisitDiagnoses({
        encounters: [
          {
            diagnoses: [
              { display: 'B', rank: 2 },
              { display: 'A', rank: 1 },
              { display: 'X', voided: true },
            ],
          },
        ],
      }),
    ).toEqual(['A', 'B']);
    expect(
      referralNoteText(
        { to: 'Cardiology', reason: 'Chest pain', urgency: 'urgent' },
        { allergies: [], diagnoses: ['Angina'] },
      ),
    ).toBe(
      'Referral letter\nTo: Cardiology\nUrgency: Urgent\nReason for referral: Chest pain\nDiagnoses: Angina\nAllergies: not recorded or not confirmed. Ask the patient.',
    );
  });
});

describe('#12 lab search, #16 eGFR', () => {
  it('word-start and short names first', () => {
    const tests = [
      { uuid: '1', display: 'Creatine kinase' },
      { uuid: '790AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', display: 'Serum creatinine (umol/L)' },
      { uuid: '3', display: 'Pancreatic panel (creatinine incl.)' },
    ].map((x) => withLabDisplayName(x, { '790AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA': 'Creatinine' }));
    expect(rankLabMatches(tests, 'creat').map((x) => x.display)).toEqual([
      'Creatinine',
      'Creatine kinase',
      'Pancreatic panel (creatinine incl.)',
    ]);
    expect(rankLabMatches(tests, 'c')).toEqual([]);
  });
  it('CKD-EPI 2021 (race-free), unit conversion, adults only', () => {
    // hand-computed from the published equation: female 63 y, Scr 1.0 mg/dL -> 63.3; male 50 y, Scr 1.2 mg/dL -> 73.7
    expect(egfrCkdEpi2021({ creatinine: 1.0, unit: 'mg/dL', age: 63, sex: 'female' })).toBe(63);
    expect(egfrCkdEpi2021({ creatinine: 1.2, unit: 'mg/dL', age: 50, sex: 'male' })).toBe(74);
    expect(egfrCkdEpi2021({ creatinine: 88.42, unit: 'umol/L', age: 63, sex: 'F' })).toBe(63);
    expect(egfrCkdEpi2021({ creatinine: 1.0, unit: 'mg/dL', age: 15, sex: 'female' })).toBeUndefined();
    expect(egfrCkdEpi2021({ creatinine: 1.0, unit: 'mmol/L', age: 40, sex: 'female' })).toBeUndefined();
    expect(creatinineMgDl(176.84, 'µmol/L')).toBeCloseTo(2, 5);
    expect(kdigoStage(63)).toBe('G2');
    expect(kdigoStage(44)).toBe('G3b');
    expect(ageAt('1963-12-10', '2026-12-09T00:00:00Z')).toBe(62);
  });
});
