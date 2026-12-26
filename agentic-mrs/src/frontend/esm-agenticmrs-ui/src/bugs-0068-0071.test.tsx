/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
// BUG-0068 (system back drops typed work), BUG-0069 (screen fallback outside the shell), BUG-0070 (guardian wording),
// BUG-0071 (Hindi lines without lang="hi"). Synthetic data only.
import React, { useState } from 'react';
import { SWRConfig } from 'swr';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BrowserRouter, MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { openmrsFetch, useConfig, usePatient, useSession } from '@openmrs/esm-framework';
import { useLeaveGuard } from './hooks/useLeaveGuard';
import { ScreenBoundary, ScreenLoading, lazyScreen } from './shell/screen-loading.component';
import { ScreenFallbackShell, routeTitle } from './shell/screen-frame.component';
import { NoteComposeView } from './screens/notes.component';
import { GuardianHeaderLine } from './patient-summary/guardian-line.component';
import { PatientInstructionsSheet, toRxLines } from './chart/patient-instructions.component';
import { hindiQuantity, resetPatientPrintOptions } from './chart/patient-language';
import { ok } from './design-gallery/fixtures';
import { setOnline, testConfig } from './test-utils/fixtures';

const fetchMock = openmrsFetch as jest.Mock;
const P1 = '00000000-0000-4000-8000-000000000001';
const adult = { name: [{ given: ['Asha'], family: 'Example' }], gender: 'female', birthDate: '1991-02-14', identifier: [{ value: 'TEST-000123' }] };
const swr = (ui: React.ReactElement) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>;

beforeEach(() => {
  fetchMock.mockReset();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
  (useSession as jest.Mock).mockReturnValue({ authenticated: true, user: { display: 'admin', person: { display: 'Test Doctor-One' } } });
  resetPatientPrintOptions();
  setOnline(true);
  window.scrollTo = jest.fn() as unknown as typeof window.scrollTo; // jsdom has no scrolling (AppShell scrolls to top)
});

// ---------------- BUG-0068: system back ----------------

function Probe() {
  const { pathname } = useLocation();
  return <output data-testid="location">{pathname}</output>;
}

/** A form with the same pattern as notes / vitals / orders: chevron-less, sheet with Keep editing + Discard. */
function DemoForm({ fallbackTo = '/list' }: { fallbackTo?: string }) {
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const [ask, setAsk] = useState(false);
  const guard = useLeaveGuard(Boolean(text.trim()), { onBack: () => setAsk(true) });
  return (
    <>
      <label>
        Note
        <input value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <button type="button" onClick={() => (text.trim() ? setAsk(true) : navigate(fallbackTo))}>
        Cancel
      </button>
      {ask ? (
        <div role="dialog" aria-label="Discard this note?">
          <button
            type="button"
            onClick={() => {
              guard.stay();
              setAsk(false);
            }}
          >
            Keep editing
          </button>
          <button type="button" onClick={() => guard.leave(() => navigate(fallbackTo))}>
            Discard
          </button>
        </div>
      ) : null}
    </>
  );
}

function Start() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate('/form')}>
      Write note
    </button>
  );
}

function renderBrowserApp() {
  window.history.replaceState(null, '', '/summary');
  return render(
    <BrowserRouter>
      <Routes>
        <Route path="summary" element={<Start />} />
        <Route path="form" element={<DemoForm />} />
        <Route path="list" element={<p>Notes list</p>} />
      </Routes>
      <Probe />
    </BrowserRouter>,
  );
}

const systemBack = () =>
  act(async () => {
    window.history.back();
    await new Promise((r) => setTimeout(r, 30));
  });

