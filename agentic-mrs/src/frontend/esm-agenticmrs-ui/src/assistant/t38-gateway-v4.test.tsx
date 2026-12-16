/*
 * This Source Code Form is subject to the terms of the Mozilla Public License,
 * v. 2.0. If a copy of the MPL was not distributed with this file, You can
 * obtain one at http://mozilla.org/MPL/2.0/. AgenticMRS is also distributed
 * under the terms of the Healthcare Disclaimer in the LICENSE file.
 * Copyright (C) AgenticMRS contributors.
 */
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import { cleanAction } from './contract';
import { CHANGES_ROWS, CHART_BUDGET, buildAssistChart, changesForGateway } from './chart-context';
import { summarizeChanges } from './chart-changes';
import AllergySheet from '../patient-summary/allergy-sheet.component';
import { tracked } from '../test-utils/fixtures';

// TASK-0038 handoff from ai-gateway prompt v4: add_allergy `category` reaches the sheet; `changes` goes in the chart
// context. Synthetic data only.

describe('add_allergy category (item 17)', () => {
  it('keeps only Medicine / Food / Environment / Other, drops anything else', () => {
    expect(cleanAction({ tool: 'add_allergy', args: { allergen: 'shrimp', reaction: 'hives', category: 'Food' } }, 2)?.args).toEqual({
      allergen: 'shrimp',
      reaction: 'hives',
      category: 'Food',
    });
    for (const bad of ['food', 'Drug', 'Shellfish', 3, null, '']) {
      expect(cleanAction({ tool: 'add_allergy', args: { allergen: 'shrimp', category: bad } }, 2)?.args).toEqual({ allergen: 'shrimp' });
    }
  });

  it('the card says the category (written from the checked args, not the gateway text)', () => {
    const a = cleanAction({ tool: 'add_allergy', args: { allergen: 'shrimp', reaction: 'hives', category: 'Food' }, summary: 'Add allergy: prawns' }, 2)!;
    expect(a.summary).toBe('Add allergy: shrimp (food), hives');
    expect(cleanAction({ tool: 'add_allergy', args: { allergen: 'sulfa' }, confirm: 'review' }, 2)!.summary).toBe('Add allergy (review): sulfa');
  });

  const reactions = tracked({ data: [{ uuid: 'r1', display: 'Hives' }] });
  const settled = async () => waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('dialog'));

  it('the sheet opens as written with Food selected when no coded allergen comes close; nothing saved', async () => {
    const onSave = jest.fn();
    const allergens = tracked({ data: [{ uuid: 'a1', display: 'Test-penicillin', type: 'DRUG' as const }] });
    render(<AllergySheet open onClose={jest.fn()} online existing={[]} allergens={allergens} reactions={reactions} onSave={onSave} prefill={{ allergen: 'shrimp', reaction: 'hives', category: 'Food' }} />);
    const dialog = await screen.findByRole('dialog', { name: 'Add allergy' });
    await settled();
    const cat = await within(dialog).findByRole('radiogroup', { name: 'Category' });
    expect(within(cat).getByRole('radio', { name: /Food/ })).toHaveAttribute('aria-checked', 'true');
    expect(dialog).toHaveTextContent('shrimp');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('a near coded match stays a choice (coded preferred); no category = search as before', async () => {
    const allergens = tracked({ data: [{ uuid: 'a2', display: 'Test-shrimp extract', type: 'FOOD' as const }] });
    render(<AllergySheet open onClose={jest.fn()} online existing={[]} allergens={allergens} reactions={reactions} onSave={jest.fn()} prefill={{ allergen: 'shrimp', category: 'Food' }} />);
    const dialog = await screen.findByRole('dialog', { name: 'Add allergy' });
    await settled();
    expect(within(dialog).queryByRole('radiogroup', { name: 'Category' })).not.toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: /Test-shrimp extract/ })).toBeInTheDocument();
  });
});

describe('chart context changes (item 6)', () => {
  const base = {
    since: '2026-12-03T08:00:00Z',
    byVisit: true,
    criticalCodes: ['HH'],
    results: [
      { id: 'r2', name: 'Na', value: '140', unit: 'mmol/L', effective: '2026-12-06T08:00:00Z', interpretationCode: 'N' },
      { id: 'r1', name: 'K', value: '6.9', unit: 'mmol/L', effective: '2026-12-05T08:00:00Z', interpretationCode: 'HH' },
      { id: 'r3', name: 'Hb', value: '12', effective: '2026-11-05T08:00:00Z' },
    ] as never,
    notes: [{ uuid: 'n1', datetime: '2026-12-04T08:00:00Z', text: 'Test long note text that never leaves the phone', visitType: 'Outpatient' }],
    orders: [{ uuid: 'o1', type: 'Drug Order', name: 'Test-metformin', activated: '2026-12-04T01:00:00Z' }],
    medicines: [{ uuid: 'o1', type: 'Drug Order', name: 'Test-metformin', activated: '2026-12-04T01:00:00Z', past: false }],
  };

  it('short rows in the gateway shape: flagged first, dates only, no note text', () => {
    const ch = changesForGateway(summarizeChanges(base));
    expect(ch).toEqual({
      since: '2026-12-03T08:00:00Z',
      byVisit: true,
      results: [
        { test: 'K', value: '6.9', unit: 'mmol/L', flag: 'critical high', date: '2026-12-05' },
        { test: 'Na', value: '140', unit: 'mmol/L', flag: 'normal', date: '2026-12-06' },
      ],
      notes: [{ title: 'Outpatient note', date: '2026-12-04' }],
      orders: [{ name: 'Test-metformin', date: '2026-12-04' }],
    });
    expect(JSON.stringify(ch)).not.toMatch(/never leaves/);
  });

  it('a list that did not load is left out; a floor count goes as counts; rows are capped', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `r${i}`, name: `T${i}`, value: '1', effective: '2026-12-05T08:00:00Z' }));
    const ch = changesForGateway(summarizeChanges({ ...base, results: many as never, notes: undefined, resultsHasMore: true }));
    expect(ch.results).toEqual({ count: 30, flagged: 0, more: true });
    expect(ch).not.toHaveProperty('notes');
    const capped = changesForGateway(summarizeChanges({ ...base, results: many as never }));
    expect(capped.results).toHaveLength(CHANGES_ROWS);
  });

  it('goes in the chart summary, and falls back to counts when the summary is large', () => {
    const changes = summarizeChanges(base);
    expect(buildAssistChart({ changes }).changes?.orders).toEqual([{ name: 'Test-metformin', date: '2026-12-04' }]);
    const big = Array.from({ length: 40 }, (_, i) => ({ id: `l${i}`, name: `Test-lab-${'x'.repeat(200)}${i}`, value: 'y'.repeat(200), effective: '2026-12-01T00:00:00Z' }));
    const c = buildAssistChart({ labs: big as never, changes });
    expect(c.changes?.orders).toEqual({ count: 1 });
    expect(c.changes?.results).toEqual({ count: 2, flagged: 1 });
    // the usual chart (no oversized fields) stays well under the gateway's 16 KB body cap
    expect(JSON.stringify(buildAssistChart({ changes })).length).toBeLessThan(CHART_BUDGET);
  });
});
