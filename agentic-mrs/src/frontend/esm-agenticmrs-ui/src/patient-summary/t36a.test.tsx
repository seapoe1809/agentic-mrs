/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { openmrsFetch, useConfig } from '@openmrs/esm-framework';
import { renderInApp } from '../test-utils/render';
import { PATIENT_UUID, fakePatient, testConfig, tracked } from '../test-utils/fixtures';
import { failed, ok } from '../design-gallery/fixtures';
import type { ObservationItem, VitalsSummary } from '../resources/patient-summary.resource';
import type { Episode } from '../resources/episodes.resource';
import LatestLabsSection, { MAX_LATEST_LABS, pickLatestLabs, relativeDay } from './latest-labs-section.component';
import EpisodesSection, { countEncounters } from './episodes-section.component';
import VitalsSection from './vitals-section.component';
import { LatestVitals } from '../chart/vitals-latest.component';
import { ageInWords, isStale } from './stale';
import { summaryNotePreview } from './notes-timeline-section.component';
import { EmptyNote, Section } from '../components/section.component';
import PatientHeader from '../screens/patient-header.component';
import { AlertBadge } from '../components/alert.component';
import { CarePlanSectionView } from './care-plan-section.component';

// TASK-0036 Lane A (summary, header, vitals display, navigation). Synthetic data only.
const fetchMock = openmrsFetch as jest.Mock;
const t = (_k: string, d: string, o?: Record<string, unknown>) => d.replace(/\{\{(\w+)\}\}/g, (_, k) => String(o?.[k] ?? ''));
const NOW = new Date('2026-12-07T12:00:00Z');
const CRIT = ['HH', 'LL', 'AA'];

beforeEach(() => {
  fetchMock.mockReset();
  (useConfig as jest.Mock).mockReturnValue(testConfig());
});

const obs = (id: string, name: string, value: string, effective: string, code?: string, unit?: string): ObservationItem => ({
  id,
  name,
  value,
  unit,
  effective,
  interpretationCode: code,
});
const isolated = (ui: React.ReactElement) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>;

describe('#4 Latest labs', () => {
  const items = [
    obs('1', 'Sodium', '140', '2026-12-06T05:55:00Z', 'N', 'mmol/L'),
    obs('2', 'Haemoglobin', '9.1', '2026-12-06T05:55:00Z', 'L', 'g/dL'),
    obs('3', 'Potassium', '6.9', '2026-12-06T05:55:00Z', 'HH', 'mmol/L'),
    obs('4', 'Glucose', '5.1', '2026-12-06T06:10:00Z'),
    obs('5', 'Urea', '4', '2026-12-06T05:55:00Z'),
    obs('6', 'Creatinine', '80', '2026-12-06T05:55:00Z'),
    obs('7', 'CBC panel', '', '2026-12-06T05:55:00Z'), // panel: no value, skipped
    obs('8', 'HbA1c', '8.1', '2026-11-01T05:55:00Z', 'H'), // older day: not shown
  ];
  it('newest day only, flagged first (critical, then abnormal), at most 5, panels without a value skipped', () => {
    const r = pickLatestLabs(items, CRIT);
    expect(r.day).toBe('2026-12-06');
    expect(r.total).toBe(6);
    expect(r.items).toHaveLength(MAX_LATEST_LABS);
    expect(r.items.map((o) => o.name).slice(0, 3)).toEqual(['Potassium', 'Haemoglobin', 'Glucose']);
    expect(r.items.map((o) => o.name)).not.toContain('HbA1c');
    expect(r.items.map((o) => o.name)).not.toContain('CBC panel');
    expect(pickLatestLabs([], CRIT)).toEqual({ items: [], total: 0 });
  });

  it('relative day words', () => {
    expect(relativeDay('2026-12-07', t, NOW)).toBe('Today');
    expect(relativeDay('2026-12-06', t, NOW)).toBe('Yesterday');
    expect(relativeDay('2026-11-02', t, NOW)).toBe('2 Nov');
    expect(relativeDay('2025-11-02', t, NOW)).toBe('2 Nov 2025');
  });

  const bundle = (xs: Array<{ id: string; name: string; value?: number; code?: string; when: string }>) => ({
    data: {
      resourceType: 'Bundle',
      entry: xs.map((x) => ({
        resource: {
          resourceType: 'Observation',
          id: x.id,
          code: { text: x.name, coding: [{ code: `c-${x.id}` }] },
          ...(x.value !== undefined ? { valueQuantity: { value: x.value, unit: 'mmol/L' } } : {}),
          ...(x.code ? { interpretation: [{ coding: [{ code: x.code }] }] } : {}),
          effectiveDateTime: x.when,
        },
      })),
    },
  });

  it('shows the newest day with flag words, "All results" in the head, rows open Results; same request as the safety strip', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(bundle([{ id: 'k', name: 'Potassium', value: 6.9, code: 'HH', when: '2026-12-06T05:55:00Z' }, { id: 'n', name: 'Sodium', value: 140, code: 'N', when: '2026-12-06T05:55:00Z' }])));
    const onAll = jest.fn();
    render(isolated(<LatestLabsSection patientUuid={PATIENT_UUID} criticalCodes={CRIT} lookback={50} onAll={onAll} now={NOW} />));
    const region = await screen.findByRole('region', { name: 'Latest labs' });
    await within(region).findByText('Potassium');
    expect(region).toHaveTextContent('Yesterday');
    expect(within(region).getByText('Critical high')).toBeInTheDocument();
    expect(within(region).queryByText('Normal')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe(`/ws/fhir2/R4/Observation?patient=${PATIENT_UUID}&category=laboratory&_sort=-date&_count=50&_summary=data`);
    await userEvent.click(within(region).getByRole('button', { name: 'All results' }));
    await userEvent.click(within(region).getByRole('button', { name: /^Potassium, 6.9 millimoles per litre, Critical high/ }));
    expect(onAll).toHaveBeenCalledTimes(2);
  });

  it('empty: one grey line and "Order" (order a lab) in the head; no alert box', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(bundle([])));
    const onOrderLab = jest.fn();
    render(isolated(<LatestLabsSection patientUuid={PATIENT_UUID} criticalCodes={CRIT} lookback={50} onAll={jest.fn()} onOrderLab={onOrderLab} />));
    expect(await screen.findByText('No lab results yet.')).toBeInTheDocument();
    expect(document.querySelector('[data-level="neutral"]')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Order a lab' }));
    expect(onOrderLab).toHaveBeenCalled();
  });
});

