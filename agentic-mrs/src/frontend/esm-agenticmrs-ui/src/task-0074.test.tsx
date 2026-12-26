/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0074 / TASK-0075: `medicine.administer` (chart Medicines › Due, the confirm sheet, Check the label, Undo,
// Entered in error, ward chip, Tasks rows). The episodes module 1.7.x (GET /agenticmrs/mar, the MAR guard on
// POST /encounter) and the ai-gateway med-label.v1 contract (signed token) are mocked here. Synthetic data only.
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { PATIENT_UUID, fakePatient, testConfig } from './test-utils/fixtures';
import { BUTTON_IDS, buttonVisible } from './shell/buttons';
import { BUTTON_PRIVILEGES, READ_PRIVILEGES, buttonAllowed } from './shell/button-privileges';
import writePaths from '../../../../docker/initializer/roles-tools/write-path-privileges.json';
import {
  MAR,
  type MarItem,
  type MarPatientDue,
  UNDO_REASON,
  buildDoseBody,
  groupDue,
  mapPatientDue,
  marCorrectAllowed,
  marRefusal,
  resetMarMissingCache,
  resetMyDoses,
  saveDose,
  savedLabelResult,
  timingOf,
  voidDose,
} from './resources/mar.resource';
import { labelCheckJson, labelTokenFresh, strengthText } from './resources/med-label.resource';
import { prepareLabelPhoto, stripJpegMetadata } from './utils/image';
import { MedicinesDue, useMarFeature } from './chart/medicines-due.component';
import { MedicinesDueSection, sortWardRows, useMarWard } from './components/mar-lists.component';

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { showToast } = require('./kit/overlays.component') as { showToast: jest.Mock };

const fetchMock = openmrsFetch as jest.Mock;
const sessionMock = useSession as jest.Mock;
const configMock = useConfig as jest.Mock;

const UI = path.resolve(__dirname, '../../../../knowledgebase/ui');
const readJson = (f: string) => JSON.parse(fs.readFileSync(path.join(UI, f), 'utf8'));
const FILES = ['doctor', 'nurse', 'midlevel', 'pharmacist', 'lab_tech', 'clerk', 'super_admin'];
const files = FILES.map((f) => readJson(`${f}.json`));
const buttons = readJson('buttons.json');
const KB_CFG = {
  default: buttons.default,
  defaults: Object.fromEntries(buttons.buttons.filter((b: { default?: number }) => b.default === 0 || b.default === 1).map((b: { id: string; default: number }) => [b.id, b.default])),
  personas: files.map((p) => ({ id: p.id, roles: p.roles, show: p.show, order_policy: p.order_policy, note_policy: p.note_policy })),
};
const ADMIN_PRIVS = ['AgenticMRS: Administer Medications', 'Add Encounters', 'Add Observations', 'Get Visits', 'Get Concepts', 'Get Observations', 'Get Orders', 'Get Allergies'];
const user = (privileges?: Array<string>) => ({
  uuid: 'u-nurse',
  display: 'nurse1',
  person: { display: 'Asha Rao' },
  roles: [],
  ...(privileges ? { privileges: privileges.map((display) => ({ display })) } : {}),
});

// ---------------- fixtures (relative to the real clock: Undo windows use Date.now) ----------------

const NOW = Date.now();
const iso = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const ORDER_PARA = 'aaaaaaaa-0000-4000-8000-000000000001';
const ORDER_INS = 'aaaaaaaa-0000-4000-8000-000000000002';
const ORDER_PRN = 'aaaaaaaa-0000-4000-8000-000000000003';
const ORDER_AMOX = 'aaaaaaaa-0000-4000-8000-000000000004';
const VISIT = 'bbbbbbbb-0000-4000-8000-000000000001';

const item = (over: Partial<MarItem>): MarItem => ({
  order: ORDER_PARA,
  drug: { uuid: 'd1', display: 'Paracetamol 500 mg', strength: '500 mg', dosageForm: { uuid: 'f1', display: 'Tablet' } },
  concept: { uuid: 'c1', display: 'Paracetamol' },
  dose: 1,
  doseUnits: { uuid: 'u1', display: 'Tablet' },
  route: { uuid: 'r1', display: 'Oral' },
  frequency: { uuid: 'q1', display: 'Every 6 hours' },
  kind: 'SCHEDULED',
  windowMinutes: 60,
  slots: [],
  records: [],
  ...over,
});

const due = (results: Array<MarItem>, over: Partial<MarPatientDue> = {}): MarPatientDue => ({
  patient: PATIENT_UUID,
  configured: true,
  secondCheckMode: 'ai_label',
  warnings: [],
  counts: {},
  results,
  ...over,
});

const PARA = item({ slots: [{ scheduled: iso(-10), windowStart: iso(-70), windowEnd: iso(50), status: 'due_now' }] });
const LATE = item({ order: ORDER_AMOX, drug: { uuid: 'd4', display: 'Amoxicillin 500 mg' }, slots: [{ scheduled: iso(-120), windowStart: iso(-180), windowEnd: iso(-60), status: 'overdue' }] });
const INSULIN = item({
  order: ORDER_INS,
  drug: { uuid: 'd2', display: 'Insulin regular 100 units/mL' },
  dose: 6,
  doseUnits: { uuid: 'u2', display: 'units' },
  route: { uuid: 'r2', display: 'Subcutaneous' },
  highAlert: true,
  highAlertClasses: ['Insulin'],
  timeCritical: true,
  slots: [{ scheduled: iso(-5), windowStart: iso(-35), windowEnd: iso(25), status: 'due_now' }],
});
const PRN = item({
  order: ORDER_PRN,
  drug: { uuid: 'd3', display: 'Ondansetron 4 mg' },
  kind: 'PRN',
  asNeeded: true,
  asNeededCondition: 'nausea',
  prn: { last: null, givenLast24h: 0, maxPer24h: 3, nextAllowedAt: null, limitReached: false },
});

const PATIENT_URL = `/ws/rest/v1/agenticmrs/mar?patient=${PATIENT_UUID}`;
// BUG-0356: the due list is read with `from` = now - late_entry_max_hours (the dose history also sends `to`)
const isDueUrl = (u: string) => u.startsWith(`${PATIENT_URL}&from=`) && !u.includes('&to=');

type Call = { url: string; method: string; body?: unknown; headers?: Record<string, string> };
function serve(routes: (url: string, init?: { method?: string; body?: unknown }) => unknown) {
  const calls: Array<Call> = [];
  fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: unknown; headers?: Record<string, string> }) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body, headers: init?.headers });
    const r = routes(url, init);
    if (r instanceof Promise) {
      return r;
    }
    if (r !== undefined) {
      return { data: r };
    }
    if (url.includes('/Patient/')) {
      return { data: fakePatient };
    }
    if (url.includes('AllergyIntolerance')) {
      return { data: { resourceType: 'Bundle', entry: [] } };
    }
    if (url.includes('/Observation')) {
      return { data: { resourceType: 'Bundle', entry: [] } };
    }
    if (url.includes('/visittype')) {
      return { data: { results: [] } };
    }
    return { data: { results: [] } };
  });
  return calls;
}
const reject = (s: number, code?: string, message?: string) =>
  Promise.reject({ response: { status: s }, responseBody: code ? { error: { message: '[Invalid Submission]', globalErrors: [{ code, message }] } } : undefined });

