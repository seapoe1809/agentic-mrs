/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig } from '@openmrs/esm-framework';
import { VISIT_SUMMARY_REP, VisitSummarySheet, mapVisitSummary, patientLines, summaryWordsHindi, useSummaryWords, valueLine, visitSummaryHtml } from './visit-summary.component';

// BUG-0409: the visit / discharge summary lists every test result of the visit: repeats with their time, text results,
// members of a result set; never a note. Concept classes and shapes as the dev server sends them (GET visit, 2026-12-25).

const cls = (s: string) => ({ uuid: `8d49${s}-c2cc-11de-8d13-0010c6dffd0f` });
const TEST = cls('07b2');
const LABSET = cls('2026');
const QUESTION = cls('1e50');
const FINDING = cls('1a9a');
const MISC = cls('2774');
const DATE = { uuid: '8d4a505e-c2cc-11de-8d13-0010c6dffd0f' };
const COMPLEX = { uuid: '8d4a6242-c2cc-11de-8d13-0010c6dffd0f' };

let n = 0;
type Extra = Record<string, unknown> & { units?: string; datatype?: unknown };
const obs = (name: string, conceptClass: unknown, value: unknown, { units, datatype, id, ...rest }: Extra = {}) => ({
  uuid: `obs-${++n}`,
  display: `${name}: ${value === null ? 'null' : String(value)}`,
  obsDatetime: '2026-12-24T08:10:00.000+0000',
  concept: { uuid: (id as string) ?? `c-${name}`, display: name, conceptClass, ...(units ? { units } : {}), ...(datatype ? { datatype } : {}) },
  value,
  ...rest,
});
const enc = (display: string, list: Array<unknown>, uuid = `t-${display}`) => ({ uuid: `e-${++n}`, encounterType: { uuid, display }, obs: list });
const visitOf = (...encounters: Array<unknown>) => ({ uuid: 'v1', startDatetime: '2026-12-24T08:00:00.000+0000', encounters }) as never;
const CFG = { labEncounterTypeUuid: 't-Lab Results', noteEncounterTypeUuid: 't-Visit Note', noteConceptUuid: 'c-note' };
const words = () => renderHook(() => useSummaryWords()).result.current;
const doc = (...encounters: Array<unknown>) => mapVisitSummary(visitOf(...encounters), CFG);
const lines = (...encounters: Array<unknown>) => doc(...encounters).results.map((r) => valueLine(r, words()));
const h = { patientName: 'Test Patient', date: 'd', allergies: [] };

const early = { units: 'mmol/L', obsDatetime: '2026-12-24T08:10:00.000+0000' };
const late = { units: 'mmol/L', obsDatetime: '2026-12-24T14:05:00.000+0000' };