describe('#5 stale vitals', () => {
  it('isStale and ageInWords', () => {
    expect(isStale('2026-12-07T09:00:00Z', 24, NOW)).toBe(false);
    expect(isStale('2026-12-05T09:00:00Z', 24, NOW)).toBe(true);
    expect(isStale(undefined, 24, NOW)).toBe(false);
    expect(ageInWords('2026-01-13T04:40:00Z', t, NOW)).toBe('10 months ago');
    expect(ageInWords('2025-12-01T04:40:00Z', t, NOW)).toBe('1 year ago');
    expect(ageInWords('2026-12-04T12:00:00Z', t, NOW)).toBe('3 days ago');
    expect(ageInWords('2026-12-07T09:00:00Z', t, NOW)).toBe('3 hours ago');
    expect(ageInWords('2026-12-07T11:59:30Z', t, NOW)).toBe('Just now');
  });

  const vitals = (when: string): VitalsSummary => ({
    latest: { pulse: { id: 'p', name: 'Pulse', value: '72', unit: '/min', effective: when } },
    history: { pulse: [70, 71, 72] },
    lastRecorded: when,
  });

  it('summary: old = age + date in the head, "Old" badge, Record in the head, muted trend lines', async () => {
    const onRecord = jest.fn();
    render(<VitalsSection result={tracked({ data: vitals('2026-01-13T04:40:00Z') })} criticalCodes={CRIT} staleHours={24} unitLabels={{}} onRecord={onRecord} now={NOW} />);
    const region = screen.getByRole('region', { name: 'Latest vitals' });
    expect(region).toHaveTextContent('10 months ago');
    expect(screen.getByTestId('vitals-stale')).toHaveTextContent('Old');
    expect(screen.getByTestId('vitals-stale').querySelector('[data-level="warning"]')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Record vitals' }));
    expect(onRecord).toHaveBeenCalled();
    expect(region.querySelector('.staleTiles')).toBeInTheDocument();
  });

  it('summary: today = no Old badge, no Record button', () => {
    render(<VitalsSection result={tracked({ data: vitals('2026-12-07T08:00:00Z') })} criticalCodes={CRIT} staleHours={24} unitLabels={{}} onRecord={jest.fn()} now={NOW} />);
    expect(screen.queryByTestId('vitals-stale')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Record vitals' })).not.toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Latest vitals' })).toHaveTextContent('Today 08:00');
  });

  it('summary: none recorded = grey line + Record in the head', () => {
    render(<VitalsSection result={tracked({ data: { latest: {}, history: {} } })} criticalCodes={CRIT} staleHours={24} unitLabels={{}} onRecord={jest.fn()} now={NOW} />);
    expect(screen.getByText('No vitals recorded for this patient yet.').tagName).toBe('P');
    expect(screen.getByRole('button', { name: 'Record vitals' })).toBeInTheDocument();
  });

  it('Vitals screen latest card: Old badge + age in words; today: none', () => {
    const { unmount } = render(<LatestVitals latest={tracked({ data: vitals('2026-01-13T04:40:00Z') })} criticalCodes={CRIT} unitLabels={{}} staleHours={24} now={NOW} />);
    expect(screen.getByTestId('vitals-stale')).toHaveTextContent('OldRecorded 10 months ago. Not today’s values.');
    unmount();
    render(<LatestVitals latest={tracked({ data: vitals('2026-12-07T08:00:00Z') })} criticalCodes={CRIT} unitLabels={{}} staleHours={24} now={NOW} />);
    expect(screen.queryByTestId('vitals-stale')).not.toBeInTheDocument();
  });
});

