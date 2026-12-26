/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { act, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { VisitSummarySheet } from './chart/visit-summary.component';
import { type DischargeChecks, type RoundFacts, WardView, type WardViewProps, wardRowWords } from './screens/ward.component';
import {
  buildAdmissionRequestBody,
  buildTransferRequestBody,
  dayOfStay,
  dispositionValue,
  mapAdmissions,
  mapBeds,
  mapDispositionAnswers,
  mapEmrConfig,
  mapWards,
  adtSupport,
  wardVitalsState,
} from './resources/ward.resource';
import { DISCHARGE_TITLE, dischargeNoteText, mapLatestDischarge, parseDischargeNote } from './resources/discharge-note.resource';
import { mapVisitSummary, patientLines, useSummaryWords, visitSummaryHtml } from './chart/visit-summary.component';
import { AdmitSheetView } from './chart/admit-sheet.component';
import { InpatientHeaderLine, stayLineText, useNearViewport } from './patient-summary/patient-summary.component';
import { buildAssistChart } from './assistant/chart-context';
import { FINISH_SCREENS, cleanAction } from './assistant/contract';
import { executeAction } from './assistant/executors';
import { chartAllows } from './assistant/scope-lock';
import { failed, ok } from './design-gallery/fixtures';
import { renderInApp } from './test-utils/render';

// TASK-0042 Lane A regression tests (items 1, 3, 4, 5, 7, 8, 15, 16). Synthetic data only.
const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => fetchMock.mockReset());

const NOW = new Date('2026-12-10T12:00:00Z');
const wards = mapWards({
  results: [
    { ward: { uuid: 'w1', display: 'Ward 1' }, totalBeds: 6, occupiedBeds: 2 },
    { ward: { uuid: 'w2', display: 'Ward 2' }, totalBeds: 3, occupiedBeds: 0 },
  ],
});
const inpatients = mapAdmissions({
  results: [
    {
      visit: { uuid: 'v1' },
      patient: { uuid: 'p1', display: 'TEST-1 - Asha Example' },
      currentInpatientLocation: { uuid: 'w1', display: 'Ward 1' },
      encounterAssigningToCurrentInpatientLocation: { encounterDatetime: '2026-12-07T18:30:00.000+0000' },
      firstAdmissionOrTransferEncounter: { encounterDatetime: '2026-12-07T18:30:00.000+0000' },
    },
    {
      visit: { uuid: 'v2' },
      patient: { uuid: 'p2', display: 'TEST-2 - Ben Example' },
      currentInpatientLocation: { uuid: 'w1', display: 'Ward 1' },
      encounterAssigningToCurrentInpatientLocation: { encounterDatetime: '2026-12-08T22:00:00.000+0000' },
      currentInpatientRequest: { dispositionType: 'TRANSFER', dispositionLocation: { display: 'Ward 2' } },
    },
  ],
});
const beds = mapBeds({
  bedLayouts: [{ bedId: 1, bedUuid: 'b1', bedNumber: 'W1-01', patients: [{ uuid: 'p1', person: { display: 'Asha Example' } }] }],
});
const config = {
  ...mapEmrConfig({
    admissionEncounterType: { uuid: 'adm' },
    transferWithinHospitalEncounterType: { uuid: 'xfer' },
    exitFromInpatientEncounterType: { uuid: 'dis' },
    transferRequestEncounterType: { uuid: 'treq' },
    clinicianEncounterRole: { uuid: 'role' },
    dispositions: [
      { type: 'ADMIT', conceptCode: 'CIEL:168619' },
      { type: 'TRANSFER', conceptCode: 'CIEL:167731' },
    ],
    dispositionDescriptor: {
      dispositionSetConcept: { uuid: 'set' },
      dispositionConcept: { uuid: 'disp' },
      internalTransferLocationConcept: { uuid: 'loc' },
      admissionLocationConcept: { uuid: 'admloc' },
    },
  }),
  dispositionUuids: mapDispositionAnswers({
    answers: [
      { uuid: 'ans-admit', mappings: [{ display: 'CIEL: 168619' }] },
      { uuid: 'ans-transfer', mappings: [{ display: 'CIEL: 167731' }, { display: 'SNOMED CT: 1234' }] },
    ],
  }),
};

