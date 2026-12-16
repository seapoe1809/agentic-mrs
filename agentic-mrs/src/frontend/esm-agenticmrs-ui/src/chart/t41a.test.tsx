/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useSession } from '@openmrs/esm-framework';
import { rxPrescribers, rxPrintHtml, rxShareText, toRxLines } from './patient-instructions.component';
import { calendarDay, formatCalendarDate, formatOnset, isYearOnly, yearOnlyDate } from '../utils/calendar-date';
import {
  codeCandidates,
  isCodeQuery,
  mapConditionRecords,
  mapRestConditions,
  mergeDiagnosisOptions,
  problemCode,
  updateCondition,
} from '../resources/conditions.resource';
import { ProblemsView } from './allergies-problems.component';
import { ProblemsHeaderLine, problemsLineText } from '../patient-summary/conditions-section.component';
import { availablePrograms, hiddenProgramUuids } from '../resources/programs.resource';
import { VisitDiagnosesField, problemListAdditions, type VisitDiagnosis } from '../screens/visit-diagnoses-field.component';
import { buildRecordCaption, mapAttachments, parseRecordCaption } from '../resources/attachments.resource';
import { RecordsView } from './records.component';
import { buildMedReviewPayload, mapLatestReview, mapReviewMedicines, supplyEstimate } from '../resources/med-review.resource';
import { MedReviewSheet, reviewStampText } from './med-review-sheet.component';
import { mapVisitSummary, patientLines, visitSummaryHtml, useSummaryWords } from './visit-summary.component';
import { parseSbarText, sbarHasContent, sbarNoteText } from '../resources/clinical-note.resource';
import { ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';
import { renderHook } from '@testing-library/react';

// TASK-0041 Lane A regression tests (items 1, 2, 3, 4, 5, 8, 9, 10, 13, 15, 16). Synthetic data only.
const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => {
  fetchMock.mockReset();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
});
const P1 = '00000000-0000-4000-8000-000000000001';
const words = {
  title: 'Your medicines',
  allergies: 'Allergies',
  noAllergies: 'No allergies recorded',
  total: 'Total',
  prescriber: 'Prescribed by',
  keep: 'Keep',
  signature: 'Signature',
  regNo: 'Reg. No.',
  date: 'Date',
  printedBy: 'Printed by',
};
const order = (uuid: string, name: string, orderer: { uuid: string; display: string }) => ({
  uuid,
  drug: { display: name },
  dose: 1,
  doseUnits: { display: 'Tablet' },
  orderer,
});
const DR1 = { uuid: 'pr-1', display: 'AMRS-DR-0001 - Test Doctor-One' };
const DR2 = { uuid: 'pr-2', display: 'AMRS-DR-0002 - Test Doctor-Two' };

