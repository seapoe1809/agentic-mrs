/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0356: the due list and the counts read back late_entry_max_hours (knowledgebase), so a missed dose stays in
// Overdue "Not recorded". BUG-0352 (phone side): a dose of the same medicine on an earlier order of the renewal chain
// (module 1.7.6) or on another active order (SAME_DRUG_OTHER_ORDER, 1.7.5) is said on the row and before Save; the
// server's refusals are shown in plain words. The server is mocked in both shapes. Synthetic data only.
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { getDefaultsFromConfigSchema, openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import { renderInApp } from './test-utils/render';
import { PATIENT_UUID, fakePatient, testConfig } from './test-utils/fixtures';
import { configSchema } from './config-schema';
import {
  MAR,
  type MarItem,
  type MarPatientDue,
  givenOnOtherOrder,
  groupDue,
  isEarlierOrderRecord,
  marFromUrl,
  marLookbackHours,
  marRefusal,
  otherOrderWarning,
  resetMarMissingCache,
  resetMyDoses,
  useMarPatientDue,
} from './resources/mar.resource';
import { MedicinesDue, useMarFeature } from './chart/medicines-due.component';
import { useMarWard } from './components/mar-lists.component';

jest.mock('./kit/overlays.component', () => ({ ...jest.requireActual('./kit/overlays.component'), showToast: jest.fn() }));

const fetchMock = openmrsFetch as jest.Mock;
const sessionMock = useSession as jest.Mock;
const configMock = useConfig as jest.Mock;
const REPO = path.resolve(__dirname, '../../../..');

const NOW = Date.now();
const iso = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const ORDER_OLD = 'aaaaaaaa-0000-4000-8000-000000000101';
const ORDER_NEW = 'aaaaaaaa-0000-4000-8000-000000000102';
const ORDER_ACET = 'aaaaaaaa-0000-4000-8000-000000000103';
const ORDER_AMLO = 'aaaaaaaa-0000-4000-8000-000000000104';
const VISIT = 'bbbbbbbb-0000-4000-8000-000000000001';
const PATIENT_URL = `/ws/rest/v1/agenticmrs/mar?patient=${PATIENT_UUID}`;
const isDueUrl = (u: string) => u.startsWith(`${PATIENT_URL}&from=`) && !u.includes('&to=');
const fromOf = (u: string) => Date.parse(decodeURIComponent(new URL(u, 'http://x').searchParams.get('from') ?? ''));

const item = (over: Partial<MarItem>): MarItem => ({
  order: ORDER_NEW,
  drug: { uuid: 'd1', display: 'Paracetamol 500 mg', strength: '500 mg', dosageForm: { uuid: 'f1', display: 'Tablet' } },
  concept: { uuid: 'c-acetaminophen', display: 'Acetaminophen' },
  dose: 1,
  doseUnits: { uuid: 'u1', display: 'Tablet' },
  route: { uuid: 'r1', display: 'Oral' },
  frequency: { uuid: 'q1', display: 'Every 4 hours' },
  kind: 'SCHEDULED',
  windowMinutes: 60,
  slots: [],
  records: [],
  warnings: [],
  ...over,
});
const due = (results: Array<MarItem>, over: Partial<MarPatientDue> = {}): MarPatientDue => ({
  patient: PATIENT_UUID,
  configured: true,
  secondCheckMode: 'off',
  warnings: [],
  counts: {},
  results,
  ...over,
});
const given = (uuid: string, minutes: number, over: Record<string, unknown> = {}) => ({ uuid, outcome: 'given', actual: iso(minutes), by: 'Asha Rao', ...over });

// a renewed as-needed order, module 1.7.6: the 14:25 dose of the earlier order travels on the new item
const PRN_RENEWED = item({
  kind: 'PRN',
  asNeeded: true,
  asNeededCondition: 'pain',
  previousOrder: ORDER_OLD,
  records: [given('rec-old', -3, { order: ORDER_OLD })],
  prn: { last: given('rec-old', -3, { order: ORDER_OLD }), givenLast24h: 1, maxPer24h: 4, nextAllowedAt: null, limitReached: false },
});
// 1.7.5: no chain data; another active order of the same drug concept with a dose, and the server's warning on both
const PARA_175 = item({ kind: 'PRN', asNeeded: true, warnings: ['SAME_DRUG_OTHER_ORDER'], prn: { last: null, givenLast24h: 0, maxPer24h: 4, nextAllowedAt: null, limitReached: false } });
const ACET_175 = item({
  order: ORDER_ACET,
  drug: { uuid: 'd2', display: 'Acetaminophen 500 mg' },
  kind: 'PRN',
  asNeeded: true,
  warnings: ['SAME_DRUG_OTHER_ORDER'],
  records: [given('rec-acet', -8)],
  prn: { last: given('rec-acet', -8), givenLast24h: 1, maxPer24h: 4, nextAllowedAt: iso(232), limitReached: false },
});

type Call = { url: string; method: string; body?: unknown };
function serve(routes: (url: string, init?: { method?: string; body?: unknown }) => unknown) {
  const calls: Array<Call> = [];
  fetchMock.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body });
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
    if (url.includes('AllergyIntolerance') || url.includes('/Observation')) {
      return { data: { resourceType: 'Bundle', entry: [] } };
    }
    return { data: { results: [] } };
  });
  return calls;
}
const refuse = (s: number, code?: string, message?: string) =>
  Promise.reject({ response: { status: s }, responseBody: { error: { message: message ?? '[Invalid Submission]', ...(code ? { globalErrors: [{ code, message }] } : {}) } } });

