/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import * as fs from 'fs';
import * as path from 'path';
import React from 'react';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Navigate, Route, Routes } from 'react-router-dom';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig } from '@openmrs/esm-framework';
import ToastPlace from './components/toast-place.component';
import { showToast } from './kit/overlays.component';
import { VisitsView } from './chart/visits.component';
import { FormsView } from './chart/forms.component';
import { ResultsView } from './chart/chart-lists.component';
import { MARK_AFTER_MS, resetCurrencyForTests } from './resources/list-currency';
import { useRevalidatePatient } from './resources/revalidate';
import { useTrackedSWR } from './resources/use-tracked-swr';
import { TodayView } from './screens/today.component';
import { WardScreen, wardRowWords } from './screens/ward.component';
import { testConfig, tracked } from './test-utils/fixtures';
import { resetSettleForTests } from './utils/settle';

// BUG-0511, 0512, 0513, 0529: "none" and numbers that were not known. Synthetic data only.

const P = '00000000-0000-4000-8000-000000000511';
const at = new Date('2026-12-04T12:00:00Z');
const wait = (ms = 30) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const ok = <T,>(data: T) => tracked<T>({ data, isLoading: false } as never);
const failed = (status = 500) => tracked<never>({ data: undefined, isLoading: false, error: Object.assign(new Error('x'), { response: { status } }) } as never);
const loading = () => tracked<never>({ data: undefined, isLoading: true } as never);
let after: () => unknown = () => undefined;

/** One list of the page is older than a save, as after any save in the chart. */
function Saved() {
  useTrackedSWR<unknown, unknown>(`/list?patient=${P}`, (r) => r);
  const again = useRevalidatePatient();
  return <button type="button" onClick={() => again(P)}>saved</button>;
}
async function show(ui: React.ReactElement, then: () => unknown) {
  let n = 0;
  after = then;
  (openmrsFetch as jest.Mock).mockImplementation(async (url: string) => ({ data: url.includes('/list') && n++ ? await after() : { results: [], entry: [] } }));
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <MemoryRouter initialEntries={[`/patient/${P}/visits`]}><Saved />{ui}</MemoryRouter>
    </SWRConfig>,
  );
  await wait();
}
const save = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'saved' }));
  await wait(MARK_AFTER_MS + 100);
};
const never = () => new Promise<never>(() => undefined);

beforeEach(() => {
  resetCurrencyForTests();
  resetSettleForTests();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
});

describe('BUG-0511 Visits and Forms while the lists after a save are not there', () => {
  const visit = { uuid: 'v1', type: 'Clinic visit', start: '2026-12-04T08:00:00Z', encounters: [], summary: { diagnoses: [], orders: [], notes: [], results: 0 } };
  const visits = <VisitsView patientUuid={P} visits={ok([visit]) as never} useObs={(() => ok([])) as never} now={at} />;
  const forms = <FormsView patientUuid={P} forms={ok([{ uuid: 'f1', name: 'Test form' }]) as never} online canFill onOpen={() => undefined} />;
  it.each([
    ['hangs', never, 'Loading…'],
    ['fails', () => Promise.reject(Object.assign(new Error('500'), { response: { status: 500 } })), 'This page is not up to date.'],
  ])('the read %s: no "None recorded", no "not filled"', async (_, then, words) => {
    await show(<>{visits}{forms}</>, then);
    expect(screen.getByTestId('visit-diagnoses')).toHaveTextContent('None recorded');
    expect(screen.getByText('not filled')).toBeInTheDocument();
    await save();
    expect(screen.getByTestId('visit-diagnoses')).toHaveTextContent(words);
    expect(screen.queryByText(/None recorded|not filled/i)).toBeNull();
  });
  it('a normal answer: the words stay, no flicker', async () => {
    await show(<>{visits}{forms}</>, () => ({ results: [] }));
    await save();
    expect(screen.getByTestId('visit-diagnoses')).toHaveTextContent('None recorded');
    expect(screen.getByText('not filled')).toBeInTheDocument();
  });
  it('a slow answer: the words come back with it', async () => {
    await show(visits, () => new Promise((r) => setTimeout(() => r({ results: [] }), 900)));
    await save();
    expect(screen.queryByText(/None recorded/)).toBeNull();
    await wait(500);
    expect(screen.getByTestId('visit-diagnoses')).toHaveTextContent('None recorded');
  });
});