describe('#1 prescription names the ordering clinician, never the printer', () => {
  it('one orderer: header + signature = the orderer (reg. no.), printer only in the footer', () => {
    const lines = toRxLines([order('o1', 'Metformin 1000mg', DR1), order('o2', 'Amlodipine 5mg', DR1)]);
    expect(lines[0].prescriberUuid).toBe('pr-1');
    const prs = rxPrescribers(lines, { 'pr-1': { name: 'Test Doctor-One', registration: 'TEST-MED-1', qualification: 'MBBS' } }, { name: 'Test Nurse Persona' });
    expect(prs).toEqual([{ uuid: 'pr-1', name: 'Test Doctor-One', registration: 'TEST-MED-1', qualification: 'MBBS' }]);
    const html = rxPrintHtml(
      { patientName: 'Asha', date: '10 Dec 2026', allergies: [], prescribers: prs, printedBy: { name: 'Test Nurse Persona', date: '10 Dec 2026' } },
      lines,
      words,
    );
    const header = html.slice(html.indexOf('<header>'), html.indexOf('</header>'));
    expect(header).toContain('Test Doctor-One</b>, MBBS');
    expect(header).toContain('Reg. No.: TEST-MED-1');
    expect(header).not.toContain('Nurse');
    expect(html).toMatch(/class="s">Signature<br>Test Doctor-One/);
    expect(html).toContain('<footer>Keep<p class="m">Printed by Test Nurse Persona, 10 Dec 2026</p></footer>');
    expect(rxShareText({ patientName: 'Asha', date: 'd', allergies: [], prescribers: prs }, lines, words)).toMatch(/Test Doctor-One, MBBS, Reg. No. TEST-MED-1$/);
  });
  it('two orderers: one block (lines + signature) per prescriber; a record that failed keeps the order name', () => {
    const lines = toRxLines([{ ...order('o1', 'Metformin 1000mg', DR1), dateActivated: '2026-02-01' }, { ...order('o2', 'Amlodipine 5mg', DR2), dateActivated: '2026-01-01' }]);
    const prs = rxPrescribers(lines, { 'pr-1': { name: 'Test Doctor-One' }, 'pr-2': undefined });
    expect(prs.map((p) => p.name)).toEqual(['Test Doctor-One', 'Test Doctor-Two']);
    const html = rxPrintHtml({ patientName: 'Asha', date: 'd', allergies: [], prescribers: prs }, lines, words);
    const blocks = html.split('<section class="b">').slice(1);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toContain('METFORMIN 1000MG');
    expect(blocks[0]).toContain('Signature<br>Test Doctor-One');
    expect(blocks[1]).toContain('AMLODIPINE 5MG');
    expect(blocks[1]).toContain('Signature<br>Test Doctor-Two');
  });
  it('no orderer on any line: the signed-in clinician (as before)', () => {
    expect(rxPrescribers([{ prescriber: undefined }], undefined, { name: 'Test Doctor-One' })).toEqual([{ name: 'Test Doctor-One' }]);
  });
});

describe('#2 date-only values do not move with the time zone', () => {
  const zones = ['America/New_York', 'Asia/Kolkata', 'UTC'];
  const keep = process.env.TZ;
  afterAll(() => {
    process.env.TZ = keep;
  });
  it.each(zones)('%s: onset 2020-12-10 reads 10 Dec 2020 (REST and FHIR shapes)', (tz) => {
    process.env.TZ = tz;
    expect(formatCalendarDate('2020-12-10T00:00:00.000+0000')).toBe('10 Dec 2020');
    expect(formatCalendarDate('2020-12-10T00:00:00+00:00')).toBe('10 Dec 2020');
    expect(formatCalendarDate('2020-12-10')).toBe('10 Dec 2020');
    expect(calendarDay('2020-12-10T00:00:00.000+0530')).toBe('2020-12-10');
    expect(formatCalendarDate(undefined)).toBe('');
    expect(formatCalendarDate('not a date')).toBe('');
    // the summary row and the Problems row use the same helper
    const rest = mapRestConditions({ results: [{ uuid: 'c', clinicalStatus: 'ACTIVE', onsetDate: '2020-12-10T00:00:00.000+0000', condition: { coded: { uuid: 'k', display: 'Diabetes mellitus, type 2' } } }] });
    expect(formatOnset(rest.active[0].since)).toBe('10 Dec 2020');
  });
  it('year only: stored mid-year, shown as the year', () => {
    expect(yearOnlyDate('2018')).toBe('2018-07-01');
    expect(yearOnlyDate('18')).toBeUndefined();
    expect(isYearOnly('2018-07-01T00:00:00.000+0000')).toBe(true);
    expect(formatOnset('2018-07-01T00:00:00.000+0000')).toBe('2018');
  });
});

const REST_DM = {
  uuid: 'cond-1',
  clinicalStatus: 'ACTIVE',
  onsetDate: '2020-12-10T00:00:00.000+0000',
  dateCreated: '2026-12-10T04:05:02.000+0000',
  creator: { display: 'admin', person: { display: 'Super User' } },
  condition: {
    coded: {
      uuid: '142473AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      display: 'Diabetes mellitus, type 2',
      mappings: [
        { conceptReferenceTerm: { code: '142473', conceptSource: { name: 'CIEL' } } },
        { conceptReferenceTerm: { code: 'E11.9', conceptSource: { name: 'ICD-10-WHO' } } },
        { conceptReferenceTerm: { code: '44054006', conceptSource: { name: 'SNOMED CT' } } },
      ],
    },
  },
};