function Panel({ visit = { uuid: VISIT } as never, online = true }: { visit?: { uuid: string } | null; online?: boolean }) {
  const feature = useMarFeature(PATIENT_UUID);
  return feature.shown ? <MedicinesDue patientUuid={PATIENT_UUID} visit={visit as never} feature={feature} online={online} /> : <p>no due segment</p>;
}
const view = (props: { visit?: { uuid: string } | null; online?: boolean } = {}) =>
  renderInApp(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <Panel {...props} />
    </SWRConfig>,
    `/patient/${PATIENT_UUID}/medicines`,
  );

beforeEach(() => {
  fetchMock.mockReset();
  showToast.mockReset();
  resetMarMissingCache();
  resetMyDoses();
  configMock.mockReturnValue(testConfig());
  sessionMock.mockReturnValue({ authenticated: true, user: user(), sessionLocation: { uuid: 'loc-ward', display: 'Ward A' }, currentProvider: { uuid: 'prov-1' } });
});

// ---------------- the switch ----------------

describe('TASK-0074 config: medicine.administer is a switch (nurse, doctor, midlevel, admin)', () => {
  it('in BUTTON_IDS; gated switch in buttons.json; privileges = the map; write path traced; gone from proposed', () => {
    expect(BUTTON_IDS).toContain('medicine.administer');
    expect(BUTTON_PRIVILEGES['medicine.administer']).toEqual([ADMIN_PRIVS]);
    const sw = buttons.buttons.find((b: { id: string }) => b.id === 'medicine.administer');
    expect(sw).toMatchObject({ gated: true, default: 0, privileges: [ADMIN_PRIVS] });
    for (const src of sw.sources) {
      expect([src, fs.existsSync(path.join(__dirname, src))]).toEqual([src, true]);
    }
    // TASK-0082 added other proposed buttons; this test only checks medicine.administer left the list.
    expect(readJson('proposed-buttons.json').buttons.map((b: { id: string }) => b.id)).not.toContain('medicine.administer');
    const wp = writePaths as unknown as { buttons: Record<string, Array<string>>; paths: Record<string, { requires: Array<Array<string>> }> };
    expect(wp.buttons['medicine.administer']).toEqual(['MAR_ADMINISTER']);
    expect(wp.paths.MAR_ADMINISTER.requires).toEqual(expect.arrayContaining([['AgenticMRS: Administer Medications']]));
    expect(READ_PRIVILEGES['mar.read']).toEqual([['Get Orders', 'Get Observations']]);
  });

  it('persona values: 1 for nurse, doctor, midlevel, admin; 0 for the others; proposed_show empty', () => {
    expect(Object.fromEntries(files.map((p) => [p.id, p.show['medicine.administer']]))).toEqual({
      doctor: 1, nurse: 1, midlevel: 1, pharmacist: 0, lab_tech: 0, clerk: 0, admin: 1,
    });
    for (const p of files) {
      expect([p.id, 'medicine.administer' in (p.proposed_show ?? {})]).toEqual([p.id, false]);
    }
    expect(files.find((p) => p.id === 'nurse').privileges.for_shown_buttons).toContain('AgenticMRS: Administer Medications');
  });

  it('visible per persona; hidden without Administer Medications', () => {
    expect(buttonVisible(KB_CFG, ['Organizational: Nurse'], 'medicine.administer')).toBe(true);
    expect(buttonVisible(KB_CFG, ['Organizational: Doctor'], 'medicine.administer')).toBe(true);
    expect(buttonVisible(KB_CFG, ['Inventory Dispensing'], 'medicine.administer')).toBe(false);
    expect(buttonAllowed(user(ADMIN_PRIVS) as never, 'medicine.administer')).toBe(true);
    expect(buttonAllowed(user(ADMIN_PRIVS.slice(1)) as never, 'medicine.administer')).toBe(false);
  });
});

// ---------------- rules / contract ----------------