describe('BUG-0409: a test done more than once', () => {
  it('each value with its time, newest first, also across encounters; a test done once has no time', () => {
    expect(
      lines(
        enc('Lab Results', [obs('Potassium', TEST, 6.1, { ...early, interpretation: 'CRITICALLY_HIGH' }), obs('Sodium', TEST, 138, early)]),
        enc('Order', [obs('Potassium', TEST, 4.4, { ...late, interpretation: 'NORMAL' })]),
      ),
    ).toEqual(['Potassium 4.4 mmol/L (24 Dec 2026 14:05)', 'Potassium 6.1 mmol/L, very high, urgent (24 Dec 2026 08:10)', 'Sodium 138 mmol/L']);
  });

  it('same time: both, even with the same value; the same stored entry is listed once', () => {
    const a = obs('Potassium', TEST, 5, early);
    expect(lines(enc('Lab Results', [a, obs('Potassium', TEST, 5, early)]))).toEqual(Array(2).fill('Potassium 5 mmol/L (24 Dec 2026 08:10)'));
    expect(lines(enc('Lab Results', [a]), enc('Order', [a]))).toEqual(['Potassium 5 mmol/L']);
  });

  it('two tests with one short name are not merged: their full names, no time', () => {
    const list = [obs('Serum creatinine (umol/L)', TEST, 118, { units: 'umol/L' }), obs('Serum creatinine (mg/dL)', TEST, 1.3, { units: 'mg/dL' })];
    expect(lines(enc('Lab Results', list))).toEqual(['Serum creatinine (umol/L) 118 µmol/L', 'Serum creatinine (mg/dL) 1.3 mg/dL']);
    expect(lines(enc('Lab Results', [list[0]]))).toEqual(['Serum creatinine 118 µmol/L']);
  });

  it('no readable time: the value still shows, last; the encounter time stands in when there is one', () => {
    const none = obs('Potassium', TEST, 5.5, { units: 'mmol/L', obsDatetime: undefined });
    expect(lines(enc('Lab Results', [none, obs('Potassium', TEST, 4.4, late)]))).toEqual(['Potassium 4.4 mmol/L (24 Dec 2026 14:05)', 'Potassium 5.5 mmol/L']);
    expect(lines({ ...enc('Lab Results', [none, obs('Potassium', TEST, 4.4, late)]), encounterDatetime: '2026-12-24T16:00:00.000+0000' })[0]).toBe('Potassium 5.5 mmol/L (24 Dec 2026 16:00)');
  });

  it('removed entries and encounters stay out', () => {
    expect(lines(enc('Lab Results', [obs('Potassium', TEST, 9, { ...late, voided: true }), obs('Potassium', TEST, 4, early)]), { ...enc('Lab Results', [obs('Potassium', TEST, 8, late)]), voided: true })).toEqual(['Potassium 4 mmol/L']);
  });
});

describe('BUG-0409: text results', () => {
  it('listed, with their flag; line breaks kept; empty text is nothing', () => {
    expect(
      lines(
        enc('Lab Results', [
          obs('Dengue NS1', TEST, ' Positive ', { interpretation: 'ABNORMAL' }),
          obs('Urine culture', TEST, 'E. coli\r\nSensitive: nitrofurantoin'),
          obs('Gram stain', TEST, '  '),
        ]),
      ),
    ).toEqual(['Dengue NS1 Positive, not normal', 'Urine culture E. coli\nSensitive: nitrofurantoin']);
  });

  it('wherever a lab test is filed: a consultation, an admission, a visit note', () => {
    for (const type of ['Consultation', 'Admission', 'Visit Note', 'Inpatient Note']) {
      expect(lines(enc(type, [obs('Malaria smear', TEST, 'Positive')]))).toEqual(['Malaria smear Positive']);
    }
  });

  it('notes, note sections, consult text, instructions and stored files are not results, whatever their words', () => {
    const texts = [
      obs('Text of encounter note', QUESTION, 'Malaria positive', { id: 'c-note' }),
      obs('Subjective narrative', QUESTION, 'Test result: positive'),
      obs('Clinical impression comment', FINDING, 'Positive'),
    ];
    for (const type of ['Visit Note', 'Inpatient Note', 'Consultation', 'Hand-over (SBAR)', 'Discharge']) {
      expect(lines(enc(type, texts))).toEqual([]);
    }
    expect(lines(enc('Attachment Upload', [obs('ATT IMAGE ATTACHMENT', QUESTION, { display: 'raw file', links: {} }, { datatype: COMPLEX, comment: 'Lab result photo' })]))).toEqual([]);
    // the note text stays out even when it is filed in the lab encounter or on an order
    expect(lines(enc('Lab Results', [{ ...texts[0], order: { uuid: 'o1' } }]))).toEqual([]);
  });

  it('a form-type text on an order or in the lab encounter is a result; an unknown or missing class is shown, never dropped', () => {
    expect(lines(enc('Order', [obs('Chest X-ray report', QUESTION, 'Clear lungs', { order: { uuid: 'o1' } })]))).toEqual(['Chest X-ray report Clear lungs']);
    expect(lines(enc('Lab Results', [obs('Specimen comment', QUESTION, 'Haemolysed')]))).toEqual(['Specimen comment Haemolysed']);
    expect(lines(enc('Consultation', [obs('Bedside swab', MISC, 'Positive'), obs('Rapid test', undefined, 'Negative')]))).toEqual(['Bedside swab Positive', 'Rapid test Negative']);
  });
});

