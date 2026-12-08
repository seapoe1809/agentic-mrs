/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React, { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { openmrsFetch, useConfig } from '@openmrs/esm-framework';
import { EpisodeBadge, EpisodeSheet } from './patient-summary/episode-sheet.component';
import { AddCarePlanSheet, CarePlanSectionView, CompletePlanSheet, todayIso } from './patient-summary/care-plan-section.component';
import {
  type CarePlan,
  type Episode,
  EnrollmentConflictError,
  addCarePlanChecked,
  mapCarePlans,
  mapEpisodes,
  startEpisodeChecked,
} from './resources/episodes.resource';
import { conceptFor, numberQuestions, rangeProblems, useFormRangeGuard } from './chart/form-range-guard';
import { NewMetricSheet } from './chart/custom-metric-sheet.component';
import { MetricNameTakenError, findConceptNamed } from './resources/vitals-sections.resource';
import { Sheet } from './kit/overlays.component';
import LocationPicker from './components/location-picker.component';
import { decodeEntities, formatDisplayDate } from './utils/format';
import { noEscapeT } from './utils/i18n';
import { decodeServerText } from './utils/server-text';
import { isOpenEnrollmentExists, serverMessage } from './utils/errors';
import { uploadAttachment } from './resources/attachments.resource';
import { ok } from './design-gallery/fixtures';
import { renderInApp } from './test-utils/render';
import { PATIENT_UUID, testConfig } from './test-utils/fixtures';

// Regression tests for BUG-0016..0025 (ui-tester round of 2026-12-06). Synthetic data only.
const fetchMock = openmrsFetch as jest.Mock;
beforeEach(() => {
  fetchMock.mockReset();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
});
const settle = () => new Promise((r) => setTimeout(r, 60));
const writes = () => fetchMock.mock.calls.filter(([, o]) => o?.method && o.method !== 'GET');
const cfg = { episodeProgramUuid: 'prog-ep', episodeTitleAttributeTypeUuid: 'at-title', carePlanProgramUuids: ['prog-onc', 'prog-gen'], carePlanDescriptionAttributeTypeUuid: 'at-desc' };
const enrollment = (uuid: string, program: string, start: string, end?: string, title?: string) => ({
  uuid,
  program: { uuid: program, name: program === 'prog-onc' ? 'Oncology care plan' : program },
  dateEnrolled: `${start}T00:00:00.000+0000`,
  dateCompleted: end ? `${end}T00:00:00.000+0000` : null,
  attributes: title ? [{ attributeType: { uuid: 'at-title' }, value: title }] : [],
});
const ep = (uuid: string, start: string, end?: string, title?: string): Episode => ({ uuid, start, end, open: !end, title });
/** An openmrsFetch REST error as the server's H12 guard sends it. */
const openExists400 = () =>
  Object.assign(new Error('400'), {
    response: { status: 400 },
    responseBody: {
      error: {
        message: '[Invalid Submission : This patient already has an open Episode of care.]',
        code: 'webservices.rest.error.invalid.submission',
        globalErrors: [{ code: 'agenticmrsepisodes.error.openEnrollmentExists', message: 'This patient already has an open Episode of care. End or complete it before starting a new one.' }],
      },
    },
  });

describe('BUG-0017: one open episode — re-check before the write; every open episode shown', () => {
  it('stale sheet: an episode opened elsewhere since the sheet opened -> refused, NOTHING written', async () => {
    fetchMock.mockResolvedValueOnce({ data: { results: [enrollment('other', 'prog-ep', '2026-12-05')] } });
    await expect(startEpisodeChecked({ patientUuid: PATIENT_UUID, cfg, date: '2026-12-06', title: 'Test' })).rejects.toBeInstanceOf(EnrollmentConflictError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain(`/programenrollment?patient=${PATIENT_UUID}`);
    expect(writes()).toEqual([]);
  });

  it('no open episode on the server -> one POST; replacing the one the user saw -> end it, then start', async () => {
    fetchMock.mockResolvedValueOnce({ data: { results: [enrollment('old', 'prog-ep', '2026-01-01', '2026-02-01')] } }).mockResolvedValueOnce({ data: { uuid: 'new' } });
    await startEpisodeChecked({ patientUuid: PATIENT_UUID, cfg, date: '2026-12-06' });
    expect(writes().map((c) => c[0])).toEqual(['/ws/rest/v1/programenrollment']);

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce({ data: { results: [enrollment('cur', 'prog-ep', '2026-11-01')] } }).mockResolvedValue({ data: { uuid: 'x' } });
    await startEpisodeChecked({ patientUuid: PATIENT_UUID, cfg, date: '2026-12-06', replacing: ep('cur', '2026-11-01') });
    expect(writes().map((c) => [c[0], c[1].body.dateCompleted ?? c[1].body.program])).toEqual([
      ['/ws/rest/v1/programenrollment/cur', '2026-12-06'],
      ['/ws/rest/v1/programenrollment', 'prog-ep'],
    ]);
  });

  it('replacing one, but a second one is open on the server -> refused before ending anything', async () => {
    fetchMock.mockResolvedValueOnce({ data: { results: [enrollment('cur', 'prog-ep', '2026-11-01'), enrollment('b', 'prog-ep', '2026-12-05')] } });
    await expect(startEpisodeChecked({ patientUuid: PATIENT_UUID, cfg, date: '2026-12-06', replacing: ep('cur', '2026-11-01') })).rejects.toBeInstanceOf(EnrollmentConflictError);
    expect(writes()).toEqual([]);
  });

  it('two open episodes: both shown, each with its own End; a warning; no "Start a new episode"', async () => {
    const a = ep('a', '2026-12-01', undefined, 'Test chest pain');
    const b = ep('b', '2026-11-20', undefined, 'Test pregnancy');
    const onEnd = jest.fn(() => Promise.resolve());
    render(<EpisodeSheet open onClose={jest.fn()} episodes={ok([a, b])} online canStart canEnd onStart={jest.fn()} onChangeStart={jest.fn()} onEnd={onEnd} />);
    await settle();
    expect(screen.getByText('Test chest pain')).toBeInTheDocument();
    expect(screen.getByText('Test pregnancy')).toBeInTheDocument();
    expect(screen.getByText('2 episodes are open. Only one should be. End the ones that are finished before starting a new one.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start a new episode' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'End Test pregnancy' }));
    expect(screen.getByText('End "Test pregnancy"?')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'End episode' }));
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledWith(b, todayIso());
  });

  it('header: one badge per open episode', () => {
    render(
      <>
        {[ep('a', '2026-12-01', undefined, 'Test A'), ep('b', '2026-11-20', undefined, 'Test B')].map((e) => (
          <EpisodeBadge key={e.uuid} episode={e} />
        ))}
      </>,
    );
    expect(screen.getByText(/Episode: Test A/)).toBeInTheDocument();
    expect(screen.getByText(/Episode: Test B/)).toBeInTheDocument();
  });

  it('conflict (ours or the server guard 400 openEnrollmentExists) -> plain words, back to the list', async () => {
    for (const err of [new EnrollmentConflictError('episode'), openExists400()]) {
      const { unmount } = render(
        <EpisodeSheet open onClose={jest.fn()} episodes={ok([])} online canStart canEnd onStart={jest.fn(() => Promise.reject(err))} onChangeStart={jest.fn()} onEnd={jest.fn()} />,
      );
      await settle();
      await userEvent.click(screen.getByRole('button', { name: 'Start episode' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Not saved: this patient already has an open episode of care');
      unmount();
    }
  });
});

describe('BUG-0018: no second active care plan of the same type', () => {
  it('addCarePlanChecked: an active plan of that type on the server -> refused, NOTHING written; another type -> one POST', async () => {
    fetchMock.mockResolvedValueOnce({ data: { results: [enrollment('cp1', 'prog-onc', '2026-12-01')] } });
    const args = { patientUuid: PATIENT_UUID, cfg, programUuid: 'prog-onc', date: '2026-12-06', goals: [] };
    await expect(addCarePlanChecked(args)).rejects.toBeInstanceOf(EnrollmentConflictError);
    expect(writes()).toEqual([]);
    fetchMock.mockResolvedValueOnce({ data: { results: [enrollment('cp1', 'prog-onc', '2026-12-01')] } }).mockResolvedValueOnce({ data: { uuid: 'n' } });
    await addCarePlanChecked({ ...args, programUuid: 'prog-gen' });
    expect(writes()).toHaveLength(1);
  });

  const active: CarePlan = { uuid: 'cp1', programUuid: 'onc', type: 'Oncology care plan', goals: [], start: '2026-12-01', active: true };
  const types = ok([
    { uuid: 'gen', name: 'General care plan' },
    { uuid: 'onc', name: 'Oncology care plan' },
  ]);

  it('the active type is marked; choosing it shows the message and Save stays off', async () => {
    const onSave = jest.fn(() => Promise.resolve());
    render(<AddCarePlanSheet open onClose={jest.fn()} online types={types} activePlans={[active]} onSave={onSave} />);
    await settle();
    const onc = screen.getByRole('radio', { name: /Oncology care plan/ });
    expect(onc).toHaveTextContent(`Already active since ${formatDisplayDate('2026-12-01')}`);
    await userEvent.click(onc);
    expect(screen.getByRole('alert')).toHaveTextContent('This patient already has an active plan of this type.');
    expect(screen.getByRole('button', { name: 'Save care plan' })).toBeDisabled();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('a refusal at save time (fresh re-check or the server guard) -> the same message', async () => {
    for (const err of [new EnrollmentConflictError('carePlan'), openExists400()]) {
      const { unmount } = render(<AddCarePlanSheet open onClose={jest.fn()} online types={types} onSave={jest.fn(() => Promise.reject(err))} />);
      await settle();
      await userEvent.click(screen.getByRole('radio', { name: /General care plan/ }));
      await userEvent.click(screen.getByRole('button', { name: 'Save care plan' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('This patient already has an active plan of this type.');
      unmount();
    }
  });
});

describe('BUG-0019: Mark completed asks first and writes once', () => {
  const plan: CarePlan = { uuid: 'cp', programUuid: 'onc', type: 'Oncology care plan', goals: [], start: '2026-11-01', active: true };

  it('the card button only asks (no write)', async () => {
    const onCompletePlan = jest.fn();
    renderInApp(<CarePlanSectionView carePlans={ok([plan])} orders={ok([])} appointments={ok([])} seen={ok([])} shown={3} online onSeeOrders={jest.fn()} onSeeVisits={jest.fn()} onCompletePlan={onCompletePlan} />);
    await userEvent.click(screen.getByRole('button', { name: 'Mark Oncology care plan completed' }));
    expect(onCompletePlan).toHaveBeenCalledWith(plan);
    expect(writes()).toEqual([]);
  });

  it('confirm with the date; a double tap = ONE write; disabled while saving', async () => {
    let resolve: () => void = () => undefined;
    const onConfirm = jest.fn(() => new Promise<void>((r) => (resolve = r)));
    const onClose = jest.fn();
    render(<CompletePlanSheet plan={plan} onClose={onClose} online onConfirm={onConfirm} />);
    await settle();
    expect(screen.getByText(`Mark Oncology care plan completed today, ${formatDisplayDate(todayIso())}?`)).toBeInTheDocument();
    const btn = within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Mark completed' })[0];
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith(plan, todayIso());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled());
    resolve();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});

describe('BUG-0020: role buttons hidden when the 1/0 matrix says 0', () => {
  it('pcp.edit / proxy.edit / careTeam.add = 0 -> no Set/Change/Add specialist buttons', () => {
    renderInApp(
      <CarePlanSectionView
        orders={ok([])}
        appointments={ok([])}
        seen={ok([])}
        careTeam={ok({ pcp: { uuid: 'r', person: { uuid: 'd', name: 'Dr Primary' } }, proxy: null, specialists: [] })}
        shown={3}
        online
        onSeeOrders={jest.fn()}
        onSeeVisits={jest.fn()}
        onSetRole={jest.fn()}
        roleAllowed={{ pcp: false, proxy: false, specialist: false }}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Set health care proxy' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change primary care provider' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add specialist' })).not.toBeInTheDocument();
  });

  it('only the allowed one shows', () => {
    renderInApp(
      <CarePlanSectionView
        orders={ok([])}
        appointments={ok([])}
        seen={ok([])}
        careTeam={ok({ pcp: null, proxy: null, specialists: [] })}
        shown={3}
        online
        onSeeOrders={jest.fn()}
        onSeeVisits={jest.fn()}
        onSetRole={jest.fn()}
        roleAllowed={{ pcp: true, proxy: false, specialist: false }}
      />,
    );
    expect(screen.getByRole('button', { name: 'Change primary care provider' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Set health care proxy' })).not.toBeInTheDocument();
  });
});

describe('BUG-0022: no HTML entities in typed text', () => {
  it("badge shows the title as typed (i18next's escaping is off; React escapes)", () => {
    render(<EpisodeBadge episode={ep('a', '2026-12-06', undefined, "Chest pain / O'Neil & co <b>")} />);
    expect(screen.getByText(`Episode: Chest pain / O'Neil & co <b> · since ${formatDisplayDate('2026-12-06')}`)).toBeInTheDocument();
    expect(document.querySelector('b')).toBeNull(); // shown as text, never as HTML
  });

  it('server-stored &amp; &lt; &gt; are decoded once for display (episode titles, plan text, goals)', () => {
    expect(decodeEntities('O&#39;Neil &amp; co &lt;b&gt;')).toBe("O&#39;Neil & co <b>");
    expect(decodeEntities('a &amp;amp; b')).toBe('a &amp; b'); // typed "&amp;" stays "&amp;"
    const raw = {
      results: [
        enrollment('e', 'prog-ep', '2026-12-01', undefined, 'Chest pain / O&#39;Neil &amp; co'),
        { ...enrollment('p', 'prog-onc', '2026-12-01'), attributes: [{ attributeType: { uuid: 'at-desc' }, value: 'Chemo &amp; review &lt;3 weeks' }] },
      ],
    };
    // TASK-0034: decoding happens once at the fetch boundary (utils/server-text), the mappers no longer decode
    const fetched = decodeServerText(raw);
    expect(mapEpisodes(fetched, cfg)[0].title).toBe('Chest pain / O&#39;Neil & co');
    expect(mapCarePlans(fetched, cfg)[0].description).toBe('Chemo & review <3 weeks');
    // single pass: a decoded value that still looks encoded ("&amp;" typed by the user) is not decoded again
    const typed = decodeServerText({ results: [enrollment('t', 'prog-ep', '2026-12-01', undefined, 'a &amp;amp; b')] });
    expect(mapEpisodes(typed, cfg)[0].title).toBe('a &amp; b');
  });

  it('noEscapeT passes escapeValue:false in every call form', () => {
    const t = jest.fn((..._args: Array<unknown>) => 'x');
    const w = noEscapeT(t);
    w('k', 'D {{a}}', { a: '/' });
    w('k', { defaultValue: 'D', a: '&' });
    w('k', 'plain');
    expect(t.mock.calls).toEqual([
      ['k', 'D {{a}}', { a: '/', interpolation: { escapeValue: false } }],
      ['k', { defaultValue: 'D', a: '&', interpolation: { escapeValue: false } }],
      ['k', 'plain'],
    ]);
  });
});

describe('BUG-0016: number answers checked against the concept range before the engine saves', () => {
  const schema = {
    pages: [{ sections: [{ questions: [{ id: 'Ht', label: 'Height', questionOptions: { rendering: 'number', concept: '5090AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } }, { id: 'grp', questions: [{ id: 'Wt', questionOptions: { rendering: 'number', concept: 'CIEL:5089' } }] }, { id: 'txt', questionOptions: { rendering: 'text', concept: 'c' } }] }] }],
  };
  // ranges as the server sends them (synthetic numbers here; the app never has its own)
  const concepts = [
    { uuid: '5090AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', display: 'Height (cm)', hiAbsolute: 300, lowAbsolute: 10, units: 'cm' },
    { uuid: 'w-uuid', display: 'Weight (kg)', hiAbsolute: 250, lowAbsolute: 0, units: 'kg', mappings: [{ display: 'CIEL: 5089' }] },
  ];

  it('schema walk + concept by uuid or mapping + high/low', () => {
    const qs = numberQuestions(schema);
    expect(qs.map((q) => q.id)).toEqual(['Ht', 'Wt']);
    expect(conceptFor('CIEL:5089', concepts)?.uuid).toBe('w-uuid');
    expect(rangeProblems([{ id: 'Ht', raw: '99999', label: 'Taille' }, { id: 'Wt', raw: '-1' }], qs, concepts)).toEqual([
      { id: 'Ht', label: 'Taille', value: 99999, side: 'high', limit: 300, units: 'cm' },
      { id: 'Wt', label: 'Weight (kg)', value: -1, side: 'low', limit: 0, units: 'kg' },
    ]);
    expect(rangeProblems([{ id: 'Ht', raw: '170' }, { id: 'Wt', raw: '' }], qs, concepts)).toEqual([]);
  });

  function Host({ onEngineSubmit }: { onEngineSubmit: () => void }) {
    const [host, setHost] = useState<HTMLDivElement | null>(null);
    const problems = useFormRangeGuard(host, numberQuestions(schema), concepts, 'msg');
    return (
      <>
        <p id="msg">{problems.map((p) => `${p.label} ${p.side}`).join(',')}</p>
        <div ref={setHost}>
          <form
            ref={(f) => {
              if (f && !f.dataset.wired) {
                f.dataset.wired = '1';
                f.addEventListener('submit', (e) => (e.preventDefault(), onEngineSubmit()));
              }
            }}
          >
            <label htmlFor="Ht">Taille</label>
            <input id="Ht" type="number" />
            <button type="submit">Save</button>
          </form>
        </div>
      </>
    );
  }

  it('out of range: the engine submit never runs (no POST), the field is marked and focused; editing clears it', async () => {
    const onEngineSubmit = jest.fn();
    render(<Host onEngineSubmit={onEngineSubmit} />);
    const input = screen.getByLabelText('Taille');
    await userEvent.type(input, '99999');
    fireEvent.submit(input.closest('form')!);
    expect(onEngineSubmit).not.toHaveBeenCalled();
    await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'));
    expect(input).toHaveAttribute('aria-describedby', 'msg');
    expect(document.activeElement).toBe(input);
    expect(screen.getByText('Taille high')).toBeInTheDocument();
    await userEvent.clear(input);
    await userEvent.type(input, '170');
    expect(input).toHaveAttribute('aria-invalid', 'false');
    fireEvent.submit(input.closest('form')!);
    expect(onEngineSubmit).toHaveBeenCalledTimes(1);
  });
});

describe('BUG-0023: new metric name already used -> caught before the POST', () => {
  it('findConceptNamed: exact (case-insensitive) name match only', async () => {
    fetchMock.mockResolvedValueOnce({ data: { results: [{ uuid: 'w', display: 'Weight (kg)', names: [{ name: 'Poids (kg)' }, { name: 'Weight (kg)' }] }] } });
    await expect(findConceptNamed('weight (KG)')).resolves.toBe('Weight (kg)');
    expect(fetchMock.mock.calls[0][0]).toContain('/concept?q=weight%20(KG)');
    fetchMock.mockResolvedValueOnce({ data: { results: [{ uuid: 'w', display: 'Weight (kg)', names: [{ name: 'Weight (kg)' }] }] } });
    await expect(findConceptNamed('Weight')).resolves.toBeUndefined();
  });

  it('the sheet shows a field error naming the concept, not "Try again"', async () => {
    const onCreate = jest.fn(() => Promise.reject(new MetricNameTakenError('Weight (kg)', 'Weight (kg)')));
    render(<NewMetricSheet open onClose={jest.fn()} existing={[]} online onCreate={onCreate} />);
    await settle();
    await userEvent.type(screen.getByLabelText('Name'), 'Weight (kg)');
    await userEvent.type(screen.getByLabelText(/^Unit/), 'cm');
    await userEvent.click(screen.getByRole('button', { name: 'Create metric' }));
    expect(await screen.findByText('A concept called Weight (kg) already exists. Choose another name.')).toBeInTheDocument();
    expect(screen.queryByText(/Try again/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Create metric' }));
    expect(onCreate).toHaveBeenCalledTimes(1); // same name again: not sent
  });
});

describe('BUG-0024: the page container is not a scroll region while a sheet is open', () => {
  it('overflow hidden while open, restored on close', async () => {
    const c = document.createElement('div');
    c.id = 'omrs-apps-container';
    c.style.overflow = 'auto';
    document.body.appendChild(c);
    const { rerender } = render(
      <Sheet open onClose={jest.fn()} title="Add a result">
        <p>x</p>
      </Sheet>,
    );
    expect(c.style.overflow).toBe('hidden');
    rerender(
      <Sheet open={false} onClose={jest.fn()} title="Add a result">
        <p>x</p>
      </Sheet>,
    );
    expect(c.style.overflow).toBe('auto');
    c.remove();
  });
});

describe('BUG-0025: Escape closes the location list with focus on its button', () => {
  it('focus on the trigger -> Escape -> closed, focus stays on the button', async () => {
    renderInApp(<LocationPicker label="Location" value="l1" locations={ok([{ uuid: 'l1', name: 'OPD Block A' }, { uuid: 'l2', name: 'Site 2' }])} onPick={jest.fn()} />);
    const trigger = screen.getByRole('button', { name: 'Location OPD Block A' });
    await userEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(document.activeElement).toBe(trigger);
    await userEvent.keyboard('{Escape}');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(trigger);
  });
});

describe('TASK-0031 H12: server error words and attachment caption', () => {
  it('reads globalErrors[0].message before error.message; recognises openEnrollmentExists', () => {
    expect(serverMessage(openExists400())).toBe('This patient already has an open Episode of care. End or complete it before starting a new one.');
    expect(isOpenEnrollmentExists(openExists400())).toBe(true);
    expect(isOpenEnrollmentExists({ response: { status: 400 }, responseBody: { error: { message: 'other' } } })).toBe(false);
  });

  it('an upload without a caption sends a default one', async () => {
    fetchMock.mockResolvedValueOnce({ data: { uuid: 'a' } });
    const file = Object.assign(new Blob(['x'], { type: 'application/pdf' }), { name: 'scan 01.pdf' });
    await uploadAttachment({ patientUuid: PATIENT_UUID, file, caption: '  ' });
    expect((fetchMock.mock.calls[0][1].body as FormData).get('fileCaption')).toBe('scan_01.pdf');
  });
});