describe('TASK-0074 resource: groups, the body, the refusals, the void', () => {
  it('groupDue: overdue / due now / as needed / later / recorded in the proposal order; one-time in STAT', () => {
    const one = item({ order: 'one', kind: 'ONE_TIME', slots: [{ scheduled: iso(-1), status: 'due_now' }] });
    const later = item({ order: 'lat', slots: [{ scheduled: iso(300), status: 'later' }] });
    const given = item({ order: 'giv', records: [{ uuid: 'r1', outcome: 'given', actual: iso(-30), by: 'Ravi P' }], slots: [{ scheduled: iso(-30), status: 'given' }] });
    const g = groupDue(due([PARA, LATE, PRN, one, later, given, item({ order: 'nst', kind: 'UNSCHEDULED' })]));
    expect(g.overdue.map((e) => e.item.order)).toEqual([ORDER_AMOX]);
    expect(g.dueNow.map((e) => e.item.order)).toEqual([ORDER_PARA, 'nst']);
    expect(g.prn.map((e) => e.item.order)).toEqual([ORDER_PRN]);
    expect(g.stat.map((e) => e.item.order)).toEqual(['one']);
    expect(g.later.map((e) => e.item.order)).toEqual(['lat']);
    expect(g.recorded.map((e) => e.record?.uuid)).toEqual(['r1']);
  });

  it('timingOf uses the server window: on time / early / late', () => {
    const slot = PARA.slots[0];
    expect(timingOf(slot, new Date(NOW))).toBe('onTime');
    expect(timingOf(slot, new Date(NOW + 60 * 60_000))).toBe('late');
    expect(timingOf(slot, new Date(NOW - 80 * 60_000))).toBe('early');
    expect(timingOf(undefined, new Date())).toBeUndefined();
  });

  it('buildDoseBody: the contract body (group + order, outcome, scheduled time, dose, label token); PRN has no scheduled time', () => {
    const b = buildDoseBody({
      uuid: 'u-1',
      patientUuid: PATIENT_UUID,
      visitUuid: VISIT,
      locationUuid: 'loc-ward',
      draft: { outcome: 'given', item: PARA, slot: PARA.slots[0], at: new Date(NOW), doseGiven: 1, labelCheck: '{"token":"t.s"}' },
    });
    expect(b).toMatchObject({ uuid: 'u-1', patient: PATIENT_UUID, visit: VISIT, location: 'loc-ward', encounterType: MAR.encounterType });
    expect(b.encounterDatetime).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{4}$/);
    expect(b).not.toHaveProperty('encounterProviders');
    expect(b.obs).toHaveLength(1);
    expect(b.obs[0]).toMatchObject({ concept: MAR.group, order: ORDER_PARA });
    const m = Object.fromEntries(b.obs[0].groupMembers.map((x) => [x.concept, x.value]));
    expect(m[MAR.outcome]).toBe('3a7d0174-0000-4000-8000-000000000011');
    expect(m[MAR.doseGiven]).toBe(1);
    expect(m[MAR.labelExtracted]).toBe('{"token":"t.s"}');
    expect(String(m[MAR.scheduledTime])).toMatch(/[+-]\d{4}$/);
    const prn = buildDoseBody({ uuid: 'u-2', patientUuid: PATIENT_UUID, visitUuid: VISIT, draft: { outcome: 'given', item: PRN, slot: PARA.slots[0], at: new Date(), givenFor: 'nausea' } });
    const pm = prn.obs[0].groupMembers.map((x) => x.concept);
    expect(pm).not.toContain(MAR.scheduledTime);
    expect(pm).toContain(MAR.givenFor);
    const ng = buildDoseBody({ uuid: 'u-3', patientUuid: PATIENT_UUID, visitUuid: VISIT, draft: { outcome: 'not_given', item: PARA, at: new Date(), reason: '3a7d0174-0000-4000-8000-000000000021', doseGiven: 1, site: 'x' } });
    const nm = ng.obs[0].groupMembers.map((x) => x.concept);
    expect(nm).toContain(MAR.reasonNotGiven);
    expect(nm).not.toContain(MAR.doseGiven);
    expect(nm).not.toContain(MAR.site);
  });

  it('labelCheckJson: the signed token ONLY (never loose fields, never expiry_text); no token = nothing sent', () => {
    const reply = {
      legible: true,
      label: { drug_name: 'Paracetamol', strength: { value: 500, unit: 'mg' }, expiry: null, expiry_text: '03/04/2027' },
      engine: 'medgemma',
      model: 'medgemma2:latest',
      token: 'eyJ2IjoxfQ.c2ln', // gitleaks:allow (fake token fixture)
    };
    expect(labelCheckJson(reply as never)).toBe('{"token":"eyJ2IjoxfQ.c2ln"}'); // gitleaks:allow (fake token fixture)
    expect(labelCheckJson({ ...reply, token: null } as never)).toBeUndefined();
    expect(labelTokenFresh(NOW - 60_000, NOW)).toBe(true);
    expect(labelTokenFresh(NOW - 5 * 60_000, NOW)).toBe(false);
  });

  it('saveDose: POST /encounter with the client uuid; a lost reply reads it back; alreadySaved = saved; refusals keep their code and words', async () => {
    const body = buildDoseBody({ uuid: 'u-9', patientUuid: PATIENT_UUID, visitUuid: VISIT, draft: { outcome: 'given', item: PARA, slot: PARA.slots[0], at: new Date(), doseGiven: 1 } });
    const rec = { uuid: 'u-9', patient: { uuid: PATIENT_UUID }, obs: [{ concept: { uuid: MAR.group }, groupMembers: [{ concept: { uuid: MAR.labelResult }, value: { uuid: '3a7d0174-0000-4000-8000-000000000061' } }] }] };
    fetchMock.mockResolvedValueOnce({ data: rec });
    const r1 = await saveDose(body);
    expect(r1.outcome).toBe('saved');
    expect(savedLabelResult(r1.record)).toBe('match');
    expect(fetchMock.mock.calls[0][0]).toMatch(/^\/ws\/rest\/v1\/encounter\?v=custom:/);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST', body });
    fetchMock.mockReset();
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce({ data: rec });
    expect((await saveDose(body)).outcome).toBe('already-saved');
    expect(fetchMock.mock.calls[1][0]).toBe('/ws/rest/v1/encounter/u-9?v=custom:(uuid,voided,patient:(uuid),obs:(uuid,concept:(uuid),groupMembers:(concept:(uuid),value:(uuid))))');
    fetchMock.mockReset();
    fetchMock.mockImplementationOnce(() => reject(400, 'agenticmrs.mar.alreadySaved', 'This dose was already recorded')).mockResolvedValueOnce({ data: rec });
    expect((await saveDose(body)).outcome).toBe('already-saved');
    fetchMock.mockReset();
    fetchMock.mockImplementationOnce(() => reject(400, 'agenticmrs.mar.duplicate', 'Not recorded. This dose was already given at 08:05 by Ravi P.'));
    const e = await saveDose(body).catch((x) => x);
    expect(marRefusal(e)).toEqual({ code: 'duplicate', message: 'Not recorded. This dose was already given at 08:05 by Ravi P.' });
  });

  it('voidDose: DELETE with the reason; 403 forbidden; 400 refused with words; no answer unknown', async () => {
    fetchMock.mockResolvedValueOnce({ data: null });
    expect(await voidDose('e-1', UNDO_REASON)).toEqual({ kind: 'done' });
    expect(fetchMock.mock.calls[0]).toEqual([`/ws/rest/v1/encounter/e-1?reason=${encodeURIComponent(UNDO_REASON)}`, { method: 'DELETE' }]);
    fetchMock.mockImplementationOnce(() => reject(403));
    expect((await voidDose('e-1', 'x')).kind).toBe('forbidden');
    fetchMock.mockImplementationOnce(() => reject(400, 'agenticmrs.mar.reasonRequired', 'Give the reason the dose record is in error.'));
    expect(await voidDose('e-1', 'x')).toEqual({ kind: 'refused', message: 'Give the reason the dose record is in error.' });
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect((await voidDose('e-1', 'x')).kind).toBe('unknown');
  });

  it('marCorrectAllowed: own (24 h) needs Administer; anyone else needs Correct; both need the core void privileges', () => {
    const core = ['Edit Encounters', 'Edit Observations', 'Get Admission Locations', 'Get Beds'];
    expect(marCorrectAllowed(user([...core, 'AgenticMRS: Administer Medications']) as never, true)).toBe(true);
    expect(marCorrectAllowed(user([...core, 'AgenticMRS: Administer Medications']) as never, false)).toBe(false);
    expect(marCorrectAllowed(user([...core, 'AgenticMRS: Correct Medication Administration']) as never, false)).toBe(true);
    expect(marCorrectAllowed(user(['AgenticMRS: Correct Medication Administration']) as never, false)).toBe(false);
    expect(marCorrectAllowed(user() as never, false)).toBe(true); // unknown privileges: the server decides
  });

  it('mapPatientDue keeps configured:false and fills missing arrays', () => {
    expect(mapPatientDue({ configured: false, results: [{ order: 'x', kind: 'WEIRD' }] })).toMatchObject({ configured: false, results: [{ order: 'x', kind: 'UNSCHEDULED', slots: [], records: [] }] });
  });
});