describe('BUG-0409: result sets', () => {
  const set = (members: Array<unknown>, extra = {}) => obs('Complete blood count', LABSET, null, { display: 'Complete blood count: 5.6, Few', groupMembers: members, ...extra });

  it('members are listed with unit and flag; the set adds no line; a repeat inside and outside a set is one test', () => {
    const got = lines(
      enc('Lab Results', [
        set([
          obs('Haemoglobin', TEST, 5.6, { units: 'g/dL', interpretation: 'CRITICALLY_LOW' }),
          obs('Film comment', QUESTION, 'Few target cells'),
          obs('Specimen date', QUESTION, '2026-12-23', { datatype: DATE }),
          obs('Platelets', TEST, 9, { voided: true }),
        ]),
        obs('Haemoglobin', TEST, 9.1, { units: 'g/dL', obsDatetime: '2026-12-24T20:00:00.000+0000' }),
      ]),
    );
    expect(got).toEqual([
      'Haemoglobin 9.1 g/dL (24 Dec 2026 20:00)',
      'Haemoglobin 5.6 g/dL, very low, urgent (24 Dec 2026 08:10)',
      'Film comment Few target cells',
      'Specimen date 23 Dec 2026',
    ]);
  });

  it('a set inside a set; a set whose members were all removed is nothing; one sent without members keeps its line', () => {
    expect(lines(enc('Lab Results', [set([set([obs('MCV', TEST, 80)], { concept: { uuid: 'inner', display: 'Indices', conceptClass: LABSET } })])]))).toEqual(['MCV 80']);
    expect(lines(enc('Lab Results', [set([obs('MCV', TEST, 80, { voided: true })])]))).toEqual([]);
    expect(lines(enc('Lab Results', [set([])]))).toEqual(['Complete blood count 5.6, Few']);
  });

  it('a form group is not opened up, and "null" is never printed; a set left out goes with its members', () => {
    const hpi = obs('History of present illness', FINDING, null, { groupMembers: [obs('Chief complaint', QUESTION, { display: 'Abdominal pain' }), obs('Diagnosis date', QUESTION, '2026-12-03', { datatype: DATE })] });
    expect(lines(enc('Consultation', [hpi]))).toEqual([]);
    const vaccine = obs('Immunization history', FINDING, null, { display: 'Immunization history: BCG, 2026-12-05', groupMembers: [obs('Vaccination date', QUESTION, '2026-12-05', { datatype: DATE })] });
    expect(lines(enc('Immunizations', [vaccine]))).toEqual(['Immunization history BCG, 2026-12-05']); // as before
    const dose = obs('Dose record', MISC, null, { id: 'c-dose', order: { uuid: 'o1' }, groupMembers: [obs('Dose note', QUESTION, 'Given late')] });
    expect(mapVisitSummary(visitOf(enc('Medication administration', [dose])), { ...CFG, notResultConceptUuids: ['c-dose'] }).results).toEqual([]);
  });

  it('the visit is asked for what this needs', () => {
    for (const f of ['obsDatetime', 'conceptClass:(uuid)', 'datatype:(uuid)', 'order:(uuid)', 'groupMembers:(uuid,']) {
      expect(VISIT_SUMMARY_REP).toContain(f);
    }
    expect(VISIT_SUMMARY_REP.split('(').length).toBe(VISIT_SUMMARY_REP.split(')').length);
  });
});

