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
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { NewOrderView } from './chart/order-new.component';
import { basketFromSet, labSetsToOrderSets, latestByConcept } from './resources/orders.resource';
import { ok } from './design-gallery/fixtures';
import { BUTTON_IDS, buttonVisible } from './shell/buttons';
import { criticalWorklistUrl, useCriticalWorklist } from './resources/critical-worklist.resource';
import { buildVisitNotePayload, mergeNoteRows, saveHandoverNote, useVisitNotes } from './resources/notes.resource';
import { noteModeFromParam } from './screens/notes.component';
import { renderInApp } from './test-utils/render';
import { testConfig } from './test-utils/fixtures';

// TASK-0042 Lane B items 10, 11, 12. Synthetic data only.
const fetchMock = openmrsFetch as jest.Mock;
const HANDOVER = '4592c604-55b6-4bf0-b90b-edb176d3261b';
beforeEach(() => {
  fetchMock.mockReset();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin', roles: [] } });
});

describe('#12 record.delete button id', () => {
  it('own id: hiding Delete leaves Add alone; every persona file in the knowledgebase has a 1/0 for it', () => {
    expect(BUTTON_IDS).toContain('record.delete');
    const cfg = { personas: [{ id: 'x', roles: ['R'], show: { 'record.add': 1, 'record.delete': 0 } }] };
    expect(buttonVisible(cfg, ['R'], 'record.delete')).toBe(false);
    expect(buttonVisible(cfg, ['R'], 'record.add')).toBe(true);
    const kb = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../../knowledgebase/ui/buttons.json'), 'utf8'));
    expect(kb.buttons.map((b: { id: string }) => b.id)).toContain('record.delete');
    expect(kb.personas).toBeUndefined(); // TASK-0062: personas are one file each (knowledgebase/ui/<persona>.json)
    for (const f of ['doctor', 'nurse', 'midlevel', 'pharmacist', 'lab_tech', 'clerk', 'super_admin']) {
      const p = JSON.parse(fs.readFileSync(path.join(__dirname, `../../../../knowledgebase/ui/${f}.json`), 'utf8'));
      expect([0, 1]).toContain(p.show['record.delete']);
      // the owner's persona files: whoever adds records may delete them only where the file says so
      expect(p.show['record.delete']).toBe(['doctor', 'midlevel', 'super_admin'].includes(f) ? 1 : 0);
    }
    // the records screen asks for the new id
    const src = fs.readFileSync(path.join(__dirname, 'chart/records.component.tsx'), 'utf8');
    expect(src).toMatch(/delete: show\('record\.delete'\)/);
  });
});

describe('#10 lab-only critical list', () => {
  it('asks the server for laboratory results only (vitals/BMI no longer use the page budget)', () => {
    expect(criticalWorklistUrl('/b', 72, 'loc-1')).toBe(
      '/b/criticalresult?unacknowledged=true&windowHours=72&limit=100&totalCount=true&v=default&category=laboratory&location=loc-1',
    );
    expect(criticalWorklistUrl('/b', 72, undefined, false)).not.toContain('category');
  });

  function Probe({ location }: { location: string }) {
    const w = useCriticalWorklist({ location });
    return <p data-testid="rows">{w.data ? w.data.map((r) => `${r.name}:${r.count}`).join('|') : w.error ? 'error' : 'loading'}</p>;
  }
  const raw = (uuid: string, concept: string, name: string) => ({
    uuid,
    patient: { uuid: 'p1', display: 'ID1 - Test Patient' },
    obs: { uuid, concept: { uuid: concept, display: name }, value: 7.2, obsDatetime: '2026-12-10T08:00:00.000+0000' },
    interpretation: 'CRITICALLY_HIGH',
  });

  it('a server that refuses category (400) is asked again without it; the client vitals filter still applies', async () => {
    const pulse = testConfig().vitals.pulse;
    fetchMock.mockImplementation((url: string) => {
      if (url.includes('/concept/')) {
        return Promise.resolve({ data: { units: 'mmol/L' } });
      }
      if (url.includes('category=laboratory')) {
        return Promise.reject(Object.assign(new Error('bad'), { response: { status: 400 } }));
      }
      return Promise.resolve({ data: { results: [raw('o1', 'k', 'Serum potassium'), raw('o2', pulse, 'Pulse')], totalCount: 2 } });
    });
    renderInApp(<Probe location="loc-400" />);
    await waitFor(() => expect(screen.getByTestId('rows')).toHaveTextContent('Serum potassium:1'));
    expect(screen.getByTestId('rows')).not.toHaveTextContent('Pulse');
    const urls = fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('criticalresult'));
    expect(urls[0]).toContain('category=laboratory');
    expect(urls.some((u) => !u.includes('category'))).toBe(true);
  });

  it('a server that answers: one call, with the category', async () => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve(url.includes('/concept/') ? { data: {} } : { data: { results: [raw('o1', 'k', 'Serum potassium')], totalCount: 1 } }),
    );
    renderInApp(<Probe location="loc-ok" />);
    await waitFor(() => expect(screen.getByTestId('rows')).toHaveTextContent('Serum potassium:1'));
    const urls = fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.includes('criticalresult'));
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('category=laboratory');
  });
});