describe('BUG-0068 the phone back gesture / browser Back asks before dropping typed work', () => {
  it('typed text: system back opens the sheet, keeps the text and the screen; Keep editing stays', async () => {
    renderBrowserApp();
    await userEvent.click(screen.getByRole('button', { name: 'Write note' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/form');
    await userEvent.type(screen.getByLabelText('Note'), 'Dizzy on standing.');
    await systemBack();
    expect(await screen.findByRole('dialog', { name: 'Discard this note?' })).toBeInTheDocument();
    await waitFor(() => expect(window.location.pathname).toBe('/form'));
    expect(screen.getByTestId('location')).toHaveTextContent('/form');
    expect(screen.getByLabelText('Note')).toHaveValue('Dizzy on standing.');
    await userEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Note')).toHaveValue('Dizzy on standing.');
    // a second back asks again (no trap: Discard always leaves)
    await systemBack();
    expect(await screen.findByRole('dialog', { name: 'Discard this note?' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/summary'));
    expect(window.location.pathname).toBe('/summary');
    expect(screen.getByRole('button', { name: 'Write note' })).toBeInTheDocument();
  });

  it('nothing typed: system back leaves at once (0 extra taps)', async () => {
    renderBrowserApp();
    await userEvent.click(screen.getByRole('button', { name: 'Write note' }));
    await systemBack();
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/summary'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('Cancel -> Discard (no system back pending) runs the screen navigation, not a history back', async () => {
    renderBrowserApp();
    await userEvent.click(screen.getByRole('button', { name: 'Write note' }));
    await userEvent.type(screen.getByLabelText('Note'), 'x');
    await systemBack();
    await userEvent.click(await screen.findByRole('button', { name: 'Keep editing' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/list');
  });

  it('under single-spa: a real Back fires single-spa:before-routing-event; the guard calls cancelNavigation and asks', async () => {
    // single-spa's start() wraps history.pushState on the instance; that is how the guard knows it is in charge
    const original = window.history.pushState;
    window.history.pushState = function (...args: Parameters<History['pushState']>) {
      return original.apply(window.history, args);
    };
    try {
      renderBrowserApp();
      await userEvent.click(screen.getByRole('button', { name: 'Write note' }));
      await userEvent.type(screen.getByLabelText('Note'), 'Dizzy on standing.');
      const fire = (detail: Record<string, unknown>) =>
        act(async () => {
          window.dispatchEvent(new CustomEvent('single-spa:before-routing-event', { detail }));
          await new Promise((r) => setTimeout(r, 30));
        });
      const origin = window.location.origin;
      // an in-app push (single-spa marks its synthetic popstate) is not cancelled
      const pushSpy = jest.fn();
      const synthetic = Object.assign(new PopStateEvent('popstate', { state: { idx: 2 } }), { singleSpa: true });
      await fire({ oldUrl: `${origin}/form`, newUrl: `${origin}/list`, originalEvent: synthetic, cancelNavigation: pushSpy });
      expect(pushSpy).not.toHaveBeenCalled();
      // the browser / gesture Back is cancelled before react-router hears it, and the sheet opens
      const cancelNavigation = jest.fn();
      const pop = new PopStateEvent('popstate', { state: { idx: 0 } });
      await fire({ oldUrl: `${origin}/form`, newUrl: `${origin}/summary`, originalEvent: pop, cancelNavigation });
      expect(cancelNavigation).toHaveBeenCalledWith(true);
      // no popstate follows here (jsdom), so the guard's own 1000 ms fallback opens the sheet: wait longer than that
      expect(await screen.findByRole('dialog', { name: 'Discard this note?' }, { timeout: 3000 })).toBeInTheDocument();
      expect(screen.getByLabelText('Note')).toHaveValue('Dizzy on standing.');
      expect(screen.getByTestId('location')).toHaveTextContent('/form');
    } finally {
      delete (window.history as unknown as { pushState?: unknown }).pushState;
    }
  });

  it('note compose screen: system back with typed text shows "Discard this note?" and keeps the text', async () => {
    window.history.replaceState(null, '', `/patient/${P1}/summary`);
    const visit = ok({ uuid: 'v1', type: 'OPD visit', started: '2026-12-03T08:00:00Z' });
    function Go() {
      const navigate = useNavigate();
      return (
        <button type="button" onClick={() => navigate(`/patient/${P1}/notes/new`)}>
          Write note
        </button>
      );
    }
    render(
      <BrowserRouter>
        <Routes>
          <Route path="patient/:p/summary" element={<Go />} />
          <Route
            path="patient/:p/notes/new"
            element={<NoteComposeView patientUuid={P1} patient={adult} visit={visit} allergies={ok([])} chartBasePath="" online onSave={jest.fn()} />}
          />
          <Route path="patient/:p/notes" element={<p>Notes list</p>} />
        </Routes>
        <Probe />
      </BrowserRouter>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Write note' }));
    await userEvent.type(await screen.findByLabelText('Note'), 'Dizzy on standing.');
    await systemBack();
    expect(await screen.findByRole('dialog', { name: 'Discard this note?' })).toBeInTheDocument();
    expect(screen.getByLabelText('Note')).toHaveValue('Dizzy on standing.');
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(`/patient/${P1}/summary`));
  });
});

// ---------------- BUG-0069: fallback inside the shell ----------------

describe('BUG-0069 loading and "not on this phone yet" keep the app shell', () => {
  beforeEach(() => {
    (usePatient as jest.Mock).mockImplementation((id?: string) => ({
      patient: id === P1 ? { id: P1, ...adult } : undefined,
      isLoading: false,
      error: null,
    }));
  });

  it('route titles come from the screens’ own words', () => {
    const t = (_k: string, d: string) => d;
    expect(routeTitle(`/patient/${P1}/programs`, t)).toBe('Programs');
    // BUG-0171: neutral while loading (the note's own title follows the persona's note type)
    expect(routeTitle(`/patient/${P1}/notes/new`, t)).toBe('New note');
    expect(routeTitle(`/patient/${P1}/forms/f1`, t)).toBe('Clinical forms');
    expect(routeTitle(`/patient/${P1}/unknown`, t)).toBe('Patient');
    expect(routeTitle('/queue', t)).toBe('Queue');
    expect(routeTitle('/design/x', t)).toBe('Loading…');
  });

  it('chart screen offline: app bar with title + back, patient banner, patient tab bar, the message with Try again / Back', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const Screen = lazyScreen<object>(() => Promise.reject(new Error('Loading chunk 77 failed.')));
    render(
      swr(
        <MemoryRouter initialEntries={[`/patient/${P1}/programs`]}>
          <ScreenBoundary resetKey="k" frame={(c) => <ScreenFallbackShell>{c}</ScreenFallbackShell>}>
            <React.Suspense
              fallback={
                <ScreenFallbackShell>
                  <ScreenLoading />
                </ScreenFallbackShell>
              }
            >
              <Screen />
            </React.Suspense>
          </ScreenBoundary>
        </MemoryRouter>,
      ),
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("This screen isn't on this phone yet. Connect to the internet, then tap Try again.");
    expect(screen.getByRole('heading', { level: 1, name: 'Programs' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back to summary' })).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Patient navigation' });
    expect(within(nav).getByRole('link', { name: 'Summary' })).toBeInTheDocument();
    expect(screen.getByText('Asha Example')).toBeInTheDocument();
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(within(alert).getByRole('button', { name: 'Back' })).toBeInTheDocument();
    (console.error as jest.Mock).mockRestore();
  });

  it('loading skeleton shows inside the shell too; app screens get the app tab bar, sign-in gets none', async () => {
    const never = lazyScreen<object>(() => new Promise(() => undefined));
    const Never = never;
    const { unmount } = render(
      swr(
        <MemoryRouter initialEntries={['/queue']}>
          <React.Suspense
            fallback={
              <ScreenFallbackShell>
                <ScreenLoading />
              </ScreenFallbackShell>
            }
          >
            <Never />
          </React.Suspense>
        </MemoryRouter>,
      ),
    );
    expect(await screen.findByTestId('screen-loading')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Queue' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeInTheDocument();
    unmount();
    render(
      <MemoryRouter initialEntries={['/login']}>
        <ScreenFallbackShell>
          <ScreenLoading />
        </ScreenFallbackShell>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('screen-loading')).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();
  });
});

// ---------------- BUG-0070: guardian wording ----------------

describe('BUG-0070 a child with no parent / guardian linked', () => {
  it('visible line: "No parent or guardian linked. · Link"; spoken: the full sentence; tap goes to Family', async () => {
    fetchMock.mockResolvedValue({ data: { results: [] } });
    const onLink = jest.fn();
    render(swr(<GuardianHeaderLine patientUuid={P1} birthDate="2025-10-08" onOpenPerson={jest.fn()} onLink={onLink} />));
    const line = await screen.findByTestId('header-guardian');
    expect(line).toHaveTextContent('Parent/guardian');
    expect(line).toHaveTextContent('No parent or guardian linked. · Link');
    expect(line).not.toHaveTextContent('None linked');
    await userEvent.click(screen.getByRole('button', { name: 'No parent or guardian linked. Go to Family to link one.' }));
    expect(onLink).toHaveBeenCalled();
  });
});

// ---------------- BUG-0071: lang on the Hindi lines ----------------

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

describe('BUG-0071 "For the patient" in Hindi marks its patient lines lang="hi" (WCAG 3.1.2)', () => {
  it('instruction, total and allergy line carry the patient language; clinician words do not', async () => {
    fetchMock.mockImplementation((url: string) =>
      Promise.resolve({
        data: url.includes('/order?')
          ? { results: [pcmOrder] }
          : url.includes('allergyStatus')
            ? { allergyStatus: 'Unknown' }
            : url.includes('AllergyIntolerance')
              ? { entry: [] }
              : { results: [] },
      }),
    );
    render(swr(<PatientInstructionsSheet open onClose={jest.fn()} patientUuid={P1} patient={adult} />));
    const en = await screen.findByText('Take 1 and a half tablets (750 mg) by mouth, 3 times a day, for 5 days.');
    expect(en).toHaveAttribute('lang', 'en');
    await userEvent.click(screen.getByRole('radio', { name: 'हिन्दी' }));
    const hi = await screen.findByText('डेढ़ गोली (750 mg) मुँह से लें, दिन में 3 बार, 5 दिन तक।');
    expect(hi).toHaveAttribute('lang', 'hi');
    expect(screen.getByTestId('rx-allergy-line')).toHaveAttribute('lang', 'hi');
    const sheet = screen.getByTestId('patient-instructions');
    expect(sheet.querySelectorAll('[lang="hi"]').length).toBeGreaterThanOrEqual(3);
    // the clinician-only intro and the draft reminder stay in the app language
    expect(screen.getByText(/Plain words for the patient/).closest('[lang="hi"]')).toBeNull();
    expect(screen.getByRole('note').closest('[lang="hi"]')).toBeNull();
  });
});

// ---------------- BUG-0074: the language option and the Hindi Total unit ----------------

describe('BUG-0074 "हिन्दी" option is marked lang="hi"; the Hindi Total line uses Hindi unit words (draft)', () => {
  it('the picker option names Hindi in Hindi and carries lang="hi"; English does not', async () => {
    fetchMock.mockResolvedValue({ data: { results: [] } });
    render(swr(<PatientInstructionsSheet open onClose={jest.fn()} patientUuid={P1} patient={adult} />));
    const hiOption = await screen.findByRole('radio', { name: 'हिन्दी' });
    expect(hiOption).toHaveAttribute('lang', 'hi');
    expect(screen.getByRole('radio', { name: 'English' })).not.toHaveAttribute('lang');
  });

  it('Hindi unit words: one / many, known pack units; unknown units keep the stored word', () => {
    expect(hindiQuantity(30, 'Tablet')).toBe('30 गोलियाँ');
    expect(hindiQuantity(1, 'Tablet')).toBe('1 गोली');
    expect(hindiQuantity(30, 'Boxes')).toBe('30 डिब्बे');
    expect(hindiQuantity(1, 'Box')).toBe('1 डिब्बा');
    expect(hindiQuantity(2, 'Bottles')).toBe('2 बोतलें');
    expect(hindiQuantity(10, 'Capsule(s)')).toBe('10 कैप्सूल');
    expect(hindiQuantity(3, 'Strip')).toBe('3 पत्ते');
    expect(hindiQuantity(5, 'Lozenge')).toBe('5 lozenge');
  });

  it('toRxLines in Hindi: "कुल" line says "15 गोलियाँ"; English unchanged', () => {
    expect(toRxLines([pcmOrder] as never, 'hi')[0].total).toBe('15 गोलियाँ');
    expect(toRxLines([pcmOrder] as never)[0].total).toBe('15 tablets');
    expect(toRxLines([{ ...pcmOrder, quantity: 30, quantityUnits: { display: 'Box' } }] as never, 'hi')[0]).toMatchObject({
      total: '30 डिब्बे',
      totalInPacks: true,
    });
  });
});
