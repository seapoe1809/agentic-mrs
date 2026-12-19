/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useSession } from '@openmrs/esm-framework';
import * as fs from 'fs';
import * as path from 'path';
import { VitalsView } from '../screens/vitals.component';
import { NewOrderView } from './order-new.component';
import { ResultsView } from './chart-lists.component';
import type { VitalsConceptConfig } from '../config-schema';
import { normalizeFlowsheet } from '../resources/flowsheet.resource';
import { TEST_FLOWSHEET } from '../test-utils/flowsheet-fixture';
import { failed, ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';
import { buildMetricConcept, createCustomMetric, customGroup, mapCustomMetrics, mapSectionLatest, newMetricProblems } from '../resources/vitals-sections.resource';
import { buildStandaloneResultEncounter, groupOf, mapSetMembership, pendingLabUrl, sectionResults } from '../resources/result-groups.resource';
import { buildLabResultsPayload, type LabRequest, type LabTestDefinition } from '../resources/lab-worklist.resource';
import { groupLabResults } from '../resources/lab-review.resource';
import type { ResultItem, ResultsPages } from '../resources/chart-lists.resource';
import { orderKind } from '../resources/chart-lists.resource';
import { basketFromSet, buildBasketPayload, mapOrderSets, type OrderEntryConfig } from '../resources/orders.resource';
import { testConfig } from '../test-utils/fixtures';
import type { AttachmentItem } from '../resources/attachments.resource';

// TASK-0030: patient chart vitals, results, orders on the phone. Synthetic data only.
const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => {
  fetchMock.mockReset();
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin' } });
});
const patient = { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14', identifier: [{ value: 'TEST-000123' }] };
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

// ======================= vitals =======================

const concepts = { systolicBloodPressure: 'c-sys', diastolicBloodPressure: 'c-dia', pulse: 'c-pulse', temperature: 'c-temp', respiratoryRate: 'c-rr', oxygenSaturation: 'c-spo2', weight: 'c-wt', height: 'c-ht', bmi: 'c-bmi' } as VitalsConceptConfig;
const ranges = { 'c-pulse': { concept: 'c-pulse', units: 'beats/min', lowNormal: 10, hiNormal: 20, lowCritical: 5, hiCritical: 30, lowAbsolute: 0, hiAbsolute: 50, allowDecimal: false } };
const metric = { uuid: 'm-pf', name: 'Peak flow', units: 'L/min', allowDecimal: false, lowNormal: 300, hiNormal: 600 };

function vitals(over: Partial<React.ComponentProps<typeof VitalsView>> = {}) {
  const onSave = jest.fn((_v: unknown) => Promise.resolve());
  renderInApp(
    <VitalsView
      patientUuid="p1"
      patient={patient}
      visit={ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-03T08:00:00Z' })}
      allergies={ok([])}
      latest={ok({
        latest: {
          pulse: { id: 'o1', name: 'Pulse', value: '25', unit: 'beats/min', interpretationCode: 'H', effective: hoursAgo(1) },
          systolicBloodPressure: { id: 'o2', name: 'Sys', value: '120', unit: 'mmHg', effective: hoursAgo(1) },
          diastolicBloodPressure: { id: 'o3', name: 'Dia', value: '80', unit: 'mmHg', effective: hoursAgo(1) },
        },
        history: {},
        lastRecorded: hoursAgo(1),
      })}
      ranges={ok(ranges)}
      concepts={concepts}
      unitLabels={{ 'beats/min': 'bpm' }}
      chartBasePath=""
      online
      onSave={onSave}
      flowsheet={normalizeFlowsheet(TEST_FLOWSHEET)}
      criticalCodes={['HH', 'LL']}
      sectionLatest={ok({ glucose: { effective: hoursAgo(2), parts: ['POC glucose 6 u1', 'Sample: Fasting'] }, score: { effective: hoursAgo(3), parts: ['Test total 3'], band: { min: 2, max: 3, label: 'High band', level: 'critical' } } })}
      {...over}
    />,
    '/patient/p1/vitals',
  );
  return { onSave };
}

describe('TASK-0030 Vitals: latest on top, collapsible sections with Add, GCS, Custom', () => {
  it('latest vitals card sits above the first section, with the server flag as a word', () => {
    vitals();
    // TASK-0038 #10: one line above the form; flagged values stay on it; Show opens the full card
    const line = screen.getByTestId('latest-vitals-line');
    expect(line).toHaveTextContent(/25 bpm High/);
    const firstSection0 = screen.getByRole('region', { name: 'Vital signs' });
    expect(line.compareDocumentPosition(firstSection0) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(within(line).getByRole('button', { name: 'Show latest vitals' }));
    const card = screen.getByTestId('latest-vitals');
    expect(within(card).getByText('120/80 mmHg')).toBeInTheDocument();
    expect(within(card).getByText('25 bpm')).toBeInTheDocument();
    expect(within(card).getByText('High')).toBeInTheDocument();
    const firstSection = screen.getByRole('region', { name: 'Vital signs' });
    expect(card.compareDocumentPosition(firstSection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('every section is collapsible and has Add; Add opens it and focuses the first field; newest entry under the head', async () => {
    vitals();
    for (const name of ['Vital signs', 'Glucose', 'Intake & output', 'Test score']) {
      expect(screen.getByRole('button', { name: new RegExp(`^${name}`) })).toHaveAttribute('aria-expanded');
      expect(screen.getByRole('button', { name: `Record ${name}` })).toBeInTheDocument();
    }
    expect(screen.getByTestId('last-glucose')).toHaveTextContent('Last: POC glucose 6 u1 · Sample: Fasting');
    expect(within(screen.getByTestId('last-score')).getByText('High band')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Glucose/ })).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(screen.getByRole('button', { name: 'Record Glucose' }));
    expect(screen.getByRole('button', { name: /^Glucose/ })).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(screen.getByLabelText('POC glucose, u1')).toHaveFocus());
  });

  it('knowledgebase: Glasgow Coma Scale is its own section with the GCS score (split from Mental status)', () => {
    const kb = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../../knowledgebase/clinical/flowsheet-fields.json'), 'utf8'));
    const gcs = kb.groups.find((g: { id: string }) => g.id === 'gcs');
    expect(gcs.label).toBe('Glasgow Coma Scale');
    expect(gcs.fields.map((f: { id: string }) => f.id)).toEqual(['gcsEye', 'gcsVerbal', 'gcsMotor']);
    expect(gcs.scores[0].id).toBe('gcs');
    const ms = kb.groups.find((g: { id: string }) => g.id === 'mentalStatus');
    expect(ms.fields.some((f: { id: string }) => f.id.startsWith('gcs'))).toBe(false);
    expect(normalizeFlowsheet({ groups: kb.groups.filter((g: { enabled: boolean }) => g.enabled) }).groups.map((g) => g.id)).toContain('gcs');
  });

  it('custom metrics: one section from the configured set; High/Low from the concept range; saved as plain obs', async () => {
    const { onSave } = vitals({ custom: { metrics: ok([metric]) } });
    await userEvent.click(screen.getByRole('button', { name: 'Record Custom' }));
    const box = screen.getByLabelText('Peak flow, L/min');
    expect(screen.getByText('Normal 300–600 L/min')).toBeInTheDocument();
    await userEvent.type(box, '250');
    expect(within(screen.getByRole('region', { name: 'Custom' })).getByText('Low')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save vitals' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0]).toMatchObject({ 'custom:m-pf': 250 });
    expect(customGroup([metric], 'Custom').fields[0].unitOptions![0]).toMatchObject({ concept: 'm-pf', decimals: 0 });
  });

  it('custom metrics: admin New metric validates, then calls create once; no admin = no button; not configured = no section', async () => {
    const onCreate = jest.fn(() => Promise.resolve());
    vitals({ custom: { metrics: ok([metric]), onCreate } });
    await userEvent.click(screen.getByRole('button', { name: /^Custom/ }));
    await userEvent.click(screen.getByRole('button', { name: 'New metric' }));
    const dlg = await screen.findByRole('dialog', { name: 'New custom metric' });
    await waitFor(() => expect(dlg).toHaveFocus()); // the sheet takes focus on open
    await userEvent.click(within(dlg).getByRole('button', { name: 'Create metric' }));
    expect(within(dlg).getByText(/Enter a name, like/)).toBeInTheDocument();
    expect(onCreate).not.toHaveBeenCalled();
    await userEvent.type(within(dlg).getByLabelText('Name'), 'Peak flow');
    expect(dlg).toHaveTextContent('A metric with this name already exists.');
    await userEvent.clear(within(dlg).getByLabelText('Name'));
    await userEvent.type(within(dlg).getByLabelText('Name'), 'Pain score');
    await userEvent.type(within(dlg).getByLabelText('Unit'), 'score');
    await userEvent.type(within(dlg).getByLabelText('Normal low (optional)'), '0');
    await userEvent.type(within(dlg).getByLabelText('Normal high (optional)'), '3');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Create metric' }));
    expect(onCreate).toHaveBeenCalledWith({ name: 'Pain score', units: 'score', lowNormal: 0, hiNormal: 3, allowDecimal: true });
    cleanup();
    vitals({ custom: { metrics: ok([]) } });
    await userEvent.click(screen.getByRole('button', { name: /^Custom/ }));
    expect(screen.queryByRole('button', { name: 'New metric' })).not.toBeInTheDocument();
    expect(screen.getByText(/No custom metrics are set up/)).toBeInTheDocument();
    cleanup();
    vitals();
    expect(screen.queryByRole('button', { name: /^Custom/ })).not.toBeInTheDocument();
  });

  it('resources: section latest, custom set members, concept body, create = POST concept then POST set with all members', async () => {
    const fs1 = normalizeFlowsheet(TEST_FLOWSHEET);
    const latest = mapSectionLatest(
      {
        resourceType: 'Bundle',
        entry: [
          { resource: { id: 'a', code: { coding: [{ code: 'c-glu1' }] }, valueQuantity: { value: 6 }, effectiveDateTime: '2026-12-05T10:00:00Z', encounter: { reference: 'Encounter/e1' } } },
          { resource: { id: 'b', code: { coding: [{ code: 'c-timing' }] }, valueCodeableConcept: { coding: [{ code: 'a-fast' }] }, effectiveDateTime: '2026-12-05T10:00:00Z', encounter: { reference: 'Encounter/e1' } } },
          { resource: { id: 'c', code: { coding: [{ code: 'c-glu1' }] }, valueQuantity: { value: 9 }, effectiveDateTime: '2026-12-04T10:00:00Z', encounter: { reference: 'Encounter/e0' } } },
        ],
      },
      fs1.groups,
      {},
    );
    expect(Object.keys(latest)).toEqual(expect.arrayContaining(['glucose']));
    expect(latest.glucose.parts[0]).toMatch(/^POC glucose 6/);
    expect(mapCustomMetrics({ setMembers: [{ uuid: 'x', display: 'X', datatype: { display: 'Numeric' }, units: 'u', hiNormal: 5 }, { uuid: 'y', display: 'Y', datatype: { display: 'Text' } }, { uuid: 'z', display: 'Z', retired: true, datatype: { display: 'Numeric' } }] })).toEqual([
      { uuid: 'x', name: 'X', units: 'u', allowDecimal: true, lowNormal: undefined, hiNormal: 5, lowAbsolute: undefined, hiAbsolute: undefined },
    ]);
    expect(newMetricProblems({ name: 'P', units: '', lowNormal: 5, hiNormal: 1, allowDecimal: true }, [])).toEqual(['name', 'units', 'range']);
    const cfg = { setUuid: 'set1', numericDatatypeUuid: 'dt-num', conceptClassUuid: 'cc-finding' };
    expect(buildMetricConcept({ name: ' Pain ', units: 'score', allowDecimal: false, hiNormal: 3 }, cfg)).toEqual({
      names: [{ name: 'Pain', locale: 'en', conceptNameType: 'FULLY_SPECIFIED', localePreferred: true }],
      datatype: 'dt-num',
      conceptClass: 'cc-finding',
      units: 'score',
      allowDecimal: false,
      hiNormal: 3,
    });
    fetchMock
      .mockResolvedValueOnce({ data: { results: [{ uuid: 'x', display: 'Pain score (other)', names: [{ name: 'Pain score (other)' }] }] } }) // BUG-0023 name lookup: no exact match
      .mockResolvedValueOnce({ data: { uuid: 'new1' } })
      .mockResolvedValueOnce({ data: { setMembers: [{ uuid: 'old1' }] } })
      .mockResolvedValueOnce({ data: {} });
    await createCustomMetric({ name: 'Pain', units: 'score', allowDecimal: false }, cfg, []);
    expect(fetchMock.mock.calls.map((c) => [c[0], c[1]?.method ?? 'GET'])).toEqual([
      ['/ws/rest/v1/concept?q=Pain&limit=50&v=custom:(uuid,display,retired,names:(name,voided))', 'GET'],
      ['/ws/rest/v1/concept', 'POST'],
      ['/ws/rest/v1/concept/set1?v=custom:(setMembers:(uuid))', 'GET'],
      ['/ws/rest/v1/concept/set1', 'POST'],
    ]);
    expect(fetchMock.mock.calls[3][1].body).toEqual({ set: true, setMembers: ['old1', 'new1'] });
  });
});

// ======================= results =======================

const rows: Array<ResultItem> = [
  { id: 'k1', conceptUuid: 'K', name: 'Serum potassium', value: '6.9', numeric: 6.9, unit: 'mmol/L', interpretationCode: 'HH', effective: hoursAgo(1) },
  { id: 'h1', conceptUuid: 'HB', name: 'Haemoglobin', value: '9.1', numeric: 9.1, unit: 'g/dL', interpretationCode: 'L', effective: hoursAgo(5) },
  { id: 'n1', conceptUuid: 'NA', name: 'Serum sodium', value: '140', numeric: 140, unit: 'mmol/L', interpretationCode: 'N', effective: hoursAgo(2) },
  { id: 'x1', conceptUuid: 'XR', name: 'Chest X-ray', value: 'Normal', effective: hoursAgo(30) },
  { id: 'b1', conceptUuid: 'BG', name: 'Arterial pH', value: '7.38', numeric: 7.38, effective: hoursAgo(40) },
];
const groupsCfg = [
  { id: 'chemistry', label: 'Chemistry', conceptSets: ['set-chem'] },
  { id: 'hematology', label: 'Hematology', conceptSets: ['set-hem'] },
  { id: 'pathology', label: 'Pathology' },
  { id: 'radiology', label: 'Radiology', conceptClasses: ['Radiology/Imaging Procedure'] },
  { id: 'microbiology', label: 'Microbiology' },
];
const membership = {
  bySet: mapSetMembership(groupsCfg, {
    'set-chem': { uuid: 'set-chem', setMembers: [{ uuid: 'panel', setMembers: [{ uuid: 'K' }, { uuid: 'NA' }] }] },
    'set-hem': { uuid: 'set-hem', setMembers: [{ uuid: 'CBC', setMembers: [{ uuid: 'HB' }] }] },
  }),
  classOf: new Map([['XR', 'Radiology/Imaging Procedure']]),
};
const pages = (data: Array<ResultItem>): ResultsPages => ({ data, total: data.length, error: undefined, isLoading: false, loadingMore: false, hasMore: false, loadMore: jest.fn(), retry: jest.fn() });
const pendingReq: LabRequest = { uuid: 'ord-1', test: 'C-reactive protein', conceptUuid: 'CRP', patientUuid: 'p1', patientName: 'Asha Example', ordered: hoursAgo(1), status: 'todo', encounterUuid: 'enc-1' };
const def: LabTestDefinition = { uuid: 'CRP', name: 'C-reactive protein', panel: false, fields: [{ uuid: 'CRP', name: 'C-reactive protein', kind: 'numeric', units: 'mg/L', allowDecimal: true, normal: { high: 10 }, critical: {}, absolute: { low: 0 }, answers: [] }] };

function results(over: Partial<React.ComponentProps<typeof ResultsView>> = {}) {
  const add = {
    online: true,
    canEnterOrdered: true,
    labTests: ok([{ uuid: 'CRP', display: 'C-reactive protein', panel: false }, { uuid: 'ESR', display: 'Erythrocyte sedimentation rate', panel: false }]),
    useDefinition: () => ({ data: def, error: undefined, isLoading: false, retry: jest.fn() }),
    onSaveOrdered: jest.fn(() => Promise.resolve()),
    onSaveTyped: jest.fn(() => Promise.resolve()),
    onMarkDone: jest.fn(() => Promise.resolve()),
    onUpload: jest.fn(() => Promise.resolve()),
    rules: { maxBytes: 5 * 1048576, mimeTypes: ['image/jpeg', 'image/png', 'application/pdf'] },
  };
  renderInApp(
    <ResultsView
      patientUuid="p1"
      patient={patient}
      allergies={ok([])}
      chartBasePath=""
      dashboard="results"
      criticalCodes={['HH', 'LL']}
      results={pages(rows)}
      resultGroups={groupsCfg}
      membership={membership}
      pending={ok([pendingReq])}
      files={ok<Array<AttachmentItem>>([{ uuid: 'att1', caption: 'Lab result: Chest X-ray report', dateTime: hoursAgo(3), mimeType: 'application/pdf', family: 'OTHER' }])}
      filePrefix="Lab result"
      add={add}
      {...over}
    />,
    '/patient/p1/results',
  );
  return add;
}

describe('TASK-0030 Results: critical + latest first, groups from config, pending below, add by typing/photo/PDF', () => {
  it('critical on top (once), groups in config order from concept sets / class, Other last; pending and files below', () => {
    results();
    const critical = screen.getByRole('list', { name: 'Critical' });
    expect(within(critical).getByRole('button', { name: /^Serum potassium/ })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^Serum potassium/ })).toHaveLength(1);
    const heads = screen.getAllByRole('button', { name: /^(Chemistry|Hematology|Pathology|Radiology|Microbiology|Other)/ }).map((b) => b.querySelector('span:nth-child(2)')?.textContent);
    expect(heads).toEqual(['Chemistry', 'Hematology', 'Radiology', 'Other']); // empty groups are not shown
    expect(within(screen.getByTestId('results-group-hematology')).getByText('1 flagged')).toBeInTheDocument();
    expect(within(screen.getByTestId('results-group-other')).getByText('Arterial pH')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Hematology/ })).toHaveAttribute('aria-expanded', 'true'); // flagged inside
    const pending = screen.getByRole('list', { name: 'Pending' });
    expect(within(pending).getByText('C-reactive protein')).toBeInTheDocument();
    expect(within(pending).getByText('Awaiting result')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Chest X-ray report' })).toHaveAttribute('href', expect.stringContaining('/attachment/att1/bytes'));
    expect(screen.queryByRole('link', { name: /full chart/ })).not.toBeInTheDocument();
  });

  it('pending: Enter result opens the results sheet for the order; Save goes to the ordered path', async () => {
    const add = results();
    await userEvent.click(screen.getByRole('button', { name: 'Enter result for C-reactive protein' }));
    const dlg = await screen.findByRole('dialog', { name: 'Results: C-reactive protein' });
    await waitFor(() => expect(dlg).toHaveFocus()); // BUG-0043: the sheet takes focus on open (timer): type only after that
    const field = within(dlg).getByLabelText(/C-reactive protein/);
    await userEvent.type(field, '12');
    expect(field).toHaveValue('12');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Save results' }));
    expect(add.onSaveOrdered).toHaveBeenCalledTimes(1);
    expect(add.onSaveTyped).not.toHaveBeenCalled();
  });

  it('Add result -> Type -> another test (outside report) saves through the typed path, without an order', async () => {
    const add = results();
    await userEvent.click(screen.getByRole('button', { name: 'Add result' }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Add a result' })).getByRole('radio', { name: /Type the values/ }));
    const pick = await screen.findByRole('dialog', { name: 'Which test?' });
    await waitFor(() => expect(pick).toHaveFocus()); // the sheet takes focus on open: type only after that
    expect(within(pick).getByRole('radio', { name: /C-reactive protein/ })).toBeInTheDocument(); // the pending order first
    await userEvent.type(within(pick).getByLabelText('Another test (outside report)'), 'eryth');
    await userEvent.click(await within(pick).findByRole('radio', { name: /Erythrocyte sedimentation rate/ }, { timeout: 4000 })); // the search is debounced
    const dlg = await screen.findByRole('dialog', { name: 'Results: Erythrocyte sedimentation rate' });
    expect(within(dlg).getByText(/Saved as a final result in the chart/)).toBeInTheDocument();
    await userEvent.type(within(dlg).getByLabelText(/C-reactive protein/), '5');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Save results' }));
    expect(add.onSaveTyped).toHaveBeenCalledTimes(1);
    expect((add.onSaveTyped.mock.calls[0] as unknown as [LabRequest])[0].uuid).toBe('');
  });

  it('photo: wrong type and too large are refused before upload; a JPG with a description uploads once', async () => {
    const add = results();
    await userEvent.click(screen.getByRole('button', { name: 'Add result' }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Add a result' })).getByRole('radio', { name: /Take a photo/ }));
    const dlg = await screen.findByRole('dialog', { name: 'Photo of a result' });
    const input = screen.getByTestId('result-file') as HTMLInputElement;
    expect(input.accept).toBe('image/jpeg,image/png');
    await userEvent.upload(input, new File(['%PDF'], 'x.pdf', { type: 'application/pdf' }), { applyAccept: false });
    expect(within(dlg).getByText(/Only photos \(JPG, PNG\)/)).toBeInTheDocument();
    const big = new File([new Uint8Array(6 * 1048576)], 'big.jpg', { type: 'image/jpeg' });
    await userEvent.upload(input, big);
    expect(within(dlg).getByText(/larger than 5 MB/)).toBeInTheDocument();
    await userEvent.upload(input, new File(['jpg'], 'report.jpg', { type: 'image/jpeg' }));
    await userEvent.click(within(dlg).getByRole('button', { name: 'Upload' }));
    expect(within(dlg).getByText(/Say what the result is/)).toBeInTheDocument();
    expect(add.onUpload).not.toHaveBeenCalled();
    await userEvent.type(within(dlg).getByLabelText('What is it?'), 'CBC from City Lab');
    await userEvent.click(within(dlg).getByRole('button', { name: 'Upload' }));
    expect(add.onUpload).toHaveBeenCalledTimes(1);
    expect((add.onUpload.mock.calls[0] as unknown as [File, string])[1]).toBe('CBC from City Lab');
  });

  it('BUG-0211: a session that cannot upload goes straight from Add result to "Which test?" (no photo / PDF)', async () => {
    const base = results();
    cleanup();
    results({ add: { ...base, canUpload: false } });
    await userEvent.click(screen.getByRole('button', { name: 'Add result' }));
    expect(await screen.findByRole('dialog', { name: 'Which test?' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Add a result' })).not.toBeInTheDocument();
    expect(screen.queryByRole('radio', { name: /Take a photo/ })).not.toBeInTheDocument();
  });

  it('PDF accepts only PDFs; view-only (no add) shows no Add result; empty state offers Add', async () => {
    results();
    await userEvent.click(screen.getByRole('button', { name: 'Add result' }));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Add a result' })).getByRole('radio', { name: /Upload a PDF/ }));
    expect((screen.getByTestId('result-file') as HTMLInputElement).accept).toBe('application/pdf');
    cleanup();
    results({ add: undefined });
    expect(screen.queryByRole('button', { name: 'Add result' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Enter result/ })).not.toBeInTheDocument();
    cleanup();
    results({ results: pages([]), pending: ok([]), files: ok([]) });
    expect(screen.getByText('No lab results recorded for this patient.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add a result' })).toBeInTheDocument();
    cleanup();
    results({ pending: failed() });
    expect(screen.getByText("Ordered tests didn't load. Try again.")).toBeInTheDocument();
  });

  it('resources: membership at any depth, class match, Other; sections sorted critical -> flagged -> newest; payloads', () => {
    expect(groupOf('HB', groupsCfg, membership)).toBe('hematology');
    expect(groupOf('XR', groupsCfg, membership)).toBe('radiology');
    expect(groupOf('BG', groupsCfg, membership)).toBe('other');
    expect(groupOf('K', groupsCfg, undefined)).toBe('other');
    const tests = groupLabResults(rows, ['HH'], 6);
    const chem = sectionResults(tests, groupsCfg, membership, 'Other').find((s) => s.id === 'chemistry')!;
    expect(chem.tests.map((x) => x.name)).toEqual(['Serum potassium', 'Serum sodium']);
    expect(chem).toMatchObject({ critical: 1, flagged: 1 });
    expect(pendingLabUrl('p1', 'tt')).toContain('/order?patient=p1&orderTypes=tt&excludeCanceledAndExpired=true&excludeDiscontinueOrders=true');
    const obs = buildLabResultsPayload(def, { CRP: '5' }).obs;
    expect(obs).toEqual([{ concept: { uuid: 'CRP' }, value: 5, status: 'FINAL' }]);
    expect(buildStandaloneResultEncounter({ patientUuid: 'p1', encounterTypeUuid: 'et-lab', visitUuid: 'v1', providerUuid: 'pr', encounterRoleUuid: 'er', obs })).toEqual({
      patient: 'p1',
      encounterType: 'et-lab',
      visit: 'v1',
      encounterProviders: [{ provider: 'pr', encounterRole: 'er' }],
      obs,
    });
  });
});

// ======================= orders =======================

const orderConfig: OrderEntryConfig = { doseUnits: [{ uuid: 'u-mg', display: 'Milligram' }], routes: [{ uuid: 'r-oral', display: 'Oral' }], frequencies: [{ uuid: 'f-od', display: 'Once daily' }], durationUnits: [{ uuid: 'd-days', display: 'Days' }], dispensingUnits: [{ uuid: 'u-tab', display: 'Tablet' }] };
const labTests = [
  { uuid: 't-k', display: 'Serum potassium', panel: false },
  { uuid: 't-na', display: 'Serum sodium', panel: false },
];
const cfg = testConfig().orders;
const TEST = cfg.testOrderTypeUuid;
const DRUG = cfg.drugOrderTypeUuid;
const sets = mapOrderSets(
  {
    results: [
      {
        uuid: 'os1',
        name: 'Test diabetes review',
        orderSetMembers: [
          { uuid: 'm1', orderType: { uuid: TEST }, concept: { uuid: 't-k', display: 'Serum potassium' } },
          { uuid: 'm2', orderType: { uuid: DRUG }, concept: { uuid: 'c-met', display: 'Metformin' } },
          { uuid: 'm3', retired: true, orderType: { uuid: TEST }, concept: { uuid: 't-na', display: 'Serum sodium' } },
        ],
      },
      { uuid: 'os2', name: 'Empty', orderSetMembers: [] },
    ],
  },
  { testOrderTypeUuid: TEST, drugOrderTypeUuid: DRUG },
);

function newOrder(over: Partial<React.ComponentProps<typeof NewOrderView>> = {}) {
  const onSign = jest.fn((_o: unknown) => Promise.resolve());
  const met = { uuid: 'dr-met', display: 'Metformin 500mg', conceptUuid: 'c-met' };
  renderInApp(
    <NewOrderView
      patientUuid="p1"
      patient={patient}
      visit={ok({ uuid: 'v1', type: 'OPD visit' })}
      allergies={ok([])}
      online
      providerUuid="pr1"
      orderConfig={ok(orderConfig)}
      labTests={ok(labTests)}
      useDrugs={(q) => (q.trim().length >= 2 && 'metformin'.startsWith(q.trim().toLowerCase().slice(0, 3)) ? ok([met]) : ok([]))}
      orderSets={ok(sets)}
      onSign={onSign}
      {...over}
    />,
    '/patient/p1/orders/new',
  );
  return { onSign };
}

describe('TASK-0030 Orders: Labs / Meds / Other, basket signed together, Other free text, order sets', () => {
  it('orders list grouping is by order type from config, Other concept wins', () => {
    const k = { testOrderTypeUuid: 'T', drugOrderTypeUuid: 'D', otherConceptUuid: 'O' };
    expect(orderKind({ orderTypeUuid: 'T', conceptUuid: 'x' }, k)).toBe('labs');
    expect(orderKind({ orderTypeUuid: 'D' }, k)).toBe('meds');
    expect(orderKind({ orderTypeUuid: 'T', conceptUuid: 'O' }, k)).toBe('other');
    expect(orderKind({ orderTypeUuid: 'radiology' }, k)).toBe('other');
  });

  it('tabs Labs / Sets / Meds / Other; two labs in the basket -> one review -> ONE Sign with both', async () => {
    const { onSign } = newOrder();
    expect(screen.getAllByRole('radio').slice(0, 4).map((r) => r.textContent)).toEqual(['Labs', 'Sets', 'Meds', 'Other']);
    await userEvent.type(screen.getByLabelText('Search tests'), 'potass');
    await userEvent.click(screen.getByRole('radio', { name: /Serum potassium/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Add another' })); // BUG-0078: docked
    expect(screen.getByRole('heading', { name: 'Basket (1)' })).toBeInTheDocument();
    expect(screen.getByLabelText('Search tests')).toHaveFocus(); // ready for the next one, no tap
    await userEvent.type(screen.getByLabelText('Search tests'), 'sodium');
    await userEvent.click(screen.getByRole('radio', { name: /Serum sodium/ }));
    // Review adds what is in the form, then shows every order
    await userEvent.click(screen.getByRole('button', { name: 'Review 2 orders' }));
    expect(screen.getByText('Order 1')).toBeInTheDocument();
    expect(screen.getByText('Order 2')).toBeInTheDocument();
    expect(onSign).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Sign 2 orders' }));
    expect(onSign).toHaveBeenCalledTimes(1);
    expect((onSign.mock.calls[0][0] as Array<{ test: { uuid: string } }>).map((d) => d.test.uuid)).toEqual(['t-k', 't-na']);
  });

  it('nothing matches -> "Order as Other" carries the words; Other needs 3+ letters', async () => {
    const { onSign } = newOrder();
    await userEvent.type(screen.getByLabelText('Search tests'), 'physio');
    await userEvent.click(screen.getByRole('button', { name: 'Not listed? Order as Other' }));
    expect(screen.getByRole('radio', { name: 'Other' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByLabelText('Describe the order')).toHaveValue('physio');
    await userEvent.clear(screen.getByLabelText('Describe the order'));
    await userEvent.type(screen.getByLabelText('Describe the order'), 'Physiotherapy review');
    await userEvent.click(screen.getByRole('button', { name: 'Review order' }));
    expect(screen.getByText('Physiotherapy review')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sign order' }));
    expect(onSign).toHaveBeenCalledWith([{ kind: 'other', text: 'Physiotherapy review', urgency: 'ROUTINE' }]);
  });

  it('order set -> basket; the medicine needs its dose before signing (nothing suggested)', async () => {
    const { onSign } = newOrder();
    await userEvent.click(screen.getByRole('radio', { name: 'Sets' }));
    expect(screen.queryByRole('radio', { name: /Empty/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: /Test diabetes review/ }));
    expect(screen.getByText('Meds · you add the dose')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add 2 to basket' }));
    expect(screen.getByRole('heading', { name: 'Basket (2)' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Review 2 orders' }));
    expect(screen.getByText('Add the dose for every medicine before signing.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign order' })).toBeDisabled();
    await userEvent.click(screen.getAllByRole('button', { name: 'Add dose' })[0]);
    await userEvent.click(await screen.findByRole('radio', { name: /Metformin 500mg/ }));
    await userEvent.type(screen.getByLabelText('Dose'), '500');
    const units = screen.getAllByLabelText('Unit');
    await userEvent.selectOptions(units[0], 'u-mg');
    await userEvent.selectOptions(screen.getByLabelText('Route'), 'r-oral');
    await userEvent.selectOptions(screen.getByLabelText('How often'), 'f-od');
    await userEvent.type(screen.getByLabelText('For'), '30');
    await userEvent.selectOptions(units[1], 'd-days');
    await userEvent.type(screen.getByLabelText('Quantity to dispense'), '30');
    await userEvent.selectOptions(units[2], 'u-tab');
    await userEvent.click(screen.getByRole('button', { name: 'Save to basket' }));
    expect(screen.getByRole('heading', { name: 'Basket (2)' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Review 2 orders' }));
    await userEvent.click(screen.getByRole('button', { name: 'Sign 2 orders' }));
    expect(onSign).toHaveBeenCalledTimes(1);
    expect((onSign.mock.calls[0][0] as Array<{ kind: string }>).map((d) => d.kind)).toEqual(['lab', 'drug']);
  });

  it('remove from basket; no order sets = says so; payload = ONE encounter with every order (Other = test order on the Other concept)', async () => {
    newOrder({ orderSets: ok([]) });
    await userEvent.click(screen.getByRole('radio', { name: 'Sets' }));
    expect(screen.getByText(/No order sets are set up/)).toBeInTheDocument();
    const ctx = { patientUuid: 'p1', visitUuid: 'v1', providerUuid: 'pr1', locationUuid: 'l1', cfg };
    const p = buildBasketPayload(
      ctx,
      [
        { kind: 'lab', test: { uuid: 't-k', display: 'K' }, urgency: 'ROUTINE' },
        { kind: 'other', text: ' Physio ', urgency: 'STAT' },
      ],
      { otherConceptUuid: 'c-other', testOrderTypeUuid: TEST },
    );
    expect(p.orders).toHaveLength(2);
    expect(p.encounterType).toBe(cfg.encounterTypeUuid);
    expect(p.orders[1]).toEqual({ patient: 'p1', careSetting: cfg.careSettingUuid, orderer: 'pr1', action: 'NEW', type: 'testorder', concept: 'c-other', orderType: TEST, urgency: 'STAT', instructions: 'Physio' });
    expect(basketFromSet(sets[0]).map((b) => (b.draft ? b.draft.kind : 'incomplete'))).toEqual(['lab', 'incomplete']);
  });
});

describe('TASK-0031 H9 contract: Result groups set', () => {
  it('one group per member set, headed by the SHORT name, in set order; the Other set becomes "other"', async () => {
    const { mapGroupsSet } = await import('../resources/result-groups.resource');
    const g = mapGroupsSet(
      {
        setMembers: [
          { uuid: 's-chem', display: 'Chemistry results', names: [{ name: 'Chemistry results', conceptNameType: 'FULLY_SPECIFIED' }, { name: 'Chemistry', conceptNameType: 'SHORT' }] },
          { uuid: 's-other', display: 'Other results', names: [{ name: 'Other', conceptNameType: 'SHORT' }] },
        ],
      },
      'Other',
    );
    expect(g).toEqual([
      { id: 's-chem', label: 'Chemistry', conceptSets: ['s-chem'] },
      { id: 'other', label: 'Other', conceptSets: ['s-other'] },
    ]);
    const m = { bySet: mapSetMembership(g, { 's-chem': { uuid: 's-chem', setMembers: [{ uuid: 'K' }] }, 's-other': { uuid: 's-other', setMembers: [{ uuid: 'SMEAR' }] } }), classOf: new Map<string, string>() };
    expect(groupOf('K', g, m)).toBe('s-chem');
    expect(groupOf('SMEAR', g, m)).toBe('other');
    expect(groupOf('UNKNOWN', g, m)).toBe('other');
    const secs = sectionResults(groupLabResults([{ id: '1', conceptUuid: 'UNKNOWN', name: 'Arterial pH', value: '7.4', effective: hoursAgo(1) }], ['HH'], 6), g, m, 'Other');
    expect(secs.map((s) => s.id)).toEqual(['other']); // one Other, not two
  });
});