describe('BUG-0513 Result files', () => {
  it('did not load: no number', async () => {
    await show(<ResultsView patientUuid={P} dashboard="results" criticalCodes={[]} results={{ ...ok([]), hasMore: false, loadMore: () => undefined } as never} files={failed() as never} allergies={ok([]) as never} chartBasePath="" />, never);
    expect(screen.getByText("Records didn't load. Try again.")).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Result files/ }).parentElement).not.toHaveTextContent(/\d/);
  });
});

describe('BUG-0529 Today without an answer', () => {
  const today = (visits: unknown, queue: unknown = ok([])) => (
    <TodayView visits={visits as never} queue={queue as never} history={ok([]) as never} bills={ok([]) as never} critical={ok([]) as never} statusNames={{ waiting: ['Waiting'], consult: ['In Service'] }} now={at} />
  );
  const row = { uuid: 'v1', start: '2026-12-04T08:00:00Z', patient: { uuid: 'p1', name: 'Test One' } };
  it('visits fail: says that they did not load, never "No visits yet" or "of 0"', async () => {
    await show(today(failed()), never);
    expect(screen.queryByText(/No visits yet/)).toBeNull();
    expect(screen.queryByText('of 0')).toBeNull();
    expect(screen.getAllByText("didn't load").length).toBeGreaterThan(0);
  });
  it('visits hang: Loading', async () => {
    await show(today(loading()), never);
    expect(screen.queryByText(/No visits yet/)).toBeNull();
    expect(screen.getByText('Loading…')).toBeInTheDocument();
  });
  it('an empty day is still said', async () => {
    await show(today(ok([])), never);
    expect(screen.getByText(/No visits yet today/)).toBeInTheDocument();
    expect(screen.getByText('of 0')).toBeInTheDocument();
  });
  it('visits are there, the queue hangs or fails: no "0 waiting"', async () => {
    for (const q of [loading(), failed()]) {
      (openmrsFetch as jest.Mock).mockReset();
      await show(today(ok([row]), q), never);
    }
    expect(screen.queryByText(/0 waiting/)).toBeNull();
    screen.getAllByRole('button', { name: /waiting\. Show waiting/i }).forEach((b) => expect(b).not.toHaveTextContent('0'));
  });
});

describe('BUG-0516 a toast and the text field of the open sheet', () => {
  const rect = (top: number, bottom: number) => ({ top, bottom, height: bottom - top, left: 0, right: 390, width: 390 }) as DOMRect;
  const bottomOf = async (sheetTop: number, field: [number, number]) => {
    window.innerHeight = 844;
    const own = jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this.matches('textarea') ? rect(...field) : this.matches('[data-sheet-foot]') ? rect(770, 830) : this.matches('[role="dialog"]') ? rect(sheetTop, 838) : this.matches('[data-testid="toast-place"]') ? rect(0, 80) : rect(0, 0);
    });
    render(<><div role="dialog" aria-modal="true"><h2>x</h2><textarea /><div data-sheet-foot="true"><button type="button">Save</button></div></div><ToastPlace /></>);
    act(() => void showToast('Test: not saved', 'warning', 60000));
    await wait(250);
    own.mockRestore();
    return parseInt(screen.getByTestId('toast-place').style.getPropertyValue('--toast-bottom'), 10);
  };
  it('the field is in its place: the toast goes above the sheet', async () => expect(await bottomOf(400, [640, 760])).toBe(844 - 400 + 12));
  it('no room above the sheet: above the field', async () => expect(await bottomOf(40, [640, 760])).toBe(844 - 640 + 12));
  it('the field is somewhere else: above the buttons, as before', async () => expect(await bottomOf(400, [420, 500])).toBe(844 - 770 + 12));
});

