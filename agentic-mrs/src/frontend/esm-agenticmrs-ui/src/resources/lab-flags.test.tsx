/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type LabRanges, flagSymbol, interpretLabValue, interpretationCode, rangeText } from './lab-flags';
import { mapLabTrend } from './lab-trend.resource';
import { mapCriticalResults } from './patient-summary.resource';
import { LabTrendView } from '../components/lab-trend.component';
import { timeChartGeometry } from '../kit/charts.component';
import { LabView, type LabViewProps } from '../screens/lab.component';
import { applyRanges, mapLabConcept, mapLabOrder } from './lab-worklist.resource';
import { ok } from '../design-gallery/fixtures';
import { renderInApp } from '../test-utils/render';

// TASK-0027 items 1, 2 and 7 (lab flag while typing, trend on tap, one critical-results rule).

const K: LabRanges = { normal: { low: 3.5, high: 5.1 }, critical: { low: 2.5, high: 6.5 }, absolute: { low: 0.5, high: 15 } };

describe('lab flag while typing (research §1)', () => {
  it('precedence impossible → critical → abnormal → normal; inclusive limits', () => {
    expect(interpretLabValue(0.4, K)).toBe('impossible-low');
    expect(interpretLabValue(15.1, K)).toBe('impossible-high');
    expect(interpretLabValue(15, K)).toBe('critical-high'); // inside absolute, beyond critical
    expect(interpretLabValue(6.5, K)).toBe('critical-high'); // = critical limit is critical (safer side)
    expect(interpretLabValue(2.5, K)).toBe('critical-low');
    expect(interpretLabValue(6.4, K)).toBe('high');
    expect(interpretLabValue(5.1, K)).toBe('normal'); // = normal limit is normal
    expect(interpretLabValue(3.4, K)).toBe('low');
    expect(interpretLabValue(4.2, K)).toBe('normal');
    expect(interpretationCode('critical-high')).toBe('HH');
    expect(interpretationCode('low')).toBe('L');
    expect(interpretationCode('impossible-high')).toBeUndefined();
  });

  it('one-sided ranges flag only that side; no range is never invented', () => {
    const creat: LabRanges = { normal: { high: 1.2 }, critical: { high: 10 }, absolute: {} };
    expect(interpretLabValue(0.01, creat)).toBe('normal'); // no low side: never "Low"
    expect(interpretLabValue(1.3, creat)).toBe('high');
    expect(interpretLabValue(10, creat)).toBe('critical-high');
    const none: LabRanges = { normal: {}, critical: {}, absolute: { low: 0 } };
    expect(interpretLabValue(99999, none)).toBe('no-range');
    expect(interpretLabValue(-1, none)).toBe('impossible-low');
    const critOnly: LabRanges = { normal: {}, critical: { low: 40 }, absolute: {} };
    expect(interpretLabValue(30, critOnly)).toBe('critical-low');
    expect(interpretLabValue(300, critOnly)).toBe('no-range');
    expect(rangeText({ high: 600 })).toBe('≤ 600');
    expect(rangeText({ low: 3.5, high: 5.1 })).toBe('3.5–5.1');
    expect(rangeText({})).toBe('');
  });

  it('word + arrow: double arrow only for critical', () => {
    expect(flagSymbol('critical-high')).toBe('↑↑');
    expect(flagSymbol('critical-low')).toBe('↓↓');
    expect(flagSymbol('high')).toBe('↑');
    expect(flagSymbol('low')).toBe('↓');
    expect(flagSymbol('normal')).toBe('');
  });
});

const potassium = applyRanges(
  mapLabConcept({ uuid: 'k', display: 'Serum potassium', datatype: { display: 'Numeric' }, units: 'mmol/L', allowDecimal: true }),
  [{ concept: 'k', lowNormal: 3.5, hiNormal: 5.1, lowCritical: 2.5, hiCritical: 6.5, lowAbsolute: 0.5, hiAbsolute: 15 }],
);
const noRange = mapLabConcept({ uuid: 'x', display: 'Vitamin X', datatype: { display: 'Numeric' }, units: 'ng/mL', allowDecimal: true });

function openSheet(def = potassium) {
  const req = mapLabOrder({
    uuid: 'o1',
    dateActivated: '2026-12-05T08:00:00.000+0000',
    fulfillerStatus: 'IN_PROGRESS',
    patient: { uuid: 'pt-1', display: 'TEST-1 - Asha Example' },
    concept: { uuid: def.uuid, display: def.name },
    encounter: { uuid: 'enc-1' },
  });
  const props: LabViewProps = {
    worklist: ok([req]),
    days: 7,
    online: true,
    can: { start: true, decline: true, enterResults: true },
    useDefinition: () => ok(def),
    onStart: jest.fn(),
    onDecline: jest.fn(),
    onSaveResults: jest.fn(() => Promise.resolve()),
    onMarkDone: jest.fn(),
  };
  renderInApp(<LabView {...props} />, '/lab');
  return props;
}