describe('TASK-0075 photo: EXIF is stripped before the photo leaves the phone', () => {
  const seg = (marker: number, payload: Array<number>) => [0xff, marker, ((payload.length + 2) >> 8) & 0xff, (payload.length + 2) & 0xff, ...payload];
  const exif = seg(0xe1, Array.from(Buffer.from('Exif\0\0GPS 12.97N 77.59E')));
  const jfif = seg(0xe0, Array.from(Buffer.from('JFIF\0')));
  const dqt = seg(0xdb, [0, 1, 2, 3]);
  const sos = [0xff, 0xda, 0, 4, 1, 2, 9, 9, 9, 0xff, 0xd9];
  const jpeg = new Uint8Array([0xff, 0xd8, ...jfif, ...exif, ...seg(0xfe, [65, 66]), ...dqt, ...sos]);

  it('stripJpegMetadata drops APP1 (EXIF) and comments, keeps JFIF, tables and the scan', () => {
    const out = stripJpegMetadata(jpeg)!;
    expect(Buffer.from(out).includes(Buffer.from('GPS'))).toBe(false);
    expect(Array.from(out)).toEqual([0xff, 0xd8, ...jfif, ...dqt, ...sos]);
    expect(stripJpegMetadata(new Uint8Array([1, 2, 3, 4]))).toBeNull();
    expect(stripJpegMetadata(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]))).toBeNull();
  });

  it('prepareLabelPhoto (no decoder here): a JPEG is cleaned byte-wise; other types are refused; > 1 MB too large', async () => {
    const ok = await prepareLabelPhoto(new File([jpeg], 'label.jpg', { type: 'image/jpeg' }), { maxPx: 1600, maxBytes: 1_048_576 });
    expect(ok.kind).toBe('ready');
    expect((await prepareLabelPhoto(new File([jpeg], 'x.heic', { type: 'image/heic' }), { maxPx: 1600, maxBytes: 1_048_576 })).kind).toBe('unusable');
    expect((await prepareLabelPhoto(new File([jpeg], 'label.jpg', { type: 'image/jpeg' }), { maxPx: 1600, maxBytes: 10 })).kind).toBe('tooLarge');
  });
});

describe('TASK-0075 label strength: printed text (combination) or {value, unit}', () => {
  it('shows a text strength as printed, an object as "value unit", nothing only when both are missing', () => {
    expect(strengthText('500 mg / 125 mg')).toBe('500 mg / 125 mg');
    expect(strengthText('  875 mg /\n 125 mg ')).toBe('875 mg / 125 mg');
    expect(strengthText({ value: 500, unit: 'mg' })).toBe('500 mg');
    expect(strengthText({ value: 0.125, unit: 'mg' })).toBe('0.125 mg');
    expect(strengthText({ value: 0.33333, unit: 'mg' })).toBe('0.33333 mg');
    expect(strengthText({ value: 100, unit: 'units/mL' })).toBe('100 units/mL');
    expect(strengthText({ value: 0, unit: 'mg' })).toBe('0 mg');
    expect(strengthText({ value: 500, unit: null })).toBe('500');
    expect(strengthText({ value: null, unit: 'mg' })).toBe('mg');
    expect(strengthText({ value: null, unit: null })).toBe('');
    expect(strengthText({})).toBe('');
    expect(strengthText('')).toBe('');
    expect(strengthText('   ')).toBe('');
    expect(strengthText(null)).toBe('');
    expect(strengthText(undefined)).toBe('');
  });
});

// ---------------- the chart ----------------