describe('#3 problem list: codes, code search, Edit, recorded by', () => {
  it('codes and recorder from REST; first configured source on the row', () => {
    const [r] = mapConditionRecords({ results: [REST_DM] });
    expect(problemCode(r, ['ICD-10-WHO'])).toBe('E11.9');
    expect(problemCode(r, ['ICD-11-WHO', 'SNOMED CT'])).toBe('44054006');
    expect(r).toMatchObject({ recordedBy: 'Super User', recordedOn: '2026-12-10T04:05:02.000+0000' });
  });
  it('code-shaped queries: E11 also tries E11.9; code hits first, no duplicates', () => {
    expect(isCodeQuery('e11.9')).toBe(true);
    expect(isCodeQuery('diabetes')).toBe(false);
    expect(codeCandidates('e11')).toEqual(['E11', 'E11.9']);
    expect(codeCandidates('I10')).toEqual(['I10', 'I10.9']);
    expect(codeCandidates('J45.909')).toEqual(['J45.909']);
    expect(
      mergeDiagnosisOptions([{ uuid: 'a', display: 'Diabetes mellitus, type 2', code: 'E11.9' }], [
        { uuid: 'b', display: 'Other' },
        { uuid: 'a', display: 'Diabetes mellitus, type 2' },
      ]).map((o) => o.uuid),
    ).toEqual(['a', 'b']);
  });
  it('Problems row "E11.9 · Since 10 Dec 2020"; detail shows codes and recorder; Edit = ONE write with onset + status', async () => {
    const onEdit = jest.fn().mockResolvedValue(undefined);
    renderInApp(
      <ProblemsView
        patientUuid={P1}
        online
        records={ok(mapConditionRecords({ results: [REST_DM] }))}
        can={{ add: true, edit: true, delete: true }}
        onResolve={jest.fn()}
        onReactivate={jest.fn()}
        onDelete={jest.fn()}
        onEdit={onEdit}
        onAddClick={jest.fn()}
        now={new Date('2026-12-10T10:00:00Z')}
      />,
    );
    expect(screen.getByText('E11.9 · Since 10 Dec 2020')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open Diabetes mellitus, type 2' }));
    expect(screen.getByText('44054006')).toBeInTheDocument();
    expect(screen.getByText(/Super User, 10 Dec 2026/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Edit Diabetes mellitus, type 2' }));
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    await userEvent.click(screen.getByRole('radio', { name: 'Year only' }));
    fireEvent.change(screen.getByLabelText('Onset: year'), { target: { value: '2018' } });
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1));
    expect(onEdit.mock.calls[0][1]).toEqual({ onsetDate: '2018-07-01', status: 'ACTIVE' });
  });
  it('updateCondition posts onset + status once', async () => {
    fetchMock.mockResolvedValue({ data: {} });
    await updateCondition('c1', { onsetDate: '2019-01-02', status: 'ACTIVE' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/ws/rest/v1/condition/c1');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST', body: { onsetDate: '2019-01-02', clinicalStatus: 'ACTIVE', endDate: null } });
  });
});

describe('#4 / #10 header line: problems (and programs) first', () => {
  it('max 3 names + "+N"; tap opens Problems / Programs', async () => {
    expect(problemsLineText(['A', 'B', 'C', 'D', 'E'])).toEqual({ shown: 'A · B · C', more: 2 });
    const onP = jest.fn();
    const onG = jest.fn();
    renderInApp(
      <ProblemsHeaderLine
        conditions={{ active: [{ id: '1', name: 'Diabetes mellitus, type 2' }, { id: '2', name: 'Essential hypertension' }], everRecorded: true }}
        programs={[{ name: 'NCD', enrolled: '2024-03-01T00:00:00.000+0000' }]}
        onOpenProblems={onP}
        onOpenPrograms={onG}
      />,
    );
    expect(screen.getByText('Diabetes mellitus, type 2 · Essential hypertension')).toBeInTheDocument();
    expect(screen.getByText('NCD (enrolled 2024)')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^Problems: Diabetes/ }));
    expect(onP).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: /^Programs: NCD/ }));
    expect(onG).toHaveBeenCalled();
  });
  it('nothing rendered with no problems and no programs', () => {
    const { container } = renderInApp(<ProblemsHeaderLine conditions={{ active: [], everRecorded: true }} onOpenProblems={jest.fn()} onOpenPrograms={jest.fn()} />);
    expect(container.querySelector('[data-testid="header-problems"]')).toBeNull();
  });
  it('#10 Enrol never offers the episode / care-plan programs or config-hidden ones', () => {
    const hidden = hiddenProgramUuids({ patientChart: { episodeProgramUuid: 'ep', carePlanProgramUuids: ['cp1', 'cp2'] }, programs: { hidden: ['hiv'] } });
    expect(hidden).toEqual(['ep', 'cp1', 'cp2', 'hiv']);
    const progs = ['ep', 'cp1', 'cp2', 'hiv', 'ncd', 'tb'].map((u) => ({ uuid: u, name: u, workflows: [] }));
    expect(availablePrograms(progs, [], hidden).map((p) => p.uuid)).toEqual(['ncd', 'tb']);
  });
});