function Panel() {
  const feature = useMarFeature(PATIENT_UUID);
  return feature.shown ? <MedicinesDue patientUuid={PATIENT_UUID} visit={{ uuid: VISIT } as never} feature={feature} online /> : <p>no due segment</p>;
}
const wrap = (node: React.ReactNode) => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{node}</SWRConfig>
);
const view = () => renderInApp(wrap(<Panel />), `/patient/${PATIENT_UUID}/medicines`);

beforeEach(() => {
  fetchMock.mockReset();
  resetMarMissingCache();
  resetMyDoses();
  configMock.mockReturnValue(testConfig({ mar: { lateEntryMaxHours: 24 } }));
  sessionMock.mockReturnValue({ authenticated: true, user: { uuid: 'u-nurse', display: 'nurse1', person: { display: 'Asha Rao' }, roles: [] }, sessionLocation: { uuid: 'loc-ward', display: 'Ward A' }, currentProvider: { uuid: 'prov-1' } });
});

// ---------------- BUG-0356 ----------------

describe('BUG-0356: the due list reads back late_entry_max_hours', () => {
  it('marLookbackHours: the configured hours; not loaded = 60 h (the widest the server serves); never more', () => {
    expect(marLookbackHours(24)).toBe(24);
    expect(marLookbackHours(6)).toBe(6);
    expect(marLookbackHours(0)).toBe(60);
    expect(marLookbackHours(undefined)).toBe(60);
    expect(marLookbackHours('24')).toBe(60);
    expect(marLookbackHours(-5)).toBe(60);
    expect(marLookbackHours(100)).toBe(60);
  });

  it('marFromUrl: from = now - hours, ISO, encoded; no `to` (the server reads 12 h ahead)', () => {
    const now = new Date('2026-12-22T14:37:00.000Z');
    expect(marFromUrl(PATIENT_URL, 24, now)).toBe(`${PATIENT_URL}&from=${encodeURIComponent('2026-12-21T14:37:00.000Z')}`);
  });

  it('config schema: mar.lateEntryMaxHours, default 0 (= not loaded)', () => {
    expect((getDefaultsFromConfigSchema(configSchema) as { mar: { lateEntryMaxHours: number } }).mar.lateEntryMaxHours).toBe(0);
  });

  it('kb-frontend-config copies late_entry_max_hours from the knowledgebase (no value typed in code)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amrs-kb-'));
    try {
      const out = path.join(dir, 'ui.json');
      execFileSync(process.execPath, [path.join(REPO, 'src/frontend/esm-agenticmrs-ui/tools/kb-frontend-config.mjs'), out]);
      const kb = JSON.parse(fs.readFileSync(path.join(REPO, 'knowledgebase/clinical/medication-administration.json'), 'utf8'));
      expect(JSON.parse(fs.readFileSync(out, 'utf8'))['@agenticmrs/esm-agenticmrs-ui'].mar).toEqual({ lateEntryMaxHours: kb.late_entry_max_hours });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('Medicines › Due asks from now - 24 h; a dose missed 20 h ago stays in Overdue as "Not recorded"', async () => {
    const missed = item({
      order: ORDER_AMLO,
      drug: { uuid: 'd9', display: 'Amlodipine 5 mg' },
      concept: { uuid: 'c-amlo', display: 'Amlodipine' },
      frequency: { uuid: 'q2', display: 'Once daily' },
      slots: [{ scheduled: iso(-20 * 60), windowStart: iso(-22 * 60), windowEnd: iso(-18 * 60), status: 'overdue', notRecorded: true }],
    });
    const calls = serve((url) => (isDueUrl(url) ? due([missed], { counts: { overdue: 1 } }) : undefined));
    view();
    expect(await screen.findByText('Overdue')).toBeInTheDocument();
    expect(screen.getByText('Not recorded')).toBeInTheDocument();
    const read = calls.find((c) => isDueUrl(c.url));
    expect(read).toBeDefined();
    expect(Math.abs(fromOf(read!.url) - (Date.now() - 24 * 3600_000))).toBeLessThan(60_000);
    expect(read!.url).not.toContain('&to=');
  });

  it('the summary row / Due share one read: the same hook sends `from`; not loaded = 60 h back', async () => {
    configMock.mockReturnValue(testConfig());
    const calls = serve(() => due([]));
    function Probe() {
      const r = useMarPatientDue(undefined, PATIENT_UUID, true, 'u-nurse');
      return <p>{r.availability}</p>;
    }
    renderInApp(wrap(<Probe />), '/');
    expect(await screen.findByText('available')).toBeInTheDocument();
    const read = calls.find((c) => isDueUrl(c.url));
    expect(Math.abs(fromOf(read!.url) - (Date.now() - 60 * 3600_000))).toBeLessThan(60_000);
  });

  it('ward / Tasks counts ask the same period', async () => {
    const calls = serve((url) => (url.startsWith('/ws/rest/v1/agenticmrs/mar?location=') ? { location: 'loc-ward', configured: true, results: [] } : undefined));
    function Probe() {
      const f = useMarWard('loc-ward');
      return <p>{f.list.availability}</p>;
    }
    renderInApp(wrap(<Probe />), '/');
    expect(await screen.findByText('available')).toBeInTheDocument();
    const read = calls.find((c) => c.url.startsWith('/ws/rest/v1/agenticmrs/mar?location=loc-ward&from='));
    expect(read).toBeDefined();
    expect(Math.abs(fromOf(read!.url) - (Date.now() - 24 * 3600_000))).toBeLessThan(60_000);
  });
});

