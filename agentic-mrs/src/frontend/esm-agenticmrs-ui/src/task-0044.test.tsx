/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// TASK-0044 (chart round 6) Lane A: offline / poor network, unsaved work, patient-facing outputs, paediatric visit,
// long histories. Synthetic data only.
import React from 'react';
import { SWRConfig } from 'swr';
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { openmrsFetch, useConfig, useSession } from '@openmrs/esm-framework';
import {
  ScreenBoundary,
  ScreenLoading,
  isChunkLoadError,
  lazyScreen,
  prefetchChartScreens,
  registerChartPrefetch,
  resetChartPrefetchForTests,
} from './shell/screen-loading.component';
import OfflineBanner from './components/offline-banner.component';
import { SectionError } from './components/section.component';
import { NoteComposeView, NotesListView } from './screens/notes.component';
import { VitalsView } from './screens/vitals.component';
import { NewOrderView } from './chart/order-new.component';
import type { DrugItem, OrderEntryConfig } from './resources/orders.resource';
import { useVisitNotes } from './resources/notes.resource';
import {
  ALLERGIES_UNKNOWN_EN,
  PatientInstructionsSheet,
  allergyLine,
  plainInstruction,
  rxPrintHtml,
  rxShareText,
  rxWordsHindi,
  toRxLines,
} from './chart/patient-instructions.component';
import {
  isYoungChild,
  mapVisitSummary,
  patientLines,
  plainName,
  summaryWordsHindi,
  useSummaryWords,
  visitSummaryHtml,
} from './chart/visit-summary.component';
import { resetPatientPrintOptions } from './chart/patient-language';
import { PaediatricWeightLine, mapLatestWeight, massUnit, paediatricDoseInfo } from './chart/paediatric-dose.component';
import { GuardianHeaderLine, guardiansOf } from './patient-summary/guardian-line.component';
import { normaliseGuardian } from './resources/guardian.resource';
import { displayUnit } from './utils/units';
import { ok } from './design-gallery/fixtures';
import { renderInApp } from './test-utils/render';
import { setOnline, testConfig } from './test-utils/fixtures';
import type { VitalsConceptConfig } from './config-schema';