describe('#13 visit diagnoses meet the problem list', () => {
  const problems = [
    { uuid: 'dm', display: 'Diabetes mellitus, type 2' },
    { uuid: 'htn', display: 'Essential hypertension' },
  ];
  function Harness({ initial = [] as Array<VisitDiagnosis>, search = [] as Array<{ uuid: string; display: string }> }) {
    const [v, setV] = React.useState<Array<VisitDiagnosis>>(initial);
    return (
      <>
        <VisitDiagnosesField value={v} onChange={setV} useSearch={() => ok(search)} activeProblems={problems} />
        <output data-testid="adds">{JSON.stringify(problemListAdditions(v))}</output>
      </>
    );
  }
  it('active problems are one-tap chips; they never go to the problem list again', async () => {
    renderInApp(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: 'Add Diabetes mellitus, type 2 to this visit' }));
    expect(screen.getByText('On the problem list')).toBeInTheDocument();
    expect(screen.getByTestId('adds').textContent).toBe('[]');
    expect(screen.queryByRole('button', { name: 'Add Diabetes mellitus, type 2 to this visit' })).toBeNull();
  });
  it('a new diagnosis reaches the problem list only when "Also add to problem list" is ticked', async () => {
    renderInApp(<Harness search={[{ uuid: 'asthma', display: 'Asthma' }]} />);
    await userEvent.type(screen.getByLabelText('Search diagnoses'), 'asth');
    await userEvent.click(screen.getByRole('radio', { name: 'Asthma' }));
    const box = screen.getByRole('checkbox', { name: 'Also add to problem list' });
    expect(box).not.toBeChecked();
    expect(screen.getByTestId('adds').textContent).toBe('[]');
    await userEvent.click(box);
    expect(JSON.parse(screen.getByTestId('adds').textContent!)).toEqual([{ concept: { uuid: 'asthma', display: 'Asthma' }, status: 'active' }]);
  });
});