// ---------------- BUG-0352 ----------------

describe('BUG-0352 resource: records of an earlier order, the same medicine on another order', () => {
  it('isEarlierOrderRecord: the server flag or another order uuid / ref; 1.7.5 records (no order) are the item\'s own', () => {
    const it0 = item({});
    expect(isEarlierOrderRecord(it0, given('a', -1))).toBe(false);
    expect(isEarlierOrderRecord(it0, given('a', -1, { order: ORDER_NEW }))).toBe(false);
    expect(isEarlierOrderRecord(it0, given('a', -1, { order: ORDER_OLD }))).toBe(true);
    expect(isEarlierOrderRecord(it0, given('a', -1, { order: { uuid: ORDER_OLD } }))).toBe(true);
    expect(isEarlierOrderRecord(it0, given('a', -1, { earlierOrder: true }))).toBe(true);
    expect(isEarlierOrderRecord(it0, undefined)).toBe(false);
  });

  it('otherOrderWarning: SAME_DRUG_* and earlier / previous order codes; not the others', () => {
    expect(otherOrderWarning(['SAME_DRUG_OTHER_ORDER'])).toBe(true);
    expect(otherOrderWarning(['SAME_DRUG_EARLIER_ORDER'])).toBe(true);
    expect(otherOrderWarning(['GIVEN_ON_PREVIOUS_ORDER'])).toBe(true);
    expect(otherOrderWarning(['HIGH_ALERT', 'LATE'])).toBe(false);
    expect(otherOrderWarning(undefined)).toBe(false);
  });

  it('givenOnOtherOrder: the earlier order (1.7.6), another order of the same concept (1.7.5), or nothing', () => {
    expect(givenOnOtherOrder(PRN_RENEWED, due([PRN_RENEWED]))).toMatchObject({ where: 'earlier', drug: 'Paracetamol 500 mg', record: { uuid: 'rec-old' } });
    expect(givenOnOtherOrder(PARA_175, due([PARA_175, ACET_175]))).toMatchObject({ where: 'other', drug: 'Acetaminophen 500 mg', record: { uuid: 'rec-acet' } });
    expect(givenOnOtherOrder(ACET_175, due([PARA_175, ACET_175]))).toBeUndefined(); // its own dose is not "another order"
    const notGiven = item({ order: ORDER_ACET, records: [{ uuid: 'ng', outcome: 'not_given', actual: iso(-5) }] });
    expect(givenOnOtherOrder(PARA_175, due([PARA_175, notGiven]))).toBeUndefined();
    const otherDrug = item({ order: ORDER_AMLO, drug: { uuid: 'd9', display: 'Amlodipine 5 mg' }, concept: { uuid: 'c-amlo' }, records: [given('x', -2)] });
    expect(givenOnOtherOrder(PARA_175, due([PARA_175, otherDrug]))).toBeUndefined();
  });

  it('groupDue: a record listed on two items appears once in Given and recorded', () => {
    const own = item({ order: ORDER_ACET, drug: { uuid: 'd2', display: 'Acetaminophen 500 mg' }, records: [given('r-1', -5)] });
    const renewed = item({ records: [given('r-1', -5, { order: ORDER_ACET }), given('r-2', -60, { order: ORDER_OLD })] });
    const g = groupDue(due([renewed, own]));
    expect(g.recorded.map((e) => [e.record?.uuid, e.item.order])).toEqual([
      ['r-1', ORDER_ACET],
      ['r-2', ORDER_NEW],
    ]);
  });

  it('marRefusal: 400 and 500 with a MAR code; other statuses or no code = not a refusal', () => {
    const body = (s: number, code?: string) => ({ response: { status: s }, responseBody: { error: { globalErrors: code ? [{ code, message: 'Not recorded. Already given.' }] : [] } } });
    expect(marRefusal(body(400, 'agenticmrs.mar.duplicate'))).toEqual({ code: 'duplicate', message: 'Not recorded. Already given.' });
    expect(marRefusal(body(500, 'agenticmrs.mar.tooSoon'))).toEqual({ code: 'tooSoon', message: 'Not recorded. Already given.' });
    expect(marRefusal(body(502, 'agenticmrs.mar.tooSoon'))).toBeUndefined();
    expect(marRefusal(body(500))).toBeUndefined();
  });
});