describe('BUG-0534 Open after a transfer', () => {
  it('opens the requests of the other ward', async () => {
    const s = fs.readFileSync(path.join(__dirname, 'screens/ward.component.tsx'), 'utf8');
    expect(s).toMatch(/record: `\/ward\/\$\{encodeURIComponent\(w\.uuid\)\}\?tab=requests`/);
    await show(<Routes><Route path="*" element={<Navigate to="/ward/w2?tab=requests" replace />} /><Route path="/ward/:wardUuid" element={<WardScreen />} /></Routes>, never);
    expect(await screen.findByRole('button', { name: /Requests/ })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('Ward rows', () => {
  const t = ((_: string, d: string) => d) as never;
  it('vitals that did not load are not "No vitals"', () => {
    expect(wardRowWords({ vitalsFailed: true }, 6, t, at)).toEqual(expect.objectContaining({}));
    expect(JSON.stringify(wardRowWords({ vitalsFailed: true }, 6, t, at))).toContain("Vitals didn't load");
    expect(JSON.stringify(wardRowWords({}, 6, t, at))).toContain('No vitals since yesterday');
    expect(JSON.stringify(wardRowWords({}, 6, t, at, () => 'Loading…'))).not.toContain('No vitals');
  });
});

// ---------------- the rule, for every screen ----------------

/**
 * Every text that starts with "No", "None", "Nothing", "Never" or "Not yet/recorded/filled ..." must be in EmptyLine,
 * EmptyNote, NoneText or `none.say(...)`, or be here under the reason why it is true without a current list. A new text
 * that is in neither place fails the test: decide which it is. (BUG-0511: the earlier check only knew a fixed list of keys.)
 */
const TRUE_WITHOUT_A_LIST: Record<string, string> = {
  'a search or a typed word without a match': `
    noTestMatch noDrugMatch noTestMatchResult noTestMatchNoUpload consultNoOne cosignNoOne supervisorNoOne noLocationMatch assistNoActiveMed
    otNoTestMatch noAllergenMatch noMatches noDiagnosisMatch noMatchesFamily noGuardianMatches noGuardianMatchesNoAdd noVaccineMatch noDxMatch
    dxFreeText`,
  'what this server is set up with, not a list a save changes': `
    noServices wardsEmpty consultNoServices growthNoReference noVaccinesConfigured noOrderSets noRangeOnServer noLoginLocations noVisitTypes
    staffNoRoles noReferenceRange noCarePlanTypes dispNoSubstitutes noQueueServices noQueuesHere bmiNoStandard noCustomMetrics noCustomMetricsAdmin
    recordNoPreview bmiChildGrowth noQueue noLocation noQueueLocation`,
  'allergies: an allergy write empties the list first, and the words are a safety fact (BUG-0512)': `
    noKnownAllergies rxNoKnownAllergies wardNoKnownAllergies dispNoAllergies`,
  'the caller puts these words in EmptyLine or NoneText': `
    noPastAppointments noUpcomingAppointments noAppointmentsToday noAppointmentsTodaySearch noCarePlan noUpcomingOrders noUpcomingVisits
    noCliniciansSeen credNoApplications credNoReferences credNoDocumentsAdd credNoDocumentsYet ackEmptyNurse ackEmptyPharmacist ackEmptyLab
    ackEmptyClerk ackEmptyClerkNoType qvNone wardNoVitals wardRowNoVitals`,
  'guarded by hand next to the words (unsure, currentCount)': `
    setNoResult vsNone finishNotYet wardCheckOpen headerNoGuardianAria noCriticalToAck noCriticalWindow tileCriticalNoneOpen none `,
  'one record read on its own, which says loading or failed itself': `
    noActiveVisit noVisitYet noVisitQueue consultNoVisit changesLast24h marNoWeight paedsNoWeight`,
  'a word about one record, or a choice in a form': `
    marNotGiven marNotRecorded marNgNoIv marSkipNoLabel marNoSetTimes marNoSetTimesHint marNotGivenNamed noDetail notStarted marConfirmNotGiven marNotRecordedAt
    recordTypeNone stopReasonNotNeeded consultNoQuestion cosignNoLines ackNoActionNeeded no credNoRecords credNoExpiry notRecorded credNotYet
    otReasonNoLonger guardianNoPhone unlinkEnded supervisedNoDate scoreNt`,
  'about what was just tapped or typed: refused, not saved, nothing sent': `
    consultDiscardNote consultFailed consultRefused consultRefusedDetail cosignClearMixedHint cosignClearStopHint cosignDontResendHint cosignFailed
    cosignFailedOther cosignMixedReturnedNext cosignRefused cosignRefusedDetail cosignReturnHint cosignReturnMixedHint cosignReturnedNext
    cosignStopNotActive cosignStopReturnedNext cosignWithdrawHint cosignWithdrawMixedHint credNoEmailOpened discardOrderBasket discardOrderBasketSend
    discardOrderNote discardOrderNoteSend doseChangeDraftNoDose doseChangeDraftNoDoseSend draftMsgBody episodeEndDraftBody episodeReplaceDraftBody
    episodeStartDraftBody marConflict marNotRecordedRefresh marNotRecordedTry marRefusedDuplicate marRefusedEarlierSlotDose marRefusedEarlierSlotGiven
    marRefusedOrderNotActive marRefusedPrnLimit marRefusedTooSoon noChanges orderDoneNothingToUndo otPickTyped renewDraftBody renewDraftBodySend
    stopDraftBody`,};
/** Numbers shown next to a title: only of groups that are not shown when empty. */
const COUNTS_OF_SHOWN_ROWS = ['g.rows', 'rest', 'done', 'past', 'rows', 'resolved', 'list'];
/** `?? 0` for the type only: the words are shown when the number is known and above 0. */
const ONLY_WHEN_KNOWN = ['c?.diagnoses', 'c?.prescriptions', 'page?.fetched', 'p.orders.data?.length'];

describe('source check for all screens', () => {
  const walk = (dir: string): Array<string> =>
    fs.readdirSync(path.join(__dirname, dir), { withFileTypes: true }).flatMap((f) =>
      f.isDirectory() ? (/design-gallery|test-utils/.test(f.name) ? [] : walk(path.join(dir, f.name))) : /\.tsx$/.test(f.name) && !/\.test\./.test(f.name) ? [path.join(dir, f.name)] : [],
    );
  const files = walk('.').map((f) => ({ f, s: fs.readFileSync(path.join(__dirname, f), 'utf8') }));
  const TEXT = /\bt\(\s*'(\w+)',\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/g;
  const CLAIM = /^(No|None|Nothing|Never|Not (?:filled|recorded|yet|done|given|seen|started|saved yet))\b/i;
  const WRAPPED = /(none\.say\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*$)|(<(NoneText|EmptyLine|EmptyNote)\b(?:(?!<\/\3>)[\s\S])*$)/;
  const claims = files.flatMap(({ f, s }) =>
    [...s.matchAll(TEXT)]
      .filter((m) => CLAIM.test(m[2] ?? m[3] ?? ''))
      .map((m) => ({ f, key: m[1], wrapped: WRAPPED.test(s.slice(Math.max(0, m.index! - 1600), m.index)) })),
  );
  const allowed = new Set(Object.values(TRUE_WITHOUT_A_LIST).flatMap((x) => x.trim().split(/\s+/)));

  it('the check sees the texts of the app', () => {
    expect(claims.length).toBeGreaterThan(200);
    expect(claims.filter((c) => c.key === 'noDiagnosesRecorded').every((c) => c.wrapped)).toBe(true);
  });
  it('every "none" is only said of a current list, or has a reason', () => {
    expect(claims.filter((c) => !c.wrapped && !allowed.has(c.key)).map((c) => `${c.f}: ${c.key}`)).toEqual([]);
  });
  it('the list of reasons holds nothing that is gone', () => {
    const used = new Set(claims.filter((c) => !c.wrapped).map((c) => c.key));
    expect([...allowed].filter((k) => !used.has(k))).toEqual([]);
  });
  it('no number next to a title from a list that may have failed', () => {
    const found = files.flatMap(({ f, s }) =>
      [...s.matchAll(/\b(?:meta|count)=\{\s*String\(([\w.?]+)\.length\)/g)].filter((m) => !COUNTS_OF_SHOWN_ROWS.includes(m[1])).map((m) => `${f}: ${m[0]}`),
    );
    expect(found).toEqual([]);
    expect(files.flatMap(({ f, s }) => [...s.matchAll(/(?:n|used|count|value): ?[\w.?]+ \?\? 0\b/g)].filter((m) => !ONLY_WHEN_KNOWN.some((x) => m[0].includes(x))).map((m) => `${f}: ${m[0]}`))).toEqual([]);
  });
});