describe('#9 records: type + document date, in-app viewer, delete', () => {
  it('caption prefix round trip; untyped captions stay as written', () => {
    expect(buildRecordCaption('lab', '2026-12-02', 'HbA1c from city lab')).toBe('[Lab report 2026-12-02] HbA1c from city lab');
    expect(parseRecordCaption('[Lab report 2026-12-02] HbA1c from city lab')).toEqual({ type: 'lab', documentDate: '2026-12-02', text: 'HbA1c from city lab' });
    expect(parseRecordCaption('[Discharge summary] District hospital')).toEqual({ type: 'discharge', text: 'District hospital' });
    expect(parseRecordCaption('[Note] something')).toEqual({ text: '[Note] something' });
    expect(parseRecordCaption('Synthetic referral letter')).toEqual({ text: 'Synthetic referral letter' });
  });
  it('Records screen: type chips filter, newest first, opens in-app (no new tab), Delete = one call after confirm', async () => {
    const items = mapAttachments({
      results: [
        { uuid: 'a', dateTime: '2026-12-04T10:00:00Z', comment: '[Lab report 2026-11-30] HbA1c', bytesMimeType: 'application/pdf', bytesContentFamily: 'OTHER' },
        { uuid: 'b', dateTime: '2026-12-01T10:00:00Z', comment: '[Photo] Wound', bytesMimeType: 'image/png', bytesContentFamily: 'IMAGE' },
        { uuid: 'c', dateTime: '2026-12-02T10:00:00Z', comment: '[Referral 2026-12-02] Eye clinic', bytesMimeType: 'application/pdf', bytesContentFamily: 'OTHER' },
      ],
    });
    expect(items.map((i) => i.uuid)).toEqual(['c', 'b', 'a']); // document date when given, else upload time
    const onDelete = jest.fn().mockResolvedValue(undefined);
    const { container } = renderInApp(
      <RecordsView patientUuid={P1} records={ok(items)} online can={{ add: true, delete: true }} onDelete={onDelete} onUploaded={jest.fn()} />,
    );
    expect(container.querySelector('a[target="_blank"]')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /^Referral/ }));
    const list = screen.getByRole('list', { name: 'Records' });
    expect(within(list).getAllByRole('button')).toHaveLength(1);
    await userEvent.click(within(list).getByRole('button', { name: /Open Eye clinic/ }));
    // jsdom has no inline PDF viewer (as Android Chrome): a card + "Open in another app" (download, same origin)
    expect(screen.getByTestId('record-pdf-card')).toBeInTheDocument();
    expect(screen.getByTestId('record-open-other')).toHaveAttribute('href', '/openmrs/ws/rest/v1/attachment/c/bytes');
    await userEvent.click(screen.getByRole('button', { name: 'Delete record…' }));
    expect(screen.getByText(/only if it was added in error/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Delete record' }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledTimes(1));
    expect(onDelete.mock.calls[0][0].uuid).toBe('c');
  });
});