describe('BUG-0352 phone: said on the row and before Save', () => {
  it('1.7.6 renewed as-needed order: "Last given … · earlier order", Check other order, the warning in the sheet', async () => {
    serve((url) => (isDueUrl(url) ? due([PRN_RENEWED]) : undefined));
    view();
    const row = (await screen.findByText(/^Last given (Today|Yesterday) \d\d:\d\d · earlier order · 1 in 24 h \/ 4$/)).closest('li') as HTMLElement;
    expect(within(row).getByText('Check other order')).toBeInTheDocument();
    expect(within(row).queryByTestId('mar-other-order-line')).toBeNull(); // said once: it is the last dose
    await userEvent.click(within(row).getByRole('button', { name: 'Give: Paracetamol 500 mg' }));
    const sheet = await screen.findByTestId('dose-sheet');
    expect(within(sheet).getByTestId('mar-other-order-warning')).toHaveTextContent(
      /Paracetamol 500 mg was given (at|yesterday at) \d\d:\d\d on the earlier order\. Check before you give another dose\./,
    );
    // Given and recorded names the order too
    await userEvent.click(screen.getByRole('button', { name: /^Show given and recorded/ }));
    expect(screen.getByText(/^Given (Today|Yesterday) \d\d:\d\d · by Asha Rao · earlier order$/)).toBeInTheDocument();
  });

  it('1.7.6 scheduled order renewed after its dose: the slot still due shows the earlier dose on the row', async () => {
    const renewed = item({
      frequency: { uuid: 'q3', display: 'Every hour' },
      records: [given('rec-1423', -7, { earlierOrder: true })],
      slots: [{ scheduled: iso(0), windowStart: iso(-30), windowEnd: iso(30), status: 'due_now' }],
    });
    serve((url) => (isDueUrl(url) ? due([renewed]) : undefined));
    view();
    const line = await screen.findByTestId('mar-other-order-line');
    expect(line).toHaveTextContent(/^Given (Today|Yesterday) \d\d:\d\d · earlier order$/);
    await userEvent.click(screen.getByRole('button', { name: 'Given: Paracetamol 500 mg' }));
    expect(await screen.findByTestId('mar-other-order-warning')).toHaveTextContent(/on the earlier order\. Check before you give another dose\./);
  });

  it('1.7.5 (no chain data): SAME_DRUG_OTHER_ORDER + a dose on the other order = its name and time', async () => {
    serve((url) => (isDueUrl(url) ? due([PARA_175, ACET_175]) : undefined));
    view();
    const line = await screen.findByTestId('mar-other-order-line');
    expect(line).toHaveTextContent(/^Given (Today|Yesterday) \d\d:\d\d · other order \(Acetaminophen 500 mg\)$/);
    await userEvent.click(screen.getByRole('button', { name: 'Give: Paracetamol 500 mg' }));
    expect(await screen.findByTestId('mar-other-order-warning')).toHaveTextContent(
      /^Warning.*Acetaminophen 500 mg was given (at|yesterday at) \d\d:\d\d on another order\. Check before you give another dose\.$/,
    );
  });

  it('the warning alone (no dose in this list): plain words; Not given shows no warning', async () => {
    const one = item({ warnings: ['SAME_DRUG_OTHER_ORDER'], slots: [{ scheduled: iso(0), windowStart: iso(-30), windowEnd: iso(30), status: 'due_now' }] });
    serve((url) => (isDueUrl(url) ? due([one]) : undefined));
    view();
    expect(await screen.findByText('Check other order')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Given: Paracetamol 500 mg' }));
    expect(await screen.findByTestId('mar-other-order-warning')).toHaveTextContent(
      'Paracetamol 500 mg has another order for this patient. Check it was not given already before you give a dose.',
    );
  });

  it('nothing on another order and no warning: no badge, no line, no warning', async () => {
    const one = item({ slots: [{ scheduled: iso(0), windowStart: iso(-30), windowEnd: iso(30), status: 'due_now' }] });
    serve((url) => (isDueUrl(url) ? due([one]) : undefined));
    view();
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Paracetamol 500 mg' }));
    await screen.findByTestId('dose-sheet');
    expect(screen.queryByText('Check other order')).toBeNull();
    expect(screen.queryByTestId('mar-other-order-line')).toBeNull();
    expect(screen.queryByTestId('mar-other-order-warning')).toBeNull();
  });

  it('a saved dose with the server warning: the saved line says to check Given and recorded', async () => {
    const one = item({ slots: [{ scheduled: iso(0), windowStart: iso(-30), windowEnd: iso(30), status: 'due_now' }] });
    serve((url, init) => {
      if (isDueUrl(url)) {
        return due([one]);
      }
      if (url.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST') {
        const b = init.body as { uuid: string };
        return { uuid: b.uuid, patient: { uuid: PATIENT_UUID }, obs: [{ concept: { uuid: MAR.group }, groupMembers: [{ concept: { uuid: MAR.warnings }, value: 'SAME_DRUG_OTHER_ORDER' }] }] };
      }
      return undefined;
    });
    view();
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Paracetamol 500 mg' }));
    const save = await screen.findByRole('button', { name: /^Save: Paracetamol 500 mg given/ });
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    const note = await screen.findByTestId('mar-saved-other-order');
    expect(note).toHaveTextContent('Paracetamol 500 mg has another order for this patient. Check in Given and recorded that it was not given twice.');
    expect(note.closest('[data-level]')).toHaveAttribute('data-level', 'warning');
  });

  it.each([
    ['500 duplicate with the server words', () => refuse(500, 'agenticmrs.mar.duplicate', 'Not recorded. This dose was already given at 14:25 (earlier order).'), 'Not recorded. This dose was already given at 14:25 (earlier order).'],
    ['400 tooSoon without words', () => refuse(400, 'agenticmrs.mar.tooSoon'), 'Not recorded. It is too soon after the last dose. Check when it was last given.'],
    ['400 duplicate without words', () => refuse(400, 'agenticmrs.mar.duplicate'), 'Not recorded. This dose is already recorded. Check Given and recorded before you give it again.'],
  ])('refusal (%s): the sheet closes, the list says why in plain words', async (_n, answer, words) => {
    const one = item({ slots: [{ scheduled: iso(0), windowStart: iso(-30), windowEnd: iso(30), status: 'due_now' }] });
    serve((url, init) => {
      if (isDueUrl(url)) {
        return due([one]);
      }
      if (url.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST') {
        return answer();
      }
      return undefined;
    });
    view();
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Paracetamol 500 mg' }));
    const save = await screen.findByRole('button', { name: /^Save: Paracetamol 500 mg given/ });
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(words);
    expect(screen.queryByTestId('dose-sheet')).toBeNull();
    expect(screen.queryByText('Not recorded. Try again.')).toBeNull();
  });

  it('a refusal without its code ("Not recorded. …", 500): the server words in the sheet, not the generic error', async () => {
    const one = item({ slots: [{ scheduled: iso(0), windowStart: iso(-30), windowEnd: iso(30), status: 'due_now' }] });
    serve((url, init) => {
      if (isDueUrl(url)) {
        return due([one]);
      }
      if (url.startsWith('/ws/rest/v1/encounter?') && init?.method === 'POST') {
        return refuse(500, undefined, 'Not recorded. Too soon: last given at 14:25 on the earlier order.');
      }
      return undefined;
    });
    view();
    await userEvent.click(await screen.findByRole('button', { name: 'Given: Paracetamol 500 mg' }));
    const save = await screen.findByRole('button', { name: /^Save: Paracetamol 500 mg given/ });
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);
    const sheet = await screen.findByTestId('dose-sheet');
    expect(await within(sheet).findByText('Not recorded. Too soon: last given at 14:25 on the earlier order.')).toBeInTheDocument();
    expect(within(sheet).queryByText('Not recorded. Try again.')).toBeNull();
  });
});