describe('#9 one section pattern', () => {
  it('Section: one trailing action in the head; EmptyNote is a plain line (no alert)', async () => {
    const onAdd = jest.fn();
    render(
      <Section
        id="amrs-x"
        title="Things"
        count={2}
        action={
          <button type="button" onClick={onAdd}>
            Add
          </button>
        }
      >
        <EmptyNote>Nothing yet.</EmptyNote>
      </Section>,
    );
    const head = screen.getByRole('heading', { name: 'Things (2)' }).parentElement!;
    expect(within(head).getByRole('button', { name: 'Add' })).toBeInTheDocument();
    expect(screen.getByText('Nothing yet.').closest('[data-level]')).toBeNull();
  });

  it('Care team is its own section; Care plan keeps plans, orders, visits', () => {
    const props = {
      carePlans: ok([]),
      orders: ok([]),
      appointments: ok([]),
      careTeam: ok({ pcp: { uuid: 'r', person: { uuid: 'd', name: 'Dr Primary' } }, proxy: null, specialists: [] }),
      seen: ok([]),
      shown: 3,
      online: true,
      onSeeOrders: jest.fn(),
      onSeeVisits: jest.fn(),
    };
    renderInApp(
      <>
        <CarePlanSectionView {...props} part="plan" />
        <CarePlanSectionView {...props} part="team" />
      </>,
    );
    const plan = screen.getByRole('region', { name: 'Care plan' });
    const team = screen.getByRole('region', { name: 'Care team' });
    expect(within(plan).queryByRole('group', { name: 'Primary care provider' })).not.toBeInTheDocument();
    expect(within(plan).getByRole('group', { name: 'Upcoming orders' })).toBeInTheDocument();
    expect(within(team).getByRole('group', { name: 'Primary care provider' })).toHaveTextContent('Dr Primary');
    expect(within(team).queryByRole('group', { name: 'Upcoming orders' })).not.toBeInTheDocument();
  });
});