const facts: RoundFacts = {
  loading: false,
  allergyStatus: 'list',
  allergies: ['Penicillin (severe)'],
  critical: ['Potassium 6.8'],
  vitalsAt: '2026-12-10T04:00:00.000Z',
  problems: ['Type 2 diabetes'],
};
const checks: DischargeChecks = { summarySavedAt: null, pending: 2, critical: 1, medsReviewedToday: false };

function setup(over: Partial<WardViewProps> = {}) {
  const props: WardViewProps = {
    ward: wards[0],
    wards: ok(wards),
    inpatients: ok(inpatients),
    requests: ok([]),
    beds: ok(beds),
    showBeds: true,
    config: ok(config),
    online: true,
    can: { admit: true, transfer: true, discharge: true, finishVisit: true },
    onAdmit: jest.fn(() => Promise.resolve()),
    onTransfer: jest.fn(() => Promise.resolve()),
    onDischarge: jest.fn(() => Promise.resolve()),
    onFinishVisit: jest.fn(() => Promise.resolve()),
    roundFacts: () => facts,
    dischargeChecks: () => checks,
    now: NOW,
    ...over,
  };
  return { props, ...renderInApp(<WardView {...props} />, '/ward/w1') };
}

describe('#7 dispositions as concept uuids (coordinator check) and the admission request', () => {
  it('answers map CIEL codes to uuids; transfer + admission request send the uuid, the code only as fallback', () => {
    expect(config.dispositionUuids).toEqual({
      'CIEL:168619': 'ans-admit',
      'CIEL:167731': 'ans-transfer',
      'SNOMEDCT:1234': 'ans-transfer',
    });
    expect(dispositionValue('CIEL:167731', config)).toBe('ans-transfer');
    expect(dispositionValue('CIEL:999', config)).toBe('CIEL:999');
    expect(buildTransferRequestBody(inpatients[0], 'w1', 'w2', config, {}).obs).toEqual([
      {
        concept: 'set',
        groupMembers: [
          { concept: 'loc', value: 'w2' },
          { concept: 'disp', value: 'ans-transfer' },
        ],
      },
    ]);
    expect(buildAdmissionRequestBody({ patientUuid: 'p9', visitUuid: 'v9' }, 'w2', 'opd', config, { providerUuid: 'prov' })).toEqual({
      patient: 'p9',
      encounterType: 'treq',
      location: 'opd',
      visit: 'v9',
      encounterProviders: [{ provider: 'prov', encounterRole: 'role' }],
      obs: [
        {
          concept: 'set',
          groupMembers: [
            { concept: 'admloc', value: 'w2' },
            { concept: 'disp', value: 'ans-admit' },
          ],
        },
      ],
    });
    expect(adtSupport(config).request).toBe(true);
  });

  it('Admit sheet: a ward is required; one tap = one onSave; Admit now only with ward.admit; blocked states say why', async () => {
    const onSave = jest.fn(() => Promise.resolve());
    const base = {
      open: true,
      onClose: jest.fn(),
      patientName: 'Asha Example',
      hasVisit: true,
      stay: null,
      wards: { ...ok(wards) },
      config: { ...ok(config) },
      online: true,
      onSave,
    };
    const a = renderInApp(<AdmitSheetView {...base} canAdmitNow />);
    const sheet = screen.getByRole('dialog', { name: 'Admit to ward' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Admit now' }));
    expect(onSave).not.toHaveBeenCalled();
    expect(within(sheet).getByText('Choose a ward.')).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('radio', { name: 'Ward 2' }));
    await userEvent.dblClick(within(sheet).getByRole('button', { name: 'Admit now' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'w2' }), true);
    a.unmount();
    const b = renderInApp(<AdmitSheetView {...base} canAdmitNow={false} />);
    expect(screen.queryByRole('button', { name: 'Admit now' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Request admission' })).toBeInTheDocument();
    b.unmount();
    const c = renderInApp(<AdmitSheetView {...base} hasVisit={false} canAdmitNow />);
    expect(screen.getByText(/Start a visit first/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Request admission' })).toBeDisabled();
    c.unmount();
    const d = renderInApp(<AdmitSheetView {...base} stay={{ ...inpatients[0], day: 4 }} canAdmitNow />);
    expect(screen.getByText(/already admitted to Ward 1/)).toBeInTheDocument();
    d.unmount();
    renderInApp(<AdmitSheetView {...base} config={{ ...ok(mapEmrConfig({ admissionEncounterType: { uuid: 'a' } })) }} canAdmitNow />);
    expect(screen.getByText(/not set up on this server/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Admit now' })).toBeDisabled();
  });
});

describe('BUG-0240: Admit now does not flash "already admitted" while the inpatient list refreshes', () => {
  // the real caller (AdmitSheet) awaits refresh() inside onSave: the patient's new stay arrives while the sheet is open
  function Harness({ fail, onClose }: { fail?: boolean; onClose: () => void }) {
    const [stay, setStay] = React.useState<(typeof inpatients)[number] | null>(null);
    const [open, setOpen] = React.useState(true);
    return (
      <AdmitSheetView
        open={open}
        onClose={() => {
          onClose();
          setOpen(false);
        }}
        patientName="Asha Example"
        hasVisit
        stay={stay}
        wards={{ ...ok(wards) }}
        config={{ ...ok(config) }}
        online
        canAdmitNow
        // as the chart opens it (`?open=admit`): Back belongs to the route, so a close never steps history back
        routed
        onSave={async () => {
          setStay({ ...inpatients[0], wardName: 'Ward 2' });
          // let the refreshed list render while the save is still pending (as `await refresh()` does)
          await new Promise((r) => setTimeout(r, 0));
          if (fail) {
            throw new Error('Failed to fetch');
          }
        }}
      />
    );
  }

  it('success: never shows the already-admitted line, then closes once', async () => {
    const onClose = jest.fn();
    const seen: Array<string> = [];
    const obs = new MutationObserver(() => seen.push(document.body.textContent ?? ''));
    obs.observe(document.body, { subtree: true, childList: true, characterData: true });
    renderInApp(<Harness onClose={onClose} />);
    const sheet = screen.getByRole('dialog', { name: 'Admit to ward' });
    await userEvent.click(within(sheet).getByRole('radio', { name: 'Ward 2' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Admit now' }));
    obs.disconnect();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(seen.some((txt) => /already admitted/.test(txt))).toBe(false);
    expect(screen.queryByText(/already admitted/)).not.toBeInTheDocument();
  });

  it('failure: unfreezes, so the retry sees the fresh stay (here: now on a ward)', async () => {
    const onClose = jest.fn();
    renderInApp(<Harness fail onClose={onClose} />);
    const sheet = screen.getByRole('dialog', { name: 'Admit to ward' });
    await userEvent.click(within(sheet).getByRole('radio', { name: 'Ward 2' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Admit now' }));
    expect(onClose).not.toHaveBeenCalled();
    expect(await screen.findByText(/already admitted to Ward 2/)).toBeInTheDocument();
  });
});

describe('#1 discharge = checklist (never blocks) + next steps instead of a dead end', () => {
  it('checklist shows summary / pending / critical / medicines; confirm writes once; then Discharge summary + Finish visit', async () => {
    const { props } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Open Asha Example' }));
    const sheet = screen.getByRole('dialog', { name: 'Asha Example' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Discharge' }));
    const list = within(sheet).getByTestId('discharge-checklist');
    expect(within(list).getByTestId('discharge-check-summary')).toHaveTextContent('Not yet · Not saved yet');
    expect(within(list).getByTestId('discharge-check-pending')).toHaveTextContent('2 tests waiting');
    expect(within(list).getByTestId('discharge-check-critical')).toHaveTextContent('1 critical');
    expect(within(list).getByTestId('discharge-check-meds')).toHaveTextContent('Not reviewed today');
    expect(within(sheet).getByText(/You can discharge Asha Example now/)).toBeInTheDocument();
    expect(within(sheet).queryByText(/stays open until it is ended/)).not.toBeInTheDocument();
    // every checklist action is a 48 px button (class from the kit; sizes checked live)
    expect(within(list).getByRole('button', { name: 'Write' })).toBeInTheDocument();
    await userEvent.dblClick(within(sheet).getByRole('button', { name: 'Confirm discharge' }));
    expect(props.onDischarge).toHaveBeenCalledTimes(1);
    const done = await screen.findByRole('dialog', { name: 'Asha Example discharged' });
    expect(within(done).getByText('Discharged from Ward 1. Bed W1-01 is free.')).toBeInTheDocument();
    expect(within(done).getByRole('button', { name: 'Discharge summary' })).toBeInTheDocument();
    await userEvent.dblClick(within(done).getByRole('button', { name: 'Finish visit' }));
    expect(props.onFinishVisit).toHaveBeenCalledTimes(1);
    expect(await within(done).findByText('The visit is finished.')).toBeInTheDocument();
    expect(within(done).queryByRole('button', { name: 'Finish visit' })).not.toBeInTheDocument();
  });

  it('BUG-0448: discharged but the bed was not freed: the next step does not say the bed is free', async () => {
    setup({ onDischarge: jest.fn(() => Promise.resolve('bed-not-freed' as const)) });
    await userEvent.click(screen.getByRole('button', { name: 'Open Asha Example' }));
    const sheet = screen.getByRole('dialog', { name: 'Asha Example' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Discharge' }));
    await userEvent.click(within(sheet).getByRole('button', { name: 'Confirm discharge' }));
    const done = await screen.findByRole('dialog', { name: 'Asha Example discharged' });
    expect(within(done).getByText('Discharged from Ward 1.')).toBeInTheDocument();
    expect(within(done).queryByText(/is free/)).toBeNull();
  });

  it('no Finish visit without visit.end; a checklist row that is done says so', async () => {
    setup({
      can: { admit: true, transfer: true, discharge: true, finishVisit: false },
      dischargeChecks: () => ({
        summarySavedAt: '2026-12-10T10:42:00.000Z',
        pending: 0,
        critical: 0,
        medsReviewedToday: true,
      }),
    });
    await userEvent.click(screen.getByRole('button', { name: 'Open Asha Example' }));
    const sheet = screen.getByRole('dialog', { name: 'Asha Example' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Discharge' }));
    expect(within(sheet).getByTestId('discharge-check-summary')).toHaveTextContent(/Done · Saved/);
    expect(within(sheet).getByTestId('discharge-check-pending')).toHaveTextContent('Done · None');
    expect(within(sheet).getByTestId('discharge-check-meds')).toHaveTextContent('Reviewed today');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Confirm discharge' }));
    const done = await screen.findByRole('dialog', { name: 'Asha Example discharged' });
    expect(within(done).queryByRole('button', { name: 'Finish visit' })).not.toBeInTheDocument();
  });
});

describe('#4 ward round sheet: safety first, one tap to Vitals / Note / Hand-over / chart', () => {
  it('shows allergies, critical, vitals age, problems, day of stay; actions navigate', async () => {
    setup();
    await userEvent.click(screen.getByRole('button', { name: 'Open Asha Example' }));
    const sheet = screen.getByRole('dialog', { name: 'Asha Example' });
    const top = within(sheet).getByTestId('ward-round-facts');
    expect(top).toHaveTextContent('Allergies: Penicillin (severe)');
    expect(top).toHaveTextContent('Critical, not acknowledged: Potassium 6.8');
    expect(top).toHaveTextContent('8 h ago');
    expect(top).toHaveTextContent('Problems: Type 2 diabetes');
    expect(within(sheet).getByText('Day 4')).toBeInTheDocument();
    const actions = within(sheet).getByRole('group', { name: 'Ward round' });
    expect(
      within(actions)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Vitals', 'Note', 'Hand-over', 'Open chart']);
    await userEvent.click(within(actions).getByRole('button', { name: 'Hand-over' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/patient/p1/notes/new?kind=handover');
  });

  it('opens the patient named in ?patient= (chart header Inpatient line)', () => {
    setup({ openPatientUuid: 'p2' });
    expect(screen.getByRole('dialog', { name: 'Ben Example' })).toBeInTheDocument();
  });
});

describe('#8 ward rows say who needs attention', () => {
  it('vitals state words, Needs vitals chip, critical in words, spoken label', async () => {
    expect(wardVitalsState(undefined, 8, NOW)).toEqual({ state: 'none' });
    expect(wardVitalsState('2026-12-10T03:00:00.000Z', 8, NOW)).toEqual({ state: 'due', hours: 9 });
    expect(wardVitalsState('2026-12-10T06:00:00.000Z', 8, NOW)).toEqual({ state: 'ok', hours: 6 });
    const t = ((k: string, d: string, o?: Record<string, unknown>) => d.replace(/\{\{(\w+)\}\}/g, (_, x) => String(o?.[x] ?? ''))) as never;
    expect(wardRowWords({ vitalsAt: '2026-12-10T03:00:00.000Z', labCritical: ['Potassium 6.8'] }, 8, t, NOW)).toEqual({
      vitals: 'Vitals due · last 9 h ago',
      needsVitals: true,
      critical: 'Critical: Potassium 6.8',
    });
    setup({ rowFacts: { p1: { vitalsAt: '2026-12-10T10:00:00.000Z' }, p2: { vitalsCritical: 'SpO₂ 86' } } });
    const asha = screen.getByRole('button', { name: /^Open Asha Example\./ });
    expect(asha).toHaveTextContent('2 h ago');
    const ben = screen.getByRole('button', {
      name: /^Open Ben Example\. No vitals since yesterday\. Critical: SpO₂ 86/,
    });
    expect(within(ben).getByText('Needs vitals')).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole('group', { name: 'Ward view' })).getByRole('button', { name: /^Needs vitals/ }));
    const list = screen.getByRole('list', { name: 'Patients' });
    expect(within(list).getAllByRole('button')).toHaveLength(1);
    expect(within(list).getByRole('button', { name: /Ben Example/ })).toBeInTheDocument();
  });
});

describe('#5 discharge summary is kept in the chart; medicines to take at home', () => {
  it('note text round-trips the course; newest of THIS visit wins; non-discharge notes ignored', () => {
    const text = dischargeNoteText({
      course: 'Admitted with DKA.\nInsulin infusion, then basal-bolus.',
      homeMedicines: ['Metformin 500 mg · Oral · Twice daily'],
      diagnoses: ['DKA'],
      admitted: '7 Dec 2026',
      discharged: '10 Dec 2026',
    });
    expect(text.startsWith(`${DISCHARGE_TITLE}\nStay: 7 Dec 2026 – 10 Dec 2026\nDiagnoses: DKA`)).toBe(true);
    expect(text).toContain('Medicines to take at home:\n- Metformin 500 mg · Oral · Twice daily');
    expect(parseDischargeNote(text)).toEqual({ course: 'Admitted with DKA.\nInsulin infusion, then basal-bolus.' });
    expect(parseDischargeNote('Hand-over (SBAR)\n...')).toBeNull();
    const enc = (uuid: string, at: string, visit: string, value: string) => ({
      uuid,
      encounterDatetime: at,
      visit: { uuid: visit },
      obs: [{ concept: { uuid: 'note' }, value }],
    });
    const raw = {
      results: [
        enc('e1', '2026-12-10T09:00:00.000+0000', 'v1', dischargeNoteText({ course: 'old', homeMedicines: [] })),
        enc('e2', '2026-12-10T10:00:00.000+0000', 'v1', dischargeNoteText({ course: 'new', homeMedicines: [] })),
        enc('e3', '2026-12-10T11:00:00.000+0000', 'v1', 'Plain visit note'),
        enc('e4', '2026-12-10T12:00:00.000+0000', 'v2', dischargeNoteText({ course: 'other visit', homeMedicines: [] })),
      ],
    };
    expect(mapLatestDischarge(raw, 'note', 'v1')).toMatchObject({ uuid: 'e2', course: 'new' });
    expect(mapLatestDischarge({ results: [] }, 'note', 'v1')).toBeNull();
  });

  it('printed discharge summary lists every medicine to take at home; the patient part names them in plain words', () => {
    const { result } = renderHook(() => useSummaryWords());
    const w = result.current;
    const doc = mapVisitSummary({ uuid: 'v1', startDatetime: '2026-12-07T18:30:00.000+0000', encounters: [] }, {});
    const dis = {
      admitted: '7 Dec 2026',
      discharged: '10 Dec 2026',
      homeMeds: ['Metformin 500 mg · Oral · Twice daily', 'Amlodipine 5 mg · Oral · Once daily'],
    };
    expect(patientLines(doc, {}, w, dis)).toContain('Medicines to take at home: Metformin 500 mg, Amlodipine 5 mg.');
    const html = visitSummaryHtml(doc, { patientName: 'Asha <Example>', date: 'd', allergies: [] }, w, {
      discharge: { ...dis, course: 'Stable.' },
    });
    expect(html).toContain('<h2>Medicines to take at home</h2><ul><li>Metformin 500 mg · Oral · Twice daily</li>');
    expect(html).toContain('Asha &lt;Example&gt;');
    expect(visitSummaryHtml(doc, { patientName: 'A', date: 'd', allergies: [] }, w)).not.toContain('Medicines to take at home');
  });
});

describe('#5 Save to chart (sheet)', () => {
  it('home medicines listed; one tap = one POST (double tap safe); reopen prefills the course from the saved note', async () => {
    (useConfig as jest.Mock).mockReturnValue({
      orders: { careSettingUuid: 'cs', drugOrderTypeUuid: 'drug' },
      visitNote: {
        encounterTypeUuid: 'vn',
        noteConceptUuid: 'note',
        encounterRoleUuid: 'role',
        formUuid: '',
        listLimit: 20,
      },
      vitals: {},
    });
    (useSession as jest.Mock).mockReturnValue({
      authenticated: true,
      currentProvider: { uuid: 'prov' },
      sessionLocation: { uuid: 'loc' },
    });
    let notes: Array<unknown> = [];
    const posts: Array<{ url: string; body: { obs: Array<{ value: string }> } }> = [];
    fetchMock.mockImplementation((url: string, init?: { method?: string; body?: unknown }) => {
      if (init?.method === 'POST' && !url.includes('/appointments/search')) {
        posts.push({ url, body: init.body as never });
        return Promise.resolve({ data: { uuid: 'new' } });
      }
      if (url.includes('/visit/v1?')) {
        return Promise.resolve({ data: { uuid: 'v1', startDatetime: '2026-12-07T18:30:00.000+0000', encounters: [] } });
      }
      if (url.includes('status=ACTIVE&orderType=drug')) {
        return Promise.resolve({
          data: {
            results: [
              {
                uuid: 'o1',
                drug: { display: 'Metformin 500 mg' },
                dose: 500,
                doseUnits: { display: 'mg' },
                route: { display: 'Oral' },
                frequency: { display: 'Twice daily' },
              },
            ],
          },
        });
      }
      if (url.includes('encounterType=vn')) {
        return Promise.resolve({ data: { results: notes } });
      }
      return Promise.resolve({ data: { results: [] } });
    });
    const a = renderInApp(
      <VisitSummarySheet open onClose={jest.fn()} patientUuid="p1" visitUuid="v1" discharge={{ admitted: '7 Dec 2026', discharged: '10 Dec 2026' }} />,
    );
    const list = await screen.findByRole('list', { name: 'Medicines to take at home' });
    expect(list).toHaveTextContent('Metformin 500 mg · 500 mg · Oral · Twice daily');
    expect(await screen.findByText('Not saved to the chart yet. Printing does not save it.')).toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Save to chart' });
    expect(save).toBeDisabled(); // nothing typed yet
    await userEvent.type(screen.getByRole('textbox', { name: /Course in hospital/ }), 'Stable on discharge.');
    await userEvent.dblClick(screen.getByRole('button', { name: 'Save to chart' }));
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toContain('/encounter');
    expect(posts[0].body.obs[0].value).toMatch(/^Discharge summary\n[\s\S]*Course in hospital:\nStable on discharge\.[\s\S]*- Metformin 500 mg/);
    a.unmount();
    notes = [
      {
        uuid: 'e1',
        encounterDatetime: '2026-12-10T10:00:00.000+0000',
        visit: { uuid: 'v1' },
        obs: [{ concept: { uuid: 'note' }, value: posts[0].body.obs[0].value }],
      },
    ];
    // reopen (another patient's URL, so the test's SWR dedupe window does not serve the earlier empty list)
    renderInApp(
      <VisitSummarySheet open onClose={jest.fn()} patientUuid="p1b" visitUuid="v1" discharge={{ admitted: '7 Dec 2026', discharged: '10 Dec 2026' }} />,
    );
    expect(await screen.findByDisplayValue('Stable on discharge.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save to chart' })).toBeDisabled(); // unchanged = nothing to save
  });
});

describe('#3 the chart knows the patient is admitted', () => {
  it('day of stay, header line words + tap, assistant chart context', async () => {
    expect(dayOfStay('2026-12-07T10:00:00', new Date('2026-12-10T09:00:00'))).toBe(4);
    expect(dayOfStay('2026-12-10T01:00:00', new Date('2026-12-10T23:00:00'))).toBe(1);
    expect(dayOfStay(undefined)).toBeUndefined();
    const stay = { ...inpatients[1], day: 3 };
    const t = ((k: string, d: string, o?: Record<string, unknown>) => d.replace(/\{\{(\w+)\}\}/g, (_, x) => String(o?.[x] ?? ''))) as never;
    expect(stayLineText({ ...inpatients[0], day: 4 }, 'W1-01', t)).toBe('Ward 1 · Bed W1-01 · day 4 (since 7 Dec)');
    const onOpen = jest.fn();
    renderInApp(<InpatientHeaderLine stay={stay} bed="W1-02" onOpen={onOpen} />);
    const line = screen.getByRole('button', { name: /^Inpatient: Ward 1 · Bed W1-02 · day 3/ });
    expect(line).toHaveTextContent('Transfer to Ward 2 requested');
    await userEvent.click(line);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(buildAssistChart({ stay: { ...inpatients[1], day: 3 }, bed: 'W1-02' }).inpatient).toEqual({
      ward: 'Ward 1',
      bed: 'W1-02',
      since: '2026-12-08',
      day: 3,
      request: 'transfer to Ward 2',
    });
    expect(buildAssistChart({ stay: null }).inpatient).toBeNull();
    expect('inpatient' in buildAssistChart({})).toBe(false);
  });
});

describe('#15 below-the-fold reads wait until near the viewport', () => {
  const keep = (window as { IntersectionObserver?: unknown }).IntersectionObserver;
  afterEach(() => {
    (window as { IntersectionObserver?: unknown }).IntersectionObserver = keep;
  });
  it('no IntersectionObserver or a forced hash = at once; otherwise only after the marker intersects', () => {
    (window as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
    expect(renderHook(() => useNearViewport(false)).result.current[1]).toBe(true);
    let fire: (hit: boolean) => void = () => undefined;
    (window as { IntersectionObserver?: unknown }).IntersectionObserver = class {
      constructor(cb: (e: Array<{ isIntersecting: boolean }>) => void) {
        fire = (hit) => cb([{ isIntersecting: hit }]);
      }
      observe() {}
      disconnect() {}
    };
    const h = renderHook(() => useNearViewport(false));
    expect(h.result.current[1]).toBe(false);
    act(() => h.result.current[0](document.createElement('div')));
    act(() => fire(false));
    expect(h.result.current[1]).toBe(false);
    act(() => fire(true));
    expect(h.result.current[1]).toBe(true);
    expect(renderHook(() => useNearViewport(true)).result.current[1]).toBe(true);
    const p = renderHook(() => useNearViewport(false));
    act(() => {
      window.dispatchEvent(new Event('beforeprint'));
    });
    expect(p.result.current[1]).toBe(true);
  });
});

describe('#16 assistant can finish a visit or a stay (opens forms only)', () => {
  const P = '00000000-0000-4000-8000-000000000042';
  it('targets pass the contract, stay in the chart lock, and navigate to the sheet / form; nothing is fetched or written', async () => {
    const d = {
      navigate: jest.fn(),
      searchPatients: jest.fn(),
      context: { screen: 'summary' as const, patientUuid: P },
      t: (_k: string, f: string) => f,
    };
    const want: Record<string, string> = {
      'visit-summary': `/patient/${P}/summary?open=visit-summary`,
      'discharge-summary': `/patient/${P}/summary?open=discharge-summary`,
      admit: `/patient/${P}/summary?open=admit`,
      handover: `/patient/${P}/notes/new?kind=handover`,
      'med-review': `/patient/${P}/medicines`,
    };
    for (const s of FINISH_SCREENS) {
      const a = cleanAction({ tool: 'open_screen', args: { screen: s } }, 2);
      expect(a?.confirm).toBe('auto');
      expect(a?.summary).not.toMatch(/^Go to/);
      expect(chartAllows(a!, P)).toBe(true);
      await executeAction(a!, d);
      expect(d.navigate).toHaveBeenLastCalledWith(want[s], undefined);
    }
    const none = await executeAction(cleanAction({ tool: 'open_screen', args: { screen: 'admit' } }, 2)!, {
      ...d,
      context: { screen: 'today' },
    });
    expect(none).toMatchObject({ kind: 'message' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('error and empty states', () => {
  it('ward failed + retry still works with the new tabs', async () => {
    const err = { ...failed<typeof inpatients>(), retry: jest.fn() };
    setup({ inpatients: err, rowFacts: {} });
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(err.retry).toHaveBeenCalled();
  });
});

describe('BUG-0351 ward sheet: allergy words only for what has loaded', () => {
  it.each([
    [{ allergies: undefined, allergyStatus: 'none' as const, allergiesFailed: true }, "Allergies couldn't be checked. Ask the patient."],
    [{ allergies: [], allergyStatus: undefined, allergiesFailed: true }, "Allergies couldn't be checked. Ask the patient."],
    [{ allergies: [], allergyStatus: undefined }, 'Loading allergies…'],
    [{ allergies: [], allergyStatus: 'unknown' as const }, 'Allergies not recorded'],
    [{ allergies: [], allergyStatus: 'none' as const }, 'No known allergies'],
  ])('%o', async (over, words) => {
    setup({ roundFacts: () => ({ ...facts, ...over }) });
    await userEvent.click(screen.getByRole('button', { name: 'Open Asha Example' }));
    expect(within(screen.getByTestId('ward-round-facts')).getByText(words)).toBeInTheDocument();
  });
});