describe('#9 Diabetes review: tick rows, last done, urine ACR orderable', () => {
  const kb = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../../knowledgebase/labs/lab-catalog.json'), 'utf8'));
  const catalog = kb.sets.map((s: Record<string, unknown>) => ({
    ...s,
    tests: (s.tests as Array<{ uuid: string; label: string; panel?: boolean }>).map((x) => ({ uuid: x.uuid, label: x.label, ...(x.panel ? { panel: true } : {}) })),
    derived: (s.derived as Array<{ label: string; from_uuid: string }>).map((d) => ({ label: d.label, fromUuid: d.from_uuid })),
    missing: s.missing,
  }));
  const HBA1C = '159644AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const ACR = '8530eea9-f3c8-44d5-a560-b7314d878232';

  it('knowledgebase: urine ACR (TASK-0043 concept) is a test of the set; nothing left "missing"', () => {
    const set = kb.sets.find((s: { id: string }) => s.id === 'diabetes-review');
    expect(set.tests.map((x: { uuid: string }) => x.uuid)).toContain(ACR);
    expect(set.missing ?? []).toEqual([]);
  });

  it('latestByConcept + basketFromSet(set, picked)', () => {
    const sets = labSetsToOrderSets(catalog);
    const r = latestByConcept(
      [
        { conceptUuid: HBA1C, value: 7.1, effective: '2026-06-01' },
        { conceptUuid: HBA1C, value: 7.4, effective: '2026-09-10' },
        { conceptUuid: 'other', value: 1, effective: '2026-12-01' },
      ],
      [HBA1C],
    );
    expect(Object.keys(r)).toEqual([HBA1C]);
    expect(r[HBA1C].value).toBe(7.4);
    const all = basketFromSet(sets[0]);
    expect(all).toHaveLength(5);
    const picked = new Set([sets[0].members[0].uuid, sets[0].members[4].uuid]);
    expect(basketFromSet(sets[0], picked).map((b) => (b.draft as { test: { display: string } }).test.display)).toEqual(['HbA1c', 'Urine ACR (spot)']);
  });

  it('every member a ticked row with "Last: …"; unticking changes the count; Add puts only the ticked ones in the basket', async () => {
    const sets = labSetsToOrderSets(catalog);
    renderInApp(
      <NewOrderView
        patientUuid="p1"
        visit={ok({ uuid: 'v1', type: 'OPD visit' })}
        allergies={ok([])}
        online
        providerUuid="pr1"
        orderConfig={ok({ doseUnits: [], routes: [], frequencies: [], durationUnits: [], quantityUnits: [] } as never)}
        labTests={ok([])}
        useDrugs={() => ok([])}
        orderSets={ok(sets)}
        useLastResults={() => ({ data: [{ conceptUuid: HBA1C, value: 7.4, unit: '%', effective: '2026-09-10T08:00:00Z' }], hasMore: false })}
        onSign={jest.fn(() => Promise.resolve())}
      />,
      '/patient/p1/orders/new',
    );
    await userEvent.click(screen.getByRole('radio', { name: 'Sets' }));
    await userEvent.click(screen.getByRole('radio', { name: /Diabetes review.*5 items/ }));
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes).toHaveLength(5);
    boxes.forEach((b) => expect(b).toBeChecked());
    expect(screen.getByText(/Labs · Last: 7\.4 % · 10 Sep 2026, \d+ \w+ ago/)).toBeInTheDocument();
    // complete result list, no fasting glucose on file
    expect(screen.getAllByText('Labs · No result on file').length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole('checkbox', { name: /Fasting glucose/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: /Lipid profile/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Add 3 to basket' }));
    expect(screen.getByRole('heading', { name: 'Basket (3)' })).toBeInTheDocument();
  });

  it('nothing ticked: the add button says so and is disabled', async () => {
    const sets = labSetsToOrderSets(catalog).map((s) => ({ ...s, members: s.members.slice(0, 1) }));
    renderInApp(
      <NewOrderView
        patientUuid="p1"
        visit={ok({ uuid: 'v1', type: 'OPD visit' })}
        allergies={ok([])}
        online
        providerUuid="pr1"
        orderConfig={ok({ doseUnits: [], routes: [], frequencies: [], durationUnits: [], quantityUnits: [] } as never)}
        labTests={ok([])}
        useDrugs={() => ok([])}
        orderSets={ok(sets)}
        onSign={jest.fn(() => Promise.resolve())}
      />,
      '/patient/p1/orders/new',
    );
    await userEvent.click(screen.getByRole('radio', { name: 'Sets' }));
    await userEvent.click(screen.getByRole('radio', { name: /Diabetes review/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: /HbA1c/ }));
    expect(screen.getByRole('button', { name: 'Tick at least one test' })).toBeDisabled();
    // no results hook given: no "Last" line and no "No result" claim
    expect(screen.queryByText(/Last:|No result on file/)).toBeNull();
  });
});

describe('#11 hand-over under its own encounter type', () => {
  const cfg = testConfig().visitNote;

  it('config default = the TASK-0043 encounter type; payload uses it without the Visit Note form', () => {
    expect(testConfig().handover?.encounterTypeUuid).toBe(HANDOVER);
    const p = buildVisitNotePayload({ patientUuid: 'p', visitUuid: 'v', text: 'Hand-over (SBAR)\nSituation: ok', cfg, encounterTypeUuid: HANDOVER });
    expect(p.encounterType).toBe(HANDOVER);
    expect(p).not.toHaveProperty('form');
    expect(p.obs).toEqual([{ concept: cfg.noteConceptUuid, value: 'Hand-over (SBAR)\nSituation: ok' }]);
    // a visit note is unchanged
    const v = buildVisitNotePayload({ patientUuid: 'p', visitUuid: 'v', text: 'x', cfg });
    expect(v.encounterType).toBe(cfg.encounterTypeUuid);
  });

  it('saveHandoverNote: a server without the hand-over type (400) gets one visit-note save; other errors are not retried', async () => {
    const args = { patientUuid: 'p', visitUuid: 'v', text: 'Hand-over (SBAR)\nSituation: ok', cfg, encounterTypeUuid: HANDOVER };
    fetchMock
      .mockRejectedValueOnce(Object.assign(new Error('unknown type'), { response: { status: 400 } }))
      .mockResolvedValueOnce({ data: { uuid: 'e1' } });
    await saveHandoverNote(args);
    const bodies = fetchMock.mock.calls.map((c) => (c[1] as { body: { encounterType: string } }).body.encounterType);
    expect(bodies).toEqual([HANDOVER, cfg.encounterTypeUuid]);
    fetchMock.mockReset();
    fetchMock.mockRejectedValueOnce(Object.assign(new Error('down'), { response: { status: 500 } }));
    await expect(saveHandoverNote(args)).rejects.toThrow('down');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('notes/new?kind=… opens that kind; anything else is ignored', () => {
    expect(noteModeFromParam('handover')).toBe('handover');
    expect(noteModeFromParam('clinician')).toBe('clinician');
    expect(noteModeFromParam('x')).toBeUndefined();
    expect(noteModeFromParam(null)).toBeUndefined();
  });

  it('mergeNoteRows: newest first, no duplicates, capped', () => {
    const r = (uuid: string, datetime: string) => ({ uuid, datetime, text: uuid });
    expect(mergeNoteRows([r('a', '2026-12-01'), r('b', '2026-12-03')], [r('h', '2026-12-02'), r('a', '2026-12-01')], 2).map((x) => x.uuid)).toEqual([
      'b',
      'h',
    ]);
  });

  function Notes() {
    const n = useVisitNotes('pt-1', cfg);
    return <p data-testid="notes">{n.data ? n.data.map((x) => x.text.split('\n')[0]).join('|') : 'loading'}</p>;
  }
  const enc = (uuid: string, at: string, text: string) => ({
    uuid,
    encounterDatetime: at,
    obs: [{ uuid: `${uuid}-o`, concept: { uuid: cfg.noteConceptUuid }, value: text }],
  });

  it('the notes list reads visit notes AND hand-overs (old hand-overs saved as visit notes still show)', async () => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve({
        data: {
          results: url.includes(`encounterType=${HANDOVER}`)
            ? [enc('h1', '2026-12-10T09:00:00.000+0000', 'Hand-over (SBAR)\nSituation: new type')]
            : [
                enc('n1', '2026-12-10T08:00:00.000+0000', 'Plain note'),
                enc('h0', '2026-12-09T08:00:00.000+0000', 'Hand-over (SBAR)\nSituation: old style'),
              ],
        },
      }),
    );
    renderInApp(<Notes />);
    await waitFor(() => expect(screen.getByTestId('notes')).toHaveTextContent('Hand-over (SBAR)|Plain note|Hand-over (SBAR)'));
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.filter((u) => u.includes('/encounter?'))).toHaveLength(2);
  });

  it('empty config = visit notes only (one read)', async () => {
    (useConfig as jest.Mock).mockReturnValue(testConfig({ handover: { encounterTypeUuid: '' } }));
    fetchMock.mockResolvedValue({ data: { results: [enc('n9', '2026-12-10T08:00:00.000+0000', 'Only note')] } });
    function One() {
      const n = useVisitNotes('pt-2', cfg);
      return <p data-testid="one">{n.data ? n.data.length : 'loading'}</p>;
    }
    renderInApp(<One />);
    await waitFor(() => expect(screen.getByTestId('one')).toHaveTextContent('1'));
    expect(fetchMock.mock.calls.filter((c) => String(c[0]).includes('/encounter?'))).toHaveLength(1);
  });
});