describe('#12 Episodes section', () => {
  const eps: Array<Episode> = [
    { uuid: 'e1', title: 'Chest pain work-up', start: '2026-12-01', open: true },
    { uuid: 'e2', title: 'Diabetes review', start: '2026-10-01', end: '2026-10-20', open: false },
  ];
  const groups = [
    {
      episode: eps[0],
      items: [
        { uuid: 'x1', datetime: '2026-12-02T10:00:00Z', type: 'Visit Note' },
        { uuid: 'x2', datetime: '2026-12-02T10:00:00Z', type: 'Lab Results' },
        { uuid: 'x3', datetime: '2026-12-03T10:00:00Z', type: 'Lab Results' },
      ],
    },
  ];

  it('counts notes and tests by encounter type', () => {
    expect(countEncounters(groups[0].items)).toEqual({ notes: 1, tests: 2, other: 0 });
  });

  it('open first with what is in it, past behind "1 past episode"; tap opens; Manage when one is open', async () => {
    const onOpen = jest.fn();
    const onManage = jest.fn();
    render(<EpisodesSection episodes={ok(eps)} groups={groups} onOpen={onOpen} onManage={onManage} onStart={jest.fn()} />);
    const region = screen.getByRole('region', { name: 'Episodes of care (2)' });
    expect(region).toHaveTextContent('Chest pain work-up');
    expect(region).toHaveTextContent('Since 1 Dec 2026 · 1 note · 2 tests');
    expect(region).not.toHaveTextContent('Diabetes review');
    await userEvent.click(screen.getByRole('button', { name: '1 past episode' }));
    expect(region).toHaveTextContent('Diabetes review');
    expect(region).toHaveTextContent('1 Oct 2026 to 20 Oct 2026');
    await userEvent.click(screen.getByRole('button', { name: /^Chest pain work-up, Open/ }));
    expect(onOpen).toHaveBeenCalledWith(eps[0]);
    expect(screen.queryByRole('button', { name: 'Start episode of care' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Manage episode of care' }));
    expect(onManage).toHaveBeenCalled();
  });

  it('none open: Start in the head; none at all: grey line; error has retry', () => {
    const { unmount } = render(<EpisodesSection episodes={ok([])} onOpen={jest.fn()} onStart={jest.fn()} />);
    expect(screen.getByText('No episodes of care.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start episode of care' })).toBeInTheDocument();
    unmount();
    render(<EpisodesSection episodes={failed()} onOpen={jest.fn()} />);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

describe('#17 note preview: Assessment and Plan first', () => {
  it('inline "Assessment:" / "Plan:" lines', () => {
    const text = 'Subjective: cough 3 days\nObjective: Vitals (today): BP 120/80, HR 80\nAssessment: viral URTI\nPlan: fluids, review in 3 days';
    expect(summaryNotePreview(text).preview).toBe('Assessment: viral URTI · Plan: fluids, review in 3 days');
  });
  it('structured note (headings on their own lines)', () => {
    const text = 'Subjective:\ncough\n\nAssessment:\nasthma flare\n\nPlan:\nsalbutamol';
    expect(summaryNotePreview(text).preview).toBe('Assessment: asthma flare · Plan: salbutamol');
  });
  it('heading after a sentence end in a one-line note', () => {
    expect(summaryNotePreview('Demo note: follow-up. Feels well. Plan: continue current care. [tag]').preview).toBe('Plan: continue current care. [tag]');
    expect(summaryNotePreview('Seen. Assessment: stable. Plan: review in 4 weeks').preview).toBe('Assessment: stable. · Plan: review in 4 weeks');
  });
  it('no assessment or plan: start of the text', () => {
    expect(summaryNotePreview('Patient seen, well.').preview).toBe('Patient seen, well.');
  });
});

describe('#1 / #14 patient header variants', () => {
  it('full (summary): name is the h2, actions in one row under the identity', () => {
    renderInApp(
      <PatientHeader patientUuid={PATIENT_UUID} patient={fakePatient} visit={{ type: 'OPD visit', started: '2026-12-07T09:00:00Z' }} onAvatar={jest.fn()} visitAction={<button type="button">End visit</button>} />,
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Asha Example' })).toBeInTheDocument();
    expect(screen.getByText(/OPD visit · started/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'End visit' }).parentElement).toHaveClass('fullActions');
    expect(screen.queryByTestId('patient-banner-compact')).not.toBeInTheDocument();
  });

  it('compact (sub-screens, default): one line, name + "sex · age · ID", the whole line opens the summary; the screen\'s own allergy chip is kept', () => {
    renderInApp(
      <PatientHeader patientUuid={PATIENT_UUID} patient={fakePatient} visit={{ type: 'OPD visit' }}>
        <AlertBadge level="critical">Allergies: Penicillin</AlertBadge>
      </PatientHeader>,
    );
    const banner = screen.getByTestId('patient-banner-compact');
    const link = within(banner).getByRole('link', { name: /Asha Example, .*TEST-000123\. Open patient summary/ });
    expect(link.getAttribute('href')).toMatch(new RegExp(`agenticmrs/patient/${PATIENT_UUID}/summary$`));
    expect(banner).toHaveTextContent('Allergies: Penicillin');
    expect(banner).not.toHaveTextContent('OPD visit');
    expect(fetchMock).not.toHaveBeenCalled(); // the screen passed its chip: no allergy request from the banner
  });

  it('compact without a chip from the screen: the banner shows severe allergies by name itself', async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve({
        data: {
          resourceType: 'Bundle',
          entry: [
            { resource: { resourceType: 'AllergyIntolerance', id: 'a1', code: { text: 'Penicillin' }, reaction: [{ severity: 'severe', manifestation: [{ text: 'Anaphylaxis' }] }] } },
            { resource: { resourceType: 'AllergyIntolerance', id: 'a2', code: { text: 'Dust' }, reaction: [{ severity: 'mild' }] } },
          ],
        },
      }),
    );
    renderInApp(isolated(<PatientHeader patientUuid={PATIENT_UUID} patient={fakePatient} />));
    const banner = screen.getByTestId('patient-banner-compact');
    await waitFor(() => expect(banner).toHaveTextContent('Allergies: Penicillin'));
    expect(banner).not.toHaveTextContent('Dust');
    expect(banner.querySelector('[data-level="critical"]')).toBeInTheDocument();
  });
});