describe('#5 medicine review (reconciliation)', () => {
  const metformin = {
    uuid: 'o-met',
    dateActivated: '2026-09-10T15:30:00.000+0000',
    drug: { display: 'Metformin 1000mg', strength: '1000mg' },
    dose: 1000,
    doseUnits: { display: 'Milligram' },
    route: { display: 'Oral' },
    frequency: { display: 'Twice daily', frequencyPerDay: 2 },
    quantity: 90,
    quantityUnits: { display: 'Tablet' },
  };
  const amlo = { ...metformin, uuid: 'o-aml', drug: { display: 'Amlodipine 5mg', strength: '5mg' }, dose: 5, frequency: { display: 'Once daily', frequencyPerDay: 1 } };
  it('supply: 90 tablets of 1000 mg twice a day from 10 Sep runs out about 25 Oct; unknown = null', () => {
    const [aml, met] = mapReviewMedicines({ results: [metformin, amlo] });
    expect(met.supply).toEqual({ days: 45, from: '2026-09-10', runsOut: '2026-10-25' });
    expect(aml.supply?.runsOut).toBe('2026-12-09');
    expect(supplyEstimate({ ...metformin, frequencyPerDay: 2, asNeeded: true })).toBeNull();
    expect(supplyEstimate({ ...metformin, frequencyPerDay: 2, strength: null })).toBeNull();
  });
  it('mark 2 medicines (2 taps), add one outside medicine, Save = one onSave with order and outside lines', async () => {
    const onSave = jest.fn().mockResolvedValue(undefined);
    renderInApp(
      <MedReviewSheet
        open
        onClose={jest.fn()}
        medicines={{ data: mapReviewMedicines({ results: [metformin, amlo] }), retry: jest.fn() }}
        latest={null}
        online
        onSave={onSave}
        now={new Date('2026-12-10T10:00:00Z')}
      />,
    );
    expect(screen.getAllByTestId('med-supply')[1].textContent).toMatch(/90 tablets from 10 Sep 2026 · would have run out about 25 Oct 2026/);
    const met = screen.getByRole('group', { name: 'Is the patient taking Metformin 1000mg?' });
    await userEvent.click(within(met).getByRole('button', { name: 'Not taking' }));
    const aml = screen.getByRole('group', { name: 'Is the patient taking Amlodipine 5mg?' });
    await userEvent.click(within(aml).getByRole('button', { name: 'Taking' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add outside medicine' }));
    expect(screen.getByRole('button', { name: 'Save review' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Medicine name'), 'Ashwagandha churna');
    await userEvent.click(screen.getByRole('button', { name: 'AYUSH' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save review' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const [items, source] = onSave.mock.calls[0];
    expect(source).toBe('PATIENT');
    expect(items).toEqual([
      { orderUuid: 'o-aml', name: 'Amlodipine 5mg', status: 'TAKING', outside: false },
      { orderUuid: 'o-met', name: 'Metformin 1000mg', status: 'NOT_TAKING', outside: false },
      { name: 'Ashwagandha churna', status: 'TAKING', outside: true, prescriber: 'AYUSH' },
    ]);
    expect(buildMedReviewPayload({ patientUuid: P1, visitUuid: 'v1', source, items })).toEqual({
      patient: P1,
      visit: 'v1',
      items: [
        { order: 'o-aml', status: 'TAKING', source: 'PATIENT' },
        { order: 'o-met', status: 'NOT_TAKING', source: 'PATIENT' },
        { medicineName: 'Ashwagandha churna', prescriber: 'AYUSH', status: 'TAKING', source: 'PATIENT' },
      ],
    });
  });
  it('stamp text from the latest review', () => {
    const r = mapLatestReview({ results: [{ uuid: 'r', dateReviewed: '2026-12-10T09:00:00.000+0000', reviewedBy: { display: 'nurse', person: { display: 'Test Nurse' } }, items: [] }] })!;
    const t = (_k: string, d: string, o?: Record<string, unknown>) => d.replace(/\{\{(\w+)\}\}/g, (_, k) => String(o?.[k] ?? ''));
    expect(reviewStampText(r, t, new Date('2026-12-10T12:00:00Z'))).toBe('Medicines reviewed by Test Nurse today');
    expect(reviewStampText(r, t, new Date('2026-12-12T12:00:00Z'))).toBe('Medicines reviewed by Test Nurse on 10 Dec 2026');
  });
});

describe('#8 visit summary', () => {
  const visit = {
    uuid: 'v-sep',
    startDatetime: '2026-09-10T15:00:00.000+0000',
    stopDatetime: '2026-09-10T15:45:00.000+0000',
    encounters: [
      {
        uuid: 'e1',
        encounterType: { display: 'Order' },
        encounterProviders: [{ provider: { uuid: 'pr-1', display: 'AMRS-DR-0001 - Test Doctor-One' } }],
        diagnoses: [{ display: 'Essential hypertension', rank: 1, certainty: 'CONFIRMED' }],
        orders: [
          { uuid: 'o1', display: '(NEW) Metformin 1000mg: 1000.0 Milligram Oral Twice daily', action: 'NEW', orderType: { display: 'Drug Order' } },
          { uuid: 'o2', display: '(NEW) HbA1c', action: 'NEW', orderType: { display: 'Test Order' } },
        ],
      },
      { uuid: 'e2', encounterType: { display: 'Lab Results' }, obs: [{ concept: { uuid: 'a1c', display: 'HbA1c' }, value: 7.4, interpretation: 'HIGH' }] },
      { uuid: 'e3', encounterType: { display: 'Vitals' }, obs: [{ concept: { uuid: 'sbp', display: 'Systolic blood pressure' }, value: 138, interpretation: 'HIGH' }] },
      {
        uuid: 'e4',
        encounterType: { uuid: 'note-type', display: 'Visit Note' },
        obs: [{ concept: { uuid: 'note' }, value: 'Assessment:\nControlled\n\nPlan:\nRepeat HbA1c in 3 months' }],
      },
    ],
  };
  it('maps the visit and prints both parts (patient words, flags in words); escaped', () => {
    const doc = mapVisitSummary(visit, { noteEncounterTypeUuid: 'note-type', noteConceptUuid: 'note' });
    expect(doc).toMatchObject({
      diagnoses: [{ name: 'Essential hypertension', primary: true, confirmed: true }],
      started: ['Metformin 1000mg'],
      tests: ['HbA1c'],
      results: [{ name: 'HbA1c', value: '7.4', flag: 'high' }],
      vitals: [{ name: 'Systolic blood pressure', value: '138', flag: 'high' }],
      clinician: { uuid: 'pr-1', name: 'Test Doctor-One' },
    });
    expect(doc.plan).toMatch(/Repeat HbA1c in 3 months/);
    const { result } = renderHook(() => useSummaryWords());
    const w = result.current;
    const h = { patientName: 'Asha <Example>', date: '10 Dec 2026', allergies: [], clinic: 'Clinic', nextVisit: '10 Mar 2027', prescribers: [{ name: 'Test Doctor-One', registration: 'TEST-MED-1' }] };
    expect(patientLines(doc, h, w)).toEqual([
      'You came to Clinic on 10 Sep 2026.',
      'What we found: Essential hypertension.',
      'New medicines: Metformin 1000mg.',
      'Tests we asked for: HbA1c.',
      'Results to know about: HbA1c 7.4, high.',
      'Come back on 10 Mar 2027.',
      'Come back sooner if you feel worse. Bring this paper and your medicines.',
    ]);
    const html = visitSummaryHtml(doc, h, w);
    for (const s of ['Asha &lt;Example&gt;', 'Test Doctor-One', 'Reg. No.: TEST-MED-1', 'Systolic blood pressure 138, high', 'Repeat HbA1c in 3 months', 'Next visit: 10 Mar 2027']) {
      expect(html).toContain(s);
    }
    const dis = visitSummaryHtml(doc, h, w, { discharge: { admitted: '1 Sep 2026', discharged: '10 Sep 2026', course: 'Stable' } });
    expect(dis).toContain('Discharge summary');
    expect(dis).toContain('You stayed with us from 1 Sep 2026 to 10 Sep 2026.');
    expect(dis).toContain('Course in hospital');
  });
});

describe('#16 hand-over (SBAR)', () => {
  it('four headings, ticked facts under Assessment / Recommendation, parse back', () => {
    expect(sbarHasContent({})).toBe(false);
    const text = sbarNoteText(
      { situation: 'Febrile, HR 118', background: 'T2DM', assessment: 'Possible sepsis', recommendation: 'Review in 1 h' },
      [{ text: 'HR 118 (high)' }, { text: 'CBC ordered', section: 'plan' }],
    );
    expect(text).toBe(
      ['Hand-over (SBAR)', 'Situation: Febrile, HR 118', 'Background: T2DM', 'Assessment: Possible sepsis', '- HR 118 (high)', 'Recommendation: Review in 1 h', '- CBC ordered'].join('\n'),
    );
    expect(parseSbarText(text)).toEqual({
      situation: 'Febrile, HR 118',
      background: 'T2DM',
      assessment: 'Possible sepsis\n- HR 118 (high)',
      recommendation: 'Review in 1 h\n- CBC ordered',
    });
    expect(parseSbarText('Plain note')).toBeNull();
  });
});