const settle = () => act(() => new Promise((r) => setTimeout(r, 400)));

describe('results sheet: flag while typing', () => {
  it('critical high shows "↑↑ Critical high", the flag is in the accessible name, and saving still works', async () => {
    const props = openSheet();
    await userEvent.click(screen.getByRole('button', { name: /^In progress/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Open Serum potassium for Asha Example' }));
    await userEvent.click(screen.getByRole('button', { name: 'Enter results' }));
    const sheet = screen.getByRole('dialog', { name: 'Results: Serum potassium' });
    await act(() => new Promise((r) => setTimeout(r, 60)));
    const input = within(sheet).getByLabelText('Serum potassium');
    await userEvent.type(input, '7.3');
    await settle();
    const flag = within(sheet).getByRole('button', { name: 'Critical high. Show Serum potassium trend' });
    expect(flag).toHaveTextContent('↑↑ Critical high');
    expect(flag).toHaveAttribute('aria-expanded', 'false');
    // high, low, normal
    await userEvent.clear(input);
    await userEvent.type(input, '5.5');
    await settle();
    expect(within(sheet).getByRole('button', { name: 'High. Show Serum potassium trend' })).toHaveTextContent('↑ High');
    await userEvent.clear(input);
    await userEvent.type(input, '2.0');
    await settle();
    expect(within(sheet).getByRole('button', { name: 'Critical low. Show Serum potassium trend' })).toHaveTextContent('↓↓ Critical low');
    await userEvent.clear(input);
    await userEvent.type(input, '4.1');
    await settle();
    expect(within(sheet).getByRole('button', { name: 'Normal. Show Serum potassium trend' })).toBeInTheDocument();
    // no call-back step (owner 2026-12-06): a critical value saves with one tap
    await userEvent.clear(input);
    await userEvent.type(input, '7.3');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Save results' }));
    expect(props.onSaveResults).toHaveBeenCalledTimes(1);
  });

  it('impossible (outside absolute) is blocked as you type, with no flag; no range says so', async () => {
    const props = openSheet();
    await userEvent.click(screen.getByRole('button', { name: /^In progress/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Open Serum potassium for Asha Example' }));
    await userEvent.click(screen.getByRole('button', { name: 'Enter results' }));
    const sheet = screen.getByRole('dialog', { name: 'Results: Serum potassium' });
    await act(() => new Promise((r) => setTimeout(r, 60)));
    await userEvent.type(within(sheet).getByLabelText('Serum potassium'), '73');
    await settle();
    expect(within(sheet).getByText('Check the value. The system accepts 0.5–15 mmol/L.')).toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: /Show Serum potassium trend/ })).not.toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Save results' }));
    expect(props.onSaveResults).not.toHaveBeenCalled();
  });

  it('a test without a reference range shows "No reference range", not a flag', async () => {
    openSheet(noRange);
    await userEvent.click(screen.getByRole('button', { name: /^In progress/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Open Vitamin X for Asha Example' }));
    await userEvent.click(screen.getByRole('button', { name: 'Enter results' }));
    const sheet = screen.getByRole('dialog', { name: 'Results: Vitamin X' });
    expect(within(sheet).getByText('No reference range')).toBeInTheDocument(); // hint before typing
    await act(() => new Promise((r) => setTimeout(r, 60)));
    await userEvent.type(within(sheet).getByLabelText('Vitamin X'), '123');
    await settle();
    expect(within(sheet).getByRole('button', { name: 'No reference range. Show Vitamin X trend' })).toBeInTheDocument();
    // TASK-0036 (ui-tester S4): said once — the badge next to Trend replaces the hint
    expect(within(sheet).getAllByText('No reference range')).toHaveLength(1);
  });
});

// ---------------- trend ----------------

const obs = (id: string, at: string, v: number, code: string, range = true) => ({
  resource: {
    id,
    code: { text: 'Serum potassium' },
    valueQuantity: { value: v, unit: 'mmol/L' },
    effectiveDateTime: at,
    interpretation: [{ coding: [{ code }] }],
    ...(range ? { referenceRange: [{ low: { value: 3.5 }, high: { value: 5.1 }, type: { coding: [{ code: 'normal' }] } }] } : {}),
  },
});

describe('trend (research §2 + owner addendum)', () => {
  const bundle = {
    resourceType: 'Bundle' as const,
    total: 14,
    entry: [
      obs('a', '2026-12-05T10:39:00Z', 4.7, 'N'),
      obs('b', '2026-12-05T10:09:00Z', 7.3, 'HH'),
      obs('c', '2026-10-01T09:00:00Z', 5.4, 'H'),
      obs('d', '2026-06-01T09:00:00Z', 4.0, 'N'),
    ],
  };

  it('maps newest first with server flags and the current normal range; x axis is scaled by time', () => {
    const tr = mapLabTrend(bundle as never, ['HH', 'LL']);
    expect(tr.points.map((p) => [p.value, p.level])).toEqual([
      ['4.7', 'normal'],
      ['7.3', 'critical-high'],
      ['5.4', 'high'],
      ['4', 'normal'],
    ]);
    expect(tr.normal).toEqual({ low: 3.5, high: 5.1 });
    const g = timeChartGeometry(tr.points.map((p) => ({ at: p.at, value: p.numeric! })));
    // 30 minutes apart vs 4 months apart: the last two points sit almost on top of each other
    const xs = g.dots.map((d) => d.x);
    expect(xs[3] - xs[2]).toBeLessThan(1);
    expect(xs[1] - xs[0]).toBeGreaterThan(100);
    expect(g.shade).toBeUndefined(); // no band given
    expect(timeChartGeometry([{ at: 1, value: 4 }, { at: 2, value: 5 }], { low: 3.5, high: 5.1 }).shade).toBeDefined();
  });

  it('chart from 3 results with shaded band and every flagged point marked; list newest first; Show all', async () => {
    const onShowAll = jest.fn();
    renderInApp(<LabTrendView name="Serum potassium" trend={ok(mapLabTrend(bundle as never, ['HH', 'LL']))} all={false} onShowAll={onShowAll} months={12} />);
    expect(screen.getByTestId('time-chart')).toBeInTheDocument();
    expect(screen.getByTestId('normal-band')).toBeInTheDocument();
    expect(screen.getAllByTestId('mark-critical')).toHaveLength(1);
    expect(screen.getAllByTestId('mark-abnormal')).toHaveLength(1);
    const list = screen.getByRole('list', { name: 'Results for Serum potassium, newest first' });
    const items = within(list).getAllByRole('listitem');
    expect(items[1]).toHaveAccessibleName(/^7\.3 mmol\/L, Critical high, /);
    expect(within(items[1]).getByText('Critical high')).toBeInTheDocument();
    expect(screen.getByText('Shaded: normal 3.5–5.1 mmol/L (current range from the lab system).')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(onShowAll).toHaveBeenCalled();
  });

  it('fewer than 3 results: list only; no range: no band and "No reference range"', () => {
    const two = { resourceType: 'Bundle' as const, entry: [obs('a', '2026-12-05T10:39:00Z', 4.7, 'N', false), obs('b', '2026-12-05T10:09:00Z', 7.3, 'HH', false)] };
    renderInApp(<LabTrendView name="Serum potassium" trend={ok(mapLabTrend(two as never, ['HH']))} all onShowAll={jest.fn()} months={12} />);
    expect(screen.queryByTestId('time-chart')).not.toBeInTheDocument();
    expect(screen.getByText('No reference range')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show all' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('no results in the window says so and offers Show all', () => {
    renderInApp(<LabTrendView name="Serum potassium" trend={ok(mapLabTrend({ resourceType: 'Bundle' } as never, []))} all={false} onShowAll={jest.fn()} months={12} />);
    expect(screen.getByText('No results for Serum potassium in the last 12 months.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show all' })).toBeInTheDocument();
  });
});

describe('BUG-0005 one rule: Summary critical list', () => {
  const now = new Date('2026-12-05T12:00:00Z');
  const item = (id: string, at: string, value: string, code: string) => ({ id, name: 'Serum potassium', conceptUuid: 'K', value, unit: 'mmol/L', interpretationCode: code, effective: at });
  it('a later normal does not remove the critical (shown alongside); outside the 72 h window it drops off', () => {
    const items = [item('n', '2026-12-04T10:39:00Z', '4.7', 'N'), item('c', '2026-12-04T10:09:00Z', '7.3', 'HH'), item('old', '2026-11-30T10:00:00Z', '7.0', 'HH')];
    const r = mapCriticalResults(items, ['HH', 'LL'], 72, now);
    expect(r.map((x) => x.id)).toEqual(['c']);
    expect(r[0].later).toMatchObject({ value: '4.7', interpretationCode: 'N' });
    expect(mapCriticalResults(items, ['HH', 'LL'], 24 * 7, now).map((x) => x.id)).toEqual(['c', 'old']);
  });
});