describe('TASK-0074 chart Medicines › Due', () => {
  it('404 (module older than 1.7.0): no Due segment, remembered for the session', async () => {
    const calls = serve((url) => (url.startsWith('/ws/rest/v1/agenticmrs/mar') ? reject(404) : undefined));
    const r = view();
    await screen.findByText('no due segment');
    await waitFor(() => expect(calls.filter((c) => c.url.startsWith('/ws/rest/v1/agenticmrs/mar'))).toHaveLength(1));
    r.unmount();
    view();
    await screen.findByText('no due segment');
    expect(calls.filter((c) => c.url.startsWith('/ws/rest/v1/agenticmrs/mar'))).toHaveLength(1);
  });

  it('groups with counts, safety strip first; Given → sheet in rights order → Save posts one dose with a client uuid; Undo voids it', async () => {
    let posted: { uuid: string } | undefined;
    const calls = serve((url, init) => {
      if (isDueUrl(url)) {
        return due([PARA, LATE, PRN], { warnings: ['ALLERGIES_NOT_RECORDED'] });
      }
      if (url.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST') {
        posted = init.body as { uuid: string };
        return { uuid: posted.uuid, patient: { uuid: PATIENT_UUID }, obs: [] };
      }
      if (url.startsWith('/ws/rest/v1/encounter/') && init?.method === 'DELETE') {
        return null;
      }
      if (url.endsWith('/status')) {
        return { features: { medLabel: true } };
      }
      return undefined;
    });
    view();
    const strip = await screen.findByTestId('mar-safety-strip');
    expect(within(strip).getByText('Allergies not recorded. Ask the patient before you give a medicine.')).toBeInTheDocument();
    expect(screen.getByText('Overdue')).toBeInTheDocument();
    expect(screen.getByText('Due now')).toBeInTheDocument();
    expect(screen.getByText('As needed')).toBeInTheDocument();
    // 2 taps from here: Given on the row, Save
    await userEvent.click(screen.getByRole('button', { name: 'Given: Paracetamol 500 mg' }));
    const sheet = await screen.findByTestId('dose-sheet');
    expect(within(sheet).getByText('Asha Example')).toBeInTheDocument();
    expect(within(sheet).getByText('Check the wristband: name and ID.')).toBeInTheDocument();
    expect(within(sheet).getByText('Dose: 1 Tablet (as ordered)')).toBeInTheDocument();
    expect(within(sheet).getByTestId('mar-timing')).toHaveTextContent(/^On time \(due \d\d:\d\d\)$/);
    expect(within(sheet).getByText('Check the label (optional)')).toBeInTheDocument();
    const save = await screen.findByRole('button', { name: 'Save: Paracetamol 500 mg given to Asha Example' });
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    await waitFor(() => expect(posted).toBeDefined());
    expect(posted!.uuid).toMatch(/^[0-9a-f-]{36}$/);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    expect(showToast).toHaveBeenCalledWith(expect.stringMatching(/^Recorded: Paracetamol 500 mg given at \d\d:\d\d\.$/), 'success', undefined, expect.objectContaining({ label: 'Undo' }));
    // Next due after a save (2 taps for the next dose): the overdue one
    expect(await screen.findByRole('button', { name: 'Next due: Amoxicillin 500 mg' })).toBeInTheDocument();
    const alert = screen.getByText(/^Given: Paracetamol 500 mg at/).closest('[role="status"]') as HTMLElement;
    await userEvent.click(within(alert).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE' && c.url === `/ws/rest/v1/encounter/${posted!.uuid}?reason=${encodeURIComponent(UNDO_REASON)}`)).toBe(true));
  });

  it('late dose: the reason is required before Save (chips), and goes in the timing reason field', async () => {
    let posted: ReturnType<typeof buildDoseBody> | undefined;
    serve((url, init) => {
      if (isDueUrl(url)) {
        return due([LATE], { secondCheckMode: 'off' });
      }
      if (url.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST') {
        posted = init.body as never;
        return { uuid: 'x', patient: { uuid: PATIENT_UUID } };
      }
      return undefined;
    });
    view();
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Amoxicillin 500 mg' }));
    await screen.findByTestId('dose-sheet');
    expect(screen.getByTestId('mar-timing')).toHaveTextContent(/^Late: due/);
    await waitFor(() => expect(screen.getByTestId('mar-save-reason')).toHaveTextContent('Add the late reason.'));
    expect(screen.getByRole('button', { name: /^Save: Amoxicillin/ })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Patient away' }));
    await userEvent.click(screen.getByRole('button', { name: /^Save: Amoxicillin/ }));
    await waitFor(() => expect(posted).toBeDefined());
    const m = Object.fromEntries(posted!.obs[0].groupMembers.map((x) => [x.concept, x.value]));
    expect(m[MAR.timingReason]).toBe('Patient away');
  });

  it('allergy soft stop: one of three chips; Other needs text; the choice is saved (114 / 115)', async () => {
    let posted: ReturnType<typeof buildDoseBody> | undefined;
    serve((url, init) => {
      if (isDueUrl(url)) {
        return due([{ ...PARA, allergyMatch: true }], { secondCheckMode: 'off' });
      }
      if (url.includes('AllergyIntolerance')) {
        return {
          resourceType: 'Bundle',
          entry: [{ resource: { resourceType: 'AllergyIntolerance', id: 'a1', code: { text: 'Paracetamol' }, reaction: [{ severity: 'moderate', manifestation: [{ text: 'Rash' }] }] } }],
        };
      }
      if (url.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST') {
        posted = init.body as never;
        return { uuid: 'x', patient: { uuid: PATIENT_UUID } };
      }
      return undefined;
    });
    view();
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Paracetamol 500 mg' }));
    const sheet = await screen.findByTestId('dose-sheet');
    expect(within(sheet).getByText('Allergy: Paracetamol, Rash, moderate. Paracetamol 500 mg matches this allergy.')).toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Save: Paracetamol 500 mg given to Asha Example with allergy warning' });
    expect(save).toBeDisabled();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Other' }));
    expect(save).toBeDisabled();
    await userEvent.type(within(sheet).getByLabelText('Say why (required)'), 'Tolerated last week');
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    await waitFor(() => expect(posted).toBeDefined());
    const m = Object.fromEntries(posted!.obs[0].groupMembers.map((x) => [x.concept, x.value]));
    expect(m[MAR.allergyOverride]).toBe('3a7d0174-0000-4000-8000-000000000053');
    expect(m[MAR.allergyOverrideNote]).toBe('Tolerated last week');
  });

  it('server refusal duplicate: sheet closes, the list says the server words; timingReasonRequired opens the reason on the same uuid', async () => {
    const posts: Array<{ uuid: string }> = [];
    let answer: 'timing' | 'ok' = 'timing';
    serve((url, init) => {
      if (isDueUrl(url)) {
        return due([PARA], { secondCheckMode: 'off' });
      }
      if (url.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST') {
        posts.push(init.body as { uuid: string });
        if (answer === 'timing') {
          answer = 'ok';
          return reject(400, 'agenticmrs.mar.timingReasonRequired', 'Late: due 08:00, window 60 min. Add the reason.');
        }
        return reject(400, 'agenticmrs.mar.duplicate', 'Not recorded. This dose was already given at 08:05 by Ravi P. Check with them before giving anything.');
      }
      return undefined;
    });
    view();
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Paracetamol 500 mg' }));
    await screen.findByTestId('dose-sheet');
    const save = screen.getByRole('button', { name: /^Save: Paracetamol/ });
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    expect(await screen.findByText('Late: due 08:00, window 60 min. Add the reason.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Busy with another patient' }));
    await userEvent.click(screen.getByRole('button', { name: /^Save: Paracetamol/ }));
    expect(await screen.findByText('Not recorded. This dose was already given at 08:05 by Ravi P. Check with them before giving anything.')).toBeInTheDocument();
    expect(screen.queryByTestId('dose-sheet')).not.toBeInTheDocument();
    expect(posts).toHaveLength(2);
    expect(posts[1].uuid).toBe(posts[0].uuid);
  });

  it('Not given: a reason is required; Other needs the note; no dose in the body', async () => {
    let posted: ReturnType<typeof buildDoseBody> | undefined;
    serve((url, init) => {
      if (isDueUrl(url)) {
        return due([PARA], { secondCheckMode: 'off' });
      }
      if (url.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST') {
        posted = init.body as never;
        return { uuid: 'x', patient: { uuid: PATIENT_UUID } };
      }
      return undefined;
    });
    view();
    await userEvent.click(await screen.findByRole('button', { name: 'Not given: Paracetamol 500 mg' }));
    await screen.findByTestId('dose-sheet');
    await waitFor(() => expect(screen.getByTestId('mar-save-reason')).toHaveTextContent('Choose why it was not given.'));
    await userEvent.click(screen.getByRole('button', { name: 'Patient refused' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save: Paracetamol 500 mg not given to Asha Example' }));
    await waitFor(() => expect(posted).toBeDefined());
    const m = Object.fromEntries(posted!.obs[0].groupMembers.map((x) => [x.concept, x.value]));
    expect(m[MAR.outcome]).toBe('3a7d0174-0000-4000-8000-000000000012');
    expect(m[MAR.reasonNotGiven]).toBe('3a7d0174-0000-4000-8000-000000000021');
    expect(m[MAR.doseGiven]).toBeUndefined();
    expect(showToast).toHaveBeenCalledWith('Recorded: Paracetamol 500 mg not given (Patient refused).', 'success', undefined, expect.anything());
  });

  it('as needed: Give → what it is for (required) → no scheduled time', async () => {
    let posted: ReturnType<typeof buildDoseBody> | undefined;
    serve((url, init) => {
      if (isDueUrl(url)) {
        return due([PRN], { secondCheckMode: 'off' });
      }
      if (url.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST') {
        posted = init.body as never;
        return { uuid: 'x', patient: { uuid: PATIENT_UUID } };
      }
      return undefined;
    });
    view();
    expect(await screen.findByText('Not given yet')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Give: Ondansetron 4 mg' }));
    await screen.findByTestId('dose-sheet');
    // BUG-0366: the order's own condition ("nausea") is the fixed "Nausea" chip, not preselected; no second chip
    expect(screen.queryByRole('button', { name: 'nausea' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nausea' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: /^Save: Ondansetron/ })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Nausea' }));
    await userEvent.click(screen.getByRole('button', { name: /^Save: Ondansetron/ }));
    await waitFor(() => expect(posted).toBeDefined());
    const m = Object.fromEntries(posted!.obs[0].groupMembers.map((x) => [x.concept, x.value]));
    expect(m[MAR.givenFor]).toBe('nausea');
    expect(m[MAR.scheduledTime]).toBeUndefined();
  });

  it('high-alert (ai_label): the label photo is required; the raw JPEG goes to the gateway; the fields are shown; Save sends the token only', async () => {
    let posted: ReturnType<typeof buildDoseBody> | undefined;
    const calls = serve((url, init) => {
      if (isDueUrl(url)) {
        return due([INSULIN]);
      }
      if (url.endsWith('/agenticmrs-ai/v1/status')) {
        return { features: { medLabel: true } };
      }
      if (url.includes('/agenticmrs-ai/v1/med-label?')) {
        return {
          contract: 'med-label.v1',
          extractOnly: true,
          legible: true,
          label: { drug_name: 'Insulin regular', strength: { value: 100, unit: 'units/mL' }, form: 'Injection', route: null, patient_name: 'Asha Example', patient_identifier: 'TEST-000123', expiry: null, expiry_text: '03/04/2027' },
          confidence: { drug_name: 0.9 },
          engine: 'claude-code',
          model: 'dev-model',
          local: false,
          token: 'eyJ2IjoxfQ.c2ln', // gitleaks:allow (fake token fixture)
        };
      }
      if (url.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST') {
        posted = init.body as never;
        return { uuid: 'x', patient: { uuid: PATIENT_UUID }, obs: [{ concept: { uuid: MAR.group }, groupMembers: [{ concept: { uuid: MAR.labelResult }, value: { uuid: '3a7d0174-0000-4000-8000-000000000061' } }] }] };
      }
      return undefined;
    });
    view();
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Insulin regular 100 units/mL' }));
    const sheet = await screen.findByTestId('dose-sheet');
    expect(within(sheet).getByText('High-alert medicine. Check the patient, drug, dose and route again before you give it.')).toBeInTheDocument();
    const step = await within(sheet).findByTestId('mar-label-step');
    await waitFor(() => expect(within(step).getByRole('button', { name: 'Check the label' })).toBeEnabled());
    expect(screen.getByTestId('mar-save-reason')).toHaveTextContent('Check the label first (high-alert medicine).');
    const input = screen.getByTestId('mar-label-input') as HTMLInputElement;
    expect(input).toHaveAttribute('capture', 'environment');
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 6, 69, 120, 105, 102, 0xff, 0xda, 0, 2, 1, 0xff, 0xd9]);
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File([jpeg], 'label.jpg', { type: 'image/jpeg' })] } });
    });
    const read = await screen.findByTestId('mar-label-read');
    expect(within(read).getByText('Insulin regular')).toBeInTheDocument();
    expect(within(read).getByText('"03/04/2027" (as printed)')).toBeInTheDocument();
    expect(within(read).getByText('Read by the dev cloud engine (dev-model). Synthetic labels only.')).toBeInTheDocument();
    const post = calls.find((c) => c.url.includes('/med-label?'))!;
    expect(post.method).toBe('POST');
    expect(post.url).toBe(`/agenticmrs-ai/v1/med-label?order=${ORDER_INS}&patient=${PATIENT_UUID}`);
    expect(post.headers).toEqual({ 'Content-Type': 'image/jpeg' });
    expect(post.body).toBeInstanceOf(Blob);
    const sent = new Uint8Array(
      await new Promise<ArrayBuffer>((resolve) => {
        const fr = new FileReader();
        fr.onload = () => resolve(fr.result as ArrayBuffer);
        fr.readAsArrayBuffer(post.body as Blob);
      }),
    );
    expect(Array.from(sent)).toEqual([0xff, 0xd8, 0xff, 0xda, 0, 2, 1, 0xff, 0xd9]); // EXIF segment gone
    await userEvent.click(screen.getByRole('button', { name: /^Save: Insulin/ }));
    await waitFor(() => expect(posted).toBeDefined());
    const m = Object.fromEntries(posted!.obs[0].groupMembers.map((x) => [x.concept, x.value]));
    expect(m[MAR.labelExtracted]).toBe('{"token":"eyJ2IjoxfQ.c2ln"}'); // gitleaks:allow (fake token fixture)
    expect(JSON.stringify(posted)).not.toContain('03/04/2027');
    expect(JSON.stringify(posted)).not.toContain('Insulin regular"');
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('Label matches the order.'), 'success', undefined, expect.anything());
  });

  it('combination label: the printed strength text is shown in the read rows as printed', async () => {
    serve((url) => {
      if (isDueUrl(url)) {
        return due([INSULIN]);
      }
      if (url.endsWith('/agenticmrs-ai/v1/status')) {
        return { features: { medLabel: true } };
      }
      if (url.includes('/agenticmrs-ai/v1/med-label?')) {
        return { legible: true, label: { drug_name: 'Amoxicillin / Clavulanate', strength: '500 mg / 125 mg', form: 'Tablet' }, engine: 'medgemma', model: 'm', local: true, token: 'tok.sig' };
      }
      return undefined;
    });
    view();
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Insulin regular 100 units/mL' }));
    const sheet = await screen.findByTestId('dose-sheet');
    const step = await within(sheet).findByTestId('mar-label-step');
    await waitFor(() => expect(within(step).getByRole('button', { name: 'Check the label' })).toBeEnabled());
    const input = screen.getByTestId('mar-label-input') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'label.jpg', { type: 'image/jpeg' })] } });
    });
    const read = await screen.findByTestId('mar-label-read');
    expect(within(read).getByText('Strength')).toBeInTheDocument();
    expect(within(read).getByText('500 mg / 125 mg')).toBeInTheDocument();
  });

  it('label mismatch from the server: Retake / reason + "I checked, it\'s correct: save" / Don\'t give; the override goes with the same token', async () => {
    const posts: Array<ReturnType<typeof buildDoseBody>> = [];
    serve((url, init) => {
      if (isDueUrl(url)) {
        return due([INSULIN]);
      }
      if (url.endsWith('/status')) {
        return { features: { medLabel: true } };
      }
      if (url.includes('/med-label?')) {
        return { legible: true, label: { drug_name: 'Insulin glargine', strength: { value: 100, unit: 'units/mL' } }, engine: 'medgemma', model: 'm', local: true, token: 'tok.sig' };
      }
      if (url.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST') {
        posts.push(init.body as never);
        if (posts.length === 1) {
          return reject(400, 'agenticmrs.mar.labelMismatch', 'The label does not match the order (drug). Retake the photo, don\'t give it, or choose "I checked, it\'s correct" and add the reason.');
        }
        return { uuid: 'x', patient: { uuid: PATIENT_UUID } };
      }
      return undefined;
    });
    view();
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Insulin regular 100 units/mL' }));
    await screen.findByTestId('mar-label-step');
    await act(async () => {
      fireEvent.change(screen.getByTestId('mar-label-input'), { target: { files: [new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'l.jpg', { type: 'image/jpeg' })] } });
    });
    await screen.findByTestId('mar-label-read');
    await userEvent.click(screen.getByRole('button', { name: /^Save: Insulin/ }));
    expect(await screen.findByText(/^The label does not match the order \(drug\)/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retake photo' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: "Don't give" })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Save: Insulin/ })).toBeDisabled();
    // tap budget 2026-12-24: the reason field is open at once; "I checked, it's correct: save" is the choice + the save
    const checkedSave = screen.getByTestId('mar-label-checked-save');
    expect(checkedSave).toBeDisabled();
    await userEvent.type(screen.getByLabelText("If you checked and it's correct, say why (required to give it)"), 'Pharmacy relabelled, checked vial');
    expect(screen.getByRole('button', { name: /^Save: Insulin/ })).toBeDisabled(); // typing alone is not the choice
    expect(posts).toHaveLength(1);
    await userEvent.click(checkedSave);
    await waitFor(() => expect(posts).toHaveLength(2));
    const m = Object.fromEntries(posts[1].obs[0].groupMembers.map((x) => [x.concept, x.value]));
    expect(m[MAR.labelOverride]).toBe('3a7d0174-0000-4000-8000-000000000071');
    expect(m[MAR.labelOverrideNote]).toBe('Pharmacy relabelled, checked vial');
    expect(m[MAR.labelExtracted]).toBe('{"token":"tok.sig"}');
    expect(posts[1].uuid).toBe(posts[0].uuid);
  });

  it('a token older than 5 minutes is never sent: retake prompt; closing the sheet drops it (one photo = one dose)', async () => {
    const posts: Array<ReturnType<typeof buildDoseBody>> = [];
    serve((url, init) => {
      if (isDueUrl(url)) {
        return due([INSULIN, { ...PARA, slots: [{ scheduled: iso(-1), windowStart: iso(-60), windowEnd: iso(60), status: 'due_now' }] }]);
      }
      if (url.endsWith('/status')) {
        return { features: { medLabel: true } };
      }
      if (url.includes('/med-label?')) {
        return { legible: true, label: { drug_name: 'Insulin regular' }, engine: 'medgemma', token: 'old.tok' };
      }
      if (url.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST') {
        posts.push(init.body as never);
        return { uuid: 'x', patient: { uuid: PATIENT_UUID } };
      }
      return undefined;
    });
    view();
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Insulin regular 100 units/mL' }));
    await screen.findByTestId('mar-label-step');
    const realNow = Date.now;
    await act(async () => {
      fireEvent.change(screen.getByTestId('mar-label-input'), { target: { files: [new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'l.jpg', { type: 'image/jpeg' })] } });
    });
    await screen.findByTestId('mar-label-read');
    const later = realNow() + 6 * 60_000;
    jest.spyOn(Date, 'now').mockImplementation(() => later);
    try {
      await userEvent.click(screen.getByRole('button', { name: /^Save: Insulin/ }));
      expect(await screen.findByText('The label photo is more than 5 minutes old. Retake it, or add why it was not checked.')).toBeInTheDocument();
      expect(posts).toHaveLength(0);
    } finally {
      (Date.now as jest.Mock).mockRestore();
    }
    // close; reopen on another dose: no label state carried over
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Insulin regular 100 units/mL' }));
    const step = await screen.findByTestId('mar-label-step');
    expect(within(step).queryByTestId('mar-label-read')).not.toBeInTheDocument();
    expect(within(step).getByRole('button', { name: 'Check the label' })).toBeInTheDocument();
  });

  it('400 labelCheckRequired (token not verified, AI down): the reason chips open; the resend has obs 121 + the same token + uuid', async () => {
    const posts: Array<ReturnType<typeof buildDoseBody>> = [];
    serve((url, init) => {
      if (isDueUrl(url)) {
        return due([INSULIN]);
      }
      if (url.endsWith('/status')) {
        return { features: { medLabel: true } };
      }
      if (url.includes('/med-label?')) {
        return { legible: true, label: { drug_name: 'Insulin regular', strength: { value: 100, unit: 'units/mL' } }, engine: 'medgemma', model: 'm', local: true, token: 'tok.unverified' };
      }
      if (url.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST') {
        posts.push(init.body as never);
        if (posts.length === 1) {
          return reject(400, 'agenticmrs.mar.labelCheckRequired');
        }
        return { uuid: 'x', patient: { uuid: PATIENT_UUID } };
      }
      return undefined;
    });
    view();
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Insulin regular 100 units/mL' }));
    await screen.findByTestId('mar-label-step');
    await act(async () => {
      fireEvent.change(screen.getByTestId('mar-label-input'), { target: { files: [new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'l.jpg', { type: 'image/jpeg' })] } });
    });
    await screen.findByTestId('mar-label-read');
    await userEvent.click(screen.getByRole('button', { name: /^Save: Insulin/ }));
    const step = await screen.findByTestId('mar-label-step');
    // the server's words if it sent any, else ours; the chips (obs 121) are there once, Save waits for a reason
    expect(await within(step).findByRole('button', { name: 'Check not available' })).toBeInTheDocument();
    expect(within(step).getAllByRole('button', { name: 'Label damaged' })).toHaveLength(1);
    expect(screen.getByTestId('mar-save-reason')).toHaveTextContent('Add why the label was not checked.');
    expect(screen.getByRole('button', { name: /^Save: Insulin/ })).toBeDisabled();
    await userEvent.click(within(step).getByRole('button', { name: 'Check not available' }));
    await userEvent.click(screen.getByRole('button', { name: /^Save: Insulin/ }));
    await waitFor(() => expect(posts).toHaveLength(2));
    const m = Object.fromEntries(posts[1].obs[0].groupMembers.map((x) => [x.concept, x.value]));
    expect(m[MAR.labelOverrideNote]).toBe('Check not available');
    expect(m[MAR.labelExtracted]).toBe('{"token":"tok.unverified"}'); // obs 118 = the token only
    expect(m[MAR.labelOverride]).toBeUndefined();
    expect(posts[1].uuid).toBe(posts[0].uuid);
  });

  it('400 labelCheckRequired when the phone offered no label step (label off): the chips open under the label-off line', async () => {
    const posts: Array<ReturnType<typeof buildDoseBody>> = [];
    serve((url, init) => {
      if (isDueUrl(url)) {
        return due([{ ...INSULIN, highAlert: false, highAlertClasses: [] }]);
      }
      if (url.endsWith('/status')) {
        return { features: { medLabel: false } };
      }
      if (url.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST') {
        posts.push(init.body as never);
        return posts.length === 1 ? reject(400, 'agenticmrs.mar.labelCheckRequired') : { uuid: 'x', patient: { uuid: PATIENT_UUID } };
      }
      return undefined;
    });
    view();
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Insulin regular 100 units/mL' }));
    await screen.findByTestId('dose-sheet');
    expect(screen.queryByTestId('mar-label-off')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^Save: Insulin/ }));
    const off = await screen.findByTestId('mar-label-off');
    await userEvent.click(within(off).getByRole('button', { name: 'No label (ward stock)' }));
    await userEvent.click(screen.getByRole('button', { name: /^Save: Insulin/ }));
    await waitFor(() => expect(posts).toHaveLength(2));
    const m = Object.fromEntries(posts[1].obs[0].groupMembers.map((x) => [x.concept, x.value]));
    expect(m[MAR.labelOverrideNote]).toBe('No label (ward stock)');
    expect(m[MAR.labelExtracted]).toBeUndefined();
  });

  it('features.medLabel false: no camera step for an ordinary dose; a high-alert one asks why the label was not checked (not_done)', async () => {
    let posted: ReturnType<typeof buildDoseBody> | undefined;
    serve((url, init) => {
      if (isDueUrl(url)) {
        return due([INSULIN, PARA]);
      }
      if (url.endsWith('/status')) {
        return { features: { medLabel: false } };
      }
      if (url.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST') {
        posted = init.body as never;
        return { uuid: 'x', patient: { uuid: PATIENT_UUID } };
      }
      return undefined;
    });
    view();
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Paracetamol 500 mg' }));
    await screen.findByTestId('dose-sheet');
    await waitFor(() => expect(screen.queryByTestId('mar-label-step')).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Insulin regular 100 units/mL' }));
    const off = await screen.findByTestId('mar-label-off');
    await userEvent.click(within(off).getByRole('button', { name: 'Label damaged' }));
    await userEvent.click(screen.getByRole('button', { name: /^Save: Insulin/ }));
    await waitFor(() => expect(posted).toBeDefined());
    const m = Object.fromEntries(posted!.obs[0].groupMembers.map((x) => [x.concept, x.value]));
    expect(m[MAR.labelExtracted]).toBeUndefined();
    expect(m[MAR.labelOverrideNote]).toBe('Label damaged');
  });

  it('offline: the list stays, no Given buttons, the offline line says what to do', async () => {
    serve((url) => (isDueUrl(url) ? due([PARA], { secondCheckMode: 'off' }) : undefined));
    view({ online: false });
    expect(await screen.findByText(/^Offline\. You can see the last list from/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Given: Paracetamol 500 mg' })).not.toBeInTheDocument();
  });

  it('no active visit: says so (no Given buttons); configured:false: no recording', async () => {
    serve((url) => (isDueUrl(url) ? due([PARA], { configured: false }) : undefined));
    view({ visit: null });
    expect(await screen.findByText('Recording doses is not set up on this server yet. Ask your system administrator.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Given: Paracetamol 500 mg' })).not.toBeInTheDocument();
  });
});