const fetchMock = openmrsFetch as jest.Mock;
const P1 = '00000000-0000-4000-8000-000000000001';
const adult = { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14', identifier: [{ value: 'TEST-000123' }] };
const child = { name: [{ given: ['Ravi'], family: 'Example' }], gender: 'male', birthDate: '2016-11-20', identifier: [{ value: 'TEST-000777' }] };
const swr = (ui: React.ReactElement) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>;

beforeEach(() => {
  fetchMock.mockReset();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin', person: { display: 'Test Doctor-One' } } });
  resetPatientPrintOptions();
  setOnline(true);
});

afterEach(() => {
  jest.useRealTimers();
});

// ---------------- #1 screen code that isn't on the phone ----------------

describe('#1 a screen whose code failed to load', () => {
  it('recognises chunk failures (rspack/webpack/browser wording), not other errors', () => {
    expect(isChunkLoadError({ name: 'ChunkLoadError', message: 'x' })).toBe(true);
    expect(isChunkLoadError(new Error('Loading CSS chunk 6879 failed.\n(http://localhost/x.css)'))).toBe(true);
    expect(isChunkLoadError(new Error('Loading chunk 12 failed.'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: http://x/y.js'))).toBe(true);
    expect(isChunkLoadError(new Error('Cannot read properties of undefined'))).toBe(false);
  });

  it('plain words, no chunk name or URL; Try again loads the screen again (the failed import is not cached)', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    let calls = 0;
    const Screen = lazyScreen(() => {
      calls += 1;
      return calls === 1
        ? Promise.reject(new Error('Loading CSS chunk 6879 failed.\n(http://localhost/openmrs/spa/6879.css)'))
        : Promise.resolve({ default: () => <p>Notes screen</p> });
    });
    render(
      <ScreenBoundary resetKey="/patient/p1/notes">
        <React.Suspense fallback={<ScreenLoading />}>
          <Screen />
        </React.Suspense>
      </ScreenBoundary>,
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("This screen isn't on this phone yet. Connect to the internet, then tap Try again.");
    expect(alert).not.toHaveTextContent(/chunk|http|6879/i);
    expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Notes screen')).toBeInTheDocument();
    expect(calls).toBe(2);
    (console.error as jest.Mock).mockRestore();
  });

  it('other render errors: a different plain message; moving to another route clears it', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const Boom = () => {
      throw new Error('kaput');
    };
    const { rerender } = render(
      <ScreenBoundary resetKey="/a">
        <Boom />
      </ScreenBoundary>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('This screen hit a problem. Tap Try again. If it happens again, go back and tell your clinic admin.');
    rerender(
      <ScreenBoundary resetKey="/b">
        <p>Other screen</p>
      </ScreenBoundary>,
    );
    expect(screen.getByText('Other screen')).toBeInTheDocument();
    (console.error as jest.Mock).mockRestore();
  });

  it('loading a screen shows skeleton rows, then a slow-connection line after 4 s (not a blank page)', () => {
    jest.useFakeTimers();
    render(<ScreenLoading />);
    expect(screen.getByTestId('skeleton-list')).toBeInTheDocument();
    expect(screen.queryByText('Still loading. The connection is slow.')).not.toBeInTheDocument();
    act(() => {
      jest.advanceTimersByTime(4100);
    });
    expect(screen.getByText('Still loading. The connection is slow.')).toBeInTheDocument();
  });

  it('chart screens are fetched once, in idle time, only online and not in Data Saver', () => {
    jest.useFakeTimers();
    resetChartPrefetchForTests();
    const a = jest.fn(() => Promise.resolve());
    const b = jest.fn(() => Promise.reject(new Error('offline')));
    registerChartPrefetch(a, b);
    setOnline(false);
    expect(prefetchChartScreens()).toBe(false);
    setOnline(true);
    expect(prefetchChartScreens()).toBe(true);
    expect(prefetchChartScreens()).toBe(false);
    expect(a).not.toHaveBeenCalled();
    act(() => {
      jest.advanceTimersByTime(2000);
    });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    resetChartPrefetchForTests();
    registerChartPrefetch(a);
    Object.defineProperty(window.navigator, 'connection', { value: { saveData: true }, configurable: true });
    expect(prefetchChartScreens()).toBe(false);
    Object.defineProperty(window.navigator, 'connection', { value: undefined, configurable: true });
    resetChartPrefetchForTests();
  });
});

// ---------------- #2 unsaved work and the back arrow ----------------

const visit = ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-03T08:00:00Z' });
const allergies = ok([{ id: 'a', allergen: 'Penicillin', reactions: [], severity: 'severe' as const, highCriticality: true }]);

function beforeUnloadPrevented(): boolean {
  const e = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
}

describe('#2 the back chevron never drops typed work silently', () => {
  it('note: back with text -> "Discard this note?" (Keep editing keeps it); reload asks; empty -> leaves at once', async () => {
    renderInApp(
      <NoteComposeView patientUuid={P1} patient={adult} visit={visit} allergies={allergies} chartBasePath="" online onSave={jest.fn()} />,
      `/patient/${P1}/notes/new`,
    );
    expect(beforeUnloadPrevented()).toBe(false);
    await userEvent.type(screen.getByLabelText('Note'), 'Dizzy on standing.');
    expect(beforeUnloadPrevented()).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Back to notes' }));
    expect(await screen.findByRole('dialog', { name: 'Discard this note?' })).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${P1}/notes/new`);
    await userEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(screen.getByLabelText('Note')).toHaveValue('Dizzy on standing.');
    await userEvent.clear(screen.getByLabelText('Note'));
    await userEvent.click(screen.getByRole('button', { name: 'Back to notes' }));
    expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${P1}/notes`);
    expect(screen.getByTestId('location')).not.toHaveTextContent('/new');
  });

  it('vitals: back with a typed value asks; Discard leaves', async () => {
    const concepts = { pulse: 'c-pulse' } as VitalsConceptConfig;
    renderInApp(
      <VitalsView
        patientUuid="p1"
        patient={adult}
        visit={visit}
        allergies={allergies}
        latest={ok({ latest: {}, history: {} })}
        ranges={ok({ 'c-pulse': { concept: 'c-pulse', units: 'beats/min', lowNormal: 60, hiNormal: 100, lowCritical: 40, hiCritical: 130, lowAbsolute: 0, hiAbsolute: 250, allowDecimal: false } })}
        concepts={concepts}
        unitLabels={{ 'beats/min': 'bpm' }}
        chartBasePath=""
        online
        onSave={jest.fn()}
      />,
      '/patient/p1/vitals',
    );
    await userEvent.type(screen.getByLabelText('Pulse, bpm'), '88');
    expect(beforeUnloadPrevented()).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Back to summary' }));
    expect(await screen.findByRole('dialog', { name: 'Discard these vitals?' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/patient/p1/summary');
  });

  const orderConfig: OrderEntryConfig = {
    doseUnits: [
      { uuid: 'u-mg', display: 'Milligram' },
      { uuid: 'u-tab', display: 'Tablet' },
    ],
    routes: [{ uuid: 'r-oral', display: 'Oral' }],
    frequencies: [{ uuid: 'f-tds', display: 'Thrice daily' }],
    durationUnits: [{ uuid: 'd-days', display: 'Days' }],
    dispensingUnits: [{ uuid: 'u-tab', display: 'Tablet' }],
  };
  const pcm: DrugItem = { uuid: 'dr-pcm', display: 'Paracetamol 250mg/5ml syrup', form: 'Syrup', conceptUuid: 'c-pcm' };
  const order = (patient: typeof adult) =>
    renderInApp(
      swr(
        <NewOrderView
          patientUuid={P1}
          patient={patient}
          visit={visit}
          allergies={ok([])}
          online
          providerUuid="pr1"
          orderConfig={ok(orderConfig)}
          labTests={ok([])}
          useDrugs={(q: string) => (q.trim().length >= 2 ? ok([pcm]) : ok<Array<DrugItem>>([]))}
          onSign={jest.fn(() => Promise.resolve())}
        />,
      ),
      `/patient/${P1}/orders/new`,
    );

  it('order: nothing chosen -> back leaves at once; a chosen medicine -> Cancel and back both ask', async () => {
    order(adult);
    await userEvent.click(screen.getByRole('button', { name: 'Back to orders' }));
    expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${P1}/orders`);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('order with a started medicine asks before leaving (back chevron, twice), and on reload', async () => {
    order(adult);
    await userEvent.click(screen.getByRole('radio', { name: 'Meds' }));
    await userEvent.type(screen.getByLabelText('Search medicines'), 'para');
    await userEvent.click(screen.getByRole('radio', { name: /Paracetamol/ }));
    expect(beforeUnloadPrevented()).toBe(true);
    // BUG-0078: with an order on the form the docked pair is Add another / Review; leaving is the back chevron
    expect(screen.queryByRole('button', { name: 'Cancel' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Back to orders' }));
    expect(await screen.findByRole('dialog', { name: 'Discard this order?' })).toHaveTextContent('Nothing is signed. What you entered is not saved.');
    await userEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    await userEvent.click(screen.getByRole('button', { name: 'Back to orders' }));
    expect(await screen.findByRole('dialog', { name: 'Discard this order?' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${P1}/orders`);
  });
});

// ---------------- #3 offline words ----------------

describe('#3 offline never promises a sync', () => {
  it('default banner: read-only, saving needs a connection', () => {
    render(<OfflineBanner />);
    expect(screen.getByRole('status')).toHaveTextContent("Offline. You can read what's already on screen. Saving needs a connection.");
    expect(screen.getByRole('status')).not.toHaveTextContent(/sync/i);
  });

  it('a section that never loaded says why while offline; Try again stays', () => {
    setOnline(false);
    const { rerender } = render(<SectionError message="Lab results didn't load. Try again." onRetry={jest.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent("Not loaded before the connection dropped. It loads again when you're back online.");
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    setOnline(true);
    rerender(<SectionError message="Lab results didn't load. Try again." onRetry={jest.fn()} />);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(screen.getByRole('status')).toHaveTextContent("Lab results didn't load. Try again.");
  });
});

// ---------------- #4 allergies on patient papers ----------------

const rxWords = { title: 'Your medicines', allergies: 'Allergies', noAllergies: 'No known allergies', total: 'Total', prescriber: 'Prescribed by', keep: 'Keep this paper.', signature: 'Signature' };
const pcmOrder = {
  uuid: 'o1',
  action: 'NEW',
  drug: { display: 'Paracetamol 500mg', strength: '500mg', dosageForm: { display: 'Tablet' } },
  concept: { display: 'Paracetamol' },
  dose: 750,
  doseUnits: { display: 'Milligram' },
  route: { display: 'Oral' },
  frequency: { display: 'Thrice daily' },
  duration: 5,
  durationUnits: { display: 'Days' },
  quantity: 15,
  quantityUnits: { display: 'Tablet' },
};

describe('#4 "no allergies" is printed only when it was recorded', () => {
  it('list / no known allergies / not checked yet (unknown or missing status)', () => {
    expect(allergyLine({ allergies: ['Penicillin'], allergyStatus: 'list' }, rxWords)).toBe('Allergies: Penicillin');
    expect(allergyLine({ allergies: [], allergyStatus: 'none' }, rxWords)).toBe('No known allergies');
    expect(allergyLine({ allergies: [], allergyStatus: 'unknown' }, rxWords)).toBe(ALLERGIES_UNKNOWN_EN);
    expect(allergyLine({ allergies: [] }, rxWords)).toBe('Allergies: not checked yet. Tell the doctor or pharmacist about any allergy.');
  });

  it('Rx print, Rx share and visit summary print use it', () => {
    const h = { patientName: 'Asha', date: '15 Dec 2026', allergies: [], allergyStatus: 'unknown' as const };
    const lines = toRxLines([pcmOrder]);
    expect(rxPrintHtml(h, lines, rxWords)).toContain('Allergies: not checked yet.');
    expect(rxPrintHtml(h, lines, rxWords)).not.toContain('No known allergies');
    expect(rxShareText(h, lines, rxWords).split('\n')[2]).toBe(ALLERGIES_UNKNOWN_EN);
    expect(rxPrintHtml({ ...h, allergyStatus: 'none' }, lines, rxWords)).toContain('<p class="a">No known allergies</p>');
    const { result } = renderHook(() => useSummaryWords());
    const doc = mapVisitSummary({ uuid: 'v1', startDatetime: '2026-12-07T08:00:00.000+0000', encounters: [] }, {});
    expect(visitSummaryHtml(doc, h, result.current)).toContain('Allergies: not checked yet.');
    expect(visitSummaryHtml(doc, { ...h, allergyStatus: 'none' }, result.current)).toContain('No known allergies');
  });
});

// ---------------- #5 internal words ----------------

const leakyVisit = {
  uuid: 'v1',
  startDatetime: '2026-12-07T08:00:00.000+0000',
  encounters: [
    {
      uuid: 'e1',
      encounterType: { display: 'Order' },
      diagnoses: [{ display: 'Asthma (disorder)', rank: 1, certainty: 'CONFIRMED' }],
      orders: [
        { uuid: 'o1', display: '(NEW) Lasix 20mg: 40.0 Milligram Oral Once daily', action: 'NEW', orderType: { display: 'Drug Order' }, concept: { display: 'Furosemide' } },
        { uuid: 'o2', display: '(NEW) Other', action: 'NEW', orderType: { display: 'Test Order' }, concept: { display: 'Other' }, instructions: 'Chest X-ray, PA view' },
        { uuid: 'o3', display: '(NEW) Other', action: 'NEW', orderType: { display: 'Test Order' }, concept: { display: 'Other' } },
        { uuid: 'o4', display: '(NEW) Complete blood count', action: 'NEW', orderType: { display: 'Test Order' } },
      ],
    },
    {
      uuid: 'e2',
      encounterType: { display: 'Vitals' },
      obs: [{ concept: { uuid: 'c-bmi', display: 'Body mass index', units: 'kg/m2' }, value: 30.9, interpretation: 'CRITICALLY_HIGH' }],
    },
  ],
};

describe('#5 no internal words in patient text', () => {
  it('free-text "Other" orders print their text (or nothing); generic first; no semantic tags; BMI is never urgent; kg/m²', () => {
    const doc = mapVisitSummary(leakyVisit, { bmiConceptUuid: 'c-bmi' });
    expect(doc.tests).toEqual(['Chest X-ray, PA view', 'Complete blood count']);
    expect(doc.started).toEqual(['Lasix 20mg']);
    expect(doc.generic).toEqual({ 'Lasix 20mg': 'Furosemide' });
    expect(doc.vitals[0]).toMatchObject({ name: 'Body mass index', flag: 'high' });
    const { result } = renderHook(() => useSummaryWords());
    const lines = patientLines(doc, { clinic: 'Clinic' }, result.current);
    expect(lines).toContain('What we found: Asthma.');
    expect(lines).toContain('New medicines: Furosemide (Lasix 20mg).');
    expect(lines).toContain('Tests we asked for: Chest X-ray, PA view, Complete blood count.');
    expect(lines.join(' ')).not.toMatch(/Other|disorder/);
    const html = visitSummaryHtml(doc, { patientName: 'A', date: 'd', allergies: [] }, result.current);
    expect(html).toContain('Body mass index 30.9 kg/m², high');
    expect(html).not.toMatch(/urgent/);
    // without the BMI concept configured, server flags are kept as sent
    expect(mapVisitSummary(leakyVisit, {}).vitals[0].flag).toBe('critical-high');
  });

  it('plainName strips SNOMED tags only at the end; displayUnit m2 -> m²', () => {
    expect(plainName('Essential hypertension (disorder)')).toBe('Essential hypertension');
    expect(plainName('Fever (finding)')).toBe('Fever');
    expect(plainName('Vitamin D (25-OH) level')).toBe('Vitamin D (25-OH) level');
    expect(displayUnit('kg/m2')).toBe('kg/m²');
    expect(displayUnit('m2')).toBe('m²');
    expect(displayUnit('mL/min/1.73m2')).toBe('mL/min/1.73m2');
  });
});

// ---------------- #6 discharge: how to take each home medicine ----------------

describe('#6 discharge summary says how to take each home medicine', () => {
  it('with plain instructions: a heading line then one line per medicine; else the names (as before)', () => {
    const { result } = renderHook(() => useSummaryWords());
    const doc = mapVisitSummary({ uuid: 'v1', startDatetime: '2026-12-07T08:00:00.000+0000', encounters: [] }, {});
    const dis = { admitted: '7 Dec 2026', discharged: '10 Dec 2026', homeMeds: ['Paracetamol 500mg · Oral · Thrice daily'] };
    const plain = toRxLines([pcmOrder]).map((l) => `PARACETAMOL: ${l.instruction}`);
    const lines = patientLines(doc, {}, result.current, dis, { homePlain: plain });
    expect(lines).toContain('Medicines to take at home:');
    expect(lines).toContain('• PARACETAMOL: Take 1 and a half tablets (750 mg) by mouth, 3 times a day, for 5 days.');
    expect(lines.join('\n')).not.toContain('Medicines to take at home: Paracetamol 500mg.');
    expect(patientLines(doc, {}, result.current, dis)).toContain('Medicines to take at home: Paracetamol 500mg.');
  });
});

// ---------------- #7 Hindi and large print ----------------

describe('#7 patient copy in Hindi or large print', () => {
  it('Rx instruction in Hindi from the same coded fields; drug names stay Latin; unknown words as stored', () => {
    expect(plainInstruction(pcmOrder, 'hi')).toBe('डेढ़ गोली (750 mg) मुँह से लें, दिन में 3 बार, 5 दिन तक।');
    expect(plainInstruction({ ...pcmOrder, dose: 500, asNeeded: true, asNeededCondition: 'fever', duration: null }, 'hi')).toBe(
      '1 गोली (500 mg) मुँह से लें, दिन में 3 बार, सिर्फ़ ज़रूरत होने पर (fever)।',
    );
    expect(plainInstruction({ ...pcmOrder, frequency: { display: 'Every 6 hours' } }, 'hi')).toContain('हर 6 घंटे में');
    expect(plainInstruction({ ...pcmOrder, frequency: { display: 'Alternate days' } }, 'hi')).toContain('alternate days');
    // English unchanged
    expect(plainInstruction(pcmOrder)).toBe('Take 1 and a half tablets (750 mg) by mouth, 3 times a day, for 5 days.');
    const lines = toRxLines([pcmOrder], 'hi');
    const html = rxPrintHtml({ patientName: 'Asha', date: 'd', allergies: [], allergyStatus: 'none' }, lines, rxWordsHindi(rxWords), { lang: 'hi', large: true });
    expect(html).toContain('<html lang="hi">');
    expect(html).toContain('Noto Sans Devanagari');
    expect(html).toContain('font-size:20px');
    expect(html).toContain('आपकी दवाइयाँ');
    expect(html).toContain('कोई ज्ञात एलर्जी नहीं');
    expect(html).toContain('PARACETAMOL');
    expect(rxPrintHtml({ patientName: 'A', date: 'd', allergies: [] }, lines, rxWords)).toContain('<html lang="en">');
  });

  it('visit summary: Hindi patient part, English clinician part', () => {
    const { result } = renderHook(() => useSummaryWords());
    const w = result.current;
    const doc = mapVisitSummary(leakyVisit, { bmiConceptUuid: 'c-bmi' });
    const pw = summaryWordsHindi(w);
    const lines = patientLines(doc, { clinic: 'Outpatient Clinic' }, pw, undefined, { lang: 'hi' });
    expect(lines[0]).toBe('आप 07/12/2026 को Outpatient Clinic आए थे।');
    expect(lines).toContain('नई दवाइयाँ: Furosemide (Lasix 20mg)।');
    const html = visitSummaryHtml(doc, { patientName: 'A', date: 'd', allergies: [] }, w, { patientWords: pw, print: { lang: 'hi', large: false }, patient: { lang: 'hi' } });
    expect(html).toContain('<html lang="hi">');
    expect(html).toContain('<h2>आपके लिए</h2>');
    expect(html).toContain('<h2>For the next doctor or nurse</h2>');
    expect(html).toContain('Body mass index 30.9 kg/m², high');
  });

  it('sheet: Language and Large print controls (48 px rows); Hindi shows the draft reminder (not printed)', async () => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve({ data: url.includes('/order?') ? { results: [pcmOrder] } : url.includes('allergyStatus') ? { allergyStatus: 'Unknown' } : url.includes('AllergyIntolerance') ? { entry: [] } : { results: [] } }),
    );
    render(swr(<PatientInstructionsSheet open onClose={jest.fn()} patientUuid={P1} patient={adult} />));
    expect(await screen.findByText('Take 1 and a half tablets (750 mg) by mouth, 3 times a day, for 5 days.')).toBeInTheDocument();
    expect(await screen.findByTestId('rx-allergy-line')).toHaveTextContent(ALLERGIES_UNKNOWN_EN);
    await userEvent.click(screen.getByRole('radio', { name: 'हिन्दी' }));
    expect(await screen.findByText('डेढ़ गोली (750 mg) मुँह से लें, दिन में 3 बार, 5 दिन तक।')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('Hindi wording is a draft. Read it before you hand it over.');
    expect(screen.getByRole('switch', { name: 'Large print' })).toBeInTheDocument();
  });
});

// ---------------- #8 paediatric dose display ----------------

describe('#8 a child’s weight next to the dose', () => {
  const now = new Date('2026-12-15T10:00:00Z');
  it('arithmetic only: per-kg for mass units; old / missing weight warnings; adults nothing', () => {
    expect(paediatricDoseInfo({ birthDate: '1991-02-14', now })).toEqual({ child: false });
    expect(paediatricDoseInfo({ birthDate: '2016-11-20', now })).toEqual({ child: true, warn: 'none' });
    expect(paediatricDoseInfo({ birthDate: '2016-11-20', weight: { kg: 32, at: '2026-12-15T08:00:00Z' }, dose: 480, doseUnit: 'Milligram', now })).toEqual({
      child: true,
      weight: { kg: 32, at: '2026-12-15T08:00:00Z' },
      ageDays: 0,
      perKg: '15 mg/kg',
    });
    expect(paediatricDoseInfo({ birthDate: '2025-10-08', weight: { kg: 9.1, at: '2026-10-08T14:05:00Z' }, dose: 120, doseUnit: 'mg', now })).toMatchObject({ ageDays: 68, perKg: '13.2 mg/kg', warn: 'old' });
    expect(paediatricDoseInfo({ birthDate: '2025-10-08', weight: { kg: 9.1, at: '2026-12-10T00:00:00Z' }, dose: 5, doseUnit: 'Millilitre', now }).perKg).toBeUndefined();
    expect(massUnit('Microgram')).toBe('mcg');
    expect(massUnit('Tablet')).toBeUndefined();
    expect(mapLatestWeight({ entry: [{ resource: { id: 'o', valueQuantity: { value: 9100, unit: 'g' }, effectiveDateTime: '2026-10-08' } }] } as never)).toEqual({ kg: 9.1, at: '2026-10-08' });
    expect(mapLatestWeight({ entry: [] } as never)).toBeNull();
  });

  it('on the order form: weight, date and mg/kg for a child; nothing for an adult', async () => {
    const today = new Date().toISOString();
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve({ data: url.includes('/Observation') ? { entry: [{ resource: { id: 'w', valueQuantity: { value: 32, unit: 'kg' }, effectiveDateTime: today } }] } : { results: [] } }),
    );
    const { unmount } = render(swr(<PaediatricWeightLine patientUuid={P1} birthDate={child.birthDate} dose="480" doseUnit="Milligram" />));
    expect(await screen.findByText('Weight 32 kg')).toBeInTheDocument();
    expect(screen.getByTestId('paeds-weight')).toHaveTextContent('Weight 32 kg · today · = 15 mg/kg per dose');
    expect(fetchMock.mock.calls[0][0]).toContain('_count=1');
    unmount();
    fetchMock.mockClear();
    const { container } = render(swr(<PaediatricWeightLine patientUuid={P1} birthDate={adult.birthDate} dose="480" doseUnit="Milligram" />));
    expect(container).toBeEmptyDOMElement();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('no weight on file: warning in words', async () => {
    fetchMock.mockResolvedValue({ data: { entry: [] } });
    render(swr(<PaediatricWeightLine patientUuid={P1} birthDate={child.birthDate} dose="" doseUnit="Milligram" />));
    expect(await screen.findByText('No weight recorded. Weigh the child before dosing.')).toBeInTheDocument();
  });
});

// ---------------- #9 parent / guardian ----------------

// TASK-0048: guardians by config type uuid + side (Parent/Child core type), not by the words
const PARENT_TYPE = '8d91a210-c2cc-11de-8d13-0010c6dffd0f';
const rel = (uuid: string, aIsToB: string, bIsToA: string, other: { uuid: string; display: string; isPatient?: boolean; dead?: boolean }) => ({
  uuid,
  relationshipType: { uuid: aIsToB === 'Parent' ? PARENT_TYPE : `t-${uuid}`, aIsToB, bIsToA },
  personA: { ...other, gender: 'F', age: 35 },
  personB: { uuid: P1, display: 'TEST-000777 - Ravi Example' },
});

describe('#9 a child’s parent / guardian at the top', () => {
  it('guardiansOf keeps configured guardian types on the guardian side, not siblings or the dead', () => {
    const fam = [
      { uuid: '1', relation: 'Parent', typeUuid: PARENT_TYPE, otherIs: 'A' as const, person: { uuid: 'm', name: 'Meera', isPatient: true } },
      { uuid: '2', relation: 'Sibling', typeUuid: 't', person: { uuid: 's', name: 'Sam', isPatient: true } },
      { uuid: '3', relation: 'Guardian', typeUuid: '2b8aaf80-1057-42a0-ac07-939d01f56837', person: { uuid: 'g', name: 'Gita', isPatient: false, dead: true } },
    ];
    expect(guardiansOf(fam, normaliseGuardian(undefined)).map((m) => m.person.name)).toEqual(['Meera']);
  });

  it('child: "Parent/guardian: name (relation)", tap opens their chart; none: a Link line; adult: nothing', async () => {
    fetchMock.mockResolvedValue({ data: { results: [rel('r1', 'Parent', 'Child', { uuid: 'mum', display: 'TEST-1 - Meera Example', isPatient: true })] } });
    const onOpen = jest.fn();
    const { unmount } = render(swr(<GuardianHeaderLine patientUuid={P1} birthDate={child.birthDate} onOpenPerson={onOpen} onLink={jest.fn()} />));
    const line = await screen.findByTestId('header-guardian');
    expect(line).toHaveTextContent('Mother');
    expect(line).toHaveTextContent('Meera Example');
    await userEvent.click(screen.getByRole('button', { name: 'Mother: Meera Example. Open their chart.' }));
    expect(onOpen).toHaveBeenCalledWith('mum');
    unmount();
    fetchMock.mockResolvedValue({ data: { results: [] } });
    const onLink = jest.fn();
    const r2 = render(swr(<GuardianHeaderLine patientUuid={P1} birthDate={child.birthDate} onOpenPerson={jest.fn()} onLink={onLink} />));
    await userEvent.click(await screen.findByRole('button', { name: 'No parent or guardian linked. Go to Family to link one.' }));
    expect(onLink).toHaveBeenCalled();
    r2.unmount();
    fetchMock.mockClear();
    const { container } = render(swr(<GuardianHeaderLine patientUuid={P1} birthDate={adult.birthDate} onOpenPerson={jest.fn()} onLink={jest.fn()} />));
    expect(container).toBeEmptyDOMElement();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('under 12 the visit paper speaks to the parent', () => {
    const now = new Date('2026-12-15T10:00:00Z');
    expect(isYoungChild('2025-10-08', now)).toBe(true);
    expect(isYoungChild('2010-01-01', now)).toBe(false);
    expect(isYoungChild(undefined, now)).toBe(false);
    const { result } = renderHook(() => useSummaryWords());
    const doc = mapVisitSummary({ uuid: 'v1', startDatetime: '2026-12-07T08:00:00.000+0000', encounters: [] }, {});
    const lines = patientLines(doc, { clinic: 'Clinic' }, result.current, undefined, { child: true });
    expect(lines[0]).toBe('Your child came to Clinic on 7 Dec 2026.');
    expect(lines[lines.length - 1]).toBe("Come back sooner if your child gets worse. Bring this paper and your child's medicines.");
  });
});

// ---------------- #10 older notes ----------------

describe('#10 long history: older notes are reachable', () => {
  const note = (i: number) => ({ uuid: `n${i}`, datetime: `2026-0${(i % 9) + 1}-01T08:00:00Z`, text: `Note ${i}` });
  const base = {
    patientUuid: P1,
    patient: adult,
    visit,
    allergies,
  };
  it('full list -> "Show older notes"; loading; end -> "No older notes."', async () => {
    const onShowOlder = jest.fn();
    const notes = ok(Array.from({ length: 3 }, (_, i) => note(i)));
    const view = (older?: React.ComponentProps<typeof NotesListView>['older']) => (
      <MemoryRouter initialEntries={[`/patient/${P1}/notes`]}>
        <NotesListView {...base} notes={notes} older={older} />
      </MemoryRouter>
    );
    const { rerender } = render(view({ state: 'more', onShowOlder }));
    await userEvent.click(screen.getByRole('button', { name: 'Show older notes' }));
    expect(onShowOlder).toHaveBeenCalledTimes(1);
    rerender(view({ state: 'loading', onShowOlder }));
    expect(screen.getByTestId('notes-show-older')).toBeDisabled();
    rerender(view({ state: 'end', onShowOlder }));
    expect(screen.getByText('No older notes.')).toBeInTheDocument();
    rerender(view());
    expect(screen.queryByTestId('notes-show-older')).not.toBeInTheDocument();
  });

  it('useVisitNotes asks the server for the bigger window', async () => {
    fetchMock.mockResolvedValue({ data: { results: [] } });
    renderHook(() => useVisitNotes(P1, { ...testConfig().visitNote, listLimit: 20 }, 40), { wrapper: ({ children }) => swr(<>{children}</>) });
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls.every(([u]) => String(u).includes('limit=40'))).toBe(true);
  });
});