it('vitals are as before: first value per name, no text, no time', () => {
  const d = doc(enc('Vitals', [obs('Pulse', FINDING, 80, early), obs('Pulse', FINDING, 120, late), obs('Comment', QUESTION, 'resting')]));
  expect(d.vitals).toEqual([{ name: 'Pulse', value: '80', unit: 'mmol/L' }]);
  expect(d.results).toEqual([]);
});

describe('BUG-0409: patient part, print, share', () => {
  const encounters = () => [
    enc('Lab Results', [
      obs('Potassium', TEST, 6.1, { ...early, interpretation: 'CRITICALLY_HIGH' }),
      obs('Potassium', TEST, 4.4, late),
      obs('Sodium', TEST, 138, early),
      obs('Sodium', TEST, 139, late),
      obs('Urine culture', TEST, 'Growth <b>\nE. coli', { interpretation: 'ABNORMAL' }),
    ]),
  ];

  it('patient part: a repeated test with a flag is given whole, tests without a flag stay out; Hindi dates in figures', () => {
    const w = words();
    const line = (pw: typeof w, lang?: 'hi') => patientLines(doc(...encounters()), { clinic: 'C' }, pw, undefined, { lang }).find((l) => l.includes('Potassium'));
    expect(line(w)).toBe('Results to know about: Potassium 4.4 mmol/L (24 Dec 2026 14:05); Potassium 6.1 mmol/L, very high, urgent (24 Dec 2026 08:10); Urine culture Growth <b> E. coli, not normal.');
    expect(line(summaryWordsHindi(w), 'hi')).toContain('(24/12/2026 14:05)');
  });

  it('print, visit and discharge: every value, escaped, long text wraps and keeps its lines', () => {
    for (const opts of [{}, { discharge: { admitted: 'a', discharged: 'b' } }]) {
      const html = visitSummaryHtml(doc(...encounters()), h, words(), opts);
      expect(html).toContain('<li>Potassium 4.4 mmol/L (24 Dec 2026 14:05)</li><li>Potassium 6.1 mmol/L, very high, urgent (24 Dec 2026 08:10)</li>');
      expect(html).toContain('<ul class="r">');
      expect(html).toContain('Growth &lt;b&gt;\nE. coli');
      expect(html).toMatch(/li,\.y p\{overflow-wrap:anywhere\}\.r li\{white-space:pre-line\}/);
    }
  });

  it('on screen; the shared text keeps to the patient part (flagged tests only)', async () => {
    const share = jest.fn((_d: { text: string }) => Promise.resolve());
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    (useConfig as jest.Mock).mockReturnValue({ results: { encounterTypeUuid: 't-Lab Results' } });
    const visit = visitOf(...encounters());
    (openmrsFetch as jest.Mock).mockImplementation((url: string) => Promise.resolve({ data: url.includes('/visit/v1') ? visit : { results: [], entry: [] } }));
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <MemoryRouter>
          <VisitSummarySheet open onClose={jest.fn()} patientUuid="p1" visitUuid="v1" />
        </MemoryRouter>
      </SWRConfig>,
    );
    const p = await waitFor(() => {
      const el = within(screen.getByTestId('visit-summary')).getByText('Results:').parentElement!;
      expect(el).toHaveTextContent('Potassium 4.4 mmol/L (24 Dec 2026 14:05) · Potassium 6.1 mmol/L, very high, urgent (24 Dec 2026 08:10) · Sodium 139');
      return el;
    });
    expect(p).toHaveStyle({ whiteSpace: 'pre-line' });
    const button = screen.getByRole('button', { name: 'Share' });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    const { text } = share.mock.calls[0][0];
    // what leaves the phone is the patient part only: sending every result needs the owner's yes (PHI)
    expect(text).toContain('Potassium 6.1 mmol/L');
    expect(text).toContain('Potassium 4.4 mmol/L');
    expect(text).not.toContain('Results:');
    expect(text).not.toContain('Sodium');
    delete (navigator as { share?: unknown }).share;
  });
});