// ---------------- ward + tasks ----------------

describe('TASK-0074 ward / Tasks lists: open the patient\'s Due list, never record', () => {
  function Tasks() {
    const f = useMarWard('loc-ward');
    return <MedicinesDueSection feature={f} locationName="Ward A" />;
  }
  it('rows sorted overdue first; a tap opens /patient/:uuid/medicines?view=due; no Given buttons', async () => {
    serve((url) =>
      url.startsWith('/ws/rest/v1/agenticmrs/mar?location=loc-ward&from=')
        ? {
            location: 'loc-ward',
            configured: true,
            results: [
              { patient: { uuid: 'p-b', display: 'Bina Zztest', identifier: 'T-2' }, counts: { due_now: 1 } },
              { patient: { uuid: 'p-a', display: 'Arun Zztest', identifier: 'T-1' }, counts: { overdue: 2, due_now: 1 }, highAlert: true },
              { patient: { uuid: 'p-c', display: 'Chitra Zztest', identifier: 'T-3' }, counts: { later: 2 } },
            ],
          }
        : undefined,
    );
    renderInApp(
      <SWRConfig value={{ provider: () => new Map() }}>
        <Tasks />
      </SWRConfig>,
      '/tasks',
    );
    const rows = await screen.findAllByRole('button', { name: /^Open medicines due for/ });
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual(['Open medicines due for Arun Zztest. 3 due · 2 overdue', 'Open medicines due for Bina Zztest. 1 due']);
    expect(screen.queryByRole('button', { name: /^Given/ })).not.toBeInTheDocument();
    await userEvent.click(rows[0]);
    expect(screen.getByTestId('location')).toHaveTextContent('/patient/p-a/medicines?view=due');
  });

  it('sortWardRows: overdue, then time critical, then high alert, then name', () => {
    const r = (n: string, c: object, f: object = {}) => ({ patient: { uuid: n, display: n }, counts: c, ...f });
    expect(sortWardRows([r('b', {}), r('a', {}, { timeCritical: true }), r('c', { overdue: 1 })]).map((x) => x.patient.uuid)).toEqual(['c', 'a', 'b']);
  });

  it('404 from the module: no Tasks section', async () => {
    serve((url) => (url.startsWith('/ws/rest/v1/agenticmrs/mar') ? reject(404) : undefined));
    const { container } = renderInApp(
      <SWRConfig value={{ provider: () => new Map() }}>
        <Tasks />
      </SWRConfig>,
      '/tasks',
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await waitFor(() => expect(container.querySelector('#amrs-medicines')).toBeNull());
  });
});
